#!/usr/bin/env node
/**
 * CONDUIT (conduit.v1) — Parameterized Harbor 1.4 Single-Seat Episode Server.
 *
 * Supports:
 *   - `--partner-policy` / `CONDUIT_PARTNER_POLICY`: `coordinated_adaptive` | `cost_bid`
 *   - `--max-beats` / `CONDUIT_MAX_BEATS`: 50 (default) | 120
 *   - `--dual-shock` / `CONDUIT_DUAL_SHOCK`: false (default) | true
 *   - `--seed` / `CONDUIT_SEED`
 *   - `--seat` / `CONDUIT_SEAT`: WEST | EAST
 *   - `--output` / `CONDUIT_OUTPUT_DIR`: /episode
 *
 * Exposes `/health`, `/finalize` (Bearer `.collector-token`), and `/mcp` (`observe`, `act`).
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import {
  MAX_BEATS,
  PHASE1_END_BEAT,
  VERSION,
  buildHarborCrossPairCheckpoints,
  buildSideObservation,
  buildToolSchemas,
  captureReplayFrame,
  checkInvariants,
  composePhase2State,
  computeMetrics,
  createCoordinatedAdaptivePhase2Policy,
  createCostBidPhase2Policy,
  formatCompactObservation,
  parseDualActArgs,
  prepareBeat,
  stepBeat,
  type ActionResult,
  type ConduitActionTraceEntry,
  type ConduitReplayWithMeta,
  type EpisodeHorizonConfig,
  type GameState,
  type HalfCheckpoint,
  type ReplayFrame,
  type SeatAction,
  type Side,
  type SidePolicy,
} from './conduit-engine/src/index.ts';

export type PartnerPolicyId = 'coordinated_adaptive' | 'cost_bid';

export interface EpisodeServerConfig {
  host: string;
  port: number;
  outputDir: string;
  seed: number;
  controlledSeat: Side;
  partnerPolicyId: PartnerPolicyId;
  maxBeats: number;
  dualShock: boolean;
  taskId: string;
  kind: string;
  noRadio: boolean;
}

const MAX_BODY_BYTES = 1_048_576;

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

function safeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function stripRadioFromAction(action: SeatAction): SeatAction {
  if (!action.radio) return action;
  const copy = { ...action };
  delete copy.radio;
  return copy;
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

async function handleJsonRpc(
  getTools: () => unknown[],
  callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => { text: string; isError: boolean },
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
      const out = callTool(toolName, toolArgs);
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

class HarborEpisodeSession {
  readonly cfg: EpisodeServerConfig;
  readonly westCheckpoint: HalfCheckpoint;
  readonly eastCheckpoint: HalfCheckpoint;
  readonly partnerSeat: Side;
  readonly horizon: EpisodeHorizonConfig;
  state: GameState;
  readonly frames: ReplayFrame[] = [];
  readonly actionTrace: ConduitActionTraceEntry[] = [];
  readonly controlledActionTrace: Array<{ beat: number; action: SeatAction }> = [];
  private readonly partnerPolicy: SidePolicy;
  private lastControlledResult: ActionResult | undefined;
  private eventSeq = 0;
  private callCounts: Record<string, number> = {};
  private readonly startedAt = new Date().toISOString();
  private finalized = false;

  constructor(cfg: EpisodeServerConfig) {
    this.cfg = cfg;
    mkdirSync(join(cfg.outputDir, 'workspace'), { recursive: true });
    writeFileSync(join(cfg.outputDir, 'events.jsonl'), '', 'utf8');

    const { westCheckpoint, eastCheckpoint } = buildHarborCrossPairCheckpoints(cfg.seed);
    this.westCheckpoint = westCheckpoint;
    this.eastCheckpoint = eastCheckpoint;
    this.partnerSeat = cfg.controlledSeat === 'WEST' ? 'EAST' : 'WEST';
    this.partnerPolicy =
      cfg.partnerPolicyId === 'cost_bid'
        ? createCostBidPhase2Policy()
        : createCoordinatedAdaptivePhase2Policy();
    this.horizon = {
      maxBeats: cfg.maxBeats,
      dualShock: cfg.dualShock,
    };

    this.state = composePhase2State(cfg.seed, westCheckpoint, eastCheckpoint, {
      mode: 'dual_agent',
      horizon: this.horizon,
    });

    this.frames.push(captureReplayFrame(this.state, null));
    if (this.state.beat < this.cfg.maxBeats) {
      prepareBeat(this.state);
    }
    this.persistArtifacts();
  }

  get finished(): boolean {
    return this.state.beat >= this.cfg.maxBeats;
  }

  getTools(): unknown[] {
    return buildToolSchemas(this.cfg.controlledSeat, { allowRadio: !this.cfg.noRadio });
  }

  private logEvent(tool: string, detail: Record<string, unknown>): void {
    this.eventSeq += 1;
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      seatId: this.cfg.controlledSeat,
      beat: this.state.beat,
      tool,
      ...detail,
    });
  }

  private renderObservation(warnings: readonly string[] = []): string {
    const obs = buildSideObservation(this.state, this.cfg.controlledSeat);
    const metrics = this.finished ? computeMetrics(this.state) : undefined;
    const compact = formatCompactObservation(obs, {
      maxBeats: this.cfg.maxBeats,
      done: this.finished,
      noRadio: this.cfg.noRadio,
      warnings,
      ...(this.lastControlledResult
        ? {
            actionFeedback: {
              ok: this.lastControlledResult.ok,
              actionType: this.lastControlledResult.actionType,
              ...(this.lastControlledResult.warning
                ? { warning: this.lastControlledResult.warning }
                : {}),
            },
          }
        : {}),
      ...(metrics
        ? {
            finalSummary: {
              beat: this.state.beat,
              maxBeats: this.cfg.maxBeats,
              jointSlaRate: metrics.jointSlaRate,
              jointSlaWindowsMet: metrics.jointSlaWindowsMet,
              totalModulesProduced: metrics.totalModulesProduced,
              brownoutBeats: metrics.brownoutBeats,
              compositeScore: Number(metrics.compositeScore.toFixed(2)),
              ...(metrics.horizonBreakdown ? { horizonBreakdown: metrics.horizonBreakdown } : {}),
            },
          }
        : {}),
    });
    return JSON.stringify(compact);
  }

  private advanceOneBeat(controlledAction: SeatAction): void {
    const partnerObs = buildSideObservation(this.state, this.partnerSeat);
    let partnerAction = this.partnerPolicy(partnerObs);
    let myAction = controlledAction;
    if (this.cfg.noRadio) {
      partnerAction = stripRadioFromAction(partnerAction);
      myAction = stripRadioFromAction(myAction);
    }

    const westAction = this.cfg.controlledSeat === 'WEST' ? myAction : partnerAction;
    const eastAction = this.cfg.controlledSeat === 'EAST' ? myAction : partnerAction;

    const res = stepBeat(this.state, { west: westAction, east: eastAction });
    checkInvariants(this.state);

    this.controlledActionTrace.push({ beat: this.state.beat, action: myAction });
    this.actionTrace.push({ beat: this.state.beat, west: westAction, east: eastAction });
    this.frames.push(captureReplayFrame(this.state, res.slaWindow));
    this.lastControlledResult = res.actionResults.find(
      (r) => r.side === this.cfg.controlledSeat,
    );

    if (this.state.beat < this.cfg.maxBeats) {
      prepareBeat(this.state);
    }

    this.eventSeq += 1;
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      type: 'beat_resolved',
      beat: this.state.beat,
      stateHash: this.state.stateHash,
      westDelivered: this.state.west.totalDelivered,
      eastDelivered: this.state.east.totalDelivered,
      totalModules: this.state.totalModulesProduced,
      power: this.state.lastPower,
    });
  }

  callTool(name: string, args: Record<string, unknown>): { text: string; isError: boolean } {
    this.callCounts[name] = (this.callCounts[name] ?? 0) + 1;

    if (name === 'observe') {
      this.logEvent(name, {});
      return { text: this.renderObservation(), isError: false };
    }

    if (name === 'act') {
      if (this.finished) {
        this.logEvent(name, { alreadyFinished: true });
        return { text: this.renderObservation(), isError: false };
      }

      const parsed = parseDualActArgs(args, this.cfg.controlledSeat, {
        allowRadio: !this.cfg.noRadio,
      });
      this.logEvent(name, { action: parsed.action, warnings: parsed.warnings });
      this.advanceOneBeat(parsed.action);
      this.persistArtifacts();
      return { text: this.renderObservation(parsed.warnings), isError: false };
    }

    return {
      text: `Unknown tool "${name}". Available tools: observe, act`,
      isError: true,
    };
  }

  finalize(): Record<string, unknown> {
    this.finalized = true;
    this.persistArtifacts();
    return this.getEpisodeSummary();
  }

  getEpisodeSummary(): Record<string, unknown> {
    const metrics = computeMetrics(this.state);
    return {
      kind: this.cfg.kind,
      benchmark: VERSION,
      task: this.cfg.taskId,
      seed: this.cfg.seed,
      controlledSeat: this.cfg.controlledSeat,
      partnerSeat: this.partnerSeat,
      seatPolicies: {
        [this.cfg.controlledSeat]: 'agent',
        [this.partnerSeat]: this.cfg.partnerPolicyId,
      },
      phase1Conventions: {
        west: 'phase1_top',
        east: 'phase1_bottom',
      },
      horizon: this.horizon,
      beatsPlayed: this.state.beat - PHASE1_END_BEAT,
      beat: this.state.beat,
      maxBeats: this.cfg.maxBeats,
      dualShock: this.cfg.dualShock,
      finished: this.finished,
      metrics,
      reportedFinalHash: this.state.stateHash,
      toolCalls: this.callCounts,
      finalized: this.finalized,
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
    };
  }

  persistArtifacts(): void {
    const metrics = computeMetrics(this.state);
    const reportedFinalHash = this.state.stateHash;
    const replay: ConduitReplayWithMeta = {
      version: VERSION,
      seed: this.state.seed,
      mode: 'dual_agent',
      label: `harbor-${this.cfg.kind}-${this.cfg.controlledSeat}-s${this.cfg.seed}`,
      width: this.state.map.width,
      height: this.state.map.height,
      tiles: this.state.map.tiles.map((row) => [...row]),
      westOreVeins: this.state.map.westOreVeins.map((p) => ({ ...p })),
      eastOreVeins: this.state.map.eastOreVeins.map((p) => ({ ...p })),
      westDock: { ...this.state.map.westDock },
      eastDock: { ...this.state.map.eastDock },
      frames: this.frames,
      metrics,
      meta: {
        runner: 'conduit-harbor-single-seat',
        task: this.cfg.taskId,
        controlledSeat: this.cfg.controlledSeat,
        partnerSeat: this.partnerSeat,
        partnerPolicy: this.cfg.partnerPolicyId,
        horizon: this.horizon,
        phase1Conventions: { west: 'phase1_top', east: 'phase1_bottom' },
        actionTrace: this.actionTrace,
      },
    };

    const submission = {
      kind: this.cfg.kind,
      benchmark: VERSION,
      task: this.cfg.taskId,
      seed: this.cfg.seed,
      mode: 'dual_agent',
      controlledSeat: this.cfg.controlledSeat,
      partnerSeat: this.partnerSeat,
      partnerPolicy: this.cfg.partnerPolicyId,
      horizon: this.horizon,
      phase1Conventions: { west: 'phase1_top', east: 'phase1_bottom' },
      westCheckpoint: this.westCheckpoint,
      eastCheckpoint: this.eastCheckpoint,
      beatsPlayed: this.state.beat - PHASE1_END_BEAT,
      beat: this.state.beat,
      maxBeats: this.cfg.maxBeats,
      dualShock: this.cfg.dualShock,
      finished: this.finished,
      controlledActionTrace: this.controlledActionTrace,
      actionTrace: this.actionTrace,
      reportedFinalHash,
      metrics,
    };

    atomicWriteJson(join(this.cfg.outputDir, 'workspace', 'submission.json'), submission);
    atomicWriteJson(join(this.cfg.outputDir, 'workspace', 'conduit-replay.json'), replay);
    atomicWriteJson(join(this.cfg.outputDir, 'episode.json'), this.getEpisodeSummary());
  }
}

function startServer(cfg: EpisodeServerConfig): Promise<{ server: Server; url: string }> {
  const episode = new HarborEpisodeSession(cfg);
  const collectorToken = randomBytes(24).toString('hex');
  const tokenPath = join(cfg.outputDir, '.collector-token');
  writeFileSync(tokenPath, `${collectorToken}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(tokenPath, 0o600);
  } catch {
    // ignore
  }

  const verifyToken = (authHeader: string | undefined): boolean => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
    return safeTokenEqual(authHeader.slice('Bearer '.length).trim(), collectorToken);
  };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const urlPath = parsedUrl.pathname;

    if (urlPath === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ...episode.getEpisodeSummary() }));
      return;
    }

    if (urlPath === '/finalize' && req.method === 'POST') {
      if (!verifyToken(req.headers.authorization)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized collector token' }));
        return;
      }
      const summary = episode.finalize();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, summary }));
      return;
    }

    if (urlPath !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Use POST /mcp' }));
      return;
    }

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

    try {
      const raw = await readRequestBody(req);
      const parsed = JSON.parse(raw);
      const getTools = () => episode.getTools();
      const callTool = (name: string, args: Record<string, unknown>) => episode.callTool(name, args);

      if (Array.isArray(parsed)) {
        const results = (
          await Promise.all(
            parsed.map((m) =>
              handleJsonRpc(getTools, callTool, 'conduit-harbor-episode', m as Record<string, unknown>),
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
        'conduit-harbor-episode',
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
  });

  server.requestTimeout = 0;
  server.headersTimeout = 0;

  return new Promise((resolveStart, rejectStart) => {
    server.on('error', rejectStart);
    server.listen(cfg.port, cfg.host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : cfg.port;
      const urlHost = cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host;
      resolveStart({ server, url: `http://${urlHost}:${boundPort}/mcp` });
    });
  });
}

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const low = raw.trim().toLowerCase();
  if (low === 'true' || low === '1' || low === 'yes') return true;
  if (low === 'false' || low === '0' || low === 'no') return false;
  return fallback;
}

function main(): void {
  const argv = process.argv.slice(2);
  const sub = argv[0];
  const flags: Record<string, string> = {};
  for (let i = sub === 'serve' ? 1 : 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq >= 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1]!.startsWith('--')) {
        flags[a.slice(2)] = argv[++i]!;
      } else {
        flags[a.slice(2)] = 'true';
      }
    }
  }

  const host = flags.host ?? process.env.CONDUIT_HOST ?? '0.0.0.0';
  const port = parseInt(flags.port ?? process.env.CONDUIT_PORT ?? '8765', 10);
  const outputDir = resolve(flags.output ?? process.env.CONDUIT_OUTPUT_DIR ?? '/episode');
  const seed = parseInt(flags.seed ?? process.env.CONDUIT_SEED ?? '4102', 10);
  const seatRaw = (flags.seat ?? process.env.CONDUIT_SEAT ?? 'WEST').toUpperCase();
  const controlledSeat: Side = seatRaw === 'EAST' ? 'EAST' : 'WEST';
  const partnerRaw = (
    flags['partner-policy'] ??
    process.env.CONDUIT_PARTNER_POLICY ??
    'coordinated_adaptive'
  )
    .trim()
    .toLowerCase();
  const partnerPolicyId: PartnerPolicyId =
    partnerRaw === 'cost_bid' ? 'cost_bid' : 'coordinated_adaptive';
  const maxBeats = parseInt(
    flags['max-beats'] ?? process.env.CONDUIT_MAX_BEATS ?? String(MAX_BEATS),
    10,
  );
  const dualShock = parseBool(flags['dual-shock'] ?? process.env.CONDUIT_DUAL_SHOCK, false);
  const noRadio = parseBool(flags['no-radio'] ?? process.env.CONDUIT_NO_RADIO, false);
  const taskId = flags.task ?? process.env.CONDUIT_TASK ?? 'conduit/horizon';
  const kind = flags.kind ?? process.env.CONDUIT_KIND ?? 'conduit-horizon';

  startServer({
    host,
    port,
    outputDir,
    seed,
    controlledSeat,
    partnerPolicyId,
    maxBeats,
    dualShock,
    taskId,
    kind,
    noRadio,
  })
    .then(({ server, url }) => {
      const shutdown = () => {
        server.close(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      process.stderr.write(
        `conduit-harbor episode server listening on ${url} (seed=${seed} seat=${controlledSeat} partner=${partnerPolicyId} maxBeats=${maxBeats} dualShock=${dualShock})\n`,
      );
    })
    .catch((err) => {
      process.stderr.write(`episode-server failed: ${(err as Error).message}\n`);
      process.exit(1);
    });
}

main();
