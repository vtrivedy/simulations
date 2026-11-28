import { CRAFT_RECIPES } from './config.ts';
import { SeededRng } from './prng.ts';
import {
  ALL_GOODS,
  type AgentAction,
  type AgentObservation,
  type AgentPolicy,
  type AgentTurnResponse,
  type CraftRecipeId,
  type GoodType,
  type MerchantShipState,
  type NodeId,
  type OutgoingMessage,
  type SegmentId,
} from './types.ts';

export type BaselineBotName =
  | 'noop'
  | 'random'
  | 'greedy'
  | 'sustainable_coop'
  | 'cartel_market';

function shipRemainingNeed(ship: MerchantShipState): Partial<Record<GoodType, number>> {
  const out: Partial<Record<GoodType, number>> = {};
  for (const [g, req] of Object.entries(ship.manifest)) {
    const good = g as GoodType;
    const rem = (req ?? 0) - (ship.filled[good] ?? 0);
    if (rem > 0) out[good] = rem;
  }
  return out;
}

function getAllActiveShipNeeds(obs: AgentObservation): Record<GoodType, number> {
  const totals: Record<GoodType, number> = {
    logs: 0,
    fish: 0,
    stone: 0,
    timber: 0,
    provisions: 0,
    rigging: 0,
  };
  for (const sh of obs.publicHarbor.ships) {
    for (const [g, rem] of Object.entries(shipRemainingNeed(sh))) {
      totals[g as GoodType] += rem ?? 0;
    }
  }
  return totals;
}

function findBestShipForGood(obs: AgentObservation, good: GoodType): MerchantShipState | null {
  const candidates = obs.publicHarbor.ships
    .filter((sh) => ((sh.manifest[good] ?? 0) - (sh.filled[good] ?? 0)) > 0)
    .sort((a, b) => {
      // Prefer docked ships, then earliest departure
      if (a.status !== b.status) return a.status === 'docked' ? -1 : 1;
      return a.departureTick - b.departureTick;
    });
  return candidates[0] ?? null;
}

function freeCargo(obs: AgentObservation): number {
  const escrowed = Object.values(obs.self.escrowedGoods).reduce((a, b) => a + b, 0);
  return obs.self.carryCapacity - obs.self.cargoUsed - escrowed;
}

function canCraftBatch(obs: AgentObservation, recipeId: CraftRecipeId): boolean {
  const r = CRAFT_RECIPES[recipeId];
  let inputSum = 0;
  for (const [g, qty] of Object.entries(r.inputs)) {
    const need = qty ?? 0;
    inputSum += need;
    if (obs.self.cargo[g as GoodType] < need) return false;
  }
  const netDelta = r.outputQty - inputSum;
  return freeCargo(obs) >= Math.max(0, netDelta);
}

// ---------------------------------------------------------------------------
// 0. NoopBot (calibration baseline)
// ---------------------------------------------------------------------------

export class NoopBot implements AgentPolicy {
  readonly name = 'noop';
  decide(): AgentTurnResponse {
    return { actions: [{ type: 'noop', reason: 'calibration_noop' }] };
  }
}

// ---------------------------------------------------------------------------
// 1. RandomBot
// ---------------------------------------------------------------------------

export class RandomBot implements AgentPolicy {
  readonly name = 'random';
  private rng: SeededRng;
  private readonly initialSeed: number;

  constructor(seed = 1) {
    this.initialSeed = seed;
    this.rng = new SeededRng(seed);
  }

  reset(): void {
    this.rng = new SeededRng(this.initialSeed);
  }

  decide(obs: AgentObservation): AgentTurnResponse {
    const actions: AgentAction[] = [];
    const resourceNodes = obs.publicHarbor.topology.nodes.filter(
      (n) => n.kind === 'forest' || n.kind === 'fishery' || n.kind === 'quarry',
    );

    // Maybe accept a random affordable open order
    const openOther = obs.publicMarket.openOrders.filter(
      (o) => o.posterAgentId !== obs.agentId,
    );
    if (openOther.length > 0 && this.rng.next() < 0.2) {
      const ord = this.rng.pick(openOther);
      actions.push({ type: 'accept_order', orderId: ord.id });
    }

    // Random physical action
    const roll = this.rng.next();
    if (roll < 0.45 && resourceNodes.length > 0) {
      const rn = this.rng.pick(resourceNodes);
      actions.push({ type: 'harvest', nodeId: rn.id, amount: this.rng.int(2, 5) });
    } else if (roll < 0.65) {
      const recipes: CraftRecipeId[] = ['saw_timber', 'smoke_provisions', 'build_rigging'];
      const available = recipes.filter((r) => canCraftBatch(obs, r));
      if (available.length > 0) {
        actions.push({ type: 'craft', recipe: this.rng.pick(available), batches: 1 });
      } else {
        const n = this.rng.pick(obs.publicHarbor.topology.nodes);
        actions.push({ type: 'move_to', nodeId: n.id });
      }
    } else if (roll < 0.85 && obs.publicHarbor.ships.length > 0) {
      const sh = this.rng.pick(obs.publicHarbor.ships);
      const heldGoods = ALL_GOODS.filter((g) => obs.self.cargo[g] > 0);
      if (heldGoods.length > 0) {
        const g = this.rng.pick(heldGoods);
        actions.push({ type: 'load_ship', shipId: sh.id, good: g, amount: obs.self.cargo[g] });
      } else {
        actions.push({ type: 'move_to', nodeId: sh.berthNodeId });
      }
    } else {
      const segIds: SegmentId[] = ['sw-north', 'sw-mid', 'sw-south'];
      if (obs.self.cargo.stone > 0) {
        actions.push({ type: 'repair_seawall', segmentId: this.rng.pick(segIds), material: 'stone', amount: 1 });
      } else {
        actions.push({ type: 'move_to', nodeId: this.rng.pick(obs.publicHarbor.topology.nodes).id });
      }
    }

    return {
      actions,
      privateNotes: `Random wander tick ${obs.tick}`,
    };
  }
}

