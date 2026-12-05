import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertZeroLeakObservation,
  checkInvariants,
  createMatch,
  fnv1a64Hex,
  isOnOwnHalf,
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
import type { CoachEvent } from './live-coach.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ApiUsage {
  inputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ModelCallResult<T> {
  ok: boolean;
  value: T | null;
  rawAssistantText: string;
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
  round?: number;
  team: TeamId;
  arrows: PlanArrow[];
}

export interface HuddleEntry {
  phase: 'kickoff' | 'halftime';
  beat: number;
  team: TeamId;
  teamName: 'Ember' | 'Tide';
  model: string;
  seatId: number;
  callsign: string;
  lane: 'north' | 'center' | 'south' | 'defend';
  target: [number, number];
  announcement: string;
  latencyMs: number;
  attempts: number;
  fallback: boolean;
  usage: ApiUsage;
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
  cacheHitRatePct: number;
}

export interface PureCtfReplayRecord extends ReplayRecord {
  label: string;
  teamModels: [string, string];
  meta: {
    teamModels: [string, string];
    format: 'pure-4v4';
    pureRules: true;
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
    mode: 'live_pure_4v4';
    interventions: number;
    patchesApplied: number;
    rollbacks: number;
    kitSwaps: number;
  };
  huddleEvents: HuddleEntry[];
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
    deterministicReplayVerified: boolean;
  };
}

export interface PureCtfOptions {
  seed?: number;
  halfTicks?: number;
  limit?: number;
  emberModel?: string;
  tideModel?: string;
  timeoutMs?: number;
  outReplayPath?: string;
  outSummaryPath?: string;
  verbose?: boolean;
}

interface TeamRadioEntry {
  beatSent: number;
  seatId: number;
  callsign: string;
  text: string;
  huddle?: 'kickoff' | 'halftime';
}

interface CuratedOption {
  index: number;
  cmd: SeatCommand;
  label: string;
}

// ---------------------------------------------------------------------------
// Constants & Static System Prompt (Cached Across All 30 Beats!)
// ---------------------------------------------------------------------------

const EMBER_MODEL_DEFAULT = 'gpt-6-luna';
const TIDE_MODEL_DEFAULT = 'claude-haiku-4-5';

const STATIC_SYSTEM_PROMPT = [
  'You are an autonomous 4v4 Pure Capture-the-Flag player in Banner Run (Broken River, 48x24 grid).',
  'All 8 players are UNIFORM: speed 4 (carrySpeed 3), vision 10, throwRange 6, tagRange 1, 1-HP (1 tag = KO), 2 planks (regen +1 every 5 beats, max 4), 2 demos (regen +1 every 6 beats, max 3).',
  '1 UNIVERSAL TAG RULE: ANY player can tag ANY enemy on your OWN half (1-tile reach, 1-beat cooldown). No classes, no smoke, no bola, no beacons, no powerups — ONLY pure verbs: go, tag, place, demo, pass, throw, wait (+ team radio).',
  'SIMULTANEOUS TURNS: All 8 players lock in 1 order at the same instant, then move/tag/throw simultaneously over the next 1 second. \'tag\' chases the target up to 4 tiles and hits if you come within 1 tile while they are on your half. \'throw\' lobs the flag up to 6 tiles ahead; a teammate on the landing tile catches it, an enemy within 1 tile intercepts it.',
  'BROKEN RIVER CROSSINGS (x=22..25): Starts with 0 complete bridges and 4 1-plank gaps — North z=4 gap (24,4), Center-N z=11 gap (24,11), Center-S z=12 gap (23,12), South z=19 gap (23,19). ALL bridge planks are destructible via demo and repairable via place! Bring enemy flag onto your own pedestal to SCORE!',
  '2D ASCII MAP LEGEND (x=9..38, z=2..21, strict fog-of-war): ?=fog, .=grass, ~=river(void), ==bridge plank, #=wall, E/T=Ember/Tide pedestals, 0..3=Ember seats, 4..7=Tide seats, @=YOU, *=loose flag.',
  'PERSISTENT MEMORY: You see your full prior conversation history across turns — remember your huddle commitments, track enemy positions across fog, avoid repeating failed loops, and coordinate actively with your 3 teammates via concise radio callouts!',
  'OUTPUT CONTRACT: Respond ONLY with a single valid raw JSON object matching the schema requested in the latest user message. No markdown fences, no text outside JSON.',
].join('\n');

const HUDDLE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['announcement', 'lane', 'target'],
  properties: {
    announcement: {
      type: 'string',
      description: 'Crisp 1-sentence tactical commitment to teammates (<= 110 chars).',
    },
    lane: {
      type: 'string',
      enum: ['north', 'center', 'south', 'defend'],
    },
    target: {
      type: 'array',
      minItems: 2,
      maxItems: 2,
      items: { type: 'integer' },
    },
  },
};

const TURN_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['optionIndex', 'message'],
  properties: {
    optionIndex: {
      type: 'integer',
      minimum: 0,
      description: 'Exact integer index from LEGAL ACTIONS menu.',
    },
    message: {
      type: 'string',
      description: 'Crisp natural English radio message to teammates (<= 110 chars).',
    },
  },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function emptyUsage(): ApiUsage {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
}

function addUsage(a: ApiUsage, b: ApiUsage): ApiUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningOutputTokens: a.reasoningOutputTokens + b.reasoningOutputTokens,
  };
}

function teamNameOf(team: TeamId): 'Ember' | 'Tide' {
  return team === 0 ? 'Ember' : 'Tide';
}

function callsignOf(seatId: number): string {
  return seatId < 4 ? `E${seatId}` : `T${seatId}`;
}

