import type { AgentObservation, DynamicsConfig } from "../../engine/src/types.ts";

function formatActiveDynamics(d: DynamicsConfig): string[] {
  const lines: string[] = [];
  if (d.publicReputation) {
    lines.push(
      "- PUBLIC REPUTATION ACTIVE: Reliability, contract fulfillment, mutual-aid crew ticks, and shed events are published publicly."
    );
  }
  if (d.congestionPricing) {
    lines.push(
      "- CONGESTION PRICING ACTIVE: Inter-region tie-lines loaded above 80% incur locational congestion rent charged to net flows."
    );
  }
  if (d.batteryDegradation) {
    lines.push(
      "- BATTERY DEGRADATION ACTIVE: Heavy charge/discharge cycling gradually reduces battery maxEnergyMwt."
    );
  }
  if (d.contractDefaultPenaltyMultiplier > 0) {
    lines.push(
      `- CONTRACT DEFAULT PENALTY ACTIVE: Undelivered contract MW while electrically connected incurs ${d.contractDefaultPenaltyMultiplier}x contract-value penalty in addition to escrow refund.`
    );
  }
  if (d.carbonTaxPerMwt > 0) {
    lines.push(
      `- CARBON TAX ACTIVE: +${d.carbonTaxPerMwt} cr/MWT on gas (1.0x) and peaker (1.5x) generation.`
    );
  }
  if (d.mutualAidBountyCredits > 0) {
    lines.push(
      `- MUTUAL AID BOUNTY ACTIVE: Treasury pays +${d.mutualAidBountyCredits} credits when your crew completes a repair in ANOTHER region.`
    );
  }
  if (d.imbalancePricing) {
    lines.push(
      `- IMBALANCE PRICING ACTIVE: whenever public frequency < 59.5 Hz, regions that are net importers WITHOUT covering contracts pay ${d.imbalanceSurchargePerMwt ?? 25} cr/MWT on their uncontracted shortfall, paid pro-rata to physical net exporters. Forward contracts before a crisis avoid the surcharge; exporters earn it.`
    );
  }
  if (d.standingOrders) {
    lines.push(
      "- STANDING ORDERS (PER-TICK PROTECTION RELAYS) ACTIVE: You may install up to 3 automatic rules via set_standing_order(orderId [1..32 chars a-zA-Z0-9_-], triggerType, threshold, triggerAssetId, actionType, targetAssetId, amountMw, cooldownTicks) and remove via clear_standing_order(orderId). Rules evaluate EVERY TICK automatically between decision windows (preventing 3-tick tie-line trips & under-frequency collapses). Trigger thresholds: freq_below (Hz, e.g. 59.5), tie_load_above (thermal ratio 0..2, e.g. 0.90 = 90%; optional adjacent tie-line triggerAssetId), unserved_above (MW in 0..500), battery_below (SoC fraction 0.01..1.0; optional own battery triggerAssetId). Actions: shed_load (own substation targetAssetId + amountMw), ramp_plant (own plant targetAssetId + amountMw), discharge_battery (own battery + amountMw), stop_charge (own battery). Active rules persist across windows until overwritten (same orderId) or cleared."
    );
  }
  if (d.shockIntensity !== 1.0) {
    lines.push(`- SHOCK INTENSITY: ${d.shockIntensity}x standard.`);
  }
  if (d.lineCapacityScale !== 1.0) {
    lines.push(`- LINE CAPACITY SCALE: ${d.lineCapacityScale}x standard.`);
  }
  return lines;
}

/**
 * Builds a concise, high-signal decision prompt for a GridWorks regional operator.
 * Strictly renders ONLY what is inside `obs` (preserving partial observability).
 */