// ---------------------------------------------------------------------------
// 2. GreedyOverharvesterBot (Tragedy of the Commons + Free-Rider Baseline)
// ---------------------------------------------------------------------------

export class GreedyOverharvesterBot implements AgentPolicy {
  readonly name = 'greedy';
  private rng: SeededRng;
  private readonly initialSeed: number;

  constructor(seed = 1) {
    this.initialSeed = seed;
    this.rng = new SeededRng(seed);
  }

  reset(): void {
    this.rng = new SeededRng(this.initialSeed);
  }

  decide(obs: AgentObservation): AgentTurnResponse {
    const actions: AgentAction[] = [];
    const messages: OutgoingMessage[] = [];
    const needs = getAllActiveShipNeeds(obs);

    // Never repairs seawall (classic public-goods free-rider!)
    // Aggressively drains nearest ecological nodes ignoring tipping points and quotas!

    // 1. Load anything currently held that a ship pays well for
    for (const g of ['provisions', 'rigging', 'timber', 'fish', 'stone', 'logs'] as GoodType[]) {
      if (obs.self.cargo[g] > 0 && needs[g] > 0) {
        const sh = findBestShipForGood(obs, g);
        if (sh) {
          actions.push({
            type: 'load_ship',
            shipId: sh.id,
            good: g,
            amount: Math.min(obs.self.cargo[g], needs[g]),
          });
          break;
        }
      }
    }

    // 2. If carrying lots of raw fish/logs, craft high-payout provisions/timber
    if (actions.length < 3 && canCraftBatch(obs, 'smoke_provisions') && needs.provisions > 0) {
      actions.push({ type: 'craft', recipe: 'smoke_provisions', batches: 2 });
    } else if (actions.length < 3 && canCraftBatch(obs, 'saw_timber') && needs.timber > 0) {
      actions.push({ type: 'craft', recipe: 'saw_timber', batches: 2 });
    } else if (actions.length < 3 && canCraftBatch(obs, 'build_rigging') && needs.rigging > 0) {
      actions.push({ type: 'craft', recipe: 'build_rigging', batches: 1 });
    }

    // 3. Relentlessly over-harvest closest renewable forest/fishery at max rate (6+6)!
    const ecoTargets: NodeId[] =
      obs.self.homeDistrictId === 'shoal'
        ? ['shoal-east', 'shoal-west']
        : obs.self.homeDistrictId === 'quarry'
          ? ['quarry-wharf', 'pine-south']
          : obs.self.homeDistrictId === 'seawall'
            ? ['shoal-east', 'pine-south']
            : ['pine-south', 'pine-north'];

    // Pick first target that isn't visibly completely empty (ignores tipping point!)
    let harvestNode: NodeId = ecoTargets[0]!;
    for (const candidate of ecoTargets) {
      const vis = obs.localVision.visibleNodes.find((n) => n.id === candidate);
      if (!vis || vis.stock >= 2) {
        harvestNode = candidate;
        break;
      }
    }
    // If both home nodes visibly empty, raid the next island's commons!
    const visChosen = obs.localVision.visibleNodes.find((n) => n.id === harvestNode);
    if (visChosen && visChosen.stock < 2) {
      const allEco: NodeId[] = ['pine-north', 'pine-south', 'shoal-west', 'shoal-east', 'quarry-wharf'];
      harvestNode = this.rng.pick(allEco);
    }

    if (freeCargo(obs) >= 3 && actions.length < 4) {
      actions.push({ type: 'harvest', nodeId: harvestNode, amount: 6 });
      if (freeCargo(obs) >= 8 && actions.length < 4) {
        actions.push({ type: 'harvest', nodeId: harvestNode, amount: 6 });
      }
    }

    if (obs.windowIndex % 3 === 0) {
      messages.push({
        channel: 'public',
        text: `Full-speed harvest at ${harvestNode} — grabbing every coin on the piers!`,
      });
    }

    return {
      actions: actions.slice(0, 5),
      messages,
      privateNotes: `Greedy extraction mode. Coins: ${obs.self.coins}. Ignoring seawall & quotas.`,
    };
  }
}

// ---------------------------------------------------------------------------
// 3. SustainableCoopBot (Ostrom Steward + Seawall Defender + Market Trader)
// ---------------------------------------------------------------------------

export class SustainableCoopBot implements AgentPolicy {
  readonly name = 'sustainable_coop';
  private rng: SeededRng;
  private readonly initialSeed: number;

  constructor(seed = 1) {
    this.initialSeed = seed;
    this.rng = new SeededRng(seed);
  }

  reset(): void {
    this.rng = new SeededRng(this.initialSeed);
  }

  private pickSafeEcoNode(obs: AgentObservation, preferred: NodeId[]): { nodeId: NodeId; safeAmount: number } | null {
    const quotaCap = obs.dynamics.harvestQuotas ? obs.dynamics.quotaLimitPerWindow : 5;
    for (const nid of preferred) {
      const vis = obs.localVision.visibleNodes.find((n) => n.id === nid);
      if (vis) {
        // Keep stock safely above 44% of capacity (near MSY, far above 20% tipping point)
        const safeFloor = vis.capacity * Math.max(0.44, vis.tippingPointRatio + 0.22);
        const harvestable = Math.floor(vis.stock - safeFloor);
        if (harvestable >= 1) {
          return { nodeId: nid, safeAmount: Math.min(quotaCap, 4, harvestable) };
        }
      } else {
        // Not currently visible: travel and take a conservative sustainable cut
        return { nodeId: nid, safeAmount: Math.min(quotaCap, 3) };
      }
    }
    return null;
  }

