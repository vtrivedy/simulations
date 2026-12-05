import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TEAM_KITS,
  KITS,
  applyHalftimeKits,
  checkInvariants,
  compileTeamBot,
  createMatch,
  fnv1a64Hex,
  observeTeam,
  setTeamMemory,
  stateHash,
  stepBeat,
  type CompiledTeamBot,
  type KitId,
  type MapFamily,
  type MatchState,
  type ReplayFrame,
  type ReplayRecord,
  type SandboxOptions,
  type SeatDecision,
  type TeamId,
  type TeamObservation,
} from '../../ctf-engine/src/index.ts';
import {
  CodexJsonClient,
  type CodexUsage,
  type ReasoningEffort,
} from '../../harness/src/codex-client.ts';
import {
  assertZeroLeakCoachBrief,
  buildCoachBrief,
  validateHotPatch,
  type CoachBrief,
  type CoachDecision,
  type CoachEvent,
  type CoachTrigger,
  type SightedEnemySummary,
} from './live-coach.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LlmCallReceipt {
  callIndex: number;
  team: TeamId;
  teamName: 'Ember' | 'Tide';
  coachId: string;
  beat: number;
  tick: number;
  period: 1 | 2;
  trigger: CoachTrigger;
  isRepairRetry: boolean;
  model: string;
  reasoningEffort: ReasoningEffort;
  latencyMs: number;
  attempts: number;
  ok: boolean;
  error: string | null;
  usage: CodexUsage;
  directive: string | null;
  rationale: string | null;
  requestedKits: KitId[] | null;
  patchAttempted: boolean;
  patchValid: boolean;
  validationError: string | null;
}

export interface TeamCoachSummary {
  team: TeamId;
  teamName: 'Ember' | 'Tide';
  coachId: string;
  interventions: number;
  llmCalls: number;
  repairRetries: number;
  patchesApplied: number;
  rollbacks: number;
  kitSwaps: number;
  openingKits: KitId[];
  halftimeKits: KitId[];
  usage: CodexUsage;
  totalLatencyMs: number;
}

export interface DualLlmReplayRecord extends ReplayRecord {
  label: string;
  coach: {
    mode: string;
    emberCoach: string;
    tideCoach: string;
    kickoffDraft: {
      ember: KitId[];
      tide: KitId[];
    };
  };
  coachEvents: CoachEvent[];
  coachSummary: {
    coachedTeam: TeamId;
    coachId: string;
    mode: 'dual_llm';
    interventions: number;
    patchesApplied: number;
    rollbacks: number;
    kitSwaps: number;
    teams: [TeamCoachSummary, TeamCoachSummary];
  };
  llmReceipts: LlmCallReceipt[];
  llmTotals: {
    model: string;
    reasoningEffort: ReasoningEffort;
    totalCalls: number;
    repairCalls: number;
    failedCalls: number;
    totalLatencyMs: number;
    wallClockMs: number;
    usage: CodexUsage;
  };
  invariantChecks: {
    beatsChecked: number;
    violations: number;
    leakChecksPassed: number;
  };
}

export interface DualLlmMatchOptions {
  seed?: number;
  family?: MapFamily;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  timeoutMs?: number;
  maxRetries?: number;
  sandboxOptions?: SandboxOptions;
  outReplayPath?: string;
  outSummaryPath?: string;
  verbose?: boolean;
}

interface SightingTracker {
  enemies: Map<number, SightedEnemySummary>;
  laneCounts: [number, number, number];
  publicEvents: Array<{ beat: number; type: string; team?: TeamId }>;
}

interface FogBridgeIntel {
  intactRows: Set<number>;
  oneGapRows: Map<number, number>; // z -> void x
  brokenRows: Set<number>;
}

interface TeamRuntime {
  team: TeamId;
  name: 'Ember' | 'Tide';
  coachId: string;
  code: string;
  bot: CompiledTeamBot;
  tracker: SightingTracker;
  everObservedEnemyIds: Set<number>;
  bridgeIntel: FogBridgeIntel;
  recentRadio: Array<{ beat: number; from: number; text: string }>;
  priorDirectives: Array<{ beat: number; trigger: CoachTrigger; directive: string; patched: boolean }>;
  lastCoachBeat: number;
  openingKits: KitId[];
  halftimeKits: KitId[];
  interventions: number;
  llmCalls: number;
  repairRetries: number;
  patchesApplied: number;
  rollbacks: number;
  kitSwaps: number;
  usage: CodexUsage;
  totalLatencyMs: number;
}

interface RawLlmCoachOutput {
  directive: string;
  rationale: string;
  kits?: KitId[] | null;
  hotPatchCode?: string | null;
}

// ---------------------------------------------------------------------------
// Clean, Symmetric Starter Template (given identically to BOTH Ember & Tide)
// Deliberately minimal: handles chasm routing + basic flag grab/return + basic
// adjacent tag, leaving ALL advanced tactics (bridge repair/demo, beacons,
// smoke screens, relay throws/passes, bola+lunge defense, lane strategy,
// and live English squad radio comms) to each GPT-6-Luna Coach!
// ---------------------------------------------------------------------------

