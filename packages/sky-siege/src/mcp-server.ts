#!/usr/bin/env node
/**
 * Sky Siege — Zero-Dependency Node 22 8-Seat Barrier-Synchronized Streamable HTTP MCP Server.
 *
 * Endpoints:
 *   - GET  /health
 *   - POST /mcp/seat/0 .. /mcp/seat/7
 *       Red    (Team 0): Seat 0 (R0), Seat 1 (R1)
 *       Blue   (Team 1): Seat 2 (B2), Seat 3 (B3)
 *       Green  (Team 2): Seat 4 (G4), Seat 5 (G5)
 *       Yellow (Team 3): Seat 6 (Y6), Seat 7 (Y7)
 *
 * Exposes ONLY 3 tools to every seat:
 *   - `ss_rules`
 *   - `ss_observe`
 *   - `ss_step({ op, x?, z?, target?, item?, amount?, chat_team?, chat_all? })`
 *
 * Strict guarantees:
 *   - Zero-leak fog-of-war (`observeSeat` + `assertZeroLeakObservation` on every observation)
 *   - Eliminated seats immediately receive `done: true` and are auto-filled with `wait`
 *   - Chat sanitizer strips `antml:` trailers and stray quotes
 *   - Atomically writes `skysiege-replay.json`, `skysiege-summary.json`, and `events.jsonl` on every beat
 */

import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { dirname, join } from 'node:path';
import {
  assertStateInvariants,
  computeStandings,
  computeStateHash,
  createMatchState,
  sanitizeChatText,
  stepBeat,
} from './engine.ts';
import { assertZeroLeakObservation, observeSeat, renderSeatHudText } from './fog.ts';
import { CENTER_GOLD_PADS, TEAM_ISLANDS } from './map-gen.ts';
import { computeMatchTelemetry, createReplayRecorder, type ReplayRecorder } from './replay.ts';
import {
  SEAT_COUNT,
  SEAT_TAGS,
  SHOP_COSTS,
  TEAM_NAMES,
  teamOfSeat,
  teammateOfSeat,
  type ActionOp,
  type MatchEvent,
  type MatchState,
  type SeatAction,
  type SeatId,
  type ShopItemId,
  type SkySiegeConfig,
  type TeamId,
} from './types.ts';

const ANTHROPIC_RESULT_META = { 'anthropic/maxResultSizeChars': 500_000 };
const MAX_BODY_BYTES = 1_048_576;

export interface SkySiegeServerConfig {
  host: string;
  port: number;
  outputDir: string;
  seed: number;
  configOverrides?: Partial<SkySiegeConfig>;
  teamModels: readonly [string, string, string, string];
  barrierTimeoutMs: number;
  quiet?: boolean;
}

interface PendingSeatSubmission {
  beat: number;
  seatId: SeatId;
  action: SeatAction;
  warnings: string[];
  resolve: (payload: string) => void;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

function appendJsonl(filePath: string, entry: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  appendFileSync(filePath, JSON.stringify(entry) + '\n', 'utf8');
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        rejectBody(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectBody);
  });
}

function isSeatPermanentlyEliminated(state: MatchState, seatId: SeatId): boolean {
  const p = state.players[seatId]!;
  return p.status === 'eliminated' || (p.status !== 'alive' && !state.beds[p.team]!.alive);
}

// ============================================================================
// Forgiving Argument Parser for `ss_step`
// ============================================================================

const OP_ALIASES: Readonly<Record<string, ActionOp>> = {
  move: 'move',
  walk: 'move',
  goto: 'move',
  go: 'move',
  bridge: 'bridge',
  build: 'bridge',
  attack: 'attack',
  hit: 'attack',
  strike: 'attack',
  fight: 'attack',
  break_bed: 'attack',
  breakbed: 'attack',
  break: 'break',
  trap: 'break',
  cut: 'break',
  mine: 'break',
  bomb: 'bomb',
  tnt: 'bomb',
  blast: 'bomb',
  explode: 'bomb',
  buy: 'buy',
  shop: 'buy',
  purchase: 'buy',
  give: 'give',
  share: 'give',
  send: 'give',
  pass: 'give',
  wait: 'wait',
  hold: 'wait',
  noop: 'wait',
  stay: 'wait',
};

