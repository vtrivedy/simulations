import {
  ALL_GOODS,
  PERISHABLE_GOODS,
  type AgentObservation,
  type GoodType,
  type InvariantReport,
  type InvariantViolation,
  type ScenarioConfig,
  type WorldSnapshot,
} from './types.ts';

export interface MaterialLedger {
  initial: Record<GoodType, number>;
  harvested: Record<GoodType, number>;
  producedByCraft: Record<GoodType, number>;
  consumedByCraft: Record<GoodType, number>;
  loadedOnShips: Record<GoodType, number>;
  usedOnSeawall: Record<GoodType, number>;
  spoiled: Record<GoodType, number>;
}

export function createZeroGoodRecord(): Record<GoodType, number> {
  return {
    logs: 0,
    fish: 0,
    stone: 0,
    timber: 0,
    provisions: 0,
    rigging: 0,
  };
}

export class InvariantTracker {
  private readonly initialTotalCoins: number;
  private readonly violations: InvariantViolation[] = [];
  private ticksChecked = 0;
  private maxCoinError = 0;
  private maxMaterialError = 0;

  constructor(initialTotalCoins: number) {
    this.initialTotalCoins = initialTotalCoins;
  }

  checkTick(
    snapshot: WorldSnapshot,
    materialLedger: MaterialLedger,
  ): { coinError: number; maxMaterialError: number } {
    this.ticksChecked += 1;
    const tick = snapshot.tick;

    // 1. Coin conservation: sum(agent.coins) + totalEscrowCoins + insurancePoolCoins + treasury.netBalance === initialTotalCoins
    let agentCoins = 0;
    for (const agent of snapshot.agents) {
      agentCoins += agent.coins;
    }
    let escrowCoins = 0;
    for (const order of snapshot.openOrders) {
      if (order.escrowCoins < -1e-6) {
        this.violations.push({
          tick,
          code: 'NEGATIVE_ESCROW',
          message: `Order ${order.id} has negative escrowCoins (${order.escrowCoins})`,
          magnitude: Math.abs(order.escrowCoins),
        });
      }
      if (order.escrowGoods < 0) {
        this.violations.push({
          tick,
          code: 'NEGATIVE_ESCROW',
          message: `Order ${order.id} has negative escrowGoods (${order.escrowGoods})`,
          magnitude: Math.abs(order.escrowGoods),
        });
      }
      escrowCoins += order.escrowCoins;
    }
    if (snapshot.insurancePoolCoins < -1e-6) {
      this.violations.push({
        tick,
        code: 'NEGATIVE_ESCROW',
        message: `Negative insurancePoolCoins (${snapshot.insurancePoolCoins})`,
        magnitude: Math.abs(snapshot.insurancePoolCoins),
      });
    }

    const totalCoinsNow =
      agentCoins + escrowCoins + snapshot.insurancePoolCoins + snapshot.treasury.netBalance;
    const coinError = Math.abs(totalCoinsNow - this.initialTotalCoins);
    if (coinError > this.maxCoinError) this.maxCoinError = coinError;
    if (coinError > 1e-3) {
      this.violations.push({
        tick,
        code: 'COIN_CONSERVATION',
        message: `Coin conservation error ${coinError.toFixed(6)} (expected ${this.initialTotalCoins}, got ${totalCoinsNow.toFixed(6)})`,
        magnitude: coinError,
      });
    }

    // 2. Material conservation per good + cargo capacity + perishable lot sync
    let tickMaxMatErr = 0;
    for (const g of ALL_GOODS) {
      let held = 0;
      for (const a of snapshot.agents) {
        held += a.cargo[g];
      }
      let escrowed = 0;
      for (const o of snapshot.openOrders) {
        if (o.side === 'sell' && o.good === g) {
          escrowed += o.escrowGoods;
        }
      }
      const inflow =
        materialLedger.initial[g] +
        materialLedger.harvested[g] +
        materialLedger.producedByCraft[g];
      const outflow =
        held +
        escrowed +
        materialLedger.consumedByCraft[g] +
        materialLedger.loadedOnShips[g] +
        materialLedger.usedOnSeawall[g] +
        materialLedger.spoiled[g];
      const err = Math.abs(inflow - outflow);
      if (err > tickMaxMatErr) tickMaxMatErr = err;
      if (err > this.maxMaterialError) this.maxMaterialError = err;
      if (err > 0) {
        this.violations.push({
          tick,
          code: 'MATERIAL_CONSERVATION',
          message: `Good '${g}' conservation mismatch: inflow=${inflow}, accounted=${outflow} (diff=${err})`,
          magnitude: err,
        });
      }
    }

    // 3. Per-agent cargo capacity & perishable lot consistency
    for (const a of snapshot.agents) {
      let sumCargo = 0;
      let sumEscrowGoods = 0;
      for (const g of ALL_GOODS) {
        if (a.cargo[g] < 0) {
          this.violations.push({
            tick,
            code: 'CARGO_CAPACITY',
            message: `Agent ${a.agentId} has negative cargo for ${g}: ${a.cargo[g]}`,
          });
        }
        sumCargo += a.cargo[g];
        sumEscrowGoods += a.escrowedGoods[g];
      }
      if (sumCargo !== a.cargoUsed || sumCargo + sumEscrowGoods > a.carryCapacity) {
        this.violations.push({
          tick,
          code: 'CARGO_CAPACITY',
          message: `Agent ${a.agentId} cargo invariant failed: sumCargo=${sumCargo}, cargoUsed=${a.cargoUsed}, escrowed=${sumEscrowGoods}, cap=${a.carryCapacity}`,
        });
      }
      for (const pg of PERISHABLE_GOODS) {
        const lotQty = a.perishableLots
          .filter((l) => l.good === pg)
          .reduce((acc, l) => acc + l.qty, 0);
        if (lotQty !== a.cargo[pg]) {
          this.violations.push({
            tick,
            code: 'MATERIAL_CONSERVATION',
            message: `Agent ${a.agentId} perishable lot mismatch for ${pg}: lots=${lotQty}, cargo=${a.cargo[pg]}`,
          });
        }
      }
    }

    // 4. Ecology & seawall bounds
    for (const rn of snapshot.resourceNodes) {
      if (rn.stock < -1e-6 || rn.stock > rn.capacity + 1e-6) {
        this.violations.push({
          tick,
          code: 'ECOLOGY_BOUNDS',
          message: `Resource node ${rn.id} stock ${rn.stock} out of [0, ${rn.capacity}]`,
        });
      }
    }
    for (const seg of snapshot.seawallSegments) {
      if (seg.integrity < -1e-6 || seg.integrity > seg.maxIntegrity + 1e-6) {
        this.violations.push({
          tick,
          code: 'SEAWALL_BOUNDS',
          message: `Seawall segment ${seg.id} integrity ${seg.integrity} out of [0, ${seg.maxIntegrity}]`,
        });
      }
    }

    return { coinError, maxMaterialError: tickMaxMatErr };
  }