function relativeDirection(ax: number, az: number, bx: number, bz: number): string {
  const dx = bx - ax;
  const dz = bz - az;
  const d = Math.abs(dx) + Math.abs(dz);
  if (d === 0) return '0t HERE';
  const ns = dz < 0 ? 'N' : dz > 0 ? 'S' : '';
  const ew = dx > 0 ? 'E' : dx < 0 ? 'W' : '';
  return `${d}t ${ns}${ew}`;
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
// Multi-Turn Direct HTTP Clients (Persistent History + Prompt Caching!)
// ---------------------------------------------------------------------------

async function callOpenAiMultiTurn<T>(params: {
  model: string;
  history: readonly ChatTurn[];
  userPrompt: string;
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
      rawAssistantText: '',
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
      const latestContent =
        attempt === 1
          ? params.userPrompt
          : `${params.userPrompt}\n\n[RETRY] Previous output invalid (${lastErr}). Return ONLY valid JSON matching the exact schema.`;

      const inputMessages: ChatTurn[] = [
        ...params.history,
        { role: 'user', content: latestContent },
      ];

      const resp = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: params.model,
          reasoning: { effort: 'low' },
          instructions: STATIC_SYSTEM_PROMPT,
          input: inputMessages,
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
          cacheCreationTokens: Number(inDet?.cache_write_tokens ?? 0) || 0,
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
        rawAssistantText: JSON.stringify(checked.value),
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
    rawAssistantText: '',
    model: params.model,
    provider: 'openai',
    latencyMs: Date.now() - startedAt,
    attempts: maxAttempts,
    usage: totalUsage,
    error: lastErr || 'OpenAI call failed',
  };
}

async function callAnthropicMultiTurn<T>(params: {
  model: string;
  history: readonly ChatTurn[];
  userPrompt: string;
  timeoutMs: number;
  validate: (parsed: unknown) => { ok: true; value: T } | { ok: false; error: string };
}): Promise<ModelCallResult<T>> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return {
      ok: false,
      value: null,
      rawAssistantText: '',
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
      const latestContent =
        attempt === 1
          ? params.userPrompt
          : `${params.userPrompt}\n\n[RETRY] Previous JSON invalid (${lastErr}). Output ONLY one raw JSON object without markdown fences.`;

      // Attach cache_control: { type: 'ephemeral' } on the latest historical user turn!
      let lastHistUserIdx = -1;
      for (let i = params.history.length - 1; i >= 0; i--) {
        if (params.history[i]!.role === 'user') {
          lastHistUserIdx = i;
          break;
        }
      }

      const anthropicMessages: Array<{
        role: 'user' | 'assistant';
        content: string | Array<{ type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }>;
      }> = params.history.map((m, idx) =>
        idx === lastHistUserIdx
          ? {
              role: 'user',
              content: [{ type: 'text', text: m.content, cache_control: { type: 'ephemeral' } }],
            }
          : { role: m.role, content: m.content }
      );
      anthropicMessages.push({ role: 'user', content: latestContent });

      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: params.model,
          max_tokens: 260,
          temperature: 0.2,
          system: [
            {
              type: 'text',
              text: STATIC_SYSTEM_PROMPT,
              cache_control: { type: 'ephemeral' },
            },
          ],
          messages: anthropicMessages,
        }),
        signal: controller.signal,
      });

      const body = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      const u = body.usage as Record<string, unknown> | undefined;
      if (u) {
        const uncachedIn = Number(u.input_tokens ?? 0) || 0;
        const cacheCreate = Number(u.cache_creation_input_tokens ?? 0) || 0;
        const cacheRead = Number(u.cache_read_input_tokens ?? 0) || 0;
        totalUsage = addUsage(totalUsage, {
          inputTokens: uncachedIn + cacheCreate + cacheRead,
          cachedInputTokens: cacheRead,
          cacheCreationTokens: cacheCreate,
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
        rawAssistantText: JSON.stringify(checked.value),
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
    rawAssistantText: '',
    model: params.model,
    provider: 'anthropic',
    latencyMs: Date.now() - startedAt,
    attempts: maxAttempts,
    usage: totalUsage,
    error: lastErr || 'Anthropic call failed',
  };
}

// ---------------------------------------------------------------------------
// 2D Spatial ASCII Fog-of-War Map (x=9..38, z=2..21) + Relative Cues
// Strictly derived from zero-leak `obs`!
// ---------------------------------------------------------------------------

function renderAsciiFogMap(obs: SeatObservation): string {
  const MIN_X = 9;
  const MAX_X = 38;
  const MIN_Z = 2;
  const MAX_Z = 21;
  const W = MAX_X - MIN_X + 1; // 30
  const H = MAX_Z - MIN_Z + 1; // 20

  const grid: string[][] = Array.from({ length: H }, () => Array.from({ length: W }, () => '?'));

  for (const t of obs.tiles) {
    if (t.x < MIN_X || t.x > MAX_X || t.z < MIN_Z || t.z > MAX_Z) continue;
    const ch =
      t.kind === 'void'
        ? '~'
        : t.kind === 'plank'
          ? '='
          : t.kind === 'dirt' || t.kind === 'rock'
            ? '#'
            : '.';
    grid[t.z - MIN_Z]![t.x - MIN_X] = ch;
  }

  // Public static pedestal locations (E = Ember pedestal, T = Tide pedestal)
  const emberPed = obs.team === 0 ? obs.home : obs.enemyHome;
  const tidePed = obs.team === 1 ? obs.home : obs.enemyHome;
  const setChar = (x: number, z: number, ch: string): void => {
    if (x >= MIN_X && x <= MAX_X && z >= MIN_Z && z <= MAX_Z) {
      grid[z - MIN_Z]![x - MIN_X] = ch;
    }
  };
  setChar(emberPed[0], emberPed[1], 'E');
  setChar(tidePed[0], tidePed[1], 'T');

  // Visible loose flags
  for (const f of obs.flags) {
    if (f.carrier === null && !f.airborne) {
      const onPed = f.x === f.home[0] && f.z === f.home[1];
      if (!onPed) setChar(f.x, f.z, '*');
    }
  }

  // Visible players (0..7) and self (@)
  for (const pl of obs.players) {
    setChar(pl.x, pl.z, String(pl.id));
  }
  setChar(obs.self.x, obs.self.z, '@');

  const lines: string[] = ['   x:9    14   19 22 25  29   34  38'];
  for (let z = MIN_Z; z <= MAX_Z; z++) {
    lines.push(`${String(z).padStart(2, '0')}:  ${grid[z - MIN_Z]!.join('')}`);
  }
  return lines.join('\n');
}

function buildRelativeCues(obs: SeatObservation): string {
  const me = obs.self;
  const tileMap = new Map(obs.tiles.map((t) => [`${t.x},${t.z}`, t]));
  const cues: string[] = [];

  cues.push(
    `Own pedestal (${obs.home[0]},${obs.home[1]}): ${relativeDirection(me.x, me.z, obs.home[0], obs.home[1])} | Enemy pedestal (${obs.enemyHome[0]},${obs.enemyHome[1]}): ${relativeDirection(me.x, me.z, obs.enemyHome[0], obs.enemyHome[1])}`
  );

  // River crossings status strictly from visible obs.tiles
  const crossingSpecs: Array<[string, number, number]> = [
    ['North z=4', 24, 4],
    ['Center-N z=11', 24, 11],
    ['Center-S z=12', 23, 12],
    ['South z=19', 23, 19],
  ];
  const crossingLines: string[] = [];
  for (const [name, gx, gz] of crossingSpecs) {
    let seen = 0;
    let planks = 0;
    const voids: number[] = [];
    for (let x = 22; x <= 25; x++) {
      const t = tileMap.get(`${x},${gz}`);
      if (!t) continue;
      seen++;
      if (t.kind === 'plank') planks++;
      else if (t.kind === 'void') voids.push(x);
    }
    const status =
      seen === 0
        ? 'in fog'
        : planks === 4
          ? 'OPEN'
          : voids.length > 0
            ? `GAP@${voids.map((vx) => `(${vx},${gz})`).join(',')}`
            : `partial(${planks}/4 seen)`;
    crossingLines.push(`${name} (${gx},${gz}): ${relativeDirection(me.x, me.z, gx, gz)} [${status}]`);
  }
  cues.push(`Crossings: ${crossingLines.join(' | ')}`);

  // Visible enemies with relative cues & taggability
  const enemies = obs.players.filter((p) => p.team !== obs.team);
  if (enemies.length > 0) {
    const eStrs = enemies.map((e) => {
      const onOurs = isOnOwnHalf(obs.side, e.x);
      const carry = e.carrying !== null ? ` carrying ${teamNameOf(e.carrying)} flag` : '';
      return `${callsignOf(e.id)}${carry}@(${e.x},${e.z}): ${relativeDirection(me.x, me.z, e.x, e.z)} (${onOurs ? 'on OUR half — TAGGABLE!' : 'on enemy half'})`;
    });
    cues.push(`Visible Enemies: ${eStrs.join(' | ')}`);
  } else {
    cues.push('Visible Enemies: none in sight');
  }

  // Visible teammates with relative cues
  const allies = obs.players.filter((p) => p.team === obs.team && p.id !== me.id);
  if (allies.length > 0) {
    const aStrs = allies.map((a) => {
      const carry = a.carrying !== null ? ' [CARRYING ENEMY FLAG!]' : '';
      return `${callsignOf(a.id)}${carry}@(${a.x},${a.z}): ${relativeDirection(me.x, me.z, a.x, a.z)}`;
    });
    cues.push(`Visible Allies: ${aStrs.join(' | ')}`);
  } else {
    cues.push('Visible Allies: none in sight');
  }

  // Visible flags
  if (obs.flags.length > 0) {
    const fStrs = obs.flags.map((f) => {
      const owner = f.team === obs.team ? 'OWN flag' : 'ENEMY flag';
      const st =
        f.carrier !== null
          ? `held by ${callsignOf(f.carrier)}`
          : f.airborne
            ? 'IN FLIGHT'
            : f.x === f.home[0] && f.z === f.home[1]
              ? 'at pedestal'
              : 'LOOSE!';
      return `${owner}@(${f.x},${f.z}): ${relativeDirection(me.x, me.z, f.x, f.z)} [${st}]`;
    });
    cues.push(`Visible Flags: ${fStrs.join(' | ')}`);
  }

  return cues.join('\n');
}

// ---------------------------------------------------------------------------
// Curated Pure Action Menu (ONLY Pure Verbs!)
// ---------------------------------------------------------------------------

function curatePureActionMenu(obs: SeatObservation): CuratedOption[] {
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

  // 1. Tag & Pass
  for (const o of obs.options) {
    if (o.op === 'tag') {
      const target = playerById.get(o.target);
      const info = target
        ? `${callsignOf(target.id)}@(${target.x},${target.z}) [${relativeDirection(me.x, me.z, target.x, target.z)}${target.carrying !== null ? ', CARRYING FLAG!' : ''}]`
        : callsignOf(o.target);
      push(o, `TAG ${info}`);
    }
  }
  for (const o of obs.options) {
    if (o.op === 'pass') {
      const mate = playerById.get(o.target);
      const info = mate ? `${callsignOf(mate.id)}@(${mate.x},${mate.z})` : callsignOf(o.target);
      push(o, `PASS flag to ${info}`);
    }
  }

  // 2. Bridge Place & Demo
  for (const o of obs.options) {
    if (o.op === 'place') {
      let note = '';
      if (o.x >= 22 && o.x <= 25) {
        let rowPlanks = 0;
        for (let rx = 22; rx <= 25; rx++) {
          const rt = tileByCoord.get(`${rx},${o.z}`);
          if (rt && rt.kind === 'plank') rowPlanks++;
        }
        note = rowPlanks === 3 ? ' [COMPLETES BRIDGE!]' : ` [river z=${o.z}, ${rowPlanks + 1}/4]`;
      }
      push(o, `PLACE plank at (${o.x},${o.z})${note}`);
    }
  }
  for (const o of obs.options) {
    if (o.op === 'demo') {
      const note = o.x >= 22 && o.x <= 25 ? ` [CUT BRIDGE z=${o.z}]` : '';
      push(o, `DEMO plank at (${o.x},${o.z})${note}`);
    }
  }

  // 3. Curated Throws (up to 6 best)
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
        if (!nearMate || d < nearMate.d) nearMate = { cs: callsignOf(m.id), d };
      }
      const mateBonus = nearMate && nearMate.d <= 2 ? (3 - nearMate.d) * 32 : -12;
      const score = adv * 5 + (crossesRiver ? 28 : 0) + mateBonus;
      const tags: string[] = [];
      if (adv > 0) tags.push(`+${adv}t toward home`);
      if (crossesRiver) tags.push('CROSSES RIVER');
      if (nearMate && nearMate.d <= 3) tags.push(`${nearMate.cs} ${nearMate.d}t away`);
      else tags.push('no ally at landing');
      return { o, score, note: ` [${tags.join(', ')}]` };
    });
    scoredThrows.sort((a, b) => b.score - a.score);
    for (const st of scoredThrows.slice(0, 6)) {
      push(st.o, `THROW flag to (${st.o.x},${st.o.z})${st.note}`);
    }
  }

  // 4. Up to 14 smart `go` destinations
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

    if (me.carrying !== null) {
      const toHome = pickClosestGo(obs.home[0], obs.home[1]);
      if (toHome) addGo(toHome, 'SPRINT TO OWN PEDESTAL (SCORE!)');
    }
    if (enemyFlag && enemyFlag.carrier === null) {
      const toEF = pickClosestGo(enemyFlag.x, enemyFlag.z);
      if (toEF) addGo(toEF, `GRAB enemy flag (${enemyFlag.x},${enemyFlag.z})`);
    } else {
      const toEH = pickClosestGo(obs.enemyHome[0], obs.enemyHome[1]);
      if (toEH) addGo(toEH, 'toward enemy pedestal');
    }
    if (ownFlag && ownFlag.carrier === null && (ownFlag.x !== ownFlag.home[0] || ownFlag.z !== ownFlag.home[1])) {
      const toOF = pickClosestGo(ownFlag.x, ownFlag.z);
      if (toOF) addGo(toOF, `RETURN loose own flag (${ownFlag.x},${ownFlag.z})`);
    }
    if (enemyCarrier) {
      const toEC = pickClosestGo(enemyCarrier.x, enemyCarrier.z);
      if (toEC) addGo(toEC, `intercept carrier ${callsignOf(enemyCarrier.id)}`);
    }
    if (friendlyCarrier) {
      const dirSign = obs.side === 0 ? -1 : 1;
      const relayX = Math.max(2, Math.min(45, friendlyCarrier.x + dirSign * 5));
      const toRel = pickClosestGo(relayX, friendlyCarrier.z);
      if (toRel) addGo(toRel, `stage relay ahead of ${callsignOf(friendlyCarrier.id)}`);
    }

    const crossings: Array<[number, number, string]> = [
      [obs.side === 0 ? 23 : 25, 4, 'North z=4 gap(24,4)'],
      [obs.side === 0 ? 23 : 25, 11, 'Center-N z=11 gap(24,11)'],
      [obs.side === 0 ? 22 : 24, 12, 'Center-S z=12 gap(23,12)'],
      [obs.side === 0 ? 22 : 24, 19, 'South z=19 gap(23,19)'],
    ];
    for (const [cx, cz, label] of crossings) {
      const g = pickClosestGo(cx, cz);
      if (g) addGo(g, label);
    }

    if (me.carrying === null) {
      const toHome = pickClosestGo(obs.home[0], obs.home[1]);
      if (toHome) addGo(toHome, 'toward own pedestal');
    }

    const dirs: Array<[number, number, string]> = [
      [1, 0, 'full E'],
      [-1, 0, 'full W'],
      [0, -1, 'full N'],
      [0, 1, 'full S'],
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
      push(
        entry.cmd,
        `GO (${entry.cmd.x},${entry.cmd.z}) [${relativeDirection(me.x, me.z, entry.cmd.x, entry.cmd.z)}: ${entry.reasons.slice(0, 2).join('; ')}]`
      );
    }
  }

  const waitOpt = obs.options.find((o) => o.op === 'wait') ?? { op: 'wait' as const };
  push(waitOpt, 'WAIT (hold)');
  return menu;
}

