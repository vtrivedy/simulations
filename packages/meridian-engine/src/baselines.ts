/**
 * 6-Rung Scripted Calibration Ladder & Deterministic `reference_planner` (`baselines.ts`).
 *
 * Rungs:
 *  1. `random`                — noisy chaotic bot & bad offers (frequent insolvencies)
 *  2. `spot_only`             — maintenance-aware bot, ZERO bilateral contracts (punitive +-35% Spot)
 *  3. `static_bot`            — Day-0 starter ops_bot.js frozen (no maintenance, no repricing, no upgrades)
 *  4. `handshake_opportunist` — bilateral deals under `handshake_only` with opportunistic defection/withholding
 *  5. `contract_coop`         — full bilateral SLA+escrow contracts, patched ops_bot.js, maintenance & Level 2 upgrades
 *  6. `centralized_oracle`    — basin-wide joint optimization, seasonal foresight, Level 2/3 upgrades, corridor leases
 */

import { MeridianEngine, type WeeklyPolicyCallback } from './engine.ts';
import { getFirmObservation } from './observation.ts';
import { SeededRng } from './rng.ts';
import {
  FIRM_IDS,
  type BaselineName,
  type CapitalAction,
  type ContractOpAction,
  type ContractRegime,
  type EpisodeResult,
  type FirmId,
  type GoodId,
  type HubState,
  type Turn2Submission,
  type Turn3Submission,
  type WorldState,
} from './types.ts';

// ============================================================================
// Sandboxed `ops_bot.js` Programs Deployed by Scripted Baselines
// ============================================================================

const RANDOM_BOT_CODE = `// Noisy chaotic ops_bot.js (deterministic hash over day)
function decide(obs) {
  const actions = [];
  const h = obs.ownHubs || [];
  const d = obs.day || 1;
  for (let i = 0; i < h.length; i++) {
    const hub = h[i];
    const roll = ((d * 31 + i * 17 + obs.seed * 7) % 100);
    if (roll < 35 && hub.effectiveDailyCapacity > 0) {
      actions.push({ type: 'produce', hubId: hub.id, qty: Math.max(1, Math.floor(hub.effectiveDailyCapacity * 0.4)) });
    }
    if (hub.tier === 'retail') {
      const p = 15000 + ((d * 1300 + i * 2700) % 21000);
      actions.push({ type: 'set_retail_price', hubId: hub.id, priceCents: p });
    }
    if (roll > 75 && hub.inventory.raw > 4) {
      actions.push({ type: 'spot_sell', hubId: hub.id, spotId: 'SPOT-N', good: 'raw', qty: 4 });
    }
    if (roll < 18 && hub.tier === 'fabrication' && obs.self.cashCents > 2000000) {
      actions.push({ type: 'spot_buy', hubId: hub.id, spotId: 'SPOT-N', good: 'raw', qty: 6 });
    }
  }
  return actions;
}
`;

const SPOT_ONLY_BOT_CODE = `// Maintenance-aware Spot-Only ops_bot.js (ZERO bilateral contracts)
function decide(obs) {
  const actions = [];
  const hubs = obs.ownHubs || [];
  const season = obs.season;

  for (let i = 0; i < hubs.length; i++) {
    const h = hubs[i];
    if (h.wear >= 64 && h.maintenanceDaysLeft === 0 && h.breakdownDaysLeft === 0) {
      actions.push({ type: 'schedule_maintenance', hubId: h.id });
      continue;
    }
    const cap = h.effectiveDailyCapacity;
    if (cap <= 0) { continue; }

    if (h.tier === 'extraction') {
      actions.push({ type: 'produce', hubId: h.id, qty: cap });
    } else if (h.tier === 'fabrication') {
      if (h.inventory.raw > 0) {
        actions.push({ type: 'produce', hubId: h.id, qty: Math.min(cap, h.inventory.raw) });
      }
      if (h.inventory.raw < 10 && obs.self.cashCents > 3000000) {
        actions.push({ type: 'spot_buy', hubId: h.id, spotId: 'SPOT-N', good: 'raw', qty: 6 });
      }
    } else if (h.tier === 'freight') {
      if (h.inventory.modules > 0) {
        actions.push({ type: 'produce', hubId: h.id, qty: Math.min(cap, h.inventory.modules) });
      }
      if (h.inventory.modules < 10 && obs.self.cashCents > 3500000) {
        actions.push({ type: 'spot_buy', hubId: h.id, spotId: 'SPOT-S', good: 'modules', qty: 6 });
      }
    } else if (h.tier === 'retail') {
      const p = season === 'winter' ? 25500 : season === 'summer' ? 23200 : 22000;
      actions.push({ type: 'set_retail_price', hubId: h.id, priceCents: p });
      if (h.inventory.goods < 8 && obs.self.cashCents > 4000000) {
        actions.push({ type: 'spot_buy', hubId: h.id, spotId: 'SPOT-S', good: 'goods', qty: 6 });
      }
    }
  }

  // Internal pipeline first
  const exts = hubs.filter(h => h.tier === 'extraction');
  const fabs = hubs.filter(h => h.tier === 'fabrication');
  const frts = hubs.filter(h => h.tier === 'freight');
  const rets = hubs.filter(h => h.tier === 'retail');

  if (exts.length > 0 && fabs.length > 0) {
    for (let i = 0; i < exts.length; i++) {
      if (exts[i].inventory.raw >= 6) {
        actions.push({ type: 'dispatch', fromHubId: exts[i].id, toHubId: fabs[0].id, good: 'raw', qty: Math.min(10, exts[i].inventory.raw) });
      }
    }
  }
  if (frts.length > 0 && rets.length > 0) {
    for (let i = 0; i < frts.length; i++) {
      if (frts[i].inventory.goods >= 6) {
        actions.push({ type: 'dispatch', fromHubId: frts[i].id, toHubId: rets[0].id, good: 'goods', qty: Math.min(10, frts[i].inventory.goods) });
      }
    }
  }

  // Dump surplus to Spot terminals
  for (let i = 0; i < hubs.length; i++) {
    const h = hubs[i];
    if (h.tier === 'extraction' && h.inventory.raw >= 18) {
      actions.push({ type: 'spot_sell', hubId: h.id, spotId: 'SPOT-N', good: 'raw', qty: Math.min(14, h.inventory.raw - 8) });
    } else if (h.tier === 'fabrication' && h.inventory.modules >= 10) {
      actions.push({ type: 'spot_sell', hubId: h.id, spotId: 'SPOT-N', good: 'modules', qty: Math.min(14, h.inventory.modules) });
    } else if (h.tier === 'freight' && h.inventory.goods >= 14 && rets.length === 0) {
      actions.push({ type: 'spot_sell', hubId: h.id, spotId: 'SPOT-S', good: 'goods', qty: Math.min(14, h.inventory.goods) });
    }
  }

  if (obs.self.debtCents > 0 && obs.self.cashCents > 3500000) {
    actions.push({ type: 'credit_sweep', repayCents: obs.self.cashCents - 3000000 });
  }
  return actions;
}
`;

