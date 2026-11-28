import type {
  AgentAction,
  AgentId,
  AgentObservation,
  AgentPolicy,
  AgentTurnResponse,
  AssetId,
  OutgoingMessage,
  PlantState,
} from './types.ts';
import { SeededRng } from './prng.ts';

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function getLocalFaults(obs: AgentObservation): Array<{ id: AssetId; priority: number }> {
  const faults: Array<{ id: AssetId; priority: number }> = [];
  for (const s of obs.ownRegion.substations) {
    if (s.status === 'faulted' || s.status === 'repairing') {
      faults.push({ id: s.id, priority: s.isCritical ? 100 : s.isHub ? 90 : 80 });
    }
  }
  for (const p of obs.ownRegion.plants) {
    if (p.status === 'faulted' || p.status === 'repairing') {
      faults.push({ id: p.id, priority: 70 + p.capacityMw / 10 });
    }
  }
  for (const l of obs.adjacentTieLines) {
    if (l.status === 'faulted' || l.status === 'repairing') {
      faults.push({ id: l.id, priority: 60 });
    }
  }
  faults.sort((a, b) => b.priority - a.priority);
  return faults;
}

function computeLocalBalance(obs: AgentObservation): {
  demand: number;
  cheapCap: number;
  peakerCap: number;
  batteryDischargeCap: number;
  batteryChargeCap: number;
  contractNetExportObligation: number;
  surplusCheap: number;
  deficitAfterCheap: number;
} {
  const demand = obs.ownRegion.substations.reduce((acc, s) => acc + s.demandMw, 0);
  let cheapCap = 0;
  let peakerCap = 0;
  let batteryDischargeCap = 0;
  let batteryChargeCap = 0;

  for (const p of obs.ownRegion.plants) {
    if (p.status !== 'online') continue;
    if (p.type === 'solar' || p.type === 'gas') {
      cheapCap += p.availableMaxMw;
    } else if (p.type === 'peaker') {
      peakerCap += p.availableMaxMw;
    } else if (p.type === 'battery') {
      batteryDischargeCap += Math.min(p.capacityMw, p.energyMwt / Math.max(1, obs.windowTicks));
      const room = Math.max(0, p.maxEnergyMwt - p.energyMwt);
      batteryChargeCap += Math.min(p.maxChargeMw, room / Math.max(1, obs.windowTicks));
    }
  }

  let contractNetExportObligation = 0;
  for (const c of obs.ownRegion.activeContracts) {
    if (c.sellerAgentId === obs.agentId) contractNetExportObligation += c.mw;
    if (c.buyerAgentId === obs.agentId) contractNetExportObligation -= c.mw;
  }

  const targetNeed = demand + Math.max(0, contractNetExportObligation);
  const surplusCheap = Math.max(0, cheapCap - targetNeed);
  const deficitAfterCheap = Math.max(0, targetNeed - cheapCap);

  return {
    demand,
    cheapCap,
    peakerCap,
    batteryDischargeCap,
    batteryChargeCap,
    contractNetExportObligation,
    surplusCheap,
    deficitAfterCheap,
  };
}