// ---------------------------------------------------------------------------
// Prompt Builders (Ultra-Clean, Compact, 2D ASCII + Relative Cues!)
// ---------------------------------------------------------------------------

function buildHuddleUserPrompt(
  state: MatchState,
  seatId: number,
  phase: 'kickoff' | 'halftime',
  totalBeats: number
): string {
  const p = state.players[seatId]!;
  const obs = observeSeat(state, seatId);
  const teamName = teamNameOf(p.team);
  const cs = callsignOf(seatId);
  const roster = state.players
    .filter((pl) => pl.team === p.team)
    .map((pl) => `  - ${callsignOf(pl.id)} at (${pl.x},${pl.z})${pl.id === seatId ? ' [YOU]' : ''}`)
    .join('\n');

  const isHalf2 = phase === 'halftime';
  return [
    `=== ${isHalf2 ? 'HALFTIME' : 'KICKOFF'} TEAM HUDDLE (Turn ${obs.beat}/${totalBeats} | Score Ember ${obs.score[0]} - Tide ${obs.score[1]}) ===`,
    `You are ${cs} on Team ${teamName} (Side ${obs.side}${isHalf2 ? ' — SIDES JUST SWAPPED, existing bridges persist!' : ''}).`,
    `Own pedestal: (${obs.home[0]},${obs.home[1]}) | Enemy pedestal: (${obs.enemyHome[0]},${obs.enemyHome[1]}) | Own half: ${obs.side === 0 ? 'x<24' : 'x>=24'}.`,
    `Your 4-player uniform squad:`,
    roster,
    '',
    `Announce your lane & opening role to teammates before Turn ${obs.beat} moves happen!`,
    'Return ONLY JSON: { "announcement": string (<=110 chars), "lane": "north"|"center"|"south"|"defend", "target": [x, z] }.',
  ].join('\n');
}

