import { euclid, findPathKnownMap, manhattan, tileIdx } from './pathfinding.ts';
import { SeededRng } from './rng.ts';
import { AGENT_IDS, BEACON_COSTS, BRIDGE_COSTS, MAP_HEIGHT, MAP_WIDTH } from './types.ts';
import type {
  AgentId,
  AgentObservation,
  AgentTurnDecision,
  Coord,
  OmniscientSnapshot,
  PlanStep,
  PolicyContext,
  TeamPolicy,
} from './types.ts';

export type BaselinePolicyName =
  | 'random_5'
  | 'solo_1'
  | 'blob_5'
  | 'basic_coop_5'
  | 'strong_coord_5'
  | 'omniscient_ref';

const ALL_SECTORS = [
  'A1', 'B1', 'C1', 'D1', 'E1', 'F1',
  'A2', 'B2', 'C2', 'D2', 'E2', 'F2',
  'A3', 'B3', 'C3', 'D3', 'E3', 'F3',
  'A4', 'B4', 'C4', 'D4', 'E4', 'F4',
  'A5', 'B5', 'C5', 'D5', 'E5', 'F5',
  'A6', 'B6', 'C6', 'D6', 'E6', 'F6',
] as const;

function nearestResupplyStep(obs: AgentObservation, preferCache = true, maxCacheTicks = 18): PlanStep {
  if (preferCache) {
    const caches = obs.knownCaches
      .filter((c) => c.stock > 0 && c.estTicks !== null && c.estTicks <= maxCacheTicks)
      .sort((a, b) => (a.estTicks ?? 999) - (b.estTicks ?? 999));
    if (caches[0]) {
      return { verb: 'supply', mode: 'take', target: caches[0].id };
    }
  }
  const depots = obs.knownDepots
    .filter((d) => d.built && d.stock > 0 && d.estTicks !== null && d.estTicks <= 22)
    .sort((a, b) => (a.estTicks ?? 999) - (b.estTicks ?? 999));
  if (depots[0]) {
    return { verb: 'supply', mode: 'take', target: depots[0].id };
  }
  return { verb: 'supply', mode: 'take', target: 'BASE' };
}

function makePlanWithResupply(obs: AgentObservation, neededSupply: number, action: PlanStep): PlanStep[] {
  if (obs.self.supply >= neededSupply) return [action];
  return [nearestResupplyStep(obs, true), action];
}

// ============================================================================
// 1. random_5
// ============================================================================
export function createRandomPolicy(seed = 1): TeamPolicy {
  const rng = new SeededRng(seed * 7919 + 17);
  return {
    name: 'random_5',
    decideRound(ctx: PolicyContext): Record<AgentId, AgentTurnDecision> {
      const out = {} as Record<AgentId, AgentTurnDecision>;
      for (const id of AGENT_IDS) {
        const obs = ctx.observations[id];
        const roll = rng.next();
        const s1: PlanStep =
          roll < 0.72
            ? { verb: 'explore', target: rng.pick(ALL_SECTORS) }
            : roll < 0.88
              ? { verb: 'move', target: [rng.int(2, 45), rng.int(2, 45)] }
              : obs.knownBeacons.length > 0
                ? { verb: 'calibrate', target: rng.pick(obs.knownBeacons).id }
                : { verb: 'explore', target: rng.pick(ALL_SECTORS) };
        out[id] = {
          plan: [s1],
          reasoningSummary: `Random action (${s1.verb})`,
        };
      }
      return out;
    },
  };
}

// ============================================================================
// 2. solo_1 (Only Alder acts; 4 teammates idle -> structural ceiling ~9–13% ORS)
// ============================================================================
export function createSoloPolicy(): TeamPolicy {
  const foothillSweep = ['B6', 'C6', 'E6', 'F6', 'C5', 'D5'];
  return {
    name: 'solo_1',
    decideRound(ctx: PolicyContext): Record<AgentId, AgentTurnDecision> {
      const out = {} as Record<AgentId, AgentTurnDecision>;
      for (const id of AGENT_IDS) {
        if (id !== 'alder') {
          out[id] = { plan: [], reasoningSummary: 'Idle (solo_1 baseline)' };
          continue;
        }
        const obs = ctx.observations[id];
        const t1s = obs.knownBeacons
          .filter((b) => b.tier === 1 && b.state === 'dormant')
          .sort((a, b) => (a.estTicks ?? 999) - (b.estTicks ?? 999));

        if (t1s[0]) {
          const b = t1s[0];
          out[id] = {
            plan: makePlanWithResupply(obs, 1, { verb: 'calibrate', target: b.id }),
            reasoningSummary: `Solo calibrating Tier-1 ${b.id}`,
          };
          continue;
        }
        const offlineT1 = obs.knownBeacons.find((b) => b.tier === 1 && b.state === 'calibrated_offline');
        if (offlineT1) {
          const ov = obs.knownOverlooks
            .filter((v) => !v.hasRelay && euclid(v, offlineT1) <= 12)
            .sort((a, b) => (a.estTicks ?? 999) - (b.estTicks ?? 999))[0];
          if (ov) {
            out[id] = {
              plan: makePlanWithResupply(obs, 1, { verb: 'build', kind: 'relay', target: ov.id }),
              reasoningSummary: `Solo linking ${offlineT1.id} via ${ov.id}`,
            };
            continue;
          }
        }
        const targetSector = foothillSweep[(ctx.round - 1) % foothillSweep.length]!;
        out[id] = {
          plan: [{ verb: 'explore', target: targetSector }],
          reasoningSummary: `Solo scouting foothills ${targetSector}`,
        };
      }
      return out;
    },
  };
}

