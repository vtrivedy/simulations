import { describe, expect, test } from "bun:test";
import type { AgentObservation } from "../../engine/src/types.ts";
import { CodexLunaAgent } from "./luna-agent.ts";
import { buildAgentPrompt } from "./prompt.ts";
import { AGENT_TURN_JSON_SCHEMA, validateAgentTurnPayload } from "./schema.ts";

function makeSampleObservation(overrides: Partial<AgentObservation> = {}): AgentObservation {
  return {
    schemaVersion: "gridworks.v1",
    tick: 15,
    windowIndex: 1,
    maxTicks: 180,
    windowTicks: 15,
    scoringMode: "coop",
    dynamics: {
      publicReputation: false,
      congestionPricing: false,
      batteryDegradation: false,
      contractDefaultPenaltyMultiplier: 0,
      carbonTaxPerMwt: 0,
      mutualAidBountyCredits: 0,
      imbalancePricing: false,
      imbalanceSurchargePerMwt: 25,
      standingOrders: false,
      shockIntensity: 1.0,
      lineCapacityScale: 1.0,
    },
    economics: {
      initialCreditsPerAgent: 10000,
      retailTariffPerMwt: 32,
      shedPenaltyPerMwt: 55,
      criticalShedPenaltyPerMwt: 160,
      unservedPenaltyPerMwt: 90,
      criticalUnservedPenaltyPerMwt: 220,
      blackoutPenaltyPerAgent: 5000,
    },
    agentId: "op-west",
    regionId: "west",
    ownRegion: {
      info: {
        id: "west",
        agentId: "op-west",
        name: "West Coast",
        archetype: "Coastal renewables",
        color: "#38bdf8",
        center: { x: 150, y: 300 },
        neighbors: ["north", "central"],
      },
      weather: ["storm"],
      substations: [
        {
          id: "west-hub",
          regionId: "west",
          name: "West Hub",
          x: 160,
          y: 280,
          isHub: true,
          isCritical: false,
          capacityMw: 220,
          baseDemandMw: 60,
          demandMw: 65,
          shedMw: 0,
          servedMw: 65,
          unservedMw: 0,
          throughputMw: 110,
          loadPct: 0.5,
          status: "online",
          faultType: "none",
          overloadTicks: 0,
          repairRemainingTicks: 0,
        },
      ],
      plants: [
        {
          id: "west-solar-1",
          regionId: "west",
          substationId: "west-hub",
          name: "West Solar",
          type: "solar",
          capacityMw: 120,
          maxChargeMw: 0,
          targetMw: 30,
          outputMw: 30,
          availableMaxMw: 30,
          marginalCostPerMwt: 2,
          effectiveCostPerMwt: 2,
          rampRateMwPerTick: 120,
          status: "online",
          faultType: "none",
          repairRemainingTicks: 0,
          energyMwt: 0,
          maxEnergyMwt: 0,
          roundTripEfficiency: 1,
        },
        {
          id: "west-gas-1",
          regionId: "west",
          substationId: "west-hub",
          name: "West Gas",
          type: "gas",
          capacityMw: 100,
          maxChargeMw: 0,
          targetMw: 60,
          outputMw: 60,
          availableMaxMw: 100,
          marginalCostPerMwt: 18,
          effectiveCostPerMwt: 18,
          rampRateMwPerTick: 25,
          status: "online",
          faultType: "none",
          repairRemainingTicks: 0,
          energyMwt: 0,
          maxEnergyMwt: 0,
          roundTripEfficiency: 1,
        },
      ],
      ownCrews: [
        {
          id: "crew-west-1",
          ownerRegionId: "west",
          ownerAgentId: "op-west",
          status: "idle",
          locationSubstationId: "west-hub",
          targetSubstationId: null,
          targetAssetId: null,
          targetRegionId: null,
          route: [],
          segmentProgressTicks: 0,
          segmentTotalTicks: 0,
          totalTravelRemainingTicks: 0,
          x: 160,
          y: 280,
        },
      ],
      visitingCrews: [],
      finance: {
        agentId: "op-west",
        regionId: "west",
        credits: 10250,
        initialCredits: 10000,
        netProfit: 250,
        escrowLockedCredits: 0,
        cumulativeRetailRevenue: 2000,
        cumulativeFuelCost: 1750,
        cumulativePenalties: 0,
        cumulativeMarketSales: 0,
        cumulativeMarketPurchases: 0,
        cumulativeTransfersSent: 0,
        cumulativeTransfersReceived: 0,
        cumulativeBounties: 0,
        cumulativeCongestionPaid: 0,
        cumulativeCarbonTax: 0,
      },
      activeContracts: [],
      netExportMw: 25,
      totalGenerationMw: 90,
      totalDemandMw: 65,
      totalServedMw: 65,
      totalShedMw: 0,
      totalUnservedMw: 0,
    },
    adjacentTieLines: [
      {
        id: "line-west-central",
        name: "West-Central Tie",
        fromSubstationId: "west-hub",
        toSubstationId: "central-hub",
        fromRegionId: "west",
        toRegionId: "central",
        isInterRegion: true,
        capacityMw: 90,
        effectiveCapacityMw: 90,
        reactance: 0.1,
        flowMw: 25,
        loadPct: 0.278,
        status: "online",
        faultType: "none",
        overloadTicks: 0,
        repairRemainingTicks: 0,
      },
    ],
    publicGrid: {
      frequencyHz: 59.82,
      frequencyDeltaHz: -0.18,
      stressLevel: "strained",
      blackoutRiskTicks: 0,
      islandCount: 1,
      topology: {
        regions: [
          {
            id: "west",
            agentId: "op-west",
            name: "West Coast",
            archetype: "Coastal renewables",
            color: "#38bdf8",
            center: { x: 150, y: 300 },
            neighbors: ["north", "central"],
          },
          {
            id: "central",
            agentId: "op-central",
            name: "Central Hub",
            archetype: "Transmission nexus",
            color: "#f59e0b",
            center: { x: 500, y: 300 },
            neighbors: ["west"],
          },
        ],
        interRegionLinks: [
          {
            lineId: "line-west-central",
            fromRegionId: "west",
            toRegionId: "central",
            capacityMw: 90,
          },
        ],
        roadLinks: [],
      },
    },
    publicMarket: {
      openOffers: [],
      recentTrades: [],
      rollingAveragePrice: null,
    },
    weatherForecast: [
      {
        id: "wf-1",
        type: "storm",
        regionId: "central",
        estimatedStartTick: 30,
        estimatedEndTick: 60,
        windowUncertaintyTicks: 5,
        severity: 0.8,
        confidence: 0.85,
        label: "Storm moving east",
      },
    ],
    comms: {
      recentMessages: [],
      unreadCount: 0,
    },
    privateNotes: "Storm active locally; keep gas online.",
    ...overrides,
  };
}