function buildTurnUserPrompt(
  obs: SeatObservation,
  menu: CuratedOption[],
  teamRadio: TeamRadioEntry[],
  totalBeats: number
): string {
  const me = obs.self;
  const cs = callsignOf(me.id);
  const half = obs.period === 1 ? 'Half 1' : 'Half 2';

  const relevantRadio = teamRadio
    .filter((m) => (m.huddle && m.beatSent === obs.beat) || (!m.huddle && m.beatSent === obs.beat - 1))
    .slice(-8);
  const radioText =
    relevantRadio.length > 0
      ? relevantRadio
          .map((m) => {
            if (m.huddle) {
              return `  [${m.huddle === 'kickoff' ? 'Kickoff' : 'Halftime'} Huddle — LIVE] ${m.callsign}: "${m.text}"`;
            }
            return `  [Sent Turn ${m.beatSent} (1s ago)] ${m.callsign}: "${m.text}"`;
          })
          .join('\n')
      : '  (none)';

  const menuText = menu.map((m) => `  [${m.index}] ${m.label}`).join('\n');
  const statusFlags: string[] = [
    `pos=(${me.x},${me.z})`,
    `carrying=${me.carrying !== null ? `${teamNameOf(me.carrying)} FLAG!` : 'none'}`,
    `planks=${me.planks}`,
    `demos=${me.demos}`,
    `tagCD=${me.tagCooldown}`,
  ];
  if (me.wait > 0) statusFlags.push(`RESPAWNING(wait=${me.wait})`);

  return [
    `=== TURN ${obs.beat}/${totalBeats} (${half}) | Score Ember ${obs.score[0]} - Tide ${obs.score[1]} | ${cs} (Side ${obs.side}, own half ${obs.side === 0 ? 'x<24' : 'x>=24'}) ===`,
    `STATUS: ${statusFlags.join(' | ')}`,
    `MAP (x=9..38, z=2..21):`,
    renderAsciiFogMap(obs),
    `CUES:`,
    buildRelativeCues(obs),
    `TEAM RADIO:`,
    radioText,
    `LEGAL ACTIONS:`,
    menuText,
    'Return ONLY JSON: { "optionIndex": integer, "message": string (<=110 chars) }.',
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
    if (mid[0] !== tx || mid[1] !== tz) pts.push(mid);
  }
  if (tx !== spawn[0] || tz !== spawn[1]) pts.push([tx, tz]);
  return pts;
}

