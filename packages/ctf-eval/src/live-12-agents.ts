import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KITS,
  assertZeroLeakObservation,
  checkInvariants,
  createMatch,
  fnv1a64Hex,
  manhattan,
  observeSeat,
  stateHash,
  stepBeat,
  type KitId,
  type MatchState,
  type ReplayFrame,
  type ReplayRecord,
  type SeatCommand,
  type SeatDecision,
  type SeatObservation,
  type TeamId,
} from '../../ctf-engine/src/index.ts';
import {
  CodexJsonClient,
  type CodexUsage,
  type ReasoningEffort,
} from '../../harness/src/codex-client.ts';
import type { CoachEvent } from './live-coach.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface HuddleMessage {
  phase: 'kickoff' | 'halftime';
  beat: number;
  team: TeamId;
  teamName: 'Ember' | 'Tide';
  seatId: number;
  kit: KitId;
  announcement: string;
  plan: string;
  latencyMs: number;
  usage: CodexUsage;
  fallback: boolean;
}

export interface SeatTurnReceipt {
  beat: number;
  period: 1 | 2;
  seatId: number;
  team: TeamId;
  kit: KitId;
  pos: [number, number];
  command: SeatCommand;
  message: string;
  memory: string;
  menuSize: number;
  chosenIndex: number;
  latencyMs: number;
  attempts: number;
  ok: boolean;
  fallback: boolean;
  error: string | null;
  usage: CodexUsage;
}

export interface Live12ReplayRecord extends ReplayRecord {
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
    mode: 'live_12_agents';
    interventions: number;
    patchesApplied: number;
    rollbacks: number;
    kitSwaps: number;
  };
  huddleEvents: HuddleMessage[];
  llmTotals: {
    model: string;
    reasoningEffort: ReasoningEffort;
    totalCalls: number;
    huddleCalls: number;
    beatCalls: number;
    fallbacks: number;
    totalLatencyMs: number;
    wallClockMs: number;
    avgLatencyMs: number;
    usage: CodexUsage;
  };
  invariantChecks: {
    beatsChecked: number;
    violations: number;
    zeroLeakChecksPassed: number;
    deterministicReplayVerified: boolean;
  };
}

export interface Live12MatchOptions {
  seed?: number;
  halfTicks?: number;
  limit?: number;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  timeoutMs?: number;
  maxRetries?: number;
  concurrency?: number;
  outReplayPath?: string;
  outSummaryPath?: string;
  checkpointDir?: string;
  verbose?: boolean;
}

interface TeamRadioEntry {
  beatSent: number;
  seatId: number;
  kit: KitId;
  text: string;
  huddle?: 'kickoff' | 'halftime';
}

interface CuratedOption {
  index: number;
  cmd: SeatCommand;
  label: string;
}

// ---------------------------------------------------------------------------
// Constants & Schemas
// ---------------------------------------------------------------------------

const MATCH_KITS: [KitId[], KitId[]] = [
  ['runner', 'runner', 'engineer', 'engineer', 'interceptor', 'interceptor'],
  ['runner', 'runner', 'engineer', 'engineer', 'interceptor', 'interceptor'],
];

const RIVER_CROSSINGS: ReadonlyArray<{
  name: string;
  z: number;
  gapCoords: ReadonlyArray<readonly [number, number]>;
  westBank: readonly [number, number];
  eastBank: readonly [number, number];
}> = [
  {
    name: 'Center-North (z=11)',
    z: 11,
    gapCoords: [[24, 11]],
    westBank: [23, 11],
    eastBank: [25, 11],
  },
  {
    name: 'Center-South (z=12)',
    z: 12,
    gapCoords: [[23, 12]],
    westBank: [22, 12],
    eastBank: [24, 12],
  },
  {
    name: 'North Flank (z=5)',
    z: 5,
    gapCoords: [
      [23, 5],
      [24, 5],
    ],
    westBank: [22, 5],
    eastBank: [25, 5],
  },
  {
    name: 'South Flank (z=18)',
    z: 18,
    gapCoords: [
      [23, 18],
      [24, 18],
    ],
    westBank: [22, 18],
    eastBank: [25, 18],
  },
];

const HUDDLE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['announcement', 'plan'],
  properties: {
    announcement: {
      type: 'string',
      description: 'Short, concrete natural-English team huddle callout (<= 140 chars) telling teammates your exact role & lane.',
    },
    plan: {
      type: 'string',
      description: 'Private tactical plan note for yourself over the next few turns (<= 220 chars).',
    },
  },
};

const TURN_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['optionIndex', 'message', 'memory'],
  properties: {
    optionIndex: {
      type: 'integer',
      minimum: 0,
      description: 'Exact integer index from LEGAL ACTIONS menu.',
    },
    message: {
      type: 'string',
      description: 'Crisp natural English radio message to teammates (<= 140 chars). Say what you are doing, what you see, or ask for a bridge/relay/smoke/intercept!',
    },
    memory: {
      type: 'string',
      description: 'Short private memory note for yourself next turn (<= 220 chars).',
    },
  },
};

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

function teamNameOf(team: TeamId): 'Ember' | 'Tide' {
  return team === 0 ? 'Ember' : 'Tide';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= items.length) break;
        results[idx] = await fn(items[idx]!, idx);
      }
    })
  );
  return results;
}

function describeKit(kit: KitId): string {
  if (kit === 'runner') {
    return 'RUNNER (speed 5, carry speed 4, vision 10, throw 7, 1 plank, tag range 1 carriers-only)';
  }
  if (kit === 'engineer') {
    return 'ENGINEER (speed 4, carry speed 3, vision 8, throw 6, 5 planks [regen +1/5b], 4 demos [regen +1/8b], 2 beacons, 2 smokes [blocks ALL tags/bolas for 3b])';
  }
  return 'INTERCEPTOR (speed 3, carry speed 3, vision 9, throw 6, ONLY kit that tags empty-handed intruders on own half, 2-tile lunge tag, bola slows enemy to speed 2 at range 4, 1 plank)';
}

