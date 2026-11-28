import { describe, expect, test } from "bun:test";
import type { AgentObservation } from "../../harbor-engine/src/types.ts";
import { HarborLunaAgent } from "./luna-agent.ts";
import { buildHarborPrompt } from "./prompt.ts";
import { HARBOR_TURN_JSON_SCHEMA, validateHarborTurnPayload } from "./schema.ts";

function makeObs(overrides: Record<string, unknown> = {}): AgentObservation {
  const obs = {
    schemaVersion: "harbor.v1",
    tick: 15,
    windowIndex: 1,
    maxTicks: 180,
    windowTicks: 15,
    scoringMode: "coop",
    dynamics: {
      harvestQuotas: false,
      quotaLimitPerWindow: 4,
      patrolFinePerUnit: 12,
      publicReputation: false,
      stormInsurancePool: false,
      seawallBountyPerIntegrity: 0,
      spoilageRateScale: 1,
      ecologicalTippingPoint: 0.2,
      stormIntensity: 1,
      asymmetricSpecialties: false,
    },
    economics: {
      initialCoinsPerAgent: 250,
      carryCapacity: 18,
      shipUnitPayouts: { logs: 10, fish: 14, stone: 12, timber: 22, provisions: 34, rigging: 28 },
      fishShelfLifeTicks: 18,
      provisionsShelfLifeTicks: 36,
      insuranceSubsidyPerIntegrity: 6,
      floodPenaltyPerAgent: 400,
    },
    agentId: "captain-pine",
    self: {
      name: "Captain Alder",
      homeDistrictId: "pinewood",
      x: 100,
      y: 80,
      locationNodeId: "pine-south",
      districtId: "pinewood",
      activity: "idle",
      coins: 250,
      escrowedCoins: 0,
      netCoinProfit: 0,
      cargo: { logs: 3, fish: 0, stone: 0, timber: 0, provisions: 0, rigging: 0 },
      cargoUsed: 3,
      carryCapacity: 18,
      escrowedGoods: { logs: 0, fish: 0, stone: 0, timber: 0, provisions: 0, rigging: 0 },
      perishableLots: [],
      minSpoilInTicks: {},
      windowHarvestByNode: {},
    },
    localVision: {
      visionRadius: 250,
      visibleNodes: [
        {
          id: "pine-south", districtId: "pinewood", name: "South Pines", kind: "forest", resource: "logs",
          x: 100, y: 80, stock: 34.2, capacity: 44, ratio: 0.777, baseRegrowthRate: 0.048,
          tippingPointRatio: 0.2, collapsed: false, harvestedThisWindow: 0, totalHarvested: 0,
        },
      ],
      visibleSeawallSegments: [],
      visibleCaptains: [],
    },
    publicHarbor: {
      topology: {
        width: 1000, height: 600, districts: [],
        nodes: [
          { id: "pine-south", districtId: "pinewood", name: "South Pines", kind: "forest", resource: "logs", x: 100, y: 80 },
          { id: "dock-workshop", districtId: "dockyard", name: "Workshop", kind: "workshop", x: 480, y: 300 },
        ],
        edges: [{ id: "e1", name: "Cedar Footbridge", fromNodeId: "pine-south", toNodeId: "dock-workshop", kind: "bridge", baseTravelTicks: 3 }],
      },
      captainsRoster: [{ agentId: "captain-pine", name: "Captain Alder", homeDistrictId: "pinewood", color: "#2e7d4f" }],
      weatherCondition: "calm",
      weatherIntensity: 0,
      activeFronts: [],
      weatherForecast: [],
      coarseSeawallIntegrityPct: 90,
      seawallStatus: "intact",
      floodRiskTicks: 0,
      ships: [],
      insurancePoolCoins: 0,
    },
    publicMarket: { openOrders: [], recentTrades: [], rollingAveragePriceByGood: {} },
    comms: { recentMessages: [], unreadCount: 0 },
    privateNotes: "Plan: harvest logs then craft timber.",
    ...overrides,
  };
  return obs as unknown as AgentObservation;
}

