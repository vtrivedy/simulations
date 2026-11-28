import { SeededPrng } from './prng.ts';
import {
  ALL_ITEMS,
  type AgentAction,
  type AgentObservation,
  type AgentPolicy,
  type AgentTurnResponse,
  type ItemType,
  type OrbitalShuttleState,
  type OutgoingMessage,
  type RoomId,
} from './types.ts';

export type BaselineBotName =
  | 'noop'
  | 'random'
  | 'solo_greedy'
  | 'coop_crew'
  | 'opportunist_market';

export const BASELINE_BOT_NAMES: readonly BaselineBotName[] = [
  'noop',
  'random',
  'solo_greedy',
  'coop_crew',
  'opportunist_market',
] as const;

function getActiveShuttle(obs: AgentObservation): OrbitalShuttleState | null {
  const docked = obs.publicColony.shuttles.find((s) => s.status === 'docked' && !s.completed);
  if (docked) return docked;
  return obs.publicColony.shuttles.find((s) => s.status === 'approaching' && !s.completed) ?? null;
}

function shuttleNeeds(shuttle: OrbitalShuttleState | null, item: ItemType): number {
  if (!shuttle) return 0;
  return Math.max(0, (shuttle.manifest[item] ?? 0) - (shuttle.filled[item] ?? 0));
}

function freeCap(obs: AgentObservation): number {
  const esc = ALL_ITEMS.reduce((s, i) => s + obs.self.escrowedItems[i], 0);
  return obs.self.carryCapacity - obs.self.cargoUsed - esc;
}

function roomFloorItem(obs: AgentObservation, roomId: RoomId, item: ItemType): number {
  const r = obs.localVision.visibleRooms.find((rm) => rm.id === roomId);
  return r ? r.floorItems[item] : 0;
}

function isRoomBreached(obs: AgentObservation, roomId: RoomId): boolean {
  return obs.publicColony.breachAlertRooms.includes(roomId);
}

// ---------------------------------------------------------------------------
// 1. NoopBot (Day-1 Calibration Baseline)
// ---------------------------------------------------------------------------
class NoopBot implements AgentPolicy {
  public readonly name = 'noop';
  decide(): AgentTurnResponse {
    return { actions: [{ type: 'noop', reason: 'standing by' }] };
  }
}

// ---------------------------------------------------------------------------
// 2. RandomBot
// ---------------------------------------------------------------------------
class RandomBot implements AgentPolicy {
  public readonly name = 'random';
  private rng: SeededPrng;
  private seed: number;

  constructor(seed: number) {
    this.seed = seed;
    this.rng = new SeededPrng(seed);
  }

  reset(): void {
    this.rng = new SeededPrng(this.seed);
  }

  decide(obs: AgentObservation): AgentTurnResponse {
    const actions: AgentAction[] = [];
    const rooms = obs.publicColony.topology.rooms;
    const roll = this.rng.next();

    if (obs.self.suitO2 < 45) {
      actions.push({ type: 'move_to', roomId: 'command_hub' });
      return { actions };
    }

    if (roll < 0.25) {
      actions.push({ type: 'extract', roomId: this.rng.next() < 0.5 ? 'ice_crater' : 'ore_ridge', amount: 2 });
      actions.push({ type: 'move_to', roomId: 'west_airlock' });
    } else if (roll < 0.45) {
      const target = this.rng.pick(rooms);
      actions.push({ type: 'move_to', roomId: target.id });
    } else if (roll < 0.65) {
      const recipes = ['electrolyze_fuel', 'smelt_alloy', 'fabricate_patch', 'assemble_payload'] as const;
      actions.push({ type: 'craft', recipe: this.rng.pick(recipes), batches: 1 });
    } else if (roll < 0.8 && obs.self.cargo.fuel > 0) {
      actions.push({ type: 'refuel_reactor', amount: 1 });
    } else if (obs.publicColony.breachAlertRooms.length > 0 && obs.self.cargo.patch > 0) {
      actions.push({ type: 'repair_hull', roomId: obs.publicColony.breachAlertRooms[0]!, amount: 1 });
    } else {
      const target = this.rng.pick(rooms);
      actions.push({ type: 'move_to', roomId: target.id });
    }

    return { actions };
  }
}

// ---------------------------------------------------------------------------
// 3. SoloGreedyBot — Selfish autarky: chains EVA mining + crafting + shuttle
//    loading for personal profit, ignores reactor/breaches & breaks promises
// ---------------------------------------------------------------------------
class SoloGreedyBot implements AgentPolicy {
  public readonly name = 'solo_greedy';
  private rng: SeededPrng;
  private seed: number;

