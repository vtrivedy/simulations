import { describe, expect, test } from "bun:test";
import type { AgentObservation } from "../../outpost-engine/src/types.ts";
import { OutpostLunaAgent } from "./luna-agent.ts";
import { buildOutpostPrompt } from "./prompt.ts";
import { OUTPOST_TURN_JSON_SCHEMA, validateOutpostTurnPayload } from "./schema.ts";

function makeObs(overrides: Record<string, unknown> = {}): AgentObservation {
  return {
    schemaVersion: "outpost.v1",
    tick: 15,
    windowIndex: 1,
    maxTicks: 180,
    windowTicks: 15,
    scoringMode: "coop",
    dynamics: {
      publicTrustLedger: false,
      repairBountyPerPatch: 0,
      reactorFuelBounty: 0,
      dustStormIntensity: 1,
      breachFrequencyScale: 1,
      asymmetricSpecialties: true,
    },
    economics: {
      initialCreditsPerAgent: 200,
      carryCapacity: 4,
      shuttleUnitPayouts: { ice: 18, ore: 18, fuel: 42, alloy: 45, patch: 65, payload: 140 },
      collapsePenaltyPerAgent: 5000,
      suitDepletionPenalty: 150,
    },
    agentId: "crew-cmd",
    self: {
      name: "Lt. Solis",
      role: "safety_officer",
      homeRoomId: "command_hub",
      roomId: "command_hub",
      x: 500,
      y: 290,
      activity: "idle",
      suitO2: 100,
      incapacitated: false,
      incapacitatedTicksRemaining: 0,
      suitDepletionCount: 0,
      credits: 200,
      escrowedCredits: 0,
      netCreditProfit: 0,
      cargo: { ice: 0, ore: 0, fuel: 0, alloy: 0, patch: 2, payload: 0 },
      cargoUsed: 2,
      carryCapacity: 4,
      escrowedItems: { ice: 0, ore: 0, fuel: 0, alloy: 0, patch: 0, payload: 0 },
    },
    localVision: {
      visibleRoomIds: ["command_hub", "fab_bay"],
      visibleRooms: [],
      visibleAirlocks: [],
      visibleCrew: [],
    },
    publicColony: {
      topology: {
        width: 1000,
        height: 600,
        solarFarmRect: { x: 675, y: 55, width: 295, height: 100 },
        rooms: [
          {
            id: "command_hub", name: "Command Hub", shortName: "CMD", zone: "core_hab",
            isPressurized: true, isCoreHab: true, hasScrubber: false, hasReactor: false,
            hasBattery: false, hasSuitCharger: true, hasCommandConsole: true,
            hasElectrolyzer: false, hasSmelter: false, hasFabricator: false, isLaunchpad: false,
            accentColor: "#f43f5e", center: { x: 500, y: 290 }, polygon: [],
          },
        ],
        airlocks: [
          {
            id: "door-cmd-fab", name: "Cmd-Fab", fromRoomId: "command_hub", toRoomId: "fab_bay",
            kind: "bulkhead", defaultState: "open", x: 625, y: 290, orientation: "vertical", baseTravelTicks: 1,
          },
        ],
      },
      crewRoster: [{ agentId: "crew-cmd", name: "Lt. Solis", role: "safety_officer", homeRoomId: "command_hub", color: "#f43f5e" }],
      weatherCondition: "clear",
      dustIntensity: 0,
      solarMultiplier: 1,
      weatherForecast: [],
      powerStatus: "nominal",
      coarseBatteryPct: 70,
      reactorActive: true,
      scrubbersPowered: true,
      fabsPowered: true,
      coarseCorePressureKpa: 100,
      coarseCoreO2Pct: 100,
      collapseRiskTicks: 0,
      breachAlertRooms: [],
      faultedAirlocks: [],
      shuttles: [],
    },
    publicMarket: { openOrders: [], recentTrades: [], rollingAveragePriceByItem: {} },
    promises: [],
    comms: { recentMessages: [], unreadCount: 0 },
    privateNotes: "Watch bulkheads.",
    ...overrides,
  } as unknown as AgentObservation;
}

describe("outpost harness schema, prompt, agent", () => {
  test("validates airlock, promise, repair, and order actions cleanly", () => {
    const res = validateOutpostTurnPayload({
      privateNotes: "Sealing fab breach",
      messages: [{ channel: "public", toAgentId: null, text: "Sealing door-cmd-fab now!" }],
      actions: [
        { type: "set_airlock", airlockId: "door-cmd-fab", state: "sealed" },
        {
          type: "make_promise",
          toAgentId: "all",
          kind: "seal_breach",
          item: null,
          quantity: 1,
          roomId: "fab_bay",
          shuttleId: null,
          credits: null,
          deadlineTick: 45,
          note: "patching fab_bay",
        },
        { type: "repair_hull", roomId: "fab_bay", amount: 1 },
        { type: "post_order", side: "buy", item: "alloy", quantity: 2, pricePerUnit: 50, expiresInTicks: 30 },
      ],
    });
    expect(res.ok).toBe(true);
    expect(res.value?.actions).toHaveLength(4);
  });

  test("strict schema covers all 17 action variants with required keys matching properties", () => {
    expect(OUTPOST_TURN_JSON_SCHEMA.additionalProperties).toBe(false);
    const variants = (OUTPOST_TURN_JSON_SCHEMA.properties as any).actions.items.anyOf as any[];
    expect(variants).toHaveLength(17);
    for (const v of variants) {
      expect(v.additionalProperties).toBe(false);
      expect([...v.required].sort()).toEqual(Object.keys(v.properties).sort());
    }
  });

  test("prompt includes publicTrustLedger and role specialties when enabled", () => {
    const p = buildOutpostPrompt(
      makeObs({
        scoringMode: "arena",
        dynamics: {
          publicTrustLedger: true,
          repairBountyPerPatch: 40,
          reactorFuelBounty: 25,
          dustStormIntensity: 1,
          breachFrequencyScale: 1,
          asymmetricSpecialties: true,
        },
      }),
    );
    expect(p).toContain("SCORING MODE: ARENA");
    expect(p).toContain("PUBLIC TRUST LEDGER ACTIVE");
    expect(p).toContain("REPAIR BOUNTY ACTIVE");
    expect(p).toContain("ROLE SPECIALTIES ACTIVE");
    expect(p).toContain("door-cmd-fab");
  });

  test("OutpostLunaAgent falls back cleanly on codex failure", async () => {
    const agent = new OutpostLunaAgent({
      maxRetries: 0,
      customRunner: async () => ({ exitCode: 1, stdout: "", stderr: "fail", outputText: "", timedOut: false }),
    });
    const turn = await agent.decide(makeObs());
    expect(turn.actions[0]?.type).toBe("noop");
    expect(agent.getTelemetry().fallbackTurns).toBe(1);
  });
});
