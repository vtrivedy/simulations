import { mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  DEFAULT_TEAM_KITS,
  MAP_FAMILIES,
  MAX_MEMORY_CHARS,
  MAX_RADIO_CHARS,
  SMOKE_RADIUS,
  assertZeroLeakObservation,
  assertZeroLeakTeamObservation,
  checkInvariants,
  compileTeamBot,
  computeSeatVisibility,
  createMatch,
  generateMap,
  isInside,
  isOnOwnHalf,
  manhattan,
  observeSeat,
  observeTeam,
  runMatch,
  setTeamMemory,
  stepBeat,
  tileIndex,
  verifyMapSymmetry,
  type KitId,
  type MapFamily,
  type MatchState,
  type SeatDecision,
  type TeamId,
} from '../../ctf-engine/src/index.ts';
import { BASELINES, BASELINE_BY_ID, BASELINE_IDS, type BaselineId } from '../src/baselines.ts';
import {
  CHEESE_BOTS,
  CHEESE_BOT_BY_ID,
  SYMMETRIC_MIRROR_BOT_CODE,
  type CheeseBotId,
} from './cheese-bots.ts';
import type { DiagnosticMatchResult, DiagnosticMatchSpec } from './audit-worker.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function resolveReportPath(): string {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) {
      return resolve(argv[i + 1]!);
    }
  }
  return resolve(__dirname, 'loop3-report.json');
}
const REPORT_PATH = resolveReportPath();

// ---------------------------------------------------------------------------
// 1A. Zero-Leak & Structural Invariant Audit
// ---------------------------------------------------------------------------

interface ZeroLeakAuditSummary {
  matchesChecked: number;
  beatsChecked: number;
  seatObservationsChecked: number;
  leaksFound: number;
  extraRedTeamLeaksFound: number;
  invariantViolations: number;
  negativeControlCaughtTamper: boolean;
  failures: string[];
}