function summarizeVisibleRiver(obs: SeatObservation): string {
  const byZ = new Map<number, Map<number, string>>();
  for (const t of obs.tiles) {
    if (t.x < 22 || t.x > 25) continue;
    let row = byZ.get(t.z);
    if (!row) {
      row = new Map();
      byZ.set(t.z, row);
    }
    row.set(t.x, t.kind);
  }
  const parts: string[] = [];
  for (const z of [5, 11, 12, 18, ...Array.from(byZ.keys()).filter((rz) => ![5, 11, 12, 18].includes(rz))]) {
    const row = byZ.get(z);
    if (!row) continue;
    let planks = 0;
    const voids: number[] = [];
    const seen: string[] = [];
    for (let x = 22; x <= 25; x++) {
      const k = row.get(x);
      if (k === 'plank') {
        planks++;
        seen.push(`${x}:P`);
      } else if (k === 'void') {
        voids.push(x);
        seen.push(`${x}:VOID`);
      } else if (k) {
        seen.push(`${x}:${k}`);
      }
    }
    if (seen.length === 0) continue;
    if (planks === 4) {
      parts.push(`z=${z}: OPEN BRIDGE [${seen.join(' ')}]`);
    } else if (planks > 0 || [5, 11, 12, 18].includes(z)) {
      parts.push(`z=${z}: ${voids.length > 0 ? `GAP@${voids.map((vx) => `(${vx},${z})`).join(',')}` : 'partial'} [${seen.join(' ')}]`);
    }
    if (parts.length >= 6) break;
  }
  return parts.length > 0 ? parts.join(' | ') : 'River not in sight yet (x=22..25).';
}

/**
 * Curates an indexed legal action menu from `obs.options`:
 * - ALL tactical verbs (`tag`, `bola`, `pass`, `place`, `demo`, `dig`, `beacon`)
 * - Smartly prioritized `throw` (up to 8) & `smoke` (up to 6)
 * - Up to 14 strategic `go` waypoints (cardinal/diagonal extremes + goal/crossing/flag/enemy/ally targets)
 * - Always includes `wait`
 * Every returned entry is guaranteed to be an exact `SeatCommand` from `obs.options`.
 */