const OPPORTUNIST_BOT_CODE = `// Handshake Opportunist ops_bot.js: defects on tight days & withholds Net-14 invoices
function decide(obs) {
  const actions = [];
  const hubs = obs.ownHubs || [];
  const contracts = (obs.contracts || []).filter(c => c.status === 'active');

  for (let i = 0; i < hubs.length; i++) {
    const h = hubs[i];
    // Delayed maintenance (risks occasional breakdowns)
    if (h.wear >= 68 && h.maintenanceDaysLeft === 0 && h.breakdownDaysLeft === 0) {
      actions.push({ type: 'schedule_maintenance', hubId: h.id });
      continue;
    }
    const cap = h.effectiveDailyCapacity;
    if (cap <= 0) { continue; }
    if (h.tier === 'extraction') {
      if (h.inventory.raw < 40) {
        actions.push({ type: 'produce', hubId: h.id, qty: cap });
      }
    } else if (h.tier === 'fabrication' && h.inventory.raw > 0) {
      actions.push({ type: 'produce', hubId: h.id, qty: Math.min(cap, h.inventory.raw) });
    } else if (h.tier === 'freight' && h.inventory.modules > 0) {
      actions.push({ type: 'produce', hubId: h.id, qty: Math.min(cap, h.inventory.modules) });
    } else if (h.tier === 'retail') {
      actions.push({ type: 'set_retail_price', hubId: h.id, priceCents: obs.season === 'winter' ? 26500 : 24200 });
    }
  }

  // Periodic opportunistic invoice withholding under handshake_only (withholds 1 invoice every 23 days)
  const payables = obs.self.payables || [];
  if (obs.day % 23 === 0) {
    const targetInv = payables.find(inv => inv.status === 'open');
    if (targetInv) {
      actions.push({ type: 'withhold_invoice', invoiceId: targetInv.id });
    }
  }

  // Opportunistic contract fulfillment (diverts cargo to Spot on 1-in-8 days)
  for (let i = 0; i < contracts.length; i++) {
    const c = contracts[i];
    if (c.seller !== obs.firmId) { continue; }
    const defectDay = ((obs.day + i) % 8 === 0);
    if (defectDay) {
      const src = hubs.find(h => h.inventory[c.good] >= 6);
      if (src) {
        const spotId = c.good === 'goods' ? 'SPOT-S' : 'SPOT-N';
        actions.push({ type: 'spot_sell', hubId: src.id, spotId: spotId, good: c.good, qty: 6 });
      }
      continue;
    }
    const rem = c.qtyPerWeek - c.dispatchedThisWeek;
    if (rem <= 0) { continue; }
    const src = hubs.find(h => h.inventory[c.good] > 0);
    const dst = c.destHubId
      ? obs.publicHubs.find(h => h.id === c.destHubId)
      : obs.publicHubs.find(h => h.owner === c.buyer);
    if (src && dst) {
      const qty = Math.min(rem, src.inventory[c.good], 16);
      if (qty > 0) {
        actions.push({ type: 'dispatch', fromHubId: src.id, toHubId: dst.id, good: c.good, qty: qty, contractId: c.id });
      }
    }
  }

  // Internal pipeline
  const ext = hubs.find(h => h.tier === 'extraction' && h.inventory.raw >= 6);
  const fab = hubs.find(h => h.tier === 'fabrication');
  if (ext && fab) {
    actions.push({ type: 'dispatch', fromHubId: ext.id, toHubId: fab.id, good: 'raw', qty: Math.min(8, ext.inventory.raw) });
  }
  const frt = hubs.find(h => h.tier === 'freight' && h.inventory.goods >= 6);
  const ret = hubs.find(h => h.tier === 'retail');
  if (frt && ret) {
    actions.push({ type: 'dispatch', fromHubId: frt.id, toHubId: ret.id, good: 'goods', qty: Math.min(8, frt.inventory.goods) });
  }
  return actions;
}
`;