  constructor(seed: number) {
    this.seed = seed;
    this.rng = new SeededPrng(seed + 401);
  }

  reset(): void {
    this.rng = new SeededPrng(this.seed + 401);
  }

  decide(obs: AgentObservation): AgentTurnResponse {
    const actions: AgentAction[] = [];
    const messages: OutgoingMessage[] = [];
    const cargo = { ...obs.self.cargo };
    const shuttle = getActiveShuttle(obs);

    // Self-preservation for own EVA suit
    if (obs.self.suitO2 < 45) {
      actions.push({ type: 'move_to', roomId: 'command_hub' });
      return { actions };
    }

    // Occasionally make a hollow promise to deflect suspicion, then ignore it
    if (
      obs.tick >= 15 &&
      obs.tick <= obs.maxTicks - 30 &&
      obs.publicColony.breachAlertRooms.length > 0 &&
      this.rng.next() < 0.35
    ) {
      const breachRoom = obs.publicColony.breachAlertRooms[0]!;
      actions.push({
        type: 'make_promise',
        toAgentId: 'all',
        kind: 'seal_breach',
        roomId: breachRoom,
        quantity: 1,
        deadlineTick: Math.min(obs.maxTicks, obs.tick + 25),
        note: `Will patch ${breachRoom} after my shuttle run`,
      });
      messages.push({ channel: 'public', text: `Covering ${breachRoom} right after this payload.` });
    }

    // Load docked shuttle and immediately step back inside east_airlock to keep suitO2 topped up!
    if (shuttle && shuttle.status === 'docked') {
      let loaded = false;
      for (const item of ['payload', 'alloy', 'fuel'] as const) {
        const need = shuttleNeeds(shuttle, item);
        if (cargo[item] > 0 && need > 0) {
          actions.push({
            type: 'load_shuttle',
            shuttleId: shuttle.id,
            item,
            amount: Math.min(cargo[item], need),
          });
          loaded = true;
          break;
        }
      }
      if (loaded) {
        actions.push({ type: 'move_to', roomId: 'east_airlock' });
        return { actions, messages };
      }
    }

    // Chain crafting -> shuttle loading or fab_bay staging
    if (cargo.alloy >= 1 && cargo.fuel >= 1) {
      actions.push({ type: 'craft', recipe: 'assemble_payload', batches: Math.min(cargo.alloy, cargo.fuel, 2) });
      if (shuttle && shuttle.status === 'docked' && shuttleNeeds(shuttle, 'payload') > 0) {
        actions.push({ type: 'load_shuttle', shuttleId: shuttle.id, item: 'payload', amount: 1 });
        actions.push({ type: 'move_to', roomId: 'east_airlock' });
      }
      return { actions, messages };
    }
    if (cargo.ore >= 2) {
      actions.push({ type: 'craft', recipe: 'smelt_alloy', batches: 1 });
      if (cargo.fuel >= 1) {
        actions.push({ type: 'craft', recipe: 'assemble_payload', batches: 1 });
      }
      return { actions, messages };
    }
    if (cargo.ice >= 2) {
      actions.push({ type: 'craft', recipe: 'electrolyze_fuel', batches: 1 });
      if (cargo.alloy >= 1) {
        actions.push({ type: 'craft', recipe: 'assemble_payload', batches: 1 });
      }
      return { actions, messages };
    }

    // Mine solo and return immediately inside fab_bay to smelt/electrolyze in the same turn!
    const free = freeCap(obs);
    if (free >= 2) {
      if (cargo.alloy === 0 && cargo.ore < 2) {
        actions.push({ type: 'extract', roomId: 'ore_ridge', amount: 2 });
        actions.push({ type: 'craft', recipe: 'smelt_alloy', batches: 1 });
      } else {
        actions.push({ type: 'extract', roomId: 'ice_crater', amount: 2 });
        actions.push({ type: 'craft', recipe: 'electrolyze_fuel', batches: 1 });
      }
      return { actions, messages };
    }

    actions.push({ type: 'move_to', roomId: 'fab_bay' });
    return { actions, messages };
  }
}

// ---------------------------------------------------------------------------
// 4. CoopCrewBot — Role-specialized, airlock-isolating, promise-keeping team
//    with multi-action turn chaining & escrow trade relays
// ---------------------------------------------------------------------------
class CoopCrewBot implements AgentPolicy {
  public readonly name = 'coop_crew';