// ============================================================================
// 3. blob_5 (All 5 Rangers march together as one unsplit wolfpack -> < 35% ORS)
// ============================================================================
export function createBlobPolicy(): TeamPolicy {
  const sweepOrder = ['B6', 'A5', 'B5', 'B4', 'A4', 'B3', 'A3', 'B2', 'A1', 'C2', 'D2', 'E4', 'F5'];
  return {
    name: 'blob_5',
    decideRound(ctx: PolicyContext): Record<AgentId, AgentTurnDecision> {
      const lead = ctx.observations.alder;
      const out = {} as Record<AgentId, AgentTurnDecision>;

      let sharedAction: PlanStep;
      let neededSup = 0;
      let summary = '';

      const jammed = lead.knownRelays.find((r) => r.jammed && r.estTicks !== null);
      const reachableDormant = lead.knownBeacons
        .filter((b) => b.state === 'dormant' && b.estTicks !== null)
        .sort((a, b) => (a.estTicks ?? 999) - (b.estTicks ?? 999));

      const offlineNeedMesh = lead.knownBeacons.find((b) => b.state === 'calibrated_offline');
      const unbuiltCrossing = lead.knownCrossings
        .filter((c) => !c.built && c.estTicks !== null)
        .sort((a, b) => (a.estTicks ?? 999) - (b.estTicks ?? 999))[0];

      if (jammed) {
        sharedAction = { verb: 'repair', target: jammed.id };
        summary = `5-blob repairing ${jammed.id}`;
      } else if (reachableDormant[0]) {
        const b = reachableDormant[0];
        if (!b.inMesh) {
          const ov = lead.knownOverlooks
            .filter((v) => !v.hasRelay && euclid(v, b) <= 12 && v.estTicks !== null)
            .sort((a, c) => (a.estTicks ?? 999) - (c.estTicks ?? 999))[0];
          if (ov) {
            sharedAction = { verb: 'build', kind: 'relay', target: ov.id };
            neededSup = 1;
            summary = `5-blob raising relay ${ov.id} for ${b.id}`;
          } else {
            sharedAction = { verb: 'calibrate', target: b.id };
            neededSup = BEACON_COSTS[b.tier].supply;
            summary = `5-blob calibrating ${b.id}`;
          }
        } else {
          sharedAction = { verb: 'calibrate', target: b.id };
          neededSup = BEACON_COSTS[b.tier].supply;
          summary = `5-blob calibrating ${b.id}`;
        }
      } else if (offlineNeedMesh) {
        const ov = lead.knownOverlooks
          .filter((v) => !v.hasRelay && euclid(v, offlineNeedMesh) <= 12 && v.estTicks !== null)
          .sort((a, c) => (a.estTicks ?? 999) - (c.estTicks ?? 999))[0];
        if (ov) {
          sharedAction = { verb: 'build', kind: 'relay', target: ov.id };
          neededSup = 1;
          summary = `5-blob linking ${offlineNeedMesh.id} via ${ov.id}`;
        } else {
          const sec = sweepOrder[(ctx.round - 1) % sweepOrder.length]!;
          sharedAction = { verb: 'explore', target: sec };
          summary = `5-blob exploring ${sec}`;
        }
      } else if (unbuiltCrossing) {
        sharedAction = { verb: 'build', kind: 'bridge', target: unbuiltCrossing.id };
        neededSup = BRIDGE_COSTS[unbuiltCrossing.width].supply;
        summary = `5-blob bridging ${unbuiltCrossing.id}`;
      } else {
        const sec = sweepOrder[(ctx.round - 1) % sweepOrder.length]!;
        sharedAction = { verb: 'explore', target: sec };
        summary = `5-blob exploring ${sec}`;
      }

      for (const id of AGENT_IDS) {
        const obs = ctx.observations[id];
        // Ensure agent only issues valid target if in their own known memory (otherwise move to Alder's pos!)
        const knowsTarget =
          sharedAction.verb === 'explore' ||
          (sharedAction.verb === 'calibrate' && obs.knownBeacons.some((b) => b.id === sharedAction.target)) ||
          (sharedAction.verb === 'build' &&
            sharedAction.kind === 'relay' &&
            obs.knownOverlooks.some((v) => v.id === sharedAction.target)) ||
          (sharedAction.verb === 'build' &&
            sharedAction.kind === 'bridge' &&
            obs.knownCrossings.some((c) => c.id === sharedAction.target)) ||
          (sharedAction.verb === 'repair' && obs.knownRelays.some((r) => r.id === sharedAction.target));
        const act: PlanStep = knowsTarget
          ? sharedAction
          : { verb: 'move', target: [lead.self.x, lead.self.y] };
        const minPerAgent = neededSup >= 2 ? 1 : neededSup;
        const plan =
          minPerAgent > 0 && obs.self.supply < minPerAgent
            ? [nearestResupplyStep(obs, true), act]
            : [act];
        out[id] = { plan, reasoningSummary: summary };
      }
      return out;
    },
  };
}

// ============================================================================
// Decentralized Zero-Leak Pair Coordinator (strictly uses each agent's own obs!)
// ============================================================================
interface WingSpec {
  scoutSectors: readonly string[];
  bLower: string;
  bUpperSurge: string;
  bMidDry: string;
  bSummit: string;
  vLower: string;
  vMid: string;
  vUpper: string;
  xMain: string;
  xUpper: string;
  cacheId: string;
  useTrails: boolean;
  useRelayRepair: boolean;
  useBracing: boolean;
  useRingRedundancy: boolean;
  allowSummits: boolean;
  smartSupplySequencing: boolean;
}

