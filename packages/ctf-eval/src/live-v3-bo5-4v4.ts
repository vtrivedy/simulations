import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TEAM_KITS_4V4,
  POWERUP_SPAWN_BEAT,
  assertZeroLeakObservation,
  checkInvariants,
  computeFlagProgressTiebreak,
  createMatch,
  createRoundFromPrevious,
  fnv1a64Hex,
  manhattan,
  observeSeat,
  stateHash,
  stepBeat,
  tileIndex,
  type CommandOp,
  type KitId,
  type MatchState,
  type ReplayFrame,
  type ReplayRecord,
  type SeatCommand,
  type SeatDecision,
  type SeatObservation,
  type TeamId,
  type VerbTelemetry,
} from '../../ctf-engine/src/index.ts';
import type { CoachEvent } from './live-coach.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ApiUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export interface ModelCallResult<T> {
  ok: boolean;
  value: T | null;
  model: string;
  provider: 'openai' | 'anthropic';
  latencyMs: number;
  attempts: number;
  usage: ApiUsage;
  error: string | null;
}

export interface PlanArrow {
  seatId: number;
  kit?: KitId;
  label?: string;
  points: Array<[number, number]>;
}

export interface RoundPlan {
  beat: number;
  round: number;
  team: TeamId;
  arrows: PlanArrow[];
}

export interface LockerRoomEntry {
  round: number;
  globalBeat: number;
  team: TeamId;
  teamName: 'Ember' | 'Tide';
  model: string;
  seatId: number;
  callsign: string;
  kit: KitId;
  lane: 'north' | 'center' | 'south' | 'defend';
  target: [number, number];
  message: string;
  latencyMs: number;
  attempts: number;
  fallback: boolean;
  usage: ApiUsage;
}

export interface RoundSummary {
  round: number;
  startGlobalBeat: number;
  endGlobalBeat: number;
  beatsPlayed: number;
  emberSide: TeamId;
  tideSide: TeamId;
  relicCoord: [number, number];
  relicClaimedBy: { team: 'Ember' | 'Tide'; callsign: string; beat: number } | null;
  winner: 'Ember' | 'Tide';
  winnerTeamId: TeamId;
  winMethod: 'capture' | 'flag_progress' | 'tiebreak';
  scorerCallsign: string | null;
  tiebreakDistances: { emberBestDist: number; tideBestDist: number };
  seriesScoreAfter: [number, number];
  shieldBreaks: [number, number];
  kos: [number, number];
  steals: [number, number];
  planksPlaced: [number, number];
  planksDemoed: [number, number];
  smokesThrown: [number, number];
  bolasLanded: [number, number];
  throwsLaunched: [number, number];
  bridgesEndOfRound: string;
}

export interface TeamModelMetrics {
  team: TeamId;
  teamName: 'Ember' | 'Tide';
  model: string;
  provider: 'openai' | 'anthropic';
  totalCalls: number;
  huddleCalls: number;
  beatCalls: number;
  retries: number;
  fallbacks: number;
  totalLatencyMs: number;
  avgLatencyMs: number;
  usage: ApiUsage;
}

export interface Bo5ReplayFrame extends ReplayFrame {
  round: number;
  seriesScore: [number, number];
}

export interface LiveBo5ReplayRecord extends ReplayRecord {
  label: string;
  teamModels: [string, string];
  seriesScore: [number, number];
  meta: {
    teamModels: [string, string];
    format: '4v4-bo5';
    bestOf: 5;
    totalRounds: number;
  };
  roundPlans: RoundPlan[];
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
    mode: 'live_4v4_bo5';
    interventions: number;
    patchesApplied: number;
    rollbacks: number;
    kitSwaps: number;
  };
  lockerRoomEvents: LockerRoomEntry[];
  rounds: RoundSummary[];
  llmTotals: {
    totalCalls: number;
    fallbacks: number;
    wallClockMs: number;
    teams: [TeamModelMetrics, TeamModelMetrics];
  };
  invariantChecks: {
    beatsChecked: number;
    violations: number;
    zeroLeakChecksPassed: number;
  };
}

export interface LiveBo5Options {
  seed?: number;
  emberModel?: string;
  tideModel?: string;
  timeoutMs?: number;
  outReplayPath?: string;
  outSummaryPath?: string;
  verbose?: boolean;
}

interface TeamRadioEntry {
  roundBeat: number;
  globalBeat: number;
  seatId: number;
  callsign: string;
  kit: KitId;
  text: string;
  isHuddle?: boolean;
}

interface CuratedOption {
  index: number;
  cmd: SeatCommand;
  label: string;
}

// ---------------------------------------------------------------------------
// Constants & Schemas
// ---------------------------------------------------------------------------

const EMBER_MODEL_DEFAULT = 'gpt-6-luna';
const TIDE_MODEL_DEFAULT = 'claude-haiku-4-5';
const ROUND_LIMIT_TICKS = 400; // 20 beats per round
const ROUND_MAX_BEATS = 20;

const HUDDLE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['message', 'lane', 'target'],
  properties: {
    message: {
      type: 'string',
      description: 'Crisp 1-sentence tactical plan for teammates (<= 110 chars).',
    },
    lane: {
      type: 'string',
      enum: ['north', 'center', 'south', 'defend'],
      description: 'Primary lane assignment for this round.',
    },
    target: {
      type: 'array',
      minItems: 2,
      maxItems: 2,
      items: { type: 'integer' },
      description: 'Key target coordinate [x, z] (x in 0..47, z in 0..23) for your Chalkboard arrow.',
    },
  },
};

const TURN_JSON_SCHEMA: Record<string, unknown> = {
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
      description: 'Short tactical English radio callout to teammates (<= 110 chars).',
    },
    memory: {
      type: 'string',
      description: 'Short private note for next beat (<= 200 chars).',
    },
  },
};

const SYSTEM_PROMPT =
  'You are an autonomous 4v4 esports Capture-the-Flag squad agent in Banner Run v3 (Best-of-5). Respond ONLY with one valid JSON object matching the exact schema. No markdown fences, no prose outside JSON.';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function emptyUsage(): ApiUsage {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
}

function addUsage(a: ApiUsage, b: ApiUsage): ApiUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningOutputTokens: a.reasoningOutputTokens + b.reasoningOutputTokens,
  };
}

function createEmptyTelemetry(): VerbTelemetry {
  const ops: CommandOp[] = [
    'wait',
    'look',
    'go',
    'tag',
    'pass',
    'throw',
    'place',
    'demo',
    'dig',
    'beacon',
    'smoke',
    'bola',
  ];
  const commands = {} as Record<CommandOp, [number, number]>;
  for (const op of ops) commands[op] = [0, 0];
  return {
    commands,
    tagsLanded: [0, 0],
    steals: [0, 0],
    captures: [0, 0],
    returns: [0, 0],
    drops: [0, 0],
    handoffs: [0, 0],
    throwsLaunched: [0, 0],
    throwsCaught: [0, 0],
    throwsIntercepted: [0, 0],
    beaconsPlaced: [0, 0],
    beaconsSmashed: [0, 0],
    smokesThrown: [0, 0],
    bolasLanded: [0, 0],
    planksPlaced: [0, 0],
    planksDemoed: [0, 0],
    dirtDug: [0, 0],
    radioSent: [0, 0],
    faults: [0, 0],
    illegalCommands: [0, 0],
  };
}

function mergeTelemetry(acc: VerbTelemetry, add: VerbTelemetry): void {
  for (const op of Object.keys(acc.commands) as CommandOp[]) {
    acc.commands[op][0] += add.commands[op]?.[0] ?? 0;
    acc.commands[op][1] += add.commands[op]?.[1] ?? 0;
  }
  const pairKeys: Array<Exclude<keyof VerbTelemetry, 'commands'>> = [
    'tagsLanded',
    'steals',
    'captures',
    'returns',
    'drops',
    'handoffs',
    'throwsLaunched',
    'throwsCaught',
    'throwsIntercepted',
    'beaconsPlaced',
    'beaconsSmashed',
    'smokesThrown',
    'bolasLanded',
    'planksPlaced',
    'planksDemoed',
    'dirtDug',
    'radioSent',
    'faults',
    'illegalCommands',
  ];
  for (const k of pairKeys) {
    acc[k][0] += add[k][0];
    acc[k][1] += add[k][1];
  }
}

function teamNameOf(team: TeamId): 'Ember' | 'Tide' {
  return team === 0 ? 'Ember' : 'Tide';
}

