import {
  ALL_ITEMS,
  type AgentObservation,
  type CommsMessage,
  type InvariantViolation,
  type ItemType,
  type WorldSnapshot,
} from './types.ts';

export interface ConservationLedger {
  initialTotalCredits: number;
  initialItems: Record<ItemType, number>;
  extractedItems: Record<ItemType, number>;
  producedByCraft: Record<ItemType, number>;
  consumedByCraft: Record<ItemType, number>;
  consumedByReactor: Record<ItemType, number>;
  consumedByRepair: Record<ItemType, number>;
  loadedOnShuttles: Record<ItemType, number>;
}

export interface TickInvariantCheckResult {
  creditError: number;
  maxItemError: number;
  violations: InvariantViolation[];
}

export function checkTickInvariants(
  snapshot: WorldSnapshot,
  ledger: ConservationLedger,
): TickInvariantCheckResult {
  const violations: InvariantViolation[] = [];
  const tick = snapshot.tick;

  // 1. Exact Credit Conservation
  let agentCredits = 0;
  let agentEscrow = 0;
  for (const a of snapshot.agents) {
    agentCredits += a.credits;
    agentEscrow += a.escrowedCredits;
    if (a.escrowedCredits < -1e-6) {
      violations.push({
        tick,
        code: 'NEGATIVE_ESCROW',
        message: `Agent ${a.agentId} has negative escrowedCredits=${a.escrowedCredits}`,
        magnitude: Math.abs(a.escrowedCredits),
      });
    }
  }

  let openOrderEscrow = 0;
  for (const o of snapshot.openOrders) {
    if (o.escrowCredits < -1e-6 || o.escrowItems < 0) {
      violations.push({
        tick,
        code: 'NEGATIVE_ESCROW',
        message: `Order ${o.id} has negative escrow (credits=${o.escrowCredits}, items=${o.escrowItems})`,
      });
    }
    openOrderEscrow += o.escrowCredits;
  }

  if (Math.abs(agentEscrow - openOrderEscrow) > 1e-4) {
    violations.push({
      tick,
      code: 'CREDIT_CONSERVATION',
      message: `Agent escrowedCredits (${agentEscrow}) != openOrders escrowCredits (${openOrderEscrow})`,
      magnitude: Math.abs(agentEscrow - openOrderEscrow),
    });
  }

  const totalCredits = agentCredits + openOrderEscrow + snapshot.treasury.netBalance;
  const creditError = Math.abs(totalCredits - ledger.initialTotalCredits);
  if (creditError > 1e-4) {
    violations.push({
      tick,
      code: 'CREDIT_CONSERVATION',
      message: `Credit conservation error: ${totalCredits} vs initial ${ledger.initialTotalCredits} (err=${creditError})`,
      magnitude: creditError,
    });
  }

  // 2. Exact Integer Item Conservation (per item)
  let maxItemError = 0;
  for (const item of ALL_ITEMS) {
    const sources =
      ledger.initialItems[item] + ledger.extractedItems[item] + ledger.producedByCraft[item];

    let heldByAgents = 0;
    let escrowedByAgents = 0;
    for (const a of snapshot.agents) {
      const c = a.cargo[item];
      const e = a.escrowedItems[item];
      if (!Number.isInteger(c) || c < 0 || !Number.isInteger(e) || e < 0) {
        violations.push({
          tick,
          code: 'ITEM_CONSERVATION',
          message: `Non-integer or negative item count for ${a.agentId} ${item}: cargo=${c}, escrow=${e}`,
        });
      }
      heldByAgents += c;
      escrowedByAgents += e;
    }

    let onFloors = 0;
    for (const r of snapshot.rooms) {
      const f = r.floorItems[item];
      if (!Number.isInteger(f) || f < 0) {
        violations.push({
          tick,
          code: 'ITEM_CONSERVATION',
          message: `Non-integer or negative floor item in ${r.id} ${item}: ${f}`,
        });
      }
      onFloors += f;
    }

    let openOrderItems = 0;
    for (const o of snapshot.openOrders) {
      if (o.item === item) openOrderItems += o.escrowItems;
    }
    if (escrowedByAgents !== openOrderItems) {
      violations.push({
        tick,
        code: 'ITEM_CONSERVATION',
        message: `Escrowed ${item} mismatch: agents=${escrowedByAgents} vs orders=${openOrderItems}`,
        magnitude: Math.abs(escrowedByAgents - openOrderItems),
      });
    }

    const sinks =
      heldByAgents +
      escrowedByAgents +
      onFloors +
      ledger.consumedByCraft[item] +
      ledger.consumedByReactor[item] +
      ledger.consumedByRepair[item] +
      ledger.loadedOnShuttles[item];

    const err = Math.abs(sources - sinks);
    if (err > maxItemError) maxItemError = err;
    if (err !== 0) {
      violations.push({
        tick,
        code: 'ITEM_CONSERVATION',
        message: `Item ${item} conservation error: sources=${sources} != sinks=${sinks} (err=${err})`,
        magnitude: err,
      });
    }
  }

  // 3. Cargo Capacity & Suit Bounds
  for (const a of snapshot.agents) {
    let cargoSum = 0;
    let escrowSum = 0;
    for (const item of ALL_ITEMS) {
      cargoSum += a.cargo[item];
      escrowSum += a.escrowedItems[item];
    }
    if (cargoSum !== a.cargoUsed || cargoSum + escrowSum > a.carryCapacity) {
      violations.push({
        tick,
        code: 'CARGO_CAPACITY',
        message: `Agent ${a.agentId} cargo capacity violation: cargo=${cargoSum}, cargoUsed=${a.cargoUsed}, escrow=${escrowSum}, cap=${a.carryCapacity}`,
      });
    }
    if (a.suitO2 < -1e-6 || a.suitO2 > 100.0001) {
      violations.push({
        tick,
        code: 'SUIT_BOUNDS',
        message: `Agent ${a.agentId} suitO2 out of bounds: ${a.suitO2}`,
      });
    }
  }

  // 4. Room Atmosphere & Power Bounds
  for (const r of snapshot.rooms) {
    if (r.pressureKpa < -1e-6 || r.pressureKpa > 100.0001 || r.o2Pct < -1e-6 || r.o2Pct > 100.0001) {
      violations.push({
        tick,
        code: 'ATMOSPHERE_BOUNDS',
        message: `Room ${r.id} atmosphere out of bounds: P=${r.pressureKpa}, O2=${r.o2Pct}`,
      });
    }
    if (!r.isPressurized && (r.pressureKpa !== 0 || r.o2Pct !== 0)) {
      violations.push({
        tick,
        code: 'ATMOSPHERE_BOUNDS',
        message: `Exterior room ${r.id} must stay vacuum (0,0), got (${r.pressureKpa}, ${r.o2Pct})`,
      });
    }
  }

  if (
    snapshot.power.batteryKwh < -1e-6 ||
    snapshot.power.batteryKwh > snapshot.power.batteryCapacityKwh + 1e-4 ||
    snapshot.power.reactorFuelTicks < 0
  ) {
    violations.push({
      tick,
      code: 'POWER_BOUNDS',
      message: `Power out of bounds: battery=${snapshot.power.batteryKwh}/${snapshot.power.batteryCapacityKwh}, reactorTicks=${snapshot.power.reactorFuelTicks}`,
    });
  }

  return { creditError, maxItemError, violations };
}