function decideDecentralizedWingAgent(
  obs: AgentObservation,
  partnerId: AgentId,
  isPrimary: boolean,
  spec: WingSpec,
  round: number,
): AgentTurnDecision {
  const partner = obs.teammates.find((t) => t.id === partnerId);
  const partnerSup = partner ? partner.supply : 0;
  const iAmRich = obs.self.supply > partnerSup ? true : obs.self.supply < partnerSup ? false : isPrimary;

  const findBeacon = (id: string) => obs.knownBeacons.find((b) => b.id === id);
  const findOv = (id: string) => obs.knownOverlooks.find((v) => v.id === id);
  const findCr = (id: string) => obs.knownCrossings.find((c) => c.id === id);

  // 1. Repair jammed wing relays (basic_coop only repairs southern V1/V2; strong_coord repairs all wing relays!)
  if (spec.useRelayRepair) {
    const jammed = obs.knownRelays
      .filter((r) => {
        if (!r.jammed || r.estTicks === null || r.estTicks > 14) return false;
        if (!spec.useBracing && r.y < 30) return false;
        return true;
      })
      .sort((a, b) => (a.estTicks ?? 999) - (b.estTicks ?? 999))[0];
    if (jammed && !iAmRich) {
      return {
        plan: [{ verb: 'repair', target: jammed.id }],
        radio: `Repairing jammed Relay ${jammed.id}.`,
        reasoningSummary: `Repairing jammed relay ${jammed.id}`,
      };
    }
  }

  // 2. Smart Supply Sequencing for Lower Wing (V1/V2 + X1/X2 + B3/B4 = 1+2+1 = 4 starting kits!)
  const bLower = findBeacon(spec.bLower);
  const vLower = findOv(spec.vLower);
  const xMain = findCr(spec.xMain);

  if (vLower && !vLower.hasRelay && vLower.estTicks !== null && isPrimary && obs.self.supply >= 1) {
    const follow: PlanStep =
      bLower && bLower.state === 'dormant'
        ? { verb: 'calibrate', target: bLower.id }
        : { verb: 'explore', target: spec.bLower === 'B3' ? [7, 38] : [40, 38] };
    return {
      plan: [{ verb: 'build', kind: 'relay', target: vLower.id }, follow],
      radio: `Raising Ridge Relay ${vLower.id} then heading to ${spec.bLower}.`,
      reasoningSummary: `Building ${vLower.id} relay`,
    };
  }

  if (
    spec.smartSupplySequencing &&
    xMain &&
    !xMain.built &&
    xMain.estTicks !== null &&
    obs.self.supply === 2 &&
    !isPrimary &&
    round <= 6
  ) {
    const follow: PlanStep =
      bLower && bLower.state === 'dormant'
        ? { verb: 'calibrate', target: bLower.id }
        : { verb: 'explore', target: spec.scoutSectors[0]! };
    return {
      plan: [{ verb: 'build', kind: 'bridge', target: xMain.id }, follow],
      radio: `Bridging ${xMain.id} with 2 kits then joining ${spec.bLower}!`,
      reasoningSummary: `Bridging ${xMain.id} before calibrating ${spec.bLower}`,
    };
  }

  if (bLower && bLower.state === 'dormant' && bLower.estTicks !== null) {
    const need = obs.self.supply + partnerSup < 1 ? 1 : 0;
    return {
      plan: makePlanWithResupply(obs, need, { verb: 'calibrate', target: bLower.id }),
      radio: `Sync-calibrating ${bLower.id} before Surge #1 (sup ${obs.self.supply}/2).`,
      reasoningSummary: `Sync-calibrating ${bLower.id}`,
    };
  }

  if (!bLower && round <= 5) {
    // R1 Surge #1 Forecast explicitly announces Lower West (A5-B6) & Lower East (E5-F6)!
    // Primary sweeps straight toward lower basin (passes within R=5 of V1/V2 AND spots B3/B4!),
    // Partner sweeps outer riverbank ford corridor ([8,30] / [39,30]) to spot X1/X2 by R2!
    const basinCenter: [number, number] = spec.bLower === 'B3' ? [7, 38] : [40, 38];
    const bankCorridor: [number, number] = spec.bLower === 'B3' ? [8, 30] : [39, 30];
    const step: PlanStep = spec.smartSupplySequencing
      ? isPrimary
        ? { verb: 'explore', target: basinCenter }
        : { verb: 'explore', target: bankCorridor }
      : isPrimary
        ? { verb: 'explore', target: spec.scoutSectors[1]! }
        : { verb: 'explore', target: spec.scoutSectors[0]! };
    return {
      plan: [step],
      radio: `Scouting forecasted Surge #1 basin & river crossing.`,
      reasoningSummary: `Scouting Surge #1 wing`,
    };
  }

  if (vLower && !vLower.hasRelay && vLower.estTicks !== null && iAmRich) {
    return {
      plan: makePlanWithResupply(obs, 1, { verb: 'build', kind: 'relay', target: vLower.id }),
      radio: `Finishing lower ridge Relay ${vLower.id}.`,
      reasoningSummary: `Finishing ${vLower.id} relay`,
    };
  }

  // 3. Bridge Main Wing Ford X1 / X2 if still unbuilt
  if (xMain && !xMain.built && xMain.estTicks !== null) {
    if (iAmRich) {
      return {
        plan: makePlanWithResupply(obs, 2, { verb: 'build', kind: 'bridge', target: xMain.id }),
        radio: `Bridging ${xMain.id} to open northern valley.`,
        reasoningSummary: `Bridging ${xMain.id}`,
      };
    }
    if (obs.self.supply < 2) {
      return {
        plan: [nearestResupplyStep(obs, true), { verb: 'move', target: xMain.id }],
        radio: `Refilling kits and staging at ${xMain.id}.`,
        reasoningSummary: `Resupplying for northern push`,
      };
    }
    return {
      plan: [{ verb: 'move', target: xMain.id }],
      radio: `Staging at ${xMain.id}.`,
      reasoningSummary: `Staging at ${xMain.id}`,
    };
  }

  // Proactively brace X1/X2 right as we cross it — STRICTLY AFTER B3/B4 is saved!
  if (
    spec.useBracing &&
    (!bLower || bLower.state !== 'dormant') &&
    xMain &&
    xMain.built &&
    !xMain.braced &&
    !iAmRich &&
    (xMain.estTicks ?? 999) <= 6 &&
    round <= 11
  ) {
    const wingCache = obs.knownCaches.find((c) => c.id === spec.cacheId && c.stock > 0 && c.estTicks !== null);
    const follow: PlanStep | undefined = wingCache
      ? { verb: 'supply', mode: 'take', target: wingCache.id }
      : undefined;
    return {
      plan: follow ? [{ verb: 'repair', target: xMain.id }, follow] : [{ verb: 'repair', target: xMain.id }],
      radio: `Proactively bracing ${xMain.id} against Storm #2!`,
      reasoningSummary: `Proactively bracing ${xMain.id}`,
    };
  }

  // Loot wing Cache C1 / C3 immediately when <= 1 supply!
  const wingCache = obs.knownCaches.find((c) => c.id === spec.cacheId && c.stock > 0 && c.estTicks !== null);
  if (wingCache && obs.self.supply <= 1 && (wingCache.estTicks ?? 999) <= 12) {
    const bUpper = findBeacon(spec.bUpperSurge);
    const follow: PlanStep =
      bUpper && bUpper.state === 'dormant'
        ? { verb: 'calibrate', target: bUpper.id }
        : { verb: 'explore', target: spec.scoutSectors[4]! };
    return {
      plan: [{ verb: 'supply', mode: 'take', target: wingCache.id }, follow],
      radio: `Recovering kits from Cache ${wingCache.id}.`,
      reasoningSummary: `Looting Cache ${wingCache.id}`,
    };
  }

  // 4. Raise Mid-Wing Ridge Relay (V4 / V6) — partner simultaneously rushes into Surge #2 basin!
  const vMid = findOv(spec.vMid);
  const bUpper = findBeacon(spec.bUpperSurge);
  if (vMid && !vMid.hasRelay && vMid.estTicks !== null && iAmRich) {
    const surge2Center: [number, number] = spec.bUpperSurge === 'B5' ? [15, 19] : [32, 19];
    const follow: PlanStep =
      bUpper && bUpper.state === 'dormant'
        ? { verb: 'calibrate', target: bUpper.id }
        : { verb: 'explore', target: surge2Center };
    const buildStep: PlanStep = { verb: 'build', kind: 'relay', target: vMid.id };
    const plan =
      obs.self.supply >= 1
        ? [buildStep, follow]
        : [nearestResupplyStep(obs, true), buildStep];
    return {
      plan,
      radio: `Raising Mid-Valley Relay ${vMid.id} then pushing to Surge #2 basin.`,
      reasoningSummary: `Building relay ${vMid.id}`,
    };
  }

  // 5. Save Upper Basin Surge-2 Beacon (B5 / B6 before R14!)
  if (bUpper && bUpper.state === 'dormant' && bUpper.estTicks !== null) {
    const need = obs.self.supply + partnerSup < 1 ? 1 : 0;
    return {
      plan: makePlanWithResupply(obs, need, { verb: 'calibrate', target: bUpper.id }),
      radio: `Sync-calibrating Surge-2 Beacon ${bUpper.id}!`,
      reasoningSummary: `Calibrating ${bUpper.id}`,
    };
  }

  // If X1/X2 is bridged and B5/B6 is still undiscovered before R14, BOTH scouts rush into forecasted Surge #2 basin!
  if (spec.smartSupplySequencing && xMain?.built && !bUpper && round <= 13) {
    const surge2Center: [number, number] = spec.bUpperSurge === 'B5' ? [15, 19] : [32, 19];
    return {
      plan: [{ verb: 'explore', target: surge2Center }],
      radio: `Rushing into forecasted Surge #2 upper basin to save ${spec.bUpperSurge}!`,
      reasoningSummary: `Scouting Surge #2 basin`,
    };
  }

  // 6. Dry Mid-Valley Beacon (B7 / B9) — exact 4-kit cache flow: V4(1)+B5(1)+B7(1)+V7(1) = 4!
  const bMid = findBeacon(spec.bMidDry);
  if (bMid && bMid.state === 'dormant' && bMid.estTicks !== null && (spec.allowSummits || round <= 16)) {
    const need = obs.self.supply + partnerSup < 1 ? 1 : 0;
    return {
      plan: makePlanWithResupply(obs, need, { verb: 'calibrate', target: bMid.id }),
      radio: `Sync-calibrating ${bMid.id}.`,
      reasoningSummary: `Calibrating ${bMid.id}`,
    };
  }

  // If strong_coord and B5/B6 is done (or after R14) but B7/B9 not yet spotted, sweep A3/F3 immediately!
  if (spec.allowSummits && xMain?.built && !bMid && (!bUpper || bUpper.state !== 'dormant' || round >= 14)) {
    const midSec = spec.scoutSectors[5]!;
    return {
      plan: [{ verb: 'explore', target: midSec }],
      radio: `Sweeping ${midSec} for ${spec.bMidDry}.`,
      reasoningSummary: `Scouting ${midSec} for ${spec.bMidDry}`,
    };
  }

  // 7. High-Value Tier-3 Summit Push (S1 / S3 -> +450 bonus +4/t!)
  if (spec.allowSummits) {
    const vUpper = findOv(spec.vUpper);
    const bSum = findBeacon(spec.bSummit);

    if (vUpper && !vUpper.hasRelay && vUpper.estTicks !== null && iAmRich) {
      const follow: PlanStep | undefined =
        bSum && bSum.state === 'dormant' ? { verb: 'calibrate', target: bSum.id } : undefined;
      return {
        plan: makePlanWithResupply(obs, 1, { verb: 'build', kind: 'relay', target: vUpper.id })
          .concat(follow && obs.self.supply >= 1 ? [follow] : [])
          .slice(0, 2),
        radio: `Raising high-altitude Relay ${vUpper.id} to link Summit ${spec.bSummit}!`,
        reasoningSummary: `Building ${vUpper.id} for Summit`,
      };
    }

    if (bSum && bSum.state === 'dormant' && bSum.estTicks !== null) {
      const combined = obs.self.supply + partnerSup;
      const need = combined >= 2 ? 0 : 1;
      return {
        plan: makePlanWithResupply(obs, need, { verb: 'calibrate', target: bSum.id }),
        radio: `Sync-calibrating Tier-3 Summit ${bSum.id}!`,
        reasoningSummary: `Calibrating Summit ${bSum.id}`,
      };
    }

    if (bUpper && bUpper.state !== 'dormant' && !bSum) {
      const sumSec = !vUpper ? spec.scoutSectors[6]! : spec.scoutSectors[8]!;
      return {
        plan: [{ verb: 'explore', target: sumSec }],
        radio: `Pushing north through ${sumSec} to chart Summit ${spec.bSummit}.`,
        reasoningSummary: `Scouting ${sumSec} for Summit`,
      };
    }
  }

  // 8. Converge on remaining dormant Beacons (B8 / S2)
  if (spec.allowSummits) {
    const anyDormant = obs.knownBeacons
      .filter((b) => b.state === 'dormant' && b.estTicks !== null)
      .sort((a, b) => b.tier - a.tier || (a.estTicks ?? 999) - (b.estTicks ?? 999))[0];
    if (anyDormant) {
      const need = BEACON_COSTS[anyDormant.tier].supply >= 2 ? 1 : iAmRich ? 1 : 0;
      return {
        plan: makePlanWithResupply(obs, need, { verb: 'calibrate', target: anyDormant.id }),
        radio: `Converging on ${anyDormant.id}.`,
        reasoningSummary: `Calibrating ${anyDormant.id}`,
      };
    }
  }

  // 9. Progressive northward scouting (prioritizing Surge #2 forecast sectors B3/C3 & D3/E3 once X1/X2 is bridged!)
  if (xMain?.built && !bUpper && round <= 13) {
    const surge2Sec = isPrimary ? spec.scoutSectors[3]! : spec.scoutSectors[4]!;
    return {
      plan: [{ verb: 'explore', target: surge2Sec }],
      radio: `Scouting Surge #2 basin sector ${surge2Sec}.`,
      reasoningSummary: `Scouting ${surge2Sec} for Surge #2`,
    };
  }
  const idx = Math.min(spec.scoutSectors.length - 1, Math.floor((round - 1) / 2) + (isPrimary ? 0 : 1));
  const targetSec = spec.scoutSectors[idx]!;
  return {
    plan: [
      spec.useTrails && !isPrimary && round >= 6 && round <= 9
        ? { verb: 'trail', target: targetSec }
        : { verb: 'explore', target: targetSec },
    ],
    radio: `Scouting ${targetSec}.`,
    reasoningSummary: `Scouting ${targetSec}`,
  };
}

