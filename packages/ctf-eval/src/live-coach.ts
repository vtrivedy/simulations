import { execFileSync } from 'node:child_process';
import {
  DEFAULT_TEAM_KITS,
  KITS,
  compileTeamBot,
  createMatch,
  fnv1a64Hex,
  observeTeam,
  runMatch,
  saveReplayGz,
  screenBotCode,
  type CompiledTeamBot,
  type KitId,
  type MapFamily,
  type MatchConfig,
  type MatchState,
  type ReplayFrame,
  type ReplayRecord,
  type SandboxOptions,
  type SeatDecision,
  type TeamId,
  type TeamObservation,
} from '../../ctf-engine/src/index.ts';
import { BASELINE_BY_ID } from './baselines.ts';

export type CoachTrigger = 'kickoff' | 'post_goal' | 'halftime' | 'timeout';

export interface SightedEnemySummary {
  seatId: number;
  kit: KitId;
  lastSeenBeat: number;
  lastX: number;
  lastZ: number;
  sightings: number;
  seenCarrying: boolean;
}

export interface OwnVerbSnapshot {
  captures: number;
  steals: number;
  returns: number;
  tagsLanded: number;
  handoffs: number;
  throwsLaunched: number;
  throwsCaught: number;
  beaconsPlaced: number;
  smokesThrown: number;
  bolasLanded: number;
  planksPlaced: number;
  planksDemoed: number;
  dirtDug: number;
  faults: number;
}

/**
 * Strict fog-filtered CoachBrief.
 * Contains ONLY public score/clock/family, own team state & telemetry, and
 * enemy sightings actually observed through our team's fog of war.
 * NEVER contains unseen enemy positions, enemy inventories, cooldowns, or memory.
 */
export interface CoachBrief {
  team: TeamId;
  side: TeamId;
  family: MapFamily;
  beat: number;
  tick: number;
  period: 1 | 2;
  trigger: CoachTrigger;
  score: [number, number];
  ownScore: number;
  enemyScore: number;
  ownKits: KitId[];
  canSwapKits: boolean;
  sightedEnemies: SightedEnemySummary[];
  sightedEnemyKitCounts: Record<KitId, number>;
  laneEnemySightings: [number, number, number]; // [north, mid, south]
  ownVerbs: OwnVerbSnapshot;
  recentPublicEvents: Array<{ beat: number; type: string; team?: TeamId }>;
  currentCodeHash: string;
}

export interface CoachDecision {
  directive?: string;
  kits?: readonly KitId[];
  hotPatchCode?: string;
  rationale?: string;
}

export interface LiveCoach {
  readonly id: string;
  decide(brief: CoachBrief): Promise<CoachDecision> | CoachDecision;
}

export interface CoachEvent {
  index: number;
  team: TeamId;
  beat: number;
  tick: number;
  period: 1 | 2;
  trigger: CoachTrigger;
  coachId: string;
  directive: string | null;
  rationale: string | null;
  kitsBefore: KitId[];
  kitsAfter: KitId[];
  kitsChanged: boolean;
  patchAttempted: boolean;
  patchApplied: boolean;
  rolledBack: boolean;
  rollbackReason: string | null;
  codeHashBefore: string;
  codeHashAfter: string;
  codeDiff: string | null;
}

export interface CoachedReplayRecord extends ReplayRecord {
  coachEvents: CoachEvent[];
  coachSummary: {
    coachedTeam: TeamId;
    coachId: string;
    interventions: number;
    patchesApplied: number;
    rollbacks: number;
    kitSwaps: number;
  };
}

interface SightingTracker {
  enemies: Map<number, SightedEnemySummary>;
  laneCounts: [number, number, number];
  publicEvents: Array<{ beat: number; type: string; team?: TeamId }>;
}

function createSightingTracker(): SightingTracker {
  return {
    enemies: new Map(),
    laneCounts: [0, 0, 0],
    publicEvents: [],
  };
}

