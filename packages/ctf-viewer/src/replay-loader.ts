import {
  DEPTH,
  KITS,
  TEAM_NAMES,
  WIDTH,
  tileIndex,
  type ActionVfxEvent,
  type ActiveDirectives,
  type BroadcastBanner,
  type CoachEvent,
  type CoachIntervention,
  type CoachMetadata,
  type CommandOp,
  type KitId,
  type MatchEvent,
  type ReplayFrame,
  type ReplayRecord,
  type RoundPlan,
  type TeamId,
  type Tile,
  type TimelineTick,
  type VerbTelemetry,
  type VisualBolaArc,
  type VisualThrowArc,
} from './types';

export interface CarrierHeatmap {
  ember: Float32Array;
  tide: Float32Array;
  maxVal: number;
}

export interface ActiveActionVfx extends ActionVfxEvent {
  age: number; // beats elapsed since event (>= 0)
  duration: number;
}

export interface ActiveBanner extends BroadcastBanner {
  age: number;
}

export interface ActiveRoundPlan extends RoundPlan {
  age: number;
  duration: number;
}

export interface LoadedReplay {
  id: string;
  label: string;
  record: ReplayRecord;
  coach: CoachMetadata | null;
  initialPlankMask: Uint8Array;
  frameCount: number;
  isBestOfSeries: boolean;
  bestOf: number;
  tilesAtBeat(beat: number): Tile[];
  telemetryAtBeat(beat: number): VerbTelemetry;
  heatmapAtBeat(beat: number): CarrierHeatmap;
  throwsAtBeat(beat: number): VisualThrowArc[];
  bolasAtBeat(beat: number): VisualBolaArc[];
  activeVfxAtBeat(beatFloat: number): ActiveActionVfx[];
  activeBannerAtBeat(beatFloat: number): ActiveBanner | null;
  activeRoundPlansAtBeat(beatFloat: number): ActiveRoundPlan[];
  activeDirectivesAtBeat(beat: number): ActiveDirectives;
  slowMoFocusBeats: number[];
  timelineTicks: TimelineTick[];
  bestActionBeat: number;
}

export interface ForkBeatDelta {
  beat: number;
  diverged: boolean;
  scorePrimary: [number, number];
  scoreFork: [number, number];
  divergedSeats: number[];
  seatDeltas: Array<{
    seatId: number;
    team: TeamId;
    dist: number;
    carryingChanged: boolean;
    kitChanged: boolean;
  }>;
  tileDiffCount: number;
}

export interface ForkComparison {
  firstDivergenceBeat: number;
  forkBeat: number;
  deltaAtBeat(beat: number): ForkBeatDelta;
}