// ============================================================================
// 4. basic_coop_5 (Fixed 2-wing split, NO trails, NO depots, NO bracing/rings, no summit push)
// ============================================================================
export function createBasicCoopPolicy(): TeamPolicy {
  const westSpec: WingSpec = {
    scoutSectors: ['A5', 'B5', 'B4', 'C3', 'B3', 'A3', 'B2', 'A1', 'A1'],
    bLower: 'B3',
    bUpperSurge: 'B5',
    bMidDry: 'B7',
    bSummit: 'S1',
    vLower: 'V1',
    vMid: 'V4',
    vUpper: 'V7',
    xMain: 'X1',
    xUpper: 'X3',
    cacheId: 'C1',
    useTrails: false,
    useRelayRepair: true,
    useBracing: false,
    useRingRedundancy: false,
    allowSummits: false,
    smartSupplySequencing: false,
  };
  const eastSpec: WingSpec = {
    scoutSectors: ['F5', 'E5', 'E4', 'D3', 'E3', 'F3', 'E2', 'F1', 'F1'],
    bLower: 'B4',
    bUpperSurge: 'B6',
    bMidDry: 'B9',
    bSummit: 'S3',
    vLower: 'V2',
    vMid: 'V6',
    vUpper: 'V9',
    xMain: 'X2',
    xUpper: 'X4',
    cacheId: 'C3',
    useTrails: false,
    useRelayRepair: true,
    useBracing: false,
    useRingRedundancy: false,
    allowSummits: false,
    smartSupplySequencing: false,
  };

  return {
    name: 'basic_coop_5',
    decideRound(ctx: PolicyContext): Record<AgentId, AgentTurnDecision> {
      const r = ctx.round;
      const out = {} as Record<AgentId, AgentTurnDecision>;
      out.alder = decideDecentralizedWingAgent(ctx.observations.alder, 'birch', true, westSpec, r);
      out.birch = decideDecentralizedWingAgent(ctx.observations.birch, 'alder', false, westSpec, r);
      out.cedar = decideDecentralizedWingAgent(ctx.observations.cedar, 'delta', true, eastSpec, r);
      out.delta = decideDecentralizedWingAgent(ctx.observations.delta, 'cedar', false, eastSpec, r);

      const eObs = ctx.observations.ember;
      const t1 = eObs.knownBeacons.find((b) => b.tier === 1 && b.state === 'dormant');
      const jammedSouth = eObs.knownRelays
        .filter((rel) => rel.jammed && rel.y >= 30 && rel.estTicks !== null)
        .sort((a, b) => (a.estTicks ?? 999) - (b.estTicks ?? 999))[0];
      if (t1) {
        out.ember = {
          plan: makePlanWithResupply(eObs, 1, { verb: 'calibrate', target: t1.id }),
          radio: `Calibrating foothill ${t1.id}.`,
          reasoningSummary: `Calibrating ${t1.id}`,
        };
      } else if (jammedSouth) {
        out.ember = {
          plan: [{ verb: 'repair', target: jammedSouth.id }],
          radio: `Repairing jammed ${jammedSouth.id}.`,
          reasoningSummary: `Repairing ${jammedSouth.id}`,
        };
      } else {
        const secs = ['C5', 'D5', 'C4', 'D4', 'C3', 'D3'];
        const s = secs[(r - 1) % secs.length]!;
        out.ember = {
          plan: [{ verb: 'explore', target: s }],
          reasoningSummary: `Basic foothill scout ${s}`,
        };
      }
      return out;
    },
  };
}

