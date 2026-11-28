import type {
  AgentObservation,
  InvariantReport,
  InvariantViolation,
  TraceRecord,
  WorldSnapshot,
} from './types.ts';

export const CREDIT_EPSILON = 1e-3;
export const POWER_FLOW_EPSILON_MW = 1e-5;

/**
 * Checks conservation & physical bounds on a single WorldSnapshot.
 */
export function checkSnapshotInvariants(
  snapshot: WorldSnapshot,
  initialTotalMoney: number,
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];

  // 1. Exact Credit Conservation: sum(agent.credits) + totalEscrow + treasury.netBalance === initialTotalMoney
  let sumAgentCredits = 0;
  let sumLockedAgentEscrow = 0;
  for (const fin of Object.values(snapshot.finances)) {
    sumAgentCredits += fin.credits;
    sumLockedAgentEscrow += fin.escrowLockedCredits;
    if (fin.escrowLockedCredits < -1e-6) {
      violations.push({
        tick: snapshot.tick,
        code: 'NEGATIVE_ESCROW',
        message: `Agent ${fin.agentId} has negative escrowLockedCredits: ${fin.escrowLockedCredits}`,
        magnitude: Math.abs(fin.escrowLockedCredits),
      });
    }
  }

  let offerEscrow = 0;
  for (const offer of snapshot.openOffers) {
    if (offer.escrowCredits < -1e-6) {
      violations.push({
        tick: snapshot.tick,
        code: 'NEGATIVE_ESCROW',
        message: `Offer ${offer.id} has negative escrowCredits: ${offer.escrowCredits}`,
        magnitude: Math.abs(offer.escrowCredits),
      });
    }
    offerEscrow += offer.escrowCredits;
  }

  let contractEscrow = 0;
  for (const contract of snapshot.activeContracts) {
    if (contract.escrowRemainingCredits < -1e-6) {
      violations.push({
        tick: snapshot.tick,
        code: 'NEGATIVE_ESCROW',
        message: `Contract ${contract.id} has negative escrowRemainingCredits: ${contract.escrowRemainingCredits}`,
        magnitude: Math.abs(contract.escrowRemainingCredits),
      });
    }
    contractEscrow += contract.escrowRemainingCredits;
  }

  const expectedEscrow = offerEscrow + contractEscrow;
  if (Math.abs(expectedEscrow - snapshot.totalEscrowCredits) > CREDIT_EPSILON) {
    violations.push({
      tick: snapshot.tick,
      code: 'CREDIT_CONSERVATION',
      message: `Escrow ledger mismatch: snapshot.totalEscrowCredits=${snapshot.totalEscrowCredits} vs offers+contracts=${expectedEscrow}`,
      magnitude: Math.abs(expectedEscrow - snapshot.totalEscrowCredits),
    });
  }
  if (Math.abs(sumLockedAgentEscrow - expectedEscrow) > CREDIT_EPSILON) {
    violations.push({
      tick: snapshot.tick,
      code: 'CREDIT_CONSERVATION',
      message: `Per-agent locked escrow (${sumLockedAgentEscrow}) != total escrow (${expectedEscrow})`,
      magnitude: Math.abs(sumLockedAgentEscrow - expectedEscrow),
    });
  }

  const totalMoney = sumAgentCredits + expectedEscrow + snapshot.treasury.netBalance;
  const creditErr = Math.abs(totalMoney - initialTotalMoney);
  if (creditErr > CREDIT_EPSILON) {
    violations.push({
      tick: snapshot.tick,
      code: 'CREDIT_CONSERVATION',
      message: `Credit conservation error ${creditErr.toFixed(6)} (total=${totalMoney.toFixed(4)} vs initial=${initialTotalMoney.toFixed(4)})`,
      magnitude: creditErr,
    });
  }

  // 2. Kirchhoff's Current Law (DC Power Flow Conservation)
  if (snapshot.maxPowerFlowErrorMw > POWER_FLOW_EPSILON_MW) {
    violations.push({
      tick: snapshot.tick,
      code: 'POWER_FLOW_CONSERVATION',
      message: `KCL power flow error ${snapshot.maxPowerFlowErrorMw} MW exceeds ${POWER_FLOW_EPSILON_MW} MW`,
      magnitude: snapshot.maxPowerFlowErrorMw,
    });
  }

  // 3. Battery Energy Bounds
  for (const p of snapshot.plants) {
    if (p.type === 'battery') {
      if (p.energyMwt < -1e-4 || p.energyMwt > p.maxEnergyMwt + 1e-4) {
        violations.push({
          tick: snapshot.tick,
          code: 'BATTERY_BOUNDS',
          message: `Battery ${p.id} energyMwt=${p.energyMwt} outside [0, ${p.maxEnergyMwt}]`,
          magnitude: Math.max(-p.energyMwt, p.energyMwt - p.maxEnergyMwt),
        });
      }
    }
  }

  return violations;
}

/**
 * Verifies strict partial observability: an AgentObservation must NEVER leak
 * remote substations, plants, faults, finances, private DMs of third parties,
 * non-incident lines, or unauthorized crews.
 */
