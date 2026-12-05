import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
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

export interface HuddleEntry {
  phase: 'kickoff' | 'halftime';
  beat: number;
  team: TeamId;
  teamName: 'Ember' | 'Tide';
  model: string;
  seatId: number;
  callsign: string;
  kit: KitId;
  announcement: string;
  plan: string;
  latencyMs: number;
  attempts: number;
  fallback: boolean;
  usage: ApiUsage;
}

export interface SeatTurnReceipt {
  beat: number;
  period: 1 | 2;
  seatId: number;
  callsign: string;
  team: TeamId;
  model: string;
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
}

export interface Live3v3ReplayRecord extends ReplayRecord {
  label: string;
  teamModels: [string, string];
  meta: {
    teamModels: [string, string];
    format: '3v3';
  };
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
    mode: 'live_3v3_cross_model';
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

export interface Live3v3Options {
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

const EMBER_MODEL_DEFAULT = 'gpt-6-luna';
const TIDE_MODEL_DEFAULT = 'claude-haiku-4-5';

const HUDDLE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['announcement', 'plan'],
  properties: {
    announcement: {
      type: 'string',
      description: 'Short, concrete natural-English huddle callout (<= 110 chars) stating your role and lane.',
    },
    plan: {
      type: 'string',
      description: 'Private tactical plan note for the next few turns (<= 200 chars).',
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
      description: 'Short private memory note for next turn (<= 200 chars).',
    },
  },
};

const SYSTEM_PROMPT =
  'You are an autonomous 3v3 Capture-the-Flag squad agent in Banner Run v2. Respond ONLY with a single valid JSON object matching the requested schema. No markdown fences, no prose outside JSON.';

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
  return 'INTERCEPTOR (speed 3, carry 3, vision 9, throw 6, ONLY kit that tags empty-handed intruders on own half, 2-tile lunge tag, bola slows enemy to speed 2 at range 4, 1 plank)';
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
          : `${params.prompt}\n\n[RETRY] Your previous JSON was invalid (${lastErr}). Output ONLY one raw JSON object without markdown fences.`;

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
// Fog-Safe River Summary & Curated Indexed Action Menu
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
    const laneName = z === 4 ? 'North z=4' : z === 11 ? 'Center-N z=11' : z === 12 ? 'Center-S z=12' : z === 19 ? 'South z=19' : `z=${z}`;
    if (planks === 4) {
      parts.push(`${laneName}: OPEN [${seen.join(' ')}]`);
    } else if (planks > 0 || keyRows.includes(z)) {
      parts.push(`${laneName}: ${voids.length > 0 ? `GAP@${voids.map((vx) => `(${vx},${z})`).join(',')}` : 'partial'} [${seen.join(' ')}]`);
    }
    if (parts.length >= 6) break;
  }
  return parts.length > 0 ? parts.join(' | ') : 'River x=22..25 not in sight yet.';
}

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

  // 1. Immediate combat & handoff ops
  for (const o of obs.options) {
    if (o.op === 'tag') {
      const target = playerById.get(o.target);
      const info = target
        ? `${callsignOf(target.id, target.kit)} (${target.kit} at (${target.x},${target.z})${target.carrying !== null ? ', CARRYING FLAG!' : ''})`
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
          ? ` [DESTROY BRIDGE z=${o.z}!]`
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

  // 3. Curated throws (up to 8 best)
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
      const mateBonus = nearMate && nearMate.d <= 3 ? (4 - nearMate.d) * 22 : 0;
      const score = adv * 5 + (crossesRiver ? 28 : 0) + mateBonus;
      const tags: string[] = [];
      if (adv > 0) tags.push(`+${adv} toward home`);
      if (crossesRiver) tags.push('CROSSES RIVER');
      if (nearMate && nearMate.d <= 4) tags.push(`${nearMate.cs} ${nearMate.d}t away`);
      return { o, score, note: tags.length > 0 ? ` [${tags.join(', ')}]` : '' };
    });
    scoredThrows.sort((a, b) => b.score - a.score);
    for (const st of scoredThrows.slice(0, 8)) {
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

  // 5. Up to 14 smart `go` destinations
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
      if (toHome) addGo(toHome, 'toward OWN pedestal (SCORE!)');
    }
    if (enemyFlag && enemyFlag.carrier === null) {
      const toEF = pickClosestGo(enemyFlag.x, enemyFlag.z);
      if (toEF) addGo(toEF, `toward enemy flag (${enemyFlag.x},${enemyFlag.z})`);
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

    // All 4 1-plank crossing bridgeheads (North z=4, Center z=11/12, South z=19)
    const crossings: Array<[number, number, string]> = [
      [obs.side === 0 ? 23 : 25, 4, 'North crossing z=4 (gap 24,4)'],
      [obs.side === 0 ? 23 : 25, 11, 'Center-N crossing z=11 (gap 24,11)'],
      [obs.side === 0 ? 22 : 24, 12, 'Center-S crossing z=12 (gap 23,12)'],
      [obs.side === 0 ? 22 : 24, 19, 'South crossing z=19 (gap 23,19)'],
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
      const d = manhattan(me.x, me.z, entry.cmd.x, entry.cmd.z);
      push(entry.cmd, `GO (${entry.cmd.x},${entry.cmd.z}) [${d}t: ${entry.reasons.slice(0, 2).join('; ')}]`);
    }
  }

  // 6. Always include `wait` (and `look` if no `go` moves exist)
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
// Symmetric Prompts (Identical for both Ember/Luna & Tide/Haiku!)
// ---------------------------------------------------------------------------