describe("harbor harness schema, prompt, agent", () => {
  test("validate normalizes a full valid turn with nullable optionals", () => {
    const res = validateHarborTurnPayload({
      privateNotes: "notes",
      messages: [
        { channel: "public", toAgentId: null, text: "Selling logs." },
        { channel: "dm", toAgentId: "captain-dock", text: "Need timber?" },
      ],
      actions: [
        { type: "harvest", nodeId: "pine-south", amount: 5 },
        { type: "move_to", nodeId: "dock-workshop" },
        { type: "craft", recipe: "saw_timber", batches: 2 },
        { type: "post_order", side: "sell", good: "timber", quantity: 4, pricePerUnit: 24, expiresInTicks: null },
        { type: "transfer_goods", toAgentId: "captain-dock", good: "logs", quantity: 2, memo: null },
        { type: "noop", reason: null },
      ],
    });
    expect(res.ok).toBe(true);
    expect(res.value?.actions).toHaveLength(6);
    expect(res.value?.messages[0]).toEqual({ channel: "public", text: "Selling logs." });
    expect(res.value?.actions[3]).toEqual({ type: "post_order", side: "sell", good: "timber", quantity: 4, pricePerUnit: 24 });
  });

  test("validate rejects unknown goods, bad recipes, and DMs without a target", () => {
    expect(validateHarborTurnPayload({ privateNotes: "", messages: [], actions: [{ type: "craft", recipe: "brew_ale", batches: 1 }] }).ok).toBe(false);
    expect(validateHarborTurnPayload({ privateNotes: "", messages: [], actions: [{ type: "load_ship", shipId: "s", good: "gold", amount: 1 }] }).ok).toBe(false);
    expect(validateHarborTurnPayload({ privateNotes: "", messages: [{ channel: "dm", toAgentId: null, text: "hi" }], actions: [] }).ok).toBe(false);
    expect(validateHarborTurnPayload({ privateNotes: "", messages: [], actions: [{ type: "harvest", nodeId: "n", amount: 0 }] }).ok).toBe(false);
  });

  test("validate truncates to harbor limits (6 actions, 4 messages, 1500 notes)", () => {
    const res = validateHarborTurnPayload({
      privateNotes: "x".repeat(3000),
      messages: Array.from({ length: 9 }, (_, i) => ({ channel: "public", toAgentId: null, text: `m${i}` })),
      actions: Array.from({ length: 12 }, () => ({ type: "noop", reason: null })),
    });
    expect(res.ok).toBe(true);
    expect(res.value?.privateNotes).toHaveLength(1500);
    expect(res.value?.messages).toHaveLength(4);
    expect(res.value?.actions).toHaveLength(6);
  });

  test("prompt shows map, rules, active dynamics, and a >= 2-window order expiry hint", () => {
    const obs = makeObs({
      scoringMode: "arena",
      dynamics: {
        harvestQuotas: true, quotaLimitPerWindow: 4, patrolFinePerUnit: 12, publicReputation: true,
        stormInsurancePool: true, seawallBountyPerIntegrity: 3, spoilageRateScale: 1.5,
        ecologicalTippingPoint: 0.2, stormIntensity: 1, asymmetricSpecialties: true,
      },
    });
    const p = buildHarborPrompt(obs);
    expect(p).toContain("SCORING MODE: ARENA");
    expect(p).toContain("ASYMMETRIC SPECIALTIES ACTIVE");
    expect(p).toContain("HARVEST QUOTAS ACTIVE");
    expect(p).toContain("STORM INSURANCE POOL ACTIVE");
    expect(p).toContain("SEAWALL BOUNTY ACTIVE");
    expect(p).toContain("expiresInTicks of at least 30");
    expect(p).toContain("amount 1..8 per action");
    expect(p).toContain("saw_timber = 2 logs -> 2 timber (2 ticks per batch)");
    expect(p).toContain("stone (+6 integrity each), timber (+5) or logs (+2.5)");
    expect(p).toContain("pine-south | forest(logs) | pinewood");
    expect(p).toContain("e1 | pine-south -> dock-workshop | bridge | 3");
    expect(p).toContain("Plan: harvest logs then craft timber.");
  });

  test("schema is strict at the root and every action variant", () => {
    expect(HARBOR_TURN_JSON_SCHEMA.additionalProperties).toBe(false);
    const variants = ((HARBOR_TURN_JSON_SCHEMA.properties as any).actions.items.anyOf as any[]);
    expect(variants).toHaveLength(12);
    for (const v of variants) {
      expect(v.additionalProperties).toBe(false);
      expect([...v.required].sort()).toEqual(Object.keys(v.properties).sort());
    }
  });

  test("agent falls back to noop and records telemetry when codex fails", async () => {
    const agent = new HarborLunaAgent({
      maxRetries: 0,
      customRunner: async () => ({ exitCode: 1, stdout: "", stderr: "outage", outputText: "", timedOut: false }),
    });
    const obs = makeObs();
    const turn = await agent.decide(obs);
    expect(turn.actions).toHaveLength(1);
    expect(turn.actions[0]?.type).toBe("noop");
    expect(turn.privateNotes).toBe(obs.privateNotes);
    const t = agent.getTelemetry();
    expect(t.fallbackTurns).toBe(1);
    expect(t.errors).toHaveLength(1);
  });

  test("agent parses a valid mocked codex turn and tracks token usage", async () => {
    const agent = new HarborLunaAgent({
      customRunner: async () => ({
        exitCode: 0,
        stdout: JSON.stringify({ type: "turn.completed", usage: { input_tokens: 900, cached_input_tokens: 300, output_tokens: 40 } }),
        stderr: "",
        outputText: JSON.stringify({
          privateNotes: "go",
          messages: [],
          actions: [{ type: "harvest", nodeId: "pine-south", amount: 6 }],
        }),
        timedOut: false,
      }),
    });
    const turn = await agent.decide(makeObs());
    expect(turn.actions[0]).toEqual({ type: "harvest", nodeId: "pine-south", amount: 6 });
    expect(turn.usage?.inputTokens).toBe(900);
    expect(agent.getTelemetry().succeededTurns).toBe(1);
  });
});