describe("schema & prompt & luna-agent", () => {
  test("validateAgentTurnPayload normalizes valid turn with optional nulls", () => {
    const res = validateAgentTurnPayload({
      privateNotes: "Ramping gas to cover storm",
      messages: [
        { channel: "public", toAgentId: null, text: "West storm active, solar down to 30MW." },
        { channel: "dm", toAgentId: "op-central", text: "Can export 20MW at 24 cr." },
      ],
      actions: [
        { type: "set_generation", plantId: "west-gas-1", targetMw: 85 },
        {
          type: "post_offer",
          side: "sell",
          mw: 20,
          pricePerMwt: 24,
          durationTicks: 15,
          expiresInTicks: null,
        },
        { type: "recall_crew", crewId: "crew-west-1", homeSubstationId: null },
        {
          type: "set_standing_order",
          orderId: "ufls-1",
          triggerType: "freq_below",
          threshold: 59.5,
          triggerAssetId: null,
          actionType: "ramp_plant",
          targetAssetId: "west-gas-1",
          amountMw: 100,
          cooldownTicks: 1,
        },
        { type: "clear_standing_order", orderId: "old-rule" },
      ],
    });

    expect(res.ok).toBe(true);
    expect(res.value?.messages).toEqual([
      { channel: "public", text: "West storm active, solar down to 30MW." },
      { channel: "dm", toAgentId: "op-central", text: "Can export 20MW at 24 cr." },
    ]);
    expect(res.value?.actions).toHaveLength(5);
  });

  test("validateAgentTurnPayload rejects malformed DM or negative offer price", () => {
    const badDm = validateAgentTurnPayload({
      privateNotes: "",
      messages: [{ channel: "dm", toAgentId: null, text: "missing target" }],
      actions: [],
    });
    expect(badDm.ok).toBe(false);

    const badOffer = validateAgentTurnPayload({
      privateNotes: "",
      messages: [],
      actions: [
        {
          type: "post_offer",
          side: "sell",
          mw: 10,
          pricePerMwt: -5,
          durationTicks: 15,
          expiresInTicks: null,
        },
      ],
    });
    expect(badOffer.ok).toBe(false);
  });

  test("buildAgentPrompt includes dynamics flags when enabled and preserves mode objective", () => {
    const obs = makeSampleObservation({
      scoringMode: "arena",
      dynamics: {
        publicReputation: true,
        congestionPricing: true,
        batteryDegradation: false,
        contractDefaultPenaltyMultiplier: 0.5,
        carbonTaxPerMwt: 8,
        mutualAidBountyCredits: 300,
        imbalancePricing: true,
        imbalanceSurchargePerMwt: 30,
        standingOrders: true,
        shockIntensity: 1.0,
        lineCapacityScale: 1.0,
      },
    });
    const prompt = buildAgentPrompt(obs);
    expect(prompt).toContain("SCORING MODE: ARENA");
    expect(prompt).toContain("PUBLIC REPUTATION ACTIVE");
    expect(prompt).toContain("CONGESTION PRICING ACTIVE");
    expect(prompt).toContain("CARBON TAX ACTIVE: +8 cr/MWT");
    expect(prompt).toContain("MUTUAL AID BOUNTY ACTIVE: Treasury pays +300");
    expect(prompt).toContain("IMBALANCE PRICING ACTIVE");
    expect(prompt).toContain("STANDING ORDERS (PER-TICK PROTECTION RELAYS) ACTIVE");
    expect(prompt).toContain("Compare marginal costs per MWT");
    expect(prompt).not.toContain("Peakers are expensive");
    expect(prompt).toContain("30 cr/MWT");
    expect(prompt).toContain("west-gas-1");
    expect(prompt).toContain("expiresInTicks >= 30");
    expect(prompt).toContain("leave solar targetMw at capacityMw");
    expect(prompt).toContain("avoid charging during <59.5 Hz dips");
  });

  test("CodexLunaAgent uses fallback noop cleanly when codex fails", async () => {
    const agent = new CodexLunaAgent({
      maxRetries: 0,
      customRunner: async () => ({
        exitCode: 1,
        stdout: "",
        stderr: "simulated outage",
        outputText: "",
        timedOut: false,
      }),
    });

    const obs = makeSampleObservation();
    const turn = await agent.decide(obs);
    expect(turn.actions).toHaveLength(1);
    expect(turn.actions[0]?.type).toBe("noop");
    expect(turn.privateNotes).toBe(obs.privateNotes);

    const tel = agent.getTelemetry();
    expect(tel.turns).toBe(1);
    expect(tel.fallbackTurns).toBe(1);
    expect(tel.errors).toHaveLength(1);
  });

  test("AGENT_TURN_JSON_SCHEMA has strict root schema", () => {
    expect(AGENT_TURN_JSON_SCHEMA.additionalProperties).toBe(false);
    expect(AGENT_TURN_JSON_SCHEMA.required).toEqual(["privateNotes", "messages", "actions"]);
  });
});