function curateActionMenu(obs: SeatObservation): CuratedOption[] {
  const me = obs.self;
  const menu: CuratedOption[] = [];
  const seenKeys = new Set<string>();

  const cmdKey = (c: SeatCommand): string => JSON.stringify(c);
  const push = (cmd: SeatCommand, label: string): void => {
    const k = cmdKey(cmd);
    if (seenKeys.has(k)) return;
    seenKeys.add(k);
    menu.push({ index: menu.length, cmd, label });
  };

  const playerById = new Map(obs.players.map((p) => [p.id, p]));
  const tileByCoord = new Map(obs.tiles.map((t) => [`${t.x},${t.z}`, t]));
  const teammates = obs.players.filter((p) => p.team === obs.team && p.id !== me.id);
  const enemies = obs.players.filter((p) => p.team !== obs.team);
  const ownFlag = obs.flags.find((f) => f.team === obs.team) ?? null;
  const enemyFlag = obs.flags.find((f) => f.team !== obs.team) ?? null;
  const friendlyCarrier = teammates.find((p) => p.carrying !== null) ?? null;
  const enemyCarrier = enemies.find((p) => p.carrying !== null) ?? null;

  // 1. Immediate high-impact combat & handoff ops
  for (const o of obs.options) {
    if (o.op === 'tag') {
      const target = playerById.get(o.target);
      const info = target
        ? `Seat ${target.id} (${target.kit} at (${target.x},${target.z})${target.carrying !== null ? ', CARRYING FLAG!' : ''})`
        : `Seat ${o.target}`;
      push(o, `TAG ${info}`);
    }
  }
  for (const o of obs.options) {
    if (o.op === 'bola') {
      const target = playerById.get(o.target);
      const info = target
        ? `Seat ${target.id} (${target.kit} at (${target.x},${target.z})${target.carrying !== null ? ', CARRYING FLAG!' : ''})`
        : `Seat ${o.target}`;
      push(o, `BOLA ${info} [slows target to speed 2]`);
    }
  }
  for (const o of obs.options) {
    if (o.op === 'pass') {
      const mate = playerById.get(o.target);
      const info = mate ? `ally Seat ${mate.id} (${mate.kit} at (${mate.x},${mate.z}))` : `Seat ${o.target}`;
      push(o, `PASS flag to ${info}`);
    }
  }

  // 2. Engineering ops: place, demo, dig, beacon
  for (const o of obs.options) {
    if (o.op === 'place') {
      let note = '';
      if (o.x >= 22 && o.x <= 25) {
        let rowPlanks = 0;
        for (let rx = 22; rx <= 25; rx++) {
          const rt = tileByCoord.get(`${rx},${o.z}`);
          if (rt && rt.kind === 'plank') rowPlanks++;
        }
        note = rowPlanks === 3 ? ' [COMPLETES BRIDGE!]' : ` [river bridge z=${o.z}, ${rowPlanks + 1}/4 planks]`;
      }
      push(o, `PLACE plank at (${o.x},${o.z})${note}`);
    }
  }
  for (const o of obs.options) {
    if (o.op === 'demo') {
      const enemyBeacon = obs.beacons.find((b) => b.team !== obs.team && b.x === o.x && b.z === o.z);
      const note = enemyBeacon
        ? ' [SMASH ENEMY BEACON!]'
        : o.x >= 22 && o.x <= 25
          ? ` [DESTROY RIVER BRIDGE z=${o.z}!]`
          : '';
      push(o, `DEMO at (${o.x},${o.z})${note}`);
    }
  }
  for (const o of obs.options) {
    if (o.op === 'dig') {
      push(o, `DIG dirt wall at (${o.x},${o.z})`);
    }
  }
  for (const o of obs.options) {
    if (o.op === 'beacon') {
      const t = tileByCoord.get(`${o.x},${o.z}`);
      push(o, `BEACON sensor at (${o.x},${o.z})${t && t.height > 0 ? ` [height ${t.height} lookout!]` : ''}`);
    }
  }

  // 3. Curated throws (up to 8 highest-value)
  const throwOpts = obs.options.filter((o): o is Extract<SeatCommand, { op: 'throw' }> => o.op === 'throw');
  if (throwOpts.length > 0) {
    const curHomeD = manhattan(me.x, me.z, obs.home[0], obs.home[1]);
    const scoredThrows = throwOpts.map((o) => {
      const dHome = manhattan(o.x, o.z, obs.home[0], obs.home[1]);
      const adv = curHomeD - dHome;
      const crossesRiver = (me.x >= 24 && o.x <= 21) || (me.x <= 23 && o.x >= 26);
      let nearMate: { id: number; kit: KitId; d: number } | null = null;
      for (const m of teammates) {
        if (m.carrying !== null) continue;
        const d = manhattan(o.x, o.z, m.x, m.z);
        if (!nearMate || d < nearMate.d) nearMate = { id: m.id, kit: m.kit, d };
      }
      const mateBonus = nearMate && nearMate.d <= 3 ? (4 - nearMate.d) * 20 : 0;
      const score = adv * 5 + (crossesRiver ? 25 : 0) + mateBonus;
      const tags: string[] = [];
      if (adv > 0) tags.push(`+${adv} toward home`);
      if (crossesRiver) tags.push('CROSSES RIVER');
      if (nearMate && nearMate.d <= 4) tags.push(`ally Seat ${nearMate.id} ${nearMate.d}t away`);
      return { o, score, note: tags.length > 0 ? ` [${tags.join(', ')}]` : '' };
    });
    scoredThrows.sort((a, b) => b.score - a.score);
    for (const st of scoredThrows.slice(0, 8)) {
      push(st.o, `THROW flag to (${st.o.x},${st.o.z})${st.note}`);
    }
  }

  // 4. Curated smokes (up to 6 highest-value)
  const smokeOpts = obs.options.filter((o): o is Extract<SeatCommand, { op: 'smoke' }> => o.op === 'smoke');
  if (smokeOpts.length > 0) {
    const smokeTargets: Array<{ x: number; z: number; tag: string }> = [
      { x: me.x, z: me.z, tag: 'self cover' },
    ];
    if (friendlyCarrier) smokeTargets.push({ x: friendlyCarrier.x, z: friendlyCarrier.z, tag: `cover ally carrier Seat ${friendlyCarrier.id}` });
    if (enemies.length > 0) {
      const ne = enemies.reduce((best, e) =>
        manhattan(me.x, me.z, e.x, e.z) < manhattan(me.x, me.z, best.x, best.z) ? e : best
      );
      smokeTargets.push({ x: ne.x, z: ne.z, tag: `blind enemy Seat ${ne.id}` });
    }
    smokeTargets.push({ x: obs.enemyHome[0], z: obs.enemyHome[1], tag: 'enemy pedestal breach' });
    smokeTargets.push({ x: obs.home[0], z: obs.home[1], tag: 'own pedestal' });

    let addedSmokes = 0;
    for (const st of smokeTargets) {
      if (addedSmokes >= 6) break;
      let best: Extract<SeatCommand, { op: 'smoke' }> | null = null;
      let bestD = 999;
      for (const o of smokeOpts) {
        const d = manhattan(o.x, o.z, st.x, st.z);
        if (d < bestD) {
          bestD = d;
          best = o;
        }
      }
      if (best && !seenKeys.has(cmdKey(best))) {
        push(best, `SMOKE 3x3 at (${best.x},${best.z}) [${st.tag}, blocks tags/bolas 3b]`);
        addedSmokes++;
      }
    }
  }

  // 5. Curated `go` moves (up to 14 strategic moves)
  const goOpts = obs.options.filter((o): o is Extract<SeatCommand, { op: 'go' }> => o.op === 'go');
  if (goOpts.length > 0) {
    const pickedGo = new Map<string, { cmd: Extract<SeatCommand, { op: 'go' }>; reasons: string[] }>();
    const addGo = (cmd: Extract<SeatCommand, { op: 'go' }>, reason: string): void => {
      const k = `${cmd.x},${cmd.z}`;
      const prev = pickedGo.get(k);
      if (prev) {
        if (!prev.reasons.includes(reason)) prev.reasons.push(reason);
      } else if (pickedGo.size < 14) {
        pickedGo.set(k, { cmd, reasons: [reason] });
      }
    };

    const pickClosestGo = (tx: number, tz: number): Extract<SeatCommand, { op: 'go' }> | null => {
      let best: Extract<SeatCommand, { op: 'go' }> | null = null;
      let bestD = 1e9;
      let bestStep = -1;
      for (const o of goOpts) {
        const d = manhattan(o.x, o.z, tx, tz);
        const step = manhattan(me.x, me.z, o.x, o.z);
        if (d < bestD || (d === bestD && step > bestStep)) {
          bestD = d;
          bestStep = step;
          best = o;
        }
      }
      return best;
    };

    // Goal-directed moves first (highest tactical value!)
    if (me.carrying !== null) {
      const toHome = pickClosestGo(obs.home[0], obs.home[1]);
      if (toHome) addGo(toHome, 'toward OWN pedestal (SCORE!)');
    }
    if (enemyFlag && enemyFlag.carrier === null) {
      const toEF = pickClosestGo(enemyFlag.x, enemyFlag.z);
      if (toEF) addGo(toEF, `toward enemy flag at (${enemyFlag.x},${enemyFlag.z})`);
    } else {
      const toEH = pickClosestGo(obs.enemyHome[0], obs.enemyHome[1]);
      if (toEH) addGo(toEH, 'toward ENEMY pedestal');
    }
    if (ownFlag && ownFlag.carrier === null && (ownFlag.x !== ownFlag.home[0] || ownFlag.z !== ownFlag.home[1])) {
      const toOF = pickClosestGo(ownFlag.x, ownFlag.z);
      if (toOF) addGo(toOF, `RETURN loose own flag (${ownFlag.x},${ownFlag.z})`);
    }
    if (enemyCarrier) {
      const toEC = pickClosestGo(enemyCarrier.x, enemyCarrier.z);
      if (toEC) addGo(toEC, `intercept enemy carrier Seat ${enemyCarrier.id}`);
    }
    if (friendlyCarrier) {
      const dirSign = obs.side === 0 ? -1 : 1;
      const relayX = Math.max(2, Math.min(45, friendlyCarrier.x + dirSign * 6));
      const toRel = pickClosestGo(relayX, friendlyCarrier.z);
      if (toRel) addGo(toRel, `stage relay ahead of ally carrier Seat ${friendlyCarrier.id}`);
    }

    // River crossing bridgehead targets (vital on broken_river!)
    const crossTargets: Array<[number, number, string]> = [
      [obs.side === 0 ? 23 : 25, 11, 'Center-North crossing z=11 (gap 24,11)'],
      [obs.side === 0 ? 22 : 24, 12, 'Center-South crossing z=12 (gap 23,12)'],
      [obs.side === 0 ? 22 : 25, 5, 'North Flank crossing z=5'],
      [obs.side === 0 ? 22 : 25, 18, 'South Flank crossing z=18'],
    ];
    for (const [cx, cz, label] of crossTargets) {
      const cGo = pickClosestGo(cx, cz);
      if (cGo) addGo(cGo, label);
    }

    if (me.carrying === null) {
      const toHome = pickClosestGo(obs.home[0], obs.home[1]);
      if (toHome) addGo(toHome, 'toward own pedestal');
    }
    if (enemies.length > 0 && !enemyCarrier) {
      const ne = enemies.reduce((best, e) =>
        manhattan(me.x, me.z, e.x, e.z) < manhattan(me.x, me.z, best.x, best.z) ? e : best
      );
      const toE = pickClosestGo(ne.x, ne.z);
      if (toE) addGo(toE, `toward enemy Seat ${ne.id} (${ne.kit})`);
    }

    // Cardinal & diagonal max-reach moves so agent can dodge/flank cleanly
    const dirs: Array<[number, number, string]> = [
      [1, 0, 'full East'],
      [-1, 0, 'full West'],
      [0, -1, 'full North'],
      [0, 1, 'full South'],
      [1, -1, 'NE'],
      [1, 1, 'SE'],
      [-1, -1, 'NW'],
      [-1, 1, 'SW'],
    ];
    for (const [dx, dz, dirName] of dirs) {
      if (pickedGo.size >= 14) break;
      let best: Extract<SeatCommand, { op: 'go' }> | null = null;
      let bestScore = -1e9;
      for (const o of goOpts) {
        const sc = (o.x - me.x) * dx * 2 + (o.z - me.z) * dz * 2 - Math.abs((o.x - me.x) * dz - (o.z - me.z) * dx) * 0.25;
        if (sc > bestScore && sc > 0) {
          bestScore = sc;
          best = o;
        }
      }
      if (best) addGo(best, dirName);
    }

    for (const entry of pickedGo.values()) {
      const d = manhattan(me.x, me.z, entry.cmd.x, entry.cmd.z);
      push(entry.cmd, `GO (${entry.cmd.x},${entry.cmd.z}) [${d}t: ${entry.reasons.slice(0, 2).join('; ')}]`);
    }
  }

  // 6. Always include `wait` (and 1 `look` if no `go` moves exist)
  const waitOpt = obs.options.find((o) => o.op === 'wait') ?? { op: 'wait' as const };
  push(waitOpt, 'WAIT (hold position)');

  if (goOpts.length === 0) {
    for (const o of obs.options) {
      if (o.op === 'look') {
        push(o, `LOOK ${o.dir}`);
      }
    }
  }

  return menu;
}