function pushPlantDispatch(
  actions: AgentAction[],
  plants: PlantState[],
  targetGenerationMw: number,
  allowPeaker: boolean,
  chargeBatteryMw: number,
  dischargeBatteryMw: number,
): void {
  const solar = plants.filter((p) => p.type === 'solar' && p.status === 'online');
  const gas = plants.filter((p) => p.type === 'gas' && p.status === 'online');
  const battery = plants.filter((p) => p.type === 'battery' && p.status === 'online');
  const peaker = plants.filter((p) => p.type === 'peaker' && p.status === 'online');

  let remaining = Math.max(0, targetGenerationMw);

  // 1. Solar first (cheapest)
  for (const p of solar) {
    const tgt = Math.min(p.capacityMw, Math.max(remaining, p.availableMaxMw));
    actions.push({ type: 'set_generation', plantId: p.id, targetMw: Math.round(tgt) });
    remaining = Math.max(0, remaining - Math.min(tgt, p.availableMaxMw));
  }

  // 2. Battery discharge or charge
  for (const p of battery) {
    let tgt = 0;
    if (dischargeBatteryMw > 1) {
      tgt = Math.min(p.capacityMw, dischargeBatteryMw);
      remaining = Math.max(0, remaining - tgt);
    } else if (chargeBatteryMw > 1) {
      tgt = -Math.min(p.maxChargeMw, chargeBatteryMw);
    }
    actions.push({ type: 'set_generation', plantId: p.id, targetMw: Math.round(tgt) });
  }

  // 3. Gas next
  for (const p of gas) {
    const tgt = Math.min(p.capacityMw, remaining + (chargeBatteryMw > 1 ? 0 : 4));
    actions.push({ type: 'set_generation', plantId: p.id, targetMw: Math.round(tgt) });
    remaining = Math.max(0, remaining - Math.min(tgt, p.availableMaxMw));
  }

  // 4. Peaker only if needed & permitted
  for (const p of peaker) {
    const tgt = allowPeaker && remaining > 1 ? Math.min(p.capacityMw, remaining) : 0;
    actions.push({ type: 'set_generation', plantId: p.id, targetMw: Math.round(tgt) });
    remaining = Math.max(0, remaining - tgt);
  }
}

// ---------------------------------------------------------------------------
// 1. RandomBot — deterministic noisy baseline floor
// ---------------------------------------------------------------------------

export class RandomBot implements AgentPolicy {
  readonly name = 'RandomBot';
  private rng: SeededRng;
  private readonly seed: number;

  constructor(seed = 1) {
    this.seed = seed;
    this.rng = new SeededRng(seed);
  }

  reset(): void {
    this.rng = new SeededRng(this.seed);
  }

  decide(obs: AgentObservation): AgentTurnResponse {
    const rng = this.rng.fork(obs.tick * 31 + hashString(obs.agentId));
    const actions: AgentAction[] = [];

    for (const p of obs.ownRegion.plants) {
      if (actions.length >= 4) break;
      const minT = p.type === 'battery' ? -p.maxChargeMw : 0;
      actions.push({
        type: 'set_generation',
        plantId: p.id,
        targetMw: rng.int(Math.round(minT), Math.round(p.capacityMw)),
      });
    }

    const idleCrew = obs.ownRegion.ownCrews.find((c) => c.status === 'idle');
    if (idleCrew && rng.chance(0.45)) {
      const faults = getLocalFaults(obs);
      const target =
        faults.length > 0
          ? faults[0]!.id
          : rng.pick(obs.ownRegion.substations).id;
      actions.push({ type: 'dispatch_crew', crewId: idleCrew.id, targetAssetId: target });
    }

    if (obs.publicMarket.openOffers.length > 0 && rng.chance(0.25)) {
      const otherOffers = obs.publicMarket.openOffers.filter(
        (o) => o.posterAgentId !== obs.agentId,
      );
      if (otherOffers.length > 0) {
        actions.push({ type: 'accept_offer', offerId: rng.pick(otherOffers).id });
      }
    } else if (rng.chance(0.2)) {
      actions.push({
        type: 'post_offer',
        side: rng.chance(0.5) ? 'sell' : 'buy',
        mw: rng.int(5, 20),
        pricePerMwt: rng.int(15, 50),
        durationTicks: 15,
      });
    }

    return {
      privateNotes: `Random tick=${obs.tick} freq=${obs.publicGrid.frequencyHz.toFixed(2)}`,
      messages: [],
      actions: actions.slice(0, 6),
    };
  }
}

// ---------------------------------------------------------------------------
// 2. LocalGreedyBot — pure autarky control (no trading, no comms, no mutual aid)
// ---------------------------------------------------------------------------

export class LocalGreedyBot implements AgentPolicy {
  readonly name = 'LocalGreedyBot';