function updateTrackerFromTeamObs(
  tracker: SightingTracker,
  obs: TeamObservation,
  frame?: ReplayFrame
): void {
  for (const pl of obs.visiblePlayers) {
    if (pl.team === obs.team) continue;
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

export function buildCoachBrief(
  state: MatchState,
  team: TeamId,
  trigger: CoachTrigger,
  tracker: SightingTracker,
  currentCodeHash: string
): CoachBrief {
  const obs = observeTeam(state, team);
  updateTrackerFromTeamObs(tracker, obs);

  const sightedEnemies = Array.from(tracker.enemies.values())
    .map((e) => ({ ...e }))
    .sort((a, b) => a.seatId - b.seatId);

  const kitCounts: Record<KitId, number> = { runner: 0, engineer: 0, interceptor: 0 };
  for (const e of sightedEnemies) {
    kitCounts[e.kit] += 1;
  }

  const vt = state.telemetry;
  const ownVerbs: OwnVerbSnapshot = {
    captures: vt.captures[team],
    steals: vt.steals[team],
    returns: vt.returns[team],
    tagsLanded: vt.tagsLanded[team],
    handoffs: vt.handoffs[team],
    throwsLaunched: vt.throwsLaunched[team],
    throwsCaught: vt.throwsCaught[team],
    beaconsPlaced: vt.beaconsPlaced[team],
    smokesThrown: vt.smokesThrown[team],
    bolasLanded: vt.bolasLanded[team],
    planksPlaced: vt.planksPlaced[team],
    planksDemoed: vt.planksDemoed[team],
    dirtDug: vt.dirtDug[team],
    faults: vt.faults[team],
  };

  return {
    team,
    side: obs.side,
    family: state.config.family,
    beat: obs.beat,
    tick: obs.tick,
    period: obs.period,
    trigger,
    score: [obs.score[0], obs.score[1]],
    ownScore: obs.score[team],
    enemyScore: obs.score[1 - team],
    ownKits: [...state.config.kits[team]],
    canSwapKits: trigger === 'kickoff' || trigger === 'halftime',
    sightedEnemies,
    sightedEnemyKitCounts: kitCounts,
    laneEnemySightings: [...tracker.laneCounts] as [number, number, number],
    ownVerbs,
    recentPublicEvents: tracker.publicEvents.map((e) => ({ ...e })),
    currentCodeHash,
  };
}

/**
 * Fail-closed zero-leak audit for a CoachBrief.
 * Throws if any secret/unobserved enemy field leaked into the brief.
 */
export function assertZeroLeakCoachBrief(
  brief: CoachBrief,
  everObservedEnemyIds: ReadonlySet<number>
): void {
  const forbiddenKeys = new Set([
    'planks',
    'demos',
    'beacons',
    'smokes',
    'bolaCooldown',
    'tagCooldown',
    'wait',
    'memory',
    'inbox',
  ]);
  const scan = (obj: unknown, path: string): void => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      obj.forEach((v, i) => scan(v, `${path}[${i}]`));
      return;
    }
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (forbiddenKeys.has(k)) {
        throw new Error(`CoachBrief zero-leak violation: forbidden key '${k}' at ${path}.${k}`);
      }
      scan(v, `${path}.${k}`);
    }
  };
  scan(brief.sightedEnemies, 'brief.sightedEnemies');

  for (const en of brief.sightedEnemies) {
    if (!everObservedEnemyIds.has(en.seatId)) {
      throw new Error(
        `CoachBrief zero-leak violation: enemy seat ${en.seatId} was never observed through team ${brief.team} fog`
      );
    }
  }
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

function isValidKitList(kits: unknown): kits is KitId[] {
  return (
    Array.isArray(kits) &&
    kits.length === 6 &&
    kits.every((k) => typeof k === 'string' && k in KITS)
  );
}

/**
 * Validates candidate hot-patch JS code through `screenBotCode()` + `compileTeamBot()`
 * + a real dry-run `decide()` on the current team observation before allowing hot-swap.
 */