// ---------------------------------------------------------------------------
// Prompt Builders (Compact, First-Person, Zero-Leak)
// ---------------------------------------------------------------------------

function buildHuddlePrompt(
  state: MatchState,
  seatId: number,
  phase: 'kickoff' | 'halftime'
): string {
  const p = state.players[seatId]!;
  const obs = observeSeat(state, seatId);
  const teamName = teamNameOf(p.team);
  const roster = state.players
    .filter((pl) => pl.team === p.team)
    .map((pl) => `Seat ${pl.id}: ${pl.kit} at (${pl.x},${pl.z})${pl.id === seatId ? ' [YOU]' : ''}`)
    .join('\n');

  const isHalf2 = phase === 'halftime';
  return [
    `=== ${isHalf2 ? 'HALFTIME' : 'KICKOFF'} TEAM HUDDLE (PRE-MOVE COORDINATION) ===`,
    `You are Seat ${seatId} on Team ${teamName} (Side ${obs.side}).`,
    `Your kit: ${describeKit(p.kit)}`,
    `Map: BROKEN RIVER (48x24) | Turn ${obs.beat}/30 (${isHalf2 ? 'Half 2 — SIDES JUST SWAPPED!' : 'Half 1'}) | Score: Ember ${obs.score[0]} - Tide ${obs.score[1]}`,
    `Own pedestal: (${obs.home[0]},${obs.home[1]}) | Enemy pedestal: (${obs.enemyHome[0]},${obs.enemyHome[1]})`,
    `River chasm at x=22..25 starts with ZERO complete bridges! 4 half-built, 100%-destructible crossings:`,
    `  - Center-North z=11: missing 1 plank at (24,11) [planks at 22,23,25]`,
    `  - Center-South z=12: missing 1 plank at (23,12) [planks at 22,24,25]`,
    `  - North Flank z=5: missing 2 planks at (23,5),(24,5)`,
    `  - South Flank z=18: missing 2 planks at (23,18),(24,18)`,
    `Engineers regen +1 plank every 5 beats & +1 demo every 8 beats!`,
    '',
    `Your ${teamName} Squad Roster:`,
    roster,
    '',
    `Announce ONE sharp, concrete role/lane commitment to your teammates right before Turn ${obs.beat} moves happen (e.g. which bridge you will build/defend/raid/smoke/relay, or who will guard pedestal).`,
    'Respond ONLY with JSON matching { "announcement": string, "plan": string }. Do NOT run any tools.',
  ].join('\n');
}

