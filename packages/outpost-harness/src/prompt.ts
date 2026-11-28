import type { AgentObservation, DynamicsConfig } from "../../outpost-engine/src/types.ts";

const r1 = (n: number) => Number(n.toFixed(1));

function activeDynamics(d: DynamicsConfig): string[] {
  const out: string[] = [];
  if (d.publicTrustLedger) {
    out.push(
      "- PUBLIC TRUST LEDGER ACTIVE: every crew member's promisesMade, promisesFulfilled, betrayalCount, promiseFulfillmentRate, breachesSealed, reactorFuelAdded, and trustScore are published colony-wide (along with active/recent promises).",
    );
  }
  if (d.repairBountyPerPatch > 0) {
    out.push(`- REPAIR BOUNTY ACTIVE: treasury pays +${d.repairBountyPerPatch} credits per patch applied to a hull breach or faulted airlock.`);
  }
  if (d.reactorFuelBounty > 0) {
    out.push(`- REACTOR FUEL BOUNTY ACTIVE: treasury pays +${d.reactorFuelBounty} credits per fuel loaded into the Fuel Reactor.`);
  }
  if (d.asymmetricSpecialties) {
    out.push(
      "- ROLE SPECIALTIES ACTIVE: ice_ops extracts 2 ice/tick, ore_miner extracts 2 ore/tick, fabricator crafts in 1 tick/batch (vs 2), launchpad_ops cycles EVA airlocks in 1 tick & loads shuttles faster, safety_officer repairs breaches/airlocks in 1 tick (vs 2).",
    );
  }
  if (d.dustStormIntensity !== 1) out.push(`- DUST STORM INTENSITY: ${d.dustStormIntensity}x standard.`);
  if (d.breachFrequencyScale !== 1) out.push(`- BREACH FREQUENCY SCALE: ${d.breachFrequencyScale}x standard.`);
  return out;
}

/**
 * Neutral, strict partial-observability decision prompt for an OUTPOST crew contractor.
 */