export function validateHotPatch(
  code: string,
  sampleObs: TeamObservation,
  sandboxOptions?: SandboxOptions
): { ok: true; bot: CompiledTeamBot } | { ok: false; reason: string } {
  const screen = screenBotCode(code);
  if (!screen.allowed) {
    return { ok: false, reason: `Static screen blocked hot-patch: ${screen.reason}` };
  }
  const bot = compileTeamBot(code, sandboxOptions);
  if (!bot.ok) {
    const err = bot.error ?? 'Compilation failed';
    bot.dispose();
    return { ok: false, reason: `Compile failed: ${err}` };
  }
  const dry = bot.decide(sampleObs, sampleObs.memory);
  if (!dry.ok || dry.securityViolation || dry.illegalCommands > 0) {
    const reason =
      dry.error ??
      `Dry-run produced ${dry.illegalCommands} illegal commands (faults=${dry.faults})`;
    bot.dispose();
    return { ok: false, reason: `Dry-run validation failed: ${reason}` };
  }
  return { ok: true, bot };
}

// ---------------------------------------------------------------------------
// Built-in Coach 1: HeuristicLiveCoach
// Deterministic smart coach that diagnoses enemy composition & own performance
// strictly from the fog-filtered CoachBrief and hot-patches kits & code!
// ---------------------------------------------------------------------------
export class HeuristicLiveCoach implements LiveCoach {
  readonly id = 'heuristic_live_coach';
  private hasUpgraded = false;
  private activeStyle: 'initial' | 'anti_rush' | 'anti_turtle' | 'full_tactician' = 'initial';

  decide(brief: CoachBrief): CoachDecision {
    const runners = brief.sightedEnemyKitCounts.runner;
    const interceptors = brief.sightedEnemyKitCounts.interceptor;
    const engineers = brief.sightedEnemyKitCounts.engineer;
    const totalGadgetsUsed =
      brief.ownVerbs.beaconsPlaced +
      brief.ownVerbs.planksPlaced +
      brief.ownVerbs.smokesThrown +
      brief.ownVerbs.bolasLanded +
      brief.ownVerbs.throwsLaunched;

    // Kickoff: observe initial state; keep starter kits on kickoff if testing halftime/mid-half adaptation,
    // or set a crisp balanced directive.
    if (brief.trigger === 'kickoff') {
      return {
        directive: `Kickoff on ${brief.family}: scout midfield bridges and identify enemy kit composition.`,
        rationale: 'Gather fog-of-war intel in opening beats before committing to a counter-draft.',
      };
    }

    // Detect enemy rushing (>= 3 runners sighted or conceding early goals)
    if (runners >= 3 || (brief.enemyScore > brief.ownScore && interceptors <= 1)) {
      const wantKits: KitId[] = ['runner', 'runner', 'engineer', 'interceptor', 'interceptor', 'interceptor'];
      const needPatch = this.activeStyle !== 'anti_rush';
      this.activeStyle = 'anti_rush';
      this.hasUpgraded = true;
      return {
        directive: 'ANTI-RUSH: Lockdown own half with Interceptors (bola + 2-tile lunge) and counter-relay!',
        ...(brief.canSwapKits ? { kits: wantKits } : {}),
        ...(needPatch ? { hotPatchCode: BASELINE_BY_ID.adaptive_tactician.code } : {}),
        rationale: `Sighted ${runners} enemy runners (score ${brief.ownScore}-${brief.enemyScore}); switching to anti-rush bola/lunge defense + relay counterattack.`,
      };
    }

    // Detect enemy fortress / turtle (>= 2 interceptors or >= 2 engineers, or low-scoring stalemate)
    if (interceptors >= 2 || engineers >= 2 || (brief.trigger === 'halftime' && brief.ownScore === 0)) {
      const wantKits: KitId[] = ['runner', 'runner', 'engineer', 'engineer', 'interceptor', 'interceptor'];
      const needPatch = this.activeStyle !== 'anti_turtle';
      this.activeStyle = 'anti_turtle';
      this.hasUpgraded = true;
      return {
        directive: 'BREACH TURTLE: Repair 1-plank express shortcuts, smoke pedestal pickups, chain 6-7 tile relay throws along weak lane!',
        ...(brief.canSwapKits ? { kits: wantKits } : {}),
        ...(needPatch ? { hotPatchCode: BASELINE_BY_ID.adaptive_tactician.code } : {}),
        rationale: `Sighted ${interceptors} interceptors & ${engineers} engineers (score ${brief.ownScore}-${brief.enemyScore}); deploying full-kit smoke + bridge + relay tactician.`,
      };
    }

    // If own team is clearly running an underperforming / passive starter (0 captures & 0 gadgets by timeout/post-goal)
    if (!this.hasUpgraded && (totalGadgetsUsed === 0 || brief.ownScore <= brief.enemyScore)) {
      this.hasUpgraded = true;
      this.activeStyle = 'full_tactician';
      return {
        directive: 'UPGRADE SQUAD: Enable chasm routing, beacons, smoke screens, bola defense, and relay throws.',
        ...(brief.canSwapKits
          ? { kits: ['runner', 'runner', 'engineer', 'engineer', 'interceptor', 'interceptor'] }
          : {}),
        hotPatchCode: BASELINE_BY_ID.adaptive_tactician.code,
        rationale: `Zero gadget/relay utilization detected at beat ${brief.beat}; hot-patching adaptive full-kit controller.`,
      };
    }

    return {
      directive: `Hold course (${this.activeStyle}): maintain lane pressure and protect lead (${brief.ownScore}-${brief.enemyScore}).`,
      rationale: 'Current controller and kit draft are already matched to enemy pattern.',
    };
  }
}