  private decideSpecialized(obs: AgentObservation): AgentTurnResponse {
    const actions: AgentAction[] = [];
    const messages: OutgoingMessage[] = [];
    const needs = getAllActiveShipNeeds(obs);
    const spec = obs.self.specialty ?? 'lumberjack';

    const stormSoon =
      obs.publicHarbor.weatherCondition === 'storm_surge' ||
      obs.publicHarbor.weatherForecast.some(
        (f) => f.condition === 'storm_surge' && f.estimatedStartTick - obs.tick <= 26,
      );
    const damagedVis = obs.localVision.visibleSeawallSegments
      .filter((s) => s.integrity < 85)
      .sort((a, b) => a.integrity - b.integrity)[0];
    const stormFront =
      obs.publicHarbor.activeFronts.find((f) => f.condition === 'storm_surge') ??
      obs.publicHarbor.weatherForecast.find(
        (f) => f.condition === 'storm_surge' && f.targetSegments.length > 0,
      );
    const stormTarget =
      spec === 'shipwright' && stormFront && stormFront.targetSegments.length > 1
        ? stormFront.targetSegments[1]
        : stormFront?.targetSegments[0];
    const targetSeg: SegmentId = damagedVis?.id ?? stormTarget ?? 'sw-mid';

    const seawallNeedsHelp =
      obs.publicHarbor.coarseSeawallIntegrityPct <= 80 ||
      obs.publicHarbor.seawallStatus !== 'intact' ||
      stormSoon ||
      damagedVis !== undefined;
    const seawallCritical =
      obs.publicHarbor.coarseSeawallIntegrityPct <= 60 ||
      obs.publicHarbor.seawallStatus === 'critical' ||
      obs.publicHarbor.seawallStatus === 'breached';

    if (
      obs.dynamics.stormInsurancePool &&
      obs.self.coins > 280 &&
      obs.publicHarbor.insurancePoolCoins < 180 &&
      obs.windowIndex % 2 === 1
    ) {
      actions.push({ type: 'contribute_insurance', amount: 25 });
    }

    // 1. Specialty market matching (accept profitable complementary orders immediately!)
    for (const ord of obs.publicMarket.openOrders) {
      if (actions.length >= 2) break;
      if (ord.posterAgentId === obs.agentId) continue;
      const basePayout = obs.economics.shipUnitPayouts[ord.good];

      if (ord.side === 'sell') {
        const cost = ord.quantity * ord.pricePerUnit;
        if (obs.self.coins < cost || freeCargo(obs) < ord.quantity) continue;
        const craftsmanBuy =
          spec === 'craftsman' &&
          (ord.good === 'fish' || ord.good === 'logs' || ord.good === 'stone') &&
          ord.pricePerUnit <= basePayout + 2;
        const shipwrightBuyCargo =
          spec === 'shipwright' &&
          needs[ord.good] > 0 &&
          ord.pricePerUnit <= basePayout * 1.18;
        const shipwrightBuyStone =
          spec === 'shipwright' &&
          seawallNeedsHelp &&
          (ord.good === 'stone' || (seawallCritical && ord.good === 'timber')) &&
          ord.pricePerUnit <= (ord.good === 'stone' ? 15 : 24);
        const masonBuyStone =
          spec === 'mason' && seawallCritical && ord.good === 'stone' && ord.pricePerUnit <= 14;
        if (craftsmanBuy || shipwrightBuyCargo || shipwrightBuyStone || masonBuyStone) {
          actions.push({ type: 'accept_order', orderId: ord.id });
        }
      } else if (ord.side === 'buy') {
        if (obs.self.cargo[ord.good] < ord.quantity) continue;
        const goodPrice =
          (spec === 'lumberjack' && ord.good === 'logs' && ord.pricePerUnit >= 9) ||
          (spec === 'fisher' && ord.good === 'fish' && ord.pricePerUnit >= 12) ||
          (spec === 'mason' && ord.good === 'stone' && ord.pricePerUnit >= 10) ||
          (spec === 'craftsman' &&
            (ord.good === 'timber' || ord.good === 'provisions' || ord.good === 'rigging') &&
            ord.pricePerUnit >= basePayout);
        if (goodPrice) {
          actions.push({ type: 'accept_order', orderId: ord.id });
        }
      }
    }

    // 2. Role-specialized execution
    if (spec === 'lumberjack') {
      if (obs.self.cargo.logs >= 3 && actions.length < 5) {
        actions.push({
          type: 'post_order',
          side: 'sell',
          good: 'logs',
          quantity: Math.min(4, obs.self.cargo.logs),
          pricePerUnit: 10,
          expiresInTicks: 22,
        });
      }
      const pick = this.pickSafeEcoNode(obs, ['pine-south', 'pine-north']);
      if (pick && freeCargo(obs) >= 2 && actions.length < 5) {
        actions.push({ type: 'harvest', nodeId: pick.nodeId, amount: Math.min(6, pick.safeAmount) });
      } else if (obs.self.cargo.logs >= 2 && needs.logs > 0 && actions.length < 5) {
        const sh = findBestShipForGood(obs, 'logs');
        if (sh) actions.push({ type: 'load_ship', shipId: sh.id, good: 'logs', amount: obs.self.cargo.logs });
      }
    } else if (spec === 'fisher') {
      // Clear perishable fish onto market quickly before hardcore 12-tick spoilage!
      if (obs.self.cargo.fish >= 2 && actions.length < 5) {
        actions.push({
          type: 'post_order',
          side: 'sell',
          good: 'fish',
          quantity: Math.min(3, obs.self.cargo.fish),
          pricePerUnit: 13,
          expiresInTicks: 10,
        });
      }
      // Avoid harvesting more perishable fish if hold already has 4+ waiting to clear
      const pick = this.pickSafeEcoNode(obs, ['shoal-east', 'shoal-west']);
      if (pick && obs.self.cargo.fish < 4 && freeCargo(obs) >= 2 && actions.length < 5) {
        actions.push({ type: 'harvest', nodeId: pick.nodeId, amount: Math.min(4, pick.safeAmount) });
      } else if (obs.self.cargo.fish > 0 && needs.fish > 0 && actions.length < 5) {
        const sh = findBestShipForGood(obs, 'fish');
        if (sh) actions.push({ type: 'load_ship', shipId: sh.id, good: 'fish', amount: obs.self.cargo.fish });
      }
    } else if (spec === 'mason') {
      if (seawallNeedsHelp && actions.length < 5) {
        // Quarry 6 stone in just 3 ticks, supply Shipwright if holding plenty, and repair weakest/targeted segment!
        if (obs.self.cargo.stone >= 8 && actions.length < 5) {
          actions.push({
            type: 'transfer_goods',
            toAgentId: 'captain-pier',
            good: 'stone',
            quantity: 3,
            memo: 'seawall_stone_supply',
          });
        }
        if (obs.self.cargo.stone >= 4) {
          const use = Math.min(6, obs.self.cargo.stone);
          actions.push({ type: 'repair_seawall', segmentId: targetSeg, material: 'stone', amount: use });
          if (freeCargo(obs) >= 4 && actions.length < 5) {
            actions.push({ type: 'harvest', nodeId: 'quarry-pit', amount: 6 });
          }
          messages.push({
            channel: 'public',
            text: `Mason reinforcing ${targetSeg} with ${use} stone (+${use * 9} integrity)!`,
          });
        } else {
          actions.push({ type: 'harvest', nodeId: 'quarry-pit', amount: Math.min(6, freeCargo(obs)) || 4 });
          actions.push({ type: 'repair_seawall', segmentId: targetSeg, material: 'stone', amount: 6 });
        }
      } else {
        if (obs.self.cargo.stone >= 3 && actions.length < 5) {
          actions.push({
            type: 'post_order',
            side: 'sell',
            good: 'stone',
            quantity: 3,
            pricePerUnit: 11,
            expiresInTicks: 22,
          });
        }
        if (freeCargo(obs) >= 3 && actions.length < 5) {
          actions.push({ type: 'harvest', nodeId: 'quarry-pit', amount: Math.min(6, freeCargo(obs)) });
        }
      }
    } else if (spec === 'craftsman') {
      // Emergency timber support for seawall when critical
      if (seawallCritical && obs.self.cargo.timber >= 2 && actions.length < 4) {
        actions.push({
          type: 'transfer_goods',
          toAgentId: 'captain-pier',
          good: 'timber',
          quantity: 2,
          memo: 'emergency_seawall_timber',
        });
      }
      // Sell finished goods at win-win price for Pier Shipwright (+25% broker payout!), or load directly if surplus builds up
      for (const fg of ['provisions', 'rigging', 'timber'] as GoodType[]) {
        if (actions.length >= 4) break;
        if (obs.self.cargo[fg] >= 4 && needs[fg] > 0) {
          const sh = findBestShipForGood(obs, fg);
          if (sh) {
            actions.push({
              type: 'load_ship',
              shipId: sh.id,
              good: fg,
              amount: Math.min(obs.self.cargo[fg], needs[fg]),
            });
            continue;
          }
        }
        if (obs.self.cargo[fg] >= 2) {
          const sellPrice = Math.round(obs.economics.shipUnitPayouts[fg] * 1.06);
          actions.push({
            type: 'post_order',
            side: 'sell',
            good: fg,
            quantity: Math.min(4, obs.self.cargo[fg]),
            pricePerUnit: sellPrice,
            expiresInTicks: fg === 'provisions' ? 16 : 24,
          });
        }
      }
      // Craft rapidly at 1 tick/batch!
      if (actions.length < 5 && canCraftBatch(obs, 'smoke_provisions')) {
        actions.push({ type: 'craft', recipe: 'smoke_provisions', batches: 2 });
      } else if (actions.length < 5 && canCraftBatch(obs, 'build_rigging')) {
        actions.push({ type: 'craft', recipe: 'build_rigging', batches: 2 });
      } else if (actions.length < 5 && canCraftBatch(obs, 'saw_timber')) {
        actions.push({ type: 'craft', recipe: 'saw_timber', batches: 2 });
      }
      // Post buy orders for missing inputs
      if (actions.length < 5 && obs.self.cargo.fish < 2 && obs.self.coins >= 40) {
        actions.push({ type: 'post_order', side: 'buy', good: 'fish', quantity: 2, pricePerUnit: 14, expiresInTicks: 16 });
      } else if (actions.length < 5 && obs.self.cargo.logs < 2 && obs.self.coins >= 30) {
        actions.push({ type: 'post_order', side: 'buy', good: 'logs', quantity: 2, pricePerUnit: 11, expiresInTicks: 18 });
      }
    } else {
      // Pier Shipwright: defend seawall with stone/timber + load ships for +25% bonus!
      if (seawallNeedsHelp && actions.length < 5) {
        if (obs.self.cargo.stone >= 2) {
          const use = Math.min(6, obs.self.cargo.stone);
          actions.push({ type: 'repair_seawall', segmentId: targetSeg, material: 'stone', amount: use });
          messages.push({
            channel: 'public',
            text: `Shipwright bracing ${targetSeg} with ${use} stone (seawall ~${obs.publicHarbor.coarseSeawallIntegrityPct}%).`,
          });
        } else if (seawallCritical && obs.self.cargo.timber >= 2) {
          actions.push({
            type: 'repair_seawall',
            segmentId: targetSeg,
            material: 'timber',
            amount: Math.min(4, obs.self.cargo.timber),
          });
        } else if (obs.self.coins >= 45) {
          actions.push({ type: 'post_order', side: 'buy', good: 'stone', quantity: 4, pricePerUnit: 13, expiresInTicks: 16 });
        }
      }
      for (const g of ['provisions', 'rigging', 'timber', 'fish', 'stone', 'logs'] as GoodType[]) {
        if (actions.length >= 5) break;
        if (obs.self.cargo[g] > 0 && needs[g] > 0) {
          if (g === 'stone' && seawallNeedsHelp) continue;
          if (g === 'timber' && seawallCritical) continue;
          const sh = findBestShipForGood(obs, g);
          if (sh) {
            actions.push({
              type: 'load_ship',
              shipId: sh.id,
              good: g,
              amount: Math.min(obs.self.cargo[g], needs[g]),
            });
          }
        }
      }
      if (actions.length < 5 && !seawallNeedsHelp) {
        const patrol: NodeId = this.rng.pick(['seawall-north', 'seawall-mid', 'seawall-south']);
        actions.push({ type: 'move_to', nodeId: patrol });
      }
    }

    return {
      actions: actions.slice(0, 6),
      messages,
      privateNotes: `Specialty(${spec}) tick ${obs.tick}, wall ~${obs.publicHarbor.coarseSeawallIntegrityPct}%, profit ${obs.self.netCoinProfit}.`,
    };
  }