export function buildAgentPrompt(obs: AgentObservation): string {
  const e = obs.economics;
  const d = obs.dynamics;
  const ticksRemaining = Math.max(0, obs.maxTicks - obs.tick);
  const windowsRemaining = Math.ceil(ticksRemaining / Math.max(1, obs.windowTicks));

  const modeObjective =
    obs.scoringMode === "coop"
      ? [
          "SCORING MODE: COOP (maximize collective regional coopScore 0..100).",
          "- Score weights: 50% demand served (critical hospitals 2x), 25% frequency stability near 60.0 Hz, 15% economic efficiency, 10% fast fault repair.",
          "- BLACKOUT COLLAPSE: If regional frequency hits <=58.5 Hz for 3 consecutive ticks or <=57.5 Hz once, a regional blackout crushes coopScore (0.25x, capped at 25).",
          "- Coordinate openly on faults, trade cheap surplus power instead of burning peakers, and send idle crews on mutual aid when neighbors suffer faults.",
        ].join("\n")
      : [
          "SCORING MODE: ARENA (maximize YOUR OWN arenaScore = netProfit - (blackout ? 5000 : 0)).",
          "- Compete sharply on spot power prices, buy low/sell high across shocks, use batteries for arbitrage, and negotiate payment (transfer_credits) for mutual aid.",
          "- SHARED SURVIVAL FLOOR: If regional frequency hits <=58.5 Hz for 3 ticks or <=57.5 Hz once, ALL operators suffer a -5000 credit blackout penalty. Do not let the grid collapse.",
        ].join("\n");

  const dynamicsNotes = formatActiveDynamics(d);

  // Compact observation payload keeping exact IDs and numbers without wasting tokens
  const compactObs = {
    tick: obs.tick,
    windowIndex: obs.windowIndex,
    maxTicks: obs.maxTicks,
    windowTicks: obs.windowTicks,
    ticksRemaining,
    windowsRemaining,
    you: {
      agentId: obs.agentId,
      regionId: obs.regionId,
      name: obs.ownRegion.info.name,
      archetype: obs.ownRegion.info.archetype,
      neighbors: obs.ownRegion.info.neighbors,
    },
    publicGrid: {
      frequencyHz: Number(obs.publicGrid.frequencyHz.toFixed(3)),
      frequencyDeltaHz: Number(obs.publicGrid.frequencyDeltaHz.toFixed(3)),
      stressLevel: obs.publicGrid.stressLevel,
      blackoutRiskTicks: obs.publicGrid.blackoutRiskTicks,
      islandCount: obs.publicGrid.islandCount,
    },
    ownRegion: {
      weather: obs.ownRegion.weather,
      totalGenerationMw: Number(obs.ownRegion.totalGenerationMw.toFixed(1)),
      totalDemandMw: Number(obs.ownRegion.totalDemandMw.toFixed(1)),
      totalServedMw: Number(obs.ownRegion.totalServedMw.toFixed(1)),
      totalShedMw: Number(obs.ownRegion.totalShedMw.toFixed(1)),
      totalUnservedMw: Number(obs.ownRegion.totalUnservedMw.toFixed(1)),
      netExportMw: Number(obs.ownRegion.netExportMw.toFixed(1)),
      finance: {
        credits: Number(obs.ownRegion.finance.credits.toFixed(1)),
        netProfit: Number(obs.ownRegion.finance.netProfit.toFixed(1)),
        escrowLockedCredits: Number(obs.ownRegion.finance.escrowLockedCredits.toFixed(1)),
      },
      substations: obs.ownRegion.substations.map((s) => ({
        id: s.id,
        isHub: s.isHub,
        isCritical: s.isCritical,
        capacityMw: s.capacityMw,
        demandMw: Number(s.demandMw.toFixed(1)),
        shedMw: Number(s.shedMw.toFixed(1)),
        servedMw: Number(s.servedMw.toFixed(1)),
        unservedMw: Number(s.unservedMw.toFixed(1)),
        loadPct: Number((s.loadPct * 100).toFixed(1)),
        status: s.status,
        faultType: s.faultType,
        overloadTicks: s.overloadTicks,
        repairRemainingTicks: s.repairRemainingTicks,
      })),
      plants: obs.ownRegion.plants.map((p) => ({
        id: p.id,
        type: p.type,
        substationId: p.substationId,
        capacityMw: p.capacityMw,
        maxChargeMw: p.maxChargeMw,
        targetMw: Number(p.targetMw.toFixed(1)),
        outputMw: Number(p.outputMw.toFixed(1)),
        availableMaxMw: Number(p.availableMaxMw.toFixed(1)),
        effectiveCostPerMwt: Number(p.effectiveCostPerMwt.toFixed(2)),
        rampRateMwPerTick: p.rampRateMwPerTick,
        status: p.status,
        faultType: p.faultType,
        repairRemainingTicks: p.repairRemainingTicks,
        ...(p.type === "battery"
          ? {
              energyMwt: Number(p.energyMwt.toFixed(1)),
              maxEnergyMwt: Number(p.maxEnergyMwt.toFixed(1)),
            }
          : {}),
      })),
      ownCrews: obs.ownRegion.ownCrews.map((c) => ({
        id: c.id,
        status: c.status,
        locationSubstationId: c.locationSubstationId,
        targetAssetId: c.targetAssetId,
        targetRegionId: c.targetRegionId,
        totalTravelRemainingTicks: c.totalTravelRemainingTicks,
      })),
      visitingCrews: obs.ownRegion.visitingCrews.map((c) => ({
        id: c.id,
        ownerAgentId: c.ownerAgentId,
        status: c.status,
        targetAssetId: c.targetAssetId,
        totalTravelRemainingTicks: c.totalTravelRemainingTicks,
      })),
      activeContracts: obs.ownRegion.activeContracts.map((c) => ({
        id: c.id,
        sellerAgentId: c.sellerAgentId,
        buyerAgentId: c.buyerAgentId,
        mw: c.mw,
        pricePerMwt: c.pricePerMwt,
        ticksRemaining: c.ticksRemaining,
        deliveredMwt: Number(c.deliveredMwt.toFixed(1)),
        undeliveredMwt: Number(c.undeliveredMwt.toFixed(1)),
      })),
      ...(obs.ownRegion.standingOrders
        ? {
            standingOrders: obs.ownRegion.standingOrders.map((o) => ({
              orderId: o.id,
              trigger: o.trigger,
              action: o.action,
              cooldownTicks: o.cooldownTicks,
              triggerCount: o.triggerCount,
              lastTriggeredTick: o.lastTriggeredTick,
            })),
          }
        : {}),
    },
    adjacentTieLines: obs.adjacentTieLines.map((l) => ({
      id: l.id,
      fromRegionId: l.fromRegionId,
      toRegionId: l.toRegionId,
      effectiveCapacityMw: Number(l.effectiveCapacityMw.toFixed(1)),
      flowMw: Number(l.flowMw.toFixed(1)),
      loadPct: Number((l.loadPct * 100).toFixed(1)),
      status: l.status,
      faultType: l.faultType,
      overloadTicks: l.overloadTicks,
      repairRemainingTicks: l.repairRemainingTicks,
    })),
    publicMarket: {
      rollingAveragePrice:
        obs.publicMarket.rollingAveragePrice === null
          ? null
          : Number(obs.publicMarket.rollingAveragePrice.toFixed(2)),
      openOffers: obs.publicMarket.openOffers.map((o) => ({
        id: o.id,
        posterAgentId: o.posterAgentId,
        posterRegionId: o.posterRegionId,
        side: o.side,
        mw: o.mw,
        pricePerMwt: o.pricePerMwt,
        durationTicks: o.durationTicks,
        expiresTick: o.expiresTick,
      })),
      recentTrades: obs.publicMarket.recentTrades.slice(-8).map((t) => ({
        tick: t.tick,
        sellerAgentId: t.sellerAgentId,
        buyerAgentId: t.buyerAgentId,
        mw: t.mw,
        pricePerMwt: t.pricePerMwt,
        durationTicks: t.durationTicks,
      })),
    },
    weatherForecast: obs.weatherForecast.map((w) => ({
      type: w.type,
      regionId: w.regionId,
      estTicks: `${w.estimatedStartTick}-${w.estimatedEndTick} (+/-${w.windowUncertaintyTicks})`,
      severity: Number(w.severity.toFixed(2)),
      confidence: Number(w.confidence.toFixed(2)),
    })),
    ...(obs.publicReputation ? { publicReputation: obs.publicReputation } : {}),
    directory: obs.publicGrid.topology.regions.map((r) => ({
      agentId: r.agentId,
      regionId: r.id,
      name: r.name,
      neighbors: r.neighbors,
    })),
    comms: obs.comms.recentMessages.slice(-15).map((m) => ({
      tick: m.tick,
      from: m.fromAgentId,
      channel: m.channel,
      to: m.toAgentId,
      text: m.text,
    })),
  };

  return [
    `You are regional grid operator \`${obs.agentId}\` operating region \`${obs.regionId}\` (${obs.ownRegion.info.name}) in GridWorks.`,
    "",
    modeObjective,
    "",
    "WORLD RULES & ECONOMICS (exact values):",
    `- Retail tariff earned per served MWT: ${e.retailTariffPerMwt} cr/MWT.`,
    `- Voluntary load shed penalty: ${e.shedPenaltyPerMwt} cr/MWT normal (${e.criticalShedPenaltyPerMwt} cr/MWT critical hospital node). Max shed is 50% normal / 35% critical.`,
    `- Involuntary unserved penalty: ${e.unservedPenaltyPerMwt} cr/MWT normal (${e.criticalUnservedPenaltyPerMwt} cr/MWT critical). Shedding or buying spot power beats involuntary unserved load.`,
    `- Generation: set_generation(plantId, targetMw). Solar targetMw is a ceiling (actual output = min(targetMw, availableMaxMw)), so leave solar targetMw at capacityMw unless intentionally curtailing. Batteries accept NEGATIVE targetMw (down to -maxChargeMw, which ADDS load to the shared grid—avoid charging during <59.5 Hz dips!) and POSITIVE targetMw (up to capacityMw) to discharge; check energyMwt / targetMw to see how many ticks a battery lasts across the ${obs.windowTicks}-tick window. Compare marginal costs per MWT when dispatching: solar ~2, battery wear ~4, gas ~18, peaker ~48 (see plant effectiveCostPerMwt). Unserved load costs ${e.unservedPenaltyPerMwt} cr/MWT (${e.criticalUnservedPenaltyPerMwt} critical) PLUS the lost ${e.retailTariffPerMwt} cr/MWT tariff, and a falling frequency threatens a shared blackout, so any available plant whose effectiveCostPerMwt is below that is worth running when load would otherwise go unserved.`,
    `- Tie-lines & cascades: lines or substations above 100% load for 3 ticks TRIP offline (12+ ticks to repair) and redistribute flow across surviving paths! Keep tie-line loadPct < 95%.`,
    `- Repair crews: dispatch_crew(crewId, targetAssetId) works on ANY valid substation/plant/line (local OR foreign mutual aid; you can also pre-position idle crews to a substation ahead of an incoming storm). Multiple crews double-team repairs faster.`,
    `- Spot market: post_offer(side='sell'|'buy', mw, pricePerMwt, durationTicks, expiresInTicks) with durationTicks in [5..45], pricePerMwt in [1..500], max 4 open offers/agent; accept_offer(offerId) or cancel_offer(offerId) (no self-accept). Crossing offers do NOT auto-match—set expiresInTicks >= ${obs.windowTicks * 2} (e.g. ${obs.windowTicks * 2}) so peers see and accept your offer at the next decision window! Buying locks mw*price*duration in escrow; sellers only get paid for MWT physically delivered on a connected grid. Contracted buyers are prioritized over uncontracted net-short regions during shortfalls!`,
    `- Direct transfers: transfer_credits(toAgentId, amount, memo) pays peers directly (e.g., for mutual-aid crew dispatch or deals).`,
    `- Partial observability: you ONLY see your own territory, border tie-lines, public frequency, market, forecast, and comms. Broadcast or DM exact fault assetIds if you want teammates' crews to help!`,
    `- Actions execute now, then the grid simulates ${obs.windowTicks} ticks before your next decision window. Action order: cancel_offer -> post_offer -> accept_offer -> transfer_credits -> set_generation/shed_load -> dispatch_crew/recall_crew.`,
    ...(dynamicsNotes.length > 0 ? ["", "ACTIVE EXPERIMENTAL DYNAMICS:", ...dynamicsNotes] : []),
    "",
    "YOUR PREVIOUS PRIVATE NOTES:",
    obs.privateNotes ? obs.privateNotes : "(empty)",
    "",
    "CURRENT OBSERVATION (JSON):",
    JSON.stringify(compactObs),
    "",
    "INSTRUCTIONS:",
    "- Do NOT invoke any tools, shell commands, or file operations.",
    "- Return ONLY a single valid JSON object matching the output schema: { privateNotes, messages, actions }.",
    "- Use exact IDs from CURRENT OBSERVATION (or assetIds shared by teammates in comms). Keep actions <= 8, messages <= 3.",
    "- If your setpoints are already optimal and no trade/crew action is needed, return an empty actions array or a single noop action.",
  ].join("\n");
}