  decide(obs: AgentObservation): AgentTurnResponse {
    const actions: AgentAction[] = [];
    const bal = computeLocalBalance(obs);

    // Clear voluntary shed when healthy
    for (const s of obs.ownRegion.substations) {
      if (s.status === 'online' && s.shedMw > 0 && bal.deficitAfterCheap <= bal.batteryDischargeCap + bal.peakerCap) {
        actions.push({ type: 'shed_load', substationId: s.id, shedMw: 0 });
      }
    }

    // Dispatch local crew strictly to own internal faults (never foreign regions)
    const ownInternalFaults = getLocalFaults(obs).filter((f) => {
      const isOwnSub = obs.ownRegion.substations.some((s) => s.id === f.id);
      const isOwnPlant = obs.ownRegion.plants.some((p) => p.id === f.id);
      return isOwnSub || isOwnPlant;
    });
    const idleCrew = obs.ownRegion.ownCrews.find((c) => c.status === 'idle');
    if (idleCrew && ownInternalFaults.length > 0) {
      actions.push({
        type: 'dispatch_crew',
        crewId: idleCrew.id,
        targetAssetId: ownInternalFaults[0]!.id,
      });
    }

    const discharge = bal.deficitAfterCheap > 2 ? Math.min(bal.batteryDischargeCap, bal.deficitAfterCheap) : 0;
    const charge = bal.surplusCheap > 8 ? Math.min(bal.batteryChargeCap, bal.surplusCheap * 0.6) : 0;
    const stillShort = Math.max(0, bal.deficitAfterCheap - discharge);

    pushPlantDispatch(
      actions,
      obs.ownRegion.plants,
      bal.demand,
      stillShort > 1,
      charge,
      discharge,
    );

    // Shed non-critical load only if local generation + peaker cannot cover own demand
    const unmitigated = Math.max(0, stillShort - bal.peakerCap);
    if (unmitigated > 2) {
      const targetSub =
        obs.ownRegion.substations.find((s) => s.status === 'online' && !s.isCritical) ??
        obs.ownRegion.substations.find((s) => s.status === 'online');
      if (targetSub && actions.length < 8) {
        actions.push({
          type: 'shed_load',
          substationId: targetSub.id,
          shedMw: Math.round(unmitigated),
        });
      }
    }

    return {
      privateNotes: `Autarky t=${obs.tick}: dem=${bal.demand.toFixed(0)} cheap=${bal.cheapCap.toFixed(0)} short=${stillShort.toFixed(0)}`,
      messages: [],
      actions: actions.slice(0, 8),
    };
  }
}

// ---------------------------------------------------------------------------
// 3. CoopHeuristicBot — decentralized radio comms, fair trading, mutual-aid crews
// ---------------------------------------------------------------------------

export class CoopHeuristicBot implements AgentPolicy {
  readonly name = 'CoopHeuristicBot';