const ITEM_ALIASES: Readonly<Record<string, ShopItemId>> = {
  sword: 'sword',
  gold_sword: 'sword',
  goldsword: 'sword',
  shield: 'shield',
  bed_shield: 'shield',
  bedshield: 'shield',
  bomb: 'bomb',
  bombs: 'bomb',
  tnt: 'bomb',
};

function parseFiniteNum(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

export function parseSkySiegeStepArgs(raw: Record<string, unknown>): {
  action: SeatAction;
  warnings: string[];
} {
  const warnings: string[] = [];
  const rawOp = String(raw.op ?? 'wait').trim().toLowerCase();
  let op = OP_ALIASES[rawOp];
  if (!op) {
    warnings.push(`Unknown op "${rawOp}", defaulted to wait`);
    op = 'wait';
  }

  const x = parseFiniteNum(raw.x);
  const z = parseFiniteNum(raw.z);
  const amount = parseFiniteNum(raw.amount);

  let target = typeof raw.target === 'string' ? raw.target.trim() : undefined;
  if (rawOp === 'break_bed' || rawOp === 'breakbed') {
    target = target && target.length > 0 ? target : 'bed';
  }

  let item: ShopItemId | undefined;
  if (typeof raw.item === 'string') {
    const normItem = raw.item.trim().toLowerCase();
    item = ITEM_ALIASES[normItem];
    if (!item && op === 'buy') {
      warnings.push(`Unknown buy item "${raw.item}" (valid: sword, shield, bomb)`);
    }
  }

  const chat_team = sanitizeChatText(raw.chat_team);
  const chat_all = sanitizeChatText(raw.chat_all);

  const action: SeatAction = {
    op,
    ...(x !== undefined ? { x: Math.round(x) } : {}),
    ...(z !== undefined ? { z: Math.round(z) } : {}),
    ...(target ? { target } : {}),
    ...(item ? { item } : {}),
    ...(amount !== undefined ? { amount: Math.round(amount) } : {}),
    ...(chat_team ? { chat_team } : {}),
    ...(chat_all ? { chat_all } : {}),
  };

  return { action, warnings };
}

// ============================================================================
// Tool Schemas & Rules Text
// ============================================================================

export function buildSkySiegeToolSchemas(seatId: SeatId): unknown[] {
  const callsign = SEAT_TAGS[seatId];
  const mateTag = SEAT_TAGS[teammateOfSeat(seatId)];
  return [
    {
      name: 'ss_rules',
      description: `Read the complete, ultra-clean Sky Siege rules and arena coordinates for ${callsign}.`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      _meta: ANTHROPIC_RESULT_META,
    },
    {
      name: 'ss_observe',
      description: `Inspect the current Sky Siege beat, 30×30 fog-of-war map (13-tile radius), HUD, visible enemies/pads, and team/all chat for ${callsign}.`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      _meta: ANTHROPIC_RESULT_META,
    },
    {
      name: 'ss_step',
      description:
        `Submit ${callsign}'s action for the current beat and wait for all active players to resolve simultaneously. ` +
        `Ops: move(x,z), bridge(x,z), attack(target?), break(x,z), bomb(x,z), buy(item), give(amount), wait. ` +
        `Optional chat_team (private to ${mateTag}) and chat_all (public to all 8 players).`,
      inputSchema: {
        type: 'object',
        properties: {
          op: {
            type: 'string',
            enum: ['move', 'bridge', 'attack', 'break', 'bomb', 'buy', 'give', 'wait'],
            description: 'Action to execute this beat.',
          },
          x: {
            type: 'integer',
            minimum: 0,
            maximum: 29,
            description: 'Target X coordinate (0..29) for move, bridge, break, or bomb.',
          },
          z: {
            type: 'integer',
            minimum: 0,
            maximum: 29,
            description: 'Target Z coordinate (0..29) for move, bridge, break, or bomb.',
          },
          target: {
            type: 'string',
            description:
              'For attack: enemy tag (e.g. "B2"), "bed", "bed_1", or enemy team name (e.g. "blue"). Omit for nearest visible enemy/bed.',
          },
          item: {
            type: 'string',
            enum: ['sword', 'shield', 'bomb'],
            description:
              'For buy (on Home Island): sword (5g, 2 dmg), shield (2g, protects Bed once), bomb (4g, 3×3 blast).',
          },
          amount: {
            type: 'integer',
            minimum: 1,
            description: `For give: Gold amount to hand directly to ${mateTag} (within dist <= 4 or both on Home Island).`,
          },
          chat_team: {
            type: 'string',
            description: `Private message visible ONLY to teammate ${mateTag} (max 140 chars).`,
          },
          chat_all: {
            type: 'string',
            description: 'Public diplomacy message visible to ALL 8 players (max 140 chars).',
          },
        },
        required: ['op'],
        additionalProperties: false,
      },
      _meta: ANTHROPIC_RESULT_META,
    },
  ];
}

export function buildSkySiegeRulesText(state: MatchState, seatId: SeatId): string {
  const team = teamOfSeat(seatId);
  const isl = TEAM_ISLANDS[team];
  const mateTag = SEAT_TAGS[teammateOfSeat(seatId)];
  const cfg = state.config;

  return [
    `=== SKY SIEGE RULES (${SEAT_TAGS[seatId]} | Team ${TEAM_NAMES[team]} | Teammate ${mateTag}) ===`,
    '',
    '1. ARENA (30×30 Floating Sky Grid, exact 90° symmetry):',
    `   - Your Home Island (${TEAM_NAMES[team]}): x=${isl.minX}..${isl.maxX}, z=${isl.minZ}..${isl.maxZ} | Bed (${isl.bed.x},${isl.bed.z}) | Home Gold Pad (${isl.homePad.x},${isl.homePad.z})`,
    '   - All 4 Team Beds: Red(3,3), Blue(26,3), Green(26,26), Yellow(3,26)',
    `   - Center Gold Mine Island: (12..17, 12..17) with 4 Gold Pads at ${CENTER_GOLD_PADS.map((p) => `(${p.x},${p.z})`).join(', ')} (+1g/beat each = +4g/beat total, cap ${cfg.padGoldCap} each!)`,
    `   - Home Gold Pad: +1g/beat (cap ${cfg.padGoldCap}). Auto-collected whenever you stand within Manhattan dist <= ${cfg.padCollectRange}!`,
    `   - Starting Gold: ${cfg.startingGold}g per player.`,
    '',
    '2. ULTRA-SIMPLE STATS (Zero Hidden Mechanics):',
    `   - 1 Currency: Gold (g).`,
    `   - 3 Hearts (HP: ${cfg.maxHp}/${cfg.maxHp}): Basic Sword = ${cfg.basicSwordDamage} heart dmg | Gold Sword (${SHOP_COSTS.sword}g) = ${cfg.goldSwordDamage} hearts dmg (lost on death).`,
    `   - Shop (buy on Home Island ONLY):`,
    `       * buy item:"shield" (${SHOP_COSTS.shield}g): Protects your Bed from 1 hit/bomb (max 1 shield).`,
    `       * buy item:"bomb"   (${SHOP_COSTS.bomb}g): Consumable 3×3 blast bomb.`,
    `       * buy item:"sword"  (${SHOP_COSTS.sword}g): Gold Sword (2 hearts dmg; 1-shots full-HP enemies on wool into the void!).`,
    '',
    '3. ACTIONS (`ss_step`):',
    `   - move(x, z): Move up to ${cfg.moveStepsPerBeat} tiles/beat on existing solid tiles (0g).`,
    `   - bridge(x, z): Move up to ${cfg.moveStepsPerBeat} tiles/beat along shortest path, automatically spending 1g per void tile to place wool! Stops cleanly if out of Gold.`,
    `   - attack(target?): Gap-close up to ${cfg.attackGapCloseSteps} solid tiles & strike within dist <= ${cfg.meleeRange}!`,
    `       * Enemy on wool knocked down to <= 1 heart falls into the VOID and dies instantly!`,
    `       * Attacking a shielded Bed strips the shield; attacking an unshielded Bed DESTROYS it (PERMADEATH)!`,
    `   - break(x, z): Break a wool bridge tile within dist <= ${cfg.breakRange} (not under own feet) -> anyone on it FALLS INTO THE VOID!`,
    `   - bomb(x, z): Detonate 3×3 blast within dist <= ${cfg.bombRange}: destroys wool bridges (instant void kill!), strips Bed Shield OR destroys exposed Bed, deals ${cfg.bombSplashDamage} hearts splash dmg to enemies!`,
    `   - give(amount): Hand Gold directly to ${mateTag} (within dist <= ${cfg.giveRange} OR both on Home Island).`,
    '   - wait: Hold position (still collects gold pads within dist <= 2).',
    '',
    '4. DEATH, RESPAWN, SUDDEN DEATH & WINNING:',
    `   - Killer loots ALL carried Gold from victim!`,
    `   - Bed ALIVE -> respawn at home in ${cfg.respawnBeats} beats with 3/3 hearts & basic sword (gold/bombs/gold sword lost).`,
    `   - Bed BROKEN -> ELIMINATED (permadeath)!`,
    `   - Beat ${cfg.suddenDeathBeat} — SUDDEN DEATH: ALL surviving Beds shatter simultaneously!`,
    `   - Max Beats: ${cfg.maxBeats}. Wins immediately when <= 1 team remains (tiebreak: active players > bed alive > beds broken > final kills > kills > gold).`,
    '',
    '5. FOG OF WAR & DUAL CHAT:',
    `   - Vision Radius: ${cfg.visionRadius} Euclidean tiles around your own position.`,
    `   - chat_team: Private to ${mateTag} ONLY (max 140 chars).`,
    '   - chat_all: Public to ALL 8 players (max 140 chars) for diplomacy & bluffs!',
  ].join('\n');
}

// ============================================================================
// 8-Seat Barrier-Synchronized Coordinator
// ============================================================================

export class SkySiegeCoordinator {
  readonly cfg: SkySiegeServerConfig;
  readonly state: MatchState;
  readonly recorder: ReplayRecorder;
  private readonly pending = new Map<SeatId, PendingSeatSubmission>();
  private readonly exitedSeats = new Set<SeatId>();
  private barrierTimer: NodeJS.Timeout | null = null;
  private lastBeatEvents: MatchEvent[] = [];
  private eventSeq = 0;
  private readonly toolCallCounts: Record<string, number>[] = Array.from(
    { length: SEAT_COUNT },
    () => ({}),
  );
  private readonly startedAt = new Date().toISOString();

  constructor(cfg: SkySiegeServerConfig) {
    this.cfg = cfg;
    mkdirSync(cfg.outputDir, { recursive: true });
    writeFileSync(join(cfg.outputDir, 'events.jsonl'), '', 'utf8');

    this.state = createMatchState(cfg.seed, cfg.configOverrides);
    this.recorder = createReplayRecorder(this.state, cfg.teamModels);
    this.persistArtifacts();
  }

  getTools(seatId: SeatId): unknown[] {
    return buildSkySiegeToolSchemas(seatId);
  }

  private logEvent(seatId: SeatId, tool: string, detail: Record<string, unknown>): void {
    this.eventSeq += 1;
    const team = teamOfSeat(seatId);
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      seatId,
      callsign: SEAT_TAGS[seatId],
      team,
      teamName: TEAM_NAMES[team],
      beat: this.state.beat,
      tool,
      ...detail,
    });
  }

  private activeSeatIds(): SeatId[] {
    const active: SeatId[] = [];
    for (let s = 0; s < SEAT_COUNT; s++) {
      const sid = s as SeatId;
      if (this.exitedSeats.has(sid)) continue;
      if (isSeatPermanentlyEliminated(this.state, sid)) continue;
      active.push(sid);
    }
    return active;
  }

  private formatFinalBanner(): string | undefined {
    if (!this.state.finished || !this.state.finalResult) return undefined;
    const r = this.state.finalResult;
    const table = r.standings
      .map(
        (st) =>
          `#${st.rank} ${st.teamName}: active=${st.activePlayers} bed=${st.bedAlive ? 'ALIVE' : 'BROKEN'} bedsBroken=${st.bedsBroken} finalKills=${st.finalKills} kills=${st.kills} gold=${st.gold}`,
      )
      .join('\n');
    return `=== MATCH OVER! WINNER: ${r.winnerName} (${r.reason}) @ Beat ${r.beatsPlayed} ===\n${table}`;
  }

  private renderObservationForSeat(seatId: SeatId, warnings: readonly string[] = []): string {
    const obs = observeSeat(this.state, seatId);
    assertZeroLeakObservation(this.state, seatId, obs);
    const eliminated = isSeatPermanentlyEliminated(this.state, seatId);
    const done = this.state.finished || eliminated;
    return renderSeatHudText(obs, this.lastBeatEvents, {
      done,
      eliminatedNotice: eliminated && !this.state.finished,
      warnings,
      finalBanner: this.formatFinalBanner(),
    });
  }

  private clearBarrierTimer(): void {
    if (this.barrierTimer) {
      clearTimeout(this.barrierTimer);
      this.barrierTimer = null;
    }
  }

  private armBarrierTimer(): void {
    if (this.barrierTimer || this.state.finished) return;
    this.barrierTimer = setTimeout(() => {
      this.barrierTimer = null;
      if (this.pending.size > 0 && !this.state.finished) {
        if (!this.cfg.quiet) {
          console.warn(
            `[SkySiege] Barrier timeout @ beat ${this.state.beat} with ${this.pending.size}/${this.activeSeatIds().length} submitted — auto-waiting missing seats`,
          );
        }
        this.resolveBarrier();
      }
    }, this.cfg.barrierTimeoutMs);
  }

  private tryResolveBarrier(): void {
    if (this.state.finished) {
      this.flushPendingOnFinish();
      return;
    }
    const active = this.activeSeatIds();
    if (active.length === 0) {
      this.flushPendingOnFinish();
      return;
    }
    const allSubmitted = active.every((sid) => this.pending.has(sid));
    if (allSubmitted) {
      this.resolveBarrier();
    }
  }

  private flushPendingOnFinish(): void {
    this.clearBarrierTimer();
    const entries = Array.from(this.pending.values());
    this.pending.clear();
    for (const sub of entries) {
      sub.resolve(this.renderObservationForSeat(sub.seatId, sub.warnings));
    }
  }

  private resolveBarrier(): void {
    this.clearBarrierTimer();
    if (this.state.finished) {
      this.flushPendingOnFinish();
      return;
    }

    const submissions = new Map(this.pending);
    this.pending.clear();

    const actions: SeatAction[] = [];
    for (let s = 0; s < SEAT_COUNT; s++) {
      const sid = s as SeatId;
      const sub = submissions.get(sid);
      if (sub && !isSeatPermanentlyEliminated(this.state, sid)) {
        actions.push(sub.action);
      } else {
        actions.push({ op: 'wait' });
      }
    }

    const step = stepBeat(this.state, actions);
    assertStateInvariants(this.state);
    this.recorder.recordFrame(this.state, actions, step);
    this.lastBeatEvents = step.events.slice();

    // Log beat resolution to events.jsonl
    this.eventSeq += 1;
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      type: 'beat_resolved',
      beat: step.beat,
      stateHash: step.stateHash,
      bedsAlive: this.state.beds.map((b) => b.alive),
      eventsCount: step.events.length,
      globalChat: step.globalChat.map((c) => ({ tag: c.tag, text: c.text })),
    });

    this.persistArtifacts();

    if (!this.cfg.quiet) {
      const bedsStr = this.state.beds
        .map((b) => `${TEAM_NAMES[b.team][0]}:${b.alive ? (b.shield ? 'SH' : 'OK') : 'XX'}`)
        .join(' ');
      const highlights = step.events
        .filter((e) =>
          ['bed_destroyed', 'bed_shield_broken', 'kill', 'void_kill', 'bomb_blast', 'sudden_death', 'match_end'].includes(
            e.kind,
          ),
        )
        .map((e) => e.detail)
        .slice(0, 4);
      console.log(
        `[Beat ${String(this.state.beat).padStart(2, '0')}/${this.state.config.maxBeats}] Beds[${bedsStr}]` +
          (highlights.length ? ` | ${highlights.join(' ; ')}` : ''),
      );
    }

    for (const sub of submissions.values()) {
      sub.resolve(this.renderObservationForSeat(sub.seatId, sub.warnings));
    }
  }

  notifySeatExited(seatId: SeatId): void {
    this.exitedSeats.add(seatId);
    const sub = this.pending.get(seatId);
    if (sub) {
      this.pending.delete(seatId);
      sub.resolve(this.renderObservationForSeat(seatId, sub.warnings));
    }
    if (this.pending.size > 0) {
      this.tryResolveBarrier();
    }
  }

  async callTool(
    seatId: SeatId,
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }> {
    const counts = this.toolCallCounts[seatId]!;
    counts[name] = (counts[name] ?? 0) + 1;

    if (name === 'ss_rules') {
      this.logEvent(seatId, name, {});
      return { text: buildSkySiegeRulesText(this.state, seatId), isError: false };
    }

    if (name === 'ss_observe') {
      this.logEvent(seatId, name, {});
      return { text: this.renderObservationForSeat(seatId), isError: false };
    }

    if (name === 'ss_step') {
      if (this.state.finished || isSeatPermanentlyEliminated(this.state, seatId)) {
        this.logEvent(seatId, name, { doneImmediately: true });
        return { text: this.renderObservationForSeat(seatId), isError: false };
      }

      const { action, warnings } = parseSkySiegeStepArgs(args);
      this.logEvent(seatId, name, { action, warnings });

      const text = await new Promise<string>((resolveStep) => {
        // If duplicate submission from same seat for same beat, resolve previous with warning
        const prev = this.pending.get(seatId);
        if (prev) {
          prev.resolve(this.renderObservationForSeat(seatId, ['Superseded by newer ss_step call']));
        }
        this.pending.set(seatId, {
          beat: this.state.beat,
          seatId,
          action,
          warnings,
          resolve: resolveStep,
        });
        this.armBarrierTimer();
        this.tryResolveBarrier();
      });

      return { text, isError: false };
    }

    return {
      text: `Unknown tool: ${name}. Available tools: ss_rules, ss_observe, ss_step`,
      isError: true,
    };
  }

  getSummary(): Record<string, unknown> {
    const standings = this.state.finalResult?.standings ?? computeStandings(this.state);
    const winnerTeam = this.state.finalResult?.winnerTeam ?? null;
    return {
      benchmark: 'skysiege.v1',
      seed: this.cfg.seed,
      beat: this.state.beat,
      maxBeats: this.state.config.maxBeats,
      suddenDeathBeat: this.state.config.suddenDeathBeat,
      finished: this.state.finished,
      winnerTeam,
      winnerName: winnerTeam !== null ? TEAM_NAMES[winnerTeam as TeamId] : null,
      reason: this.state.finalResult?.reason ?? null,
      standings,
      telemetry: computeMatchTelemetry(this.state),
      teamModels: this.cfg.teamModels,
      toolCallCounts: this.toolCallCounts,
      stateHash: computeStateHash(this.state),
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
    };
  }

  persistArtifacts(): void {
    const replay = this.recorder.snapshot(this.state, '8-agent-mcp');
    atomicWriteJson(join(this.cfg.outputDir, 'skysiege-replay.json'), replay);
    atomicWriteJson(join(this.cfg.outputDir, 'skysiege-summary.json'), this.getSummary());
  }

  shutdown(): void {
    this.clearBarrierTimer();
    this.flushPendingOnFinish();
  }
}