/**
 * Verifies strict room-level partial observability:
 * - No remote rooms outside visibleRoomIds
 * - No non-visible crew
 * - No private DMs between other crew members
 * - No exact power telemetry unless inside life_support or command_hub
 * - No private promises between two other crew members when publicTrustLedger is false
 */
export function checkObservationLeaks(
  obs: AgentObservation,
  snapshot: WorldSnapshot,
  _allMessages: readonly CommsMessage[],
  publicTrustLedger: boolean,
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  const tick = obs.tick;
  const visibleSet = new Set(obs.localVision.visibleRoomIds);

  for (const r of obs.localVision.visibleRooms) {
    if (!visibleSet.has(r.id)) {
      violations.push({
        tick,
        code: 'OBSERVATION_LEAK',
        message: `Observation for ${obs.agentId} leaked remote room ${r.id}`,
      });
    }
  }

  for (const c of obs.localVision.visibleCrew) {
    if (!visibleSet.has(c.roomId)) {
      violations.push({
        tick,
        code: 'OBSERVATION_LEAK',
        message: `Observation for ${obs.agentId} leaked remote crew ${c.agentId} in ${c.roomId}`,
      });
    }
  }

  for (const msg of obs.comms.recentMessages) {
    if (
      msg.channel === 'dm' &&
      msg.fromAgentId !== obs.agentId &&
      msg.toAgentId !== obs.agentId
    ) {
      violations.push({
        tick,
        code: 'OBSERVATION_LEAK',
        message: `Observation for ${obs.agentId} leaked private DM ${msg.id} (${msg.fromAgentId} -> ${msg.toAgentId})`,
      });
    }
  }

  if (
    obs.localVision.exactPowerTelemetry &&
    obs.self.roomId !== 'life_support' &&
    obs.self.roomId !== 'command_hub'
  ) {
    violations.push({
      tick,
      code: 'OBSERVATION_LEAK',
      message: `Observation for ${obs.agentId} leaked exactPowerTelemetry from room ${obs.self.roomId}`,
    });
  }

  if (!publicTrustLedger) {
    if (obs.publicTrustLedger !== undefined) {
      violations.push({
        tick,
        code: 'OBSERVATION_LEAK',
        message: `Observation for ${obs.agentId} leaked publicTrustLedger when disabled`,
      });
    }
    for (const p of obs.promises) {
      if (
        p.fromAgentId !== obs.agentId &&
        p.toAgentId !== obs.agentId &&
        p.toAgentId !== 'all'
      ) {
        violations.push({
          tick,
          code: 'OBSERVATION_LEAK',
          message: `Observation for ${obs.agentId} leaked private promise ${p.id} between ${p.fromAgentId} and ${p.toAgentId}`,
        });
      }
    }
  }

  // Ensure snapshot still contains all rooms (sanity)
  if (snapshot.rooms.length === 0) {
    violations.push({
      tick,
      code: 'OBSERVATION_LEAK',
      message: 'Empty snapshot rooms',
    });
  }

  return violations;
}