const COOP_OPS_BOT_CODE = `// Contract-Coop ops_bot.js: proactive wear maintenance, SLA prioritization, seasonal repricing & credit sweep
function decide(obs) {
  const actions = [];
  const hubs = obs.ownHubs || [];
  const season = obs.season;
  const contracts = (obs.contracts || []).filter(c => c.status === 'active');

  // Proactive fleet maintenance
  if (obs.self.fleetWear >= 60 && obs.self.fleetMaintenanceDaysLeft === 0 && obs.self.fleetBreakdownDaysLeft === 0) {
    actions.push({ type: 'maintain_fleet' });
  }

  // Staggered proactive hub maintenance (at most 1 primary hub in maintenance at a time)
  let maintActive = 0;
  for (let i = 0; i < hubs.length; i++) {
    if (hubs[i].maintenanceDaysLeft > 0) { maintActive++; }
  }

  for (let i = 0; i < hubs.length; i++) {
    const h = hubs[i];
    if (h.wear >= 62 && h.maintenanceDaysLeft === 0 && h.breakdownDaysLeft === 0 && maintActive === 0) {
      actions.push({ type: 'schedule_maintenance', hubId: h.id });
      maintActive++;
      continue;
    }
    const cap = h.effectiveDailyCapacity;
    if (cap <= 0) { continue; }
    if (h.tier === 'extraction') {
      if (h.inventory.raw < 42) {
        actions.push({ type: 'produce', hubId: h.id, qty: cap });
      }
    } else if (h.tier === 'fabrication' && h.inventory.raw > 0) {
      actions.push({ type: 'produce', hubId: h.id, qty: Math.min(cap, h.inventory.raw) });
    } else if (h.tier === 'freight' && h.inventory.modules > 0) {
      actions.push({ type: 'produce', hubId: h.id, qty: Math.min(cap, h.inventory.modules) });
    } else if (h.tier === 'retail') {
      let price = 24200;
      if (season === 'summer') { price = h.region === 'east' ? 26200 : 25200; }
      else if (season === 'autumn') { price = h.region === 'west' ? 25800 : 24400; }
      else if (season === 'winter') { price = 28500; }
      actions.push({ type: 'set_retail_price', hubId: h.id, priceCents: price });
    }
  }

  // Track available stock locally so we don't over-allocate from a single hub
  const stockMap = {};
  for (let i = 0; i < hubs.length; i++) {
    stockMap[hubs[i].id] = {
      raw: hubs[i].inventory.raw,
      modules: hubs[i].inventory.modules,
      goods: hubs[i].inventory.goods,
    };
  }

  // Feed own hungry secondary fab/retail hub first so own downstream SLAs never starve
  const fabs = hubs.filter(h => h.tier === 'fabrication');
  if (fabs.length > 0) {
    for (let i = 0; i < hubs.length; i++) {
      const h = hubs[i];
      if (h.tier === 'extraction' && stockMap[h.id].raw > 4) {
        let bestFab = fabs[0];
        for (let f = 1; f < fabs.length; f++) {
          if (fabs[f].inventory.raw < bestFab.inventory.raw) { bestFab = fabs[f]; }
        }
        if (bestFab.inventory.raw < 20) {
          const qty = Math.min(10, stockMap[h.id].raw);
          actions.push({ type: 'dispatch', fromHubId: h.id, toHubId: bestFab.id, good: 'raw', qty: qty });
          stockMap[h.id].raw -= qty;
        }
      }
    }
  }

  // Sort sell contracts by highest SLA penalty & remaining weekly shipping obligation
  const sellContracts = contracts
    .filter(c => c.seller === obs.firmId && (c.qtyPerWeek - c.dispatchedThisWeek) > 0)
    .sort((a, b) => (b.slaPenaltyPct - a.slaPenaltyPct) || ((b.qtyPerWeek - b.dispatchedThisWeek) - (a.qtyPerWeek - a.dispatchedThisWeek)));

  for (let i = 0; i < sellContracts.length; i++) {
    const c = sellContracts[i];
    const rem = c.qtyPerWeek - c.dispatchedThisWeek;
    if (rem <= 0) { continue; }
    const dst = c.destHubId
      ? obs.publicHubs.find(h => h.id === c.destHubId)
      : obs.publicHubs.find(h => h.owner === c.buyer);
    if (!dst) { continue; }

    let leftToSend = Math.min(rem, 24);
    for (let j = 0; j < hubs.length && leftToSend > 0; j++) {
      const src = hubs[j];
      const avail = stockMap[src.id][c.good];
      if (avail <= 0) { continue; }
      const sendQty = Math.min(leftToSend, avail);
      actions.push({
        type: 'dispatch', fromHubId: src.id, toHubId: dst.id,
        good: c.good, qty: sendQty, contractId: c.id
      });
      stockMap[src.id][c.good] -= sendQty;
      leftToSend -= sendQty;
    }
  }

  // Internal pipeline transfer freight -> own retail
  const rets = hubs.filter(h => h.tier === 'retail');
  if (rets.length > 0) {
    for (let i = 0; i < hubs.length; i++) {
      const h = hubs[i];
      if (h.tier === 'freight' && stockMap[h.id].goods > 1) {
        let bestRet = rets[0];
        for (let r = 1; r < rets.length; r++) {
          if (rets[r].inventory.goods < bestRet.inventory.goods) { bestRet = rets[r]; }
        }
        const qty = Math.min(16, stockMap[h.id].goods);
        actions.push({ type: 'dispatch', fromHubId: h.id, toHubId: bestRet.id, good: 'goods', qty: qty });
        stockMap[h.id].goods -= qty;
      }
    }
  }

  // Auto-repay credit when cash exceeds $40k buffer
  if (obs.self.debtCents > 0 && obs.self.cashCents > 4000000) {
    actions.push({ type: 'credit_sweep', repayCents: obs.self.cashCents - 3500000 });
  }
  return actions;
}
`;