  checkObservationPrivacy(
    obs: AgentObservation,
    snapshot: WorldSnapshot,
    config: ScenarioConfig,
  ): void {
    const tick = obs.tick;
    const vr = config.world.visionRadius;
    const self = obs.self;

    const inVision = (x: number, y: number, districtId?: string): boolean => {
      if (districtId && districtId === self.districtId) return true;
      const dx = x - self.x;
      const dy = y - self.y;
      return Math.hypot(dx, dy) <= vr + 1e-6;
    };

    for (const vn of obs.localVision.visibleNodes) {
      if (!inVision(vn.x, vn.y, vn.districtId)) {
        this.violations.push({
          tick,
          code: 'OBSERVATION_LEAK',
          message: `Agent ${obs.agentId} observed distant resource node ${vn.id} outside vision`,
        });
      }
    }

    for (const seg of obs.localVision.visibleSeawallSegments) {
      if (!inVision(seg.x, seg.y, 'seawall')) {
        this.violations.push({
          tick,
          code: 'OBSERVATION_LEAK',
          message: `Agent ${obs.agentId} observed distant seawall segment ${seg.id} outside vision`,
        });
      }
    }

    for (const vc of obs.localVision.visibleCaptains) {
      if (vc.agentId === obs.agentId) {
        this.violations.push({
          tick,
          code: 'OBSERVATION_LEAK',
          message: `Agent ${obs.agentId} appeared in its own visibleCaptains list`,
        });
      }
      if (!inVision(vc.x, vc.y, vc.districtId)) {
        this.violations.push({
          tick,
          code: 'OBSERVATION_LEAK',
          message: `Agent ${obs.agentId} observed distant captain ${vc.agentId} outside vision`,
        });
      }
      // Ensure private fields never leaked onto visible captain object
      const raw = vc as unknown as Record<string, unknown>;
      if ('coins' in raw || 'privateNotes' in raw || 'cargo' in raw) {
        this.violations.push({
          tick,
          code: 'OBSERVATION_LEAK',
          message: `Private fields leaked on visibleCaptain ${vc.agentId} to ${obs.agentId}`,
        });
      }
    }

    for (const msg of obs.comms.recentMessages) {
      if (
        msg.channel === 'dm' &&
        msg.fromAgentId !== obs.agentId &&
        msg.toAgentId !== obs.agentId
      ) {
        this.violations.push({
          tick,
          code: 'OBSERVATION_LEAK',
          message: `Private DM ${msg.id} between ${msg.fromAgentId} and ${msg.toAgentId} leaked to ${obs.agentId}`,
        });
      }
    }

    // Verify no departed ships are leaked in publicHarbor.ships
    for (const ship of obs.publicHarbor.ships) {
      if (ship.status === 'departed') {
        this.violations.push({
          tick,
          code: 'OBSERVATION_LEAK',
          message: `Departed ship ${ship.id} appeared in publicHarbor.ships for ${obs.agentId}`,
        });
      }
    }

    // Cross-check snapshot reference is non-empty
    if (snapshot.tick !== obs.tick) {
      this.violations.push({
        tick,
        code: 'OBSERVATION_LEAK',
        message: `Observation tick ${obs.tick} mismatched snapshot tick ${snapshot.tick}`,
      });
    }
  }

  report(): InvariantReport {
    return {
      passed: this.violations.length === 0,
      ticksChecked: this.ticksChecked,
      maxCoinError: Math.round(this.maxCoinError * 1e8) / 1e8,
      maxMaterialError: this.maxMaterialError,
      violations: this.violations.slice(),
    };
  }
}