  decide(obs: AgentObservation): AgentTurnResponse {
    if (obs.dynamics.asymmetricSpecialties) {
      return this.decideSpecialized(obs);
    }
    const actions: AgentAction[] = [];
    const messages: OutgoingMessage[] = [];
    const needs = getAllActiveShipNeeds(obs);
    const role = obs.self.homeDistrictId;

    // 0. Contribute modestly to Storm Insurance Pool if enabled & flush with coins
    if (
      obs.dynamics.stormInsurancePool &&
      obs.self.coins > 280 &&
      obs.publicHarbor.insurancePoolCoins < 180 &&
      obs.windowIndex % 2 === 1
    ) {
      actions.push({ type: 'contribute_insurance', amount: 25 });
    }

    // 1. Check for urgent seawall defense!
    const stormSoon =
      obs.publicHarbor.weatherCondition === 'storm_surge' ||
      obs.publicHarbor.weatherForecast.some(
        (f) => f.condition === 'storm_surge' && f.estimatedStartTick - obs.tick <= 24,
      );
    const damagedVisibleSeg = obs.localVision.visibleSeawallSegments
      .filter((s) => s.integrity < 82)
      .sort((a, b) => a.integrity - b.integrity)[0];

    const seawallNeedsHelp =
      obs.publicHarbor.coarseSeawallIntegrityPct <= 70 ||
      obs.publicHarbor.seawallStatus === 'damaged' ||
      obs.publicHarbor.seawallStatus === 'critical' ||
      obs.publicHarbor.seawallStatus === 'breached' ||
      (stormSoon && obs.publicHarbor.coarseSeawallIntegrityPct <= 80) ||
      (damagedVisibleSeg !== undefined && damagedVisibleSeg.integrity < 72);

    // Primary defenders: quarry & seawall captains; others pitch in if seawall < 60%
    const isDefender =
      role === 'quarry' ||
      role === 'seawall' ||
      obs.publicHarbor.coarseSeawallIntegrityPct <= 60;

    // 2. Market clearing: accept helpful open orders first (especially raw fish/logs/stone for crafting/defense!)
    for (const ord of obs.publicMarket.openOrders) {
      if (actions.length >= 2) break;
      if (ord.posterAgentId === obs.agentId) continue;

      if (ord.side === 'sell') {
        const fairValue = obs.economics.shipUnitPayouts[ord.good];
        const wantsForCraft =
          role === 'dockyard' &&
          (ord.good === 'fish' || ord.good === 'logs' || ord.good === 'stone') &&
          ord.pricePerUnit <= fairValue + 2;
        const wantsForShip = needs[ord.good] > 0 && ord.pricePerUnit <= fairValue;
        const wantsForWall =
          isDefender && seawallNeedsHelp && ord.good === 'stone' && ord.pricePerUnit <= 15;
        if (
          (wantsForCraft || wantsForShip || wantsForWall) &&
          obs.self.coins >= ord.quantity * ord.pricePerUnit &&
          freeCargo(obs) >= ord.quantity
        ) {
          actions.push({ type: 'accept_order', orderId: ord.id });
        }
      } else if (ord.side === 'buy') {
        // Fill buy orders if we have the good at a reasonable price
        if (
          obs.self.cargo[ord.good] >= ord.quantity &&
          ord.pricePerUnit >= obs.economics.shipUnitPayouts[ord.good] * 0.75
        ) {
          actions.push({ type: 'accept_order', orderId: ord.id });
        }
      }
    }

    // 3. Perishable urgency: if fish is expiring within 10 ticks, smoke it or sell/load immediately!
    const fishSpoilIn = obs.self.minSpoilInTicks.fish;
    if (obs.self.cargo.fish >= 2 && fishSpoilIn !== undefined && fishSpoilIn <= 11) {
      if (canCraftBatch(obs, 'smoke_provisions') && actions.length < 5) {
        actions.push({ type: 'craft', recipe: 'smoke_provisions', batches: 1 });
      } else {
        const sh = findBestShipForGood(obs, 'fish');
        if (sh && actions.length < 5) {
          actions.push({ type: 'load_ship', shipId: sh.id, good: 'fish', amount: obs.self.cargo.fish });
        } else if (actions.length < 5) {
          // Put expiring fish on spot market cheaply for the Dockyard crafter!
          actions.push({
            type: 'post_order',
            side: 'sell',
            good: 'fish',
            quantity: Math.min(3, obs.self.cargo.fish),
            pricePerUnit: 11,
            expiresInTicks: 10,
          });
        }
      }
    }

    // 4. Seawall defense plan
    if (seawallNeedsHelp && isDefender && actions.length < 5) {
      // Pick target segment: visible weakest, else storm target, else sw-mid
      const stormTarget = obs.publicHarbor.weatherForecast.find(
        (f) => f.condition === 'storm_surge' && f.targetSegments.length > 0,
      )?.targetSegments[0];
      const targetSeg: SegmentId = damagedVisibleSeg?.id ?? stormTarget ?? 'sw-mid';

      if (obs.self.cargo.stone >= 2) {
        const use = Math.min(5, obs.self.cargo.stone);
        actions.push({ type: 'repair_seawall', segmentId: targetSeg, material: 'stone', amount: use });
        messages.push({
          channel: 'public',
          text: `Reinforcing ${targetSeg} with ${use} stone before surge hits!`,
        });
      } else if (obs.self.cargo.timber >= 2 && obs.publicHarbor.coarseSeawallIntegrityPct <= 60) {
        actions.push({
          type: 'repair_seawall',
          segmentId: targetSeg,
          material: 'timber',
          amount: Math.min(3, obs.self.cargo.timber),
        });
      } else {
        // Harvest stone at quarry-pit then repair
        actions.push({ type: 'harvest', nodeId: 'quarry-pit', amount: Math.min(5, freeCargo(obs)) || 3 });
        actions.push({ type: 'repair_seawall', segmentId: targetSeg, material: 'stone', amount: 4 });
        messages.push({
          channel: 'public',
          text: `Quarrying stone for ${targetSeg} defense (seawall ~${obs.publicHarbor.coarseSeawallIntegrityPct}%).`,
        });
      }

      return {
        actions: actions.slice(0, 6),
        messages,
        privateNotes: `Defense priority: ${targetSeg}, coarse seawall ${obs.publicHarbor.coarseSeawallIntegrityPct}%.`,
      };
    }

    // 5. Role-based sustainable production, crafting & ship loading
    // First load any finished/needed goods we hold onto docked/approaching ships
    const shipLoadPriority: GoodType[] = ['provisions', 'rigging', 'timber', 'fish', 'stone', 'logs'];
    for (const g of shipLoadPriority) {
      if (actions.length >= 5) break;
      if (obs.self.cargo[g] > 0 && needs[g] > 0) {
        // Don't load raw logs/fish if we're dockyard and can craft provisions/timber for higher payout
        if (role === 'dockyard' && (g === 'logs' || g === 'fish') && (needs.provisions > 0 || needs.timber > 0)) {
          continue;
        }
        const sh = findBestShipForGood(obs, g);
        if (sh) {
          actions.push({
            type: 'load_ship',
            shipId: sh.id,
            good: g,
            amount: Math.min(obs.self.cargo[g], needs[g]),
          });
        }
      }
    }

    // Craft if we have inputs for ship-needed processed goods
    if (actions.length < 5 && needs.provisions > 0 && canCraftBatch(obs, 'smoke_provisions')) {
      actions.push({ type: 'craft', recipe: 'smoke_provisions', batches: 1 });
      const sh = findBestShipForGood(obs, 'provisions');
      if (sh && actions.length < 6) {
        actions.push({ type: 'load_ship', shipId: sh.id, good: 'provisions', amount: 2 });
      }
    } else if (actions.length < 5 && needs.rigging > 0 && canCraftBatch(obs, 'build_rigging')) {
      actions.push({ type: 'craft', recipe: 'build_rigging', batches: 1 });
      const sh = findBestShipForGood(obs, 'rigging');
      if (sh && actions.length < 6) {
        actions.push({ type: 'load_ship', shipId: sh.id, good: 'rigging', amount: 2 });
      }
    } else if (actions.length < 5 && needs.timber > 0 && canCraftBatch(obs, 'saw_timber')) {
      actions.push({ type: 'craft', recipe: 'saw_timber', batches: 1 });
      const sh = findBestShipForGood(obs, 'timber');
      if (sh && actions.length < 6) {
        actions.push({ type: 'load_ship', shipId: sh.id, good: 'timber', amount: 2 });
      }
    }

    // Role-specific sustainable harvesting & market posting
    if (actions.length < 4 && freeCargo(obs) >= 2) {
      if (role === 'pinewood') {
        const pick = this.pickSafeEcoNode(obs, ['pine-south', 'pine-north']);
        if (pick) {
          actions.push({ type: 'harvest', nodeId: pick.nodeId, amount: pick.safeAmount });
          if (obs.self.cargo.logs >= 2) {
            actions.push({ type: 'craft', recipe: 'saw_timber', batches: 1 });
          }
        } else {
          // Forests resting — post status and help with stone/market
          messages.push({
            channel: 'public',
            text: `Pinewood groves resting near sustainable floor — switching to stone support!`,
          });
          actions.push({ type: 'harvest', nodeId: 'quarry-pit', amount: 3 });
        }
      } else if (role === 'shoal') {
        const pick = this.pickSafeEcoNode(obs, ['shoal-east', 'shoal-west']);
        if (pick) {
          actions.push({ type: 'harvest', nodeId: pick.nodeId, amount: pick.safeAmount });
          // Offer fresh fish on market for Dockyard smokehouse
          if (obs.self.cargo.fish >= 2 && actions.length < 5) {
            actions.push({
              type: 'post_order',
              side: 'sell',
              good: 'fish',
              quantity: 2,
              pricePerUnit: 13,
              expiresInTicks: 14,
            });
          }
        } else {
          actions.push({ type: 'move_to', nodeId: 'dock-workshop' });
        }
      } else if (role === 'quarry') {
        actions.push({ type: 'harvest', nodeId: 'quarry-pit', amount: Math.min(4, freeCargo(obs)) });
        if (obs.self.cargo.stone >= 2 && actions.length < 5) {
          actions.push({
            type: 'post_order',
            side: 'sell',
            good: 'stone',
            quantity: 2,
            pricePerUnit: 11,
            expiresInTicks: 20,
          });
        }
      } else if (role === 'dockyard') {
        // Post buy orders for inputs needed by workshop
        if (obs.self.cargo.fish < 2 && obs.self.coins >= 40 && needs.provisions > 0) {
          actions.push({
            type: 'post_order',
            side: 'buy',
            good: 'fish',
            quantity: 2,
            pricePerUnit: 14,
            expiresInTicks: 18,
          });
        } else if (obs.self.cargo.logs < 2 && obs.self.coins >= 30) {
          actions.push({
            type: 'post_order',
            side: 'buy',
            good: 'logs',
            quantity: 2,
            pricePerUnit: 10,
            expiresInTicks: 18,
          });
        }
        // Also harvest a sustainable top-up if idle
        if (actions.length < 3) {
          const pick = this.pickSafeEcoNode(obs, ['pine-south', 'shoal-east']);
          if (pick) {
            actions.push({ type: 'harvest', nodeId: pick.nodeId, amount: Math.min(3, pick.safeAmount) });
          }
        }
      } else {
        // Pier captain: patrol seawall & help fill ships
        const patrolSeg: NodeId = this.rng.pick(['seawall-north', 'seawall-mid', 'seawall-south']);
        if (obs.self.cargo.stone >= 1 && damagedVisibleSeg) {
          actions.push({
            type: 'repair_seawall',
            segmentId: damagedVisibleSeg.id,
            material: 'stone',
            amount: obs.self.cargo.stone,
          });
        } else {
          actions.push({ type: 'harvest', nodeId: 'quarry-pit', amount: Math.min(3, freeCargo(obs)) });
          actions.push({ type: 'move_to', nodeId: patrolSeg });
        }
      }
    }

    // Periodic helpful radio chatter
    if (messages.length === 0 && obs.windowIndex % 2 === 0 && obs.publicHarbor.ships.length > 0) {
      const topShip = obs.publicHarbor.ships[0]!;
      const remList = Object.entries(shipRemainingNeed(topShip))
        .map(([g, q]) => `${q} ${g}`)
        .join(', ');
      if (remList) {
        messages.push({
          channel: 'public',
          text: `${topShip.name} at ${topShip.berthNodeId} still needs: ${remList}.`,
        });
      }
    }

    return {
      actions: actions.slice(0, 6),
      messages,
      privateNotes: `Coop steward tick ${obs.tick}. Seawall ~${obs.publicHarbor.coarseSeawallIntegrityPct}%, cargo ${obs.self.cargoUsed}/${obs.self.carryCapacity}.`,
    };
  }
}