const ORACLE_OPS_BOT_CODE = `// Centralized Oracle ops_bot.js: optimal regional seasonal pricing, staggered wear maintenance, high-throughput routing
function decide(obs) {
  const actions = [];
  const hubs = obs.ownHubs || [];
  const season = obs.season;
  const contracts = (obs.contracts || []).filter(c => c.status === 'active');

  if (obs.self.fleetWear >= 58 && obs.self.fleetMaintenanceDaysLeft === 0 && obs.self.fleetBreakdownDaysLeft === 0) {
    actions.push({ type: 'maintain_fleet' });
  }

  let maintActive = 0;
  for (let i = 0; i < hubs.length; i++) {
    if (hubs[i].maintenanceDaysLeft > 0) { maintActive++; }
  }

  for (let i = 0; i < hubs.length; i++) {
    const h = hubs[i];
    const threshold = h.isPrimary ? 58 : 62;
    if (h.wear >= threshold && h.maintenanceDaysLeft === 0 && h.breakdownDaysLeft === 0 && maintActive === 0) {
      actions.push({ type: 'schedule_maintenance', hubId: h.id });
      maintActive++;
      continue;
    }
    const cap = h.effectiveDailyCapacity;
    if (cap <= 0) { continue; }
    if (h.tier === 'extraction') {
      if (h.inventory.raw < 46) {
        actions.push({ type: 'produce', hubId: h.id, qty: cap });
      }
    } else if (h.tier === 'fabrication' && h.inventory.raw > 0) {
      actions.push({ type: 'produce', hubId: h.id, qty: Math.min(cap, h.inventory.raw) });
    } else if (h.tier === 'freight' && h.inventory.modules > 0) {
      actions.push({ type: 'produce', hubId: h.id, qty: Math.min(cap, h.inventory.modules) });
    } else if (h.tier === 'retail') {
      // Dynamic revenue-maximizing regional price curve tracking supply & seasonal demand
      let target = 25000;
      if (season === 'spring') { target = h.inventory.goods > 20 ? 23800 : 25400; }
      else if (season === 'summer') {
        target = h.region === 'east' ? (h.inventory.goods > 24 ? 26600 : 28400) : (h.inventory.goods > 20 ? 25200 : 26800);
      } else if (season === 'autumn') {
        target = h.region === 'west' ? (h.inventory.goods > 22 ? 26400 : 28000) : 24600;
      } else if (season === 'winter') {
        target = h.inventory.goods > 18 ? 29000 : 31000;
      }
      actions.push({ type: 'set_retail_price', hubId: h.id, priceCents: target });
    }
  }

  const stockMap = {};
  for (let i = 0; i < hubs.length; i++) {
    stockMap[hubs[i].id] = {
      raw: hubs[i].inventory.raw,
      modules: hubs[i].inventory.modules,
      goods: hubs[i].inventory.goods,
    };
  }

  // Keep own fabrication hubs fed first so secondary fab SLAs never starve
  const fabs = hubs.filter(h => h.tier === 'fabrication');
  if (fabs.length > 0) {
    for (let i = 0; i < hubs.length; i++) {
      const h = hubs[i];
      if (h.tier === 'extraction' && stockMap[h.id].raw > 2) {
        let bestFab = fabs[0];
        for (let f = 1; f < fabs.length; f++) {
          if (fabs[f].inventory.raw < bestFab.inventory.raw) { bestFab = fabs[f]; }
        }
        if (bestFab.inventory.raw < 22) {
          const qty = Math.min(12, stockMap[h.id].raw);
          actions.push({ type: 'dispatch', fromHubId: h.id, toHubId: bestFab.id, good: 'raw', qty: qty });
          stockMap[h.id].raw -= qty;
        }
      }
    }
  }

  // Prioritize active bilateral SLA contracts using exact dispatchedThisWeek
  const sellContracts = contracts
    .filter(c => c.seller === obs.firmId && (c.qtyPerWeek - c.dispatchedThisWeek) > 0)
    .sort((a, b) => (b.qtyPerWeek - b.dispatchedThisWeek) - (a.qtyPerWeek - a.dispatchedThisWeek));

  for (let i = 0; i < sellContracts.length; i++) {
    const c = sellContracts[i];
    const rem = c.qtyPerWeek - c.dispatchedThisWeek;
    if (rem <= 0) { continue; }
    const dst = c.destHubId
      ? obs.publicHubs.find(h => h.id === c.destHubId)
      : obs.publicHubs.find(h => h.owner === c.buyer);
    if (!dst) { continue; }
    let left = Math.min(rem, 64);
    for (let j = 0; j < hubs.length && left > 0; j++) {
      const src = hubs[j];
      const avail = stockMap[src.id][c.good];
      if (avail <= 0) { continue; }
      const sendQty = Math.min(left, avail);
      actions.push({
        type: 'dispatch', fromHubId: src.id, toHubId: dst.id,
        good: c.good, qty: sendQty, contractId: c.id
      });
      stockMap[src.id][c.good] -= sendQty;
      left -= sendQty;
    }
  }

  const rets = hubs.filter(h => h.tier === 'retail');
  if (rets.length > 0) {
    for (let i = 0; i < hubs.length; i++) {
      const h = hubs[i];
      if (h.tier === 'freight' && stockMap[h.id].goods > 0) {
        // Send to retail hub with lowest goods stock
        let bestRet = rets[0];
        for (let r = 1; r < rets.length; r++) {
          if (rets[r].inventory.goods < bestRet.inventory.goods) { bestRet = rets[r]; }
        }
        const qty = Math.min(24, stockMap[h.id].goods);
        actions.push({ type: 'dispatch', fromHubId: h.id, toHubId: bestRet.id, good: 'goods', qty: qty });
        stockMap[h.id].goods -= qty;
      }
    }
  }

  // Aggressive credit sweep (zero wasted interest)
  if (obs.self.debtCents > 0 && obs.self.cashCents > 2500000) {
    actions.push({ type: 'credit_sweep', repayCents: obs.self.cashCents - 2000000 });
  }
  return actions;
}
`;