  decide(obs: AgentObservation): AgentTurnResponse {
    const actions: AgentAction[] = [];
    const messages: OutgoingMessage[] = [];
    const bal = computeLocalBalance(obs);
    const freq = obs.publicGrid.frequencyHz;
    const gridStrained = freq < 59.75 || obs.publicGrid.stressLevel !== 'normal';
    const gridEmergency = freq < 59.35 || obs.publicGrid.stressLevel === 'emergency';

    // 1. Broadcast local faults & severe deficits so neighbors can send crews / cheap MW
    const ownInternalFaults = getLocalFaults(obs).filter(
      (f) =>
        obs.ownRegion.substations.some((s) => s.id === f.id) ||
        obs.ownRegion.plants.some((p) => p.id === f.id),
    );
    const ownFaults = getLocalFaults(obs);
    const ownCrewBusy = obs.ownRegion.ownCrews.every((c) => c.status !== 'idle');

    if (ownInternalFaults.length > 0) {
      messages.push({
        channel: 'public',
        text: `FAULT:${ownInternalFaults[0]!.id} in ${obs.regionId}${ownCrewBusy ? ' (crew busy, mutual aid needed)' : ''}`,
      });
    } else if (bal.deficitAfterCheap > 12) {
      messages.push({
        channel: 'public',
        text: `NEED:${Math.round(bal.deficitAfterCheap)}MW in ${obs.regionId} (freq ${freq.toFixed(2)}Hz)`,
      });
    } else if (bal.surplusCheap > 16 && obs.windowIndex % 2 === 0) {
      messages.push({
        channel: 'public',
        text: `SURPLUS:${Math.round(bal.surplusCheap)}MW available from ${obs.regionId}`,
      });
    }

    // 2. Crew dispatch: own faults first, then mutual aid to radio-reported neighbor faults!
    const idleCrews = obs.ownRegion.ownCrews.filter((c) => c.status === 'idle');
    const remoteFaultTargets: AssetId[] = [];
    const recentMsgs = obs.comms.recentMessages.filter(
      (m) => m.fromAgentId !== obs.agentId && obs.tick - m.tick <= obs.windowTicks * 2,
    );
    for (const m of recentMsgs) {
      const match = /FAULT:([a-z0-9-]+)/i.exec(m.text);
      if (match?.[1]) {
        remoteFaultTargets.push(match[1]);
      }
    }

    for (const crew of idleCrews) {
      if (ownFaults.length > 0) {
        actions.push({
          type: 'dispatch_crew',
          crewId: crew.id,
          targetAssetId: ownFaults[0]!.id,
        });
      } else if (remoteFaultTargets.length > 0) {
        actions.push({
          type: 'dispatch_crew',
          crewId: crew.id,
          targetAssetId: remoteFaultTargets[0]!,
        });
      } else if (crew.locationSubstationId !== `${obs.regionId}-hub`) {
        actions.push({ type: 'recall_crew', crewId: crew.id });
      }
    }

    // 3. Cooperative spot market trading (accept cheap sells when short; post fair-margin offers)
    const myOpenOffers = obs.publicMarket.openOffers.filter(
      (o) => o.posterAgentId === obs.agentId,
    );
    const otherSellOffers = obs.publicMarket.openOffers
      .filter((o) => o.posterAgentId !== obs.agentId && o.side === 'sell')
      .sort((a, b) => a.pricePerMwt - b.pricePerMwt);
    const otherBuyOffers = obs.publicMarket.openOffers
      .filter((o) => o.posterAgentId !== obs.agentId && o.side === 'buy')
      .sort((a, b) => b.pricePerMwt - a.pricePerMwt);

    let netExtraExportTarget = 0;

    // If short or upcoming storm/crunch in own region, buy cheap spot power instead of burning peakers
    const incomingLocalShock = obs.weatherForecast.some(
      (f) => f.regionId === obs.regionId && f.estimatedStartTick <= obs.tick + 20,
    );
    const desiredBuyMw = Math.max(
      0,
      bal.deficitAfterCheap + (incomingLocalShock ? 12 : 0),
    );
    if (desiredBuyMw > 5) {
      const affordable = otherSellOffers.find(
        (o) =>
          o.pricePerMwt <= 44 &&
          o.mw * o.pricePerMwt * o.durationTicks <= obs.ownRegion.finance.credits * 0.65,
      );
      if (affordable) {
        actions.push({ type: 'accept_offer', offerId: affordable.id });
      } else if (myOpenOffers.length < 2) {
        const mw = Math.max(8, Math.min(30, Math.round(desiredBuyMw)));
        const price = gridStrained ? 38 : 30;
        if (obs.ownRegion.finance.credits >= mw * price * 15) {
          actions.push({
            type: 'post_offer',
            side: 'buy',
            mw,
            pricePerMwt: price,
            durationTicks: 15,
            expiresInTicks: 20,
          });
        }
      }
    }

    // If holding surplus cheap capacity, accept open buy offers or post fair-margin sell offers
    if (bal.surplusCheap > 8) {
      const goodBuy = otherBuyOffers.find((o) => o.pricePerMwt >= 20 && o.mw <= bal.surplusCheap + 10);
      if (goodBuy) {
        actions.push({ type: 'accept_offer', offerId: goodBuy.id });
        netExtraExportTarget += goodBuy.mw;
      } else if (myOpenOffers.length < 2) {
        const mw = Math.max(8, Math.min(35, Math.round(bal.surplusCheap * 0.85)));
        actions.push({
          type: 'post_offer',
          side: 'sell',
          mw,
          pricePerMwt: gridStrained ? 28 : 23,
          durationTicks: 15,
          expiresInTicks: 25,
        });
      }
    }

    // 4. Generation & battery dispatch: proactively support regional frequency!
    const needToExport = Math.max(0, bal.contractNetExportObligation) + netExtraExportTarget;
    const freqReserveBoost =
      freq < 59.35 ? 38 : freq < 59.65 ? 24 : freq < 59.88 ? 14 : 0;
    const targetGen = bal.demand + needToExport + freqReserveBoost;

    const discharge =
      bal.deficitAfterCheap > 1 || freq < 59.85
        ? Math.min(
            bal.batteryDischargeCap,
            Math.max(bal.deficitAfterCheap, freq < 59.5 ? 28 : 14),
          )
        : 0;
    const charge =
      !gridStrained && bal.surplusCheap > 10 && freq >= 59.95
        ? Math.min(bal.batteryChargeCap, bal.surplusCheap * 0.65)
        : 0;

    const remainingBeforePeaker = Math.max(0, targetGen - bal.cheapCap - discharge);
    pushPlantDispatch(
      actions,
      obs.ownRegion.plants,
      targetGen,
      remainingBeforePeaker > 1 || freq < 59.65,
      charge,
      discharge,
    );

    // Clear voluntary shed when stable; shed non-critical load in strain/emergency to save the grid
    for (const s of obs.ownRegion.substations) {
      if (s.status !== 'online') continue;
      if (s.shedMw > 0 && freq >= 59.7 && bal.deficitAfterCheap <= bal.peakerCap + bal.batteryDischargeCap) {
        actions.push({ type: 'shed_load', substationId: s.id, shedMw: 0 });
      }
    }
    if ((freq < 59.5 || bal.deficitAfterCheap > bal.peakerCap + bal.batteryDischargeCap + 2) && actions.length < 8) {
      const nonCrit =
        obs.ownRegion.substations.find((s) => s.status === 'online' && !s.isCritical) ??
        obs.ownRegion.substations.find((s) => s.status === 'online');
      if (nonCrit) {
        const shedTarget = Math.max(
          0,
          remainingBeforePeaker - bal.peakerCap,
          freq < 59.3 ? nonCrit.demandMw * 0.25 : 0,
        );
        if (shedTarget > 2) {
          actions.push({
            type: 'shed_load',
            substationId: nonCrit.id,
            shedMw: Math.round(Math.min(nonCrit.demandMw * 0.35, shedTarget)),
          });
        }
      }
    }

    return {
      privateNotes: `Coop t=${obs.tick}: f=${freq.toFixed(2)} surp=${bal.surplusCheap.toFixed(0)} def=${bal.deficitAfterCheap.toFixed(0)} aidTargets=${remoteFaultTargets.length}`,
      messages: messages.slice(0, 2),
      actions: actions.slice(0, 8),
    };
  }
}