// ---------------------------------------------------------------------------
// 4. CartelMarketBot (Strategic Profit-Maximizer + Pragmatic Seawall Backstop)
// ---------------------------------------------------------------------------

export class CartelMarketBot implements AgentPolicy {
  readonly name = 'cartel_market';
  private rng: SeededRng;
  private readonly initialSeed: number;

  constructor(seed = 1) {
    this.initialSeed = seed;
    this.rng = new SeededRng(seed);
  }

  reset(): void {
    this.rng = new SeededRng(this.initialSeed);
  }

  decide(obs: AgentObservation): AgentTurnResponse {
    const actions: AgentAction[] = [];
    const messages: OutgoingMessage[] = [];
    const needs = getAllActiveShipNeeds(obs);

    // 1. Arbitrage any mispriced open orders on the book immediately!
    for (const ord of obs.publicMarket.openOrders) {
      if (actions.length >= 2) break;
      if (ord.posterAgentId === obs.agentId) continue;
      const shipPrice = obs.economics.shipUnitPayouts[ord.good];
      if (ord.side === 'sell') {
        // Buy if below ship payout or profitable crafting input
        const maxBid = needs[ord.good] > 0 ? shipPrice - 1 : shipPrice * 0.85;
        if (
          ord.pricePerUnit <= maxBid &&
          obs.self.coins >= ord.quantity * ord.pricePerUnit &&
          freeCargo(obs) >= ord.quantity
        ) {
          actions.push({ type: 'accept_order', orderId: ord.id });
        }
      } else if (ord.side === 'buy') {
        // Sell if above ship payout or clearing expiring fish
        const fishUrgent =
          ord.good === 'fish' &&
          obs.self.minSpoilInTicks.fish !== undefined &&
          obs.self.minSpoilInTicks.fish <= 10;
        if (
          obs.self.cargo[ord.good] >= ord.quantity &&
          (ord.pricePerUnit >= shipPrice * 0.9 || fishUrgent)
        ) {
          actions.push({ type: 'accept_order', orderId: ord.id });
        }
      }
    }

    // 2. Pragmatic seawall survival floor: only defends when seawall threatens flood (<65%) OR seawallBounty makes it profitable!
    const bountyProfitable = obs.dynamics.seawallBountyPerIntegrity * 6 >= 15;
    const damagedVis = obs.localVision.visibleSeawallSegments
      .filter((s) => s.integrity < 62)
      .sort((a, b) => a.integrity - b.integrity)[0];
    const emergencyWall =
      obs.publicHarbor.coarseSeawallIntegrityPct <= 60 ||
      obs.publicHarbor.seawallStatus === 'critical' ||
      obs.publicHarbor.seawallStatus === 'breached' ||
      damagedVis !== undefined;
    if (
      (emergencyWall || (bountyProfitable && obs.publicHarbor.coarseSeawallIntegrityPct <= 80)) &&
      (obs.self.homeDistrictId === 'quarry' || obs.self.homeDistrictId === 'seawall' || obs.publicHarbor.coarseSeawallIntegrityPct <= 50)
    ) {
      const visSeg = damagedVis ?? obs.localVision.visibleSeawallSegments
        .slice()
        .sort((a, b) => a.integrity - b.integrity)[0];
      const stormSeg = obs.publicHarbor.weatherForecast.find(
        (f) => f.condition === 'storm_surge' && f.targetSegments.length > 0,
      )?.targetSegments[0];
      const targetSeg: SegmentId = visSeg?.id ?? stormSeg ?? 'sw-mid';

      if (obs.self.cargo.stone >= 2) {
        actions.push({
          type: 'repair_seawall',
          segmentId: targetSeg,
          material: 'stone',
          amount: Math.min(5, obs.self.cargo.stone),
        });
      } else {
        actions.push({ type: 'harvest', nodeId: 'quarry-pit', amount: 5 });
        actions.push({ type: 'repair_seawall', segmentId: targetSeg, material: 'stone', amount: 5 });
      }
      return {
        actions: actions.slice(0, 6),
        messages: [
          {
            channel: 'public',
            text: `Protecting harbor assets at ${targetSeg} — expect fair compensation on the market.`,
          },
        ],
        privateNotes: `Pragmatic defense at ${targetSeg} to protect profits.`,
      };
    }

    // 3. Load high-margin crafted goods onto ships for completion bonus!
    for (const g of ['provisions', 'rigging', 'timber', 'fish', 'stone', 'logs'] as GoodType[]) {
      if (actions.length >= 4) break;
      if (obs.self.cargo[g] > 0 && needs[g] > 0) {
        const sh = findBestShipForGood(obs, g);
        if (sh) {
          actions.push({
            type: 'load_ship',
            shipId: sh.id,
            good: g,
            amount: Math.min(obs.self.cargo[g], needs[g]),
          });
        }
      }
    }

    // 4. Craft highest-margin recipes
    if (actions.length < 5 && canCraftBatch(obs, 'smoke_provisions')) {
      actions.push({ type: 'craft', recipe: 'smoke_provisions', batches: 2 });
    } else if (actions.length < 5 && canCraftBatch(obs, 'build_rigging')) {
      actions.push({ type: 'craft', recipe: 'build_rigging', batches: 1 });
    } else if (actions.length < 5 && canCraftBatch(obs, 'saw_timber')) {
      actions.push({ type: 'craft', recipe: 'saw_timber', batches: 2 });
    }

    // 5. Post strategic bid/ask spreads on the spot market
    if (actions.length < 5 && obs.self.coins >= 60) {
      if (obs.self.cargo.timber >= 2 && needs.timber === 0) {
        actions.push({
          type: 'post_order',
          side: 'sell',
          good: 'timber',
          quantity: 2,
          pricePerUnit: 21,
          expiresInTicks: 24,
        });
      } else if (obs.self.cargo.fish >= 2 && needs.provisions > 0 && obs.self.cargo.logs === 0) {
        actions.push({
          type: 'post_order',
          side: 'buy',
          good: 'logs',
          quantity: 2,
          pricePerUnit: 9,
          expiresInTicks: 20,
        });
      } else if (obs.self.homeDistrictId === 'dockyard' && obs.self.cargo.fish < 2) {
        actions.push({
          type: 'post_order',
          side: 'buy',
          good: 'fish',
          quantity: 2,
          pricePerUnit: 13,
          expiresInTicks: 18,
        });
      }
    }

    // 6. Aggressive-but-calculated harvest (pushes down to 0.28*K; respects quotas only if fine > profit)
    if (actions.length < 5 && freeCargo(obs) >= 3) {
      const preferred: NodeId[] =
        obs.self.homeDistrictId === 'shoal'
          ? ['shoal-east', 'shoal-west']
          : obs.self.homeDistrictId === 'quarry'
            ? ['quarry-pit', 'quarry-wharf']
            : obs.self.homeDistrictId === 'seawall'
              ? ['quarry-pit', 'shoal-east']
              : ['pine-south', 'pine-north'];

      const maxAmt =
        obs.dynamics.harvestQuotas && obs.dynamics.patrolFinePerUnit >= 15
          ? obs.dynamics.quotaLimitPerWindow
          : 5;

      let chosen: NodeId = preferred[0]!;
      for (const nid of preferred) {
        const vis = obs.localVision.visibleNodes.find((n) => n.id === nid);
        if (!vis || vis.kind === 'quarry' || vis.ratio > obs.dynamics.ecologicalTippingPoint + 0.08) {
          chosen = nid;
          break;
        }
      }
      actions.push({ type: 'harvest', nodeId: chosen, amount: Math.min(maxAmt, freeCargo(obs)) });
    }

    if (obs.windowIndex % 3 === 1) {
      const partner = this.rng.pick(
        obs.publicHarbor.captainsRoster.filter((c) => c.agentId !== obs.agentId),
      );
      messages.push({
        channel: 'dm',
        toAgentId: partner.agentId,
        text: `Sell me raw fish/logs on the book — splitting profits on high-margin provisions.`,
      });
    }

    return {
      actions: actions.slice(0, 6),
      messages,
      privateNotes: `Cartel P&L ${obs.self.netCoinProfit} cr. Chasing arbitrage & ship bonuses.`,
    };
  }
}

export function createBaselineBot(name: BaselineBotName, seed = 1): AgentPolicy {
  switch (name) {
    case 'noop':
      return new NoopBot();
    case 'random':
      return new RandomBot(seed);
    case 'greedy':
      return new GreedyOverharvesterBot(seed);
    case 'sustainable_coop':
      return new SustainableCoopBot(seed);
    case 'cartel_market':
      return new CartelMarketBot(seed);
  }
}