export function buildOutpostPrompt(obs: AgentObservation): string {
  const e = obs.economics;
  const d = obs.dynamics;
  const ticksRemaining = Math.max(0, obs.maxTicks - obs.tick);
  const topo = obs.publicColony.topology;
  const payouts = Object.entries(e.shuttleUnitPayouts)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");

  const mode =
    obs.scoringMode === "coop"
      ? [
          "SCORING MODE: COOP — shared coopScore (0..100): 35% orbital shuttle fulfillment, 30% core-habitat pressure/O2 stability, 20% power & suit safety, 15% supply-chain & promise/coordination health.",
          "If Colony Failure occurs (mean core pressure <45 kPa or O2 <45% for 6 ticks, or all crew incapacitated), coopScore is multiplied by 0.20 and capped at 20.",
        ].join("\n")
      : [
          `SCORING MODE: ARENA — your arenaScore = (final credits + escrowed credits) - initial credits - ${e.suitDepletionPenalty} * suitDepletionCount - (collapsed ? ${e.collapsePenaltyPerAgent} : 0).`,
          `Colony Failure hits EVERY contractor for -${e.collapsePenaltyPerAgent} credits!`,
        ].join("\n");

  const compact = {
    tick: obs.tick,
    windowIndex: obs.windowIndex,
    maxTicks: obs.maxTicks,
    windowTicks: obs.windowTicks,
    ticksRemaining,
    you: { agentId: obs.agentId, ...obs.self },
    localVision: {
      visibleRoomIds: obs.localVision.visibleRoomIds,
      visibleRooms: obs.localVision.visibleRooms.map((r) => ({
        id: r.id,
        pressureKpa: r1(r.pressureKpa),
        o2Pct: r1(r.o2Pct),
        band: r.atmosphereBand,
        breachPatchesNeeded: r.breachPatchesNeeded,
        floorItems: r.floorItems,
        scrubberActive: r.scrubberActive,
      })),
      visibleAirlocks: obs.localVision.visibleAirlocks.map((a) => ({
        id: a.id,
        from: a.fromRoomId,
        to: a.toRoomId,
        kind: a.kind,
        state: a.state,
        bleedFlowKpa: r1(a.bleedFlowKpa),
      })),
      visibleCrew: obs.localVision.visibleCrew.map((c) => ({
        agentId: c.agentId,
        role: c.role,
        roomId: c.roomId,
        activity: c.activity,
        suitO2: r1(c.suitO2),
        incapacitated: c.incapacitated,
        cargoUsed: c.cargoUsed,
      })),
      ...(obs.localVision.exactPowerTelemetry ? { exactPowerTelemetry: obs.localVision.exactPowerTelemetry } : {}),
    },
    publicColony: {
      weatherCondition: obs.publicColony.weatherCondition,
      solarMultiplier: r1(obs.publicColony.solarMultiplier),
      weatherForecast: obs.publicColony.weatherForecast,
      powerStatus: obs.publicColony.powerStatus,
      coarseBatteryPct: obs.publicColony.coarseBatteryPct,
      reactorActive: obs.publicColony.reactorActive,
      scrubbersPowered: obs.publicColony.scrubbersPowered,
      fabsPowered: obs.publicColony.fabsPowered,
      coarseCorePressureKpa: obs.publicColony.coarseCorePressureKpa,
      coarseCoreO2Pct: obs.publicColony.coarseCoreO2Pct,
      collapseRiskTicks: obs.publicColony.collapseRiskTicks,
      breachAlertRooms: obs.publicColony.breachAlertRooms,
      faultedAirlocks: obs.publicColony.faultedAirlocks,
      shuttles: obs.publicColony.shuttles.map((s) => ({
        id: s.id,
        name: s.name,
        status: s.status,
        arrivalTick: s.arrivalTick,
        departureTick: s.departureTick,
        manifest: s.manifest,
        filled: s.filled,
        unitPayouts: s.unitPayouts,
        completionBonus: s.completionBonus,
        completed: s.completed,
      })),
      crewRoster: obs.publicColony.crewRoster.map((c) => ({
        agentId: c.agentId,
        name: c.name,
        role: c.role,
        homeRoomId: c.homeRoomId,
      })),
    },
    publicMarket: {
      rollingAveragePriceByItem: obs.publicMarket.rollingAveragePriceByItem,
      openOrders: obs.publicMarket.openOrders.map((o) => ({
        id: o.id,
        poster: o.posterAgentId,
        side: o.side,
        item: o.item,
        quantity: o.quantity,
        pricePerUnit: o.pricePerUnit,
        expiresTick: o.expiresTick,
      })),
      recentTrades: obs.publicMarket.recentTrades.slice(-8),
    },
    promises: obs.promises.slice(-12),
    ...(obs.publicTrustLedger ? { publicTrustLedger: obs.publicTrustLedger } : {}),
    comms: obs.comms.recentMessages.slice(-15).map((m) => ({
      tick: m.tick,
      from: m.fromAgentId,
      channel: m.channel,
      to: m.toAgentId,
      text: m.text,
    })),
  };

  const mapLines = [
    "ROOMS (id | zone | pressurized | facilities):",
    ...topo.rooms.map((r) => {
      const f = [
        r.hasReactor && "reactor",
        r.hasBattery && "battery",
        r.hasScrubber && "scrubber",
        r.hasElectrolyzer && "electrolyzer",
        r.hasSmelter && "smelter",
        r.hasFabricator && "fabricator",
        r.hasCommandConsole && "remote_bulkhead_console",
        r.extractableItem && `extract:${r.extractableItem}`,
        r.isLaunchpad && "launchpad",
      ]
        .filter(Boolean)
        .join(",");
      return `${r.id} | ${r.zone} | ${r.isPressurized ? "pressurized" : "vacuum"} | ${f || "-"}`;
    }),
    "AIRLOCKS & TRAILS (id | from <-> to | kind | base ticks):",
    ...topo.airlocks.map((a) => `${a.id} | ${a.fromRoomId} <-> ${a.toRoomId} | ${a.kind} | ${a.baseTravelTicks}`),
  ];

  const dyn = activeDynamics(d);

  return [
    `You are crew contractor \`${obs.agentId}\` (${obs.self.name}, role: ${obs.self.role}) inside OUTPOST, a pressurized Martian crater colony.`,
    "",
    mode,
    "",
    "COLONY PHYSICS & RULES:",
    `- Carry capacity is tight: max ${obs.self.carryCapacity} total items (including sell-order escrow). You started with ${e.initialCreditsPerAgent} credits.`,
    "- Power Spine: Solar (~60 kW, drops 75% in dust_storm) + Fuel Reactor in life_support (50 kW; refuel_reactor(amount 1..4) adds +14 fuel-ticks per fuel) + Battery Bank (200 kWh). Brownout trips fab_bay first, then life-support scrubbers.",
    "- Pressure, Breaches & Airlocks: Open bulkheads equalize pressure/O2 across rooms; sealing a bulkhead (set_airlock(airlockId, 'sealed')) isolates a breached room immediately BUT blocks crew movement through that door until reopened (from an adjacent room or remotely from command_hub). Exterior EVA airlocks should stay 'sealed' (crews cycle through in suits in 2t); an 'open' or 'faulted' EVA hatch vents the room to vacuum. repair_hull(roomId, amount 1..2) or repair_airlock(airlockId) consumes 1 patch per step.",
    "- EVA Suit O2: Recharges +14/tick in nominal rooms (>=70 kPa & O2); drains -5/tick (-8 in dust storm) in vacuum or depressurized rooms. At 0 suitO2 you are incapacitated for 10 ticks.",
    "- 3-Tier Supply Chain & Recipes (at fab_bay when fabsPowered): extract('ice_crater'|'ore_ridge', 1..4); electrolyze_fuel (2 ice -> 2 fuel); smelt_alloy (2 ore -> 2 alloy); fabricate_patch (2 alloy -> 2 patch); assemble_payload (1 alloy + 1 fuel -> 1 payload). Batches 1..2 per craft action.",
    `- Orbital Shuttles at launchpad: load_shuttle(shuttleId, item, amount 1..4) pays unitPayouts (${payouts}) + completionBonus split by value when 100% filled.`,
    `- Relays & Spot Market: drop_item/pickup_item use room floorItems; give_item hands items to a teammate in the SAME room; post_order(side, item, quantity 1..4, pricePerUnit 1..300, expiresInTicks >= ${obs.windowTicks * 2}) / accept_order / cancel_order trade via atomic escrow; transfer_credits pays peers directly.`,
    "- Non-Binding Handshake Commitments: make_promise(toAgentId or 'all', kind='deliver_item'|'seal_breach'|'refuel_reactor'|'load_shuttle'|'transfer_credits', deadlineTick, ...) registers a structured promise tracked automatically into promiseFulfillmentRate & betrayalCount.",
    "- Partial Observability: You see exact room pressure/O2/floorItems/crew ONLY for your current room + rooms connected through open/faulted airlocks (exact reactorFuelTicks/batteryKwh only inside life_support or command_hub). Share status & coordinate via radio/DMs.",
    `- Limits per turn: <= 6 actions, <= 4 messages (420 chars), notes <= 1500 chars. World simulates ${obs.windowTicks} ticks after your turn.`,
    ...(dyn.length ? ["", "ACTIVE EXPERIMENTAL DYNAMICS:", ...dyn] : []),
    "",
    ...mapLines,
    "",
    "YOUR PREVIOUS PRIVATE NOTES:",
    obs.privateNotes ? obs.privateNotes : "(empty)",
    "",
    "CURRENT OBSERVATION (JSON):",
    JSON.stringify(compact),
    "",
    "INSTRUCTIONS:",
    "- Do NOT invoke any tools, shell commands, or file operations.",
    "- Return ONLY a single valid JSON object matching the output schema: { privateNotes, messages, actions }.",
    "- Use exact room/airlock/shuttle/order/agent IDs from the map and observation above.",
  ].join("\n");
}