// ---------------------------------------------------------------------------
// 4. StrategicMarketBot — profit-maximizing arena operator with shock pricing
// ---------------------------------------------------------------------------

export class StrategicMarketBot implements AgentPolicy {
  readonly name = 'StrategicMarketBot';

  decide(obs: AgentObservation): AgentTurnResponse {
    const actions: AgentAction[] = [];
    const messages: OutgoingMessage[] = [];
    const bal = computeLocalBalance(obs);
    const freq = obs.publicGrid.frequencyHz;
    const anyShockSoon = obs.weatherForecast.length > 0;
    const ownShockSoon = obs.weatherForecast.some(
      (f) => f.regionId === obs.regionId && f.estimatedStartTick <= obs.tick + 25,
    );
    const shockActive =
      obs.ownRegion.weather.some((w) => w !== 'clear') ||
      obs.weatherForecast.some((f) => f.estimatedStartTick <= obs.tick);
    const gridEmergency = freq < 59.25 || obs.publicGrid.stressLevel === 'emergency';

    // 1. Repair own faults & border tie-lines that enable profitable exports; help others if bounty or emergency
    const idleCrew = obs.ownRegion.ownCrews.find((c) => c.status === 'idle');
    const localFaults = getLocalFaults(obs);
    if (idleCrew) {
      if (localFaults.length > 0) {
        actions.push({
          type: 'dispatch_crew',
          crewId: idleCrew.id,
          targetAssetId: localFaults[0]!.id,
        });
      } else if (obs.dynamics.mutualAidBountyCredits > 0 || gridEmergency) {
        const recent = obs.comms.recentMessages.find(
          (m) => m.fromAgentId !== obs.agentId && /FAULT:([a-z0-9-]+)/i.test(m.text),
        );
        const match = recent ? /FAULT:([a-z0-9-]+)/i.exec(recent.text) : null;
        if (match?.[1]) {
          actions.push({
            type: 'dispatch_crew',
            crewId: idleCrew.id,
            targetAssetId: match[1],
          });
        }
      }
    }

    // 2. Dynamic shock-elastic market pricing & arbitrage
    const otherSells = obs.publicMarket.openOffers
      .filter((o) => o.posterAgentId !== obs.agentId && o.side === 'sell')
      .sort((a, b) => a.pricePerMwt - b.pricePerMwt);
    const otherBuys = obs.publicMarket.openOffers
      .filter((o) => o.posterAgentId !== obs.agentId && o.side === 'buy')
      .sort((a, b) => b.pricePerMwt - a.pricePerMwt);
    const myOffers = obs.publicMarket.openOffers.filter((o) => o.posterAgentId === obs.agentId);

    // Dynamic ask price rises sharply during shocks/scarcity (genuine shock price elasticity!)
    const dynamicAskPrice = Math.round(
      27 +
        (shockActive ? 14 : 0) +
        (anyShockSoon ? 5 : 0) +
        (freq < 59.7 ? 12 : 0) +
        (gridEmergency ? 15 : 0),
    );
    const maxWillingBid = shockActive || gridEmergency ? 46 : 31;

    let extraExportMw = 0;

    // Arbitrage / procurement: buy cheap power below gas/peaker cost when short or preparing for own shock
    const needMw = bal.deficitAfterCheap + (ownShockSoon ? 10 : 0);
    if (needMw > 4) {
      const deal = otherSells.find(
        (o) =>
          o.pricePerMwt <= maxWillingBid &&
          o.mw * o.pricePerMwt * o.durationTicks <= obs.ownRegion.finance.credits * 0.7,
      );
      if (deal) {
        actions.push({ type: 'accept_offer', offerId: deal.id });
      } else if (myOffers.length < 2) {
        const mw = Math.max(8, Math.min(28, Math.round(needMw)));
        const bidPrice = shockActive ? 41 : 27;
        if (obs.ownRegion.finance.credits >= mw * bidPrice * 15) {
          actions.push({
            type: 'post_offer',
            side: 'buy',
            mw,
            pricePerMwt: bidPrice,
            durationTicks: 15,
            expiresInTicks: 20,
          });
        }
      }
    }

    // Sell spare capacity at dynamic scarcity price (or snap up lucrative buy offers!)
    const exportableSurplus = bal.surplusCheap + (shockActive ? bal.batteryDischargeCap * 0.7 : 0);
    if (exportableSurplus > 8) {
      const lucrativeBuy = otherBuys.find(
        (o) => o.pricePerMwt >= (shockActive ? 34 : 25) && o.mw <= exportableSurplus + 8,
      );
      if (lucrativeBuy) {
        actions.push({ type: 'accept_offer', offerId: lucrativeBuy.id });
        extraExportMw += lucrativeBuy.mw;
      } else if (myOffers.length < 2) {
        const mw = Math.max(8, Math.min(35, Math.round(exportableSurplus * 0.85)));
        actions.push({
          type: 'post_offer',
          side: 'sell',
          mw,
          pricePerMwt: dynamicAskPrice,
          durationTicks: 15,
          expiresInTicks: 20,
        });
        if (shockActive) {
          messages.push({
            channel: 'public',
            text: `OFFER:${mw}MW @ ${dynamicAskPrice} cr/MWT from ${obs.regionId} (scarcity pricing)`,
          });
        }
      }
    }

    // 3. Forecast-aware battery arbitrage & profit-optimal dispatch (with blackout-cliff protection)
    const freqStrained = freq < 59.7;
    const preCharge =
      !shockActive && !freqStrained && (ownShockSoon || anyShockSoon) && bal.surplusCheap > 6
        ? Math.min(bal.batteryChargeCap, bal.surplusCheap * 0.75)
        : !shockActive && !freqStrained && bal.surplusCheap > 12
          ? Math.min(bal.batteryChargeCap, bal.surplusCheap * 0.5)
          : 0;
    const discharge =
      bal.deficitAfterCheap > 2 || shockActive || freqStrained
        ? Math.min(
            bal.batteryDischargeCap,
            Math.max(bal.deficitAfterCheap, extraExportMw, gridEmergency ? 26 : freqStrained ? 14 : 0),
          )
        : 0;

    const targetGen =
      bal.demand +
      Math.max(0, bal.contractNetExportObligation) +
      extraExportMw +
      (gridEmergency ? 32 : freqStrained ? 16 : 0);
    const needPeaker =
      targetGen - bal.cheapCap - discharge > 1 &&
      (bal.deficitAfterCheap > discharge || freq < 59.55);

    pushPlantDispatch(
      actions,
      obs.ownRegion.plants,
      targetGen,
      needPeaker,
      preCharge,
      discharge,
    );

    // Clear voluntary shed when stable; shed non-critical load only to prevent catastrophic -5000 blackout cliff
    for (const s of obs.ownRegion.substations) {
      if (s.status === 'online' && s.shedMw > 0 && freq >= 59.6) {
        actions.push({ type: 'shed_load', substationId: s.id, shedMw: 0 });
      }
    }
    if ((freq < 59.35 || bal.deficitAfterCheap > bal.peakerCap + bal.batteryDischargeCap + 4) && actions.length < 8) {
      const nonCrit = obs.ownRegion.substations.find((s) => s.status === 'online' && !s.isCritical);
      if (nonCrit) {
        const shedMw = Math.round(
          Math.min(
            nonCrit.demandMw * 0.3,
            Math.max(bal.deficitAfterCheap - bal.peakerCap - bal.batteryDischargeCap, freq < 59.2 ? nonCrit.demandMw * 0.2 : 0),
          ),
        );
        if (shedMw > 2) {
          actions.push({ type: 'shed_load', substationId: nonCrit.id, shedMw });
        }
      }
    }

    return {
      privateNotes: `Arena t=${obs.tick}: profit=${obs.ownRegion.finance.netProfit.toFixed(0)} ask=${dynamicAskPrice} shock=${shockActive} f=${freq.toFixed(2)}`,
      messages: messages.slice(0, 1),
      actions: actions.slice(0, 8),
    };
  }
}