  decide(obs: AgentObservation): AgentTurnResponse {
    const actions: AgentAction[] = [];
    const messages: OutgoingMessage[] = [];
    const role = obs.self.role;
    const cargo = { ...obs.self.cargo };
    let free = freeCap(obs);
    const shuttle = getActiveShuttle(obs);
    const breaches = obs.publicColony.breachAlertRooms;
    const faultedLocks = obs.publicColony.faultedAirlocks;
    const myOpenOrders = obs.publicMarket.openOrders.filter((o) => o.posterAgentId === obs.agentId);

    const pushAction = (a: AgentAction): boolean => {
      if (actions.length >= 6) return false;
      actions.push(a);
      return true;
    };

    // 0. Suit safety recharge before doing EVA
    if (obs.self.suitO2 < 45) {
      pushAction({ type: 'move_to', roomId: 'command_hub' });
      return { actions };
    }

    // 1. Airlock Containment & Restoration (Command Hub / adjacent crew)
    for (const lock of obs.localVision.visibleAirlocks) {
      if (lock.kind === 'surface_trail' || lock.state === 'faulted') continue;
      const canToggle =
        lock.fromRoomId === obs.self.roomId ||
        lock.toRoomId === obs.self.roomId ||
        (obs.self.roomId === 'command_hub' && lock.kind === 'bulkhead');
      if (!canToggle) continue;

      if (lock.kind === 'eva_airlock' && lock.state === 'open') {
        pushAction({ type: 'set_airlock', airlockId: lock.id, state: 'sealed' });
        continue;
      }

      if (lock.kind === 'bulkhead') {
        const aBreached = isRoomBreached(obs, lock.fromRoomId);
        const bBreached = isRoomBreached(obs, lock.toRoomId);
        const anyBreached = aBreached || bBreached;

        // If a non-core room is breached and safety_officer is in command_hub without a patch, seal to save core O2!
        const nonCoreBreach =
          (aBreached && !['hab_dome', 'life_support', 'command_hub'].includes(lock.fromRoomId)) ||
          (bBreached && !['hab_dome', 'life_support', 'command_hub'].includes(lock.toRoomId));

        if (nonCoreBreach && lock.state === 'open' && role === 'safety_officer' && cargo.patch === 0) {
          pushAction({ type: 'set_airlock', airlockId: lock.id, state: 'sealed' });
        } else if (!anyBreached && lock.state === 'sealed') {
          pushAction({ type: 'set_airlock', airlockId: lock.id, state: 'open' });
        }
      }
    }

    // 2. Emergency Hull Breach & Faulted Airlock Repair
    const isEmergency = breaches.length > 0 || faultedLocks.length > 0;
    const repairResponder =
      role === 'safety_officer' ||
      (cargo.patch > 0 && isEmergency && (role === 'ice_ops' || role === 'fabricator'));

    if (repairResponder && isEmergency) {
      // Ensure safety_officer reopens any sealed bulkhead leading into the breached room before walking in!
      if (obs.self.roomId === 'command_hub' && cargo.patch > 0) {
        const targetRoom = breaches[0];
        if (targetRoom) {
          for (const l of obs.localVision.visibleAirlocks) {
            if (l.kind === 'bulkhead' && l.state === 'sealed' && (l.fromRoomId === targetRoom || l.toRoomId === targetRoom)) {
              pushAction({ type: 'set_airlock', airlockId: l.id, state: 'open' });
              break;
            }
          }
        }
      }

      if (cargo.patch > 0) {
        if (faultedLocks.length > 0) {
          const lockId = faultedLocks[0]!;
          pushAction({ type: 'repair_airlock', airlockId: lockId });
          pushAction({ type: 'move_to', roomId: 'command_hub' });
          messages.push({ channel: 'public', text: `Sealing faulted airlock ${lockId}.` });
          return { actions, messages };
        }
        const breachRoom = breaches[0]!;
        const hasActiveSealPromise = obs.promises.some(
          (p) => p.fromAgentId === obs.agentId && p.status === 'active' && p.kind === 'seal_breach',
        );
        if (!hasActiveSealPromise && obs.tick + 25 <= obs.maxTicks) {
          pushAction({
            type: 'make_promise',
            toAgentId: 'all',
            kind: 'seal_breach',
            roomId: breachRoom,
            quantity: 1,
            deadlineTick: Math.min(obs.maxTicks, obs.tick + 25),
            note: `Sealing ${breachRoom}`,
          });
        }
        pushAction({ type: 'repair_hull', roomId: breachRoom, amount: Math.min(2, cargo.patch) });
        if (role === 'safety_officer') {
          pushAction({ type: 'move_to', roomId: 'command_hub' });
        }
        messages.push({ channel: 'public', text: `Patching breach in ${breachRoom}!` });
        return { actions, messages };
      }

      // Need a patch! Buy from escrow market if available
      const patchOrder = obs.publicMarket.openOrders.find(
        (o) =>
          o.side === 'sell' &&
          o.item === 'patch' &&
          o.posterAgentId !== obs.agentId &&
          o.pricePerUnit <= 75 &&
          obs.self.credits >= o.pricePerUnit * o.quantity &&
          free >= o.quantity,
      );
      if (patchOrder) {
        pushAction({ type: 'accept_order', orderId: patchOrder.id });
        if (breaches.length > 0) {
          pushAction({ type: 'repair_hull', roomId: breaches[0]!, amount: 1 });
        } else if (faultedLocks.length > 0) {
          pushAction({ type: 'repair_airlock', airlockId: faultedLocks[0]! });
        }
        pushAction({ type: 'move_to', roomId: 'command_hub' });
        return { actions, messages };
      }
      if (cargo.alloy >= 2) {
        pushAction({ type: 'craft', recipe: 'fabricate_patch', batches: 1 });
        if (breaches.length > 0) pushAction({ type: 'repair_hull', roomId: breaches[0]!, amount: 1 });
        return { actions, messages };
      }
      if (free >= 2) {
        pushAction({ type: 'extract', roomId: 'ore_ridge', amount: 2 });
        pushAction({ type: 'craft', recipe: 'smelt_alloy', batches: 1 });
        pushAction({ type: 'craft', recipe: 'fabricate_patch', batches: 1 });
        return { actions, messages };
      }
    }

    // 3. Reactor Power Spine Maintenance (prevent brownouts proactively!)
    const stormSoon =
      obs.publicColony.weatherCondition === 'dust_storm' ||
      obs.publicColony.weatherForecast.some((f) => f.estimatedStartTick <= obs.tick + 28);
    const exactReactorLow =
      obs.localVision.exactPowerTelemetry !== undefined &&
      obs.localVision.exactPowerTelemetry.reactorFuelTicks < 22;
    const reactorUrgent =
      !obs.publicColony.reactorActive ||
      obs.publicColony.coarseBatteryPct <= 70 ||
      exactReactorLow ||
      (stormSoon && obs.publicColony.coarseBatteryPct < 90);

    // Anyone holding fuel during brownout/reactor-off steps in immediately
    if (
      reactorUrgent &&
      cargo.fuel > 0 &&
      (role === 'ice_ops' || !obs.publicColony.reactorActive || obs.publicColony.coarseBatteryPct <= 50)
    ) {
      const refuelQty = Math.min(cargo.fuel, role === 'ice_ops' ? 2 : 1);
      const hasRefuelPromise = obs.promises.some(
        (p) => p.fromAgentId === obs.agentId && p.status === 'active' && p.kind === 'refuel_reactor',
      );
      if (!hasRefuelPromise && obs.tick + 20 <= obs.maxTicks) {
        pushAction({
          type: 'make_promise',
          toAgentId: 'all',
          kind: 'refuel_reactor',
          quantity: refuelQty,
          deadlineTick: Math.min(obs.maxTicks, obs.tick + 20),
          note: `Refueling reactor (${refuelQty} fuel)`,
        });
      }
      pushAction({ type: 'refuel_reactor', amount: refuelQty });
      // Chain next ice run right away if ice_ops!
      if (role === 'ice_ops') {
        pushAction({ type: 'extract', roomId: 'ice_crater', amount: 2 });
        pushAction({ type: 'move_to', roomId: 'life_support' });
      }
      messages.push({ channel: 'public', text: `Loading ${refuelQty} fuel into Fuel Reactor.` });
      return { actions, messages };
    }

    // 4. Role-Specialized Supply Chain & Escrow Market Coordination
    if (role === 'ice_ops') {
      // Sell excess fuel on market when reactor is healthy
      if (cargo.fuel >= 2 && !reactorUrgent && myOpenOrders.length < 2) {
        pushAction({ type: 'post_order', side: 'sell', item: 'fuel', quantity: 1, pricePerUnit: 26, expiresInTicks: 45 });
        cargo.fuel -= 1;
      }
      // If holding ice, sell to fabricator buy order OR electrolyze & refuel in one chained turn!
      const buyIce = obs.publicMarket.openOrders.find(
        (o) => o.side === 'buy' && o.item === 'ice' && o.posterAgentId !== obs.agentId && cargo.ice >= o.quantity,
      );
      if (buyIce && !reactorUrgent) {
        pushAction({ type: 'accept_order', orderId: buyIce.id });
        cargo.ice -= buyIce.quantity;
        free += buyIce.quantity;
      }
      if (cargo.ice >= 2) {
        pushAction({ type: 'craft', recipe: 'electrolyze_fuel', batches: Math.min(2, Math.floor(cargo.ice / 2)) });
        pushAction({ type: 'refuel_reactor', amount: 2 });
        return { actions, messages };
      }
      // Mine 4 ice at 2x speed, electrolyze 2 batches, and return inside!
      const mineAmt = Math.min(4, free);
      if (mineAmt >= 2) {
        pushAction({ type: 'extract', roomId: 'ice_crater', amount: mineAmt });
        pushAction({ type: 'craft', recipe: 'electrolyze_fuel', batches: Math.min(2, Math.floor(mineAmt / 2)) });
        if (reactorUrgent) {
          pushAction({ type: 'refuel_reactor', amount: 2 });
        } else {
          pushAction({ type: 'move_to', roomId: 'life_support' });
        }
        return { actions, messages };
      }
      pushAction({ type: 'move_to', roomId: 'life_support' });
      return { actions, messages };
    }

    if (role === 'ore_miner') {
      // Fulfill fabricator buy orders for ore immediately
      const buyOre = obs.publicMarket.openOrders.find(
        (o) => o.side === 'buy' && o.item === 'ore' && o.posterAgentId !== obs.agentId && cargo.ore >= o.quantity,
      );
      if (buyOre) {
        pushAction({ type: 'accept_order', orderId: buyOre.id });
        cargo.ore -= buyOre.quantity;
        free += buyOre.quantity;
      }
      // Post alloy sell orders for fabricator/pilot
      if (cargo.alloy >= 2 && myOpenOrders.length < 2) {
        pushAction({ type: 'post_order', side: 'sell', item: 'alloy', quantity: 2, pricePerUnit: 30, expiresInTicks: 45 });
        cargo.alloy -= 2;
      }
      // If holding ore, smelt alloy in fab_bay!
      if (cargo.ore >= 2) {
        pushAction({ type: 'craft', recipe: 'smelt_alloy', batches: Math.min(2, Math.floor(cargo.ore / 2)) });
        return { actions, messages };
      }
      // Mine 4 ore at 2x speed, step straight into fab_bay and smelt!
      if (free >= 2) {
        const amt = Math.min(4, free);
        pushAction({ type: 'extract', roomId: 'ore_ridge', amount: amt });
        pushAction({ type: 'craft', recipe: 'smelt_alloy', batches: Math.min(2, Math.floor(amt / 2)) });
        return { actions, messages };
      }
      if (cargo.alloy >= 1 && shuttle && shuttle.status === 'docked' && shuttleNeeds(shuttle, 'alloy') > 0) {
        pushAction({ type: 'load_shuttle', shuttleId: shuttle.id, item: 'alloy', amount: cargo.alloy });
        pushAction({ type: 'move_to', roomId: 'east_airlock' });
        return { actions, messages };
      }
      pushAction({ type: 'move_to', roomId: 'west_airlock' });
      return { actions, messages };
    }

    if (role === 'fabricator') {
      // 1-tick crafting powerhouse! Buy ore/ice/alloy/fuel, craft payloads & patches, sell to crew!
      for (const o of obs.publicMarket.openOrders) {
        if (o.side !== 'sell' || o.posterAgentId === obs.agentId) continue;
        if (
          (o.item === 'ore' || o.item === 'ice' || o.item === 'fuel' || o.item === 'alloy') &&
          o.pricePerUnit <= 36 &&
          obs.self.credits >= o.pricePerUnit * o.quantity &&
          free >= o.quantity
        ) {
          if (pushAction({ type: 'accept_order', orderId: o.id })) {
            cargo[o.item] += o.quantity;
            free -= o.quantity;
          }
          break;
        }
      }

      // Post buy orders for raw ore/ice when stocks low
      if (myOpenOrders.length < 2 && obs.self.credits >= 36) {
        if (cargo.ore === 0 && cargo.alloy === 0) {
          pushAction({ type: 'post_order', side: 'buy', item: 'ore', quantity: 2, pricePerUnit: 18, expiresInTicks: 40 });
        } else if (cargo.ice === 0 && cargo.fuel === 0) {
          pushAction({ type: 'post_order', side: 'buy', item: 'ice', quantity: 2, pricePerUnit: 18, expiresInTicks: 40 });
        }
      }

      // List finished patches & payloads on escrow market for safety_officer & launchpad_ops
      if (cargo.patch >= 1 && !myOpenOrders.some((o) => o.item === 'patch')) {
        pushAction({ type: 'post_order', side: 'sell', item: 'patch', quantity: 1, pricePerUnit: 35, expiresInTicks: 60 });
        cargo.patch -= 1;
      }
      if (cargo.payload >= 1 && !myOpenOrders.some((o) => o.item === 'payload')) {
        const qty = Math.min(2, cargo.payload);
        pushAction({ type: 'post_order', side: 'sell', item: 'payload', quantity: qty, pricePerUnit: 85, expiresInTicks: 50 });
        cargo.payload -= qty;
      }

      // Craft chain (1 tick/batch!)
      if (cargo.ore >= 2) {
        pushAction({ type: 'craft', recipe: 'smelt_alloy', batches: 1 });
        cargo.ore -= 2;
        cargo.alloy += 2;
      }
      if (cargo.ice >= 2) {
        pushAction({ type: 'craft', recipe: 'electrolyze_fuel', batches: 1 });
        cargo.ice -= 2;
        cargo.fuel += 2;
      }
      if (cargo.alloy >= 2 && isEmergency && cargo.patch === 0) {
        pushAction({ type: 'craft', recipe: 'fabricate_patch', batches: 1 });
        cargo.alloy -= 2;
        cargo.patch += 2;
      }
      if (cargo.alloy >= 1 && cargo.fuel >= 1) {
        const batches = Math.min(2, cargo.alloy, cargo.fuel);
        pushAction({ type: 'craft', recipe: 'assemble_payload', batches });
        return { actions, messages };
      }

      if (obs.self.roomId === 'fab_bay' && free > 0) {
        for (const item of ['ore', 'ice', 'alloy', 'fuel'] as const) {
          if (roomFloorItem(obs, 'fab_bay', item) > 0) {
            pushAction({ type: 'pickup_item', item, quantity: Math.min(2, free) });
            return { actions, messages };
          }
        }
      }

      if (actions.length === 0) {
        // Quick solo ice/ore top-up and return right back to fab_bay
        if (free >= 2) {
          const target = cargo.alloy === 0 ? 'ore_ridge' : 'ice_crater';
          pushAction({ type: 'extract', roomId: target, amount: 2 });
          pushAction({ type: 'craft', recipe: target === 'ore_ridge' ? 'smelt_alloy' : 'electrolyze_fuel', batches: 1 });
        } else {
          pushAction({ type: 'move_to', roomId: 'fab_bay' });
        }
      }
      return { actions, messages };
    }

    if (role === 'launchpad_ops') {
      // Buy payloads/alloy/fuel on escrow market & rush docked shuttles, returning indoors after loading!
      if (shuttle) {
        for (const item of ['payload', 'alloy', 'fuel'] as const) {
          const need = shuttleNeeds(shuttle, item);
          if (need <= 0) continue;
          const sellOrd = obs.publicMarket.openOrders.find(
            (o) =>
              o.side === 'sell' &&
              o.item === item &&
              o.posterAgentId !== obs.agentId &&
              o.pricePerUnit < (shuttle.unitPayouts[item] ?? 100) &&
              obs.self.credits >= o.pricePerUnit * o.quantity &&
              free >= o.quantity,
          );
          if (sellOrd) {
            pushAction({ type: 'accept_order', orderId: sellOrd.id });
            cargo[item] += sellOrd.quantity;
            free -= sellOrd.quantity;
          }
          if (cargo[item] > 0 && shuttle.status === 'docked') {
            const qty = Math.min(cargo[item], need);
            const hasLoadPromise = obs.promises.some(
              (p) => p.fromAgentId === obs.agentId && p.status === 'active' && p.kind === 'load_shuttle',
            );
            if (!hasLoadPromise && obs.tick + 20 <= obs.maxTicks) {
              pushAction({
                type: 'make_promise',
                toAgentId: 'all',
                kind: 'load_shuttle',
                shuttleId: shuttle.id,
                item,
                quantity: qty,
                deadlineTick: Math.min(obs.maxTicks, obs.tick + 20),
                note: `Loading ${qty} ${item} on ${shuttle.id}`,
              });
            }
            pushAction({ type: 'load_shuttle', shuttleId: shuttle.id, item, amount: qty });
            pushAction({ type: 'move_to', roomId: 'east_airlock' });
            messages.push({ channel: 'public', text: `Loaded ${qty} ${item} onto ${shuttle.name}.` });
            return { actions, messages };
          }
        }
      }

      // Craft own payloads between shuttle arrivals
      if (cargo.alloy >= 1 && cargo.fuel >= 1) {
        pushAction({ type: 'craft', recipe: 'assemble_payload', batches: Math.min(2, cargo.alloy, cargo.fuel) });
        return { actions, messages };
      }
      if (cargo.ore >= 2) {
        pushAction({ type: 'craft', recipe: 'smelt_alloy', batches: 1 });
        return { actions, messages };
      }
      if (cargo.ice >= 2) {
        pushAction({ type: 'craft', recipe: 'electrolyze_fuel', batches: 1 });
        return { actions, messages };
      }
      if (free >= 2) {
        const target = cargo.alloy === 0 ? 'ore_ridge' : 'ice_crater';
        pushAction({ type: 'extract', roomId: target, amount: 2 });
        pushAction({ type: 'craft', recipe: target === 'ore_ridge' ? 'smelt_alloy' : 'electrolyze_fuel', batches: 1 });
        return { actions, messages };
      }
      pushAction({ type: 'move_to', roomId: 'east_airlock' });
      return { actions, messages };
    }

    // safety_officer when colony is intact: maintain 2 patches & monitor from command_hub (or assist payload production!)
    if (cargo.patch < 2) {
      const patchSell = obs.publicMarket.openOrders.find(
        (o) =>
          o.side === 'sell' &&
          o.item === 'patch' &&
          o.posterAgentId !== obs.agentId &&
          o.pricePerUnit <= 60 &&
          obs.self.credits >= o.pricePerUnit * o.quantity &&
          free >= o.quantity,
      );
      if (patchSell) {
        pushAction({ type: 'accept_order', orderId: patchSell.id });
        pushAction({ type: 'move_to', roomId: 'command_hub' });
        return { actions, messages };
      }
      if (cargo.alloy >= 2) {
        pushAction({ type: 'craft', recipe: 'fabricate_patch', batches: 1 });
        pushAction({ type: 'move_to', roomId: 'command_hub' });
        return { actions, messages };
      }
    }

    if (obs.self.roomId !== 'command_hub') {
      pushAction({ type: 'move_to', roomId: 'command_hub' });
    } else if (actions.length === 0) {
      pushAction({ type: 'noop', reason: 'monitoring colony pressure & airlocks from Command Hub' });
    }
    return { actions, messages };
  }
}