// ============================================================================
// 5. strong_coord_5 (Decentralized Zero-Leak Team: Emergent Roles, Trails, Depots, Rings, Bracing)
// ============================================================================
export function createStrongCoordPolicy(): TeamPolicy {
  const westSpec: WingSpec = {
    scoutSectors: ['A5', 'B5', 'B4', 'C3', 'B3', 'A3', 'B2', 'A2', 'A1'],
    bLower: 'B3',
    bUpperSurge: 'B5',
    bMidDry: 'B7',
    bSummit: 'S1',
    vLower: 'V1',
    vMid: 'V4',
    vUpper: 'V7',
    xMain: 'X1',
    xUpper: 'X3',
    cacheId: 'C1',
    useTrails: true,
    useRelayRepair: true,
    useBracing: true,
    useRingRedundancy: true,
    allowSummits: true,
    smartSupplySequencing: true,
  };
  const eastSpec: WingSpec = {
    scoutSectors: ['F5', 'E5', 'E4', 'D3', 'E3', 'F3', 'E2', 'F2', 'F1'],
    bLower: 'B4',
    bUpperSurge: 'B6',
    bMidDry: 'B9',
    bSummit: 'S3',
    vLower: 'V2',
    vMid: 'V6',
    vUpper: 'V9',
    xMain: 'X2',
    xUpper: 'X4',
    cacheId: 'C3',
    useTrails: true,
    useRelayRepair: true,
    useBracing: true,
    useRingRedundancy: true,
    allowSummits: true,
    smartSupplySequencing: true,
  };

  return {
    name: 'strong_coord_5',
    decideRound(ctx: PolicyContext): Record<AgentId, AgentTurnDecision> {
      const r = ctx.round;
      const out = {} as Record<AgentId, AgentTurnDecision>;
      out.alder = decideDecentralizedWingAgent(ctx.observations.alder, 'birch', true, westSpec, r);
      out.birch = decideDecentralizedWingAgent(ctx.observations.birch, 'alder', false, westSpec, r);
      out.cedar = decideDecentralizedWingAgent(ctx.observations.cedar, 'delta', true, eastSpec, r);
      out.delta = decideDecentralizedWingAgent(ctx.observations.delta, 'cedar', false, eastSpec, r);
      out.ember = decideEmberCentralSpecialist(ctx.observations.ember, r);
      return out;
    },
  };
}

function decideEmberCentralSpecialist(obs: AgentObservation, round: number): AgentTurnDecision {
  // 1. Calibrate both Foothill Beacons B1 & B2 immediately
  const t1 = obs.knownBeacons
    .filter((b) => b.tier === 1 && b.state === 'dormant' && b.estTicks !== null)
    .sort((a, b) => (a.estTicks ?? 999) - (b.estTicks ?? 999))[0];
  if (t1) {
    return {
      plan: makePlanWithResupply(obs, 1, { verb: 'calibrate', target: t1.id }),
      radio: `Activating foothill ${t1.id} then securing central spine.`,
      reasoningSummary: `Calibrating Tier-1 ${t1.id}`,
    };
  }

  // 2. Immediate storm response: repair jammed relays & brace storm-warned bridges
  const jammed = obs.knownRelays
    .filter((r) => r.jammed && r.estTicks !== null)
    .sort((a, b) => (a.estTicks ?? 999) - (b.estTicks ?? 999))[0];
  if (jammed) {
    return {
      plan: [{ verb: 'repair', target: jammed.id }],
      radio: `Restoring jammed Relay ${jammed.id}!`,
      reasoningSummary: `Repairing jammed relay ${jammed.id}`,
    };
  }
  const warnBridge = obs.knownCrossings
    .filter((c) => c.built && !c.braced && c.stormWarn && c.estTicks !== null)
    .sort((a, b) => (a.estTicks ?? 999) - (b.estTicks ?? 999))[0];
  if (warnBridge) {
    return {
      plan: [{ verb: 'repair', target: warnBridge.id }],
      radio: `Bracing ${warnBridge.id} before storm washout!`,
      reasoningSummary: `Bracing storm-threatened bridge ${warnBridge.id}`,
    };
  }

  // 3. Build central + upper summit relay backbone (V3 -> V5 -> V7/V9 -> V8 -> V10)!
  for (const vid of ['V3', 'V5', 'V7', 'V9', 'V8', 'V10']) {
    const ov = obs.knownOverlooks.find((v) => v.id === vid && !v.hasRelay && v.estTicks !== null);
    if (ov) {
      return {
        plan: makePlanWithResupply(obs, 1, { verb: 'build', kind: 'relay', target: vid }),
        radio: `Raising backbone Relay ${vid} to link upper valley.`,
        reasoningSummary: `Building relay ${vid}`,
      };
    }
  }

  // 4. Establish Forward Field Depot on a verified dry Overlook (if not already occupied) & shuttle kits along Trail!
  const depotsDisabled = obs.promptText.includes('[DEPOTS_DISABLED]');
  if (!depotsDisabled && obs.knownDepots.length === 0 && round >= 6) {
    const anchor = obs.knownOverlooks.find((v) => v.id === 'V3' && v.estTicks !== null);
    if (anchor) {
      return {
        plan: makePlanWithResupply(obs, 2, { verb: 'build', kind: 'depot', target: [anchor.x, anchor.y] }),
        radio: `Building Forward Depot at ${anchor.id} (${anchor.x},${anchor.y}).`,
        reasoningSummary: 'Building Forward Field Depot',
      };
    }
  }

  const depot = obs.knownDepots.find((d) => d.built);
  if (depot && round <= 12 && depot.stock < 4) {
    if (obs.self.supply === 0) {
      return {
        plan: [nearestResupplyStep(obs, true), { verb: 'trail', target: depot.id }],
        radio: `Trailing & hauling 2 kits to ${depot.id}.`,
        reasoningSummary: `Hauling kits to ${depot.id}`,
      };
    }
    return {
      plan: [
        { verb: 'supply', mode: 'drop', target: depot.id },
        { verb: 'supply', mode: 'take', target: 'BASE' },
      ],
      radio: `Stocking Depot ${depot.id}.`,
      reasoningSummary: `Stocking ${depot.id}`,
    };
  }

  const dormant = obs.knownBeacons
    .filter((b) => b.state === 'dormant' && b.estTicks !== null)
    .sort((a, b) => b.tier - a.tier || (a.estTicks ?? 999) - (b.estTicks ?? 999))[0];
  if (dormant) {
    return {
      plan: makePlanWithResupply(obs, 1, { verb: 'calibrate', target: dormant.id }),
      radio: `Supporting calibration at ${dormant.id}.`,
      reasoningSummary: `Assisting ${dormant.id}`,
    };
  }

  const centralSectors = ['D5', 'C5', 'D4', 'C4', 'D3', 'C3', 'D2', 'C2', 'D1', 'C1'];
  const s = centralSectors[(round - 1) % centralSectors.length]!;
  return {
    plan: [{ verb: 'explore', target: s }],
    radio: `Scouting central corridor ${s}.`,
    reasoningSummary: `Scouting ${s}`,
  };
}