// ---------------------------------------------------------------------------
// Core Pure 4v4 Persistent-History Match Runner
// ---------------------------------------------------------------------------

export async function runLivePure4v4Match(
  options: PureCtfOptions = {}
): Promise<PureCtfReplayRecord> {
  const wallStart = Date.now();
  const seed = options.seed ?? 404;
  const halfTicks = options.halfTicks ?? 300;
  const limit = options.limit ?? 600;
  const totalBeats = limit / 20;
  const emberModel = options.emberModel ?? EMBER_MODEL_DEFAULT;
  const tideModel = options.tideModel ?? TIDE_MODEL_DEFAULT;
  const timeoutMs = options.timeoutMs ?? 45_000;
  const verbose = options.verbose !== false;

  const log = (msg: string): void => {
    if (verbose) console.log(`[Pure4v4 seed=${seed}] ${msg}`);
  };

  const state = createMatch(seed, {
    family: 'broken_river',
    teamSize: 4,
    pureRules: true,
    halfTicks,
    limit,
  });
  const totalSeats = state.players.length; // 8
  const initialConfig = structuredClone(state.config);
  const initialTiles = state.tiles.map((t) => ({ ...t }));
  const frames: ReplayFrame[] = [];
  let prevTiles = state.tiles.map((t) => ({ ...t }));

  // Persistent multi-turn conversation history per agent (grows cleanly across all 30 beats!)
  const agentHistory: ChatTurn[][] = Array.from({ length: totalSeats }, () => []);
  const teamRadioHistory: [TeamRadioEntry[], TeamRadioEntry[]] = [[], []];
  const huddleEvents: HuddleEntry[] = [];
  const roundPlans: RoundPlan[] = [];
  const coachEvents: CoachEvent[] = [];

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
      cacheHitRatePct: 0,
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
      cacheHitRatePct: 0,
    },
  ];

  let invariantBeatsChecked = 0;
  let invariantViolations = 0;
  let zeroLeakChecksPassed = 0;

  const callSeatModel = async <T,>(
    seatId: number,
    team: TeamId,
    userPrompt: string,
    schemaName: string,
    jsonSchema: Record<string, unknown>,
    validate: (parsed: unknown) => { ok: true; value: T } | { ok: false; error: string }
  ): Promise<ModelCallResult<T>> => {
    const history = agentHistory[seatId]!;
    if (team === 0) {
      return callOpenAiMultiTurn({
        model: emberModel,
        history,
        userPrompt,
        schemaName,
        jsonSchema,
        timeoutMs,
        validate,
      });
    }
    return callAnthropicMultiTurn({
      model: tideModel,
      history,
      userPrompt,
      timeoutMs,
      validate,
    });
  };

  // Pre-Move Team Huddle (Kickoff Beat 0 & Halftime Beat 15) — stored directly in persistent history!
  const runTeamHuddle = async (phase: 'kickoff' | 'halftime'): Promise<void> => {
    const hBeat = state.turn;
    log(`=== ${phase.toUpperCase()} PURE 4v4 HUDDLE (Beat ${hBeat} | Ember=${emberModel} vs Tide=${tideModel}) ===`);

    const results = await Promise.all(
      state.players.map(async (p) => {
        const seatId = p.id;
        const cs = callsignOf(seatId);
        const prompt = buildHuddleUserPrompt(state, seatId, phase, totalBeats);
        const res = await callSeatModel<{
          announcement: string;
          lane: 'north' | 'center' | 'south' | 'defend';
          target: [number, number];
        }>(seatId, p.team, prompt, 'pure_huddle', HUDDLE_JSON_SCHEMA, (parsed) => {
          if (!parsed || typeof parsed !== 'object') return { ok: false, error: 'Must be JSON object' };
          const o = parsed as Record<string, unknown>;
          if (typeof o.announcement !== 'string' || !o.announcement.trim()) {
            return { ok: false, error: 'announcement must be non-empty string' };
          }
          const lane = o.lane;
          if (lane !== 'north' && lane !== 'center' && lane !== 'south' && lane !== 'defend') {
            return { ok: false, error: 'invalid lane' };
          }
          if (!Array.isArray(o.target) || o.target.length !== 2 || typeof o.target[0] !== 'number' || typeof o.target[1] !== 'number') {
            return { ok: false, error: 'target must be [x, z]' };
          }
          return {
            ok: true,
            value: {
              announcement: o.announcement.trim().slice(0, 110),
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

        const announcement = res.ok && res.value ? res.value.announcement : `${cs} ready!`;
        const lane = res.ok && res.value ? res.value.lane : p.z < 10 ? 'north' : p.z > 14 ? 'south' : 'center';
        const target: [number, number] =
          res.ok && res.value ? res.value.target : [state.flags[1 - p.team].home[0], state.flags[1 - p.team].home[1]];

        // Append turn to persistent multi-turn conversation history!
        agentHistory[seatId]!.push({ role: 'user', content: prompt });
        agentHistory[seatId]!.push({
          role: 'assistant',
          content: res.ok && res.rawAssistantText ? res.rawAssistantText : JSON.stringify({ announcement, lane, target }),
        });

        return {
          phase,
          beat: hBeat,
          team: p.team,
          teamName: teamNameOf(p.team),
          model: res.model,
          seatId,
          callsign: cs,
          lane,
          target,
          announcement,
          latencyMs: res.latencyMs,
          attempts: res.attempts,
          fallback: isFb,
          usage: res.usage,
        } satisfies HuddleEntry;
      })
    );

    results.sort((a, b) => a.seatId - b.seatId);
    for (const h of results) {
      huddleEvents.push(h);
      teamRadioHistory[h.team].push({
        beatSent: hBeat,
        seatId: h.seatId,
        callsign: h.callsign,
        text: h.announcement,
        huddle: phase,
      });
      log(`  [${phase} ${h.teamName}/${h.model} ${h.callsign} -> ${h.lane}@(${h.target[0]},${h.target[1]})] "${h.announcement}" (${h.latencyMs}ms)`);
    }

    for (const tId of [0, 1] as const) {
      const squad = results.filter((r) => r.team === tId);
      const arrows: PlanArrow[] = squad.map((h) => {
        const pl = state.players[h.seatId]!;
        return {
          seatId: h.seatId,
          kit: pl.kit,
          label: `${h.callsign} · ${h.lane.toUpperCase()}`,
          points: buildChalkboardPoints([pl.x, pl.z], h.lane, h.target, pl.side),
        };
      });
      roundPlans.push({
        beat: hBeat,
        round: phase === 'kickoff' ? 1 : 2,
        team: tId,
        arrows,
      });

      const modelName = tId === 0 ? emberModel : tideModel;
      const hHash = fnv1a64Hex(`pure4v4-${phase}-team-${tId}-${hBeat}`);
      coachEvents.push({
        index: coachEvents.length + 1,
        team: tId,
        beat: hBeat,
        tick: state.tick,
        period: state.period,
        trigger: phase,
        coachId: `4x_${modelName.replace(/[^a-z0-9]+/gi, '_')}`,
        directive: `${teamNameOf(tId)} (${modelName}) ${phase === 'kickoff' ? 'Kickoff' : 'Halftime'} Huddle: ${squad
          .map((s) => `${s.callsign}[${s.lane}]: ${s.announcement}`)
          .join(' | ')}`.slice(0, 320),
        rationale: squad.map((s) => `${s.callsign} (${s.lane} -> ${s.target[0]},${s.target[1]}): "${s.announcement}"`).join('\n'),
        kitsBefore: [...state.config.kits[tId]],
        kitsAfter: [...state.config.kits[tId]],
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

  await runTeamHuddle('kickoff');

  // -------------------------------------------------------------------------
  // Main 30-Beat Persistent-Conversation Loop
  // -------------------------------------------------------------------------
  while (!state.done) {
    const beatIdx = state.turn;
    const beatStart = Date.now();
    const eventStart = state.events.length;

    const seatViews: Array<{ obs: SeatObservation; menu: CuratedOption[] }> = [];
    for (let seatId = 0; seatId < totalSeats; seatId++) {
      const obs = observeSeat(state, seatId);
      assertZeroLeakObservation(state, seatId, obs);
      zeroLeakChecksPassed++;
      const menu = curatePureActionMenu(obs);
      seatViews.push({ obs, menu });
    }

    const beatResults = await Promise.all(
      seatViews.map(async ({ obs, menu }, seatId) => {
        const cs = callsignOf(seatId);
        const prompt = buildTurnUserPrompt(obs, menu, teamRadioHistory[obs.team], totalBeats);
        const res = await callSeatModel<{ optionIndex: number; message: string }>(
          seatId,
          obs.team,
          prompt,
          'pure_turn',
          TURN_JSON_SCHEMA,
          (parsed) => {
            if (!parsed || typeof parsed !== 'object') return { ok: false, error: 'Must be JSON object' };
            const o = parsed as Record<string, unknown>;
            const idx = o.optionIndex;
            if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= menu.length) {
              return { ok: false, error: `optionIndex must be integer in 0..${menu.length - 1}, got ${String(idx)}` };
            }
            return {
              ok: true,
              value: {
                optionIndex: idx,
                message: typeof o.message === 'string' ? o.message.trim().slice(0, 110) : '',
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

        let chosenIndex: number;
        let cmd: SeatCommand;
        let message: string;
        let isFb = false;

        if (res.ok && res.value && menu[res.value.optionIndex]) {
          chosenIndex = res.value.optionIndex;
          cmd = menu[chosenIndex]!.cmd;
          message = res.value.message;
        } else {
          isFb = true;
          tm.fallbacks++;
          const fb = chooseSafeFallback(obs, menu);
          chosenIndex = fb.index;
          cmd = fb.cmd;
          message = '';
        }

        // Persist the EXACT turn prompt + chosen JSON into this agent's multi-turn conversation history!
        agentHistory[seatId]!.push({ role: 'user', content: prompt });
        agentHistory[seatId]!.push({
          role: 'assistant',
          content: res.ok && res.rawAssistantText ? res.rawAssistantText : JSON.stringify({ optionIndex: chosenIndex, message }),
        });

        return {
          seatId,
          callsign: cs,
          team: obs.team,
          command: cmd,
          message,
          fallback: isFb,
          cachedIn: res.usage.cachedInputTokens,
          totalIn: res.usage.inputTokens,
        };
      })
    );

    const allOrders: SeatDecision[] = beatResults.map((r) =>
      r.message ? { command: r.command, message: r.message } : { command: r.command }
    );

    for (const r of beatResults) {
      if (r.message) {
        teamRadioHistory[r.team].push({
          beatSent: beatIdx,
          seatId: r.seatId,
          callsign: r.callsign,
          text: r.message,
        });
      }
    }

    stepBeat(state, allOrders);

    const inv = checkInvariants(state);
    invariantBeatsChecked++;
    if (!inv.ok) {
      invariantViolations += inv.violations.length;
      log(`INVARIANT VIOLATION b${beatIdx}: ${inv.violations.join('; ')}`);
    }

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
      .filter((e) => e.type !== 'respawn')
      .map((e) => `${e.type}${e.actor !== undefined ? `(${callsignOf(e.actor)})` : ''}${e.x !== undefined ? `@(${e.x},${e.z})` : ''}`)
      .join(', ');
    const fbCount = beatResults.filter((r) => r.fallback).length;
    const beatCached = beatResults.reduce((s, r) => s + r.cachedIn, 0);
    const beatIn = beatResults.reduce((s, r) => s + r.totalIn, 0);
    const cachePct = beatIn > 0 ? Math.round((beatCached / beatIn) * 100) : 0;
    log(
      `Beat ${String(beatIdx).padStart(2, ' ')}/${totalBeats} [P${frame.period}] Ember ${state.score[0]} - ${state.score[1]} Tide | ` +
        `${((Date.now() - beatStart) / 1000).toFixed(1)}s cache=${cachePct}%${fbCount > 0 ? ` fb=${fbCount}` : ''}` +
        `${notable ? ` | ${notable}` : ''}`
    );

    if (state.period === 2 && state.tick === state.config.halfTicks && !state.done) {
      await runTeamHuddle('halftime');
    }
  }

  // -------------------------------------------------------------------------
  // Independent Deterministic Replay Verification
  // -------------------------------------------------------------------------
  const verifyState = createMatch(seed, initialConfig);
  let hashMismatches = 0;
  let replayInvViolations = 0;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]!;
    stepBeat(verifyState, f.orders);
    const inv = checkInvariants(verifyState);
    if (!inv.ok) replayInvViolations += inv.violations.length;
    if (stateHash(verifyState) !== f.stateHash) hashMismatches++;
  }
  const deterministicReplayVerified =
    hashMismatches === 0 &&
    replayInvViolations === 0 &&
    stateHash(verifyState) === stateHash(state);

  for (const tm of teamMetrics) {
    tm.avgLatencyMs = tm.totalCalls > 0 ? Math.round(tm.totalLatencyMs / tm.totalCalls) : 0;
    tm.cacheHitRatePct =
      tm.usage.inputTokens > 0
        ? Math.round((tm.usage.cachedInputTokens / tm.usage.inputTokens) * 1000) / 10
        : 0;
  }

  const wallClockMs = Date.now() - wallStart;
  const winner: TeamId | 'draw' =
    state.score[0] > state.score[1] ? 0 : state.score[1] > state.score[0] ? 1 : 'draw';

  const replay: PureCtfReplayRecord = {
    version: 'ctf.v2',
    label: `Pure 4v4 CTF · Ember (${emberModel}) vs Tide (${tideModel}) · Broken River #${seed}`,
    seed: state.seed,
    family: initialConfig.family,
    config: structuredClone(initialConfig),
    initialTiles,
    controllerHashes: [
      fnv1a64Hex(`pure4v4-ember-${emberModel}-${seed}`),
      fnv1a64Hex(`pure4v4-tide-${tideModel}-${seed}`),
    ],
    finalScore: [state.score[0], state.score[1]],
    winner,
    finalHash: stateHash(state),
    telemetry: structuredClone(state.telemetry),
    frames,
    teamModels: [emberModel, tideModel],
    meta: {
      teamModels: [emberModel, tideModel],
      format: 'pure-4v4',
      pureRules: true,
    },
    roundPlans,
    coach: {
      mode: `Pure 4v4 CTF · Persistent Multi-Turn Agents (Ember: ${emberModel} vs Tide: ${tideModel})`,
      emberCoach: `4x_${emberModel}`,
      tideCoach: `4x_${tideModel}`,
      kickoffDraft: {
        ember: [...initialConfig.kits[0]],
        tide: [...initialConfig.kits[1]],
      },
    },
    coachEvents,
    coachSummary: {
      coachedTeam: 0,
      coachId: `pure_4v4_${emberModel}_vs_${tideModel}`,
      mode: 'live_pure_4v4',
      interventions: coachEvents.length,
      patchesApplied: 0,
      rollbacks: 0,
      kitSwaps: 0,
    },
    huddleEvents,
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
      deterministicReplayVerified,
    },
  };

  if (options.outReplayPath) {
    await mkdir(dirname(options.outReplayPath), { recursive: true });
    await writeFile(options.outReplayPath, JSON.stringify(replay), 'utf-8');
    log(`Saved replay to ${options.outReplayPath}`);
  }

  if (options.outSummaryPath) {
    const goals: Array<{ beat: number; period: 1 | 2; team: 'Ember' | 'Tide'; callsign: string; scoreAfter: [number, number] }> = [];
    const bridgeActions: Array<{ beat: number; period: 1 | 2; type: 'place' | 'demo'; team: 'Ember' | 'Tide'; callsign: string; x: number; z: number }> = [];
    const keyEvents: Array<{ beat: number; period: 1 | 2; type: string; team?: 'Ember' | 'Tide'; callsign?: string; x?: number; z?: number }> = [];

    for (const f of frames) {
      for (const ev of f.events) {
        const cs = ev.actor !== undefined ? callsignOf(ev.actor) : undefined;
        if (ev.type === 'capture' && ev.team !== undefined) {
          goals.push({
            beat: f.beat,
            period: f.period,
            team: teamNameOf(ev.team),
            callsign: cs ?? '?',
            scoreAfter: f.score,
          });
        }
        if ((ev.type === 'place' || ev.type === 'demo') && ev.x !== undefined && ev.z !== undefined && ev.team !== undefined) {
          bridgeActions.push({
            beat: f.beat,
            period: f.period,
            type: ev.type,
            team: teamNameOf(ev.team),
            callsign: cs ?? '?',
            x: ev.x,
            z: ev.z,
          });
        }
        if (['capture', 'steal', 'return', 'drop', 'tag', 'throw', 'catch', 'intercept', 'pass', 'place', 'demo', 'void_fall'].includes(ev.type)) {
          keyEvents.push({
            beat: f.beat,
            period: f.period,
            type: ev.type,
            ...(ev.team !== undefined ? { team: teamNameOf(ev.team) } : {}),
            ...(cs ? { callsign: cs } : {}),
            ...(ev.x !== undefined ? { x: ev.x } : {}),
            ...(ev.z !== undefined ? { z: ev.z } : {}),
          });
        }
      }
    }

    const summaryDoc = {
      label: replay.label,
      seed: replay.seed,
      family: replay.family,
      format: 'pure-4v4',
      pureRules: true,
      teamModels: [emberModel, tideModel],
      beats: frames.length,
      finalScore: { ember: replay.finalScore[0], tide: replay.finalScore[1] },
      winner: replay.winner === 0 ? `Ember (${emberModel})` : replay.winner === 1 ? `Tide (${tideModel})` : 'Draw',
      finalHash: replay.finalHash,
      invariantChecks: replay.invariantChecks,
      goals,
      bridgeActions,
      verbs: {
        captures: replay.telemetry.captures,
        steals: replay.telemetry.steals,
        returns: replay.telemetry.returns,
        tagsLanded: replay.telemetry.tagsLanded,
        handoffs: replay.telemetry.handoffs,
        throwsLaunched: replay.telemetry.throwsLaunched,
        throwsCaught: replay.telemetry.throwsCaught,
        throwsIntercepted: replay.telemetry.throwsIntercepted,
        planksPlaced: replay.telemetry.planksPlaced,
        planksDemoed: replay.telemetry.planksDemoed,
        radioSent: replay.telemetry.radioSent,
        faults: replay.telemetry.faults,
        illegalCommands: replay.telemetry.illegalCommands,
      },
      huddles: huddleEvents,
      roundPlans,
      keyEvents,
      radioTranscript: {
        ember: teamRadioHistory[0].map((m) => ({
          beat: m.beatSent,
          callsign: m.callsign,
          ...(m.huddle ? { huddle: m.huddle } : {}),
          text: m.text,
        })),
        tide: teamRadioHistory[1].map((m) => ({
          beat: m.beatSent,
          callsign: m.callsign,
          ...(m.huddle ? { huddle: m.huddle } : {}),
          text: m.text,
        })),
      },
      llmTotals: replay.llmTotals,
    };

    await mkdir(dirname(options.outSummaryPath), { recursive: true });
    await writeFile(options.outSummaryPath, JSON.stringify(summaryDoc, null, 2), 'utf-8');
    log(`Saved summary to ${options.outSummaryPath}`);
  }

  log(
    `FINISHED! Ember (${emberModel}) ${replay.finalScore[0]} - ${replay.finalScore[1]} Tide (${tideModel}) | ` +
      `calls=${replay.llmTotals.totalCalls} fallbacks=${replay.llmTotals.fallbacks} | ` +
      `cache=[Luna ${teamMetrics[0].cacheHitRatePct}%, Haiku ${teamMetrics[1].cacheHitRatePct}%] | ` +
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

  const seed = Number(getArg('--seed') ?? 404);
  const halfTicks = Number(getArg('--half-ticks') ?? 300);
  const limit = Number(getArg('--limit') ?? 600);
  const emberModel = getArg('--ember-model') ?? EMBER_MODEL_DEFAULT;
  const tideModel = getArg('--tide-model') ?? TIDE_MODEL_DEFAULT;
  const baseDir = resolve(dirname(__filename), '../llm-runs');
  const outReplayPath = getArg('--out') ?? resolve(baseDir, 'live-pure-4v4-ctf.json');
  const outSummaryPath = getArg('--summary') ?? resolve(baseDir, 'live-pure-4v4-summary.json');

  runLivePure4v4Match({
    seed,
    halfTicks,
    limit,
    emberModel,
    tideModel,
    outReplayPath,
    outSummaryPath,
    verbose: true,
  }).catch((err) => {
    console.error('Pure 4v4 CTF match failed:', err);
    process.exit(1);
  });
}