export function checkObservationNoLeaks(obs: AgentObservation): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  const ownRegion = obs.regionId;
  const ownAgent = obs.agentId;

  for (const s of obs.ownRegion.substations) {
    if (s.regionId !== ownRegion) {
      violations.push({
        tick: obs.tick,
        code: 'OBSERVATION_LEAK',
        message: `Agent ${ownAgent} observed foreign substation ${s.id} (${s.regionId})`,
      });
    }
  }

  for (const p of obs.ownRegion.plants) {
    if (p.regionId !== ownRegion) {
      violations.push({
        tick: obs.tick,
        code: 'OBSERVATION_LEAK',
        message: `Agent ${ownAgent} observed foreign plant ${p.id} (${p.regionId})`,
      });
    }
  }

  for (const c of obs.ownRegion.ownCrews) {
    if (c.ownerAgentId !== ownAgent) {
      violations.push({
        tick: obs.tick,
        code: 'OBSERVATION_LEAK',
        message: `Agent ${ownAgent} ownCrews contains foreign crew ${c.id}`,
      });
    }
  }

  for (const c of obs.ownRegion.visitingCrews) {
    if (c.ownerAgentId === ownAgent) continue;
    // Visiting crew must currently be located at a substation inside ownRegion
    const inOwnSub = obs.ownRegion.substations.some((s) => s.id === c.locationSubstationId);
    if (!inOwnSub) {
      violations.push({
        tick: obs.tick,
        code: 'OBSERVATION_LEAK',
        message: `Agent ${ownAgent} observed foreign crew ${c.id} outside its territory (${c.locationSubstationId})`,
      });
    }
    // Transiting foreign crew heading elsewhere must have target/route scrubbed
    if (c.targetRegionId !== null && c.targetRegionId !== ownRegion) {
      violations.push({
        tick: obs.tick,
        code: 'OBSERVATION_LEAK',
        message: `Agent ${ownAgent} observed foreign crew ${c.id} target in third region (${c.targetRegionId})`,
      });
    }
  }

  for (const l of obs.adjacentTieLines) {
    if (l.fromRegionId !== ownRegion && l.toRegionId !== ownRegion) {
      violations.push({
        tick: obs.tick,
        code: 'OBSERVATION_LEAK',
        message: `Agent ${ownAgent} observed non-incident tie-line ${l.id} (${l.fromRegionId}-${l.toRegionId})`,
      });
    }
  }

  for (const m of obs.comms.recentMessages) {
    if (m.channel === 'dm' && m.fromAgentId !== ownAgent && m.toAgentId !== ownAgent) {
      violations.push({
        tick: obs.tick,
        code: 'OBSERVATION_LEAK',
        message: `Agent ${ownAgent} observed third-party DM ${m.id} (${m.fromAgentId} -> ${m.toAgentId})`,
      });
    }
  }

  for (const c of obs.ownRegion.activeContracts) {
    if (c.sellerAgentId !== ownAgent && c.buyerAgentId !== ownAgent) {
      violations.push({
        tick: obs.tick,
        code: 'OBSERVATION_LEAK',
        message: `Agent ${ownAgent} observed third-party contract ${c.id}`,
      });
    }
  }

  for (const so of obs.ownRegion.standingOrders ?? []) {
    if (so.agentId !== ownAgent || so.regionId !== ownRegion) {
      violations.push({
        tick: obs.tick,
        code: 'OBSERVATION_LEAK',
        message: `Agent ${ownAgent} observed foreign standing order ${so.id} (${so.agentId})`,
      });
    }
  }

  return violations;
}

/**
 * Full trace auditor over a complete TraceRecord[] array.
 */
export function auditTraceInvariants(records: readonly TraceRecord[]): InvariantReport {
  const header = records.find((r) => r.kind === 'header');
  if (!header || header.kind !== 'header') {
    return {
      passed: false,
      ticksChecked: 0,
      maxCreditError: Infinity,
      maxPowerFlowErrorMw: Infinity,
      violations: [
        {
          tick: 0,
          code: 'CREDIT_CONSERVATION',
          message: 'Trace missing header record',
        },
      ],
    };
  }

  const initialTotalMoney =
    header.agents.length * header.config.economics.initialCreditsPerAgent;
  const violations: InvariantViolation[] = [];
  let ticksChecked = 0;
  let maxCreditError = 0;
  let maxPowerFlowErrorMw = 0;

  for (const rec of records) {
    if (rec.kind === 'tick') {
      ticksChecked += 1;
      maxCreditError = Math.max(maxCreditError, Math.abs(rec.snapshot.creditConservationError));
      maxPowerFlowErrorMw = Math.max(maxPowerFlowErrorMw, rec.snapshot.maxPowerFlowErrorMw);
      violations.push(...checkSnapshotInvariants(rec.snapshot, initialTotalMoney));
    } else if (rec.kind === 'turn') {
      for (const turn of rec.turns) {
        violations.push(...checkObservationNoLeaks(turn.observation));
      }
    }
  }

  return {
    passed: violations.length === 0,
    ticksChecked,
    maxCreditError,
    maxPowerFlowErrorMw,
    violations,
  };
}