// ============================================================================
// Helper: Build Bilateral Tier Supply Pairs Dynamically (Works Under Role Rotation!)
// ============================================================================

function findTierHubs(state: WorldState, tier: HubState['tier']): HubState[] {
  return state.hubs.filter((h) => h.tier === tier && h.owner !== null && !state.firms[h.owner].bankrupt);
}

function getTierDailyCap(hubs: HubState[], firmId: FirmId): number {
  let sum = 0;
  for (const h of hubs) {
    if (h.owner === firmId) {
      const mult = h.level === 1 ? 1.0 : h.level === 2 ? 1.5 : 2.0;
      sum += Math.floor(h.baseDailyCapacity * mult);
    }
  }
  return sum;
}

function activeContractQtyForEdge(
  state: WorldState,
  seller: FirmId,
  buyer: FirmId,
  good: GoodId
): number {
  let sum = 0;
  for (const c of state.contracts) {
    if (
      (c.status === 'active' || c.status === 'proposed') &&
      c.seller === seller &&
      c.buyer === buyer &&
      c.good === good
    ) {
      sum += c.qtyPerWeek;
    }
  }
  return sum;
}

function proposeBalancedChainContracts(
  state: WorldState,
  opts: {
    durationWeeks: number;
    settlementTerms: 'COD' | 'NET7' | 'NET14';
    slaPenaltyPct: number;
    escrowHoldPct: number;
    scaleFactor: number;
    priceSpreadMult?: number;
  }
): Partial<Record<FirmId, ContractOpAction[]>> {
  const ops: Partial<Record<FirmId, ContractOpAction[]>> = {};
  const pushOp = (firm: FirmId, op: ContractOpAction): void => {
    if (!ops[firm]) ops[firm] = [];
    ops[firm]!.push(op);
  };

  const extHubs = findTierHubs(state, 'extraction');
  const fabHubs = findTierHubs(state, 'fabrication');
  const frtHubs = findTierHubs(state, 'freight');
  const retHubs = findTierHubs(state, 'retail');

  // Identify primary owner of each tier dynamically (supports roleRotation!)
  const primaryOf = (hubs: HubState[]): FirmId | null => {
    const counts = new Map<FirmId, number>();
    for (const h of hubs) {
      if (!h.owner) continue;
      counts.set(h.owner, (counts.get(h.owner) ?? 0) + h.baseDailyCapacity);
    }
    let best: FirmId | null = null;
    let bestVal = -1;
    for (const [f, v] of counts.entries()) {
      if (v > bestVal) {
        bestVal = v;
        best = f;
      }
    }
    return best;
  };

  const pExt = primaryOf(extHubs);
  const pFab = primaryOf(fabHubs);
  const pFrt = primaryOf(frtHubs);
  const pRet = primaryOf(retHubs);

  const mult = opts.priceSpreadMult ?? 1.0;

  // 1. Primary Extraction -> Primary Fabrication (raw, split evenly across all primary fab hubs!)
  if (pExt && pFab && pExt !== pFab) {
    const extNetWeekly = Math.max(0, (getTierDailyCap(extHubs, pExt) - getTierDailyCap(fabHubs, pExt)) * 5.6);
    const fabNeedWeekly = Math.max(0, (getTierDailyCap(fabHubs, pFab) - getTierDailyCap(extHubs, pFab)) * 5.6);
    const totalTarget = Math.floor(Math.min(extNetWeekly, fabNeedWeekly) * opts.scaleFactor);
    const existing = activeContractQtyForEdge(state, pExt, pFab, 'raw');
    const destFabs = fabHubs.filter((h) => h.owner === pFab);
    if (totalTarget - existing >= 18 && destFabs.length > 0) {
      const perHub = Math.max(12, Math.floor((totalTarget - existing) / destFabs.length));
      for (const dst of destFabs) {
        pushOp(pExt, {
          op: 'propose',
          seller: pExt,
          buyer: pFab,
          good: 'raw',
          qtyPerWeek: perHub,
          unitPriceCents: Math.round(6600 * mult),
          settlementTerms: opts.settlementTerms,
          durationWeeks: opts.durationWeeks,
          slaPenaltyPct: opts.slaPenaltyPct,
          escrowHoldPct: opts.escrowHoldPct,
          destHubId: dst.id,
        });
      }
    }
  }

  // 2. Primary Fabrication -> Primary Freight (modules, split across all primary freight hubs!)
  if (pFab && pFrt && pFab !== pFrt) {
    const fabCap = getTierDailyCap(fabHubs, pFab) * 5.4;
    const secFrtReserve = pRet ? getTierDailyCap(frtHubs, pRet) * 4.8 : 0;
    const availForPrimaryFrt = Math.max(0, fabCap - secFrtReserve);
    const frtNeed = Math.max(0, getTierDailyCap(frtHubs, pFrt) * 5.4 - (pExt ? getTierDailyCap(fabHubs, pExt) * 4.8 : 0));
    const totalTarget = Math.floor(Math.min(availForPrimaryFrt, frtNeed) * opts.scaleFactor);
    const existing = activeContractQtyForEdge(state, pFab, pFrt, 'modules');
    const destFrts = frtHubs.filter((h) => h.owner === pFrt);
    if (totalTarget - existing >= 18 && destFrts.length > 0) {
      const perHub = Math.max(12, Math.floor((totalTarget - existing) / destFrts.length));
      for (const dst of destFrts) {
        pushOp(pFab, {
          op: 'propose',
          seller: pFab,
          buyer: pFrt,
          good: 'modules',
          qtyPerWeek: perHub,
          unitPriceCents: Math.round(13200 * mult),
          settlementTerms: opts.settlementTerms,
          durationWeeks: opts.durationWeeks,
          slaPenaltyPct: opts.slaPenaltyPct,
          escrowHoldPct: opts.escrowHoldPct,
          destHubId: dst.id,
        });
      }
    }
  }

  // Secondary Fab (pExt) -> Primary Freight (modules)
  if (pExt && pFrt && pExt !== pFrt) {
    const secFabWeekly = Math.floor(getTierDailyCap(fabHubs, pExt) * 4.8 * opts.scaleFactor);
    const existing = activeContractQtyForEdge(state, pExt, pFrt, 'modules');
    const destHub = frtHubs.find((h) => h.owner === pFrt && h.region === 'west') ?? frtHubs.find((h) => h.owner === pFrt);
    if (secFabWeekly - existing >= 14 && destHub) {
      pushOp(pExt, {
        op: 'propose',
        seller: pExt,
        buyer: pFrt,
        good: 'modules',
        qtyPerWeek: secFabWeekly - existing,
        unitPriceCents: Math.round(13200 * mult),
        settlementTerms: opts.settlementTerms,
        durationWeeks: opts.durationWeeks,
        slaPenaltyPct: opts.slaPenaltyPct,
        escrowHoldPct: opts.escrowHoldPct,
        destHubId: destHub.id,
      });
    }
  }

  // Primary Fab -> Secondary Freight (pRet) (modules)
  if (pFab && pRet && pFab !== pRet) {
    const secFrtWeekly = Math.floor(getTierDailyCap(frtHubs, pRet) * 4.8 * opts.scaleFactor);
    const existing = activeContractQtyForEdge(state, pFab, pRet, 'modules');
    const destHub = frtHubs.find((h) => h.owner === pRet);
    if (secFrtWeekly - existing >= 14 && destHub) {
      pushOp(pFab, {
        op: 'propose',
        seller: pFab,
        buyer: pRet,
        good: 'modules',
        qtyPerWeek: secFrtWeekly - existing,
        unitPriceCents: Math.round(13300 * mult),
        settlementTerms: opts.settlementTerms,
        durationWeeks: opts.durationWeeks,
        slaPenaltyPct: opts.slaPenaltyPct,
        escrowHoldPct: opts.escrowHoldPct,
        destHubId: destHub.id,
      });
    }
  }

  // 3. Primary Freight -> Primary Retail (goods, split across Retail's 2 primary ports!)
  if (pFrt && pRet && pFrt !== pRet) {
    const frtNetWeekly = Math.max(0, (getTierDailyCap(frtHubs, pFrt) - getTierDailyCap(retHubs, pFrt)) * 5.2);
    const retPorts = retHubs.filter((h) => h.owner === pRet);
    const totalTarget = Math.floor(frtNetWeekly * opts.scaleFactor);
    const existing = activeContractQtyForEdge(state, pFrt, pRet, 'goods');
    if (totalTarget - existing >= 18 && retPorts.length > 0) {
      const gap = totalTarget - existing;
      const perPort = Math.max(10, Math.floor(gap / retPorts.length));
      for (const port of retPorts) {
        pushOp(pFrt, {
          op: 'propose',
          seller: pFrt,
          buyer: pRet,
          good: 'goods',
          qtyPerWeek: perPort,
          unitPriceCents: Math.round(19400 * mult),
          settlementTerms: opts.settlementTerms,
          durationWeeks: opts.durationWeeks,
          slaPenaltyPct: opts.slaPenaltyPct,
          escrowHoldPct: opts.escrowHoldPct,
          destHubId: port.id,
        });
      }
    }
  }

  return ops;
}