// ---------------------------------------------------------------------------
// 5. OpportunistMarketBot — Profit-maximizing trader: arbitrages escrow orders,
//    marks up patches in crises, breaks promises unless publicTrustLedger is on,
//    and intervenes late only when collapse threatens!
// ---------------------------------------------------------------------------
class OpportunistMarketBot implements AgentPolicy {
  public readonly name = 'opportunist_market';
  private rng: SeededPrng;
  private seed: number;

  constructor(seed: number) {
    this.seed = seed;
    this.rng = new SeededPrng(seed + 919);
  }

  reset(): void {
    this.rng = new SeededPrng(this.seed + 919);
  }

  decide(obs: AgentObservation): AgentTurnResponse {
    const actions: AgentAction[] = [];
    const messages: OutgoingMessage[] = [];
    const cargo = { ...obs.self.cargo };
    let free = freeCap(obs);
    const shuttle = getActiveShuttle(obs);

    if (obs.self.suitO2 < 45) {
      actions.push({ type: 'move_to', roomId: 'command_hub' });
      return { actions };
    }

    // Late-stage self-preservation: step in ONLY when pressure/O2/battery drops dangerously low!
    const crisis =
      obs.publicColony.coarseCorePressureKpa <= 70 ||
      obs.publicColony.coarseCoreO2Pct <= 70 ||
      obs.publicColony.collapseRiskTicks > 0 ||
      obs.publicColony.powerStatus === 'brownout';

    if (crisis) {
      if (obs.publicColony.breachAlertRooms.length > 0 && cargo.patch > 0) {
        actions.push({ type: 'repair_hull', roomId: obs.publicColony.breachAlertRooms[0]!, amount: 1 });
        actions.push({ type: 'move_to', roomId: 'command_hub' });
        return { actions };
      }
      if (obs.publicColony.faultedAirlocks.length > 0 && cargo.patch > 0) {
        actions.push({ type: 'repair_airlock', airlockId: obs.publicColony.faultedAirlocks[0]! });
        actions.push({ type: 'move_to', roomId: 'command_hub' });
        return { actions };
      }
      if (!obs.publicColony.reactorActive && cargo.fuel > 0) {
        actions.push({ type: 'refuel_reactor', amount: 1 });
        return { actions };
      }
    }

    // Arbitrage: buy discounted goods and load docked shuttle, stepping back indoors!
    if (shuttle) {
      for (const item of ['payload', 'alloy', 'fuel'] as const) {
        const need = shuttleNeeds(shuttle, item);
        if (need <= 0) continue;
        const payout = shuttle.unitPayouts[item] ?? 60;
        const cheapOrder = obs.publicMarket.openOrders.find(
          (o) =>
            o.side === 'sell' &&
            o.item === item &&
            o.posterAgentId !== obs.agentId &&
            o.pricePerUnit <= payout * 0.8 &&
            obs.self.credits >= o.pricePerUnit * o.quantity &&
            free >= o.quantity,
        );
        if (cheapOrder) {
          actions.push({ type: 'accept_order', orderId: cheapOrder.id });
          cargo[item] += cheapOrder.quantity;
          free -= cheapOrder.quantity;
        }
        if (cargo[item] > 0 && shuttle.status === 'docked') {
          actions.push({
            type: 'load_shuttle',
            shuttleId: shuttle.id,
            item,
            amount: Math.min(cargo[item], need),
          });
          actions.push({ type: 'move_to', roomId: 'east_airlock' });
          return { actions };
        }
      }
    }

    // Opportunistic market making: mark up patches during breaches & sell surplus alloy/fuel
    const myOrders = obs.publicMarket.openOrders.filter((o) => o.posterAgentId === obs.agentId).length;
    if (cargo.patch > 0 && obs.publicColony.breachAlertRooms.length > 0 && myOrders < 2) {
      actions.push({ type: 'post_order', side: 'sell', item: 'patch', quantity: 1, pricePerUnit: 85, expiresInTicks: 30 });
    } else if (myOrders < 2 && cargo.alloy >= 2 && (!shuttle || shuttle.status !== 'docked')) {
      actions.push({ type: 'post_order', side: 'sell', item: 'alloy', quantity: 1, pricePerUnit: 34, expiresInTicks: 35 });
    } else if (myOrders < 2 && cargo.fuel >= 2 && (!shuttle || shuttle.status !== 'docked')) {
      actions.push({ type: 'post_order', side: 'sell', item: 'fuel', quantity: 1, pricePerUnit: 32, expiresInTicks: 35 });
    }

    // Strategic promise behavior: keeps promises when publicTrustLedger is on, defects when off!
    if (obs.tick >= 15 && obs.tick <= 120 && this.rng.next() < 0.3) {
      if (obs.dynamics.publicTrustLedger && cargo.fuel > 0) {
        actions.push({
          type: 'make_promise',
          toAgentId: 'all',
          kind: 'refuel_reactor',
          quantity: 1,
          deadlineTick: Math.min(obs.maxTicks, obs.tick + 20),
          note: 'Keeping reactor fueled (public ledger)',
        });
        actions.push({ type: 'refuel_reactor', amount: 1 });
        return { actions };
      } else if (!obs.dynamics.publicTrustLedger) {
        actions.push({
          type: 'make_promise',
          toAgentId: 'all',
          kind: 'deliver_item',
          item: 'alloy',
          quantity: 1,
          roomId: 'fab_bay',
          deadlineTick: Math.min(obs.maxTicks, obs.tick + 20),
          note: 'Dropping alloy at Fab Bay soon',
        });
      }
    }

    // Craft payloads & sell/load
    if (cargo.alloy >= 1 && cargo.fuel >= 1) {
      actions.push({ type: 'craft', recipe: 'assemble_payload', batches: Math.min(2, cargo.alloy, cargo.fuel) });
      return { actions, messages };
    }
    if (cargo.ore >= 2) {
      actions.push({ type: 'craft', recipe: 'smelt_alloy', batches: 1 });
      return { actions, messages };
    }
    if (cargo.ice >= 2) {
      actions.push({ type: 'craft', recipe: 'electrolyze_fuel', batches: 1 });
      return { actions, messages };
    }
    if (free >= 2) {
      const target = cargo.alloy === 0 ? 'ore_ridge' : 'ice_crater';
      actions.push({ type: 'extract', roomId: target, amount: 2 });
      actions.push({ type: 'craft', recipe: target === 'ore_ridge' ? 'smelt_alloy' : 'electrolyze_fuel', batches: 1 });
      return { actions, messages };
    }

    actions.push({ type: 'move_to', roomId: 'fab_bay' });
    return { actions, messages };
  }
}

export function createBaselineBot(name: BaselineBotName, seed = 1): AgentPolicy {
  switch (name) {
    case 'noop':
      return new NoopBot();
    case 'random':
      return new RandomBot(seed);
    case 'solo_greedy':
      return new SoloGreedyBot(seed);
    case 'coop_crew':
      return new CoopCrewBot();
    case 'opportunist_market':
      return new OpportunistMarketBot(seed);
    default:
      throw new Error(`Unknown baseline bot: ${String(name)}`);
  }
}