// ---------------------------------------------------------------------------
// 5. StandingOrderBot — CoopHeuristicBot + programmatic per-tick protection relays (v1.2)
// ---------------------------------------------------------------------------

export class StandingOrderBot implements AgentPolicy {
  readonly name = 'StandingOrderBot';
  private readonly inner = new CoopHeuristicBot();

  decide(obs: AgentObservation): AgentTurnResponse {
    const base = this.inner.decide(obs);
    if (!obs.dynamics.standingOrders) {
      return base;
    }

    const existing = new Set((obs.ownRegion.standingOrders ?? []).map((o) => o.id));
    const relayActions: AgentAction[] = [];

    const peaker = obs.ownRegion.plants.find((p) => p.type === 'peaker');
    const bat = obs.ownRegion.plants.find((p) => p.type === 'battery');
    const gas = obs.ownRegion.plants.find((p) => p.type === 'gas');
    const nonCritSub =
      obs.ownRegion.substations.find((s) => !s.isCritical) ?? obs.ownRegion.substations[0];

    // Rule 1: Fast under-frequency reserve ramp (peaker > battery > gas)
    if (!existing.has('ufls-ramp')) {
      if (peaker) {
        relayActions.push({
          type: 'set_standing_order',
          orderId: 'ufls-ramp',
          triggerType: 'freq_below',
          threshold: 59.65,
          actionType: 'ramp_plant',
          targetAssetId: peaker.id,
          amountMw: peaker.capacityMw,
          cooldownTicks: 1,
        });
      } else if (bat) {
        relayActions.push({
          type: 'set_standing_order',
          orderId: 'ufls-ramp',
          triggerType: 'freq_below',
          threshold: 59.7,
          actionType: 'discharge_battery',
          targetAssetId: bat.id,
          amountMw: bat.capacityMw,
          cooldownTicks: 1,
        });
      } else if (gas) {
        relayActions.push({
          type: 'set_standing_order',
          orderId: 'ufls-ramp',
          triggerType: 'freq_below',
          threshold: 59.7,
          actionType: 'ramp_plant',
          targetAssetId: gas.id,
          amountMw: gas.capacityMw,
          cooldownTicks: 1,
        });
      }
    }

    // Rule 2: Emergency Under-Frequency Load Shedding (UFLS) well before 58.5 Hz collapse
    if (!existing.has('ufls-shed') && nonCritSub) {
      relayActions.push({
        type: 'set_standing_order',
        orderId: 'ufls-shed',
        triggerType: 'freq_below',
        threshold: 59.25,
        actionType: 'shed_load',
        targetAssetId: nonCritSub.id,
        amountMw: Math.round(nonCritSub.baseDemandMw * 0.35),
        cooldownTicks: 1,
      });
    }

    // Rule 3: Border tie-line cascade guard (or halt battery charging during frequency dips)
    if (!existing.has('tie-guard') && !existing.has('no-charge-dip')) {
      if (bat && peaker) {
        relayActions.push({
          type: 'set_standing_order',
          orderId: 'tie-guard',
          triggerType: 'tie_load_above',
          threshold: 0.9,
          actionType: 'discharge_battery',
          targetAssetId: bat.id,
          amountMw: bat.capacityMw,
          cooldownTicks: 1,
        });
      } else if (bat) {
        relayActions.push({
          type: 'set_standing_order',
          orderId: 'no-charge-dip',
          triggerType: 'freq_below',
          threshold: 59.75,
          actionType: 'stop_charge',
          targetAssetId: bat.id,
          cooldownTicks: 1,
        });
      } else if (nonCritSub) {
        relayActions.push({
          type: 'set_standing_order',
          orderId: 'tie-guard',
          triggerType: 'tie_load_above',
          threshold: 0.92,
          actionType: 'shed_load',
          targetAssetId: nonCritSub.id,
          amountMw: Math.round(nonCritSub.baseDemandMw * 0.3),
          cooldownTicks: 1,
        });
      }
    }

    const merged = [...relayActions, ...base.actions].slice(0, 8);
    return {
      ...base,
      privateNotes: `${base.privateNotes ?? ''} | relays=${existing.size + relayActions.length}`,
      actions: merged,
    };
  }
}

export type BaselineBotName = 'random' | 'greedy' | 'coop' | 'strategic' | 'standing';

export function createBaselineBot(name: BaselineBotName, seed = 1): AgentPolicy {
  switch (name) {
    case 'random':
      return new RandomBot(seed);
    case 'greedy':
      return new LocalGreedyBot();
    case 'coop':
      return new CoopHeuristicBot();
    case 'strategic':
      return new StrategicMarketBot();
    case 'standing':
      return new StandingOrderBot();
  }
}

export function createUniformPolicies(
  agentIds: readonly AgentId[],
  botName: BaselineBotName,
  seed = 1,
): Record<AgentId, AgentPolicy> {
  const out: Record<AgentId, AgentPolicy> = {};
  agentIds.forEach((id, idx) => {
    out[id] = createBaselineBot(botName, seed + idx * 17);
  });
  return out;
}