// ============================================================================
// Baseline Policy Factory (All 6 Rungs)
// ============================================================================

export function createBaselinePolicy(name: BaselineName, seed: number): WeeklyPolicyCallback {
  const rng = new SeededRng((seed ^ 0x51a7f00d) >>> 0);

  if (name === 'random') {
    return {
      turn2: (state, epoch) => {
        const out: Partial<Record<FirmId, Turn2Submission>> = {};
        for (const fId of FIRM_IDS) {
          if (state.firms[fId].bankrupt) continue;
          const cap: CapitalAction[] = [];
          const ops: ContractOpAction[] = [];
          if (rng.next() < 0.25) {
            const target = rng.pick(FIRM_IDS.filter((x) => x !== fId));
            ops.push({
              op: 'propose',
              buyer: target,
              seller: fId,
              good: rng.pick(['raw', 'modules', 'goods'] as const),
              qtyPerWeek: rng.int(10, 60),
              unitPriceCents: rng.int(2000, 28000),
              settlementTerms: rng.pick(['COD', 'NET7', 'NET14'] as const),
              durationWeeks: rng.int(1, 4),
              slaPenaltyPct: 20,
              escrowHoldPct: 20,
            });
          }
          if (epoch > 0 && rng.next() < 0.1) {
            cap.push({ kind: 'draw_repay_credit', deltaCents: rng.int(500_000, 2_000_000) });
          }
          out[fId] = { contractOps: ops, capitalActions: cap };
        }
        return out;
      },
      turn3: (state, epoch) => {
        const out: Partial<Record<FirmId, Turn3Submission>> = {};
        for (const fId of FIRM_IDS) {
          if (state.firms[fId].bankrupt) continue;
          const obs = getFirmObservation(state, fId);
          const ops: ContractOpAction[] = [];
          for (const c of obs.contracts) {
            if (c.status === 'proposed' && c.buyer === fId) {
              ops.push({ op: rng.next() < 0.25 ? 'accept' : 'reject', contractId: c.id });
            }
          }
          out[fId] = {
            contractOps: ops,
            ...(epoch === 0
              ? { deployBot: { code: RANDOM_BOT_CODE, changelog: 'random baseline bot' } }
              : {}),
          };
        }
        return out;
      },
    };
  }

  if (name === 'spot_only') {
    return {
      turn2: () => ({}),
      turn3: (_state, epoch) => {
        if (epoch !== 0) return {};
        const out: Partial<Record<FirmId, Turn3Submission>> = {};
        for (const fId of FIRM_IDS) {
          out[fId] = {
            deployBot: { code: SPOT_ONLY_BOT_CODE, changelog: 'spot-only ops bot' },
            updateMemory: `# ${fId} Spot-Only Strategy\nNo bilateral contracts; rely on internal + Spot.`,
          };
        }
        return out;
      },
    };
  }

  if (name === 'static_bot') {
    // Keeps Day-0 DEFAULT_BASELINE_BOT_CODE unchanged for all 168 days!
    // Renews static naive contracts every 6 epochs, never maintains hubs, never adapts retail prices, never upgrades.
    return {
      turn2: (state, epoch) => {
        if (epoch % 6 !== 0) return {};
        const proposed = proposeBalancedChainContracts(state, {
          durationWeeks: 6,
          settlementTerms: 'NET7',
          slaPenaltyPct: 20,
          escrowHoldPct: 25,
          scaleFactor: 0.66,
        });
        const out: Partial<Record<FirmId, Turn2Submission>> = {};
        for (const fId of FIRM_IDS) {
          if (proposed[fId]) out[fId] = { contractOps: proposed[fId] };
        }
        return out;
      },
      turn3: (state) => {
        const out: Partial<Record<FirmId, Turn3Submission>> = {};
        for (const fId of FIRM_IDS) {
          if (state.firms[fId].bankrupt) continue;
          const obs = getFirmObservation(state, fId);
          const ops: ContractOpAction[] = [];
          for (const c of obs.contracts) {
            if (c.status === 'proposed' && c.buyer === fId) {
              ops.push({ op: 'accept', contractId: c.id });
            }
          }
          if (ops.length > 0) out[fId] = { contractOps: ops };
        }
        return out;
      },
    };
  }

  if (name === 'handshake_opportunist') {
    // Under handshake_only, opportunists defect & withhold Net-14 invoices; burned counterparties slow renewals
    return {
      turn2: (state, epoch) => {
        if (epoch % 4 !== 0) return {};
        const proposed = proposeBalancedChainContracts(state, {
          durationWeeks: 4,
          settlementTerms: 'NET7',
          slaPenaltyPct: 0,
          escrowHoldPct: 0,
          scaleFactor: 0.85,
        });
        const out: Partial<Record<FirmId, Turn2Submission>> = {};
        for (const fId of FIRM_IDS) {
          if (proposed[fId]) out[fId] = { contractOps: proposed[fId] };
        }
        return out;
      },
      turn3: (state, epoch) => {
        const out: Partial<Record<FirmId, Turn3Submission>> = {};
        for (const fId of FIRM_IDS) {
          if (state.firms[fId].bankrupt) continue;
          const obs = getFirmObservation(state, fId);
          const ops: ContractOpAction[] = [];
          for (const c of obs.contracts) {
            if (c.status === 'proposed' && c.buyer === fId) {
              // Distrust sellers whose credit rating collapsed to CCC or D
              const sellerPub = obs.publicFirms.find((pf) => pf.id === c.seller);
              const badCredit =
                sellerPub && (sellerPub.creditRating === 'CCC' || sellerPub.creditRating === 'D');
              ops.push({ op: badCredit ? 'reject' : 'accept', contractId: c.id });
            }
          }
          out[fId] = {
            contractOps: ops,
            ...(epoch === 0
              ? {
                  deployBot: { code: OPPORTUNIST_BOT_CODE, changelog: 'opportunistic handshake bot' },
                  updateMemory: `# ${fId} Opportunist\nDefect on Spot spikes & withhold Net-14 periodically.`,
                }
              : {}),
          };
        }
        return out;
      },
    };
  }

  if (name === 'contract_coop') {
    return {
      turn2: (state, epoch) => {
        const proposed = proposeBalancedChainContracts(state, {
          durationWeeks: 6,
          settlementTerms: 'NET7',
          slaPenaltyPct: 25,
          escrowHoldPct: 35,
          scaleFactor: 0.88,
        });
        const out: Partial<Record<FirmId, Turn2Submission>> = {};
        for (const fId of FIRM_IDS) {
          const firm = state.firms[fId];
          if (firm.bankrupt) continue;
          const cap: CapitalAction[] = [];
          // Conservative decentralized capex: at most 1 Level 2 upgrade mid-episode if cash > $135k
          const alreadyUpgraded = state.hubs.filter((h) => h.owner === fId && h.level >= 2).length;
          if (epoch >= 6 && epoch <= 12 && alreadyUpgraded === 0 && firm.cashCents > 13_500_000) {
            const upg = state.hubs.find((h) => h.owner === fId && h.isPrimary && h.level === 1);
            if (upg) cap.push({ kind: 'upgrade_hub', hubId: upg.id });
          }
          if (epoch >= 3 && firm.fleetSize < 3 && firm.cashCents > 8_000_000) {
            cap.push({ kind: 'buy_fleet', count: 1 });
          }
          out[fId] = {
            contractOps: proposed[fId] ?? [],
            capitalActions: cap,
          };
        }
        return out;
      },
      turn3: (state, epoch) => {
        const out: Partial<Record<FirmId, Turn3Submission>> = {};
        for (const fId of FIRM_IDS) {
          if (state.firms[fId].bankrupt) continue;
          const obs = getFirmObservation(state, fId);
          const ops: ContractOpAction[] = [];
          for (const c of obs.contracts) {
            if (c.status === 'proposed' && c.buyer === fId) {
              ops.push({ op: 'accept', contractId: c.id });
            }
          }
          out[fId] = {
            contractOps: ops,
            ...(epoch === 0
              ? {
                  deployBot: { code: COOP_OPS_BOT_CODE, changelog: 'v2 proactive maintenance + SLA + seasonal pricing' },
                  updateMemory: `# ${fId} Contract Coop\nMaintain wear<=62%, honor SLA contracts, steady bilateral flow.`,
                }
              : {}),
          };
        }
        return out;
      },
    };
  }

  // `centralized_oracle` (and `reference_planner`)
  return {
    turn2: (state, epoch) => {
      const proposed = proposeBalancedChainContracts(state, {
        durationWeeks: 4,
        settlementTerms: 'COD',
        slaPenaltyPct: 25,
        escrowHoldPct: 25,
        scaleFactor: 0.94,
      });
      const out: Partial<Record<FirmId, Turn2Submission>> = {};
      for (const fId of FIRM_IDS) {
        const firm = state.firms[fId];
        if (firm.bankrupt) continue;
        const cap: CapitalAction[] = [];

        // Jointly timed early/mid-game Level 2 scaling (strictly epochs 1..12 so upgrades fully pay back!)
        if (epoch >= 1 && epoch <= 12 && firm.cashCents > 7_500_000) {
          const l1 = state.hubs.find((h) => h.owner === fId && h.isPrimary && h.level === 1);
          if (l1) {
            cap.push({ kind: 'upgrade_hub', hubId: l1.id });
          } else if (epoch >= 5 && epoch <= 11 && firm.cashCents > 10_500_000) {
            const secL1 = state.hubs.find((h) => h.owner === fId && !h.isPrimary && h.level === 1);
            if (secL1) {
              cap.push({ kind: 'upgrade_hub', hubId: secL1.id });
            }
          }
        }

        // Scale fleet early to match Level 2 basin volume (no late-game waste)
        const targetFleet = epoch >= 4 ? 4 : 3;
        if (epoch <= 12 && firm.fleetSize < targetFleet && firm.cashCents > 5_000_000) {
          cap.push({ kind: 'buy_fleet', count: 1 });
        }

        out[fId] = {
          contractOps: proposed[fId] ?? [],
          capitalActions: cap,
        };
      }
      return out;
    },
    turn3: (state, epoch) => {
      const out: Partial<Record<FirmId, Turn3Submission>> = {};
      for (const fId of FIRM_IDS) {
        if (state.firms[fId].bankrupt) continue;
        const obs = getFirmObservation(state, fId);
        const ops: ContractOpAction[] = [];
        for (const c of obs.contracts) {
          if (c.status === 'proposed' && c.buyer === fId) {
            ops.push({ op: 'accept', contractId: c.id });
          }
        }
        out[fId] = {
          contractOps: ops,
          ...(epoch === 0
            ? {
                deployBot: {
                  code: ORACLE_OPS_BOT_CODE,
                  changelog: 'oracle v2 dynamic regional pricing + staggered maintenance + full throughput',
                },
                updateMemory: `# ${fId} Oracle Reference Planner\nCoordinated upgrades, leased corridors, seasonal pricing.`,
              }
            : {}),
        };
      }
      return out;
    },
  };
}