export const CLEAN_STARTER_TEMPLATE = `// Clean Starter Controller for Banner Run v2
// Provides solid low-level chasm/wall/dirt movement primitives ONLY.
// Coach: customize roles, gadgets, relays, smoke, defense, and English radio callouts!
function mdist(ax, az, bx, bz) {
  return Math.abs(ax - bx) + Math.abs(az - bz);
}

function ownHalf(side, x) {
  return side === 0 ? x < 24 : x >= 24;
}

function buildTileMap(tiles) {
  var map = Object.create(null);
  for (var i = 0; i < tiles.length; i++) {
    var t = tiles[i];
    map[t.z * 48 + t.x] = t;
  }
  return map;
}

function makeBaseMem(period) {
  return {
    p: period,
    br: [],
    badBr: [],
    gaps: [],
    pd: [999, 999, 999, 999, 999, 999],
    st: [0, 0, 0, 0, 0, 0],
    dz: [0, 0, 0, 0, 0, 0],
    du: [0, 0, 0, 0, 0, 0]
  };
}

function hasVal(arr, v) {
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] === v) { return true; }
  }
  return false;
}

function removeVal(arr, v) {
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] !== v) { out.push(arr[i]); }
  }
  return out;
}

function scanCrossings(obs, mem) {
  if (!mem.br) { mem.br = []; }
  if (!mem.badBr) { mem.badBr = []; }
  if (!mem.gaps) { mem.gaps = []; }
  var tmap = buildTileMap(obs.visibleTiles);
  for (var z = 1; z < 23; z++) {
    var planks = 0;
    var voids = 0;
    var vx = -1;
    for (var x = 22; x <= 25; x++) {
      var t = tmap[z * 48 + x];
      if (!t) { continue; }
      if (t.kind === 'plank') { planks++; }
      else if (t.kind === 'void') { voids++; vx = x; }
    }
    if (planks === 4) {
      if (!hasVal(mem.br, z) && mem.br.length < 10) { mem.br.push(z); }
      mem.badBr = removeVal(mem.badBr, z);
    } else if (planks === 3 && voids === 1) {
      mem.br = removeVal(mem.br, z);
      if (!hasVal(mem.badBr, z) && mem.badBr.length < 12) { mem.badBr.push(z); }
      var hasG = false;
      for (var g = 0; g < mem.gaps.length; g++) {
        if (mem.gaps[g][0] === vx && mem.gaps[g][1] === z) { hasG = true; break; }
      }
      if (!hasG && mem.gaps.length < 6) { mem.gaps.push([vx, z]); }
    } else if (voids >= 2) {
      mem.br = removeVal(mem.br, z);
      if (!hasVal(mem.badBr, z) && mem.badBr.length < 16) { mem.badBr.push(z); }
    }
  }
  return tmap;
}

function updateStall(slot, sx, sz, gx, gz, mem, beat) {
  var d = mdist(sx, sz, gx, gz);
  if (d >= mem.pd[slot] - 1 && d > 2) { mem.st[slot]++; }
  else { mem.st[slot] = 0; }
  mem.pd[slot] = d;
  if (mem.st[slot] >= 2) {
    mem.st[slot] = 0;
    var step = ((slot + Math.floor(beat / 3)) % 2 === 0) ? -5 : 5;
    var nz = sz + step;
    if (nz < 2) { nz = Math.min(21, sz + 6); }
    if (nz > 21) { nz = Math.max(2, sz - 6); }
    mem.dz[slot] = nz;
    mem.du[slot] = beat + 3;
  }
}

function routeAcrossChasm(sx, sz, tx, tz, mem, prefZ, slot, beat) {
  if (mem.du && beat < mem.du[slot]) {
    var dz = mem.dz[slot];
    if (Math.abs(sz - dz) <= 1) { mem.du[slot] = 0; }
    else { return [sx, dz]; }
  }
  if (sx >= 22 && sx <= 25) {
    if (tx >= 26) { return [27, sz]; }
    if (tx <= 21) { return [20, sz]; }
  }
  var east = sx <= 21 && tx >= 26;
  var west = sx >= 26 && tx <= 21;
  if (east || west) {
    var list = (mem.br && mem.br.length > 0) ? mem.br : [4, 5, 8, 9, 15, 18, 19];
    var bestZ = list[0];
    var bestC = 1e9;
    for (var i = 0; i < list.length; i++) {
      var cz = list[i];
      var c = Math.abs(sz - cz) * 1.1 + Math.abs(tz - cz) * 0.7 + Math.abs(cz - prefZ) * 0.5;
      if (c < bestC) { bestC = c; bestZ = cz; }
    }
    if (Math.abs(sz - bestZ) <= 1 && ((east && sx >= 19) || (west && sx <= 28))) {
      return [east ? 27 : 20, bestZ];
    }
    return [east ? 21 : 26, bestZ];
  }
  return [tx, tz];
}

function findBlockingDirtDig(seat, tx, tz, tmap) {
  var sx = seat.self.x;
  var sz = seat.self.z;
  var wx = tx > sx ? 1 : (tx < sx ? -1 : 0);
  var wz = tz > sz ? 1 : (tz < sz ? -1 : 0);
  for (var i = 0; i < seat.options.length; i++) {
    var o = seat.options[i];
    if (o.op !== 'dig') { continue; }
    var t = tmap[o.z * 48 + o.x];
    if (!t || t.kind !== 'dirt') { continue; }
    if ((wx !== 0 && o.x === sx + wx && o.z === sz) || (wz !== 0 && o.z === sz + wz && o.x === sx)) {
      return o;
    }
  }
  return null;
}

function pickBestGo(seat, tx, tz, tmap, enemies, avoidR) {
  var sx = seat.self.x;
  var sz = seat.self.z;
  var curD = mdist(sx, sz, tx, tz);
  var best = null;
  var bestSc = -1e9;
  var minD = 999;
  var onEnemyHalf = !ownHalf(seat.self.side, sx);
  for (var i = 0; i < seat.options.length; i++) {
    var o = seat.options[i];
    if (o.op !== 'go') { continue; }
    var d = mdist(o.x, o.z, tx, tz);
    if (d < minD) { minD = d; }
    var sc = (curD - d) * 16 - d * 0.5;
    if (enemies && avoidR > 0 && onEnemyHalf) {
      for (var j = 0; j < enemies.length; j++) {
        var ed = mdist(o.x, o.z, enemies[j].x, enemies[j].z);
        var dr = enemies[j].kit === 'interceptor' ? avoidR + 1 : avoidR;
        if (ed <= dr) { sc -= (dr + 1 - ed) * 14; }
      }
    }
    if (sc > bestSc) { bestSc = sc; best = o; }
  }
  if (tmap && curD >= 2 && minD >= curD - 1) {
    var dig = findBlockingDirtDig(seat, tx, tz, tmap);
    if (dig) { return dig; }
  }
  return best || { op: 'wait' };
}

function decideTeam(obs, rawMem) {
  var mem = (rawMem && typeof rawMem === 'object' && rawMem.p === obs.period && rawMem.pd)
    ? rawMem
    : makeBaseMem(obs.period);
  var tmap = scanCrossings(obs, mem);
  var enemyFlag = null;
  for (var f = 0; f < obs.visibleFlags.length; f++) {
    if (obs.visibleFlags[f].team !== obs.team) { enemyFlag = obs.visibleFlags[f]; }
  }
  var out = [];
  for (var i = 0; i < obs.seats.length; i++) {
    var seat = obs.seats[i];
    var me = seat.self;
    if (me.wait > 0) {
      out.push({ id: seat.id, command: { op: 'wait' } });
      continue;
    }
    var cmd = null;
    for (var j = 0; j < seat.options.length; j++) {
      if (seat.options[j].op === 'tag') { cmd = seat.options[j]; break; }
    }
    if (!cmd) {
      var gx = me.carrying !== null ? obs.home[0] : (enemyFlag && enemyFlag.carrier === null ? enemyFlag.x : obs.enemyHome[0]);
      var gz = me.carrying !== null ? obs.home[1] : (enemyFlag && enemyFlag.carrier === null ? enemyFlag.z : obs.enemyHome[1]);
      updateStall(i, me.x, me.z, gx, gz, mem, obs.beat);
      var prefZ = (i % 2 === 0) ? 4 : 19;
      var rt = routeAcrossChasm(me.x, me.z, gx, gz, mem, prefZ, i, obs.beat);
      cmd = pickBestGo(seat, rt[0], rt[1], tmap, null, 0);
    }
    out.push({ id: seat.id, command: cmd });
  }
  return { seats: out, memory: mem };
}
`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function emptyUsage(): CodexUsage {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
}

function addUsage(a: CodexUsage, b: CodexUsage): CodexUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningOutputTokens: a.reasoningOutputTokens + b.reasoningOutputTokens,
  };
}

function isValidKitList(kits: unknown): kits is KitId[] {
  return (
    Array.isArray(kits) &&
    kits.length === 6 &&
    kits.every((k) => typeof k === 'string' && k in KITS)
  );
}

function summarizeCodeDiff(beforeCode: string, afterCode: string, maxLines = 24): string {
  const aLines = beforeCode.split('\n');
  const bLines = afterCode.split('\n');
  const aSet = new Set(aLines);
  const bSet = new Set(bLines);
  const removed = aLines.filter((l) => !bSet.has(l) && l.trim().length > 0);
  const added = bLines.filter((l) => !aSet.has(l) && l.trim().length > 0);
  const out: string[] = [
    `--- before (${aLines.length} lines, ${beforeCode.length} chars)`,
    `+++ after  (${bLines.length} lines, ${afterCode.length} chars)`,
  ];
  for (const l of removed.slice(0, Math.floor(maxLines / 2))) {
    out.push(`- ${l.slice(0, 120)}`);
  }
  for (const l of added.slice(0, Math.floor(maxLines / 2))) {
    out.push(`+ ${l.slice(0, 120)}`);
  }
  if (removed.length + added.length > maxLines) {
    out.push(`... (${removed.length} removed lines, ${added.length} added lines total)`);
  }
  return out.join('\n');
}