// ---------------------------------------------------------------------------
// Built-in Coach 2: LlmLiveCoach
// Real LLM coach adapter (OpenAI-compatible HTTP API or `codex exec` CLI)
// with strict JSON output parsing and automatic safe fallback.
// ---------------------------------------------------------------------------
export interface LlmCoachOptions {
  apiUrl?: string;
  apiKey?: string;
  model?: string;
  useCodexCli?: boolean;
  fallbackCoach?: LiveCoach;
  timeoutMs?: number;
}

export class LlmLiveCoach implements LiveCoach {
  readonly id: string;
  private readonly apiUrl: string | undefined;
  private readonly apiKey: string | undefined;
  private readonly model: string;
  private readonly useCodexCli: boolean;
  private readonly fallback: LiveCoach;
  private readonly timeoutMs: number;

  constructor(options: LlmCoachOptions = {}) {
    this.apiUrl = options.apiUrl ?? process.env.LLM_API_URL;
    this.apiKey = options.apiKey ?? process.env.LLM_API_KEY ?? process.env.OPENAI_API_KEY;
    this.model = options.model ?? process.env.LLM_MODEL ?? 'gpt-4o-mini';
    this.useCodexCli = options.useCodexCli ?? process.env.CTF_COACH_CLI === 'codex';
    this.fallback = options.fallbackCoach ?? new HeuristicLiveCoach();
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.id = this.useCodexCli ? 'llm_live_coach_codex' : `llm_live_coach_${this.model}`;
  }

  private buildPrompt(brief: CoachBrief): string {
    return [
      'You are the Live Tactical Coach for a 6v6 Banner Run v2 (Capture-the-Flag) squad.',
      'Return ONLY a single valid JSON object with optional keys: "directive" (string), "rationale" (string), "kits" (array of 6 strings from runner|engineer|interceptor, only if canSwapKits is true), "hotPatchCode" (optional complete JS defining function decideTeam(obs, mem) with braced loops, no forbidden globals).',
      'Fog-filtered match brief:',
      JSON.stringify(brief),
    ].join('\n');
  }