function callsignOf(seatId: number, kit: KitId): string {
  const prefix = kit === 'runner' ? 'R' : kit === 'engineer' ? 'E' : 'I';
  return `${prefix}${seatId}`;
}

function kitTitle(kit: KitId): string {
  return kit === 'runner' ? 'Runner' : kit === 'engineer' ? 'Engineer' : 'Interceptor';
}

function describeKit(kit: KitId): string {
  if (kit === 'runner') {
    return 'RUNNER (speed 5, carry 4, vision 10, throw 7, 1 plank [can finish any 1-plank crossing solo!], tags carriers at range 1)';
  }
  if (kit === 'engineer') {
    return 'ENGINEER (speed 4, carry 3, vision 8, throw 6, 5 planks [regen +1/5b], 4 demos [regen +1/8b], 2 beacons, 2 smokes [blocks ALL tags/bolas for 3b])';
  }
  return 'INTERCEPTOR (speed 3, carry 3, vision 9, throw 6, ONLY kit that tags empty-handed intruders on own half, 2-tile lunge tag, bola slows to speed 2 at range 4, 1 plank)';
}

function relicCoordForRound(roundNum: number): [number, number] {
  return roundNum % 2 === 1 ? [23, 4] : [24, 19];
}

function describeAllRiverBridges(state: MatchState): string {
  const rows: Array<[string, number]> = [
    ['North z=4', 4],
    ['Center-N z=11', 11],
    ['Center-S z=12', 12],
    ['South z=19', 19],
  ];
  return rows
    .map(([name, z]) => {
      let planks = 0;
      const voids: number[] = [];
      for (let x = 22; x <= 25; x++) {
        const t = state.tiles[tileIndex(x, z)]!;
        if (t.kind === 'plank') planks++;
        else if (t.kind === 'void') voids.push(x);
      }
      if (planks === 4) return `${name}: INTACT`;
      return `${name}: BROKEN (${voids.length} gap${voids.length === 1 ? '' : 's'} at ${voids.map((vx) => `(${vx},${z})`).join(',')})`;
    })
    .join(' | ');
}

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) return trimmed;
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) return fence[1].trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) return trimmed.slice(start, end + 1);
  return trimmed;
}

// ---------------------------------------------------------------------------
// Direct HTTP API Clients (OpenAI Responses API + Anthropic Messages API)
// ---------------------------------------------------------------------------

async function callOpenAiLuna<T>(params: {
  model: string;
  prompt: string;
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  timeoutMs: number;
  validate: (parsed: unknown) => { ok: true; value: T } | { ok: false; error: string };
}): Promise<ModelCallResult<T>> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return {
      ok: false,
      value: null,
      model: params.model,
      provider: 'openai',
      latencyMs: 0,
      attempts: 0,
      usage: emptyUsage(),
      error: 'Missing OPENAI_API_KEY',
    };
  }

  const startedAt = Date.now();
  let totalUsage = emptyUsage();
  let lastErr = '';
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs);
    try {
      const effectivePrompt =
        attempt === 1
          ? params.prompt
          : `${params.prompt}\n\n[RETRY] Previous output invalid (${lastErr}). Return ONLY valid JSON matching the exact schema.`;

      const resp = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: params.model,
          reasoning: { effort: 'low' },
          instructions: SYSTEM_PROMPT,
          input: effectivePrompt,
          text: {
            format: {
              type: 'json_schema',
              name: params.schemaName,
              strict: true,
              schema: params.jsonSchema,
            },
          },
        }),
        signal: controller.signal,
      });

      const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      const u = body.usage as Record<string, unknown> | undefined;
      if (u) {
        const inDet = u.input_tokens_details as Record<string, unknown> | undefined;
        const outDet = u.output_tokens_details as Record<string, unknown> | undefined;
        totalUsage = addUsage(totalUsage, {
          inputTokens: Number(u.input_tokens ?? 0) || 0,
          cachedInputTokens: Number(inDet?.cached_tokens ?? 0) || 0,
          outputTokens: Number(u.output_tokens ?? 0) || 0,
          reasoningOutputTokens: Number(outDet?.reasoning_tokens ?? 0) || 0,
        });
      }

      if (!resp.ok) {
        const errObj = body.error as Record<string, unknown> | undefined;
        lastErr = `HTTP ${resp.status}: ${String(errObj?.message ?? JSON.stringify(body).slice(0, 180))}`;
        continue;
      }

      let rawText = typeof body.output_text === 'string' ? body.output_text : '';
      if (!rawText && Array.isArray(body.output)) {
        for (const item of body.output as Array<Record<string, unknown>>) {
          if (item.type === 'message' && Array.isArray(item.content)) {
            for (const c of item.content as Array<Record<string, unknown>>) {
              if (typeof c.text === 'string' && c.text.trim()) {
                rawText = c.text;
                break;
              }
            }
          }
          if (rawText) break;
        }
      }

      const jsonStr = extractJsonObject(rawText);
      if (!jsonStr) {
        lastErr = 'Empty response text';
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonStr);
      } catch (e) {
        lastErr = `JSON parse error: ${e instanceof Error ? e.message : String(e)}`;
        continue;
      }
      const checked = params.validate(parsed);
      if (!checked.ok) {
        lastErr = checked.error;
        continue;
      }
      return {
        ok: true,
        value: checked.value,
        model: params.model,
        provider: 'openai',
        latencyMs: Date.now() - startedAt,
        attempts: attempt,
        usage: totalUsage,
        error: null,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ok: false,
    value: null,
    model: params.model,
    provider: 'openai',
    latencyMs: Date.now() - startedAt,
    attempts: maxAttempts,
    usage: totalUsage,
    error: lastErr || 'OpenAI call failed',
  };
}

async function callAnthropicHaiku<T>(params: {
  model: string;
  prompt: string;
  timeoutMs: number;
  validate: (parsed: unknown) => { ok: true; value: T } | { ok: false; error: string };
}): Promise<ModelCallResult<T>> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return {
      ok: false,
      value: null,
      model: params.model,
      provider: 'anthropic',
      latencyMs: 0,
      attempts: 0,
      usage: emptyUsage(),
      error: 'Missing ANTHROPIC_API_KEY',
    };
  }

  const startedAt = Date.now();
  let totalUsage = emptyUsage();
  let lastErr = '';
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs);
    try {
      const effectivePrompt =
        attempt === 1
          ? params.prompt
          : `${params.prompt}\n\n[RETRY] Previous JSON invalid (${lastErr}). Output ONLY one raw JSON object without markdown fences.`;

      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: params.model,
          max_tokens: 350,
          temperature: 0.2,
          system: SYSTEM_PROMPT,
          messages: [{ role: 'user', content: effectivePrompt }],
        }),
        signal: controller.signal,
      });

      const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      const u = body.usage as Record<string, unknown> | undefined;
      if (u) {
        totalUsage = addUsage(totalUsage, {
          inputTokens: Number(u.input_tokens ?? 0) || 0,
          cachedInputTokens: Number(u.cache_read_input_tokens ?? 0) || 0,
          outputTokens: Number(u.output_tokens ?? 0) || 0,
          reasoningOutputTokens: 0,
        });
      }

      if (!resp.ok) {
        const errObj = body.error as Record<string, unknown> | undefined;
        lastErr = `HTTP ${resp.status}: ${String(errObj?.message ?? JSON.stringify(body).slice(0, 180))}`;
        continue;
      }

      let rawText = '';
      if (Array.isArray(body.content)) {
        for (const blk of body.content as Array<Record<string, unknown>>) {
          if (blk.type === 'text' && typeof blk.text === 'string') {
            rawText += blk.text;
          }
        }
      }

      const jsonStr = extractJsonObject(rawText);
      if (!jsonStr) {
        lastErr = 'Empty response text';
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonStr);
      } catch (e) {
        lastErr = `JSON parse error: ${e instanceof Error ? e.message : String(e)}`;
        continue;
      }
      const checked = params.validate(parsed);
      if (!checked.ok) {
        lastErr = checked.error;
        continue;
      }
      return {
        ok: true,
        value: checked.value,
        model: params.model,
        provider: 'anthropic',
        latencyMs: Date.now() - startedAt,
        attempts: attempt,
        usage: totalUsage,
        error: null,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ok: false,
    value: null,
    model: params.model,
    provider: 'anthropic',
    latencyMs: Date.now() - startedAt,
    attempts: maxAttempts,
    usage: totalUsage,
    error: lastErr || 'Anthropic call failed',
  };
}