function emptyTelemetry(): VerbTelemetry {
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

function cloneTelemetry(t: VerbTelemetry): VerbTelemetry {
  const out = emptyTelemetry();
  for (const key of Object.keys(t.commands) as CommandOp[]) {
    out.commands[key] = [t.commands[key][0], t.commands[key][1]];
  }
  out.tagsLanded = [t.tagsLanded[0], t.tagsLanded[1]];
  out.steals = [t.steals[0], t.steals[1]];
  out.captures = [t.captures[0], t.captures[1]];
  out.returns = [t.returns[0], t.returns[1]];
  out.drops = [t.drops[0], t.drops[1]];
  out.handoffs = [t.handoffs[0], t.handoffs[1]];
  out.throwsLaunched = [t.throwsLaunched[0], t.throwsLaunched[1]];
  out.throwsCaught = [t.throwsCaught[0], t.throwsCaught[1]];
  out.throwsIntercepted = [t.throwsIntercepted[0], t.throwsIntercepted[1]];
  out.beaconsPlaced = [t.beaconsPlaced[0], t.beaconsPlaced[1]];
  out.beaconsSmashed = [t.beaconsSmashed[0], t.beaconsSmashed[1]];
  out.smokesThrown = [t.smokesThrown[0], t.smokesThrown[1]];
  out.bolasLanded = [t.bolasLanded[0], t.bolasLanded[1]];
  out.planksPlaced = [t.planksPlaced[0], t.planksPlaced[1]];
  out.planksDemoed = [t.planksDemoed[0], t.planksDemoed[1]];
  out.dirtDug = [t.dirtDug[0], t.dirtDug[1]];
  out.radioSent = [t.radioSent[0], t.radioSent[1]];
  out.faults = [t.faults[0], t.faults[1]];
  out.illegalCommands = [t.illegalCommands[0], t.illegalCommands[1]];
  return out;
}

function accumulateFrameTelemetry(acc: VerbTelemetry, frame: ReplayFrame): void {
  const half = Math.max(1, Math.floor(frame.players.length / 2));
  for (let i = 0; i < frame.orders.length; i++) {
    const dec = frame.orders[i]!;
    const p = frame.players[i];
    const team: TeamId = p ? p.team : i < half ? 0 : 1;
    const op = dec.command?.op;
    if (op && acc.commands[op]) {
      acc.commands[op][team]++;
    }
    if (dec.message && dec.message.trim().length > 0) {
      acc.radioSent[team]++;
    }
  }
  for (const ev of frame.events) {
    const team = ev.team;
    if (team !== 0 && team !== 1) continue;
    switch (ev.type) {
      case 'tag':
        acc.tagsLanded[team]++;
        break;
      case 'steal':
        acc.steals[team]++;
        break;
      case 'capture':
        acc.captures[team]++;
        break;
      case 'return':
        acc.returns[team]++;
        break;
      case 'drop':
        acc.drops[team]++;
        break;
      case 'handoff':
        acc.handoffs[team]++;
        break;
      case 'throw':
        acc.throwsLaunched[team]++;
        break;
      case 'catch':
        acc.throwsCaught[team]++;
        break;
      case 'intercept':
        acc.throwsIntercepted[team]++;
        break;
      case 'beacon_place':
        acc.beaconsPlaced[team]++;
        break;
      case 'beacon_smash':
        acc.beaconsSmashed[team]++;
        break;
      case 'smoke':
        acc.smokesThrown[team]++;
        break;
      case 'bola':
        acc.bolasLanded[team]++;
        break;
      case 'place':
        acc.planksPlaced[team]++;
        break;
      case 'demo':
        acc.planksDemoed[team]++;
        break;
      case 'dig':
        acc.dirtDug[team]++;
        break;
      default:
        break;
    }
  }
}

function formatTriggerLabel(trigger?: string): string {
  switch (trigger) {
    case 'kickoff':
      return 'Kickoff Draft';
    case 'post_goal':
      return 'Post-Goal Adjustment';
    case 'halftime':
      return 'Halftime Intervention';
    case 'timeout':
      return 'Tactical Timeout';
    default:
      return (trigger ?? 'plan').replace(/_/g, ' ');
  }
}

function coachEventToIntervention(ev: CoachEvent): CoachIntervention {
  const teamName = TEAM_NAMES[ev.team] ?? `Team ${ev.team}`;
  const trigLabel = formatTriggerLabel(ev.trigger ?? (ev as unknown as { kind?: string }).kind);
  const kind = ev.patchApplied
    ? 'halftime_patch'
    : ev.kitsChanged
      ? 'halftime_swap'
      : ev.trigger === 'kickoff'
        ? 'kickoff_draft'
        : 'directive';

  const badges: string[] = [];
  if (ev.kitsChanged) badges.push('Kit Swap');
  if (ev.patchApplied) badges.push('Hot-Patch Applied');
  else if (ev.rolledBack) badges.push('Patch Rolled Back');
  else if (ev.directive) badges.push('Directive');

  const title = `${teamName} ${trigLabel}${badges.length > 0 ? ` — ${badges.join(' + ')}` : ''}`;
  const rawSummary = (ev as unknown as { summary?: string }).summary;
  const effectiveDirective = ev.directive ?? rawSummary;
  const summaryParts: string[] = [];
  if (ev.directive) summaryParts.push(`Directive: "${ev.directive}"`);
  else if (rawSummary) summaryParts.push(rawSummary);
  if (ev.rationale) summaryParts.push(ev.rationale);
  if (ev.rolledBack && ev.rollbackReason) {
    summaryParts.push(`Rollback reason: ${ev.rollbackReason}`);
  }
  if (summaryParts.length === 0) {
    summaryParts.push(`${teamName} beat ${ev.beat} (${trigLabel}).`);
  }

  return {
    beat: ev.beat,
    team: ev.team,
    kind,
    title,
    summary: summaryParts.join(' '),
    directive: effectiveDirective,
    rationale: ev.rationale,
    patchApplied: ev.patchApplied,
    rolledBack: ev.rolledBack,
    rollbackReason: ev.rollbackReason,
    ...(ev.kitsChanged ? { kitBefore: ev.kitsBefore, kitAfter: ev.kitsAfter } : {}),
    ...(ev.codeDiff ? { diff: ev.codeDiff } : {}),
    ...(ev.planArrows && ev.planArrows.length > 0 ? { planArrows: ev.planArrows } : {}),
  };
}

export function normalizeCoachMetadata(record: ReplayRecord): CoachMetadata | null {
  const existing = record.coach;
  const rawEvents = Array.isArray(record.coachEvents) ? record.coachEvents : [];
  const summary = record.coachSummary ?? existing?.summary;

  if (!existing && rawEvents.length === 0 && !summary) {
    return null;
  }

  const interventions: CoachIntervention[] = [];
  if (existing?.interventions) {
    interventions.push(...existing.interventions);
  }
  if (rawEvents.length > 0) {
    for (const ev of rawEvents) {
      interventions.push(coachEventToIntervention(ev));
    }
  }
  interventions.sort((a, b) => a.beat - b.beat);

  const mode =
    existing?.mode ||
    (summary
      ? `Mode B — ${TEAM_NAMES[summary.coachedTeam]} Coach (${summary.coachId})`
      : 'Mode B — Live Coach');

  return {
    mode,
    emberCoach:
      existing?.emberCoach ??
      (summary?.coachedTeam === 0 ? summary.coachId : undefined),
    tideCoach:
      existing?.tideCoach ??
      (summary?.coachedTeam === 1 ? summary.coachId : undefined),
    summary,
    kickoffDraft: existing?.kickoffDraft,
    interventions,
  };
}

const SIDE_0_SPAWNS: readonly (readonly [number, number])[] = [
  [5, 4],
  [5, 8],
  [5, 11],
  [5, 15],
  [5, 19],
  [7, 11],
] as const;

function fallbackSpawnFor(seatId: number, side: TeamId, teamSize: number): [number, number] {
  const perTeam = Math.max(1, teamSize);
  const slot = (((seatId % perTeam) + perTeam) % perTeam) % SIDE_0_SPAWNS.length;
  const [sx, sz] = SIDE_0_SPAWNS[slot]!;
  return side === 0 ? [sx, sz] : [WIDTH - 1 - sx, DEPTH - 1 - sz];
}

function summarizeKitPlan(kits: readonly KitId[]): string {
  let r = 0;
  let e = 0;
  let i = 0;
  for (const k of kits) {
    if (k === 'runner') r++;
    else if (k === 'engineer') e++;
    else if (k === 'interceptor') i++;
  }
  const n = Math.max(1, kits.length);
  const parts: string[] = [];
  if (r > 0) parts.push(`${r}R`);
  if (e > 0) parts.push(`${e}E`);
  if (i > 0) parts.push(`${i}I`);
  const style =
    r >= Math.ceil(n * 0.65)
      ? 'Full Runner Rush'
      : i >= Math.ceil(n * 0.5)
        ? 'Interceptor Lockdown'
        : e >= Math.ceil(n * 0.5)
          ? 'Bridge & Fortify Control'
          : 'Balanced Relay / Control';
  return `${parts.join('/')} · ${style}`;
}

function summarizeKitSwapDiff(before?: readonly KitId[], after?: readonly KitId[]): string {
  if (!before || !after) return '';
  const swaps: string[] = [];
  for (let i = 0; i < Math.min(before.length, after.length); i++) {
    if (before[i] !== after[i]) {
      swaps.push(`S${i}:${KITS[before[i]!].short}→${KITS[after[i]!].short}`);
    }
  }
  return swaps.join(', ');
}

export function buildLoadedReplay(record: ReplayRecord, id: string, fallbackLabel?: string): LoadedReplay {
  if (!record || record.version !== 'ctf.v2' || !Array.isArray(record.frames) || record.frames.length === 0) {
    throw new Error('Invalid Banner Run v2 replay file (expected version "ctf.v2" with frames[])');
  }

  const frameCount = record.frames.length;
  const coach = normalizeCoachMetadata(record);
  const label =
    record.label ||
    fallbackLabel ||
    `${record.family.replace(/_/g, ' ')} · Seed #${record.seed}`;

  // Track tiles that started as planks in initialTiles so demoed planks show broken piling stubs!
  const initialPlankMask = new Uint8Array(WIDTH * DEPTH);
  for (const t of record.initialTiles) {
    if (t.kind === 'plank') {
      initialPlankMask[tileIndex(t.x, t.z)] = 1;
    }
  }

  // Precompute tile checkpoints every 12 beats for instant random-access scrubbing
  const CHECKPOINT_STEP = 12;
  const checkpoints = new Map<number, Tile[]>();
  const runningTiles: Tile[] = record.initialTiles.map((t) => ({ ...t }));
  const tileCache = new Map<number, Tile[]>();

  // Precompute cumulative telemetry, throw/bola arcs, and timeline ticks
  const telemetryByBeat: VerbTelemetry[] = [];
  const runningTel = emptyTelemetry();
  const throwsByBeat: VisualThrowArc[][] = [];
  const bolasByBeat: VisualBolaArc[][] = [];
  const timelineTicks: TimelineTick[] = [];
  const vfxEvents: ActionVfxEvent[] = [];
  const banners: BroadcastBanner[] = [];
  const slowMoSet = new Set<number>();

  let bestActionBeat = Math.min(25, frameCount - 1);
  let bestActionScore = -1;

  for (let b = 0; b < frameCount; b++) {
    const frame = record.frames[b]!;
    const prevFrame = b > 0 ? record.frames[b - 1]! : null;
    const nextFrame = b + 1 < frameCount ? record.frames[b + 1]! : null;

    // Apply tileDiffs
    for (const diff of frame.tileDiffs) {
      const idx = tileIndex(diff.x, diff.z);
      const cur = runningTiles[idx];
      if (cur) {
        runningTiles[idx] = {
          ...cur,
          kind: diff.kind,
          height: diff.height,
        };
      }
    }
    if (b % CHECKPOINT_STEP === 0) {
      checkpoints.set(b, runningTiles.map((t) => ({ ...t })));
    }

    // Telemetry snapshot
    accumulateFrameTelemetry(runningTel, frame);
    // Sync final faults/illegalCommands onto last frame from record.telemetry
    if (b === frameCount - 1 && record.telemetry) {
      runningTel.faults = [...record.telemetry.faults] as [number, number];
      runningTel.illegalCommands = [...record.telemetry.illegalCommands] as [number, number];
    }
    telemetryByBeat.push(cloneTelemetry(runningTel));

    // Extract visual throw arcs & bola arcs for this beat
    const beatThrows: VisualThrowArc[] = [];
    const beatBolas: VisualBolaArc[] = [];

    const resolveEvents = (events: MatchEvent[]) => {
      for (const ev of events) {
        if (ev.type === 'throw' && ev.actor !== undefined && ev.x !== undefined && ev.z !== undefined) {
          const prevP =
            prevFrame?.players.find((pl) => pl.id === ev.actor) ??
            frame.players.find((pl) => pl.id === ev.actor);
          const destTile = runningTiles[tileIndex(ev.x, ev.z)];
          const catchEv = events.find((e) => e.type === 'catch' && e.flag === ev.flag);
          const intEv = events.find((e) => e.type === 'intercept' && e.flag === ev.flag);
          const landEv = events.find((e) => e.type === 'land' && e.flag === ev.flag);
          let outcome: VisualThrowArc['outcome'] = 'loose';
          if (catchEv) outcome = 'catch';
          else if (intEv) outcome = 'intercept';
          else if (landEv?.result === 'void') outcome = 'void';
          beatThrows.push({
            beat: b,
            thrower: ev.actor,
            team: ev.team ?? prevP?.team ?? 0,
            flag: ev.flag ?? 0,
            fromX: prevP ? prevP.x : ev.x,
            fromY: prevP ? prevP.y : 0,
            fromZ: prevP ? prevP.z : ev.z,
            toX: ev.x,
            toY: destTile ? destTile.height : 0,
            toZ: ev.z,
            outcome,
            catcher: catchEv?.actor ?? intEv?.actor,
          });
        } else if (ev.type === 'bola' && ev.actor !== undefined && ev.target !== undefined) {
          const prevActor =
            prevFrame?.players.find((pl) => pl.id === ev.actor) ??
            frame.players.find((pl) => pl.id === ev.actor);
          const prevTarget =
            prevFrame?.players.find((pl) => pl.id === ev.target) ??
            frame.players.find((pl) => pl.id === ev.target);
          const tx = ev.x ?? prevTarget?.x ?? 0;
          const tz = ev.z ?? prevTarget?.z ?? 0;
          const targetTile = runningTiles[tileIndex(tx, tz)];
          if (prevActor) {
            beatBolas.push({
              beat: b,
              actor: ev.actor,
              target: ev.target,
              team: ev.team ?? prevActor.team,
              fromX: prevActor.x,
              fromY: prevActor.y,
              fromZ: prevActor.z,
              toX: tx,
              toY: targetTile ? targetTile.height : prevTarget?.y ?? 0,
              toZ: tz,
            });
          }
        }
      }
    };
    resolveEvents(frame.events);
    throwsByBeat.push(beatThrows);
    bolasByBeat.push(beatBolas);

    // Timeline event ticks + on-pitch VFX events + Goal/Halftime broadcast banners
    for (const ev of frame.events) {
      if (ev.type === 'capture') {
        const team: TeamId = ev.team ?? 0;
        const actorPl = ev.actor !== undefined ? frame.players[ev.actor] : undefined;
        const cx = ev.x ?? actorPl?.x ?? (actorPl?.side === 1 ? 44 : 3);
        const cz = ev.z ?? actorPl?.z ?? (actorPl?.side === 1 ? 12 : 11);
        timelineTicks.push({
          beat: b,
          kind: 'goal',
          team,
          label: `B${b}: ${TEAM_NAMES[team]} GOAL!`,
        });
        vfxEvents.push({
          beat: b,
          kind: 'capture',
          team,
          actor: ev.actor,
          flag: ev.flag,
          x: cx,
          z: cz,
          scoreAfter: [frame.score[0], frame.score[1]],
        });
        banners.push({
          beat: b,
          duration: 3.0,
          kind: 'goal',
          team,
          title: `★ ${TEAM_NAMES[team].toUpperCase()} SCORES! (${frame.score[0]} – ${frame.score[1]}) ★`,
          subtitle: `${ev.actor !== undefined ? `S${ev.actor} (${actorPl ? KITS[actorPl.kit].label : 'Runner'}) ` : ''}BANNER CAPTURE`,
        });
        slowMoSet.add(b);
      } else if (ev.type === 'steal' && ev.x !== undefined && ev.z !== undefined) {
        vfxEvents.push({
          beat: b,
          kind: 'steal',
          team: ev.team ?? 0,
          actor: ev.actor,
          flag: ev.flag,
          x: ev.x,
          z: ev.z,
        });
      } else if (ev.type === 'tag' && ev.x !== undefined && ev.z !== undefined) {
        const victimNext =
          ev.target !== undefined ? nextFrame?.players.find((pl) => pl.id === ev.target) : undefined;
        const victimNow =
          ev.target !== undefined ? frame.players.find((pl) => pl.id === ev.target) : undefined;
        const teamSize = Math.max(1, Math.floor(frame.players.length / 2));
        const [fbX, fbZ] =
          ev.target !== undefined && victimNow
            ? fallbackSpawnFor(ev.target, victimNow.side, teamSize)
            : [ev.x, ev.z];
        const spawnX = victimNext && victimNext.wait === 0 ? victimNext.x : fbX;
        const spawnZ = victimNext && victimNext.wait === 0 ? victimNext.z : fbZ;
        vfxEvents.push({
          beat: b,
          kind: 'tag',
          team: ev.team ?? 0,
          actor: ev.actor,
          target: ev.target,
          x: ev.x,
          z: ev.z,
          spawnX,
          spawnZ,
        });
      } else if (ev.type === 'throw' || ev.type === 'catch' || ev.type === 'intercept') {
        timelineTicks.push({
          beat: b,
          kind: 'throw',
          team: ev.team,
          label: `B${b}: ${ev.type === 'catch' ? 'Relay Catch' : ev.type === 'intercept' ? 'Intercept' : 'Banner Throw'}`,
        });
      } else if (ev.type === 'place' || ev.type === 'demo') {
        timelineTicks.push({
          beat: b,
          kind: 'bridge',
          team: ev.team,
          label: `B${b}: Bridge ${ev.type === 'place' ? 'Plank Built' : 'Demolished'}`,
        });
        if (ev.x !== undefined && ev.z !== undefined) {
          vfxEvents.push({
            beat: b,
            kind: ev.type,
            team: ev.team ?? 0,
            actor: ev.actor,
            x: ev.x,
            z: ev.z,
          });
        }
      } else if (ev.type === 'shield_break' && ev.x !== undefined && ev.z !== undefined) {
        vfxEvents.push({
          beat: b,
          kind: 'shield_break',
          team: ev.team ?? 0,
          actor: ev.actor,
          target: ev.target,
          x: ev.x,
          z: ev.z,
        });
      } else if (ev.type === 'powerup_claim' && ev.x !== undefined && ev.z !== undefined) {
        vfxEvents.push({
          beat: b,
          kind: 'powerup_claim',
          team: ev.team ?? 0,
          actor: ev.actor,
          x: ev.x,
          z: ev.z,
        });
      } else if (ev.type === 'round_win') {
        const winTeam =
          ev.winner === 0 || ev.winner === 1 ? ev.winner : ev.team === 0 || ev.team === 1 ? ev.team : undefined;
        const roundNum = ev.round ?? frame.round ?? 1;
        const sScore = ev.seriesScore ?? frame.seriesScore ?? frame.score;
        const winName = winTeam !== undefined ? `${TEAM_NAMES[winTeam].toUpperCase()} WINS!` : 'ROUND DRAW';
        timelineTicks.push({
          beat: b,
          kind: 'goal',
          team: winTeam,
          label: `B${b}: Round ${roundNum} — ${winName}`,
        });
        banners.push({
          beat: b,
          duration: 3.4,
          kind: 'round_win',
          team: winTeam,
          title: `★ ROUND ${roundNum} — ${winName} (${sScore[0]}–${sScore[1]}) ★`,
          subtitle: `Best-of-${record.meta?.bestOf ?? 5} Series · Next round huddle & tactical plan incoming`,
        });
        slowMoSet.add(b);
      } else if (ev.type === 'halftime') {
        timelineTicks.push({
          beat: b,
          kind: 'halftime',
          label: `B${b}: Halftime End-Swap`,
        });
        banners.push({
          beat: b,
          duration: 3.2,
          kind: 'halftime',
          title: 'HALFTIME END-SWAP · PERIOD 2',
          subtitle: `Ember ${frame.score[0]} – ${frame.score[1]} Tide · Sides reversed for final minute`,
        });
      }
    }

    // Pick a visually rich mid-game action beat for default highlights / verification!
    if (b >= 12 && b <= frameCount - 6) {
      const hasCarrier = frame.players.some((p) => p.carrying !== null) ? 1 : 0;
      const activeSmokes = frame.smokes.filter((s) => s.expiresTick > frame.tick).length;
      const activeBeacons = frame.beacons.filter((bc) => bc.hp > 0).length;
      const hasThrow = beatThrows.length > 0 ? 1 : 0;
      const hasBola = beatBolas.length > 0 ? 1 : 0;
      const hasSlowed = frame.players.some((p) => p.slowedTicks > 0) ? 1 : 0;
      const hasRadio = frame.radio[0].length + frame.radio[1].length > 0 ? 1 : 0;
      const score =
        hasThrow * 8 +
        hasCarrier * 6 +
        hasBola * 4 +
        Math.min(3, activeSmokes) * 3 +
        Math.min(4, activeBeacons) * 2 +
        hasSlowed * 2 +
        hasRadio * 2;
      if (score > bestActionScore) {
        bestActionScore = score;
        bestActionBeat = b;
      }
    }
  }

  // Add coach intervention ticks & broadcast banners from normalized Mode B coach metadata
  const lastDirByTeam: [string, string] = ['', ''];
  if (coach?.interventions) {
    for (const iv of coach.interventions) {
      if (iv.beat >= 0 && iv.beat < frameCount) {
        timelineTicks.push({
          beat: iv.beat,
          kind: 'coach',
          team: iv.team,
          label: `B${iv.beat}: ${iv.title}`,
        });

        const dirText = (iv.directive || iv.summary || '').trim();
        const dirChanged = dirText.length > 0 && dirText !== lastDirByTeam[iv.team];
        if (dirText.length > 0) lastDirByTeam[iv.team] = dirText;

        const hasSwap = Boolean(iv.kitAfter && iv.kitAfter.length > 0);
        const isPatch = Boolean(iv.patchApplied || iv.kind === 'halftime_patch' || iv.diff);
        if (isPatch) {
          slowMoSet.add(iv.beat);
        }

        if (isPatch || hasSwap || (dirChanged && iv.beat > 0)) {
          const teamName = TEAM_NAMES[iv.team].toUpperCase();
          const swapTxt = summarizeKitSwapDiff(iv.kitBefore, iv.kitAfter);
          const kind = isPatch ? 'coach_patch' : 'halftime_swap';
          const title = isPatch
            ? `⚡ ${teamName} COACH HOT-PATCH LIVE! (B${iv.beat})`
            : hasSwap
              ? `⇄ ${teamName} HALFTIME KIT SWAP${swapTxt ? ` · ${swapTxt}` : ''}`
              : `📋 ${teamName} COACH DIRECTIVE (B${iv.beat})`;
          const subtitle = dirText || iv.title;
          // If a GOAL! banner fired on the exact same beat (post_goal trigger), sequence Coach Patch right after it
          const goalOnSameBeat = banners.some((bn) => bn.kind === 'goal' && Math.abs(bn.beat - iv.beat) < 1.5);
          banners.push({
            beat: goalOnSameBeat ? iv.beat + 2.4 : iv.beat,
            duration: 3.6,
            kind,
            team: iv.team,
            title,
            subtitle,
          });
        }
      }
    }
  }
  if (record.forkMeta) {
    timelineTicks.push({
      beat: record.forkMeta.forkBeat,
      kind: 'fork',
      label: `B${record.forkMeta.forkBeat}: Counterfactual Fork Point`,
    });
  }

  // Deduplicate dense bridge/throw ticks on same beat+kind so scrubber stays crisp
  const seenTick = new Set<string>();
  const dedupedTicks: TimelineTick[] = [];
  for (const t of timelineTicks) {
    const key = `${t.beat}:${t.kind}`;
    if (seenTick.has(key)) continue;
    seenTick.add(key);
    dedupedTicks.push(t);
  }

  // Heatmap cache
  const heatmapCache = new Map<number, CarrierHeatmap>();

  function tilesAtBeat(beat: number): Tile[] {
    const clamped = Math.max(0, Math.min(frameCount - 1, Math.floor(beat)));
    const cached = tileCache.get(clamped);
    if (cached) return cached;

    const cpBeat = Math.floor(clamped / CHECKPOINT_STEP) * CHECKPOINT_STEP;
    const base = checkpoints.get(cpBeat) ?? record.initialTiles;
    const tiles = base.map((t) => ({ ...t }));
    for (let b = cpBeat + 1; b <= clamped; b++) {
      const f = record.frames[b]!;
      for (const diff of f.tileDiffs) {
        const idx = tileIndex(diff.x, diff.z);
        const cur = tiles[idx];
        if (cur) {
          tiles[idx] = { ...cur, kind: diff.kind, height: diff.height };
        }
      }
    }
    if (tileCache.size > 40) {
      const firstKey = tileCache.keys().next().value;
      if (firstKey !== undefined) tileCache.delete(firstKey);
    }
    tileCache.set(clamped, tiles);
    return tiles;
  }

  function heatmapAtBeat(beat: number): CarrierHeatmap {
    const clamped = Math.max(0, Math.min(frameCount - 1, Math.floor(beat)));
    const cached = heatmapCache.get(clamped);
    if (cached) return cached;

    const ember = new Float32Array(WIDTH * DEPTH);
    const tide = new Float32Array(WIDTH * DEPTH);
    let maxVal = 1;
    // Accumulate carrier positions (plus a soft 1-tile gaussian splat for crisp broadcast visuals)
    for (let b = 0; b <= clamped; b++) {
      const f = record.frames[b]!;
      for (const p of f.players) {
        if (p.carrying === null || p.wait > 0) continue;
        const arr = p.team === 0 ? ember : tide;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = p.x + dx;
            const nz = p.z + dz;
            if (nx < 0 || nx >= WIDTH || nz < 0 || nz >= DEPTH) continue;
            const w = dx === 0 && dz === 0 ? 1.0 : Math.abs(dx) + Math.abs(dz) === 1 ? 0.42 : 0.18;
            const k = tileIndex(nx, nz);
            arr[k] = arr[k]! + w;
            if (arr[k]! > maxVal) maxVal = arr[k]!;
          }
        }
      }
    }
    const hm: CarrierHeatmap = { ember, tide, maxVal };
    if (heatmapCache.size > 32) {
      const firstKey = heatmapCache.keys().next().value;
      if (firstKey !== undefined) heatmapCache.delete(firstKey);
    }
    heatmapCache.set(clamped, hm);
    return hm;
  }

  const VFX_DURATIONS: Record<ActionVfxEvent['kind'], number> = {
    place: 2.6,
    demo: 2.8,
    tag: 2.4,
    steal: 2.4,
    capture: 3.0,
    shield_break: 2.2,
    powerup_claim: 2.5,
  };

  // Collect Tactical Chalkboard Round Plans from both record.roundPlans AND coachEvents/interventions planArrows!
  const roundPlans: RoundPlan[] = [];
  if (Array.isArray(record.roundPlans)) {
    for (const rp of record.roundPlans) {
      if (rp && Array.isArray(rp.arrows) && rp.arrows.length > 0) {
        roundPlans.push(rp);
      }
    }
  }
  if (coach?.interventions) {
    for (const iv of coach.interventions) {
      if (iv.planArrows && iv.planArrows.length > 0) {
        const dup = roundPlans.some((rp) => rp.beat === iv.beat && rp.team === iv.team);
        if (!dup) {
          roundPlans.push({
            beat: iv.beat,
            team: iv.team,
            arrows: iv.planArrows,
          });
        }
      }
    }
  }

  function activeVfxAtBeat(beatFloat: number): ActiveActionVfx[] {
    const out: ActiveActionVfx[] = [];
    for (const ev of vfxEvents) {
      const dur = VFX_DURATIONS[ev.kind];
      const age = beatFloat - ev.beat;
      if (age >= -0.05 && age <= dur) {
        out.push({ ...ev, age: Math.max(0, age), duration: dur });
      }
    }
    return out;
  }

  function activeRoundPlansAtBeat(beatFloat: number): ActiveRoundPlan[] {
    const DURATION = 3.0;
    const out: ActiveRoundPlan[] = [];
    for (const rp of roundPlans) {
      const age = beatFloat - rp.beat;
      if (age >= -0.05 && age <= DURATION) {
        out.push({ ...rp, age: Math.max(0, age), duration: DURATION });
      }
    }
    return out;
  }

  function activeBannerAtBeat(beatFloat: number): ActiveBanner | null {
    const priority: Record<BroadcastBanner['kind'], number> = {
      round_win: 5,
      goal: 4,
      coach_patch: 3,
      halftime_swap: 2,
      halftime: 1,
    };
    let best: ActiveBanner | null = null;
    for (const bn of banners) {
      const age = beatFloat - bn.beat;
      if (age >= -0.05 && age <= bn.duration) {
        const cand: ActiveBanner = { ...bn, age: Math.max(0, age) };
        if (
          !best ||
          priority[cand.kind] > priority[best.kind] ||
          (priority[cand.kind] === priority[best.kind] && cand.beat > best.beat)
        ) {
          best = cand;
        }
      }
    }
    return best;
  }

  function activeDirectivesAtBeat(beat: number): ActiveDirectives {
    const clamped = Math.max(0, Math.min(frameCount - 1, Math.floor(beat)));
    const frame = record.frames[clamped]!;
    const emberKits = frame.players.filter((p) => p.team === 0).map((p) => p.kit);
    const tideKits = frame.players.filter((p) => p.team === 1).map((p) => p.kit);

    let emberDir = '';
    let tideDir = '';
    let emberPatched = false;
    let tidePatched = false;
    const hasCoach = Boolean(coach && (coach.interventions?.length || coach.summary));

    if (coach?.interventions) {
      for (const iv of coach.interventions) {
        if (iv.beat > clamped) continue;
        const txt = (iv.directive || iv.summary || iv.title || '').trim();
        if (iv.team === 0) {
          if (txt) emberDir = txt;
          if (iv.patchApplied || iv.kind === 'halftime_patch') emberPatched = true;
        } else {
          if (txt) tideDir = txt;
          if (iv.patchApplied || iv.kind === 'halftime_patch') tidePatched = true;
        }
      }
    }

    return {
      hasCoach,
      ember: emberDir || summarizeKitPlan(emberKits),
      tide: tideDir || summarizeKitPlan(tideKits),
      emberPatched,
      tidePatched,
    };
  }

  const slowMoFocusBeats = Array.from(slowMoSet).sort((a, b) => a - b);

  const isBestOfSeries = Boolean(
    record.meta?.format?.includes('bo') ||
      record.meta?.bestOf ||
      record.seriesScore ||
      record.frames.some((f) => f.seriesScore !== undefined || f.round !== undefined)
  );
  const bestOf = record.meta?.bestOf ?? (record.meta?.format?.includes('bo3') ? 3 : 5);

  return {
    id,
    label,
    record,
    coach,
    initialPlankMask,
    frameCount,
    isBestOfSeries,
    bestOf,
    tilesAtBeat,
    telemetryAtBeat: (beat: number) => {
      const clamped = Math.max(0, Math.min(frameCount - 1, Math.floor(beat)));
      return telemetryByBeat[clamped]!;
    },
    heatmapAtBeat,
    throwsAtBeat: (beat: number) => {
      const clamped = Math.max(0, Math.min(frameCount - 1, Math.floor(beat)));
      return throwsByBeat[clamped] ?? [];
    },
    bolasAtBeat: (beat: number) => {
      const clamped = Math.max(0, Math.min(frameCount - 1, Math.floor(beat)));
      return bolasByBeat[clamped] ?? [];
    },
    activeVfxAtBeat,
    activeBannerAtBeat,
    activeRoundPlansAtBeat,
    activeDirectivesAtBeat,
    slowMoFocusBeats,
    timelineTicks: dedupedTicks,
    bestActionBeat,
  };
}