function buildSeatTurnPrompt(
  obs: SeatObservation,
  menu: CuratedOption[],
  teamRadio: TeamRadioEntry[],
  privateMem: string,
  totalBeats: number
): string {
  const me = obs.self;
  const teamName = teamNameOf(obs.team);
  const halfLabel = obs.period === 1 ? 'Half 1 (beats 0..14)' : 'Half 2 (beats 15..29)';

  const allies = obs.players
    .filter((p) => p.team === obs.team && p.id !== me.id)
    .map((p) => `Seat ${p.id}(${p.kit})@(${p.x},${p.z})${p.carrying !== null ? '[CARRYING!]' : ''}${p.slowed ? '[SLOWED]' : ''}`);
  const enemies = obs.players
    .filter((p) => p.team !== obs.team)
    .map((p) => `Seat ${p.id}(${p.kit})@(${p.x},${p.z})${p.carrying !== null ? '[CARRYING!]' : ''}${p.slowed ? '[SLOWED]' : ''}`);
  const flags = obs.flags.map((f) => {
    const owner = f.team === obs.team ? 'OWN' : 'ENEMY';
    const st = f.carrier !== null ? `held by Seat ${f.carrier}` : f.airborne ? 'IN FLIGHT' : 'LOOSE/PEDESTAL';
    return `${owner} flag@(${f.x},${f.z}) [${st}]`;
  });
  const beacons = obs.beacons.map(
    (b) => `${b.team === obs.team ? 'OWN' : 'ENEMY'} beacon@(${b.x},${b.z}) hp=${b.hp}`
  );
  const smokes = obs.smokes.map((s) => `smoke@(${s.x},${s.z}) exp=${s.expiresTick}`);

  // Explicitly timestamped team radio inbox (live huddle + last 2 beats)
  const relevantRadio = teamRadio
    .filter((m) => (m.huddle && m.beatSent === obs.beat) || (!m.huddle && m.beatSent >= obs.beat - 2 && m.beatSent < obs.beat))
    .slice(-12);
  const radioText =
    relevantRadio.length > 0
      ? relevantRadio
          .map((m) => {
            if (m.huddle) {
              const label = m.huddle === 'kickoff' ? 'Kickoff Huddle — LIVE' : 'Halftime Huddle — LIVE';
              return `  [${label}] Seat ${m.seatId} (${m.kit}): "${m.text}"`;
            }
            const age = obs.beat - m.beatSent;
            return `  [Sent Turn ${m.beatSent} (${age}s ago) · Current Turn ${obs.beat}] Seat ${m.seatId} (${m.kit}): "${m.text}"`;
          })
          .join('\n')
      : '  (no recent team radio)';

  const menuText = menu.map((m) => `  [${m.index}] ${m.label}`).join('\n');

  const invParts: string[] = [`planks=${me.planks}`];
  if (me.kit === 'engineer') invParts.push(`demos=${me.demos}`, `beacons=${me.beacons}`, `smokes=${me.smokes}`);
  if (me.kit === 'interceptor') invParts.push(`bolaCD=${me.bolaCooldown}`, `tagCD=${me.tagCooldown}`);
  if (me.slowedTicks > 0) invParts.push(`SLOWED(${me.slowedTicks})`);
  if (me.wait > 0) invParts.push(`RESPAWNING(wait=${me.wait})`);

  return [
    `You are Seat ${me.id} (${teamName}, Side ${obs.side}) — ${describeKit(me.kit)}.`,
    `Clock: Turn ${obs.beat}/${totalBeats} (${halfLabel}) | Score: Ember ${obs.score[0]} - Tide ${obs.score[1]}`,
    `Own pedestal: (${obs.home[0]},${obs.home[1]}) | Enemy pedestal: (${obs.enemyHome[0]},${obs.enemyHome[1]}) | Own half: ${obs.side === 0 ? 'x<24' : 'x>=24'}`,
    `Broken River reminders: x=22..25 chasm has 4 crossings (z=11 gap@(24,11), z=12 gap@(23,12), z=5 gaps@(23,5)(24,5), z=18 gaps@(23,18)(24,18)); ALL bridges are destructible; Engineers regen planks/demos.`,
    '',
    `YOUR STATE: pos=(${me.x},${me.z}) facing=${me.facing} carrying=${me.carrying !== null ? `${teamNameOf(me.carrying)} flag!` : 'none'} | ${invParts.join(', ')}`,
    `VISIBLE RIVER: ${summarizeVisibleRiver(obs)}`,
    `VISIBLE ALLIES: ${allies.length > 0 ? allies.join(', ') : 'none in sight'}`,
    `VISIBLE ENEMIES: ${enemies.length > 0 ? enemies.join(', ') : 'none in sight'}`,
    `VISIBLE FLAGS: ${flags.length > 0 ? flags.join('; ') : 'none in sight'}`,
    ...(beacons.length > 0 ? [`VISIBLE BEACONS: ${beacons.join(', ')}`] : []),
    ...(smokes.length > 0 ? [`VISIBLE SMOKES: ${smokes.join(', ')}`] : []),
    '',
    `TEAM RADIO INBOX:`,
    radioText,
    '',
    `YOUR PRIVATE MEMORY: ${privateMem || '(empty)'}`,
    '',
    `LEGAL ACTIONS (choose ONE exact integer optionIndex):`,
    menuText,
    '',
    `Pick the smartest tactical action for your kit and team! Coordinate actively over team radio (call out bridges you build/demo, enemies spotted, smoke timing, relay throws, or intercepts).`,
    'Respond ONLY with JSON { "optionIndex": integer, "message": string, "memory": string }. Do NOT run any tools.',
  ].join('\n');
}

function chooseSafeFallback(obs: SeatObservation, menu: CuratedOption[]): { index: number; cmd: SeatCommand } {
  const me = obs.self;
  if (me.wait > 0) {
    const wi = menu.find((m) => m.cmd.op === 'wait');
    return wi ? { index: wi.index, cmd: wi.cmd } : { index: 0, cmd: { op: 'wait' } };
  }
  const tagOpt = menu.find((m) => m.cmd.op === 'tag');
  if (tagOpt) return { index: tagOpt.index, cmd: tagOpt.cmd };
  const target = me.carrying !== null ? obs.home : obs.enemyHome;
  let bestGo: CuratedOption | null = null;
  let bestD = 1e9;
  for (const m of menu) {
    if (m.cmd.op === 'go') {
      const d = manhattan(m.cmd.x, m.cmd.z, target[0], target[1]);
      if (d < bestD) {
        bestD = d;
        bestGo = m;
      }
    }
  }
  if (bestGo) return { index: bestGo.index, cmd: bestGo.cmd };
  const wi = menu.find((m) => m.cmd.op === 'wait');
  return wi ? { index: wi.index, cmd: wi.cmd } : { index: 0, cmd: { op: 'wait' } };
}

// ---------------------------------------------------------------------------
// Core 12-Independent-LLM-Agent Match Runner
// ---------------------------------------------------------------------------