// ---------------------------------------------------------------------------
// Fog-Safe River Summary & Curated Action Menu (v3: HP + Overdrive Relic!)
// ---------------------------------------------------------------------------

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
  const keyRows = [4, 11, 12, 19];
  const ordered = [...keyRows, ...Array.from(byZ.keys()).filter((z) => !keyRows.includes(z))];
  const parts: string[] = [];
  for (const z of ordered) {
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
    const laneName =
      z === 4 ? 'North z=4' : z === 11 ? 'Center-N z=11' : z === 12 ? 'Center-S z=12' : z === 19 ? 'South z=19' : `z=${z}`;
    if (planks === 4) {
      parts.push(`${laneName}: OPEN [${seen.join(' ')}]`);
    } else if (planks > 0 || keyRows.includes(z)) {
      parts.push(`${laneName}: ${voids.length > 0 ? `GAP@${voids.map((vx) => `(${vx},${z})`).join(',')}` : 'partial'} [${seen.join(' ')}]`);
    }
    if (parts.length >= 6) break;
  }
  return parts.length > 0 ? parts.join(' | ') : 'River x=22..25 not in sight yet.';
}

function curateActionMenu(obs: SeatObservation, roundNum: number): CuratedOption[] {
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
  const activePowerup = (obs.powerups ?? []).find((pu) => !pu.consumed) ?? null;
  const relicSpawn = relicCoordForRound(roundNum);

  // 1. Immediate combat & handoff ops
  for (const o of obs.options) {
    if (o.op === 'tag') {
      const target = playerById.get(o.target);
      const hpTag = target && target.hp !== undefined ? ` HP=${target.hp}/${target.maxHp ?? 2}${target.hp === 1 ? ' [KO HIT!]' : ' [SHIELD BREAK]'}` : '';
      const info = target
        ? `${callsignOf(target.id, target.kit)} (${target.kit} at (${target.x},${target.z})${hpTag}${target.carrying !== null ? ', CARRYING FLAG!' : ''})`
        : `Seat ${o.target}`;
      push(o, `TAG ${info}`);
    }
  }
  for (const o of obs.options) {
    if (o.op === 'bola') {
      const target = playerById.get(o.target);
      const info = target
        ? `${callsignOf(target.id, target.kit)} (${target.kit} at (${target.x},${target.z})${target.carrying !== null ? ', CARRYING FLAG!' : ''})`
        : `Seat ${o.target}`;
      push(o, `BOLA ${info} [slows to speed 2]`);
    }
  }
  for (const o of obs.options) {
    if (o.op === 'pass') {
      const mate = playerById.get(o.target);
      const info = mate ? `${callsignOf(mate.id, mate.kit)} (${mate.kit} at (${mate.x},${mate.z}))` : `Seat ${o.target}`;
      push(o, `PASS flag to ${info}`);
    }
  }

  // 2. Engineering & terrain ops
  for (const o of obs.options) {
    if (o.op === 'place') {
      let note = '';
      if (o.x >= 22 && o.x <= 25) {
        let rowPlanks = 0;
        for (let rx = 22; rx <= 25; rx++) {
          const rt = tileByCoord.get(`${rx},${o.z}`);
          if (rt && rt.kind === 'plank') rowPlanks++;
        }
        note = rowPlanks === 3 ? ' [COMPLETES BRIDGE!]' : ` [river z=${o.z}, ${rowPlanks + 1}/4 planks]`;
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
          ? ` [DESTROY BRIDGE z=${o.z}]`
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
      push(o, `BEACON sensor at (${o.x},${o.z})${t && t.height > 0 ? ` [height ${t.height} ridge!]` : ''}`);
    }
  }

  // 3. Curated throws (up to 6 best — prioritize teammate catches & river crosses!)
  const throwOpts = obs.options.filter((o): o is Extract<SeatCommand, { op: 'throw' }> => o.op === 'throw');
  if (throwOpts.length > 0) {
    const curHomeD = manhattan(me.x, me.z, obs.home[0], obs.home[1]);
    const scoredThrows = throwOpts.map((o) => {
      const dHome = manhattan(o.x, o.z, obs.home[0], obs.home[1]);
      const adv = curHomeD - dHome;
      const crossesRiver = (me.x >= 24 && o.x <= 21) || (me.x <= 23 && o.x >= 26);
      let nearMate: { cs: string; d: number } | null = null;
      for (const m of teammates) {
        if (m.carrying !== null) continue;
        const d = manhattan(o.x, o.z, m.x, m.z);
        if (!nearMate || d < nearMate.d) nearMate = { cs: callsignOf(m.id, m.kit), d };
      }
      const mateBonus = nearMate && nearMate.d <= 3 ? (4 - nearMate.d) * 28 : -10;
      const score = adv * 5 + (crossesRiver ? 28 : 0) + mateBonus;
      const tags: string[] = [];
      if (adv > 0) tags.push(`+${adv} toward home`);
      if (crossesRiver) tags.push('CROSSES RIVER');
      if (nearMate && nearMate.d <= 4) tags.push(`${nearMate.cs} ${nearMate.d}t away`);
      else tags.push('no ally nearby');
      return { o, score, note: ` [${tags.join(', ')}]` };
    });
    scoredThrows.sort((a, b) => b.score - a.score);
    for (const st of scoredThrows.slice(0, 6)) {
      push(st.o, `THROW flag to (${st.o.x},${st.o.z})${st.note}`);
    }
  }

  // 4. Curated smokes (up to 6 best)
  const smokeOpts = obs.options.filter((o): o is Extract<SeatCommand, { op: 'smoke' }> => o.op === 'smoke');
  if (smokeOpts.length > 0) {
    const smokeTargets: Array<{ x: number; z: number; tag: string }> = [
      { x: me.x, z: me.z, tag: 'self cover' },
    ];
    if (friendlyCarrier) {
      smokeTargets.push({
        x: friendlyCarrier.x,
        z: friendlyCarrier.z,
        tag: `cover carrier ${callsignOf(friendlyCarrier.id, friendlyCarrier.kit)}`,
      });
    }
    if (enemies.length > 0) {
      const ne = enemies.reduce((best, e) =>
        manhattan(me.x, me.z, e.x, e.z) < manhattan(me.x, me.z, best.x, best.z) ? e : best
      );
      smokeTargets.push({ x: ne.x, z: ne.z, tag: `blind ${callsignOf(ne.id, ne.kit)}` });
    }
    smokeTargets.push({ x: obs.enemyHome[0], z: obs.enemyHome[1], tag: 'enemy pedestal breach' });
    smokeTargets.push({ x: obs.home[0], z: obs.home[1], tag: 'own pedestal' });

    let added = 0;
    for (const st of smokeTargets) {
      if (added >= 6) break;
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
        added++;
      }
    }
  }

  // 5. Up to 15 smart `go` destinations (including Overdrive Relic!)
  const goOpts = obs.options.filter((o): o is Extract<SeatCommand, { op: 'go' }> => o.op === 'go');
  if (goOpts.length > 0) {
    const pickedGo = new Map<string, { cmd: Extract<SeatCommand, { op: 'go' }>; reasons: string[] }>();
    const addGo = (cmd: Extract<SeatCommand, { op: 'go' }>, reason: string): void => {
      const k = `${cmd.x},${cmd.z}`;
      const prev = pickedGo.get(k);
      if (prev) {
        if (!prev.reasons.includes(reason)) prev.reasons.push(reason);
      } else if (pickedGo.size < 15) {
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

    if (me.carrying !== null) {
      const toHome = pickClosestGo(obs.home[0], obs.home[1]);
      if (toHome) addGo(toHome, 'SPRINT TO OWN PEDESTAL (WIN ROUND!)');
    }
    if (activePowerup) {
      const toPu = pickClosestGo(activePowerup.x, activePowerup.z);
      if (toPu) {
        const exact = toPu.x === activePowerup.x && toPu.z === activePowerup.z;
        addGo(
          toPu,
          exact
            ? `CLAIM OVERDRIVE RELIC AT (${activePowerup.x},${activePowerup.z})!`
            : `toward Overdrive Relic (${activePowerup.x},${activePowerup.z})`
        );
      }
    } else if (obs.beat >= POWERUP_SPAWN_BEAT - 2 && obs.beat <= POWERUP_SPAWN_BEAT + 2) {
      const toRelicSpot = pickClosestGo(relicSpawn[0], relicSpawn[1]);
      if (toRelicSpot) addGo(toRelicSpot, `Overdrive Relic spawn (${relicSpawn[0]},${relicSpawn[1]}) @ beat 6`);
    }

    if (enemyFlag && enemyFlag.carrier === null) {
      const toEF = pickClosestGo(enemyFlag.x, enemyFlag.z);
      if (toEF) addGo(toEF, `GRAB enemy flag (${enemyFlag.x},${enemyFlag.z})`);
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
      if (toEC) addGo(toEC, `intercept carrier ${callsignOf(enemyCarrier.id, enemyCarrier.kit)}`);
    }
    if (friendlyCarrier) {
      const dirSign = obs.side === 0 ? -1 : 1;
      const relayX = Math.max(2, Math.min(45, friendlyCarrier.x + dirSign * 6));
      const toRel = pickClosestGo(relayX, friendlyCarrier.z);
      if (toRel) addGo(toRel, `relay ahead of ${callsignOf(friendlyCarrier.id, friendlyCarrier.kit)}`);
    }

    // All 4 river crossing approaches
    const crossings: Array<[number, number, string]> = [
      [obs.side === 0 ? 23 : 25, 4, 'North crossing z=4'],
      [obs.side === 0 ? 23 : 25, 11, 'Center-N crossing z=11'],
      [obs.side === 0 ? 22 : 24, 12, 'Center-S crossing z=12'],
      [obs.side === 0 ? 22 : 24, 19, 'South crossing z=19'],
    ];
    for (const [cx, cz, label] of crossings) {
      const g = pickClosestGo(cx, cz);
      if (g) addGo(g, label);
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
      if (toE) addGo(toE, `toward ${callsignOf(ne.id, ne.kit)}`);
    }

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
      if (pickedGo.size >= 15) break;
      let best: Extract<SeatCommand, { op: 'go' }> | null = null;
      let bestScore = -1e9;
      for (const o of goOpts) {
        const sc =
          (o.x - me.x) * dx * 2 +
          (o.z - me.z) * dz * 2 -
          Math.abs((o.x - me.x) * dz - (o.z - me.z) * dx) * 0.25;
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

  // 6. Always include `wait`
  const waitOpt = obs.options.find((o) => o.op === 'wait') ?? { op: 'wait' as const };
  push(waitOpt, 'WAIT (hold)');
  if (goOpts.length === 0) {
    for (const o of obs.options) {
      if (o.op === 'look') push(o, `LOOK ${o.dir}`);
    }
  }

  return menu;
}

// ---------------------------------------------------------------------------
// Symmetric Prompts (Locker-Room Huddle + Live Beat Turn)
// ---------------------------------------------------------------------------

function buildLockerRoomPrompt(
  state: MatchState,
  seatId: number,
  roundNum: number,
  seriesScore: [number, number],
  prevRound: RoundSummary | null
): string {
  const p = state.players[seatId]!;
  const obs = observeSeat(state, seatId);
  const teamName = teamNameOf(p.team);
  const cs = callsignOf(seatId, p.kit);
  const relic = relicCoordForRound(roundNum);
  const relicSide = roundNum % 2 === 1 ? 'NORTH crossing (23,4)' : 'SOUTH crossing (24,19)';

  const roster = state.players
    .filter((pl) => pl.team === p.team)
    .map((pl) => `  - ${callsignOf(pl.id, pl.kit)} (${kitTitle(pl.kit)}) at (${pl.x},${pl.z})${pl.id === seatId ? ' [YOU]' : ''}`)
    .join('\n');

  const prevSummary = prevRound
    ? `PREVIOUS ROUND (R${prevRound.round}): ${prevRound.winner} won by ${prevRound.winMethod.toUpperCase()}${prevRound.scorerCallsign ? ` (${prevRound.scorerCallsign})` : ` (closest flag dist: Ember=${prevRound.tiebreakDistances.emberBestDist}, Tide=${prevRound.tiebreakDistances.tideBestDist})`} in ${prevRound.beatsPlayed} beats.${prevRound.relicClaimedBy ? ` Overdrive Relic was claimed by ${prevRound.relicClaimedBy.team} ${prevRound.relicClaimedBy.callsign} at beat ${prevRound.relicClaimedBy.beat}.` : ''} Sides JUST SWAPPED — all built/destroyed river bridges PERSIST from last round!`
    : 'ROUND 1 KICKOFF: All 4 crossings start missing 1 plank (North z=4 gap (24,4), Center-N z=11 gap (24,11), Center-S z=12 gap (23,12), South z=19 gap (23,19)).';

  return [
    `=== ROUND ${roundNum} OF 5 — LOCKER-ROOM HUDDLE (BEST-OF-5, FIRST TO 3 WINS!) ===`,
    `Series Score: Ember ${seriesScore[0]} - Tide ${seriesScore[1]} | Max 20 beats/round (FIRST CAPTURE WINS INSTANTLY; beat-20 tiebreak goes to whoever carried enemy flag closest to home!).`,
    `You are ${cs} (Seat ${seatId}, ${kitTitle(p.kit)}) on Team ${teamName} (Side ${obs.side}).`,
    `Kit: ${describeKit(p.kit)}`,
    `V3 RULES: 2-HP SHIELDS (1st tag cracks shield without dropping flag; 2nd tag KOs!). OVERDRIVE RELIC spawns at Beat 6 on ${relicSide} — grants +1 speed & carrySpeed for 5 beats + heal to 2 HP + Engineer +1 plank/demo!`,
    `Own pedestal: (${obs.home[0]},${obs.home[1]}) | Enemy pedestal: (${obs.enemyHome[0]},${obs.enemyHome[1]})`,
    prevSummary,
    `CURRENT RIVER BRIDGES: ${describeAllRiverBridges(state)}`,
    '',
    `Your ${teamName} 4-Player Squad:`,
    roster,
    '',
    `Before Beat 0 of Round ${roundNum}, announce your crisp 1-sentence tactical plan, pick your lane ('north'|'center'|'south'|'defend'), and pick one key target coordinate [x, z] for your 3D Tactical Chalkboard Arrow (e.g. [${relic[0]},${relic[1]}] for Relic, [${obs.enemyHome[0]},${obs.enemyHome[1]}] for Enemy Flag, or a crossing/defense post).`,
    'Return ONLY JSON: { "message": string (<=110 chars), "lane": "north"|"center"|"south"|"defend", "target": [x, z] }.',
  ].join('\n');
}

function buildSeatTurnPrompt(
  obs: SeatObservation,
  menu: CuratedOption[],
  teamRadio: TeamRadioEntry[],
  privateMem: string,
  roundNum: number,
  seriesScore: [number, number]
): string {
  const me = obs.self;
  const teamName = teamNameOf(obs.team);
  const cs = callsignOf(me.id, me.kit);
  const relic = relicCoordForRound(roundNum);
  const relicLane = roundNum % 2 === 1 ? 'North (23,4)' : 'South (24,19)';

  const allies = obs.players
    .filter((p) => p.team === obs.team && p.id !== me.id)
    .map(
      (p) =>
        `${callsignOf(p.id, p.kit)}(${p.kit})@(${p.x},${p.z}) HP=${p.hp ?? 2}/${p.maxHp ?? 2}${p.overdriveTicks ? '[OVERDRIVE!]' : ''}${p.carrying !== null ? '[CARRYING!]' : ''}${p.slowed ? '[SLOWED]' : ''}`
    );
  const enemies = obs.players
    .filter((p) => p.team !== obs.team)
    .map(
      (p) =>
        `${callsignOf(p.id, p.kit)}(${p.kit})@(${p.x},${p.z}) HP=${p.hp ?? 2}/${p.maxHp ?? 2}${p.overdriveTicks ? '[OVERDRIVE!]' : ''}${p.carrying !== null ? '[CARRYING!]' : ''}${p.slowed ? '[SLOWED]' : ''}`
    );
  const flags = obs.flags.map((f) => {
    const owner = f.team === obs.team ? 'OWN' : 'ENEMY';
    const st = f.carrier !== null ? `held by Seat ${f.carrier}` : f.airborne ? 'IN FLIGHT' : 'LOOSE/PEDESTAL';
    return `${owner} flag@(${f.x},${f.z}) [${st}]`;
  });
  const powerups = (obs.powerups ?? [])
    .filter((pu) => !pu.consumed)
    .map((pu) => `OVERDRIVE RELIC ACTIVE @ (${pu.x},${pu.z})!`);
  const beacons = obs.beacons.map(
    (b) => `${b.team === obs.team ? 'OWN' : 'ENEMY'} beacon@(${b.x},${b.z}) hp=${b.hp}`
  );
  const smokes = obs.smokes.map((s) => `smoke@(${s.x},${s.z}) exp=${s.expiresTick}`);

  const relevantRadio = teamRadio
    .filter((m) => (m.isHuddle && obs.beat === 0) || (!m.isHuddle && m.roundBeat >= obs.beat - 2 && m.roundBeat < obs.beat))
    .slice(-10);
  const radioText =
    relevantRadio.length > 0
      ? relevantRadio
          .map((m) => {
            if (m.isHuddle) {
              return `  [Round ${roundNum} Locker-Room Huddle — LIVE] ${m.callsign} (${kitTitle(m.kit)}): "${m.text}"`;
            }
            const age = obs.beat - m.roundBeat;
            return `  [Sent Turn ${m.roundBeat} (${age}s ago) · Current Turn ${obs.beat}] ${m.callsign} (${kitTitle(m.kit)}): "${m.text}"`;
          })
          .join('\n')
      : '  (no recent team radio)';

  const menuText = menu.map((m) => `  [${m.index}] ${m.label}`).join('\n');

  const invParts: string[] = [
    `HP=${me.hp ?? 2}/${me.maxHp ?? 2}`,
    `speed=${me.effectiveSpeed}`,
    `planks=${me.planks}`,
  ];
  if (me.overdriveTicks && me.overdriveTicks > 0) invParts.push(`OVERDRIVE(${me.overdriveTicks}t)`);
  if (me.kit === 'engineer') invParts.push(`demos=${me.demos}`, `beacons=${me.beacons}`, `smokes=${me.smokes}`);
  if (me.kit === 'interceptor') invParts.push(`bolaCD=${me.bolaCooldown}`, `tagCD=${me.tagCooldown}`);
  if (me.slowedTicks > 0) invParts.push(`SLOWED(${me.slowedTicks})`);
  if (me.wait > 0) invParts.push(`RESPAWNING(wait=${me.wait})`);

  const relicStatus =
    powerups.length > 0
      ? powerups.join(', ')
      : obs.beat < POWERUP_SPAWN_BEAT
        ? `Spawns in ${POWERUP_SPAWN_BEAT - obs.beat} beat(s) at ${relicLane} (${relic[0]},${relic[1]})`
        : 'Already claimed or out of sight';

  return [
    `You are ${cs} (Seat ${me.id}, Team ${teamName}, Side ${obs.side}) — ${describeKit(me.kit)}.`,
    `ROUND ${roundNum}/5 | Turn ${obs.beat}/${ROUND_MAX_BEATS} | Series: Ember ${seriesScore[0]} - Tide ${seriesScore[1]} | FIRST CAPTURE WINS ROUND (tiebreak: closest enemy flag carry to home)!`,
    `Own pedestal: (${obs.home[0]},${obs.home[1]}) | Enemy pedestal: (${obs.enemyHome[0]},${obs.enemyHome[1]}) | Own half: ${obs.side === 0 ? 'x<24' : 'x>=24'}`,
    `V3 Mechanics: 2-HP shields (1st hit cracks shield, 2nd hit KOs!). Overdrive Relic: ${relicStatus}.`,
    '',
    `YOUR STATE: pos=(${me.x},${me.z}) facing=${me.facing} carrying=${me.carrying !== null ? `${teamNameOf(me.carrying)} FLAG — SPRINT TO (${obs.home[0]},${obs.home[1]}) TO WIN!` : 'none'} | ${invParts.join(', ')}`,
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
    `LEGAL ACTIONS (pick ONE exact integer optionIndex):`,
    menuText,
    '',
    `Pick the smartest winning action! Don't blindly toggle demo/place on the same plank — push to SCORE, grab the Overdrive Relic, coordinate 2-hit shield-break KOs, smoke carriers, or relay forward!`,
    'Return ONLY JSON: { "optionIndex": integer, "message": string (<=110 chars), "memory": string (<=200 chars) }.',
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

function buildChalkboardPoints(
  spawn: [number, number],
  lane: 'north' | 'center' | 'south' | 'defend',
  target: [number, number],
  side: TeamId
): Array<[number, number]> {
  const tx = Math.max(0, Math.min(47, Math.round(target[0])));
  const tz = Math.max(0, Math.min(23, Math.round(target[1])));
  const crossesRiver = (spawn[0] < 22 && tx > 25) || (spawn[0] > 25 && tx < 22);
  const pts: Array<[number, number]> = [[spawn[0], spawn[1]]];
  if (crossesRiver && lane !== 'defend') {
    const mid: [number, number] =
      lane === 'north'
        ? [24, 4]
        : lane === 'south'
          ? [23, 19]
          : side === 0
            ? [24, 11]
            : [23, 12];
    if (mid[0] !== tx || mid[1] !== tz) {
      pts.push(mid);
    }
  }
  if (tx !== spawn[0] || tz !== spawn[1]) {
    pts.push([tx, tz]);
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Core Best-of-5 4v4 Showdown Runner
// ---------------------------------------------------------------------------

export async function runLiveV3Bo5Match(
  options: LiveBo5Options = {}
): Promise<LiveBo5ReplayRecord> {
  const wallStart = Date.now();
  const seed = options.seed ?? 303;
  const emberModel = options.emberModel ?? EMBER_MODEL_DEFAULT;
  const tideModel = options.tideModel ?? TIDE_MODEL_DEFAULT;
  const timeoutMs = options.timeoutMs ?? 45_000;
  const verbose = options.verbose !== false;

  const log = (msg: string): void => {
    if (verbose) console.log(`[Bo5 4v4 Luna-vs-Haiku seed=${seed}] ${msg}`);
  };

  const teamMetrics: [TeamModelMetrics, TeamModelMetrics] = [
    {
      team: 0,
      teamName: 'Ember',
      model: emberModel,
      provider: 'openai',
      totalCalls: 0,
      huddleCalls: 0,
      beatCalls: 0,
      retries: 0,
      fallbacks: 0,
      totalLatencyMs: 0,
      avgLatencyMs: 0,
      usage: emptyUsage(),
    },
    {
      team: 1,
      teamName: 'Tide',
      model: tideModel,
      provider: 'anthropic',
      totalCalls: 0,
      huddleCalls: 0,
      beatCalls: 0,
      retries: 0,
      fallbacks: 0,
      totalLatencyMs: 0,
      avgLatencyMs: 0,
      usage: emptyUsage(),
    },
  ];

  const callSeatModel = async <T,>(
    team: TeamId,
    prompt: string,
    schemaName: string,
    jsonSchema: Record<string, unknown>,
    validate: (parsed: unknown) => { ok: true; value: T } | { ok: false; error: string }
  ): Promise<ModelCallResult<T>> => {
    if (team === 0) {
      return callOpenAiLuna({ model: emberModel, prompt, schemaName, jsonSchema, timeoutMs, validate });
    }
    return callAnthropicHaiku({ model: tideModel, prompt, timeoutMs, validate });
  };

  const allFrames: Bo5ReplayFrame[] = [];
  const roundPlans: RoundPlan[] = [];
  const coachEvents: CoachEvent[] = [];
  const lockerRoomEvents: LockerRoomEntry[] = [];
  const roundSummaries: RoundSummary[] = [];
  const allRadioByTeam: [Array<{ round: number; beat: number; globalBeat: number; callsign: string; kit: KitId; isHuddle?: boolean; text: string }>, Array<{ round: number; beat: number; globalBeat: number; callsign: string; kit: KitId; isHuddle?: boolean; text: string }>] = [[], []];
  const combinedTelemetry = createEmptyTelemetry();

  const seriesScore: [number, number] = [0, 0];
  let globalBeat = 0;
  let initialConfig!: MatchState['config'];
  let initialTiles!: MatchState['tiles'];
  let prevGlobalTiles!: MatchState['tiles'];
  let prevState: MatchState | null = null;
  let lastRoundSummary: RoundSummary | null = null;

  let invariantBeatsChecked = 0;
  let invariantViolations = 0;
  let zeroLeakChecksPassed = 0;

  for (let roundNum = 1; roundNum <= 5; roundNum++) {
    if (seriesScore[0] >= 3 || seriesScore[1] >= 3) break;

    const state: MatchState =
      roundNum === 1 || !prevState
        ? createMatch(seed, {
            family: 'broken_river',
            teamSize: 4,
            maxHp: 2,
            enablePowerups: true,
            powerupRound: 1,
            stopOnFirstCapture: true,
            halfTicks: ROUND_LIMIT_TICKS,
            limit: ROUND_LIMIT_TICKS,
          })
        : createRoundFromPrevious(prevState, {
            powerupRound: roundNum,
            enablePowerups: true,
            stopOnFirstCapture: true,
            halfTicks: ROUND_LIMIT_TICKS,
            limit: ROUND_LIMIT_TICKS,
          });

    if (roundNum === 1) {
      initialConfig = structuredClone(state.config);
      initialTiles = state.tiles.map((t) => ({ ...t }));
      prevGlobalTiles = state.tiles.map((t) => ({ ...t }));
    }

    const roundStartGlobalBeat = globalBeat;
    const seatCount = state.players.length; // 8
    const seatMemories: string[] = Array.from({ length: seatCount }, () => '');
    const roundRadio: [TeamRadioEntry[], TeamRadioEntry[]] = [[], []];

    // -----------------------------------------------------------------------
    // Between-Round Locker-Room Huddle + Tactical Chalkboard Arrows
    // -----------------------------------------------------------------------
    log(
      `=== ROUND ${roundNum} LOCKER-ROOM HUDDLE (Series Ember ${seriesScore[0]} - ${seriesScore[1]} Tide | Bridges: ${describeAllRiverBridges(state)}) ===`
    );

    const huddleResults = await Promise.all(
      state.players.map(async (p) => {
        const cs = callsignOf(p.id, p.kit);
        const prompt = buildLockerRoomPrompt(state, p.id, roundNum, seriesScore, lastRoundSummary);
        const res = await callSeatModel<{
          message: string;
          lane: 'north' | 'center' | 'south' | 'defend';
          target: [number, number];
        }>(p.team, prompt, 'locker_huddle', HUDDLE_JSON_SCHEMA, (parsed) => {
          if (!parsed || typeof parsed !== 'object') {
            return { ok: false, error: 'Must be JSON object' };
          }
          const o = parsed as Record<string, unknown>;
          if (typeof o.message !== 'string' || !o.message.trim()) {
            return { ok: false, error: 'message must be non-empty string' };
          }
          const lane = o.lane;
          if (lane !== 'north' && lane !== 'center' && lane !== 'south' && lane !== 'defend') {
            return { ok: false, error: `lane must be north|center|south|defend, got ${String(lane)}` };
          }
          if (
            !Array.isArray(o.target) ||
            o.target.length !== 2 ||
            typeof o.target[0] !== 'number' ||
            typeof o.target[1] !== 'number'
          ) {
            return { ok: false, error: 'target must be [x, z] integers' };
          }
          return {
            ok: true,
            value: {
              message: o.message.trim().slice(0, 110),
              lane,
              target: [
                Math.max(0, Math.min(47, Math.round(o.target[0]))),
                Math.max(0, Math.min(23, Math.round(o.target[1]))),
              ],
            },
          };
        });

        const tm = teamMetrics[p.team];
        tm.totalCalls++;
        tm.huddleCalls++;
        if (res.attempts > 1) tm.retries += res.attempts - 1;
        tm.totalLatencyMs += res.latencyMs;
        tm.usage = addUsage(tm.usage, res.usage);

        const isFb = !res.ok || !res.value;
        if (isFb) tm.fallbacks++;

        const defaultLane: 'north' | 'center' | 'south' | 'defend' =
          p.kit === 'interceptor' ? 'defend' : p.kit === 'engineer' ? 'center' : p.z < 12 ? 'north' : 'south';
        const defaultTarget: [number, number] =
          p.kit === 'interceptor'
            ? [state.flags[p.team].home[0], state.flags[p.team].home[1]]
            : [state.flags[1 - p.team].home[0], state.flags[1 - p.team].home[1]];

        const message = res.ok && res.value ? res.value.message : `${cs} pushing ${defaultLane}!`;
        const lane = res.ok && res.value ? res.value.lane : defaultLane;
        const target = res.ok && res.value ? res.value.target : defaultTarget;

        seatMemories[p.id] = `R${roundNum} plan (${lane} -> ${target[0]},${target[1]}): ${message}`;

        const entry: LockerRoomEntry = {
          round: roundNum,
          globalBeat: roundStartGlobalBeat,
          team: p.team,
          teamName: teamNameOf(p.team),
          model: res.model,
          seatId: p.id,
          callsign: cs,
          kit: p.kit,
          lane,
          target,
          message,
          latencyMs: res.latencyMs,
          attempts: res.attempts,
          fallback: isFb,
          usage: res.usage,
        };
        return entry;
      })
    );

    huddleResults.sort((a, b) => a.seatId - b.seatId);
    for (const h of huddleResults) {
      lockerRoomEvents.push(h);
      roundRadio[h.team].push({
        roundBeat: 0,
        globalBeat: roundStartGlobalBeat,
        seatId: h.seatId,
        callsign: h.callsign,
        kit: h.kit,
        text: h.message,
        isHuddle: true,
      });
      allRadioByTeam[h.team].push({
        round: roundNum,
        beat: 0,
        globalBeat: roundStartGlobalBeat,
        callsign: h.callsign,
        kit: h.kit,
        isHuddle: true,
        text: h.message,
      });
      log(
        `  [R${roundNum} ${h.teamName}/${h.model} ${h.callsign} -> ${h.lane}@(${h.target[0]},${h.target[1]})] "${h.message}" (${h.latencyMs}ms)`
      );
    }

    // Build RoundPlan Chalkboard Arrows & CoachEvent entries for both teams
    for (const tId of [0, 1] as const) {
      const squad = huddleResults.filter((h) => h.team === tId);
      const arrows: PlanArrow[] = squad.map((h) => {
        const pl = state.players[h.seatId]!;
        return {
          seatId: h.seatId,
          kit: h.kit,
          label: `${h.callsign} · ${h.lane.toUpperCase()}`,
          points: buildChalkboardPoints([pl.x, pl.z], h.lane, h.target, pl.side),
        };
      });
      roundPlans.push({
        beat: roundStartGlobalBeat,
        round: roundNum,
        team: tId,
        arrows,
      });

      const modelName = tId === 0 ? emberModel : tideModel;
      const hHash = fnv1a64Hex(`bo5-r${roundNum}-team-${tId}`);
      coachEvents.push({
        index: coachEvents.length + 1,
        team: tId,
        beat: roundStartGlobalBeat,
        tick: roundStartGlobalBeat * 20,
        period: roundNum % 2 === 1 ? 1 : 2,
        trigger: roundNum === 1 ? 'kickoff' : 'halftime',
        coachId: `4x_${modelName.replace(/[^a-z0-9]+/gi, '_')}`,
        directive: `Round ${roundNum} ${teamNameOf(tId)} (${modelName}) Huddle: ${squad
          .map((s) => `${s.callsign}[${s.lane}]: ${s.message}`)
          .join(' | ')}`.slice(0, 320),
        rationale: squad.map((s) => `${s.callsign} (${s.lane} -> ${s.target[0]},${s.target[1]}): "${s.message}"`).join('\n'),
        kitsBefore: [...DEFAULT_TEAM_KITS_4V4],
        kitsAfter: [...DEFAULT_TEAM_KITS_4V4],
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

    // -----------------------------------------------------------------------
    // Round Beats Loop (up to 20 beats, stops immediately on 1st capture!)
    // -----------------------------------------------------------------------
    let relicClaimedBy: RoundSummary['relicClaimedBy'] = null;
    const roundShieldBreaks: [number, number] = [0, 0];
    const roundKos: [number, number] = [0, 0];
    let scorerCallsign: string | null = null;

    while (!state.done) {
      const roundBeatIdx = state.turn;
      const beatStart = Date.now();
      const eventStart = state.events.length;

      const seatViews: Array<{ obs: SeatObservation; menu: CuratedOption[] }> = [];
      for (let seatId = 0; seatId < seatCount; seatId++) {
        const obs = observeSeat(state, seatId);
        assertZeroLeakObservation(state, seatId, obs);
        zeroLeakChecksPassed++;
        const menu = curateActionMenu(obs, roundNum);
        seatViews.push({ obs, menu });
      }

      const beatResults = await Promise.all(
        seatViews.map(async ({ obs, menu }, seatId) => {
          const cs = callsignOf(seatId, obs.self.kit);
          const prompt = buildSeatTurnPrompt(
            obs,
            menu,
            roundRadio[obs.team],
            seatMemories[seatId] ?? '',
            roundNum,
            seriesScore
          );
          const res = await callSeatModel<{ optionIndex: number; message: string; memory: string }>(
            obs.team,
            prompt,
            'seat_turn',
            TURN_JSON_SCHEMA,
            (parsed) => {
              if (!parsed || typeof parsed !== 'object') {
                return { ok: false, error: 'Must be JSON object' };
              }
              const o = parsed as Record<string, unknown>;
              const idx = o.optionIndex;
              if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= menu.length) {
                return {
                  ok: false,
                  error: `optionIndex must be an integer in 0..${menu.length - 1}, got ${String(idx)}`,
                };
              }
              return {
                ok: true,
                value: {
                  optionIndex: idx,
                  message: typeof o.message === 'string' ? o.message.trim().slice(0, 110) : '',
                  memory: typeof o.memory === 'string' ? o.memory.trim().slice(0, 200) : '',
                },
              };
            }
          );

          const tm = teamMetrics[obs.team];
          tm.totalCalls++;
          tm.beatCalls++;
          if (res.attempts > 1) tm.retries += res.attempts - 1;
          tm.totalLatencyMs += res.latencyMs;
          tm.usage = addUsage(tm.usage, res.usage);

          let cmd: SeatCommand;
          let message: string;
          let memory: string;
          let isFb = false;

          if (res.ok && res.value && menu[res.value.optionIndex]) {
            cmd = menu[res.value.optionIndex]!.cmd;
            message = res.value.message;
            memory = res.value.memory;
          } else {
            isFb = true;
            tm.fallbacks++;
            const fb = chooseSafeFallback(obs, menu);
            cmd = fb.cmd;
            message = '';
            memory = seatMemories[seatId] ?? '';
          }

          if (memory) seatMemories[seatId] = memory;

          return {
            seatId,
            callsign: cs,
            team: obs.team,
            kit: obs.self.kit,
            command: cmd,
            message,
            fallback: isFb,
          };
        })
      );

      const allOrders: SeatDecision[] = beatResults.map((r) =>
        r.message ? { command: r.command, message: r.message } : { command: r.command }
      );

      for (const r of beatResults) {
        if (r.message) {
          roundRadio[r.team].push({
            roundBeat: roundBeatIdx,
            globalBeat,
            seatId: r.seatId,
            callsign: r.callsign,
            kit: r.kit,
            text: r.message,
          });
          allRadioByTeam[r.team].push({
            round: roundNum,
            beat: roundBeatIdx,
            globalBeat,
            callsign: r.callsign,
            kit: r.kit,
            text: r.message,
          });
        }
      }

      stepBeat(state, allOrders);

      const inv = checkInvariants(state);
      invariantBeatsChecked++;
      if (!inv.ok) {
        invariantViolations += inv.violations.length;
        log(`INVARIANT VIOLATION R${roundNum} b${roundBeatIdx}: ${inv.violations.join('; ')}`);
      }

      const rawEvents = state.events.slice(eventStart).map((e) => ({
        ...e,
        tick: globalBeat * 20 + (e.tick % 20 === 0 ? 20 : e.tick % 20),
      }));

      for (const ev of rawEvents) {
        if (ev.type === 'shield_break' && (ev.team === 0 || ev.team === 1)) {
          roundShieldBreaks[ev.team]++;
        } else if (ev.type === 'tag' && (ev.team === 0 || ev.team === 1)) {
          roundKos[ev.team]++;
        } else if ((ev.type === 'powerup_claim' || ev.type === 'powerup_pickup') && ev.actor !== undefined && (ev.team === 0 || ev.team === 1)) {
          const pl = state.players[ev.actor]!;
          relicClaimedBy = { team: teamNameOf(ev.team), callsign: callsignOf(pl.id, pl.kit), beat: roundBeatIdx };
        } else if (ev.type === 'capture' && ev.actor !== undefined) {
          const pl = state.players[ev.actor]!;
          scorerCallsign = callsignOf(pl.id, pl.kit);
        }
      }

      // Compute exact tileDiffs against previous global frame
      const tileDiffs = [];
      for (let i = 0; i < state.tiles.length; i++) {
        const a = prevGlobalTiles[i]!;
        const b = state.tiles[i]!;
        if (a.kind !== b.kind || a.height !== b.height) {
          tileDiffs.push({ x: b.x, z: b.z, kind: b.kind, height: b.height });
        }
      }
      prevGlobalTiles = state.tiles.map((t) => ({ ...t }));

      // Check if round just ended -> determine winner & emit round_win event on this final beat!
      let roundEnded = state.done;
      if (roundEnded) {
        const tb = computeFlagProgressTiebreak(state);
        let winnerTeamId: TeamId;
        let winMethod: 'capture' | 'flag_progress' | 'tiebreak';
        if (state.score[0] > state.score[1]) {
          winnerTeamId = 0;
          winMethod = 'capture';
        } else if (state.score[1] > state.score[0]) {
          winnerTeamId = 1;
          winMethod = 'capture';
        } else if (tb.winner !== null) {
          winnerTeamId = tb.winner;
          winMethod = 'flag_progress';
        } else {
          // Deterministic tiebreak if literally neither team moved enemy flag closer: more tags/steals, else alternating
          const ePts = state.telemetry.steals[0] * 3 + state.telemetry.tagsLanded[0] + roundShieldBreaks[0];
          const tPts = state.telemetry.steals[1] * 3 + state.telemetry.tagsLanded[1] + roundShieldBreaks[1];
          winnerTeamId = ePts > tPts ? 0 : tPts > ePts ? 1 : ((roundNum % 2 === 1 ? 0 : 1) as TeamId);
          winMethod = 'tiebreak';
        }
        seriesScore[winnerTeamId]++;

        rawEvents.push({
          tick: (globalBeat + 1) * 20,
          type: 'round_win',
          team: winnerTeamId,
          winner: winnerTeamId,
          round: roundNum,
          seriesScore: [seriesScore[0], seriesScore[1]],
          result: winMethod,
        } as unknown as (typeof rawEvents)[number]);

        lastRoundSummary = {
          round: roundNum,
          startGlobalBeat: roundStartGlobalBeat,
          endGlobalBeat: globalBeat,
          beatsPlayed: roundBeatIdx + 1,
          emberSide: state.players[0]!.side,
          tideSide: state.players[4]!.side,
          relicCoord: relicCoordForRound(roundNum),
          relicClaimedBy,
          winner: teamNameOf(winnerTeamId),
          winnerTeamId,
          winMethod,
          scorerCallsign,
          tiebreakDistances: { emberBestDist: tb.emberBestDist, tideBestDist: tb.tideBestDist },
          seriesScoreAfter: [seriesScore[0], seriesScore[1]],
          shieldBreaks: [...roundShieldBreaks] as [number, number],
          kos: [...roundKos] as [number, number],
          steals: [state.telemetry.steals[0], state.telemetry.steals[1]],
          planksPlaced: [state.telemetry.planksPlaced[0], state.telemetry.planksPlaced[1]],
          planksDemoed: [state.telemetry.planksDemoed[0], state.telemetry.planksDemoed[1]],
          smokesThrown: [state.telemetry.smokesThrown[0], state.telemetry.smokesThrown[1]],
          bolasLanded: [state.telemetry.bolasLanded[0], state.telemetry.bolasLanded[1]],
          throwsLaunched: [state.telemetry.throwsLaunched[0], state.telemetry.throwsLaunched[1]],
          bridgesEndOfRound: describeAllRiverBridges(state),
        };
        roundSummaries.push(lastRoundSummary);
      }

      const frame: Bo5ReplayFrame = {
        beat: globalBeat,
        tick: (globalBeat + 1) * 20,
        period: roundNum % 2 === 1 ? 1 : 2,
        round: roundNum,
        score: [state.score[0], state.score[1]],
        seriesScore: [seriesScore[0], seriesScore[1]],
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
        powerups: state.powerups.map((pu) => ({ ...pu })),
        tileDiffs,
        orders: allOrders.map((o) =>
          o.message ? { command: { ...o.command }, message: o.message } : { command: { ...o.command } }
        ),
        radio: [
          state.inboxes[0].map((m) => ({ ...m, tick: (globalBeat + 1) * 20 })),
          state.inboxes[1].map((m) => ({ ...m, tick: (globalBeat + 1) * 20 })),
        ],
        events: rawEvents,
        stateHash: stateHash(state),
      };
      allFrames.push(frame);

      const notable = rawEvents
        .filter((e) => e.type !== 'respawn')
        .map((e) => {
          const actorCs =
            e.actor !== undefined && state.players[e.actor]
              ? callsignOf(e.actor, state.players[e.actor]!.kit)
              : '';
          return `${e.type}${actorCs ? `(${actorCs})` : ''}${e.x !== undefined ? `@(${e.x},${e.z})` : ''}${e.result ? `[${e.result}]` : ''}`;
        })
        .join(', ');
      const fbCount = beatResults.filter((r) => r.fallback).length;
      log(
        `R${roundNum} b${String(roundBeatIdx).padStart(2, ' ')} (G${String(globalBeat).padStart(2, ' ')}) Series ${seriesScore[0]}-${seriesScore[1]} | ` +
          `${((Date.now() - beatStart) / 1000).toFixed(1)}s${fbCount > 0 ? ` fb=${fbCount}` : ''}${notable ? ` | ${notable}` : ''}`
      );

      globalBeat++;
    }

    mergeTelemetry(combinedTelemetry, state.telemetry);
    prevState = state;
    if (lastRoundSummary) {
      log(
        `>>> ROUND ${roundNum} WINNER: ${lastRoundSummary.winner} via ${lastRoundSummary.winMethod.toUpperCase()}! ` +
          `Series now Ember ${seriesScore[0]} - ${seriesScore[1]} Tide <<<`
      );
    }
  }

  for (const tm of teamMetrics) {
    tm.avgLatencyMs = tm.totalCalls > 0 ? Math.round(tm.totalLatencyMs / tm.totalCalls) : 0;
  }

  const wallClockMs = Date.now() - wallStart;
  const seriesWinner: TeamId | 'draw' =
    seriesScore[0] > seriesScore[1] ? 0 : seriesScore[1] > seriesScore[0] ? 1 : 'draw';

  const replay: LiveBo5ReplayRecord = {
    version: 'ctf.v2',
    label: `4v4 Best-of-5 · Ember (${emberModel}) vs Tide (${tideModel}) · Broken River #${seed}`,
    seed,
    family: 'broken_river',
    config: structuredClone(initialConfig),
    initialTiles,
    controllerHashes: [
      fnv1a64Hex(`bo5-4v4-ember-${emberModel}-${seed}`),
      fnv1a64Hex(`bo5-4v4-tide-${tideModel}-${seed}`),
    ],
    finalScore: [seriesScore[0], seriesScore[1]],
    seriesScore: [seriesScore[0], seriesScore[1]],
    winner: seriesWinner,
    finalHash: prevState ? stateHash(prevState) : fnv1a64Hex('empty'),
    telemetry: combinedTelemetry,
    frames: allFrames,
    teamModels: [emberModel, tideModel],
    meta: {
      teamModels: [emberModel, tideModel],
      format: '4v4-bo5',
      bestOf: 5,
      totalRounds: roundSummaries.length,
    },
    roundPlans,
    coach: {
      mode: `4v4 Best-of-5 Cross-Model Showdown (Ember: ${emberModel} vs Tide: ${tideModel})`,
      emberCoach: `4x_${emberModel}`,
      tideCoach: `4x_${tideModel}`,
      kickoffDraft: {
        ember: [...DEFAULT_TEAM_KITS_4V4],
        tide: [...DEFAULT_TEAM_KITS_4V4],
      },
    },
    coachEvents,
    coachSummary: {
      coachedTeam: 0,
      coachId: `4v4_bo5_${emberModel}_vs_${tideModel}`,
      mode: 'live_4v4_bo5',
      interventions: coachEvents.length,
      patchesApplied: 0,
      rollbacks: 0,
      kitSwaps: 0,
    },
    lockerRoomEvents,
    rounds: roundSummaries,
    llmTotals: {
      totalCalls: teamMetrics[0].totalCalls + teamMetrics[1].totalCalls,
      fallbacks: teamMetrics[0].fallbacks + teamMetrics[1].fallbacks,
      wallClockMs,
      teams: teamMetrics,
    },
    invariantChecks: {
      beatsChecked: invariantBeatsChecked,
      violations: invariantViolations,
      zeroLeakChecksPassed,
    },
  };

  if (options.outReplayPath) {
    await mkdir(dirname(options.outReplayPath), { recursive: true });
    await writeFile(options.outReplayPath, JSON.stringify(replay), 'utf-8');
    log(`Saved stitched Bo5 replay to ${options.outReplayPath}`);
  }

  if (options.outSummaryPath) {
    const summaryDoc = {
      label: replay.label,
      seed: replay.seed,
      family: replay.family,
      format: '4v4-bo5',
      teamModels: [emberModel, tideModel],
      totalRoundsPlayed: roundSummaries.length,
      totalBeatsPlayed: allFrames.length,
      seriesScore: { ember: seriesScore[0], tide: seriesScore[1] },
      seriesWinner:
        seriesWinner === 0 ? `Ember (${emberModel})` : seriesWinner === 1 ? `Tide (${tideModel})` : 'Draw',
      finalHash: replay.finalHash,
      invariantChecks: replay.invariantChecks,
      rounds: roundSummaries,
      totalShieldBreaks: [
        roundSummaries.reduce((s, r) => s + r.shieldBreaks[0], 0),
        roundSummaries.reduce((s, r) => s + r.shieldBreaks[1], 0),
      ],
      verbs: {
        captures: combinedTelemetry.captures,
        steals: combinedTelemetry.steals,
        returns: combinedTelemetry.returns,
        tagsLanded: combinedTelemetry.tagsLanded,
        handoffs: combinedTelemetry.handoffs,
        throwsLaunched: combinedTelemetry.throwsLaunched,
        throwsCaught: combinedTelemetry.throwsCaught,
        throwsIntercepted: combinedTelemetry.throwsIntercepted,
        beaconsPlaced: combinedTelemetry.beaconsPlaced,
        beaconsSmashed: combinedTelemetry.beaconsSmashed,
        smokesThrown: combinedTelemetry.smokesThrown,
        bolasLanded: combinedTelemetry.bolasLanded,
        planksPlaced: combinedTelemetry.planksPlaced,
        planksDemoed: combinedTelemetry.planksDemoed,
        dirtDug: combinedTelemetry.dirtDug,
        radioSent: combinedTelemetry.radioSent,
        faults: combinedTelemetry.faults,
        illegalCommands: combinedTelemetry.illegalCommands,
      },
      lockerRoomEvents,
      roundPlans,
      radioTranscript: {
        ember: allRadioByTeam[0],
        tide: allRadioByTeam[1],
      },
      llmTotals: replay.llmTotals,
    };

    await mkdir(dirname(options.outSummaryPath), { recursive: true });
    await writeFile(options.outSummaryPath, JSON.stringify(summaryDoc, null, 2), 'utf-8');
    log(`Saved Bo5 summary to ${options.outSummaryPath}`);
  }

  log(
    `SERIES COMPLETE! Ember (${emberModel}) ${seriesScore[0]} - ${seriesScore[1]} Tide (${tideModel}) ` +
      `in ${roundSummaries.length} rounds (${allFrames.length} beats) | ` +
      `calls=${replay.llmTotals.totalCalls} fallbacks=${replay.llmTotals.fallbacks} | ` +
      `invariants=${invariantViolations === 0 ? 'PASS' : 'FAIL'} | wall=${(wallClockMs / 1000).toFixed(1)}s`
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

  const seed = Number(getArg('--seed') ?? 303);
  const emberModel = getArg('--ember-model') ?? EMBER_MODEL_DEFAULT;
  const tideModel = getArg('--tide-model') ?? TIDE_MODEL_DEFAULT;
  const baseDir = resolve(dirname(__filename), '../llm-runs');
  const outReplayPath = getArg('--out') ?? resolve(baseDir, 'live-4v4-bo5-luna-vs-haiku.json');
  const outSummaryPath = getArg('--summary') ?? resolve(baseDir, 'live-4v4-bo5-luna-vs-haiku-summary.json');

  runLiveV3Bo5Match({
    seed,
    emberModel,
    tideModel,
    outReplayPath,
    outSummaryPath,
    verbose: true,
  }).catch((err) => {
    console.error('Bo5 4v4 Luna vs Haiku match failed:', err);
    process.exit(1);
  });
}