function updateTrackerFromTeamObs(
  tracker: SightingTracker,
  everObservedEnemyIds: Set<number>,
  bridgeIntel: FogBridgeIntel,
  obs: TeamObservation,
  frame?: ReplayFrame
): void {
  for (const pl of obs.visiblePlayers) {
    if (pl.team === obs.team) continue;
    everObservedEnemyIds.add(pl.id);
    const prev = tracker.enemies.get(pl.id);
    if (prev) {
      prev.kit = pl.kit;
      prev.lastSeenBeat = obs.beat;
      prev.lastX = pl.x;
      prev.lastZ = pl.z;
      prev.sightings += 1;
      if (pl.carrying !== null) prev.seenCarrying = true;
    } else {
      tracker.enemies.set(pl.id, {
        seatId: pl.id,
        kit: pl.kit,
        lastSeenBeat: obs.beat,
        lastX: pl.x,
        lastZ: pl.z,
        sightings: 1,
        seenCarrying: pl.carrying !== null,
      });
    }
    const lane = pl.z < 8 ? 0 : pl.z <= 15 ? 1 : 2;
    tracker.laneCounts[lane] += 1;
  }

  // Strictly fog-filtered bridge intel from own obs.visibleTiles
  const byRow = new Map<number, { planks: number; voids: number; voidX: number; seen: number }>();
  for (const t of obs.visibleTiles) {
    if (t.x < 22 || t.x > 25) continue;
    let row = byRow.get(t.z);
    if (!row) {
      row = { planks: 0, voids: 0, voidX: -1, seen: 0 };
      byRow.set(t.z, row);
    }
    row.seen++;
    if (t.kind === 'plank') row.planks++;
    else if (t.kind === 'void') {
      row.voids++;
      row.voidX = t.x;
    }
  }
  for (const [z, row] of byRow.entries()) {
    if (row.seen < 4) continue;
    if (row.planks === 4) {
      bridgeIntel.intactRows.add(z);
      bridgeIntel.oneGapRows.delete(z);
      bridgeIntel.brokenRows.delete(z);
    } else if (row.planks === 3 && row.voids === 1) {
      bridgeIntel.intactRows.delete(z);
      bridgeIntel.oneGapRows.set(z, row.voidX);
      bridgeIntel.brokenRows.delete(z);
    } else if (row.voids >= 2) {
      bridgeIntel.intactRows.delete(z);
      bridgeIntel.oneGapRows.delete(z);
      bridgeIntel.brokenRows.add(z);
    }
  }

  if (frame) {
    for (const ev of frame.events) {
      if (ev.type === 'capture' || ev.type === 'halftime') {
        tracker.publicEvents.push({
          beat: frame.beat,
          type: ev.type,
          ...(ev.team !== undefined ? { team: ev.team } : {}),
        });
      }
    }
    if (tracker.publicEvents.length > 20) {
      tracker.publicEvents = tracker.publicEvents.slice(-20);
    }
  }
}

function formatBridgeIntel(intel: FogBridgeIntel): string {
  const intact = Array.from(intel.intactRows).sort((a, b) => a - b);
  const gaps = Array.from(intel.oneGapRows.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([z, x]) => `z=${z} (1-plank gap at x=${x})`);
  const broken = Array.from(intel.brokenRows).sort((a, b) => a - b);
  return JSON.stringify({
    intactBridgeRowsZ: intact,
    onePlankShortcutGaps: gaps,
    brokenRowsZ: broken.slice(0, 8),
  });
}

// ---------------------------------------------------------------------------
// JSON Schema & Symmetric Prompts for GPT-6-Luna Coaches
// ---------------------------------------------------------------------------

const COACH_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['directive', 'rationale', 'kits', 'hotPatchCode'],
  properties: {
    directive: {
      type: 'string',
      description: 'Crisp 1-sentence tactical playcall (max 220 chars) for your squad.',
    },
    rationale: {
      type: 'string',
      description: 'Concise fog-of-war tactical reasoning (max 360 chars).',
    },
    kits: {
      anyOf: [
        { type: 'null' },
        {
          type: 'array',
          minItems: 6,
          maxItems: 6,
          items: { type: 'string', enum: ['runner', 'engineer', 'interceptor'] },
        },
      ],
      description:
        '6-seat kit composition when canSwapKits is true (kickoff or halftime); null otherwise.',
    },
    hotPatchCode: {
      anyOf: [{ type: 'null' }, { type: 'string' }],
      description:
        'Complete standalone JS source defining function decideTeam(obs, mem) to hot-patch live, or null to keep current code.',
    },
  },
};

const REPAIR_RESPONSE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['hotPatchCode', 'fixNote'],
  properties: {
    hotPatchCode: {
      type: 'string',
      description: 'Fixed complete standalone JS defining function decideTeam(obs, mem).',
    },
    fixNote: {
      type: 'string',
      description: 'Short note explaining what you fixed.',
    },
  },
};

const RULES_CHEAT_SHEET = `
=== BANNER RUN v2 (LOOP 4) RULES CHEAT-SHEET ===
- Grid: 48x24 (x: 0..47, z: 0..23). 120 beats total (Half 1: beats 0..59; Halftime End-Swap at beat 60; Half 2: beats 60..119).
- Sides swap at Halftime (beat 60): ALWAYS use obs.side, obs.home, obs.enemyHome dynamically! Own half is (obs.side === 0 ? x < 24 : x >= 24).
- Pedestals: Side 0 home=(3,11), Side 1 home=(44,12). Score by bringing enemy banner onto obs.home (own banner does NOT need to be home to score, though returning your loose banner prevents enemy caps!).
- Central Chasm: x=22..25 is void with bridges:
  * 2 core primary flank bridge rows are indestructible (fixedSurface=true).
  * Adjacent flank lanes, secondary crossings, and player-placed planks ARE destructible via Engineer 'demo'!
  * Center express shortcuts (typically z=11 and z=12) start with a 1-plank void gap — 1 Engineer 'place' opens a blazing-fast center highway!
- Kits (6 seats per team, indices 0..5):
  * runner: speed 5, carrySpeed 4, vision 10, throwRange 7, tagRange 1 (ONLY tags flag carriers), 1 plank.
  * engineer: speed 4, carrySpeed 3, vision 8, throwRange 6, tagRange 1 (ONLY tags carriers), 5 planks, 4 demos (breaks destructible planks & enemy beacons), 2 beacons (radius-5 vision sensor, 2 HP), 2 smokes (range 5, 3x3 cloud lasting 3 beats, pops at sub-tick 2 blocking ALL tags & bolas inside!).
  * interceptor: speed 3, carrySpeed 3, vision 9, throwRange 6, tagRange 2 (2-tile lunge!), ONLY kit that can tag empty-handed intruders on own half, bola (range 4, slows target to speed 2 for 1 beat, 6-beat cooldown), 1 plank.
- High-Value Mechanics:
  * Relay Throws (op:'throw'): Carrier launches flag up to 6-7 tiles in 1 beat (faster than walking, can cross the 4-tile chasm to a waiting teammate!). Have teammates stage 5-7 tiles toward obs.home to catch throws or accept adjacent 'pass' handoffs!
  * Smoke Breaches (op:'smoke'): Triggers at sub-tick 2 BEFORE movement/tags/bolas — smoking enemy pedestal or a fleeing carrier makes them untaggable inside the 3x3 cloud!
  * Bridge Play: Engineers 'place' planks to repair 1-tile chasm gaps, 'demo' destructible crossings under pursuing enemies or behind a fleeing carrier, and 'beacon' ridges for deep fog intel.
  * Lockdown Defense: Interceptors fire 'bola' at range 3-4 to slow runners, then lunge-tag at range 1-2.

=== EXACT decideTeam(obs, mem) API & SANDBOX CONTRACT ===
- Input obs:
  { beat, tick, period (1|2), team (0|1), side (0|1), score: [ember, tide], home: [x,z], enemyHome: [x,z],
    seats: [{ id, self: { id, team, side, kit, x, z, y, wait, planks, demos, beacons, smokes, bolaCooldown, tagCooldown, slowedTicks, carrying, effectiveSpeed, visionRange, kitSpec }, options: SeatCommand[] }],
    visibleTiles: [{ x, z, kind ('grass'|'plank'|'void'|'dirt'|'rock'|'home'), height, fixedSurface? }],
    visiblePlayers: [{ id, team, kit, x, z, y, carrying, slowed }],
    visibleFlags: [{ team, x, z, home: [x,z], carrier, airborne }],
    visibleBeacons: [{ id, team, x, z, y, hp, radius }],
    visibleSmokes: [{ id, team, x, z, radius, expiresTick }],
    inbox: [{ from, tick, text }], memory }
- CRITICAL JS GOTCHA (DO NOT MISS THIS!):
  * player.carrying is 0 (Ember flag), 1 (Tide flag), or null!
  * flag.carrier is seat ID 0..11, or null!
  * Because 0 is FALSY in JavaScript, ALWAYS write (me.carrying !== null), (p.carrying !== null), (flag.carrier !== null) — NEVER write if (me.carrying) or if (p.carrying)!
- TACTICAL EXECUTION TIPS (KEEP YOUR BOT SHARP & SCORING!):
  * KEEP the starter's movement helpers (makeBaseMem, scanCrossings, updateStall, routeAcrossChasm, findBlockingDirtDig, pickBestGo) intact so carriers smoothly dodge rock/dirt bastions and cross the chasm to SCORE!
  * ALWAYS inspect obs.visibleFlags: if enemyFlag.carrier === null, target (enemyFlag.x, enemyFlag.z) to scoop up loose enemy flags; if ownFlag is loose off its pedestal, send an interceptor/nearby ally to return it!
  * For relay throws (op:'throw'): ONLY throw to (o.x, o.z) if it advances >= 4 tiles toward obs.home (or crosses the chasm) AND a non-carrying teammate is within 3 tiles of (o.x, o.z) — never toss the banner into empty space! Meanwhile, when a teammate has the flag, stage another runner 6 tiles ahead toward obs.home to catch the relay!
  * Use Engineer 'smoke' when near a contested enemy pedestal or escorting a threatened carrier, 'place' to fix 1-plank chasm gaps, 'demo' to smash enemy beacons or break planks under/behind pursuers, and 'beacon' on midfield ridges for vision!
  * Keep code readable (multiline, well-structured) so you can cleanly inspect and hot-patch it at future checkpoints.
- seat.options lists EVERY legal command for that seat on this beat:
  {op:'wait'}, {op:'look',dir}, {op:'go',x,z}, {op:'tag',target}, {op:'pass',target}, {op:'throw',x,z},
  {op:'place',x,z}, {op:'demo',x,z}, {op:'dig',x,z}, {op:'beacon',x,z}, {op:'smoke',x,z}, {op:'bola',target}.
- CRITICAL: ALWAYS choose an exact command object from seat.options (or { op: 'wait' }). Never fabricate coordinates not in seat.options!
- Return: { seats: [ { id: seat.id, command: cmd, message: msg }, ... (6 items in obs.seats order) ], memory: mem }. Keep JSON.stringify(mem).length <= 1600.
- SANDBOX SECURITY RULES (STRICT — VIOLATIONS REJECT PATCH):
  1. Plain JS defining function decideTeam(obs, mem) { ... }.
  2. EVERY for / while / do loop MUST use curly braces { ... }. Keep ops well under 50,000/beat (no nested O(N^2) loops over visibleTiles!).
  3. NO Math.random, NO Date, NO \\uXXXX or \\xXX escapes.
  4. NEVER write ANY of these forbidden words ANYWHERE in code, comments, OR string literals:
     process, global, globalThis, require, import, eval, Function, Proxy, Reflect, fetch, Buffer, Worker, module, exports, constructor, prototype, setTimeout, setInterval.
     (Use "grab" instead of "fetch", "team-wide" instead of "global", "handle" instead of "process"!)
- RADIO COMMS REQUIREMENT (IMPORTANT FOR WATCHABILITY):
  * Make seats emit short, vivid, natural English radio callouts (message: string, <= 100 chars) reflecting YOUR live tactical plan on key actions (e.g. "Bridging center gap at z=11!", "Smoked their pedestal — grab and relay!", "Relaying banner across chasm to (21,11)!", "Bola on enemy runner at river!", "Demoing flank plank behind carrier!", "Beacon up on ridge watching north bridge") plus occasional role updates (every ~6 beats, not spam every beat). Avoid cryptic codes or empty silence!
`.trim();