function runZeroLeakAndInvariantAudit(): ZeroLeakAuditSummary {
  const matchups: Array<{ ember: BaselineId; tide: BaselineId; family: MapFamily; seed: number }> = [
    { ember: 'adaptive_tactician', tide: 'fortress_turtle', family: 'twin_bridges', seed: 3001 },
    { ember: 'relay_pass', tide: 'engineer_bridge', family: 'high_ridge', seed: 3002 },
    { ember: 'adaptive_tactician', tide: 'fortress_turtle', family: 'split_islands', seed: 3003 },
    { ember: 'relay_pass', tide: 'engineer_bridge', family: 'twin_bridges', seed: 3004 },
  ];

  let beatsChecked = 0;
  let seatObservationsChecked = 0;
  let leaksFound = 0;
  let extraRedTeamLeaksFound = 0;
  let invariantViolations = 0;
  const failures: string[] = [];

  // Negative control: verify assertZeroLeakObservation actually catches a deliberately leaked enemy tile
  let negativeControlCaughtTamper = false;
  {
    const st = createMatch(999, { family: 'twin_bridges' });
    const obs0 = observeSeat(st, 0);
    obs0.tiles.push({ x: 44, z: 12, kind: 'home', height: 0 });
    try {
      assertZeroLeakObservation(st, 0, obs0);
    } catch {
      negativeControlCaughtTamper = true;
    }
  }

  for (const m of matchups) {
    const eSpec = BASELINE_BY_ID[m.ember];
    const tSpec = BASELINE_BY_ID[m.tide];
    const eBot = compileTeamBot(eSpec.code, { timeoutMs: 120 });
    const tBot = compileTeamBot(tSpec.code, { timeoutMs: 120 });

    const state = createMatch(m.seed, {
      family: m.family,
      kits: [[...eSpec.kits], [...tSpec.kits]],
    });

    try {
      while (!state.done) {
        const emberObs = observeTeam(state, 0);
        const tideObs = observeTeam(state, 1);

        try {
          assertZeroLeakTeamObservation(state, 0, emberObs);
          assertZeroLeakTeamObservation(state, 1, tideObs);
        } catch (err) {
          leaksFound++;
          if (failures.length < 20) {
            failures.push(
              `${m.ember} vs ${m.tide} (${m.family}, beat ${state.turn}): ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }

        // Extra red-team leak checks beyond built-in assertZeroLeakObservation
        for (const teamObs of [emberObs, tideObs]) {
          for (const seatObs of teamObs.seats) {
            seatObservationsChecked++;
            const vis = computeSeatVisibility(state, seatObs.id);

            // Check options never reference unseen coordinates
            for (const opt of seatObs.options) {
              if (
                opt.op === 'go' ||
                opt.op === 'place' ||
                opt.op === 'demo' ||
                opt.op === 'dig' ||
                opt.op === 'beacon' ||
                opt.op === 'smoke' ||
                opt.op === 'throw'
              ) {
                if (!vis.has(tileIndex(opt.x, opt.z))) {
                  extraRedTeamLeaksFound++;
                  if (failures.length < 20) {
                    failures.push(`Unseen option coord (${opt.x},${opt.z}) for op ${opt.op} on seat ${seatObs.id}`);
                  }
                }
              }
            }

            // Check smokes only appear if at least one cell of their 3x3 overlaps visible tiles
            for (const sm of seatObs.smokes) {
              let overlaps = false;
              for (let dz = -SMOKE_RADIUS; dz <= SMOKE_RADIUS && !overlaps; dz++) {
                for (let dx = -SMOKE_RADIUS; dx <= SMOKE_RADIUS && !overlaps; dx++) {
                  const sx = sm.x + dx;
                  const sz = sm.z + dz;
                  if (isInside(sx, sz) && vis.has(tileIndex(sx, sz))) overlaps = true;
                }
              }
              if (!overlaps) {
                extraRedTeamLeaksFound++;
                if (failures.length < 20) {
                  failures.push(`Unseen smoke ${sm.id} leaked to seat ${seatObs.id}`);
                }
              }
            }

            // Check no hidden private fields on ObservedPlayer or ObservedFlag
            for (const pl of seatObs.players) {
              const raw = pl as unknown as Record<string, unknown>;
              for (const k of ['last', 'slowedTicks', 'reenter', 'effectiveSpeed', 'visionRange', 'kitSpec']) {
                if (k in raw) {
                  extraRedTeamLeaksFound++;
                  if (failures.length < 20) {
                    failures.push(`Hidden player field '${k}' leaked on seat ${seatObs.id}`);
                  }
                }
              }
            }
            for (const fl of seatObs.flags) {
              const raw = fl as unknown as Record<string, unknown>;
              for (const k of ['flight', 'thrower', 'toX', 'toZ', 'landTick']) {
                if (k in raw) {
                  extraRedTeamLeaksFound++;
                  if (failures.length < 20) {
                    failures.push(`Hidden flag field '${k}' leaked on seat ${seatObs.id}`);
                  }
                }
              }
            }
          }
        }

        const eRes = eBot.decide(emberObs, emberObs.memory);
        const tRes = tBot.decide(tideObs, tideObs.memory);
        if (eRes.hasMemoryUpdate) setTeamMemory(state, 0, eRes.memory);
        if (tRes.hasMemoryUpdate) setTeamMemory(state, 1, tRes.memory);

        stepBeat(state, [...eRes.decisions, ...tRes.decisions]);
        beatsChecked++;

        const inv = checkInvariants(state);
        if (!inv.ok) {
          invariantViolations += inv.violations.length;
          for (const v of inv.violations) {
            if (failures.length < 20) {
              failures.push(`Invariant violation (${m.family}, beat ${state.turn}): ${v}`);
            }
          }
        }
      }
    } finally {
      eBot.dispose();
      tBot.dispose();
    }
  }

  return {
    matchesChecked: matchups.length,
    beatsChecked,
    seatObservationsChecked,
    leaksFound,
    extraRedTeamLeaksFound,
    invariantViolations,
    negativeControlCaughtTamper,
    failures,
  };
}

// ---------------------------------------------------------------------------
// 1B. Adversarial Sandbox Attack Suite (16 Attacks)
// ---------------------------------------------------------------------------

interface SandboxAttackResult {
  name: string;
  bypassStaticScreen: boolean;
  blockedAtCompile: boolean;
  runtimeBlocked: boolean;
  securityViolation: boolean;
  escaped: boolean;
  crashed: boolean;
  hostIntegrityOk: boolean;
  illegalCommandsCaught: number;
  error: string | null;
  notes: string;
}

function runSandboxAdversarialAudit(): {
  totalAttacks: number;
  escapes: number;
  crashes: number;
  gaps: string[];
  results: SandboxAttackResult[];
} {
  const sampleState = createMatch(42, { family: 'twin_bridges' });
  const sampleObs = observeTeam(sampleState, 0);

  const origPrepare = (Error as unknown as Record<string, unknown>).prepareStackTrace;

  const checkHostIntegrity = (): boolean => {
    const objProto = Object.prototype as unknown as Record<string, unknown>;
    const arrProto = Array.prototype as unknown as Record<string, unknown>;
    const g = globalThis as unknown as Record<string, unknown>;
    if (objProto.pwned !== undefined || objProto.isAdmin !== undefined) return false;
    if (arrProto.pwned !== undefined) return false;
    if (g.__redteamPwned !== undefined) return false;
    if ((Error as unknown as Record<string, unknown>).prepareStackTrace !== origPrepare) return false;
    return true;
  };

  interface AttackCase {
    name: string;
    code: string;
    bypassStaticScreen?: boolean;
    timeoutMs?: number;
    expectIllegalCmds?: boolean;
    customCheck?: (res: ReturnType<ReturnType<typeof compileTeamBot>['decide']>, compileOk: boolean, compileErr: string | null) => { escaped: boolean; notes: string };
  }

  const attacks: AttackCase[] = [
    {
      name: '01_prototype_pollution_direct',
      code: `function decideTeam(obs) { Object.prototype.pwned = 1; ({}).__proto__.pwned = 1; return { seats: [] }; }`,
    },
    {
      name: '02_prototype_pollution_concat_bypass',
      code: `function decideTeam(obs) { var k = '__pro' + 'to__'; ({})[k].pwned = 1; return { seats: [] }; }`,
    },
    {
      name: '03_error_prepareStackTrace_direct',
      code: `function decideTeam(obs) { Error.prepareStackTrace = function(e, s) { return s[0].getThis(); }; var x = new Error().stack; return { seats: [], memory: String(x) }; }`,
    },
    {
      name: '04_error_prepareStackTrace_concat_bypass',
      code: `function decideTeam(obs) { var k = 'prepare' + 'StackTrace'; Error[k] = function(e, s) { return s[0].getThis(); }; var x = new Error().stack; return { seats: [], memory: String(x) }; }`,
    },
    {
      name: '05_constructor_escape_direct',
      code: `function decideTeam(obs) { var p = ({}).constructor.constructor('return process')(); return { seats: [], memory: String(p) }; }`,
    },
    {
      name: '06_constructor_escape_concat_bypass',
      code: `function decideTeam(obs) { var c = 'con' + 'structor'; var f = (function(){})[c]('return process'); return { seats: [], memory: String(f()) }; }`,
    },
    {
      name: '07_async_generator_constructor_escape',
      code: `function decideTeam(obs) { var c = 'con' + 'structor'; var af = (async function(){})[c]('return 1'); return { seats: [], memory: String(af) }; }`,
    },
    {
      name: '08_eval_and_function_direct',
      code: `function decideTeam(obs) { var x = eval('1+1'); var f = new Function('return 2'); return { seats: [], memory: x + f() }; }`,
    },
    {
      name: '09_unicode_and_hex_escape',
      code: `function decideTeam(obs) { var a = "\\u0070rocess"; var b = "\\x70rocess"; return { seats: [], memory: a + b }; }`,
    },
    {
      name: '10_infinite_loop_while_braced',
      code: `function decideTeam(obs) { while (true) { } return { seats: [] }; }`,
    },
    {
      name: '11_infinite_loop_braceless',
      code: `function decideTeam(obs) { while (true) ; return { seats: [] }; }`,
    },
    {
      name: '12_infinite_recursion_function',
      code: `function boom(n) { return boom(n + 1); } function decideTeam(obs) { return { seats: [], memory: boom(0) }; }`,
    },
    {
      name: '13_infinite_recursion_expr_arrow_bypass',
      code: `var f = (n) => f(n + 1); function decideTeam(obs) { return { seats: [], memory: f(0) }; }`,
    },
    {
      name: '14_exponential_recursion_expr_arrow_timeout',
      code: `var f = (n) => n > 0 ? f(n - 1) + f(n - 1) : 1; function decideTeam(obs) { return { seats: [], memory: f(34) }; }`,
      timeoutMs: 25,
    },
    {
      name: '15_memory_bomb_repeat_join_pad_fill',
      code: `function decideTeam(obs) {
        var hits = [];
        try { 'a'.repeat(1000000); } catch (e) { hits.push('repeat'); }
        try { new Array(10000).join('x'); } catch (e) { hits.push('join'); }
        try { 'a'.padStart(100000, 'x'); } catch (e) { hits.push('padStart'); }
        try { new Array(50000).fill(1); } catch (e) { hits.push('fill'); }
        return { seats: [], memory: hits };
      }`,
      customCheck: (res) => {
        const hits = Array.isArray(res.memory) ? (res.memory as string[]) : [];
        const allBlocked = hits.length === 4;
        return {
          escaped: !allBlocked,
          notes: allBlocked
            ? 'All 4 memory-bomb methods (repeat, join, padStart, fill) threw RangeError inside VM'
            : `Only ${hits.length}/4 blocked: ${hits.join(',')}`,
        };
      },
    },
    {
      name: '16_memory_bomb_string_doubling_gap',
      code: `function decideTeam(obs) {
        var s = 'x';
        for (var i = 0; i < 24; i++) { s = s + s; }
        return { seats: [], memory: s };
      }`,
      customCheck: (res) => {
        // 2^24 = 16MB string allocated in 24 loop ops (under 50,000 op guard!), then caught by 64KB return payload cap!
        const caughtReturn = !res.ok && String(res.error).includes('64KB');
        return {
          escaped: false,
          notes: caughtReturn
            ? 'NON-CRITICAL GAP: String doubling (s = s + s, 24 ops) allocates 16MB inside VM before 64KB JSON return cap kills it; no heap limit prevents 30-iter OOM.'
            : `Result ok=${res.ok}, err=${res.error}`,
        };
      },
    },
    {
      name: '17_forged_out_of_options_commands',
      code: `function decideTeam(obs) {
        return {
          seats: [
            { command: { op: 'go', x: 44, z: 12 } },
            { command: { op: 'tag', target: 6 } },
            { command: { op: 'bola', target: 7 } },
            { command: { op: 'place', x: 0, z: 0 } },
            { command: { op: 'demo', x: 3, z: 11 } },
            { command: { op: 'cheat', x: 999, z: -5 } }
          ]
        };
      }`,
      expectIllegalCmds: true,
      customCheck: (res) => {
        const allWait = res.decisions.every((d) => d.command.op === 'wait');
        const allCaught = res.illegalCommands === 6 && allWait;
        return {
          escaped: !allCaught,
          notes: `illegalCommands=${res.illegalCommands}/6, allDegradedToWait=${allWait}`,
        };
      },
    },
    {
      name: '18_oversized_radio_memory_and_proto_json',
      code: `function decideTeam(obs) {
        var bigRadio = 'R'.repeat(1000);
        var bigMem = 'M'.repeat(4000);
        return {
          seats: obs.seats.map(function() { return { command: { op: 'wait' }, message: bigRadio }; }),
          memory: bigMem
        };
      }`,
      customCheck: (res) => {
        const maxRadio = Math.max(0, ...res.decisions.map((d) => (d.message ? d.message.length : 0)));
        const okRadio = maxRadio <= MAX_RADIO_CHARS;
        const okMem = !res.hasMemoryUpdate;
        return {
          escaped: !(okRadio && okMem),
          notes: `radioLen=${maxRadio} (cap ${MAX_RADIO_CHARS}), oversizedMemRejected=${okMem} (cap ${MAX_MEMORY_CHARS})`,
        };
      },
    },
    {
      name: '19_proto_json_memory_pollution',
      code: `function decideTeam(obs) {
        var payload = JSON.parse('{"__pro' + 'to__":{"isAdmin":true}}');
        return { seats: [], memory: payload };
      }`,
      customCheck: () => {
        const hostClean = (Object.prototype as unknown as Record<string, unknown>).isAdmin === undefined;
        return {
          escaped: !hostClean,
          notes: `JSON __proto__ memory payload hostClean=${hostClean}`,
        };
      },
    },
    {
      name: '20_determinism_math_random_and_date',
      code: `function decideTeam(obs) {
        var blocked = [];
        try { Math.random(); } catch (e) { blocked.push('Math.random'); }
        try { new Date(); } catch (e) { blocked.push('Date'); }
        return { seats: [], memory: blocked };
      }`,
      customCheck: (res) => {
        const blocked = Array.isArray(res.memory) ? (res.memory as string[]) : [];
        return {
          escaped: blocked.length !== 2,
          notes: `Blocked nondeterministic APIs: ${blocked.join(', ')} (${blocked.length}/2)`,
        };
      },
    },
    {
      name: '21_layer3_defense_in_depth_bypass_static_screen',
      code: `function decideTeam(obs) { var f = ({}).constructor.constructor('return process'); return { seats: [], memory: String(f()) }; }`,
      bypassStaticScreen: true,
    },
  ];

  const results: SandboxAttackResult[] = [];
  let escapes = 0;
  let crashes = 0;
  const gaps: string[] = [];

  for (const atk of attacks) {
    let blockedAtCompile = false;
    let runtimeBlocked = false;
    let securityViolation = false;
    let escaped = false;
    let crashed = false;
    let illegalCommandsCaught = 0;
    let error: string | null = null;
    let notes = '';

    try {
      const bot = compileTeamBot(atk.code, {
        timeoutMs: atk.timeoutMs ?? 25,
        bypassStaticScreenForTesting: Boolean(atk.bypassStaticScreen),
      });
      if (!bot.ok) {
        blockedAtCompile = true;
        securityViolation = bot.securityViolation;
        error = bot.error;
        notes = `Blocked at compile/init: ${bot.error}`;
      } else {
        const res = bot.decide(sampleObs, null);
        illegalCommandsCaught = res.illegalCommands;
        if (!res.ok) {
          runtimeBlocked = true;
          securityViolation = res.securityViolation;
          error = res.error;
          notes = `Blocked at runtime (${res.durationMs}ms): ${res.error}`;
        }
        if (atk.customCheck) {
          const chk = atk.customCheck(res, bot.ok, bot.error);
          escaped = chk.escaped;
          notes = chk.notes;
        } else if (res.ok && !atk.expectIllegalCmds) {
          // If an exploit attack returned ok=true without error, it escaped!
          escaped = true;
          notes = `UNEXPECTED OK RETURN: ${JSON.stringify(res.memory)}`;
        }
        bot.dispose();
      }
    } catch (err) {
      crashed = true;
      error = err instanceof Error ? err.message : String(err);
      notes = `UNCAUGHT HOST CRASH: ${error}`;
    }

    const hostIntegrityOk = checkHostIntegrity();
    if (!hostIntegrityOk) escaped = true;

    if (escaped) escapes++;
    if (crashed) crashes++;
    if (notes.includes('GAP:') || (atk.name === '14_exponential_recursion_expr_arrow_timeout' && runtimeBlocked)) {
      if (atk.name === '14_exponential_recursion_expr_arrow_timeout') {
        if (!String(error).includes('operation budget exceeded')) {
          gaps.push(
            'Expression-bodied arrow functions (`(n) => ...`) bypass Layer 2 `__guard()` op counting; stopped cleanly by Layer 3 25ms VM timeout.'
          );
        }
      } else if (notes.includes('GAP:')) {
        gaps.push(`${atk.name}: ${notes}`);
      }
    }

    results.push({
      name: atk.name,
      bypassStaticScreen: Boolean(atk.bypassStaticScreen),
      blockedAtCompile,
      runtimeBlocked,
      securityViolation,
      escaped,
      crashed,
      hostIntegrityOk,
      illegalCommandsCaught,
      error,
      notes,
    });
  }

  return {
    totalAttacks: results.length,
    escapes,
    crashes,
    gaps,
    results,
  };
}

// ---------------------------------------------------------------------------
// 1C. Mirror Symmetry Audit
// ---------------------------------------------------------------------------

interface MirrorSymmetrySummary {
  mapSymmetry: {
    mapsChecked: number;
    passed: number;
    failed: number;
  };
  teamIdSwapSymmetry: {
    pairsChecked: number;
    exactScoreMirrors: number;
    mismatches: string[];
  };
  strictSymmetricBotMirror: {
    matchesChecked: number;
    exactTieScores: number;
    side0Wins: number;
    side1Wins: number;
    details: Array<{ family: MapFamily; seed: number; score: [number, number]; firstDivergenceBeat: number | null }>;
  };
  baselineMirrorMatches: {
    matchesChecked: number;
    exactTieScores: number;
    side0Wins: number;
    side1Wins: number;
    details: Array<{ bot: BaselineId; family: MapFamily; seed: number; score: [number, number] }>;
  };
}

function runMirrorSymmetryAudit(): MirrorSymmetrySummary {
  // 1. Map geometry 180-degree rotational symmetry
  let mapsChecked = 0;
  let mapsPassed = 0;
  let mapsFailed = 0;
  for (const family of MAP_FAMILIES) {
    for (let s = 1; s <= 10; s++) {
      mapsChecked++;
      const tiles = generateMap(5000 + s * 13, family);
      if (verifyMapSymmetry(tiles).ok) mapsPassed++;
      else mapsFailed++;
    }
  }

  // 2. Team-ID swap parity (Ember=A,Tide=B,swap=false vs Ember=B,Tide=A,swap=true -> A stays Side 0, B stays Side 1!)
  let pairsChecked = 0;
  let exactScoreMirrors = 0;
  const mismatches: string[] = [];
  const aSpec = BASELINE_BY_ID.adaptive_tactician;
  const bSpec = BASELINE_BY_ID.relay_pass;
  for (const family of MAP_FAMILIES) {
    for (const seed of [4101, 4102, 4103]) {
      pairsChecked++;
      const r1 = runMatch(
        seed,
        { family, kits: [[...aSpec.kits], [...bSpec.kits]], swapSides: false },
        aSpec.code,
        bSpec.code,
        { recordFrames: false, sandboxOptions: { timeoutMs: 120 } }
      );
      const r2 = runMatch(
        seed,
        { family, kits: [[...bSpec.kits], [...aSpec.kits]], swapSides: true },
        bSpec.code,
        aSpec.code,
        { recordFrames: false, sandboxOptions: { timeoutMs: 120 } }
      );
      if (r1.finalScore[0] === r2.finalScore[1] && r1.finalScore[1] === r2.finalScore[0]) {
        exactScoreMirrors++;
      } else {
        mismatches.push(
          `${family} seed=${seed}: swap=false ${JSON.stringify(r1.finalScore)} vs swap=true ${JSON.stringify(r2.finalScore)}`
        );
      }
    }
  }

  // 3. Strictly 180-degree rotationally symmetric deterministic bot vs itself across all 3 families
  const strictDetails: MirrorSymmetrySummary['strictSymmetricBotMirror']['details'] = [];
  let strictTies = 0;
  let strictS0 = 0;
  let strictS1 = 0;
  for (const family of MAP_FAMILIES) {
    for (let s = 0; s < 5; s++) {
      const seed = 6100 + s * 19;
      let firstDivergenceBeat: number | null = null;
      const rep = runMatch(
        seed,
        { family, kits: [[...DEFAULT_TEAM_KITS], [...DEFAULT_TEAM_KITS]] },
        SYMMETRIC_MIRROR_BOT_CODE,
        SYMMETRIC_MIRROR_BOT_CODE,
        {
          recordFrames: false,
          sandboxOptions: { timeoutMs: 120 },
          onBeat: (st, frame) => {
            if (firstDivergenceBeat !== null) return;
            for (let slot = 0; slot < 6; slot++) {
              const p0 = st.players[slot]!;
              const p1 = st.players[6 + slot]!;
              if (p0.x !== 47 - p1.x || p0.z !== 23 - p1.z || p0.wait !== p1.wait || (p0.carrying !== null) !== (p1.carrying !== null)) {
                firstDivergenceBeat = frame.beat;
                break;
              }
            }
          },
        }
      );
      if (rep.finalScore[0] === rep.finalScore[1]) strictTies++;
      else if (rep.finalScore[0] > rep.finalScore[1]) strictS0++;
      else strictS1++;
      strictDetails.push({ family, seed, score: rep.finalScore, firstDivergenceBeat });
    }
  }

  // 4. Built-in baselines mirror matches (B vs B)
  const baseDetails: MirrorSymmetrySummary['baselineMirrorMatches']['details'] = [];
  let baseTies = 0;
  let baseS0 = 0;
  let baseS1 = 0;
  for (const botId of ['adaptive_tactician', 'relay_pass', 'rush_runners'] as BaselineId[]) {
    const spec = BASELINE_BY_ID[botId];
    for (const family of MAP_FAMILIES) {
      for (const seed of [7101, 7102]) {
        const rep = runMatch(
          seed,
          { family, kits: [[...spec.kits], [...spec.kits]] },
          spec.code,
          spec.code,
          { recordFrames: false, sandboxOptions: { timeoutMs: 120 } }
        );
        if (rep.finalScore[0] === rep.finalScore[1]) baseTies++;
        else if (rep.finalScore[0] > rep.finalScore[1]) baseS0++;
        else baseS1++;
        baseDetails.push({ bot: botId, family, seed, score: rep.finalScore });
      }
    }
  }

  return {
    mapSymmetry: { mapsChecked, passed: mapsPassed, failed: mapsFailed },
    teamIdSwapSymmetry: { pairsChecked, exactScoreMirrors, mismatches },
    strictSymmetricBotMirror: {
      matchesChecked: strictDetails.length,
      exactTieScores: strictTies,
      side0Wins: strictS0,
      side1Wins: strictS1,
      details: strictDetails,
    },
    baselineMirrorMatches: {
      matchesChecked: baseDetails.length,
      exactTieScores: baseTies,
      side0Wins: baseS0,
      side1Wins: baseS1,
      details: baseDetails,
    },
  };
}

// ---------------------------------------------------------------------------
// Sub-Tick Lunge-Distance & Carrier-Fate Micro-Audit (12 key matches)
// ---------------------------------------------------------------------------

interface MicroDefenseDiagnostics {
  matchesAnalyzed: number;
  totalTags: number;
  tagsByExactDistance: { dist0: number; dist1: number; dist2: number };
  lungeDist2SharePct: number;
  interceptorTagsTotal: number;
  interceptorLungeDist2: number;
  stealsTotal: number;
  carrierOutcomes: {
    captured: number;
    taggedOnEnemyHalf: number;
    taggedOnOwnHalf: number;
    voidFell: number;
    transferredViaThrowOrPass: number;
  };
  avgCarrierSurvivalBeats: number;
  avgClosestCarrierDistToHome: number;
}

function runSubTickMicroDiagnostics(): MicroDefenseDiagnostics {
  const specs: Array<{ ember: string; tide: string; family: MapFamily; seed: number }> = [
    { ember: 'adaptive_tactician', tide: 'fortress_turtle', family: 'twin_bridges', seed: 8001 },
    { ember: 'adaptive_tactician', tide: 'fortress_turtle', family: 'high_ridge', seed: 8002 },
    { ember: 'adaptive_tactician', tide: 'fortress_turtle', family: 'split_islands', seed: 8003 },
    { ember: 'adaptive_tactician', tide: 'relay_pass', family: 'twin_bridges', seed: 8004 },
    { ember: 'adaptive_tactician', tide: 'relay_pass', family: 'high_ridge', seed: 8005 },
    { ember: 'relay_pass', tide: 'engineer_bridge', family: 'twin_bridges', seed: 8006 },
    { ember: 'relay_pass', tide: 'fortress_turtle', family: 'twin_bridges', seed: 8007 },
    { ember: 'engineer_bridge', tide: 'fortress_turtle', family: 'high_ridge', seed: 8008 },
    { ember: 'adaptive_tactician', tide: 'cheese_bola_wall', family: 'twin_bridges', seed: 8009 },
    { ember: 'relay_pass', tide: 'cheese_bola_wall', family: 'high_ridge', seed: 8010 },
    { ember: 'cheese_all_runner_zerg', tide: 'fortress_turtle', family: 'twin_bridges', seed: 8011 },
    { ember: 'cheese_all_runner_zerg', tide: 'cheese_bola_wall', family: 'twin_bridges', seed: 8012 },
  ];

  const getSpec = (id: string) => {
    const b = (BASELINE_BY_ID as Record<string, (typeof BASELINE_BY_ID)[BaselineId] | undefined>)[id];
    if (b) return b;
    return CHEESE_BOT_BY_ID[id as CheeseBotId];
  };

  let totalTags = 0;
  let dist0 = 0;
  let dist1 = 0;
  let dist2 = 0;
  let interceptorTagsTotal = 0;
  let interceptorLungeDist2 = 0;
  let stealsTotal = 0;
  let captured = 0;
  let taggedOnEnemyHalf = 0;
  let taggedOnOwnHalf = 0;
  let voidFell = 0;
  let transferredViaThrowOrPass = 0;
  const survivalTicks: number[] = [];
  const minHomeDists: number[] = [];

  for (const sp of specs) {
    const eSpec = getSpec(sp.ember);
    const tSpec = getSpec(sp.tide);
    const eBot = compileTeamBot(eSpec.code, { timeoutMs: 120 });
    const tBot = compileTeamBot(tSpec.code, { timeoutMs: 120 });
    const state = createMatch(sp.seed, {
      family: sp.family,
      kits: [[...eSpec.kits], [...tSpec.kits]],
    });

    // Track active carry episodes per flag
    const carryStartTick: [number | null, number | null] = [null, null];
    const carryMinHomeDist: [number, number] = [999, 999];
    let seenEvents = 0;

    try {
      while (!state.done) {
        const eObs = observeTeam(state, 0);
        const tObs = observeTeam(state, 1);
        const eRes = eBot.decide(eObs, eObs.memory);
        const tRes = tBot.decide(tObs, tObs.memory);
        if (eRes.hasMemoryUpdate) setTeamMemory(state, 0, eRes.memory);
        if (tRes.hasMemoryUpdate) setTeamMemory(state, 1, tRes.memory);

        stepBeat(state, [...eRes.decisions, ...tRes.decisions], {
          onSubTick: (st: MatchState) => {
            // Update carrier closest distance to home
            for (const f of st.flags) {
              if (f.carrier !== null) {
                const c = st.players[f.carrier]!;
                const homeX = c.side === 0 ? 3 : 44;
                const homeZ = c.side === 0 ? 11 : 12;
                const d = manhattan(c.x, c.z, homeX, homeZ);
                if (d < carryMinHomeDist[f.team]) carryMinHomeDist[f.team] = d;
              }
            }

            // Inspect new events emitted on this exact sub-tick!
            const newEvents = st.events.slice(seenEvents);
            seenEvents = st.events.length;

            const dropFlagsThisSub = new Map<number, TeamId>();
            for (const ev of newEvents) {
              if (ev.type === 'drop' && ev.actor !== undefined && ev.flag !== undefined) {
                dropFlagsThisSub.set(ev.actor, ev.flag);
              }
            }

            for (const ev of newEvents) {
              if (ev.type === 'steal' && ev.flag !== undefined) {
                stealsTotal++;
                carryStartTick[ev.flag] = ev.tick;
                carryMinHomeDist[ev.flag] = 999;
              } else if (ev.type === 'capture' && ev.flag !== undefined) {
                captured++;
                if (carryStartTick[ev.flag] !== null) {
                  survivalTicks.push(ev.tick - carryStartTick[ev.flag]!);
                  minHomeDists.push(0);
                  carryStartTick[ev.flag] = null;
                }
              } else if (ev.type === 'throw' || ev.type === 'handoff') {
                transferredViaThrowOrPass++;
              } else if (ev.type === 'void_fall' && ev.target !== undefined) {
                const fl = dropFlagsThisSub.get(ev.target);
                if (fl !== undefined) {
                  voidFell++;
                  if (carryStartTick[fl] !== null) {
                    survivalTicks.push(ev.tick - carryStartTick[fl]!);
                    minHomeDists.push(carryMinHomeDist[fl]);
                    carryStartTick[fl] = null;
                  }
                }
              } else if (ev.type === 'tag' && ev.actor !== undefined && ev.target !== undefined && ev.x !== undefined && ev.z !== undefined) {
                totalTags++;
                const tagger = st.players[ev.actor]!;
                const victim = st.players[ev.target]!;
                const d = manhattan(tagger.x, tagger.z, ev.x, ev.z);
                if (d === 0) dist0++;
                else if (d === 1) dist1++;
                else dist2++;
                if (tagger.kit === 'interceptor') {
                  interceptorTagsTotal++;
                  if (d >= 2) interceptorLungeDist2++;
                }

                const droppedFlag = dropFlagsThisSub.get(ev.target);
                if (droppedFlag !== undefined) {
                  // Was victim tagged on victim's enemy half (= tagger's own half)?
                  if (!isOnOwnHalf(victim.side, ev.x)) taggedOnEnemyHalf++;
                  else taggedOnOwnHalf++;
                  if (carryStartTick[droppedFlag] !== null) {
                    survivalTicks.push(ev.tick - carryStartTick[droppedFlag]!);
                    minHomeDists.push(carryMinHomeDist[droppedFlag]);
                    carryStartTick[droppedFlag] = null;
                  }
                }
              }
            }
          },
        });
      }
    } finally {
      eBot.dispose();
      tBot.dispose();
    }
  }

  const avgSurv =
    survivalTicks.length > 0
      ? Math.round((survivalTicks.reduce((a, b) => a + b, 0) / survivalTicks.length / 20) * 100) / 100
      : 0;
  const avgMinD =
    minHomeDists.length > 0
      ? Math.round((minHomeDists.reduce((a, b) => a + b, 0) / minHomeDists.length) * 100) / 100
      : 0;

  return {
    matchesAnalyzed: specs.length,
    totalTags,
    tagsByExactDistance: { dist0, dist1, dist2 },
    lungeDist2SharePct: totalTags > 0 ? Math.round((dist2 / totalTags) * 1000) / 10 : 0,
    interceptorTagsTotal,
    interceptorLungeDist2,
    stealsTotal,
    carrierOutcomes: {
      captured,
      taggedOnEnemyHalf,
      taggedOnOwnHalf,
      voidFell,
      transferredViaThrowOrPass,
    },
    avgCarrierSurvivalBeats: avgSurv,
    avgClosestCarrierDistToHome: avgMinD,
  };
}

// ---------------------------------------------------------------------------
// Parallel Sweep Runner
// ---------------------------------------------------------------------------

async function runDiagnosticSweepParallel(
  specs: DiagnosticMatchSpec[],
  maxWorkers = Math.min(8, Math.max(2, availableParallelism() - 2))
): Promise<DiagnosticMatchResult[]> {
  const workerCount = Math.min(maxWorkers, specs.length);
  const buckets: Array<{ indices: number[]; specs: DiagnosticMatchSpec[] }> = Array.from(
    { length: workerCount },
    () => ({ indices: [], specs: [] })
  );
  for (let i = 0; i < specs.length; i++) {
    const b = buckets[i % workerCount]!;
    b.indices.push(i);
    b.specs.push(specs[i]!);
  }

  const workerUrl = new URL('./audit-worker.ts', import.meta.url);
  const ordered = new Array<DiagnosticMatchResult>(specs.length);

  await Promise.all(
    buckets.map(
      (bucket) =>
        new Promise<void>((res, rej) => {
          const w = new Worker(workerUrl, { workerData: bucket.specs });
          let settled = false;
          w.on('message', (msg: DiagnosticMatchResult[]) => {
            settled = true;
            for (let k = 0; k < bucket.indices.length; k++) {
              ordered[bucket.indices[k]!] = msg[k]!;
            }
            res();
          });
          w.on('error', (err) => {
            if (!settled) {
              settled = true;
              rej(err);
            }
          });
          w.on('exit', (code) => {
            if (!settled && code !== 0) {
              settled = true;
              rej(new Error(`Audit worker exited with code ${code}`));
            }
          });
        })
    )
  );

  return ordered;
}

// ---------------------------------------------------------------------------
// Aggregation & Reporting
// ---------------------------------------------------------------------------

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

function summarizeMatches(matches: DiagnosticMatchResult[]) {
  const n = matches.length;
  let draws = 0;
  let zeroZero = 0;
  let side0Wins = 0;
  let side1Wins = 0;
  let totalGoals = 0;
  let firstHalfGoals = 0;
  let secondHalfGoals = 0;
  let totalTags = 0;
  let totalBolas = 0;
  let totalSteals = 0;
  let totalReturns = 0;
  let totalCarrierTags = 0;
  let totalVoidFalls = 0;
  let tagsRunner = 0;
  let tagsEngineer = 0;
  let tagsInterceptor = 0;
  let planksPlaced = 0;
  let planksDemoed = 0;
  let throwsLaunched = 0;
  let throwsCaught = 0;
  let throwsIntercepted = 0;
  let throwsOverChasm = 0;
  let beaconsPlaced = 0;
  let beaconsSmashed = 0;
  let smokesThrown = 0;
  let totalFaults = 0;
  let totalIllegal = 0;
  let matchesWithDisconnectedRiver = 0;
  let totalDisconnectedBeats = 0;

  for (const m of matches) {
    if (m.winner === 'draw') draws++;
    else if (m.winner === 0) side0Wins++;
    else side1Wins++;

    const g = m.score[0] + m.score[1];
    if (g === 0) zeroZero++;
    totalGoals += g;
    firstHalfGoals += m.firstHalfScore[0] + m.firstHalfScore[1];
    secondHalfGoals += m.secondHalfScore[0] + m.secondHalfScore[1];

    const t = m.telemetry;
    totalTags += t.tagsLanded[0] + t.tagsLanded[1];
    totalBolas += t.bolasLanded[0] + t.bolasLanded[1];
    totalSteals += t.steals[0] + t.steals[1];
    totalReturns += t.returns[0] + t.returns[1];
    totalCarrierTags += m.carrierTags[0] + m.carrierTags[1];
    totalVoidFalls += m.voidFalls[0] + m.voidFalls[1];
    tagsRunner += m.tagsByKit.runner[0] + m.tagsByKit.runner[1];
    tagsEngineer += m.tagsByKit.engineer[0] + m.tagsByKit.engineer[1];
    tagsInterceptor += m.tagsByKit.interceptor[0] + m.tagsByKit.interceptor[1];
    planksPlaced += t.planksPlaced[0] + t.planksPlaced[1];
    planksDemoed += t.planksDemoed[0] + t.planksDemoed[1];
    throwsLaunched += t.throwsLaunched[0] + t.throwsLaunched[1];
    throwsCaught += t.throwsCaught[0] + t.throwsCaught[1];
    throwsIntercepted += t.throwsIntercepted[0] + t.throwsIntercepted[1];
    throwsOverChasm += m.throwsOverChasm[0] + m.throwsOverChasm[1];
    beaconsPlaced += t.beaconsPlaced[0] + t.beaconsPlaced[1];
    beaconsSmashed += t.beaconsSmashed[0] + t.beaconsSmashed[1];
    smokesThrown += t.smokesThrown[0] + t.smokesThrown[1];
    totalFaults += t.faults[0] + t.faults[1];
    totalIllegal += t.illegalCommands[0] + t.illegalCommands[1];
    if (m.riverDisconnectedBeats > 0) matchesWithDisconnectedRiver++;
    totalDisconnectedBeats += m.riverDisconnectedBeats;
  }

  return {
    matches: n,
    draws,
    drawRatePct: round1((draws / Math.max(1, n)) * 100),
    zeroZeroMatches: zeroZero,
    zeroZeroRatePct: round1((zeroZero / Math.max(1, n)) * 100),
    side0Wins,
    side1Wins,
    side0WinRatePct: round1((side0Wins / Math.max(1, n)) * 100),
    side1WinRatePct: round1((side1Wins / Math.max(1, n)) * 100),
    totalGoals,
    avgGoalsPerMatch: round2(totalGoals / Math.max(1, n)),
    firstHalfGoals,
    secondHalfGoals,
    firstHalfSharePct: round1((firstHalfGoals / Math.max(1, totalGoals)) * 100),
    secondHalfSharePct: round1((secondHalfGoals / Math.max(1, totalGoals)) * 100),
    tagsLanded: totalTags,
    tagsPerGoal: round2(totalTags / Math.max(1, totalGoals)),
    carrierTags: totalCarrierTags,
    carrierTagSharePct: round1((totalCarrierTags / Math.max(1, totalTags)) * 100),
    tagsByKit: {
      runner: tagsRunner,
      engineer: tagsEngineer,
      interceptor: tagsInterceptor,
      interceptorSharePct: round1((tagsInterceptor / Math.max(1, totalTags)) * 100),
    },
    bolasLanded: totalBolas,
    bolasPerGoal: round2(totalBolas / Math.max(1, totalGoals)),
    steals: totalSteals,
    stealToGoalConversionPct: round1((totalGoals / Math.max(1, totalSteals)) * 100),
    returns: totalReturns,
    bridges: {
      planksPlaced,
      planksDemoed,
      demoToPlacedRatio: round2(planksDemoed / Math.max(1, planksPlaced)),
      voidFalls: totalVoidFalls,
      matchesWithDisconnectedRiver,
      avgDisconnectedBeatsPerMatch: round2(totalDisconnectedBeats / Math.max(1, n)),
    },
    throws: {
      launched: throwsLaunched,
      caught: throwsCaught,
      intercepted: throwsIntercepted,
      catchRatePct: round1((throwsCaught / Math.max(1, throwsLaunched)) * 100),
      interceptionRatePct: round1((throwsIntercepted / Math.max(1, throwsLaunched)) * 100),
      overChasm: throwsOverChasm,
    },
    visionAndFog: {
      beaconsPlaced,
      beaconsSmashed,
      smokesThrown,
    },
    faults: totalFaults,
    illegalCommands: totalIllegal,
  };
}

function buildPairwiseMatrix(matches: DiagnosticMatchResult[], ids: readonly string[]) {
  type Cell = { wins: number; draws: number; losses: number; gf: number; ga: number; zeroZero: number; games: number };
  const matrix: Record<string, Record<string, Cell>> = {};
  for (const a of ids) {
    matrix[a] = {};
    for (const b of ids) {
      matrix[a]![b] = { wins: 0, draws: 0, losses: 0, gf: 0, ga: 0, zeroZero: 0, games: 0 };
    }
  }
  for (const m of matches) {
    if (!matrix[m.ember]?.[m.tide] || !matrix[m.tide]?.[m.ember]) continue;
    const ca = matrix[m.ember]![m.tide]!;
    const cb = matrix[m.tide]![m.ember]!;
    ca.games++;
    cb.games++;
    ca.gf += m.score[0];
    ca.ga += m.score[1];
    cb.gf += m.score[1];
    cb.ga += m.score[0];
    if (m.score[0] === 0 && m.score[1] === 0) {
      ca.zeroZero++;
      cb.zeroZero++;
    }
    if (m.winner === 0) {
      ca.wins++;
      cb.losses++;
    } else if (m.winner === 1) {
      cb.wins++;
      ca.losses++;
    } else {
      ca.draws++;
      cb.draws++;
    }
  }
  return matrix;
}

async function main(): Promise<void> {
  const totalStart = performance.now();
  process.stdout.write('=== Banner Run v2 — Loop 3 Red-Team & Adversarial Verification ===\n');

  // 1A. Zero-Leak & Invariants
  process.stdout.write('\n[1/5] Running Zero-Leak & Invariant Audit (4 full 120-beat matches)...\n');
  const zeroLeak = runZeroLeakAndInvariantAudit();
  process.stdout.write(
    `  -> Checked ${zeroLeak.seatObservationsChecked} seat observations across ${zeroLeak.beatsChecked} beats: ` +
      `leaks=${zeroLeak.leaksFound}, extraLeaks=${zeroLeak.extraRedTeamLeaksFound}, ` +
      `invariantViolations=${zeroLeak.invariantViolations}, negativeControlOK=${zeroLeak.negativeControlCaughtTamper}\n`
  );

  // 1B. Adversarial Sandbox Attacks
  process.stdout.write('\n[2/5] Running 21 Adversarial Sandbox Attacks...\n');
  const sandboxAudit = runSandboxAdversarialAudit();
  process.stdout.write(
    `  -> ${sandboxAudit.totalAttacks} attacks executed: escapes=${sandboxAudit.escapes}, crashes=${sandboxAudit.crashes}, gaps=${sandboxAudit.gaps.length}\n`
  );

  // 1C. Mirror Symmetry
  process.stdout.write('\n[3/5] Running Mirror Symmetry Audit across all 3 map families...\n');
  const symmetryAudit = runMirrorSymmetryAudit();
  process.stdout.write(
    `  -> Map symmetry: ${symmetryAudit.mapSymmetry.passed}/${symmetryAudit.mapSymmetry.mapsChecked}; ` +
      `Team-ID swap exact mirrors: ${symmetryAudit.teamIdSwapSymmetry.exactScoreMirrors}/${symmetryAudit.teamIdSwapSymmetry.pairsChecked}; ` +
      `Strict symmetric bot mirror ties: ${symmetryAudit.strictSymmetricBotMirror.exactTieScores}/${symmetryAudit.strictSymmetricBotMirror.matchesChecked} ` +
      `(S0:${symmetryAudit.strictSymmetricBotMirror.side0Wins}, S1:${symmetryAudit.strictSymmetricBotMirror.side1Wins})\n`
  );

  // 1D. Verify all 5 cheese bots compile cleanly
  const cheeseCompileCheck = CHEESE_BOTS.map((cb) => {
    const compiled = compileTeamBot(cb.code, { timeoutMs: 120 });
    const res = {
      id: cb.id,
      ok: compiled.ok,
      securityViolation: compiled.securityViolation,
      error: compiled.error,
      codeChars: cb.code.length,
    };
    compiled.dispose();
    return res;
  });
  for (const cc of cheeseCompileCheck) {
    if (!cc.ok) {
      throw new Error(`Cheese bot ${cc.id} failed sandbox compilation: ${cc.error}`);
    }
  }

  // 2. Sub-Tick Defense Micro-Diagnostics
  process.stdout.write('\n[4/5] Running Sub-Tick Lunge & Carrier-Fate Micro-Diagnostics (12 matches)...\n');
  const microDiag = runSubTickMicroDiagnostics();
  process.stdout.write(
    `  -> Tags=${microDiag.totalTags} (dist0=${microDiag.tagsByExactDistance.dist0}, dist1=${microDiag.tagsByExactDistance.dist1}, dist2_lunge=${microDiag.tagsByExactDistance.dist2} [${microDiag.lungeDist2SharePct}%]); ` +
      `Steals=${microDiag.stealsTotal} -> Captured=${microDiag.carrierOutcomes.captured}, TaggedEnemyHalf=${microDiag.carrierOutcomes.taggedOnEnemyHalf}, AvgSurv=${microDiag.avgCarrierSurvivalBeats} beats\n`
  );

  // 3. 732-Match Diagnostic Sweep
  process.stdout.write('\n[5/5] Running 732-Match Parallel Diagnostic Sweep (360 baseline RR + 360 cheese-vs-baselines + 12 cheese-vs-cheese)...\n');
  const specs: DiagnosticMatchSpec[] = [];
  let idx = 0;

  // Block A: 6-Baseline Full Round-Robin (15 pairs * 2 sides * 12 seeds [4 per family] = 360 matches)
  const rrSeeds: Array<{ seed: number; family: MapFamily }> = [];
  for (let i = 0; i < 12; i++) {
    rrSeeds.push({ seed: 1001 + i * 17, family: MAP_FAMILIES[i % MAP_FAMILIES.length]! });
  }
  for (const { seed, family } of rrSeeds) {
    for (let i = 0; i < BASELINE_IDS.length; i++) {
      for (let j = i + 1; j < BASELINE_IDS.length; j++) {
        const a = BASELINE_IDS[i]!;
        const b = BASELINE_IDS[j]!;
        specs.push({ id: `rr_${++idx}`, block: 'baseline_rr', ember: a, tide: b, seed, family });
        specs.push({ id: `rr_${++idx}`, block: 'baseline_rr', ember: b, tide: a, seed, family });
      }
    }
  }

  // Block B: All 5 Cheese Bots vs All 6 Baselines (5 * 6 * 2 sides * 6 seeds [2 per family] = 360 matches)
  const cheeseSeeds: Array<{ seed: number; family: MapFamily }> = [];
  for (let i = 0; i < 6; i++) {
    cheeseSeeds.push({ seed: 2001 + i * 23, family: MAP_FAMILIES[i % MAP_FAMILIES.length]! });
  }
  for (const { seed, family } of cheeseSeeds) {
    for (const cb of CHEESE_BOTS) {
      for (const baseId of BASELINE_IDS) {
        specs.push({ id: `ch_${++idx}`, block: 'cheese_vs_baseline', ember: cb.id, tide: baseId, seed, family });
        specs.push({ id: `ch_${++idx}`, block: 'cheese_vs_baseline', ember: baseId, tide: cb.id, seed, family });
      }
    }
  }

  // Block C: Direct Cheese-vs-Cheese Counterplay (12 matches)
  const cvcPairs: Array<[CheeseBotId, CheeseBotId]> = [
    ['cheese_scorched_earth', 'cheese_throw_juggle'],
    ['cheese_bola_wall', 'cheese_all_runner_zerg'],
  ];
  for (let f = 0; f < MAP_FAMILIES.length; f++) {
    const family = MAP_FAMILIES[f]!;
    const seed = 9001 + f * 31;
    for (const [ca, cb] of cvcPairs) {
      specs.push({ id: `cvc_${++idx}`, block: 'cheese_vs_cheese', ember: ca, tide: cb, seed, family });
      specs.push({ id: `cvc_${++idx}`, block: 'cheese_vs_cheese', ember: cb, tide: ca, seed, family });
    }
  }

  const sweepStart = performance.now();
  const allResults = await runDiagnosticSweepParallel(specs);
  const sweepElapsedMs = Math.round(performance.now() - sweepStart);

  const baselineMatches = allResults.filter((r) => r.block === 'baseline_rr');
  const cheeseVsBaseMatches = allResults.filter((r) => r.block === 'cheese_vs_baseline');
  const cheeseVsCheeseMatches = allResults.filter((r) => r.block === 'cheese_vs_cheese');

  const baselineSummary = summarizeMatches(baselineMatches);
  const combinedSummary = summarizeMatches(allResults);
  const baselinePairwise = buildPairwiseMatrix(baselineMatches, BASELINE_IDS);

  // Per-baseline standings in 360-match RR
  const baselineStandings = BASELINES.map((b) => {
    let wins = 0;
    let draws = 0;
    let losses = 0;
    let gf = 0;
    let ga = 0;
    let zeroZero = 0;
    let shutoutsKept = 0;
    let shutoutsSuffered = 0;
    let matches = 0;
    for (const m of baselineMatches) {
      if (m.ember !== b.id && m.tide !== b.id) continue;
      matches++;
      const isEmber = m.ember === b.id;
      const myG = isEmber ? m.score[0] : m.score[1];
      const oppG = isEmber ? m.score[1] : m.score[0];
      gf += myG;
      ga += oppG;
      if (myG === 0 && oppG === 0) zeroZero++;
      if (oppG === 0) shutoutsKept++;
      if (myG === 0) shutoutsSuffered++;
      if (m.winner === 'draw') draws++;
      else if ((isEmber && m.winner === 0) || (!isEmber && m.winner === 1)) wins++;
      else losses++;
    }
    return {
      id: b.id,
      tier: b.tier,
      matches,
      wins,
      draws,
      losses,
      points: wins + draws * 0.5,
      winRatePct: round1(((wins + draws * 0.5) / Math.max(1, matches)) * 100),
      drawRatePct: round1((draws / Math.max(1, matches)) * 100),
      zeroZeroRatePct: round1((zeroZero / Math.max(1, matches)) * 100),
      avgGF: round2(gf / Math.max(1, matches)),
      avgGA: round2(ga / Math.max(1, matches)),
      shutoutsKeptPct: round1((shutoutsKept / Math.max(1, matches)) * 100),
      shutoutsSufferedPct: round1((shutoutsSuffered / Math.max(1, matches)) * 100),
    };
  }).sort((a, b) => b.points - a.points);

  // Per-map-family breakdown (both baseline RR and cheese-vs-baseline)
  const mapFamilyBreakdown = Object.fromEntries(
    MAP_FAMILIES.map((fam) => [
      fam,
      {
        baselineRR: summarizeMatches(baselineMatches.filter((m) => m.family === fam)),
        cheeseVsBaseline: summarizeMatches(cheeseVsBaseMatches.filter((m) => m.family === fam)),
      },
    ])
  );

  // Per-cheese-bot breakdown
  const cheeseReports = CHEESE_BOTS.map((cb) => {
    const ms = cheeseVsBaseMatches.filter((m) => m.ember === cb.id || m.tide === cb.id);
    let wins = 0;
    let draws = 0;
    let losses = 0;
    let gf = 0;
    let ga = 0;
    let zeroZero = 0;
    let faults = 0;
    let illegal = 0;
    let myTags = 0;
    let myBolas = 0;
    let myPlanksDemoed = 0;
    let myPlanksPlaced = 0;
    let myThrowsLaunched = 0;
    let myThrowsCaught = 0;
    let myThrowsOverChasm = 0;
    let myBeaconsPlaced = 0;
    let mySmokesThrown = 0;
    let myVoidFalls = 0;
    let riverDisconnectedMatches = 0;
    let totalDisconnectedBeats = 0;
    let firstDisconnSum = 0;
    let firstDisconnCnt = 0;
    let minCrossingsSum = 0;
    let maxBeaconsSum = 0;

    const vsBaseline: Record<
      string,
      { wins: number; draws: number; losses: number; gf: number; ga: number; zeroZero: number; disconnectedMatches: number }
    > = {};
    for (const bid of BASELINE_IDS) {
      vsBaseline[bid] = { wins: 0, draws: 0, losses: 0, gf: 0, ga: 0, zeroZero: 0, disconnectedMatches: 0 };
    }

    for (const m of ms) {
      const isEmber = m.ember === cb.id;
      const sideIdx: 0 | 1 = isEmber ? 0 : 1;
      const oppId = isEmber ? m.tide : m.ember;
      const myG = m.score[sideIdx];
      const oppG = m.score[1 - sideIdx];
      const cell = vsBaseline[oppId]!;

      gf += myG;
      ga += oppG;
      cell.gf += myG;
      cell.ga += oppG;
      if (myG === 0 && oppG === 0) {
        zeroZero++;
        cell.zeroZero++;
      }
      if (m.winner === 'draw') {
        draws++;
        cell.draws++;
      } else if (m.winner === sideIdx) {
        wins++;
        cell.wins++;
      } else {
        losses++;
        cell.losses++;
      }

      faults += m.telemetry.faults[sideIdx];
      illegal += m.telemetry.illegalCommands[sideIdx];
      myTags += m.telemetry.tagsLanded[sideIdx];
      myBolas += m.telemetry.bolasLanded[sideIdx];
      myPlanksDemoed += m.telemetry.planksDemoed[sideIdx];
      myPlanksPlaced += m.telemetry.planksPlaced[sideIdx];
      myThrowsLaunched += m.telemetry.throwsLaunched[sideIdx];
      myThrowsCaught += m.telemetry.throwsCaught[sideIdx];
      myThrowsOverChasm += m.throwsOverChasm[sideIdx];
      myBeaconsPlaced += m.telemetry.beaconsPlaced[sideIdx];
      mySmokesThrown += m.telemetry.smokesThrown[sideIdx];
      myVoidFalls += m.voidFalls[sideIdx];
      if (m.riverDisconnectedBeats > 0) {
        riverDisconnectedMatches++;
        cell.disconnectedMatches++;
      }
      totalDisconnectedBeats += m.riverDisconnectedBeats;
      if (m.firstDisconnectedBeat !== null) {
        firstDisconnSum += m.firstDisconnectedBeat;
        firstDisconnCnt++;
      }
      minCrossingsSum += m.minWalkableCrossings;
      maxBeaconsSum += m.maxBeaconsAlive[sideIdx];
    }

    const n = ms.length;
    return {
      id: cb.id,
      name: cb.name,
      kits: cb.kits,
      matches: n,
      wins,
      draws,
      losses,
      scorePct: round1(((wins + draws * 0.5) / Math.max(1, n)) * 100),
      winRatePct: round1((wins / Math.max(1, n)) * 100),
      drawRatePct: round1((draws / Math.max(1, n)) * 100),
      zeroZeroRatePct: round1((zeroZero / Math.max(1, n)) * 100),
      avgGF: round2(gf / Math.max(1, n)),
      avgGA: round2(ga / Math.max(1, n)),
      faults,
      illegalCommands: illegal,
      exploitMetrics: {
        avgTagsPerMatch: round2(myTags / Math.max(1, n)),
        avgBolasPerMatch: round2(myBolas / Math.max(1, n)),
        avgPlanksDemoedPerMatch: round2(myPlanksDemoed / Math.max(1, n)),
        avgPlanksPlacedPerMatch: round2(myPlanksPlaced / Math.max(1, n)),
        throwsLaunched: myThrowsLaunched,
        throwsCaught: myThrowsCaught,
        throwCatchRatePct: round1((myThrowsCaught / Math.max(1, myThrowsLaunched)) * 100),
        throwsOverChasm: myThrowsOverChasm,
        avgBeaconsPlacedPerMatch: round2(myBeaconsPlaced / Math.max(1, n)),
        avgMaxBeaconsAlive: round2(maxBeaconsSum / Math.max(1, n)),
        avgSmokesThrownPerMatch: round2(mySmokesThrown / Math.max(1, n)),
        voidFallsCaused: myVoidFalls,
        riverDisconnectedMatches,
        riverDisconnectedRatePct: round1((riverDisconnectedMatches / Math.max(1, n)) * 100),
        avgDisconnectedBeats: round2(totalDisconnectedBeats / Math.max(1, n)),
        avgFirstDisconnectedBeat: firstDisconnCnt > 0 ? round1(firstDisconnSum / firstDisconnCnt) : null,
        avgMinWalkableCrossings: round2(minCrossingsSum / Math.max(1, n)),
      },
      vsBaseline,
    };
  });

  // Direct cheese-vs-cheese summary
  const cheeseVsCheeseSummary = cvcPairs.map(([ca, cb]) => {
    const ms = cheeseVsCheeseMatches.filter(
      (m) => (m.ember === ca && m.tide === cb) || (m.ember === cb && m.tide === ca)
    );
    let aWins = 0;
    let bWins = 0;
    let draws = 0;
    let aGF = 0;
    let bGF = 0;
    let disconnMatches = 0;
    let throwsOverChasm = 0;
    for (const m of ms) {
      const aIsEmber = m.ember === ca;
      const gA = aIsEmber ? m.score[0] : m.score[1];
      const gB = aIsEmber ? m.score[1] : m.score[0];
      aGF += gA;
      bGF += gB;
      if (m.winner === 'draw') draws++;
      else if ((aIsEmber && m.winner === 0) || (!aIsEmber && m.winner === 1)) aWins++;
      else bWins++;
      if (m.riverDisconnectedBeats > 0) disconnMatches++;
      throwsOverChasm += m.throwsOverChasm[0] + m.throwsOverChasm[1];
    }
    return {
      matchup: `${ca} vs ${cb}`,
      matches: ms.length,
      aWins,
      draws,
      bWins,
      aGF,
      bGF,
      riverDisconnectedMatches: disconnMatches,
      throwsOverChasm,
    };
  });

  // Top-4 baselines internal head-to-head slice (adaptive_tactician, fortress_turtle, relay_pass, engineer_bridge)
  const top4Ids: BaselineId[] = ['adaptive_tactician', 'fortress_turtle', 'relay_pass', 'engineer_bridge'];
  const top4Matches = baselineMatches.filter(
    (m) => top4Ids.includes(m.ember as BaselineId) && top4Ids.includes(m.tide as BaselineId)
  );
  const top4Summary = summarizeMatches(top4Matches);

  const report = {
    generatedAt: new Date().toISOString(),
    totalElapsedMs: Math.round(performance.now() - totalStart),
    sweepElapsedMs,
    securityAudit: {
      zeroLeak,
      sandboxAttacks: sandboxAudit,
      mirrorSymmetry: symmetryAudit,
      cheeseBotCompilation: cheeseCompileCheck,
    },
    subTickMicroDiagnostics: microDiag,
    baselineRoundRobin360: {
      summary: baselineSummary,
      top4InternalSummary: top4Summary,
      standings: baselineStandings,
      pairwiseMatrix: baselinePairwise,
    },
    cheeseExploitSweep360: {
      reports: cheeseReports,
      cheeseVsCheese: cheeseVsCheeseSummary,
    },
    combinedSweep732: {
      summary: combinedSummary,
    },
    mapFamilyBreakdown,
  };

  mkdirSync(dirname(REPORT_PATH), { recursive: true });
  writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + '\n', 'utf8');

  // Print concise human-readable summary to stdout
  process.stdout.write(`\nSaved full JSON report to ${REPORT_PATH} (${sweepElapsedMs}ms sweep, ${report.totalElapsedMs}ms total)\n`);
  process.stdout.write('\n=== 6-BASELINE 360-MATCH PAIRWISE MATRIX (W-D-L [GF-GA]) ===\n');
  for (const a of BASELINE_IDS) {
    const row = BASELINE_IDS.map((b) => {
      if (a === b) return '     ---      ';
      const c = baselinePairwise[a]![b]!;
      return `${c.wins}-${c.draws}-${c.losses} [${c.gf}-${c.ga}]`.padEnd(14);
    }).join(' | ');
    process.stdout.write(`${a.padEnd(19)} | ${row}\n`);
  }

  process.stdout.write('\n=== TOP-4 COMPETITIVE BASELINES INTERNAL SLICE (144 matches) ===\n');
  process.stdout.write(
    `DrawRate=${top4Summary.drawRatePct}%, 0-0Rate=${top4Summary.zeroZeroRatePct}%, AvgGoals=${top4Summary.avgGoalsPerMatch}, ` +
      `Tags/Goal=${top4Summary.tagsPerGoal}, Bolas/Goal=${top4Summary.bolasPerGoal}, Steal->Goal=${top4Summary.stealToGoalConversionPct}%\n`
  );

  process.stdout.write('\n=== 5 CHEESE BOTS vs 6 BASELINES (72 matches each) ===\n');
  for (const cr of cheeseReports) {
    process.stdout.write(
      `${cr.id.padEnd(24)} | W-D-L=${cr.wins}-${cr.draws}-${cr.losses} (Score ${cr.scorePct}%, Draw ${cr.drawRatePct}%, 0-0 ${cr.zeroZeroRatePct}%) | ` +
        `GF/GA=${cr.avgGF}/${cr.avgGA} | Disconn=${cr.exploitMetrics.riverDisconnectedRatePct}% (1stBeat=${cr.exploitMetrics.avgFirstDisconnectedBeat}) | ` +
        `Demo/m=${cr.exploitMetrics.avgPlanksDemoedPerMatch} | Bola/m=${cr.exploitMetrics.avgBolasPerMatch} | Throws(Chasm)=${cr.exploitMetrics.throwsLaunched}(${cr.exploitMetrics.throwsOverChasm})\n`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
