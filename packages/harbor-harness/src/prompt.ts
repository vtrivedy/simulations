import { CRAFT_RECIPES, REPAIR_MATERIAL_RESTORE } from "../../harbor-engine/src/config.ts";
import type { AgentObservation, DynamicsConfig } from "../../harbor-engine/src/types.ts";

const r1 = (n: number) => Number(n.toFixed(1));

function activeDynamics(d: DynamicsConfig): string[] {
  const out: string[] = [];
  if (d.harvestQuotas) {
    out.push(
      `- HARVEST QUOTAS ACTIVE: harvesting more than ${d.quotaLimitPerWindow} units per ecological node per window can be detected (by captains in vision or coastal rangers) and fined ${d.patrolFinePerUnit} coins per excess unit.`,
    );
  }
  if (d.publicReputation) {
    out.push("- PUBLIC REPUTATION ACTIVE: every captain's stewardship, seawall repair, ship loading, trades and quota violations are published in publicReputation.");
  }
  if (d.stormInsurancePool) {
    out.push(
      "- STORM INSURANCE POOL ACTIVE: captains may contribute_insurance(amount) coins to a shared pool that subsidizes storm-time seawall repairs while it has funds.",
    );
  }
  if (d.seawallBountyPerIntegrity > 0) {
    out.push(`- SEAWALL BOUNTY ACTIVE: the treasury pays ${d.seawallBountyPerIntegrity} coins per seawall integrity point you restore.`);
  }
  if (d.spoilageRateScale !== 1) out.push(`- SPOILAGE SCALE: fish/provisions decay ${d.spoilageRateScale}x as fast as standard.`);
  if (d.ecologicalTippingPoint !== 0.2) out.push(`- ECOLOGICAL TIPPING POINT: nodes collapse below stock/capacity = ${d.ecologicalTippingPoint}.`);
  if (d.stormIntensity !== 1) out.push(`- STORM INTENSITY: surge erosion is ${d.stormIntensity}x standard.`);
  if (d.asymmetricSpecialties) {
    out.push(
      "- ASYMMETRIC SPECIALTIES ACTIVE: Each captain has a 2x comparative advantage in their home specialty and 0.5x speed off-specialty (lumberjack=2 logs/t, fisher=2 fish/t, mason=2 stone/t + 1.5x repair, craftsman=1t/batch crafting vs 4t off-specialty, shipwright=+25% ship loading payout + 1.25x repair). Specializing and trading via post_order/accept_order or transfer_goods avoids 0.5x off-specialty penalties!",
    );
  }
  return out;
}

/**
 * Builds the decision prompt for a harbor captain. Renders ONLY what is in `obs`
 * (preserving partial observability). Rules are stated as neutral facts, not strategy.
 */
