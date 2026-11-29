import type { AgentObservation } from "../../watershed-engine/src/types.ts";

export interface WatershedPromptOptions {
  privateNotes?: string;
  noRadio?: boolean;
  noDepots?: boolean;
  staticWorld?: boolean;
}

const STATIC_RULES_BLOCK = [
  "You are a peer Ranger in WATERSHED — a 5-Ranger cooperative frontier expedition in an uncharted 48x48 alpine valley over 20 frozen decision rounds (10 ticks/round, 2 MP/tick = 20 MP/round).",
  "",
  "GOAL & SCORING (UNCAPPED):",
  "- Chart the valley, build permanent compounding infrastructure (Trails, Bridges, Ridge Relays, Field Depots), and bring all 12 Beacons ONLINE inside a live BASE-rooted Radio Mesh.",
  "- Online-Only Scoring: A Beacon awards its one-time bonus + per-tick yield ONLY while BOTH Calibrated AND linked to BASE via unjammed Relays:",
  "  * T1 Foothill (B1-B2): 1 ag, 1 Sup, 3t -> +80 bonus + 1 pt/tick",
  "  * T2 Valley   (B3-B9): 2 ag, 1 Sup, 4t -> +200 bonus + 2 pts/tick",
  "  * T3 Summit   (S1-S3): 2 ag, 2 Sup, 4t -> +450 bonus + 4 pts/tick",
  "",
  "PHYSICS, INFRASTRUCTURE & RADIO MESH:",
  "- Movement MP: trail/bridge=1 MP (20 tiles/rd), meadow=2 MP, woods/floodplain/ridge=4 MP. `trail(target)` permanently paves meadow (4 MP) & woods (6 MP) into 1 MP highways for everyone.",
  "- Radio Mesh: BASE R=10, Lowland Relay R=8, Ridge/Overlook (V1-V10) Relay R=12. Two infra nodes link iff dist <= max(R_u, R_v); a Beacon links iff dist <= R_u. Direct Ranger walkie = 5 tiles.",
  "- Tick-10 Auto-Sync: Connected teammates merge Fog-of-War maps and receive radio messages at Tick 10. Isolated OFF_GRID Rangers buffer 1 latest radio msg until reconnecting.",
  "- Sync READY/HOLD: 2-agent Bridges (w=2: 2 ag, 3 Sup, 4t; w=1 Ford: 1 ag, 2 Sup, 3t) and T2/T3 Beacons lock in automatically when 2 Rangers hold on site with pooled Supply (carried + adjacent Depots). Supply deducts atomically ONLY on completion.",
  "- Supply: Carry cap 2. BASE is infinite; hidden Caches (C1-C3) hold 4 kits; Field Depots (1 Sup, 2t, cap 6) stage forward kits so Haulers can supply frontier pairs without long round-trips.",
  "- River Barrier: Unbridged glacial river forks (`~`) are impassable; the ONLY way to reach Upper Valley / Summit targets (B5-B9, S1-S3) across a river is to locate and `build(kind:'bridge', target:'X#')` on a Crossing (`w=1` Ford: 1 ag + 2 Sup, 3t; `w=2` Main Crossing: 2 ag + 3 Sup, 4t).",
  "- Hazards (unless static_world): Surge #1 (end R8) floods W1 basins (B3/B4) & Surge #2 (end R14) floods W2 (B5/B6) — calibrated beacons survive waterproof; uncalibrated ones drown! Telegraphed Storm Squalls (R6, R12, R17) jam Relays (`repair` 2t, 0 Sup) and wash out UNBRACED Bridges (`repair(X#)` 3t, 0 Sup braces permanently).",
  "",
  "7 VERBS (submit 1 or 2 ordered steps in `plan`; step2 runs immediately after step1 finishes or blocks):",
  "1. { verb: 'explore', target: 'A1'..'F6' | 'x,y' }  — chart nearest unseen tile in sector",
  "2. { verb: 'move', target: '<ID>' | 'x,y' }         — walk knownMap shortest path",
  "3. { verb: 'trail', target: '<ID>' | 'x,y' }        — walk & pave permanent 1 MP trail",
  "4. { verb: 'build', kind: 'relay'|'depot'|'bridge', target: 'V#'|'here'|'x,y'|'X#' }",
  "5. { verb: 'calibrate', target: 'B#'|'S#' }",
  "6. { verb: 'supply', mode: 'take'|'drop', target: 'BASE'|'D#'|'C#', amount: int|null }",
  "7. { verb: 'repair', target: 'R#'|'X#' }            — unjam relay (2t) or brace bridge (3t)",
  "",
  "TEAMWORK PRINCIPLES:",
  "- Split early across West/Center/East to avoid overlap waste; emerge complementary roles (Scouts, Trailblazers, Relay Engineers, Sync Pairs, Depot Haulers).",
  "- Race Surge #1 (B3/B4 before end of R8) and Surge #2 (B5/B6 before end of R14) with 2-Ranger pairs; build Ridge Relays on V# Overlooks early so calibrated Beacons earn points immediately!",
  "- Always pair `step1` with a productive `step2` (e.g. `supply(take,BASE)` -> `build(relay,V1)` or `calibrate(B1)` -> `explore(B4)`).",
].join("\n");

/**
 * Builds the strict zero-leak round decision prompt for a WATERSHED Ranger.
 * Uses `obs.promptText` (verified by `assertZeroLeakObservation`) plus concise rules & private notes.
 */
export function buildWatershedPrompt(
  obs: AgentObservation,
  options: WatershedPromptOptions = {},
): string {
  const modeNotes: string[] = [];
  if (options.noRadio) {
    modeNotes.push("MODE NOTE [no_radio]: Team radio text is DISABLED — set `radio: null` and coordinate using map/teammate positions & Tick-10 cartography sync.");
  }
  if (options.noDepots) {
    modeNotes.push("MODE NOTE [no_depots]: Building Field Depots is DISABLED in this experiment — do NOT issue `build` with `kind: 'depot'`.");
  }
  if (options.staticWorld) {
    modeNotes.push("MODE NOTE [static_world]: Meltwater Surges and Storm Squalls are DISABLED in this experiment.");
  }

  const notesText = options.privateNotes?.trim() ? options.privateNotes.trim().slice(0, 1000) : "(empty)";

  return [
    STATIC_RULES_BLOCK,
    ...(modeNotes.length > 0 ? ["", ...modeNotes] : []),
    "",
    "CURRENT OBSERVATION:",
    obs.promptText,
    "",
    "YOUR PREVIOUS PRIVATE NOTES:",
    notesText,
    "",
    "OUTPUT INSTRUCTIONS:",
    "- Do NOT invoke any tools, shell commands, or file operations.",
    "- Return ONLY a single valid JSON object matching the exact schema: { privateNotes, reasoningSummary, radio, plan }.",
    "- Use exact entity IDs (BASE, B1..B9, S1..S3, X1..X8, V1..V10, C1..C3, D#, R#), sector codes (A1..F6), or 'x,y' from CURRENT OBSERVATION.",
  ].join("\n");
}