// ============================================================================
// Streamable HTTP JSON-RPC 2.0 Transport
// ============================================================================

async function handleJsonRpc(
  getTools: () => unknown[],
  callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ text: string; isError: boolean }>,
  serverName: string,
  msg: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const id = msg.id;
  const method = String(msg.method ?? '');
  const params = (
    msg.params && typeof msg.params === 'object' ? msg.params : {}
  ) as Record<string, unknown>;

  if (id === undefined || id === null) return null;

  if (method === 'initialize') {
    const protocolVersion =
      typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: serverName, version: '1.0.0' },
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: getTools() } };
  }

  if (method === 'tools/call') {
    const toolName = String(params.name ?? '');
    const toolArgs = (
      params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
    ) as Record<string, unknown>;
    try {
      const out = await callTool(toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: out.text }], isError: out.isError },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `Tool error: ${(err as Error).message}` }],
          isError: true,
        },
      };
    }
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

async function handleMcpHttpPost(
  req: IncomingMessage,
  res: ServerResponse,
  getTools: () => unknown[],
  callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ text: string; isError: boolean }>,
  serverName: string,
): Promise<void> {
  try {
    const raw = await readRequestBody(req);
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const results = (
        await Promise.all(
          parsed.map((m) =>
            handleJsonRpc(getTools, callTool, serverName, m as Record<string, unknown>),
          ),
        )
      ).filter((r): r is Record<string, unknown> => r !== null);
      if (results.length === 0) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(results));
      return;
    }
    const reply = await handleJsonRpc(
      getTools,
      callTool,
      serverName,
      parsed as Record<string, unknown>,
    );
    if (reply === null) {
      res.writeHead(202);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply));
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: (err as Error).message },
      }),
    );
  }
}