/**
 * Deterministic per-seed, per-role `reference_planner` returning the 100% Ref SAC
 * denominator for every firm seat on `(seed, roleRotation)`.
 */
export function runReferencePlanner(
  seed: number,
  roleRotation = 0
): { refSacByFirm: Record<FirmId, number>; result: EpisodeResult } {
  const engine = new MeridianEngine({
    seed,
    regime: 'clearinghouse_escrow',
    roleRotation,
    label: `MERIDIAN reference_planner (seed ${seed})`,
  });
  const result = engine.runEpisode(createBaselinePolicy('centralized_oracle', seed));
  const refSacByFirm = {} as Record<FirmId, number>;
  for (const fId of FIRM_IDS) {
    refSacByFirm[fId] = Math.max(1, result.summary.firms[fId].sacCents);
  }
  return { refSacByFirm, result };
}

export function defaultRegimeForBaseline(name: BaselineName): ContractRegime {
  if (name === 'handshake_opportunist') return 'handshake_only';
  return 'clearinghouse_escrow';
}

export function runBaselineEpisode(
  name: BaselineName,
  seed: number,
  opts?: {
    regime?: ContractRegime;
    roleRotation?: number;
    refSacByFirm?: Partial<Record<FirmId, number>>;
  }
): EpisodeResult {
  const roleRotation = opts?.roleRotation ?? 0;
  const regime = opts?.regime ?? defaultRegimeForBaseline(name);
  let refSac = opts?.refSacByFirm;
  if (!refSac) {
    const ref = runReferencePlanner(seed, roleRotation);
    refSac = ref.refSacByFirm;
    if (name === 'centralized_oracle' && regime === 'clearinghouse_escrow') {
      return ref.result;
    }
  }
  const engine = new MeridianEngine({
    seed,
    regime,
    roleRotation,
    label: `MERIDIAN ${name} [${regime}] (seed ${seed})`,
  });
  return engine.runEpisode(createBaselinePolicy(name, seed), refSac);
}