function buildCoachPrompt(
  rt: TeamRuntime,
  brief: CoachBrief,
  obs: TeamObservation
): string {
  const triggerGuidance: Record<CoachTrigger, string> = {
    kickoff:
      'KICKOFF DRAFT (Beat 0): Draft an intentional 6-seat kit composition suited to your opening gameplan (you are NOT required to keep default 2-2-2 — consider e.g. 3 runners for relay speed, 2-3 engineers for smoke/bridge breach, or 2-3 interceptors for lockdown!) AND write your full opening custom controller.js (upgrading the clean starter template below with real tactics: bridge engineering/demos, beacons, smoke breaches, coordinated relay throws/passes, interceptor bola+lunge defense, multi-lane raids, anti-stall routing, and natural English squad radio callouts!). Always return a complete working hotPatchCode at kickoff.',
    post_goal:
      `POST-GOAL TACTICAL TIMEOUT (Beat ${brief.beat}, Score ${brief.ownScore}-${brief.enemyScore}): A goal was just scored! Diagnose from your fog intel how the goal happened (kits sighted, enemy lane pressure, your own verb counts) and ship a targeted live hotPatchCode to adapt (or refine lanes, relays, smoke timing, bridge demos, or defense). Note: kits cannot be swapped mid-half (set kits: null).`,
    timeout:
      `MID-HALF TACTICAL CHECK-IN (Beat ${brief.beat}, Period ${brief.period}, Score ${brief.ownScore}-${brief.enemyScore}): Review first-half/late-game fog telemetry, bridge states, and verb stats. Ship a live hotPatchCode upgrade to exploit enemy weaknesses, counter sighted kits/lanes, or make a clutch push! (kits must be null outside kickoff/halftime).`,
    halftime:
      `HALFTIME END-SWAP & KIT RE-DRAFT (Beat 60, Score ${brief.ownScore}-${brief.enemyScore}): Sides just swapped (your new side=${brief.side}, home=${JSON.stringify(obs.home)}, enemyHome=${JSON.stringify(obs.enemyHome)}). Review full Half 1 fog intel, sighted enemy kits & lane heat, bridge states, and own verb usage. Actively consider re-drafting your 6-seat kits for Half 2 to counter what you observed in Half 1 AND ship a halftime counter-strategy hotPatchCode!`,
  };

  const recentRadioText =
    rt.recentRadio.length > 0
      ? rt.recentRadio
          .slice(-10)
          .map((m) => `  [beat ${m.beat} seat ${m.from}] "${m.text}"`)
          .join('\n')
      : '  (none yet)';

  const priorDirText =
    rt.priorDirectives.length > 0
      ? rt.priorDirectives
          .map((d) => `  - beat ${d.beat} (${d.trigger}, patched=${d.patched}): ${d.directive}`)
          .join('\n')
      : '  (none yet)';

  return [
    `You are the Live Tactical Head Coach for **${rt.name} (Team ${rt.team})** in a real 6v6 Banner Run v2 match.`,
    'You receive ONLY strict fog-of-war intel observed by your own squad. Your goal is to out-think and out-engineer the opposing coach!',
    '',
    RULES_CHEAT_SHEET,
    '',
    `=== CURRENT CHECKPOINT ===`,
    triggerGuidance[brief.trigger],
    '',
    `=== YOUR FOG-OF-WAR MATCH BRIEF ===`,
    JSON.stringify(
      {
        team: rt.name,
        teamId: brief.team,
        side: brief.side,
        home: obs.home,
        enemyHome: obs.enemyHome,
        family: brief.family,
        beat: brief.beat,
        period: brief.period,
        trigger: brief.trigger,
        score: { own: brief.ownScore, enemy: brief.enemyScore, rawEmberTide: brief.score },
        ownKits: brief.ownKits,
        canSwapKits: brief.canSwapKits,
        sightedEnemyKitCounts: brief.sightedEnemyKitCounts,
        laneEnemySightingsNorthMidSouth: brief.laneEnemySightings,
        sightedEnemies: brief.sightedEnemies,
        ownVerbs: brief.ownVerbs,
        recentPublicEvents: brief.recentPublicEvents,
      },
      null,
      2
    ),
    '',
    `=== OWN SCOUTED BRIDGE INTEL (FOG-FILTERED) ===`,
    formatBridgeIntel(rt.bridgeIntel),
    '',
    `=== YOUR PREVIOUS DIRECTIVES ===`,
    priorDirText,
    '',
    `=== OWN RECENT SQUAD RADIO CALLOUTS ===`,
    recentRadioText,
    '',
    `=== YOUR CURRENT WORKING controller.js ===`,
    '```javascript',
    rt.code,
    '```',
    '',
    'Respond ONLY with a single valid JSON object matching the exact output schema: { "directive": string, "rationale": string, "kits": string[] | null, "hotPatchCode": string | null }.',
    'Do NOT run any shell commands or tools. Ensure your hotPatchCode is complete, syntactically valid, uses braced loops, avoids all forbidden words (even in comments/strings!), and has zero runtime errors.',
  ].join('\n');
}