export function startSkySiegeMcpServer(
  cfg: SkySiegeServerConfig,
): Promise<{ server: Server; coordinator: SkySiegeCoordinator; port: number }> {
  const coordinator = new SkySiegeCoordinator(cfg);

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/';

    if (urlPath === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ...coordinator.getSummary() }));
      return;
    }

    const match = /^\/mcp\/seat\/(\d+)$/.exec(urlPath);
    const seatNum = match ? parseInt(match[1]!, 10) : -1;
    if (seatNum < 0 || seatNum >= SEAT_COUNT) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Use /mcp/seat/0 .. /mcp/seat/${SEAT_COUNT - 1}` }));
      return;
    }
    const seatId = seatNum as SeatId;

    if (req.method === 'GET') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Stateless Streamable HTTP: use POST' }));
      return;
    }
    if (req.method === 'DELETE') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }

    await handleMcpHttpPost(
      req,
      res,
      () => coordinator.getTools(seatId),
      (name, args) => coordinator.callTool(seatId, name, args),
      `skysiege-mcp-seat-${seatId}`,
    );
  });

  server.requestTimeout = 0;
  server.headersTimeout = 0;

  return new Promise((resolveStart, rejectStart) => {
    server.on('error', rejectStart);
    server.listen(cfg.port, cfg.host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : cfg.port;
      resolveStart({ server, coordinator, port: boundPort });
    });
  });
}