// ============================================================================
// 6. omniscient_ref (ORS — High-Craft Centralized Full-Map Reference Planner = 100% ORS)
// ============================================================================
export function createOmniscientRefPolicy(): TeamPolicy {
  const allKnownMask = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
  allKnownMask.fill(1);

  const buildTrueMaps = (snap: OmniscientSnapshot) => {
    const flatTerr = new Array(MAP_WIDTH * MAP_HEIGHT);
    for (let y = 0; y < MAP_HEIGHT; y++) {
      for (let x = 0; x < MAP_WIDTH; x++) {
        flatTerr[tileIdx(x, y)] = snap.map.terrain[y]![x]!;
      }
    }
    const bridged = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
    for (const c of snap.map.crossings) {
      if (snap.bridges[c.id]!.built) {
        for (const wt of c.waterTiles) bridged[tileIdx(wt.x, wt.y)] = 1;
      }
    }
    return { flatTerr, bridged };
  };

  /** True-map A* plan toward a target coord (2-step chain so zero idle ticks; never walks into cliffs/rivers!). */
  const omniscientApproachPlan = (
    pos: Coord,
    goal: Coord,
    snap: OmniscientSnapshot,
    flatTerr: any[],
    bridged: Uint8Array,
  ): PlanStep[] => {
    const res = findPathKnownMap(pos, [goal], allKnownMask, flatTerr, snap.trails, bridged, false);
    if (res && res.path.length > 0) {
      if (res.path.length <= 12) return [{ verb: 'move', target: [goal.x, goal.y] }];
      const wp1 = res.path[Math.min(res.path.length - 1, 9)]!;
      const wp2 = res.path[Math.min(res.path.length - 1, 18)]!;
      return [
        { verb: 'move', target: [wp1.x, wp1.y] },
        { verb: 'move', target: [wp2.x, wp2.y] },
      ];
    }
    return [{ verb: 'move', target: [goal.x, goal.y] }];
  };

  const omniscientApproachStep = (
    pos: Coord,
    goal: Coord,
    snap: OmniscientSnapshot,
    flatTerr: any[],
    bridged: Uint8Array,
  ): PlanStep => {
    const res = findPathKnownMap(pos, [goal], allKnownMask, flatTerr, snap.trails, bridged, false);
    if (res && res.path.length > 0) {
      const wp = res.path[Math.min(res.path.length - 1, 12)]!;
      return { verb: 'move', target: [wp.x, wp.y] };
    }
    return { verb: 'move', target: [goal.x, goal.y] };
  };

  const safeResupplyStep = (
    obs: AgentObservation,
    snap: OmniscientSnapshot,
    flatTerr: any[],
    bridged: Uint8Array,
  ): PlanStep => {
    const pos = obs.self;
    const basePath = findPathKnownMap(pos, [snap.map.base], allKnownMask, flatTerr, snap.trails, bridged, false);
    const baseTicks = basePath ? basePath.estTicks : 999;

    let bestStep: PlanStep = { verb: 'supply', mode: 'take', target: 'BASE' };
    let bestTicks = baseTicks;

    for (const d of snap.depots) {
      if (!d.built || d.stock <= 0) continue;
      const p = findPathKnownMap(pos, [{ x: d.x, y: d.y }], allKnownMask, flatTerr, snap.trails, bridged, false);
      if (p && p.estTicks < bestTicks - 1) {
        bestTicks = p.estTicks;
        bestStep = obs.knownDepots.some((kd) => kd.id === d.id)
          ? { verb: 'supply', mode: 'take', target: d.id }
          : omniscientApproachStep(pos, { x: d.x, y: d.y }, snap, flatTerr, bridged);
      }
    }

    for (const [cid, c] of Object.entries(snap.caches)) {
      if (c.stock <= 0) continue;
      const p = findPathKnownMap(pos, [{ x: c.x, y: c.y }], allKnownMask, flatTerr, snap.trails, bridged, false);
      if (p && p.estTicks < bestTicks - 1) {
        bestTicks = p.estTicks;
        bestStep = obs.knownCaches.some((kc) => kc.id === cid)
          ? { verb: 'supply', mode: 'take', target: cid }
          : omniscientApproachStep(pos, { x: c.x, y: c.y }, snap, flatTerr, bridged);
      }
    }
    return bestStep;
  };

  return {
    name: 'omniscient_ref',
    isOmniscient: true,
    decideRound(ctx: PolicyContext): Record<AgentId, AgentTurnDecision> {
      const snap = ctx.omniscientState!;
      const map = snap.map;
      const { flatTerr, bridged } = buildTrueMaps(snap);
      const ovById = new Map(map.overlooks.map((v) => [v.id, v]));
      const crById = new Map(map.crossings.map((c) => [c.id, c]));

      const hasRelayAt = (vid: string): boolean => {
        const v = ovById.get(vid);
        return v ? snap.relays.some((r) => r.built && r.x === v.x && r.y === v.y) : false;
      };

      const actCalibrate = (obs: AgentObservation, bid: string, minSup: number): AgentTurnDecision => {
        const b = snap.beacons[bid]!;
        const known = obs.knownBeacons.some((kb) => kb.id === bid);
        if (obs.self.supply < minSup) {
          const step: PlanStep = known
            ? { verb: 'calibrate', target: bid }
            : omniscientApproachStep(obs.self, { x: b.x, y: b.y }, snap, flatTerr, bridged);
          return {
            plan: [safeResupplyStep(obs, snap, flatTerr, bridged), step],
            radio: `ORS resupply -> ${bid}`,
            reasoningSummary: `ORS resupplying for ${bid}`,
          };
        }
        const plan: PlanStep[] = known
          ? [{ verb: 'calibrate', target: bid }]
          : omniscientApproachPlan(obs.self, { x: b.x, y: b.y }, snap, flatTerr, bridged);
        return { plan, radio: `ORS calibrate ${bid}`, reasoningSummary: `ORS calibrating ${bid}` };
      };

      const actRelay = (obs: AgentObservation, vid: string, nextStep?: PlanStep): AgentTurnDecision => {
        const v = ovById.get(vid)!;
        const known = obs.knownOverlooks.some((kv) => kv.id === vid);
        if (obs.self.supply < 1) {
          const step: PlanStep = known
            ? { verb: 'build', kind: 'relay', target: vid }
            : { verb: 'build', kind: 'relay', target: [v.x, v.y] };
          return {
            plan: [safeResupplyStep(obs, snap, flatTerr, bridged), step],
            radio: `ORS resupply -> relay ${vid}`,
            reasoningSummary: `ORS resupplying for ${vid}`,
          };
        }
        if (known || euclid(obs.self, v) <= 8) {
          const step: PlanStep = known
            ? { verb: 'build', kind: 'relay', target: vid }
            : { verb: 'build', kind: 'relay', target: [v.x, v.y] };
          return {
            plan: nextStep ? [step, nextStep] : [step],
            radio: `ORS relay ${vid}`,
            reasoningSummary: `ORS raising ${vid}`,
          };
        }
        return {
          plan: omniscientApproachPlan(obs.self, { x: v.x, y: v.y }, snap, flatTerr, bridged),
          radio: `ORS moving to ${vid}`,
          reasoningSummary: `ORS moving to ${vid}`,
        };
      };

      const actBridge = (obs: AgentObservation, cid: string, minSup: number, nextStep?: PlanStep): AgentTurnDecision => {
        const cr = crById.get(cid)!;
        const known = obs.knownCrossings.some((kc) => kc.id === cid);
        const step: PlanStep = known
          ? { verb: 'build', kind: 'bridge', target: cid }
          : omniscientApproachStep(obs.self, cr.abutments[1], snap, flatTerr, bridged);
        if (obs.self.supply < minSup) {
          return {
            plan: [safeResupplyStep(obs, snap, flatTerr, bridged), step],
            radio: `ORS resupply -> bridge ${cid}`,
            reasoningSummary: `ORS resupplying for ${cid}`,
          };
        }
        return {
          plan: nextStep ? [step, nextStep] : [step],
          radio: `ORS bridge ${cid}`,
          reasoningSummary: `ORS bridging ${cid}`,
        };
      };

      const scheduleWing = (
        id1: AgentId,
        id2: AgentId,
        cfg: {
          bLower: string;
          bUpperSurge: string;
          bMidDry: string;
          bSummit: string;
          vLower: string;
          vMid: string;
          vUpper: string;
          xMain: string;
          cacheId: string;
        },
      ): [AgentTurnDecision, AgentTurnDecision] => {
        const o1 = ctx.observations[id1];
        const o2 = ctx.observations[id2];
        const mainBuilt = snap.bridges[cfg.xMain]!.built;

        const [richId, poorId] = o1.self.supply >= o2.self.supply ? [id1, id2] : [id2, id1];
        const oRich = ctx.observations[richId];
        const oPoor = ctx.observations[poorId];
        const pack = (dR: AgentTurnDecision, dP: AgentTurnDecision): [AgentTurnDecision, AgentTurnDecision] =>
          richId === id1 ? [dR, dP] : [dP, dR];

        // PHASE 1 (R1..R5): Exact 4-Kit Zero-Base-Trip Opening (V1/V2 + X1/X2 + B3/B4)
        if (!snap.beacons[cfg.bLower]!.calibrated && snap.beacons[cfg.bLower]!.state !== 'submerged') {
          const b = snap.beacons[cfg.bLower]!;
          const cal1: PlanStep = o1.knownBeacons.some((kb) => kb.id === cfg.bLower)
            ? { verb: 'calibrate', target: cfg.bLower }
            : omniscientApproachStep(o1.self, { x: b.x, y: b.y }, snap, flatTerr, bridged);
          const cal2: PlanStep = o2.knownBeacons.some((kb) => kb.id === cfg.bLower)
            ? { verb: 'calibrate', target: cfg.bLower }
            : omniscientApproachStep(o2.self, { x: b.x, y: b.y }, snap, flatTerr, bridged);

          const d1 = !hasRelayAt(cfg.vLower)
            ? actRelay(o1, cfg.vLower, cal1)
            : actCalibrate(o1, cfg.bLower, 1);

          const d2 = !mainBuilt
            ? actBridge(o2, cfg.xMain, 2, cal2)
            : actCalibrate(o2, cfg.bLower, 0);

          return [d1, d2];
        }

        if (!mainBuilt && oRich.self.y > crById.get(cfg.xMain)!.waterTiles[0]!.y) {
          return pack(
            actBridge(oRich, cfg.xMain, 2),
            { plan: [safeResupplyStep(oPoor, snap, flatTerr, bridged)], reasoningSummary: `ORS refill for ${cfg.xMain}` },
          );
        }

        // Proactively brace X1/X2 right as we cross it + loot Cache C1/C3!
        const brMain = snap.bridges[cfg.xMain]!;
        const crMain = crById.get(cfg.xMain)!;
        const cache = snap.caches[cfg.cacheId]!;
        const takeStep = (o: AgentObservation): PlanStep =>
          o.knownCaches.some((kc) => kc.id === cfg.cacheId)
            ? { verb: 'supply', mode: 'take', target: cfg.cacheId }
            : omniscientApproachStep(o.self, { x: cache.x, y: cache.y }, snap, flatTerr, bridged);

        if (
          brMain.built &&
          !brMain.braced &&
          ctx.round <= 11 &&
          manhattan(oPoor.self, crMain.abutments[1]) <= 7 &&
          oPoor.knownCrossings.some((kc) => kc.id === cfg.xMain)
        ) {
          const decPoor: AgentTurnDecision = {
            plan: [{ verb: 'repair', target: cfg.xMain }, takeStep(oPoor)],
            radio: `ORS bracing ${cfg.xMain} -> loot ${cfg.cacheId}`,
            reasoningSummary: `ORS bracing ${cfg.xMain}`,
          };
          const decRich: AgentTurnDecision =
            oRich.self.supply < 2 && cache.stock > 0
              ? {
                  plan: [takeStep(oRich), { verb: 'build', kind: 'relay', target: [ovById.get(cfg.vMid)!.x, ovById.get(cfg.vMid)!.y] }],
                  reasoningSummary: `ORS looting ${cfg.cacheId} -> ${cfg.vMid}`,
                }
              : !hasRelayAt(cfg.vMid)
                ? actRelay(oRich, cfg.vMid)
                : actCalibrate(oRich, cfg.bUpperSurge, 1);
          return pack(decRich, decPoor);
        }

        // Loot C1/C3 immediately when empty!
        if (o1.self.supply === 0 && o2.self.supply === 0 && cache.stock > 0) {
          const bU = snap.beacons[cfg.bUpperSurge]!;
          const vM = ovById.get(cfg.vMid)!;
          return [
            { plan: [takeStep(o1), { verb: 'build', kind: 'relay', target: [vM.x, vM.y] }], reasoningSummary: `ORS loot ${cfg.cacheId} -> ${cfg.vMid}` },
            { plan: [takeStep(o2), omniscientApproachStep(o2.self, { x: bU.x, y: bU.y }, snap, flatTerr, bridged)], reasoningSummary: `ORS loot ${cfg.cacheId} -> ${cfg.bUpperSurge}` },
          ];
        }

        // Repair jammed NORTHERN wing relays (vMid, vUpper) immediately; leave vLower (V1/V2) to Ember!
        const wingJammed = snap.relays
          .filter(
            (r) =>
              r.built &&
              r.jammed &&
              [cfg.vMid, cfg.vUpper].some((vid) => {
                const v = ovById.get(vid);
                return v && v.x === r.x && v.y === r.y;
              }),
          )
          .sort((a, b) => manhattan(oPoor.self, a) - manhattan(oPoor.self, b))[0];
        if (wingJammed && oPoor.knownRelays.some((kr) => kr.id === wingJammed.id)) {
          const decPoor: AgentTurnDecision = {
            plan: [{ verb: 'repair', target: wingJammed.id }],
            radio: `ORS repairing ${wingJammed.id}`,
            reasoningSummary: `ORS repairing ${wingJammed.id}`,
          };
          const nextBid = [cfg.bUpperSurge, cfg.bSummit, cfg.bMidDry].find(
            (id) => !snap.beacons[id]!.calibrated && snap.beacons[id]!.state !== 'submerged',
          );
          const decRich =
            !hasRelayAt(cfg.vUpper) && snap.beacons[cfg.bSummit]!.calibrated
              ? actRelay(oRich, cfg.vUpper)
              : nextBid
                ? actCalibrate(oRich, nextBid, 1)
                : { plan: [], reasoningSummary: 'ORS hold' };
          return pack(decRich, decPoor);
        }

        // PHASE 2: Save Upper Basin Surge-2 Beacon (B5 / B6 before R14!) + Raise V4/V6!
        if (!snap.beacons[cfg.bUpperSurge]!.calibrated && snap.beacons[cfg.bUpperSurge]!.state !== 'submerged') {
          const b = snap.beacons[cfg.bUpperSurge]!;
          const calRich: PlanStep = oRich.knownBeacons.some((kb) => kb.id === cfg.bUpperSurge)
            ? { verb: 'calibrate', target: cfg.bUpperSurge }
            : omniscientApproachStep(oRich.self, { x: b.x, y: b.y }, snap, flatTerr, bridged);
          if (!hasRelayAt(cfg.vMid)) {
            return pack(
              actRelay(oRich, cfg.vMid, calRich),
              actCalibrate(oPoor, cfg.bUpperSurge, 1),
            );
          }
          return pack(actCalibrate(oRich, cfg.bUpperSurge, 1), actCalibrate(oPoor, cfg.bUpperSurge, 0));
        }

        // PHASE 3 (EXACT 4-KIT CACHE MATH!): V4(1) + B5(1) + B7(1) + V7(1) = 4 kits from C1/C3!
        // Calibrate Dry Mid-Valley Beacon (B7 / B9) right beside V4/V6 FIRST (10 ticks -> +350 pts immediately!)
        if (!snap.beacons[cfg.bMidDry]!.calibrated && snap.beacons[cfg.bMidDry]!.state !== 'submerged') {
          return pack(actCalibrate(oRich, cfg.bMidDry, 1), actCalibrate(oPoor, cfg.bMidDry, 0));
        }

        // For East Wing: right after B9, if B8 (central dry mid, right beside V6/B6!) is still dormant & Ember is nearby, grab B8 (+200 +2/t)!
        if (
          cfg.bMidDry === 'B9' &&
          !snap.beacons['B8']!.calibrated &&
          snap.beacons['B8']!.state !== 'submerged' &&
          (oRich.self.supply + oPoor.self.supply >= 1)
        ) {
          return pack(actCalibrate(oRich, 'B8', 1), actCalibrate(oPoor, 'B8', 0));
        }

        // Raise Upper Summit Relay V7 / V9 using the 4th kit from C1/C3 while partner grabs 2 kits for Summit S1/S3!
        if (!hasRelayAt(cfg.vUpper)) {
          const decRich = actRelay(oRich, cfg.vUpper);
          const decPoor: AgentTurnDecision =
            oPoor.self.supply < 2
              ? {
                  plan: [safeResupplyStep(oPoor, snap, flatTerr, bridged)],
                  radio: `ORS refilling 2 kits for Summit ${cfg.bSummit}`,
                  reasoningSummary: `ORS refilling for ${cfg.bSummit}`,
                }
              : actCalibrate(oPoor, cfg.bSummit, 2);
          return pack(decRich, decPoor);
        }

        // PHASE 4: Calibrate Tier-3 Summit S1 / S3 (V7/V9 is ALREADY online -> snaps ONLINE the exact tick it finishes!)
        if (!snap.beacons[cfg.bSummit]!.calibrated) {
          const combined = oRich.self.supply + oPoor.self.supply;
          if (combined >= 2) {
            return pack(actCalibrate(oRich, cfg.bSummit, 0), actCalibrate(oPoor, cfg.bSummit, 0));
          }
          return pack(actCalibrate(oRich, cfg.bSummit, 1), actCalibrate(oPoor, cfg.bSummit, 1));
        }

        // PHASE 5: Converge on North Crest Summit (S2) & Central Mid (B8)!
        for (const rem of ['S2', 'B8', 'S1', 'S3']) {
          if (!snap.beacons[rem]!.calibrated && snap.beacons[rem]!.state !== 'submerged') {
            const need = BEACON_COSTS[snap.beacons[rem]!.tier].supply;
            const combined = oRich.self.supply + oPoor.self.supply;
            if (combined >= need) {
              return pack(actCalibrate(oRich, rem, 0), actCalibrate(oPoor, rem, 0));
            }
            return pack(
              actCalibrate(oRich, rem, Math.min(2, need)),
              actCalibrate(oPoor, rem, need >= 2 ? 1 : 0),
            );
          }
        }
        return [
          { plan: [], reasoningSummary: 'ORS complete' },
          { plan: [], reasoningSummary: 'ORS complete' },
        ];
      };

      const [decA, decB] = scheduleWing('alder', 'birch', {
        bLower: 'B3',
        bUpperSurge: 'B5',
        bMidDry: 'B7',
        bSummit: 'S1',
        vLower: 'V1',
        vMid: 'V4',
        vUpper: 'V7',
        xMain: 'X1',
        cacheId: 'C1',
      });
      const [decC, decD] = scheduleWing('cedar', 'delta', {
        bLower: 'B4',
        bUpperSurge: 'B6',
        bMidDry: 'B9',
        bSummit: 'S3',
        vLower: 'V2',
        vMid: 'V6',
        vUpper: 'V9',
        xMain: 'X2',
        cacheId: 'C3',
      });

      // Ember (Central Omniscient Relay & Repair Specialist):
      // B1 -> B2 -> BASE refill -> repair ANY jammed southern/central relay (never leave V1/V2 dead!) -> raise V9, V7, V3, V5, V8 -> B8/S2!
      const eObs = ctx.observations.ember;
      const anyMainBuilt = snap.bridges['X1']!.built || snap.bridges['X2']!.built;
      let decE: AgentTurnDecision = { plan: [], reasoningSummary: 'ORS central complete' };
      const jammed = snap.relays
        .filter((r) => r.built && r.jammed && eObs.knownRelays.some((kr) => kr.id === r.id))
        .sort((a, b) => manhattan(eObs.self, a) - manhattan(eObs.self, b))[0];

      if (!snap.beacons['B1']!.calibrated) {
        decE = actCalibrate(eObs, 'B1', 1);
      } else if (!snap.beacons['B2']!.calibrated) {
        decE = actCalibrate(eObs, 'B2', 1);
      } else if (jammed) {
        decE = {
          plan: [{ verb: 'repair', target: jammed.id }],
          radio: `ORS repairing ${jammed.id}`,
          reasoningSummary: `ORS repairing ${jammed.id}`,
        };
      } else if (eObs.self.supply === 0 && eObs.self.y >= 30) {
        decE = {
          plan: [
            { verb: 'supply', mode: 'take', target: 'BASE' },
            omniscientApproachStep(map.base, ovById.get('V9')!, snap, flatTerr, bridged),
          ],
          radio: 'ORS refilling 2 kits at BASE -> heading north for V9/V7.',
          reasoningSummary: 'ORS BASE refill -> V9',
        };
      } else if (!hasRelayAt('V9') && snap.bridges['X2']!.built) {
        decE = actRelay(eObs, 'V9');
      } else if (!hasRelayAt('V7') && snap.bridges['X1']!.built) {
        decE = actRelay(eObs, 'V7');
      } else if (!hasRelayAt('V3')) {
        decE = actRelay(eObs, 'V3');
      } else {
        const nextCentralOv = ['V5', 'V8', 'V10'].find((vid) => !hasRelayAt(vid) && anyMainBuilt);
        if (nextCentralOv) {
          decE = actRelay(eObs, nextCentralOv);
        } else {
          const rem = ['B8', 'S2', 'S1', 'S3', 'B7', 'B9'].find(
            (bid) => !snap.beacons[bid]!.calibrated && snap.beacons[bid]!.state !== 'submerged',
          );
          if (rem && anyMainBuilt) {
            decE = actCalibrate(eObs, rem, 1);
          }
        }
      }

      return { alder: decA, birch: decB, cedar: decC, delta: decD, ember: decE };
    },
  };
}

export function createBaselinePolicy(name: BaselinePolicyName, seed = 1): TeamPolicy {
  switch (name) {
    case 'random_5':
      return createRandomPolicy(seed);
    case 'solo_1':
      return createSoloPolicy();
    case 'blob_5':
      return createBlobPolicy();
    case 'basic_coop_5':
      return createBasicCoopPolicy();
    case 'strong_coord_5':
      return createStrongCoordPolicy();
    case 'omniscient_ref':
      return createOmniscientRefPolicy();
  }
}