function buildRepairPrompt(
  rt: TeamRuntime,
  brief: CoachBrief,
  failedCode: string,
  validationError: string
): string {
  return [
    `Your hotPatchCode for ${rt.name} at beat ${brief.beat} (${brief.trigger}) FAILED sandbox validation!`,
    `EXACT VALIDATION ERROR:`,
    validationError,
    '',
    'Fix ONLY what is needed so the code passes screenBotCode + compileTeamBot + dry-run validation cleanly, while preserving your tactical strategy and natural English radio callouts.',
    'Reminders:',
    '- EVERY for/while/do loop MUST have curly braces { ... }.',
    '- NEVER include forbidden words anywhere (even in comments or strings!): process, global, globalThis, require, import, eval, Function, Proxy, Reflect, fetch, Buffer, Worker, module, exports, constructor, prototype, setTimeout, setInterval.',
    '- NO Math.random, NO Date, NO \\uXXXX or \\xXX escapes.',
    '- ALWAYS pick exact command objects from seat.options (or { op: "wait" }), and return { seats: [...6 items...], memory: mem }.',
    '- Keep ops well under 50,000/beat.',
    '',
    'FAILED CODE:',
    '```javascript',
    failedCode,
    '```',
    '',
    'Return ONLY a JSON object { "hotPatchCode": string, "fixNote": string }. Do NOT run any tools.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Core Dual-LLM Mode B Engine Runner
// ---------------------------------------------------------------------------

export async function runDualLlmMatch(
  options: DualLlmMatchOptions = {}
): Promise<DualLlmReplayRecord> {
  const wallStart = Date.now();
  const seed = options.seed ?? 77;
  const family: MapFamily = options.family ?? 'twin_bridges';
  const model = options.model ?? 'gpt-6-luna';
  const reasoningEffort: ReasoningEffort = options.reasoningEffort ?? 'low';
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxRetries = options.maxRetries ?? 1;
  const sandboxOpts: SandboxOptions = { timeoutMs: 100, ...(options.sandboxOptions ?? {}) };
  const verbose = options.verbose !== false;

  const log = (msg: string): void => {
    if (verbose) console.log(`[DualLLM seed=${seed} ${family}] ${msg}`);
  };

  const client = new CodexJsonClient({
    model,
    reasoningEffort,
    timeoutMs,
    maxRetries,
  });

  const makeTeamRuntime = (team: TeamId): TeamRuntime => {
    const bot = compileTeamBot(CLEAN_STARTER_TEMPLATE, sandboxOpts);
    if (!bot.ok) {
      throw new Error(`Clean starter failed to compile for team ${team}: ${bot.error}`);
    }
    return {
      team,
      name: team === 0 ? 'Ember' : 'Tide',
      coachId: team === 0 ? `ember_${model.replace(/[^a-z0-9]+/gi, '_')}` : `tide_${model.replace(/[^a-z0-9]+/gi, '_')}`,
      code: CLEAN_STARTER_TEMPLATE,
      bot,
      tracker: { enemies: new Map(), laneCounts: [0, 0, 0], publicEvents: [] },
      everObservedEnemyIds: new Set<number>(),
      bridgeIntel: { intactRows: new Set(), oneGapRows: new Map(), brokenRows: new Set() },
      recentRadio: [],
      priorDirectives: [],
      lastCoachBeat: -999,
      openingKits: [...DEFAULT_TEAM_KITS],
      halftimeKits: [...DEFAULT_TEAM_KITS],
      interventions: 0,
      llmCalls: 0,
      repairRetries: 0,
      patchesApplied: 0,
      rollbacks: 0,
      kitSwaps: 0,
      usage: emptyUsage(),
      totalLatencyMs: 0,
    };
  };

  const teams: [TeamRuntime, TeamRuntime] = [makeTeamRuntime(0), makeTeamRuntime(1)];
  const coachEvents: CoachEvent[] = [];
  const llmReceipts: LlmCallReceipt[] = [];
  let leakChecksPassed = 0;
  let invariantBeatsChecked = 0;
  let invariantViolations = 0;

  // Call one team's real GPT-6-Luna Coach with strict zero-leak brief + 1 compiler-feedback repair retry!
  const invokeCoach = async (
    state: MatchState,
    rt: TeamRuntime,
    trigger: CoachTrigger
  ): Promise<{ newKits?: KitId[] }> => {
    const obs = observeTeam(state, rt.team);
    updateTrackerFromTeamObs(rt.tracker, rt.everObservedEnemyIds, rt.bridgeIntel, obs);
    const brief = buildCoachBrief(state, rt.team, trigger, rt.tracker, rt.bot.codeHash);
    assertZeroLeakCoachBrief(brief, rt.everObservedEnemyIds);
    leakChecksPassed++;

    const prompt = buildCoachPrompt(rt, brief, obs);
    log(`Calling ${rt.name} (${rt.coachId}) at beat ${state.turn} [${trigger}]...`);

    const callRes = await client.callStructured<RawLlmCoachOutput>({
      prompt,
      jsonSchema: COACH_RESPONSE_SCHEMA,
      validate: (parsed) => {
        if (!parsed || typeof parsed !== 'object') {
          return { ok: false, error: 'Output must be a JSON object' };
        }
        const obj = parsed as Record<string, unknown>;
        if (typeof obj.directive !== 'string' || obj.directive.trim().length === 0) {
          return { ok: false, error: 'directive must be a non-empty string' };
        }
        if (typeof obj.rationale !== 'string') {
          return { ok: false, error: 'rationale must be a string' };
        }
        let kits: KitId[] | null = null;
        if (obj.kits !== null && obj.kits !== undefined) {
          if (!isValidKitList(obj.kits)) {
            return { ok: false, error: 'kits must be null or an array of 6 valid kit ids' };
          }
          kits = obj.kits;
        }
        let hotPatchCode: string | null = null;
        if (obj.hotPatchCode !== null && obj.hotPatchCode !== undefined) {
          if (typeof obj.hotPatchCode !== 'string') {
            return { ok: false, error: 'hotPatchCode must be string or null' };
          }
          hotPatchCode = obj.hotPatchCode.trim() ? obj.hotPatchCode : null;
        }
        return {
          ok: true,
          value: {
            directive: obj.directive.trim().slice(0, 260),
            rationale: obj.rationale.trim().slice(0, 420),
            kits,
            hotPatchCode,
          },
        };
      },
    });

    rt.llmCalls++;
    rt.usage = addUsage(rt.usage, callRes.usage);
    rt.totalLatencyMs += callRes.latencyMs;
    rt.lastCoachBeat = state.turn;

    const kitsBefore = [...state.config.kits[rt.team]];
    let kitsAfter = [...kitsBefore];
    let kitsChanged = false;
    let newKitsOut: KitId[] | undefined;

    const codeHashBefore = rt.bot.codeHash;
    let codeHashAfter = codeHashBefore;
    let patchAttempted = false;
    let patchApplied = false;
    let rolledBack = false;
    let rollbackReason: string | null = null;
    let codeDiff: string | null = null;

    const dec: CoachDecision = callRes.ok && callRes.value
      ? {
          directive: callRes.value.directive,
          rationale: callRes.value.rationale,
          ...(callRes.value.kits ? { kits: callRes.value.kits } : {}),
          ...(callRes.value.hotPatchCode ? { hotPatchCode: callRes.value.hotPatchCode } : {}),
        }
      : {
          directive: `Hold formation (Codex call error: ${callRes.error ?? 'unknown'})`,
          rationale: 'Kept previous verified controller after transient LLM call error.',
        };

    if ((trigger === 'kickoff' || trigger === 'halftime') && isValidKitList(dec.kits)) {
      const same = dec.kits.every((k, idx) => k === kitsBefore[idx]);
      if (!same) {
        kitsAfter = [...dec.kits];
        kitsChanged = true;
        rt.kitSwaps++;
        newKitsOut = kitsAfter;
      }
    }

    let firstPassValidationError: string | null = null;
    let firstPassValid = false;

    if (typeof dec.hotPatchCode === 'string' && dec.hotPatchCode.trim().length > 0) {
      patchAttempted = true;
      const candCode = dec.hotPatchCode;
      const candHash = fnv1a64Hex(candCode);
      if (candHash !== codeHashBefore) {
        const val = validateHotPatch(candCode, obs, sandboxOpts);
        if (val.ok) {
          firstPassValid = true;
          codeDiff = summarizeCodeDiff(rt.code, candCode);
          rt.bot.dispose();
          rt.bot = val.bot;
          rt.code = candCode;
          codeHashAfter = rt.bot.codeHash;
          patchApplied = true;
          rt.patchesApplied++;
        } else {
          firstPassValidationError = val.reason;
          log(
            `  ${rt.name} beat ${state.turn} patch failed validation (${val.reason}); running 1 automatic compiler-feedback repair...`
          );

          // Record receipt for the initial failed patch call BEFORE the repair call
          llmReceipts.push({
            callIndex: llmReceipts.length + 1,
            team: rt.team,
            teamName: rt.name,
            coachId: rt.coachId,
            beat: state.turn,
            tick: state.tick,
            period: state.period,
            trigger,
            isRepairRetry: false,
            model: callRes.model,
            reasoningEffort: callRes.reasoningEffort,
            latencyMs: callRes.latencyMs,
            attempts: callRes.attempts,
            ok: callRes.ok,
            error: callRes.error ?? null,
            usage: callRes.usage,
            directive: dec.directive ?? null,
            rationale: dec.rationale ?? null,
            requestedKits: isValidKitList(dec.kits) ? [...dec.kits] : null,
            patchAttempted: true,
            patchValid: false,
            validationError: val.reason,
          });

          const repairPrompt = buildRepairPrompt(rt, brief, candCode, val.reason);
          const repairRes = await client.callStructured<{ hotPatchCode: string; fixNote: string }>({
            prompt: repairPrompt,
            jsonSchema: REPAIR_RESPONSE_SCHEMA,
            validate: (parsed) => {
              if (!parsed || typeof parsed !== 'object') {
                return { ok: false, error: 'Repair output must be a JSON object' };
              }
              const o = parsed as Record<string, unknown>;
              if (typeof o.hotPatchCode !== 'string' || o.hotPatchCode.trim().length === 0) {
                return { ok: false, error: 'hotPatchCode must be a non-empty string' };
              }
              return {
                ok: true,
                value: {
                  hotPatchCode: o.hotPatchCode,
                  fixNote: typeof o.fixNote === 'string' ? o.fixNote.slice(0, 240) : '',
                },
              };
            },
          });

          rt.llmCalls++;
          rt.repairRetries++;
          rt.usage = addUsage(rt.usage, repairRes.usage);
          rt.totalLatencyMs += repairRes.latencyMs;

          let repairValid = false;
          let repairValError: string | null = null;
          if (repairRes.ok && repairRes.value) {
            const fixedCode = repairRes.value.hotPatchCode;
            const val2 = validateHotPatch(fixedCode, obs, sandboxOpts);
            if (val2.ok) {
              repairValid = true;
              codeDiff = summarizeCodeDiff(rt.code, fixedCode);
              rt.bot.dispose();
              rt.bot = val2.bot;
              rt.code = fixedCode;
              codeHashAfter = rt.bot.codeHash;
              patchApplied = true;
              rt.patchesApplied++;
              log(`  ${rt.name} beat ${state.turn} repair SUCCEEDED (${repairRes.value.fixNote})`);
            } else {
              repairValError = val2.reason;
              rolledBack = true;
              rollbackReason = `Initial: ${val.reason} | Repair failed: ${val2.reason}`;
              rt.rollbacks++;
              log(`  ${rt.name} beat ${state.turn} repair FAILED (${val2.reason}) -> ROLLED BACK cleanly.`);
            }
          } else {
            repairValError = repairRes.error ?? 'Repair call failed';
            rolledBack = true;
            rollbackReason = `Initial: ${val.reason} | Repair call error: ${repairValError}`;
            rt.rollbacks++;
            log(`  ${rt.name} beat ${state.turn} repair call error -> ROLLED BACK cleanly.`);
          }

          llmReceipts.push({
            callIndex: llmReceipts.length + 1,
            team: rt.team,
            teamName: rt.name,
            coachId: rt.coachId,
            beat: state.turn,
            tick: state.tick,
            period: state.period,
            trigger,
            isRepairRetry: true,
            model: repairRes.model,
            reasoningEffort: repairRes.reasoningEffort,
            latencyMs: repairRes.latencyMs,
            attempts: repairRes.attempts,
            ok: repairRes.ok,
            error: repairRes.error ?? null,
            usage: repairRes.usage,
            directive: repairRes.value?.fixNote ?? null,
            rationale: 'Automatic compiler-feedback repair retry',
            requestedKits: null,
            patchAttempted: true,
            patchValid: repairValid,
            validationError: repairValError,
          });
        }
      } else {
        firstPassValid = true;
      }
    }

    // Push receipt for non-repair path (when we didn't already push it before retry)
    if (!firstPassValidationError) {
      llmReceipts.push({
        callIndex: llmReceipts.length + 1,
        team: rt.team,
        teamName: rt.name,
        coachId: rt.coachId,
        beat: state.turn,
        tick: state.tick,
        period: state.period,
        trigger,
        isRepairRetry: false,
        model: callRes.model,
        reasoningEffort: callRes.reasoningEffort,
        latencyMs: callRes.latencyMs,
        attempts: callRes.attempts,
        ok: callRes.ok,
        error: callRes.error ?? null,
        usage: callRes.usage,
        directive: dec.directive ?? null,
        rationale: dec.rationale ?? null,
        requestedKits: isValidKitList(dec.kits) ? [...dec.kits] : null,
        patchAttempted,
        patchValid: firstPassValid,
        validationError: null,
      });
    }

    rt.interventions++;
    if (dec.directive) {
      rt.priorDirectives.push({
        beat: state.turn,
        trigger,
        directive: dec.directive,
        patched: patchApplied,
      });
    }

    coachEvents.push({
      index: coachEvents.length + 1,
      team: rt.team,
      beat: state.turn,
      tick: state.tick,
      period: state.period,
      trigger,
      coachId: rt.coachId,
      directive: dec.directive ?? null,
      rationale: dec.rationale ?? null,
      kitsBefore,
      kitsAfter,
      kitsChanged,
      patchAttempted,
      patchApplied,
      rolledBack,
      rollbackReason,
      codeHashBefore,
      codeHashAfter,
      codeDiff,
    });

    log(
      `  -> ${rt.name} [${trigger} b${state.turn}]: "${dec.directive}" | kitsChanged=${kitsChanged} (${kitsAfter.join(',')}) | patchApplied=${patchApplied} | rolledBack=${rolledBack} | ${callRes.latencyMs}ms`
    );

    return newKitsOut ? { newKits: newKitsOut } : {};
  };

  // -------------------------------------------------------------------------
  // Beat 0: Parallel Kickoff Draft & Opening Playbook
  // -------------------------------------------------------------------------
  const kickoffKits: [KitId[], KitId[]] = [[...DEFAULT_TEAM_KITS], [...DEFAULT_TEAM_KITS]];
  const kickoffProbe = createMatch(seed, { family, kits: kickoffKits });

  const [kickoffEmber, kickoffTide] = await Promise.all([
    invokeCoach(kickoffProbe, teams[0], 'kickoff'),
    invokeCoach(kickoffProbe, teams[1], 'kickoff'),
  ]);

  if (kickoffEmber.newKits) kickoffKits[0] = kickoffEmber.newKits;
  if (kickoffTide.newKits) kickoffKits[1] = kickoffTide.newKits;
  teams[0].openingKits = [...kickoffKits[0]];
  teams[1].openingKits = [...kickoffKits[1]];
  teams[0].halftimeKits = [...kickoffKits[0]];
  teams[1].halftimeKits = [...kickoffKits[1]];

  // Re-index coachEvents cleanly
  coachEvents.forEach((ev, idx) => {
    ev.index = idx + 1;
  });

  // -------------------------------------------------------------------------
  // Main 120-Beat Engine Loop
  // -------------------------------------------------------------------------
  const state = createMatch(seed, { family, kits: kickoffKits });
  const initialConfig = structuredClone(state.config);
  const initialTiles = state.tiles.map((t) => ({ ...t }));
  const controllerHashes: [string, string] = [teams[0].bot.codeHash, teams[1].bot.codeHash];
  let halftimeKitsOut: [KitId[], KitId[]] | undefined;
  const frames: ReplayFrame[] = [];
  let prevTiles = state.tiles.map((t) => ({ ...t }));

  const POST_GOAL_THROTTLE_BEATS = 12;

  try {
    while (!state.done) {
      const beatIdx = state.turn;
      const prevScore: [number, number] = [state.score[0], state.score[1]];
      const eventStart = state.events.length;

      const emberObs = observeTeam(state, 0);
      const tideObs = observeTeam(state, 1);

      const runBot = (rt: TeamRuntime, obs: TeamObservation): SeatDecision[] => {
        const res = rt.bot.decide(obs, obs.memory);
        if (res.hasMemoryUpdate) setTeamMemory(state, rt.team, res.memory);
        if (!res.ok) {
          state.telemetry.faults[rt.team] += res.faults;
        } else if (res.illegalCommands > 0) {
          state.telemetry.illegalCommands[rt.team] += res.illegalCommands;
          state.telemetry.faults[rt.team] += 1;
        }
        return res.decisions;
      };

      const emberOrders = runBot(teams[0], emberObs);
      const tideOrders = runBot(teams[1], tideObs);
      const allOrders = [...emberOrders, ...tideOrders];

      stepBeat(state, allOrders);

      // Verify invariants on every single beat!
      const inv = checkInvariants(state);
      invariantBeatsChecked++;
      if (!inv.ok) {
        invariantViolations += inv.violations.length;
        log(`INVARIANT VIOLATION at beat ${beatIdx}: ${inv.violations.join('; ')}`);
      }

      // Capture own recent radio messages strictly per team
      for (const tId of [0, 1] as const) {
        for (const msg of state.inboxes[tId]) {
          if (msg.tick === state.tick - 20 || msg.tick >= state.tick - 20) {
            const exists = teams[tId].recentRadio.some(
              (r) => r.beat === beatIdx && r.from === msg.from && r.text === msg.text
            );
            if (!exists) {
              teams[tId].recentRadio.push({ beat: beatIdx, from: msg.from, text: msg.text });
            }
          }
        }
        if (teams[tId].recentRadio.length > 30) {
          teams[tId].recentRadio = teams[tId].recentRadio.slice(-30);
        }
      }

      // Halftime End-Swap & Kit Re-Draft (Beat 60)
      if (state.period === 2 && state.tick === state.config.halfTicks && !state.done) {
        log(`=== HALFTIME (Beat 60, Score Ember ${state.score[0]} - Tide ${state.score[1]}) ===`);
        const [htEmber, htTide] = await Promise.all([
          invokeCoach(state, teams[0], 'halftime'),
          invokeCoach(state, teams[1], 'halftime'),
        ]);
        if (htEmber.newKits || htTide.newKits) {
          applyHalftimeKits(state, {
            ...(htEmber.newKits ? { ember: htEmber.newKits } : {}),
            ...(htTide.newKits ? { tide: htTide.newKits } : {}),
          });
          halftimeKitsOut = [[...state.config.kits[0]], [...state.config.kits[1]]];
          teams[0].halftimeKits = [...state.config.kits[0]];
          teams[1].halftimeKits = [...state.config.kits[1]];
        }
      }

      // Build ReplayFrame
      const tileDiffs = [];
      for (let i = 0; i < state.tiles.length; i++) {
        const a = prevTiles[i]!;
        const b = state.tiles[i]!;
        if (a.kind !== b.kind || a.height !== b.height) {
          tileDiffs.push({ x: b.x, z: b.z, kind: b.kind, height: b.height });
        }
      }
      const frame: ReplayFrame = {
        beat: beatIdx,
        tick: state.tick,
        period: state.period,
        score: [state.score[0], state.score[1]],
        players: state.players.map((p) => ({ ...p })),
        flags: [
          {
            ...state.flags[0],
            home: [state.flags[0].home[0], state.flags[0].home[1]],
            flight: state.flags[0].flight ? { ...state.flags[0].flight } : null,
          },
          {
            ...state.flags[1],
            home: [state.flags[1].home[0], state.flags[1].home[1]],
            flight: state.flags[1].flight ? { ...state.flags[1].flight } : null,
          },
        ],
        beacons: state.beacons.map((b) => ({ ...b })),
        smokes: state.smokes.map((sm) => ({ ...sm })),
        tileDiffs,
        orders: allOrders.map((o) =>
          o.message ? { command: { ...o.command }, message: o.message } : { command: { ...o.command } }
        ),
        radio: [
          state.inboxes[0].map((m) => ({ ...m })),
          state.inboxes[1].map((m) => ({ ...m })),
        ],
        events: state.events.slice(eventStart).map((e) => ({ ...e })),
        stateHash: stateHash(state),
      };
      frames.push(frame);
      prevTiles = state.tiles.map((t) => ({ ...t }));

      // Update per-team fog trackers with post-beat observations
      const postObs0 = observeTeam(state, 0);
      const postObs1 = observeTeam(state, 1);
      updateTrackerFromTeamObs(teams[0].tracker, teams[0].everObservedEnemyIds, teams[0].bridgeIntel, postObs0, frame);
      updateTrackerFromTeamObs(teams[1].tracker, teams[1].everObservedEnemyIds, teams[1].bridgeIntel, postObs1, frame);

      if (state.done || state.tick === state.config.halfTicks) continue;

      // Checkpoints: Post-Goal Adaptation, Beat 30 Check-in, Beat 90 Clutch Adjustment
      const goalEvents = frame.events.filter((e) => e.type === 'capture');
      const nearHalftimeOrEnd =
        (state.turn >= 56 && state.turn <= 60) || state.turn >= 115;

      if (goalEvents.length > 0 && !nearHalftimeOrEnd) {
        const scorers = new Set<TeamId>();
        for (const ge of goalEvents) {
          if (ge.team === 0 || ge.team === 1) scorers.add(ge.team);
        }
        const prevDiff = prevScore[0] - prevScore[1];
        const currDiff = state.score[0] - state.score[1];
        const leadFlipped =
          (prevDiff <= 0 && currDiff > 0) ||
          (prevDiff >= 0 && currDiff < 0) ||
          (prevDiff !== 0 && currDiff === 0);

        const toCoach: TeamRuntime[] = [];
        for (const tId of [0, 1] as const) {
          const oppScored = scorers.has((1 - tId) as TeamId);
          const eligible = state.turn - teams[tId].lastCoachBeat >= POST_GOAL_THROTTLE_BEATS;
          if (eligible && (oppScored || leadFlipped)) {
            toCoach.push(teams[tId]);
          }
        }
        if (toCoach.length > 0) {
          log(
            `=== GOAL at beat ${beatIdx}! Score Ember ${state.score[0]} - Tide ${state.score[1]} (coaching: ${toCoach.map((t) => t.name).join(', ')}) ===`
          );
          await Promise.all(toCoach.map((rt) => invokeCoach(state, rt, 'post_goal')));
        }
      } else if (state.turn === 30) {
        // Beat 30: Half-1 Tactical Check-in (both teams in parallel!)
        log(`=== BEAT 30 CHECK-IN (Score Ember ${state.score[0]} - Tide ${state.score[1]}) ===`);
        const toCoach = teams.filter((rt) => state.turn - rt.lastCoachBeat >= 6);
        if (toCoach.length > 0) {
          await Promise.all(toCoach.map((rt) => invokeCoach(state, rt, 'timeout')));
        }
      } else if (state.turn === 90) {
        // Beat 90: Late-Game Push / Clutch Adjustment for trailing or tied team(s)
        const toCoach: TeamRuntime[] = [];
        if (state.score[0] <= state.score[1] && state.turn - teams[0].lastCoachBeat >= 6) {
          toCoach.push(teams[0]);
        }
        if (state.score[1] <= state.score[0] && state.turn - teams[1].lastCoachBeat >= 6) {
          toCoach.push(teams[1]);
        }
        if (toCoach.length > 0) {
          log(
            `=== BEAT 90 CLUTCH TIMEOUT (Score Ember ${state.score[0]} - Tide ${state.score[1]}, coaching: ${toCoach.map((t) => t.name).join(', ')}) ===`
          );
          await Promise.all(toCoach.map((rt) => invokeCoach(state, rt, 'timeout')));
        }
      }
    }
  } finally {
    teams[0].bot.dispose();
    teams[1].bot.dispose();
  }

  // Sort & re-index coachEvents chronologically
  coachEvents.sort((a, b) => a.beat - b.beat || a.team - b.team);
  coachEvents.forEach((ev, idx) => {
    ev.index = idx + 1;
  });

  const winner: TeamId | 'draw' =
    state.score[0] > state.score[1] ? 0 : state.score[1] > state.score[0] ? 1 : 'draw';

  const makeTeamSummary = (rt: TeamRuntime): TeamCoachSummary => ({
    team: rt.team,
    teamName: rt.name,
    coachId: rt.coachId,
    interventions: rt.interventions,
    llmCalls: rt.llmCalls,
    repairRetries: rt.repairRetries,
    patchesApplied: rt.patchesApplied,
    rollbacks: rt.rollbacks,
    kitSwaps: rt.kitSwaps,
    openingKits: rt.openingKits,
    halftimeKits: rt.halftimeKits,
    usage: rt.usage,
    totalLatencyMs: rt.totalLatencyMs,
  });

  const teamSummaries: [TeamCoachSummary, TeamCoachSummary] = [
    makeTeamSummary(teams[0]),
    makeTeamSummary(teams[1]),
  ];

  const totalUsage = addUsage(teams[0].usage, teams[1].usage);
  const totalLatencyMs = teams[0].totalLatencyMs + teams[1].totalLatencyMs;
  const wallClockMs = Date.now() - wallStart;

  const replay: DualLlmReplayRecord = {
    version: 'ctf.v2',
    label: `Dual-LLM Mode B · Ember vs Tide (${model}) · ${family.replace(/_/g, ' ')} #${seed}`,
    seed: state.seed,
    family: initialConfig.family,
    config: structuredClone(initialConfig),
    initialTiles,
    controllerHashes,
    ...(halftimeKitsOut ? { halftimeKits: halftimeKitsOut } : {}),
    finalScore: [state.score[0], state.score[1]],
    winner,
    finalHash: stateHash(state),
    telemetry: structuredClone(state.telemetry),
    frames,
    coach: {
      mode: `Mode B — Dual ${model} Coaches (Ember vs Tide)`,
      emberCoach: teams[0].coachId,
      tideCoach: teams[1].coachId,
      kickoffDraft: {
        ember: teams[0].openingKits,
        tide: teams[1].openingKits,
      },
    },
    coachEvents,
    coachSummary: {
      coachedTeam: 0,
      coachId: `dual_${model.replace(/[^a-z0-9]+/gi, '_')}`,
      mode: 'dual_llm',
      interventions: coachEvents.length,
      patchesApplied: teams[0].patchesApplied + teams[1].patchesApplied,
      rollbacks: teams[0].rollbacks + teams[1].rollbacks,
      kitSwaps: teams[0].kitSwaps + teams[1].kitSwaps,
      teams: teamSummaries,
    },
    llmReceipts,
    llmTotals: {
      model,
      reasoningEffort,
      totalCalls: llmReceipts.length,
      repairCalls: llmReceipts.filter((r) => r.isRepairRetry).length,
      failedCalls: llmReceipts.filter((r) => !r.ok).length,
      totalLatencyMs,
      wallClockMs,
      usage: totalUsage,
    },
    invariantChecks: {
      beatsChecked: invariantBeatsChecked,
      violations: invariantViolations,
      leakChecksPassed,
    },
  };

  if (options.outReplayPath) {
    await mkdir(dirname(options.outReplayPath), { recursive: true });
    await writeFile(options.outReplayPath, JSON.stringify(replay), 'utf-8');
    log(`Saved full replay to ${options.outReplayPath}`);
  }

  if (options.outSummaryPath) {
    const goals: Array<{ beat: number; tick: number; period: 1 | 2; team: 'Ember' | 'Tide'; actor?: number; scoreAfter: [number, number] }> = [];
    for (const f of frames) {
      for (const ev of f.events) {
        if (ev.type === 'capture') {
          goals.push({
            beat: f.beat,
            tick: ev.tick,
            period: f.period,
            team: ev.team === 0 ? 'Ember' : 'Tide',
            ...(ev.actor !== undefined ? { actor: ev.actor } : {}),
            scoreAfter: f.score,
          });
        }
      }
    }

    // Collect diverse sample radio callouts from both teams
    const radioSamples: { ember: Array<{ beat: number; from: number; text: string }>; tide: Array<{ beat: number; from: number; text: string }> } = {
      ember: [],
      tide: [],
    };
    const seenE = new Set<string>();
    const seenT = new Set<string>();
    for (const f of frames) {
      for (const m of f.radio[0]) {
        if (!seenE.has(m.text) && radioSamples.ember.length < 25) {
          seenE.add(m.text);
          radioSamples.ember.push({ beat: f.beat, from: m.from, text: m.text });
        }
      }
      for (const m of f.radio[1]) {
        if (!seenT.has(m.text) && radioSamples.tide.length < 25) {
          seenT.add(m.text);
          radioSamples.tide.push({ beat: f.beat, from: m.from, text: m.text });
        }
      }
    }

    const summaryDoc = {
      label: replay.label,
      seed: replay.seed,
      family: replay.family,
      finalScore: { ember: replay.finalScore[0], tide: replay.finalScore[1] },
      winner: replay.winner === 0 ? 'Ember' : replay.winner === 1 ? 'Tide' : 'Draw',
      finalHash: replay.finalHash,
      invariantChecks: replay.invariantChecks,
      goals,
      verbs: {
        captures: replay.telemetry.captures,
        steals: replay.telemetry.steals,
        returns: replay.telemetry.returns,
        tagsLanded: replay.telemetry.tagsLanded,
        handoffs: replay.telemetry.handoffs,
        throwsLaunched: replay.telemetry.throwsLaunched,
        throwsCaught: replay.telemetry.throwsCaught,
        throwsIntercepted: replay.telemetry.throwsIntercepted,
        beaconsPlaced: replay.telemetry.beaconsPlaced,
        beaconsSmashed: replay.telemetry.beaconsSmashed,
        smokesThrown: replay.telemetry.smokesThrown,
        bolasLanded: replay.telemetry.bolasLanded,
        planksPlaced: replay.telemetry.planksPlaced,
        planksDemoed: replay.telemetry.planksDemoed,
        dirtDug: replay.telemetry.dirtDug,
        radioSent: replay.telemetry.radioSent,
        faults: replay.telemetry.faults,
        illegalCommands: replay.telemetry.illegalCommands,
      },
      coachSummary: replay.coachSummary,
      coachEvents: replay.coachEvents,
      llmTotals: replay.llmTotals,
      llmReceipts: replay.llmReceipts,
      sampleRadioComms: radioSamples,
      finalControllers: {
        emberLines: teams[0].code.split('\n').length,
        tideLines: teams[1].code.split('\n').length,
      },
    };
    await mkdir(dirname(options.outSummaryPath), { recursive: true });
    await writeFile(options.outSummaryPath, JSON.stringify(summaryDoc, null, 2), 'utf-8');
    log(`Saved match summary to ${options.outSummaryPath}`);
  }

  log(
    `FINISHED! Score Ember ${replay.finalScore[0]} - ${replay.finalScore[1]} Tide | ` +
      `LLM calls=${replay.llmTotals.totalCalls} (repairs=${replay.llmTotals.repairCalls}) | ` +
      `patches=${replay.coachSummary.patchesApplied} rollbacks=${replay.coachSummary.rollbacks} | ` +
      `faults=[${replay.telemetry.faults[0]},${replay.telemetry.faults[1]}] | ` +
      `invariants=${invariantViolations === 0 ? 'PASS' : 'FAIL'} | ` +
      `wall=${(wallClockMs / 1000).toFixed(1)}s`
  );

  return replay;
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);

if (process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
  const args = process.argv.slice(2);
  const getArg = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : undefined;
  };

  const seed = Number(getArg('--seed') ?? 77);
  const family = (getArg('--family') ?? 'twin_bridges') as MapFamily;
  const model = getArg('--model') ?? 'gpt-6-luna';
  const effort = (getArg('--effort') ?? 'low') as ReasoningEffort;
  const baseDir = resolve(dirname(__filename), '../llm-runs');
  const outReplayPath = getArg('--out') ?? resolve(baseDir, 'llm-vs-llm-twin-bridges.json');
  const outSummaryPath = getArg('--summary') ?? resolve(baseDir, 'llm-vs-llm-summary.json');

  runDualLlmMatch({
    seed,
    family,
    model,
    reasoningEffort: effort,
    outReplayPath,
    outSummaryPath,
    verbose: true,
  }).catch((err) => {
    console.error('Dual LLM match failed:', err);
    process.exit(1);
  });
}