export async function runLive12AgentsMatch(
  options: Live12MatchOptions = {}
): Promise<Live12ReplayRecord> {
  const wallStart = Date.now();
  const seed = options.seed ?? 101;
  const halfTicks = options.halfTicks ?? 300;
  const limit = options.limit ?? 600;
  const totalBeats = limit / 20;
  const model = options.model ?? 'gpt-6-luna';
  const reasoningEffort: ReasoningEffort = options.reasoningEffort ?? 'low';
  const timeoutMs = options.timeoutMs ?? 45_000;
  const maxRetries = options.maxRetries ?? 1;
  const concurrency = options.concurrency ?? 5;
  const verbose = options.verbose !== false;

  const log = (msg: string): void => {
    if (verbose) console.log(`[Live12 seed=${seed} broken_river] ${msg}`);
  };

  const client = new CodexJsonClient({
    model,
    reasoningEffort,
    timeoutMs,
    maxRetries,
  });

  const state = createMatch(seed, {
    family: 'broken_river',
    halfTicks,
    limit,
    kits: MATCH_KITS,
  });
  const initialConfig = structuredClone(state.config);
  const initialTiles = state.tiles.map((t) => ({ ...t }));
  const frames: ReplayFrame[] = [];
  let prevTiles = state.tiles.map((t) => ({ ...t }));

  const seatMemories: string[] = Array.from({ length: 12 }, () => '');
  const teamRadioHistory: [TeamRadioEntry[], TeamRadioEntry[]] = [[], []];
  const huddleEvents: HuddleMessage[] = [];
  const coachEvents: CoachEvent[] = [];
  const turnReceipts: SeatTurnReceipt[] = [];

  let totalUsage = emptyUsage();
  let totalLatencyMs = 0;
  let huddleCalls = 0;
  let beatCalls = 0;
  let fallbacks = 0;
  let invariantBeatsChecked = 0;
  let invariantViolations = 0;
  let zeroLeakChecksPassed = 0;

  // Pre-move Team Huddle helper (runs all 12 agents via bounded concurrency pool!)
  const runTeamHuddle = async (phase: 'kickoff' | 'halftime'): Promise<void> => {
    const hBeat = state.turn;
    log(`=== ${phase.toUpperCase()} TEAM HUDDLE (Beat ${hBeat}, 12 ${model} calls @ concurrency=${concurrency}) ===`);
    const seatIds = Array.from({ length: 12 }, (_, i) => i);
    const results = await runWithConcurrency(seatIds, concurrency, async (seatId) => {
      const p = state.players[seatId]!;
      const prompt = buildHuddlePrompt(state, seatId, phase);
      const res = await client.callStructured<{ announcement: string; plan: string }>({
        prompt,
        jsonSchema: HUDDLE_SCHEMA,
        validate: (parsed) => {
          if (!parsed || typeof parsed !== 'object') {
            return { ok: false, error: 'Must be JSON object' };
          }
          const o = parsed as Record<string, unknown>;
          if (typeof o.announcement !== 'string' || !o.announcement.trim()) {
            return { ok: false, error: 'announcement must be non-empty string' };
          }
          return {
            ok: true,
            value: {
              announcement: o.announcement.trim().slice(0, 140),
              plan: typeof o.plan === 'string' ? o.plan.trim().slice(0, 220) : '',
            },
          };
        },
      });
      huddleCalls++;
      totalUsage = addUsage(totalUsage, res.usage);
      totalLatencyMs += res.latencyMs;

      const isFb = !res.ok || !res.value;
      if (isFb) fallbacks++;

      const announcement =
        res.ok && res.value
          ? res.value.announcement
          : `Seat ${seatId} (${p.kit}) ready on ${teamNameOf(p.team)}!`;
      const plan = res.ok && res.value ? res.value.plan : announcement;
      seatMemories[seatId] = plan;

      const hm: HuddleMessage = {
        phase,
        beat: hBeat,
        team: p.team,
        teamName: teamNameOf(p.team),
        seatId,
        kit: p.kit,
        announcement,
        plan,
        latencyMs: res.latencyMs,
        usage: res.usage,
        fallback: isFb,
      };
      return hm;
    });

    results.sort((a, b) => a.seatId - b.seatId);
    for (const hm of results) {
      huddleEvents.push(hm);
      teamRadioHistory[hm.team].push({
        beatSent: hBeat,
        seatId: hm.seatId,
        kit: hm.kit,
        text: hm.announcement,
        huddle: phase,
      });
      log(`  [${phase} ${hm.teamName} S${hm.seatId}/${hm.kit}] "${hm.announcement}" (${hm.latencyMs}ms)`);
    }

    // Also mirror huddle summaries into coachEvents so ctf-viewer displays both squads' plans!
    for (const tId of [0, 1] as const) {
      const squad = results.filter((r) => r.team === tId);
      const tKits = [...state.config.kits[tId]];
      const hHash = fnv1a64Hex(`${phase}-team-${tId}-${hBeat}`);
      coachEvents.push({
        index: coachEvents.length + 1,
        team: tId,
        beat: hBeat,
        tick: state.tick,
        period: state.period,
        trigger: phase,
        coachId: `huddle_6x_${model.replace(/[^a-z0-9]+/gi, '_')}`,
        directive: `${teamNameOf(tId)} ${phase === 'kickoff' ? 'Kickoff' : 'Halftime'} 6-Agent Huddle: ${squad
          .slice(0, 3)
          .map((s) => `S${s.seatId}: ${s.announcement}`)
          .join(' | ')}`.slice(0, 280),
        rationale: squad.map((s) => `S${s.seatId}(${s.kit}): "${s.announcement}"`).join('\n'),
        kitsBefore: tKits,
        kitsAfter: tKits,
        kitsChanged: false,
        patchAttempted: false,
        patchApplied: false,
        rolledBack: false,
        rollbackReason: null,
        codeHashBefore: hHash,
        codeHashAfter: hHash,
        codeDiff: null,
      });
    }
  };

  // Run Kickoff Huddle right before Beat 0
  await runTeamHuddle('kickoff');

  // -------------------------------------------------------------------------
  // Main 30-Beat Loop (12 independent parallel gpt-6-luna brains per beat!)
  // -------------------------------------------------------------------------
  while (!state.done) {
    const beatIdx = state.turn;
    const beatStart = Date.now();
    const eventStart = state.events.length;

    // Build & zero-leak audit SeatObservation for all 12 seats
    const seatViews: Array<{ obs: SeatObservation; menu: CuratedOption[] }> = [];
    for (let seatId = 0; seatId < 12; seatId++) {
      const obs = observeSeat(state, seatId);
      assertZeroLeakObservation(state, seatId, obs);
      zeroLeakChecksPassed++;
      const menu = curateActionMenu(obs);
      seatViews.push({ obs, menu });
    }

    // Launch all 12 independent LLM brain calls via bounded concurrency pool!
    const beatResults = await runWithConcurrency(
      seatViews,
      concurrency,
      async ({ obs, menu }, seatId) => {
        const prompt = buildSeatTurnPrompt(
          obs,
          menu,
          teamRadioHistory[obs.team],
          seatMemories[seatId] ?? '',
          totalBeats
        );
        const res = await client.callStructured<{
          optionIndex: number;
          message: string;
          memory: string;
        }>({
          prompt,
          jsonSchema: TURN_SCHEMA,
          validate: (parsed) => {
            if (!parsed || typeof parsed !== 'object') {
              return { ok: false, error: 'Output must be JSON object' };
            }
            const o = parsed as Record<string, unknown>;
            const idx = o.optionIndex;
            if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= menu.length) {
              return {
                ok: false,
                error: `optionIndex must be an integer between 0 and ${menu.length - 1}, got ${String(idx)}`,
              };
            }
            return {
              ok: true,
              value: {
                optionIndex: idx,
                message: typeof o.message === 'string' ? o.message.trim().slice(0, 140) : '',
                memory: typeof o.memory === 'string' ? o.memory.trim().slice(0, 220) : '',
              },
            };
          },
        });

        beatCalls++;
        totalUsage = addUsage(totalUsage, res.usage);
        totalLatencyMs += res.latencyMs;

        let chosenIndex: number;
        let cmd: SeatCommand;
        let message: string;
        let memory: string;
        let isFallback = false;

        if (res.ok && res.value && menu[res.value.optionIndex]) {
          chosenIndex = res.value.optionIndex;
          cmd = menu[chosenIndex]!.cmd;
          message = res.value.message;
          memory = res.value.memory;
        } else {
          isFallback = true;
          fallbacks++;
          const fb = chooseSafeFallback(obs, menu);
          chosenIndex = fb.index;
          cmd = fb.cmd;
          message = '';
          memory = seatMemories[seatId] ?? '';
        }

        if (memory) seatMemories[seatId] = memory;

        const receipt: SeatTurnReceipt = {
          beat: beatIdx,
          period: obs.period,
          seatId,
          team: obs.team,
          kit: obs.self.kit,
          pos: [obs.self.x, obs.self.z],
          command: cmd,
          message,
          memory,
          menuSize: menu.length,
          chosenIndex,
          latencyMs: res.latencyMs,
          attempts: res.attempts,
          ok: res.ok,
          fallback: isFallback,
          error: res.error ?? null,
          usage: res.usage,
        };
        return receipt;
      }
    );

    const allOrders: SeatDecision[] = beatResults.map((r) =>
      r.message ? { command: r.command, message: r.message } : { command: r.command }
    );

    for (const r of beatResults) {
      turnReceipts.push(r);
      if (r.message) {
        teamRadioHistory[r.team].push({
          beatSent: beatIdx,
          seatId: r.seatId,
          kit: r.kit,
          text: r.message,
        });
      }
    }

    stepBeat(state, allOrders);

    // Check engine invariants on every beat!
    const inv = checkInvariants(state);
    invariantBeatsChecked++;
    if (!inv.ok) {
      invariantViolations += inv.violations.length;
      log(`INVARIANT VIOLATION at beat ${beatIdx}: ${inv.violations.join('; ')}`);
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
    const beatEvents = state.events.slice(eventStart).map((e) => ({ ...e }));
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
      events: beatEvents,
      stateHash: stateHash(state),
    };
    frames.push(frame);
    prevTiles = state.tiles.map((t) => ({ ...t }));

    const notable = beatEvents
      .filter((e) => !['respawn'].includes(e.type))
      .map((e) => `${e.type}${e.actor !== undefined ? `(S${e.actor})` : ''}${e.x !== undefined ? `@(${e.x},${e.z})` : ''}`)
      .join(', ');
    const fbBeat = beatResults.filter((r) => r.fallback).length;
    log(
      `Beat ${String(beatIdx).padStart(2, ' ')}/${totalBeats} [P${frame.period}] Score ${state.score[0]}-${state.score[1]} | ` +
        `${((Date.now() - beatStart) / 1000).toFixed(1)}s${fbBeat > 0 ? ` fb=${fbBeat}` : ''}` +
        `${notable ? ` | ${notable}` : ''}`
    );

    // Save incremental checkpoint every 5 beats
    if (options.checkpointDir && (beatIdx % 5 === 4 || state.done)) {
      await mkdir(options.checkpointDir, { recursive: true });
      const cpPath = resolve(options.checkpointDir, `beat-${String(beatIdx).padStart(2, '0')}.json`);
      await writeFile(
        cpPath,
        JSON.stringify({
          seed,
          beatCompleted: beatIdx,
          score: state.score,
          telemetry: state.telemetry,
          fallbacks,
          totalCalls: huddleCalls + beatCalls,
          usage: totalUsage,
          framesCount: frames.length,
        }),
        'utf-8'
      );
    }

    // Halftime Huddle immediately after the beat that transitions to Period 2 (Beat 15)!
    if (state.period === 2 && state.tick === state.config.halfTicks && !state.done) {
      await runTeamHuddle('halftime');
    }
  }

  // -------------------------------------------------------------------------
  // Independent Deterministic Replay Verification
  // -------------------------------------------------------------------------
  const verifyState = createMatch(seed, initialConfig);
  let replayHashMismatches = 0;
  let replayInvViolations = 0;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]!;
    stepBeat(verifyState, f.orders);
    const inv = checkInvariants(verifyState);
    if (!inv.ok) replayInvViolations += inv.violations.length;
    if (stateHash(verifyState) !== f.stateHash) replayHashMismatches++;
  }
  const deterministicReplayVerified =
    replayHashMismatches === 0 &&
    replayInvViolations === 0 &&
    stateHash(verifyState) === stateHash(state);

  const wallClockMs = Date.now() - wallStart;
  const totalCalls = huddleCalls + beatCalls;
  const winner: TeamId | 'draw' =
    state.score[0] > state.score[1] ? 0 : state.score[1] > state.score[0] ? 1 : 'draw';

  const emberHash = fnv1a64Hex(`live12-ember-${model}-${seed}`);
  const tideHash = fnv1a64Hex(`live12-tide-${model}-${seed}`);

  const replay: Live12ReplayRecord = {
    version: 'ctf.v2',
    label: `12 Live LLM Agents (${model}) · Broken River #${seed}`,
    seed: state.seed,
    family: initialConfig.family,
    config: structuredClone(initialConfig),
    initialTiles,
    controllerHashes: [emberHash, tideHash],
    finalScore: [state.score[0], state.score[1]],
    winner,
    finalHash: stateHash(state),
    telemetry: structuredClone(state.telemetry),
    frames,
    coach: {
      mode: `12 Live ${model} Agents (6v6 Decentralized Radio + Team Huddles)`,
      emberCoach: `6x_${model}_agents`,
      tideCoach: `6x_${model}_agents`,
      kickoffDraft: {
        ember: [...MATCH_KITS[0]],
        tide: [...MATCH_KITS[1]],
      },
    },
    coachEvents,
    coachSummary: {
      coachedTeam: 0,
      coachId: `live_12_${model.replace(/[^a-z0-9]+/gi, '_')}`,
      mode: 'live_12_agents',
      interventions: coachEvents.length,
      patchesApplied: 0,
      rollbacks: 0,
      kitSwaps: 0,
    },
    huddleEvents,
    llmTotals: {
      model,
      reasoningEffort,
      totalCalls,
      huddleCalls,
      beatCalls,
      fallbacks,
      totalLatencyMs,
      wallClockMs,
      avgLatencyMs: totalCalls > 0 ? Math.round(totalLatencyMs / totalCalls) : 0,
      usage: totalUsage,
    },
    invariantChecks: {
      beatsChecked: invariantBeatsChecked,
      violations: invariantViolations,
      zeroLeakChecksPassed,
      deterministicReplayVerified,
    },
  };

  if (options.outReplayPath) {
    await mkdir(dirname(options.outReplayPath), { recursive: true });
    await writeFile(options.outReplayPath, JSON.stringify(replay), 'utf-8');
    log(`Saved full replay to ${options.outReplayPath}`);
  }

  if (options.outSummaryPath) {
    // Extract rich timeline of bridges built/demoed, goals, steals, throws, smokes, beacons, bolas, tags
    const bridgeActions: Array<{
      beat: number;
      period: 1 | 2;
      type: 'place' | 'demo';
      team: 'Ember' | 'Tide';
      seatId: number;
      x: number;
      z: number;
    }> = [];
    const keyEvents: Array<{
      beat: number;
      period: 1 | 2;
      type: string;
      team?: 'Ember' | 'Tide';
      actor?: number;
      target?: number;
      x?: number;
      z?: number;
      result?: string;
    }> = [];

    for (const f of frames) {
      for (const ev of f.events) {
        if ((ev.type === 'place' || ev.type === 'demo') && ev.x !== undefined && ev.z !== undefined) {
          bridgeActions.push({
            beat: f.beat,
            period: f.period,
            type: ev.type,
            team: ev.team === 0 ? 'Ember' : 'Tide',
            seatId: ev.actor ?? -1,
            x: ev.x,
            z: ev.z,
          });
        }
        if (
          [
            'capture',
            'steal',
            'return',
            'tag',
            'bola',
            'smoke',
            'beacon_place',
            'beacon_smash',
            'throw',
            'catch',
            'intercept',
            'pass',
            'place',
            'demo',
            'dig',
          ].includes(ev.type)
        ) {
          keyEvents.push({
            beat: f.beat,
            period: f.period,
            type: ev.type,
            ...(ev.team !== undefined ? { team: ev.team === 0 ? 'Ember' : 'Tide' } : {}),
            ...(ev.actor !== undefined ? { actor: ev.actor } : {}),
            ...(ev.target !== undefined ? { target: ev.target } : {}),
            ...(ev.x !== undefined ? { x: ev.x } : {}),
            ...(ev.z !== undefined ? { z: ev.z } : {}),
            ...(ev.result ? { result: ev.result } : {}),
          });
        }
      }
    }

    // Build chronological radio transcripts for both teams
    const radioTranscript = {
      ember: teamRadioHistory[0].map((m) => ({
        beat: m.beatSent,
        seatId: m.seatId,
        kit: m.kit,
        ...(m.huddle ? { huddle: m.huddle } : {}),
        text: m.text,
      })),
      tide: teamRadioHistory[1].map((m) => ({
        beat: m.beatSent,
        seatId: m.seatId,
        kit: m.kit,
        ...(m.huddle ? { huddle: m.huddle } : {}),
        text: m.text,
      })),
    };

    const perSeatStats = Array.from({ length: 12 }, (_, seatId) => {
      const seatRecs = turnReceipts.filter((r) => r.seatId === seatId);
      const opCounts: Record<string, number> = {};
      for (const r of seatRecs) {
        opCounts[r.command.op] = (opCounts[r.command.op] ?? 0) + 1;
      }
      return {
        seatId,
        team: seatId < 6 ? 'Ember' : 'Tide',
        kit: MATCH_KITS[seatId < 6 ? 0 : 1][seatId % 6],
        turns: seatRecs.length,
        fallbacks: seatRecs.filter((r) => r.fallback).length,
        radioSent: seatRecs.filter((r) => r.message.length > 0).length,
        avgLatencyMs:
          seatRecs.length > 0
            ? Math.round(seatRecs.reduce((s, r) => s + r.latencyMs, 0) / seatRecs.length)
            : 0,
        opCounts,
      };
    });

    const summaryDoc = {
      label: replay.label,
      seed: replay.seed,
      family: replay.family,
      beats: frames.length,
      finalScore: { ember: replay.finalScore[0], tide: replay.finalScore[1] },
      winner: replay.winner === 0 ? 'Ember' : replay.winner === 1 ? 'Tide' : 'Draw',
      finalHash: replay.finalHash,
      invariantChecks: replay.invariantChecks,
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
      huddles: huddleEvents,
      bridgeActions,
      keyEvents,
      perSeatStats,
      radioTranscript,
      llmTotals: replay.llmTotals,
    };

    await mkdir(dirname(options.outSummaryPath), { recursive: true });
    await writeFile(options.outSummaryPath, JSON.stringify(summaryDoc, null, 2), 'utf-8');
    log(`Saved match summary to ${options.outSummaryPath}`);
  }

  log(
    `FINISHED! Score Ember ${replay.finalScore[0]} - ${replay.finalScore[1]} Tide | ` +
      `calls=${totalCalls} (huddles=${huddleCalls}, beats=${beatCalls}, fallbacks=${fallbacks}) | ` +
      `planks=[${replay.telemetry.planksPlaced[0]},${replay.telemetry.planksPlaced[1]}] ` +
      `demos=[${replay.telemetry.planksDemoed[0]},${replay.telemetry.planksDemoed[1]}] ` +
      `smokes=[${replay.telemetry.smokesThrown[0]},${replay.telemetry.smokesThrown[1]}] ` +
      `bolas=[${replay.telemetry.bolasLanded[0]},${replay.telemetry.bolasLanded[1]}] ` +
      `tags=[${replay.telemetry.tagsLanded[0]},${replay.telemetry.tagsLanded[1]}] ` +
      `steals=[${replay.telemetry.steals[0]},${replay.telemetry.steals[1]}] | ` +
      `invariants=${invariantViolations === 0 && deterministicReplayVerified ? 'PASS' : 'FAIL'} | ` +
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

  const seed = Number(getArg('--seed') ?? 101);
  const halfTicks = Number(getArg('--half-ticks') ?? 300);
  const limit = Number(getArg('--limit') ?? 600);
  const model = getArg('--model') ?? 'gpt-6-luna';
  const effort = (getArg('--effort') ?? 'low') as ReasoningEffort;
  const concurrency = Number(getArg('--concurrency') ?? 5);
  const baseDir = resolve(dirname(__filename), '../llm-runs');
  const outReplayPath = getArg('--out') ?? resolve(baseDir, 'live-12-llm-broken-river.json');
  const outSummaryPath = getArg('--summary') ?? resolve(baseDir, 'live-12-llm-summary.json');
  const checkpointDir = getArg('--checkpoints') ?? resolve(baseDir, 'live12-checkpoints');

  runLive12AgentsMatch({
    seed,
    halfTicks,
    limit,
    model,
    reasoningEffort: effort,
    concurrency,
    outReplayPath,
    outSummaryPath,
    checkpointDir,
    verbose: true,
  }).catch((err) => {
    console.error('Live 12-agent match failed:', err);
    process.exit(1);
  });
}