function buildHuddlePrompt(
  state: MatchState,
  seatId: number,
  phase: 'kickoff' | 'halftime',
  totalBeats: number
): string {
  const p = state.players[seatId]!;
  const obs = observeSeat(state, seatId);
  const teamName = teamNameOf(p.team);
  const cs = callsignOf(seatId, p.kit);
  const roster = state.players
    .filter((pl) => pl.team === p.team)
    .map((pl) => `  - ${callsignOf(pl.id, pl.kit)} (${kitTitle(pl.kit)}) at (${pl.x},${pl.z})${pl.id === seatId ? ' [YOU]' : ''}`)
    .join('\n');

  const isHalf2 = phase === 'halftime';
  return [
    `=== ${isHalf2 ? 'HALFTIME' : 'KICKOFF'} 3v3 TEAM HUDDLE (PRE-MOVE COORDINATION) ===`,
    `You are ${cs} (Seat ${seatId}, ${kitTitle(p.kit)}) on Team ${teamName} (Side ${obs.side}).`,
    `Kit: ${describeKit(p.kit)}`,
    `Map: BROKEN RIVER 3v3 (48x24) | Turn ${obs.beat}/${totalBeats} (${isHalf2 ? 'Half 2 — SIDES JUST SWAPPED!' : 'Half 1'}) | Score: Ember ${obs.score[0]} - Tide ${obs.score[1]}`,
    `Own pedestal: (${obs.home[0]},${obs.home[1]}) | Enemy pedestal: (${obs.enemyHome[0]},${obs.enemyHome[1]})`,
    `River chasm x=22..25 starts with ZERO complete bridges! 3 EQUAL spaced 1-plank crossings (ALL 100% destructible, ANY kit can finish a 1-plank gap with 1 plank!):`,
    `  - North Flank (z=4): missing 1 plank at (24,4)`,
    `  - Center-North (z=11): missing 1 plank at (24,11) | Center-South (z=12): missing 1 plank at (23,12)`,
    `  - South Flank (z=19): missing 1 plank at (23,19)`,
    `Engineers regen +1 plank every 5 beats & +1 demo every 8 beats! Carriers can THROW the flag up to 6-7 tiles (even over the river to a teammate!).`,
    '',
    `Your ${teamName} 3-Player Squad:`,
    roster,
    '',
    `Before Turn ${obs.beat} moves happen, announce ONE crisp, concrete lane/role plan to your 2 teammates (e.g. which crossing you will open/attack/defend/smoke/relay — use North/Center/South flanks to split the 1 enemy Interceptor!).`,
    'Return ONLY JSON: { "announcement": string (<=110 chars), "plan": string (<=200 chars) }.',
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
  const cs = callsignOf(me.id, me.kit);
  const halfLabel = obs.period === 1 ? `Half 1 (beats 0..${totalBeats / 2 - 1})` : `Half 2 (beats ${totalBeats / 2}..${totalBeats - 1})`;

  const allies = obs.players
    .filter((p) => p.team === obs.team && p.id !== me.id)
    .map((p) => `${callsignOf(p.id, p.kit)}(${p.kit})@(${p.x},${p.z})${p.carrying !== null ? '[CARRYING!]' : ''}${p.slowed ? '[SLOWED]' : ''}`);
  const enemies = obs.players
    .filter((p) => p.team !== obs.team)
    .map((p) => `${callsignOf(p.id, p.kit)}(${p.kit})@(${p.x},${p.z})${p.carrying !== null ? '[CARRYING!]' : ''}${p.slowed ? '[SLOWED]' : ''}`);
  const flags = obs.flags.map((f) => {
    const owner = f.team === obs.team ? 'OWN' : 'ENEMY';
    const st = f.carrier !== null ? `held by Seat ${f.carrier}` : f.airborne ? 'IN FLIGHT' : 'LOOSE/PEDESTAL';
    return `${owner} flag@(${f.x},${f.z}) [${st}]`;
  });
  const beacons = obs.beacons.map(
    (b) => `${b.team === obs.team ? 'OWN' : 'ENEMY'} beacon@(${b.x},${b.z}) hp=${b.hp}`
  );
  const smokes = obs.smokes.map((s) => `smoke@(${s.x},${s.z}) exp=${s.expiresTick}`);

  const relevantRadio = teamRadio
    .filter((m) => (m.huddle && m.beatSent === obs.beat) || (!m.huddle && m.beatSent >= obs.beat - 2 && m.beatSent < obs.beat))
    .slice(-10);
  const radioText =
    relevantRadio.length > 0
      ? relevantRadio
          .map((m) => {
            if (m.huddle) {
              const label = m.huddle === 'kickoff' ? 'Kickoff Huddle — LIVE' : 'Halftime Huddle — LIVE';
              return `  [${label}] ${m.callsign} (${kitTitle(m.kit)}): "${m.text}"`;
            }
            const age = obs.beat - m.beatSent;
            return `  [Sent Turn ${m.beatSent} (${age}s ago) · Current Turn ${obs.beat}] ${m.callsign} (${kitTitle(m.kit)}): "${m.text}"`;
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
    `You are ${cs} (Seat ${me.id}, Team ${teamName}, Side ${obs.side}) — ${describeKit(me.kit)}.`,
    `Clock: Turn ${obs.beat}/${totalBeats} (${halfLabel}) | Score: Ember ${obs.score[0]} - Tide ${obs.score[1]}`,
    `Own pedestal: (${obs.home[0]},${obs.home[1]}) | Enemy pedestal: (${obs.enemyHome[0]},${obs.enemyHome[1]}) | Own half: ${obs.side === 0 ? 'x<24' : 'x>=24'}`,
    `Broken River 3v3: 3 equal 1-plank crossings across x=22..25 — North z=4 gap@(24,4), Center z=11/12 gaps@(24,11)/(23,12), South z=19 gap@(23,19). ALL bridges destructible; score by carrying enemy flag onto (${obs.home[0]},${obs.home[1]})!`,
    '',
    `YOUR STATE: pos=(${me.x},${me.z}) facing=${me.facing} carrying=${me.carrying !== null ? `${teamNameOf(me.carrying)} FLAG!` : 'none'} | ${invParts.join(', ')}`,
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
    `Pick the smartest winning action! Use flanks, bridge builds/demos, smokes, relay throws/passes, and bola/lunge tags to SCORE and stop enemy caps. Coordinate sharply over team radio.`,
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

// ---------------------------------------------------------------------------
// Core 3v3 Luna vs Haiku Match Runner
// ---------------------------------------------------------------------------

export async function runLive3v3LunaVsHaiku(
  options: Live3v3Options = {}
): Promise<Live3v3ReplayRecord> {
  const wallStart = Date.now();
  const seed = options.seed ?? 202;
  const halfTicks = options.halfTicks ?? 400;
  const limit = options.limit ?? 800;
  const totalBeats = limit / 20;
  const emberModel = options.emberModel ?? EMBER_MODEL_DEFAULT;
  const tideModel = options.tideModel ?? TIDE_MODEL_DEFAULT;
  const timeoutMs = options.timeoutMs ?? 45_000;
  const verbose = options.verbose !== false;

  const log = (msg: string): void => {
    if (verbose) console.log(`[3v3 Luna-vs-Haiku seed=${seed}] ${msg}`);
  };

  const state = createMatch(seed, {
    family: 'broken_river',
    teamSize: 3,
    halfTicks,
    limit,
  });
  const totalSeats = state.players.length; // 6
  const initialConfig = structuredClone(state.config);
  const initialTiles = state.tiles.map((t) => ({ ...t }));
  const frames: ReplayFrame[] = [];
  let prevTiles = state.tiles.map((t) => ({ ...t }));

  const seatMemories: string[] = Array.from({ length: totalSeats }, () => '');
  const teamRadioHistory: [TeamRadioEntry[], TeamRadioEntry[]] = [[], []];
  const huddleEvents: HuddleEntry[] = [];
  const coachEvents: CoachEvent[] = [];
  const turnReceipts: SeatTurnReceipt[] = [];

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

  let invariantBeatsChecked = 0;
  let invariantViolations = 0;
  let zeroLeakChecksPassed = 0;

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

  // Pre-Move Team Huddle (runs all 6 agents in parallel!)
  const runTeamHuddle = async (phase: 'kickoff' | 'halftime'): Promise<void> => {
    const hBeat = state.turn;
    log(`=== ${phase.toUpperCase()} 3v3 HUDDLE (Beat ${hBeat} | Ember=${emberModel} vs Tide=${tideModel}) ===`);

    const results = await Promise.all(
      state.players.map(async (p) => {
        const seatId = p.id;
        const cs = callsignOf(seatId, p.kit);
        const prompt = buildHuddlePrompt(state, seatId, phase, totalBeats);
        const res = await callSeatModel<{ announcement: string; plan: string }>(
          p.team,
          prompt,
          'huddle_plan',
          HUDDLE_JSON_SCHEMA,
          (parsed) => {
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
                announcement: o.announcement.trim().slice(0, 110),
                plan: typeof o.plan === 'string' ? o.plan.trim().slice(0, 200) : '',
              },
            };
          }
        );

        const tm = teamMetrics[p.team];
        tm.totalCalls++;
        tm.huddleCalls++;
        if (res.attempts > 1) tm.retries += res.attempts - 1;
        tm.totalLatencyMs += res.latencyMs;
        tm.usage = addUsage(tm.usage, res.usage);

        const isFb = !res.ok || !res.value;
        if (isFb) tm.fallbacks++;

        const announcement =
          res.ok && res.value
            ? res.value.announcement
            : `${cs} (${kitTitle(p.kit)}) ready for ${teamNameOf(p.team)}!`;
        const plan = res.ok && res.value ? res.value.plan : announcement;
        seatMemories[seatId] = plan;

        const entry: HuddleEntry = {
          phase,
          beat: hBeat,
          team: p.team,
          teamName: teamNameOf(p.team),
          model: res.model,
          seatId,
          callsign: cs,
          kit: p.kit,
          announcement,
          plan,
          latencyMs: res.latencyMs,
          attempts: res.attempts,
          fallback: isFb,
          usage: res.usage,
        };
        return entry;
      })
    );

    results.sort((a, b) => a.seatId - b.seatId);
    for (const h of results) {
      huddleEvents.push(h);
      teamRadioHistory[h.team].push({
        beatSent: hBeat,
        seatId: h.seatId,
        callsign: h.callsign,
        kit: h.kit,
        text: h.announcement,
        huddle: phase,
      });
      log(`  [${phase} ${h.teamName}/${h.model} ${h.callsign}] "${h.announcement}" (${h.latencyMs}ms)`);
    }

    // Mirror Kickoff & Halftime 3-agent huddles into coachEvents for ctf-viewer Strategy Ribbon!
    for (const tId of [0, 1] as const) {
      const squad = results.filter((r) => r.team === tId);
      const tKits = [...state.config.kits[tId]];
      const modelName = tId === 0 ? emberModel : tideModel;
      const hHash = fnv1a64Hex(`${phase}-3v3-team-${tId}-${hBeat}`);
      coachEvents.push({
        index: coachEvents.length + 1,
        team: tId,
        beat: hBeat,
        tick: state.tick,
        period: state.period,
        trigger: phase,
        coachId: `3x_${modelName.replace(/[^a-z0-9]+/gi, '_')}`,
        directive: `${teamNameOf(tId)} (${modelName}) ${phase === 'kickoff' ? 'Kickoff' : 'Halftime'} Huddle: ${squad
          .map((s) => `${s.callsign}: ${s.announcement}`)
          .join(' | ')}`.slice(0, 300),
        rationale: squad.map((s) => `${s.callsign} (${kitTitle(s.kit)}): "${s.announcement}"`).join('\n'),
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

  // Kickoff Huddle right before Beat 0
  await runTeamHuddle('kickoff');

  // -------------------------------------------------------------------------
  // Main 40-Beat Loop (6 independent parallel API calls per beat!)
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
      const menu = curateActionMenu(obs);
      seatViews.push({ obs, menu });
    }

    const beatResults = await Promise.all(
      seatViews.map(async ({ obs, menu }, seatId) => {
        const cs = callsignOf(seatId, obs.self.kit);
        const prompt = buildSeatTurnPrompt(
          obs,
          menu,
          teamRadioHistory[obs.team],
          seatMemories[seatId] ?? '',
          totalBeats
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

        let chosenIndex: number;
        let cmd: SeatCommand;
        let message: string;
        let memory: string;
        let isFb = false;

        if (res.ok && res.value && menu[res.value.optionIndex]) {
          chosenIndex = res.value.optionIndex;
          cmd = menu[chosenIndex]!.cmd;
          message = res.value.message;
          memory = res.value.memory;
        } else {
          isFb = true;
          tm.fallbacks++;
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
          callsign: cs,
          team: obs.team,
          model: res.model,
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
          fallback: isFb,
          error: res.error,
          usage: res.usage,
        };
        return receipt;
      })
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
      log(`INVARIANT VIOLATION at beat ${beatIdx}: ${inv.violations.join('; ')}`);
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
      .map((e) => {
        const actorCs = e.actor !== undefined && state.players[e.actor]
          ? callsignOf(e.actor, state.players[e.actor]!.kit)
          : e.actor !== undefined ? `S${e.actor}` : '';
        return `${e.type}${actorCs ? `(${actorCs})` : ''}${e.x !== undefined ? `@(${e.x},${e.z})` : ''}`;
      })
      .join(', ');
    const fbBeat = beatResults.filter((r) => r.fallback).length;
    log(
      `Beat ${String(beatIdx).padStart(2, ' ')}/${totalBeats} [P${frame.period}] Ember ${state.score[0]} - ${state.score[1]} Tide | ` +
        `${((Date.now() - beatStart) / 1000).toFixed(1)}s${fbBeat > 0 ? ` fb=${fbBeat}` : ''}` +
        `${notable ? ` | ${notable}` : ''}`
    );

    // Halftime Huddle immediately after Period 2 transition (Beat 20)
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
  }

  const wallClockMs = Date.now() - wallStart;
  const winner: TeamId | 'draw' =
    state.score[0] > state.score[1] ? 0 : state.score[1] > state.score[0] ? 1 : 'draw';

  const replay: Live3v3ReplayRecord = {
    version: 'ctf.v2',
    label: `3v3 Live Showdown · Ember (${emberModel}) vs Tide (${tideModel}) · Broken River #${seed}`,
    seed: state.seed,
    family: initialConfig.family,
    config: structuredClone(initialConfig),
    initialTiles,
    controllerHashes: [
      fnv1a64Hex(`live3v3-ember-${emberModel}-${seed}`),
      fnv1a64Hex(`live3v3-tide-${tideModel}-${seed}`),
    ],
    finalScore: [state.score[0], state.score[1]],
    winner,
    finalHash: stateHash(state),
    telemetry: structuredClone(state.telemetry),
    frames,
    teamModels: [emberModel, tideModel],
    meta: {
      teamModels: [emberModel, tideModel],
      format: '3v3',
    },
    coach: {
      mode: `3v3 Cross-Model Live Showdown (Ember: ${emberModel} vs Tide: ${tideModel})`,
      emberCoach: `3x_${emberModel}`,
      tideCoach: `3x_${tideModel}`,
      kickoffDraft: {
        ember: [...initialConfig.kits[0]],
        tide: [...initialConfig.kits[1]],
      },
    },
    coachEvents,
    coachSummary: {
      coachedTeam: 0,
      coachId: `3v3_${emberModel}_vs_${tideModel}`,
      mode: 'live_3v3_cross_model',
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
    log(`Saved full replay to ${options.outReplayPath}`);
  }

  if (options.outSummaryPath) {
    const laneNameOf = (z: number): string =>
      z <= 6 ? 'North (z=4)' : z >= 17 ? 'South (z=19)' : z === 11 ? 'Center-N (z=11)' : z === 12 ? 'Center-S (z=12)' : `z=${z}`;

    const goals: Array<{
      beat: number;
      tick: number;
      period: 1 | 2;
      team: 'Ember' | 'Tide';
      model: string;
      seatId: number;
      callsign: string;
      scoreAfter: [number, number];
    }> = [];
    const bridgeActions: Array<{
      beat: number;
      period: 1 | 2;
      type: 'place' | 'demo';
      team: 'Ember' | 'Tide';
      model: string;
      seatId: number;
      callsign: string;
      x: number;
      z: number;
      lane: string;
    }> = [];
    const keyEvents: Array<{
      beat: number;
      period: 1 | 2;
      type: string;
      team?: 'Ember' | 'Tide';
      actor?: number;
      callsign?: string;
      target?: number;
      x?: number;
      z?: number;
      result?: string;
    }> = [];

    for (const f of frames) {
      for (const ev of f.events) {
        const actorP = ev.actor !== undefined ? state.players[ev.actor] : undefined;
        const cs = actorP ? callsignOf(actorP.id, actorP.kit) : undefined;
        if (ev.type === 'capture' && ev.team !== undefined) {
          goals.push({
            beat: f.beat,
            tick: ev.tick,
            period: f.period,
            team: teamNameOf(ev.team),
            model: ev.team === 0 ? emberModel : tideModel,
            seatId: ev.actor ?? -1,
            callsign: cs ?? `S${ev.actor}`,
            scoreAfter: f.score,
          });
        }
        if ((ev.type === 'place' || ev.type === 'demo') && ev.x !== undefined && ev.z !== undefined && ev.team !== undefined) {
          bridgeActions.push({
            beat: f.beat,
            period: f.period,
            type: ev.type,
            team: teamNameOf(ev.team),
            model: ev.team === 0 ? emberModel : tideModel,
            seatId: ev.actor ?? -1,
            callsign: cs ?? `S${ev.actor}`,
            x: ev.x,
            z: ev.z,
            lane: laneNameOf(ev.z),
          });
        }
        if (
          [
            'capture',
            'steal',
            'return',
            'drop',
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
            'void_fall',
          ].includes(ev.type)
        ) {
          keyEvents.push({
            beat: f.beat,
            period: f.period,
            type: ev.type,
            ...(ev.team !== undefined ? { team: teamNameOf(ev.team) } : {}),
            ...(ev.actor !== undefined ? { actor: ev.actor } : {}),
            ...(cs ? { callsign: cs } : {}),
            ...(ev.target !== undefined ? { target: ev.target } : {}),
            ...(ev.x !== undefined ? { x: ev.x } : {}),
            ...(ev.z !== undefined ? { z: ev.z } : {}),
            ...(ev.result ? { result: ev.result } : {}),
          });
        }
      }
    }

    const perSeatStats = state.players.map((p) => {
      const recs = turnReceipts.filter((r) => r.seatId === p.id);
      const opCounts: Record<string, number> = {};
      for (const r of recs) opCounts[r.command.op] = (opCounts[r.command.op] ?? 0) + 1;
      return {
        seatId: p.id,
        callsign: callsignOf(p.id, p.kit),
        team: teamNameOf(p.team),
        model: p.team === 0 ? emberModel : tideModel,
        kit: p.kit,
        turns: recs.length,
        fallbacks: recs.filter((r) => r.fallback).length,
        radioSent: recs.filter((r) => r.message.length > 0).length,
        avgLatencyMs:
          recs.length > 0 ? Math.round(recs.reduce((s, r) => s + r.latencyMs, 0) / recs.length) : 0,
        opCounts,
      };
    });

    const summaryDoc = {
      label: replay.label,
      seed: replay.seed,
      family: replay.family,
      format: '3v3',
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
      keyEvents,
      perSeatStats,
      radioTranscript: {
        ember: teamRadioHistory[0].map((m) => ({
          beat: m.beatSent,
          seatId: m.seatId,
          callsign: m.callsign,
          kit: m.kit,
          ...(m.huddle ? { huddle: m.huddle } : {}),
          text: m.text,
        })),
        tide: teamRadioHistory[1].map((m) => ({
          beat: m.beatSent,
          seatId: m.seatId,
          callsign: m.callsign,
          kit: m.kit,
          ...(m.huddle ? { huddle: m.huddle } : {}),
          text: m.text,
        })),
      },
      llmTotals: replay.llmTotals,
    };

    await mkdir(dirname(options.outSummaryPath), { recursive: true });
    await writeFile(options.outSummaryPath, JSON.stringify(summaryDoc, null, 2), 'utf-8');
    log(`Saved match summary to ${options.outSummaryPath}`);
  }

  log(
    `FINISHED! Score Ember (${emberModel}) ${replay.finalScore[0]} - ${replay.finalScore[1]} Tide (${tideModel}) | ` +
      `calls=${replay.llmTotals.totalCalls} fallbacks=${replay.llmTotals.fallbacks} | ` +
      `planks=[${replay.telemetry.planksPlaced[0]},${replay.telemetry.planksPlaced[1]}] ` +
      `demos=[${replay.telemetry.planksDemoed[0]},${replay.telemetry.planksDemoed[1]}] ` +
      `smokes=[${replay.telemetry.smokesThrown[0]},${replay.telemetry.smokesThrown[1]}] ` +
      `throws=[${replay.telemetry.throwsLaunched[0]},${replay.telemetry.throwsLaunched[1]}] ` +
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

  const seed = Number(getArg('--seed') ?? 202);
  const halfTicks = Number(getArg('--half-ticks') ?? 400);
  const limit = Number(getArg('--limit') ?? 800);
  const emberModel = getArg('--ember-model') ?? EMBER_MODEL_DEFAULT;
  const tideModel = getArg('--tide-model') ?? TIDE_MODEL_DEFAULT;
  const baseDir = resolve(dirname(__filename), '../llm-runs');
  const outReplayPath = getArg('--out') ?? resolve(baseDir, 'live-3v3-luna-vs-haiku.json');
  const outSummaryPath = getArg('--summary') ?? resolve(baseDir, 'live-3v3-luna-vs-haiku-summary.json');

  runLive3v3LunaVsHaiku({
    seed,
    halfTicks,
    limit,
    emberModel,
    tideModel,
    outReplayPath,
    outSummaryPath,
    verbose: true,
  }).catch((err) => {
    console.error('3v3 Luna vs Haiku match failed:', err);
    process.exit(1);
  });
}