  private parseJsonResponse(raw: string): CoachDecision | null {
    const trimmed = raw.trim();
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) return null;
    try {
      const obj = JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
      const dec: CoachDecision = {};
      if (typeof obj.directive === 'string') dec.directive = obj.directive.slice(0, 300);
      if (typeof obj.rationale === 'string') dec.rationale = obj.rationale.slice(0, 400);
      if (isValidKitList(obj.kits)) dec.kits = obj.kits;
      if (typeof obj.hotPatchCode === 'string' && obj.hotPatchCode.trim().length > 0) {
        dec.hotPatchCode = obj.hotPatchCode;
      }
      return dec;
    } catch {
      return null;
    }
  }

  async decide(brief: CoachBrief): Promise<CoachDecision> {
    const prompt = this.buildPrompt(brief);

    if (this.useCodexCli) {
      try {
        const stdout = execFileSync('codex', ['exec', prompt], {
          encoding: 'utf8',
          timeout: this.timeoutMs,
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        const parsed = this.parseJsonResponse(stdout);
        if (parsed) return parsed;
      } catch {
        return this.fallback.decide(brief);
      }
    }

    if (this.apiUrl && this.apiKey) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
          const resp = await fetch(this.apiUrl, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${this.apiKey}`,
            },
            body: JSON.stringify({
              model: this.model,
              temperature: 0.2,
              response_format: { type: 'json_object' },
              messages: [
                { role: 'system', content: 'Respond strictly with a single JSON object.' },
                { role: 'user', content: prompt },
              ],
            }),
            signal: controller.signal,
          });
          if (resp.ok) {
            const json = (await resp.json()) as {
              choices?: Array<{ message?: { content?: string } }>;
            };
            const content = json.choices?.[0]?.message?.content ?? '';
            const parsed = this.parseJsonResponse(content);
            if (parsed) return parsed;
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // Fall back safely on network/API failure
      }
    }

    return this.fallback.decide(brief);
  }
}

export interface RunCoachedMatchOptions {
  seed: number;
  family?: MapFamily;
  coachedTeam?: TeamId;
  initialKits: [readonly KitId[], readonly KitId[]];
  initialCode: [string, string];
  coach: LiveCoach;
  sandboxOptions?: SandboxOptions;
  saveReplayPath?: string;
  enableTimeouts?: boolean;
  onCoachBrief?: (brief: CoachBrief, state: MatchState) => void;
}

/**
 * Runs a complete 120-beat Mode B match with 2-speed coaching checkpoints:
 *   1. Kickoff Draft (beat 0)
 *   2. After Any Goal (capture event)
 *   3. Halftime End-Swap (beat 60 — supports both kit re-draft & code hot-patch)
 *   4. 1 Optional Timeout per half (beats 30 and 90 if trailing or scoreless)
 *
 * Every `hotPatchCode` is validated through `screenBotCode()` + `compileTeamBot()` + dry-run
 * before hot-swapping, with automatic rollback on any error.
 */
export async function runCoachedMatch(options: RunCoachedMatchOptions): Promise<CoachedReplayRecord> {
  const team: TeamId = options.coachedTeam ?? 0;
  const family: MapFamily = options.family ?? 'twin_bridges';
  const sandboxOpts: SandboxOptions = { timeoutMs: 100, ...(options.sandboxOptions ?? {}) };
  const enableTimeouts = options.enableTimeouts !== false;

  const kits: [KitId[], KitId[]] = [
    [...(options.initialKits[0].length === 6 ? options.initialKits[0] : DEFAULT_TEAM_KITS)],
    [...(options.initialKits[1].length === 6 ? options.initialKits[1] : DEFAULT_TEAM_KITS)],
  ];

  let coachedCode = options.initialCode[team];
  let coachedBot = compileTeamBot(coachedCode, sandboxOpts);
  if (!coachedBot.ok) {
    throw new Error(`Initial coached bot failed to compile: ${coachedBot.error}`);
  }
  const oppCode = options.initialCode[1 - team];
  const oppBot = compileTeamBot(oppCode, sandboxOpts);
  if (!oppBot.ok) {
    coachedBot.dispose();
    throw new Error(`Opponent bot failed to compile: ${oppBot.error}`);
  }

  const tracker = createSightingTracker();
  const everObservedEnemyIds = new Set<number>();
  const coachEvents: CoachEvent[] = [];
  let patchesApplied = 0;
  let rollbacks = 0;
  let kitSwaps = 0;
  const usedTimeout: Record<1 | 2, boolean> = { 1: false, 2: false };

  // Helper to apply a coach checkpoint synchronously/asynchronously cleanly
  const applyCoachDecision = (
    state: MatchState,
    trigger: CoachTrigger,
    decision: CoachDecision
  ): { newKits?: KitId[] } => {
    const obs = observeTeam(state, team);
    const kitsBefore = [...state.config.kits[team]];
    let kitsAfter = [...kitsBefore];
    let kitsChanged = false;
    let newKitsOut: KitId[] | undefined;

    if ((trigger === 'kickoff' || trigger === 'halftime') && isValidKitList(decision.kits)) {
      const same = decision.kits.every((k, idx) => k === kitsBefore[idx]);
      if (!same) {
        kitsAfter = [...decision.kits];
        kitsChanged = true;
        kitSwaps++;
        newKitsOut = kitsAfter;
      }
    }

    const codeHashBefore = coachedBot.codeHash;
    let codeHashAfter = codeHashBefore;
    let patchAttempted = false;
    let patchApplied = false;
    let rolledBack = false;
    let rollbackReason: string | null = null;
    let codeDiff: string | null = null;

    if (typeof decision.hotPatchCode === 'string' && decision.hotPatchCode.trim().length > 0) {
      patchAttempted = true;
      const candHash = fnv1a64Hex(decision.hotPatchCode);
      if (candHash !== codeHashBefore) {
        const val = validateHotPatch(decision.hotPatchCode, obs, sandboxOpts);
        if (val.ok) {
          codeDiff = summarizeCodeDiff(coachedCode, decision.hotPatchCode);
          coachedBot.dispose();
          coachedBot = val.bot;
          coachedCode = decision.hotPatchCode;
          codeHashAfter = coachedBot.codeHash;
          patchApplied = true;
          patchesApplied++;
        } else {
          // Automatic rollback: keep previous working `coachedBot` untouched!
          rolledBack = true;
          rollbackReason = val.reason;
          rollbacks++;
        }
      }
    }

    coachEvents.push({
      index: coachEvents.length + 1,
      team,
      beat: state.turn,
      tick: state.tick,
      period: state.period,
      trigger,
      coachId: options.coach.id,
      directive: decision.directive ?? null,
      rationale: decision.rationale ?? null,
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

    return newKitsOut ? { newKits: newKitsOut } : {};
  };

  // Pre-match Kickoff Draft (beat 0)
  const kickoffProbe = createMatch(options.seed, { family, kits });
  const kickoffObs = observeTeam(kickoffProbe, team);
  for (const pl of kickoffObs.visiblePlayers) {
    if (pl.team !== team) everObservedEnemyIds.add(pl.id);
  }
  const kickoffBrief = buildCoachBrief(kickoffProbe, team, 'kickoff', tracker, coachedBot.codeHash);
  assertZeroLeakCoachBrief(kickoffBrief, everObservedEnemyIds);
  options.onCoachBrief?.(kickoffBrief, kickoffProbe);
  const kickoffDec = await options.coach.decide(kickoffBrief);
  const kickoffApplied = applyCoachDecision(kickoffProbe, 'kickoff', kickoffDec);
  if (kickoffApplied.newKits) {
    kits[team] = kickoffApplied.newKits;
  }

  // Note: runMatch's onHalftime & onBeat are synchronous, so for async LLM coaches we support
  // both sync coaches directly inside runMatch AND async coaches via step-by-step execution when needed.
  // To guarantee 100% async compatibility (e.g. LlmLiveCoach fetch) with exact ctf-engine parity,
  // we drive beat-by-beat using ctf-engine's runMatch when sync OR stepBeat when async!
  // Actually, let's check if coach.decide returns a Promise: we can run synchronously via runMatch
  // for HeuristicLiveCoach / sync coaches, and if any checkpoint returns a Promise we still work seamlessly!
  // Even cleaner: pre-test if coach is sync or use ctf-engine's runMatch directly for sync coaches
  // AND async loop (identical to replay.ts) if coach is async!
  const isAsyncCoach = options.coach instanceof LlmLiveCoach;

  let replay: ReplayRecord;
  try {
    if (!isAsyncCoach) {
      // Uses ctf-engine's runMatch + onHalftime + onBeat directly!
      const coachedAdapter = (obs: TeamObservation, mem: unknown): { seats: SeatDecision[]; memory?: unknown } => {
        const res = coachedBot.decide(obs, mem);
        return res.hasMemoryUpdate ? { seats: res.decisions, memory: res.memory } : { seats: res.decisions };
      };
      const emberCtrl = team === 0 ? coachedAdapter : oppBot;
      const tideCtrl = team === 1 ? coachedAdapter : oppBot;

      const matchCfg: MatchConfig = { family, kits };
      replay = runMatch(options.seed, matchCfg, emberCtrl, tideCtrl, {
        sandboxOptions: sandboxOpts,
        recordFrames: true,
        onHalftime: (ctx) => {
          const teamObs = team === 0 ? ctx.emberObs : ctx.tideObs;
          for (const pl of teamObs.visiblePlayers) {
            if (pl.team !== team) everObservedEnemyIds.add(pl.id);
          }
          const brief = buildCoachBrief(ctx.state, team, 'halftime', tracker, coachedBot.codeHash);
          assertZeroLeakCoachBrief(brief, everObservedEnemyIds);
          options.onCoachBrief?.(brief, ctx.state);
          const dec = options.coach.decide(brief) as CoachDecision;
          const applied = applyCoachDecision(ctx.state, 'halftime', dec);
          if (applied.newKits) {
            return team === 0 ? { emberKits: applied.newKits } : { tideKits: applied.newKits };
          }
          return undefined;
        },
        onBeat: (state, frame) => {
          const postObs = observeTeam(state, team);
          for (const pl of postObs.visiblePlayers) {
            if (pl.team !== team) everObservedEnemyIds.add(pl.id);
          }
          updateTrackerFromTeamObs(tracker, postObs, frame);
          if (state.done || state.tick === state.config.halfTicks) return;

          const hadGoal = frame.events.some((e) => e.type === 'capture');
          const isTimeoutBeat =
            enableTimeouts &&
            !usedTimeout[state.period] &&
            ((state.period === 1 && state.turn === 30) || (state.period === 2 && state.turn === 90)) &&
            state.score[team] <= state.score[1 - team];

          if (hadGoal) {
            const brief = buildCoachBrief(state, team, 'post_goal', tracker, coachedBot.codeHash);
            assertZeroLeakCoachBrief(brief, everObservedEnemyIds);
            options.onCoachBrief?.(brief, state);
            const dec = options.coach.decide(brief) as CoachDecision;
            applyCoachDecision(state, 'post_goal', dec);
          } else if (isTimeoutBeat) {
            usedTimeout[state.period] = true;
            const brief = buildCoachBrief(state, team, 'timeout', tracker, coachedBot.codeHash);
            assertZeroLeakCoachBrief(brief, everObservedEnemyIds);
            options.onCoachBrief?.(brief, state);
            const dec = options.coach.decide(brief) as CoachDecision;
            applyCoachDecision(state, 'timeout', dec);
          }
        },
      });
    } else {
      // Async coach path (e.g. LlmLiveCoach over HTTP): run match in two halves or beat checkpoints
      // using exact ctf-engine runMatch per segment via fork-style state progression.
      // For simplicity and exact ReplayRecord parity, run half 1 & half 2 via runMatch with pre-awaited
      // halftime decision and async post-goal/timeout decisions.
      const { stepBeat, applyHalftimeKits, setTeamMemory, stateHash } = await import(
        '../../ctf-engine/src/index.ts'
      );
      const state = createMatch(options.seed, { family, kits });
      const initialConfig = structuredClone(state.config);
      const initialTiles = state.tiles.map((t) => ({ ...t }));
      const controllerHashes: [string, string] = [
        team === 0 ? coachedBot.codeHash : oppBot.codeHash,
        team === 1 ? coachedBot.codeHash : oppBot.codeHash,
      ];
      let halftimeKits: [KitId[], KitId[]] | undefined;
      const frames: ReplayFrame[] = [];
      let prevTiles = state.tiles.map((t) => ({ ...t }));

      while (!state.done) {
        const beatIdx = state.turn;
        const eventStart = state.events.length;
        const emberObs = observeTeam(state, 0);
        const tideObs = observeTeam(state, 1);

        const runBot = (bot: CompiledTeamBot, tId: TeamId, obs: TeamObservation): SeatDecision[] => {
          const res = bot.decide(obs, obs.memory);
          if (res.hasMemoryUpdate) setTeamMemory(state, tId, res.memory);
          if (!res.ok) state.telemetry.faults[tId] += res.faults;
          else if (res.illegalCommands > 0) {
            state.telemetry.illegalCommands[tId] += res.illegalCommands;
            state.telemetry.faults[tId] += 1;
          }
          return res.decisions;
        };

        const emberOrders = runBot(team === 0 ? coachedBot : oppBot, 0, emberObs);
        const tideOrders = runBot(team === 1 ? coachedBot : oppBot, 1, tideObs);
        const allOrders = [...emberOrders, ...tideOrders];
        stepBeat(state, allOrders);

        const postObs = observeTeam(state, team);
        for (const pl of postObs.visiblePlayers) {
          if (pl.team !== team) everObservedEnemyIds.add(pl.id);
        }

        if (state.period === 2 && state.tick === state.config.halfTicks && !state.done) {
          const brief = buildCoachBrief(state, team, 'halftime', tracker, coachedBot.codeHash);
          assertZeroLeakCoachBrief(brief, everObservedEnemyIds);
          options.onCoachBrief?.(brief, state);
          const dec = await options.coach.decide(brief);
          const applied = applyCoachDecision(state, 'halftime', dec);
          if (applied.newKits) {
            applyHalftimeKits(state, team === 0 ? { ember: applied.newKits } : { tide: applied.newKits });
            halftimeKits = [[...state.config.kits[0]], [...state.config.kits[1]]];
          }
        }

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
          orders: allOrders,
          radio: [
            state.inboxes[0].map((m) => ({ ...m })),
            state.inboxes[1].map((m) => ({ ...m })),
          ],
          events: state.events.slice(eventStart).map((e) => ({ ...e })),
          stateHash: stateHash(state),
        };
        frames.push(frame);
        prevTiles = state.tiles.map((t) => ({ ...t }));
        updateTrackerFromTeamObs(tracker, postObs, frame);

        if (!state.done && state.tick !== state.config.halfTicks) {
          const hadGoal = frame.events.some((e) => e.type === 'capture');
          const isTimeoutBeat =
            enableTimeouts &&
            !usedTimeout[state.period] &&
            ((state.period === 1 && state.turn === 30) || (state.period === 2 && state.turn === 90)) &&
            state.score[team] <= state.score[1 - team];

          if (hadGoal) {
            const brief = buildCoachBrief(state, team, 'post_goal', tracker, coachedBot.codeHash);
            assertZeroLeakCoachBrief(brief, everObservedEnemyIds);
            options.onCoachBrief?.(brief, state);
            const dec = await options.coach.decide(brief);
            applyCoachDecision(state, 'post_goal', dec);
          } else if (isTimeoutBeat) {
            usedTimeout[state.period] = true;
            const brief = buildCoachBrief(state, team, 'timeout', tracker, coachedBot.codeHash);
            assertZeroLeakCoachBrief(brief, everObservedEnemyIds);
            options.onCoachBrief?.(brief, state);
            const dec = await options.coach.decide(brief);
            applyCoachDecision(state, 'timeout', dec);
          }
        }
      }

      const winner: TeamId | 'draw' =
        state.score[0] > state.score[1] ? 0 : state.score[1] > state.score[0] ? 1 : 'draw';
      replay = {
        version: 'ctf.v2',
        seed: state.seed,
        family: initialConfig.family,
        config: structuredClone(initialConfig),
        initialTiles,
        controllerHashes,
        ...(halftimeKits ? { halftimeKits } : {}),
        finalScore: [state.score[0], state.score[1]],
        winner,
        finalHash: stateHash(state),
        telemetry: structuredClone(state.telemetry),
        frames,
      };
    }
  } finally {
    coachedBot.dispose();
    oppBot.dispose();
  }

  const coachedReplay: CoachedReplayRecord = {
    ...replay,
    coachEvents,
    coachSummary: {
      coachedTeam: team,
      coachId: options.coach.id,
      interventions: coachEvents.length,
      patchesApplied,
      rollbacks,
      kitSwaps,
    },
  };

  if (options.saveReplayPath) {
    saveReplayGz(options.saveReplayPath, coachedReplay);
  }

  return coachedReplay;
}