export function computeForkComparison(primary: LoadedReplay, fork: LoadedReplay): ForkComparison {
  const n = Math.min(primary.frameCount, fork.frameCount);
  let firstDivergenceBeat = n;
  for (let b = 0; b < n; b++) {
    if (primary.record.frames[b]!.stateHash !== fork.record.frames[b]!.stateHash) {
      firstDivergenceBeat = b;
      break;
    }
  }
  const forkBeat = fork.record.forkMeta?.forkBeat ?? firstDivergenceBeat;

  function deltaAtBeat(beat: number): ForkBeatDelta {
    const b = Math.max(0, Math.min(n - 1, Math.floor(beat)));
    const fA = primary.record.frames[b]!;
    const fB = fork.record.frames[b]!;
    const diverged = fA.stateHash !== fB.stateHash;
    const divergedSeats: number[] = [];
    const seatDeltas: ForkBeatDelta['seatDeltas'] = [];

    const seatCount = Math.min(fA.players.length, fB.players.length);
    for (let i = 0; i < seatCount; i++) {
      const pA = fA.players[i]!;
      const pB = fB.players[i]!;
      const dist = Math.hypot(pA.x - pB.x, pA.z - pB.z);
      const carryingChanged = pA.carrying !== pB.carrying;
      const kitChanged = pA.kit !== pB.kit;
      if (dist > 0.01 || carryingChanged || kitChanged) {
        divergedSeats.push(pA.id);
      }
      seatDeltas.push({
        seatId: pA.id,
        team: pA.team,
        dist: Math.round(dist * 10) / 10,
        carryingChanged,
        kitChanged,
      });
    }

    const tilesA = primary.tilesAtBeat(b);
    const tilesB = fork.tilesAtBeat(b);
    let tileDiffCount = 0;
    for (let i = 0; i < tilesA.length; i++) {
      if (tilesA[i]!.kind !== tilesB[i]!.kind || tilesA[i]!.height !== tilesB[i]!.height) {
        tileDiffCount++;
      }
    }

    return {
      beat: b,
      diverged,
      scorePrimary: [fA.score[0], fA.score[1]],
      scoreFork: [fB.score[0], fB.score[1]],
      divergedSeats,
      seatDeltas,
      tileDiffCount,
    };
  }

  return { firstDivergenceBeat, forkBeat, deltaAtBeat };
}

/**
 * Decodes either raw JSON text or gzip-compressed `.json.gz` bytes in the browser
 * using the native `DecompressionStream('gzip')` API!
 */
export async function decodeReplayBuffer(buffer: ArrayBuffer, filename = ''): Promise<ReplayRecord> {
  const bytes = new Uint8Array(buffer);
  const isGzipMagic = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  let text: string;

  if (isGzipMagic || filename.toLowerCase().endsWith('.gz')) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Browser does not support DecompressionStream("gzip")');
    }
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    text = await new Response(stream).text();
  } else {
    text = new TextDecoder('utf-8').decode(bytes);
  }

  return JSON.parse(text) as ReplayRecord;
}

export async function fetchReplay(url: string, id: string, fallbackLabel?: string): Promise<LoadedReplay> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch replay ${url}: HTTP ${res.status}`);
  }
  const buf = await res.arrayBuffer();
  const record = await decodeReplayBuffer(buf, url);
  return buildLoadedReplay(record, id, fallbackLabel);
}