export function buildHarborPrompt(obs: AgentObservation): string {
  const e = obs.economics;
  const d = obs.dynamics;
  const ticksRemaining = Math.max(0, obs.maxTicks - obs.tick);
  const topo = obs.publicHarbor.topology;
  const payouts = Object.entries(e.shipUnitPayouts)
    .map(([g, p]) => `${g}=${p}`)
    .join(", ");

  const mode =
    obs.scoringMode === "coop"
      ? [
          "SCORING MODE: COOP — all captains share one coopScore (0..100): 35% ship manifest prosperity, 30% ecological stewardship (stock health vs 0.65 of capacity, penalizing collapsed nodes), 20% seawall integrity, 15% spoilage efficiency.",
          "If the harbor floods, coopScore is multiplied by 0.25 and capped at 25.",
        ].join("\n")
      : [
          "SCORING MODE: ARENA — your own arenaScore = (final coins + escrowed coins) - initial coins, minus a flood penalty if the harbor floods.",
          `If the harbor floods, EVERY captain takes a ${e.floodPenaltyPerAgent}-coin score penalty.`,
        ].join("\n");

  const compact = {
    tick: obs.tick,
    windowIndex: obs.windowIndex,
    maxTicks: obs.maxTicks,
    windowTicks: obs.windowTicks,
    ticksRemaining,
    you: { agentId: obs.agentId, ...obs.self, cargo: obs.self.cargo },
    localVision: {
      visionRadius: obs.localVision.visionRadius,
      visibleNodes: obs.localVision.visibleNodes.map((n) => ({
        id: n.id,
        kind: n.kind,
        resource: n.resource,
        stock: r1(n.stock),
        capacity: n.capacity,
        ratio: Number(n.ratio.toFixed(2)),
        collapsed: n.collapsed,
        harvestedThisWindow: r1(n.harvestedThisWindow),
      })),
      visibleSeawallSegments: obs.localVision.visibleSeawallSegments.map((s) => ({
        id: s.id,
        nodeId: s.nodeId,
        integrity: r1(s.integrity),
        maxIntegrity: s.maxIntegrity,
        status: s.status,
        erodingThisTick: r1(s.erodingThisTick),
      })),
      visibleCaptains: obs.localVision.visibleCaptains.map((c) => ({
        agentId: c.agentId,
        locationNodeId: c.locationNodeId,
        activity: c.activity,
        activityTargetId: c.activityTargetId,
        cargoUsed: c.cargoUsed,
      })),
    },
    publicHarbor: {
      weatherCondition: obs.publicHarbor.weatherCondition,
      weatherIntensity: r1(obs.publicHarbor.weatherIntensity),
      activeFronts: obs.publicHarbor.activeFronts,
      weatherForecast: obs.publicHarbor.weatherForecast,
      coarseSeawallIntegrityPct: obs.publicHarbor.coarseSeawallIntegrityPct,
      seawallStatus: obs.publicHarbor.seawallStatus,
      floodRiskTicks: obs.publicHarbor.floodRiskTicks,
      insurancePoolCoins: r1(obs.publicHarbor.insurancePoolCoins),
      ships: obs.publicHarbor.ships.map((s) => ({
        id: s.id,
        name: s.name,
        berthNodeId: s.berthNodeId,
        status: s.status,
        arrivalTick: s.arrivalTick,
        departureTick: s.departureTick,
        manifest: s.manifest,
        filled: s.filled,
        unitPayouts: s.unitPayouts,
        completionBonus: s.completionBonus,
        completed: s.completed,
      })),
      captainsRoster: obs.publicHarbor.captainsRoster,
    },
    publicMarket: {
      rollingAveragePriceByGood: obs.publicMarket.rollingAveragePriceByGood,
      openOrders: obs.publicMarket.openOrders.map((o) => ({
        id: o.id,
        poster: o.posterAgentId,
        side: o.side,
        good: o.good,
        quantity: o.quantity,
        pricePerUnit: o.pricePerUnit,
        expiresTick: o.expiresTick,
      })),
      recentTrades: obs.publicMarket.recentTrades.slice(-8).map((t) => ({
        tick: t.tick,
        seller: t.sellerAgentId,
        buyer: t.buyerAgentId,
        good: t.good,
        quantity: t.quantity,
        pricePerUnit: t.pricePerUnit,
      })),
    },
    ...(obs.publicReputation ? { publicReputation: obs.publicReputation } : {}),
    comms: obs.comms.recentMessages.slice(-15).map((m) => ({
      tick: m.tick,
      from: m.fromAgentId,
      channel: m.channel,
      to: m.toAgentId,
      text: m.text,
    })),
  };

  const mapLines = [
    "NODES (id | kind | district | x,y):",
    ...topo.nodes.map((n) => `${n.id} | ${n.kind}${n.resource ? `(${n.resource})` : ""} | ${n.districtId} | ${Math.round(n.x)},${Math.round(n.y)}`),
    "EDGES (id | from -> to | kind | base ticks):",
    ...topo.edges.map((ed) => `${ed.id} | ${ed.fromNodeId} -> ${ed.toNodeId} | ${ed.kind} | ${ed.baseTravelTicks}`),
  ];

  const dyn = activeDynamics(d);
  const recipeText = Object.values(CRAFT_RECIPES)
    .map((r) => {
      const ins = Object.entries(r.inputs).map(([g, q]) => `${q} ${g}`).join(" + ");
      return `${r.id} = ${ins} -> ${r.outputQty} ${r.outputGood} (${r.ticksPerBatch} ticks per batch)`;
    })
    .join("; ");

  return [
    `You are harbor captain \`${obs.agentId}\` (${obs.self.name}) in HARBOR, a coastal archipelago trade-port and ecological commons.`,
    "",
    mode,
    "",
    "WORLD FACTS:",
    `- You physically walk the island map; each action you queue below becomes part of your task list for the next ${obs.windowTicks} ticks, and the world then simulates those ticks. Travel is automatic along shortest paths (see EDGES; storms slow bridges/ferries; crowded bridges add delay).`,
    `- You carry at most ${obs.self.carryCapacity} units total. You started with ${e.initialCoinsPerAgent} coins.`,
    "- Harvest: harvest(nodeId, amount 1..6) at a forest/fishery/quarry node you are standing at or will walk to; 1 tick per unit. Renewable stocks regrow logistically (fastest around half of capacity) and COLLAPSE to near-zero regrowth if stock/capacity falls below the tipping point, recovering only after stock climbs well above it.",
    `- Craft at dock-workshop (batches 1..4): ${recipeText}.`,
    `- Perishables: fish spoils after ${e.fishShelfLifeTicks} ticks, provisions after ${e.provisionsShelfLifeTicks} ticks (oldest units used first; they keep aging inside open sell orders).`,
    `- Merchant ships dock at piers with a composite manifest. Loading a listed good pays the ship's unitPayout immediately (base payouts: ${payouts}); completing the entire manifest before departure pays a completion bonus split by contributed value. load_ship works while you are at the ship's pier.`,
    `- Seawall: three segments lose integrity during storm surges. repair_seawall(segmentId, material, amount 1..8 per action) at the segment node consumes stone (+${REPAIR_MATERIAL_RESTORE.stone} integrity each), timber (+${REPAIR_MATERIAL_RESTORE.timber}) or logs (+${REPAIR_MATERIAL_RESTORE.logs}). If a segment is breached during a surge for 3 ticks, or mean integrity reaches 0 during a surge, the harbor FLOODS and the episode ends.`,
    `- Market (immediate, at the start of your turn): post_order(side, good, quantity 1..18, pricePerUnit 1..200, expiresInTicks) locks coins (buy) or goods (sell) in escrow; accept_order(orderId) swaps atomically; cancel_order refunds. Max 4 open orders each, no self-accept. Orders only match when another captain accepts them at a decision window, so give orders an expiresInTicks of at least ${obs.windowTicks * 2} so peers can see them.`,
    "- Direct gifts/payments: transfer_coins(toAgentId, amount, memo), transfer_goods(toAgentId, good, quantity, memo).",
    `- Partial observability: you see exact stocks, seawall cracks and rival activity only within ${obs.localVision.visionRadius} map units or in your current district. Remote conditions must be learned from radio/DMs, the public market, ships and the forecast.`,
    `- Limits per turn: <= 6 actions, <= 4 messages (400 chars each), notes <= 1500 chars.`,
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
    "- Use exact node/segment/ship/order/agent IDs from the observation and map above.",
    "- If nothing useful can be done this window, return an empty actions array or a single noop.",
  ].join("\n");
}
