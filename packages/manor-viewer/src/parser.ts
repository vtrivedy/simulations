import { COAT_STYLES, resolveCoatKey } from './renderer/palette';
import { DEFAULT_DOORWAYS, DEFAULT_ROOMS, DEFAULT_SECRET_PASSAGES } from './renderer/worldLayout';
import type {
  ActiveSabotage,
  AgentProfile,
  AgentState,
  BodyAgeBucket,
  BodyMarker,
  DoorLogEntry,
  DoorwayDef,
  ForensicEvent,
  ManorFrame,
  ManorMetrics,
  ManorPhase,
  ManorRole,
  ManorTrace,
  MeetingStage,
  MeetingState,
  MeetingVote,
  PublicStatement,
  RoomGeometry,
  SaboteurWhisper,
  SecretPassageDef,
  TaskItem,
} from './types';

function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function computeBodyAgeBucket(deathRoamTick: number, currentRoamTick: number): BodyAgeBucket {
  const diff = Math.max(0, currentRoamTick - deathRoamTick);
  if (diff <= 3) return 'fresh';
  if (diff <= 8) return 'recent';
  return 'cold';
}

function computeLiveBrier(
  agents: Record<string, AgentState>,
  revealRoleOnBanish: boolean
): number {
  let sumSq = 0;
  let count = 0;
  const all = Object.values(agents);
  for (const obs of all) {
    if (obs.role !== 'guest' || !obs.alive || obs.banished) continue;
    for (const target of all) {
      if (target.id === obs.id) continue;
      if (target.banished && revealRoleOnBanish) continue;
      const p = obs.suspicionScores[target.id];
      if (typeof p !== 'number' || !Number.isFinite(p)) continue;
      const y = target.role === 'saboteur' ? 1 : 0;
      const d = p - y;
      sumSq += d * d;
      count++;
    }
  }
  return count > 0 ? sumSq / count : 0.25;
}

function normalizeRooms(rawTopology: any): RoomGeometry[] {
  const rawRooms = rawTopology?.rooms;
  if (!Array.isArray(rawRooms) || rawRooms.length === 0) return DEFAULT_ROOMS;
  const rawDoors: any[] = Array.isArray(rawTopology?.doorways) ? rawTopology.doorways : [];

  const adjMap = new Map<string, Set<string>>();
  for (const d of rawDoors) {
    const a = str(d.fromRoomId ?? d.from);
    const b = str(d.toRoomId ?? d.to);
    if (!a || !b) continue;
    if (!adjMap.has(a)) adjMap.set(a, new Set());
    if (!adjMap.has(b)) adjMap.set(b, new Set());
    adjMap.get(a)!.add(b);
    adjMap.get(b)!.add(a);
  }

  return rawRooms.map((r: any) => {
    const id = str(r.id);
    const fallback = DEFAULT_ROOMS.find((dr) => dr.id === id);
    let x = num(r.x, fallback?.x ?? 100);
    let y = num(r.y, fallback?.y ?? 100);
    let w = num(r.w, fallback?.w ?? 200);
    let h = num(r.h, fallback?.h ?? 150);

    if (Array.isArray(r.polygon) && r.polygon.length >= 3) {
      const xs = r.polygon.map((p: any) => num(p.x));
      const ys = r.polygon.map((p: any) => num(p.y));
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      if (maxX > minX && maxY > minY) {
        x = minX;
        y = minY;
        w = maxX - minX;
        h = maxY - minY;
      }
    }

    const neighbors = Array.from(adjMap.get(id) ?? new Set(fallback?.neighbors ?? []));
    return {
      id,
      name: str(r.name, fallback?.name ?? id),
      shortName: str(r.shortName, fallback?.shortName ?? str(r.name, id)),
      x,
      y,
      w,
      h,
      neighbors,
      hasEmergencyBell: Boolean(r.hasEmergencyBell ?? fallback?.hasEmergencyBell),
      hasDoorLog: Boolean(r.hasDoorLogConsole ?? r.hasDoorLog ?? fallback?.hasDoorLog),
      hasFusePanel: Boolean(r.hasFusePanel ?? fallback?.hasFusePanel),
      hasBoilerPanel: Boolean(r.hasBoilerValve ?? r.hasBoilerPanel ?? fallback?.hasBoilerPanel),
      landmarkLabel: str(r.landmarkLabel, fallback?.landmarkLabel ?? ''),
    };
  });
}

function normalizeDoorways(rawTopology: any): DoorwayDef[] {
  const rawDoors = rawTopology?.doorways;
  if (!Array.isArray(rawDoors) || rawDoors.length === 0) return DEFAULT_DOORWAYS;
  return rawDoors.map((d: any, i: number) => ({
    id: str(d.id, `door-${i}`),
    from: str(d.fromRoomId ?? d.from),
    to: str(d.toRoomId ?? d.to),
    x: num(d.x),
    y: num(d.y),
    orientation: d.orientation === 'vertical' ? 'vertical' : 'horizontal',
  }));
}

function normalizeSecretPassages(rawTopology: any): SecretPassageDef[] {
  const raw = rawTopology?.secretPassages;
  if (!Array.isArray(raw)) return DEFAULT_SECRET_PASSAGES;
  return raw.map((p: any, i: number) => ({
    id: str(p.id, `sp-${i}`),
    from: str(p.fromRoomId ?? p.from),
    to: str(p.toRoomId ?? p.to),
    label: str(p.name ?? p.label, 'Secret Passage'),
    waypoints: Array.isArray(p.waypoints)
      ? p.waypoints.map((w: any) => ({ x: num(w.x), y: num(w.y) }))
      : undefined,
    publicShortestHops: typeof p.publicShortestHops === 'number' ? p.publicShortestHops : undefined,
  }));
}

function mapGamePhase(rawPhase: string): { phase: ManorPhase; stage?: MeetingStage; round?: number } {
  if (rawPhase === 'meeting_testimony') return { phase: 'meeting', stage: 'testimony', round: 1 };
  if (rawPhase === 'meeting_cross_exam') return { phase: 'meeting', stage: 'cross_exam', round: 2 };
  if (rawPhase === 'meeting_vote') return { phase: 'meeting', stage: 'vote', round: 3 };
  if (rawPhase === 'ended') return { phase: 'ended' };
  return { phase: 'roam' };
}

function mapEvent(ev: any, fallbackTick: number): ForensicEvent | null {
  const t = num(ev.tick, fallbackTick);
  const type = str(ev.type);
  const summary = str(ev.summary, type);
  const roomId = typeof ev.roomId === 'string' ? ev.roomId : undefined;
  const agentId = typeof ev.agentId === 'string' ? ev.agentId : undefined;
  const targetId = typeof ev.targetAgentId === 'string' ? ev.targetAgentId : undefined;
  const secretOnly = Boolean(ev.isSecret);

  switch (type) {
    case 'agent_eliminated':
      return { tick: t, kind: 'kill', label: summary, roomId, agentId, targetId };
    case 'body_reported':
      return { tick: t, kind: 'body_reported', label: summary, roomId, agentId, targetId };
    case 'bell_rung':
      return { tick: t, kind: 'bell', label: summary, roomId, agentId };
    case 'sabotage_triggered':
      return { tick: t, kind: 'sabotage', label: summary, roomId, agentId };
    case 'lights_restored':
    case 'boiler_disarmed':
    case 'boiler_valve_disarmed':
      return { tick: t, kind: 'sabotage_fixed', label: summary, roomId, agentId };
    case 'secret_passage_used':
      return { tick: t, kind: 'secret_passage', label: summary, roomId: ev.toRoomId ?? roomId, agentId, secretOnly: true };
    case 'meeting_started':
      return { tick: t, kind: 'meeting', label: summary, roomId, agentId };
    case 'agent_banished':
    case 'meeting_no_banish':
      return { tick: t, kind: 'banish', label: summary, agentId: targetId ?? agentId };
    case 'contradiction_called':
      return { tick: t, kind: 'contradiction', label: summary, agentId, targetId };
    case 'task_step_completed':
      return { tick: t, kind: 'task_done', label: summary, roomId, agentId };
    default:
      return secretOnly ? null : null;
  }
}

/**
 * Parse a canonical `manor.v1` JSONL trace (from @manor-engine or embedded demos)
 * into a normalized `ManorTrace` ready for live cutaway playback & forensic inspection.
 */
export function parseManorJsonl(rawText: string, fallbackTitle = 'Loaded MANOR Trace'): ManorTrace {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && l.startsWith('{'));

  if (lines.length === 0) {
    throw new Error('No JSON objects found in trace file.');
  }

  let header: any = null;
  let summary: any = null;
  const tickRecords: any[] = [];
  const turnNotesByTick = new Map<number, Map<string, { notes: string; scores: Record<string, number> }>>();

  for (const line of lines) {
    let rec: any;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    const kind = str(rec.kind ?? rec.type);
    if (kind === 'header') {
      header = rec;
    } else if (kind === 'summary') {
      summary = rec;
    } else if (kind === 'turn') {
      const tick = num(rec.tick);
      const turns = Array.isArray(rec.turns) ? rec.turns : [];
      const map = turnNotesByTick.get(tick) ?? new Map();
      for (const tr of turns) {
        const aid = str(tr.agentId);
        if (!aid) continue;
        map.set(aid, {
          notes: str(tr.privateNotes),
          scores: tr.suspicionScores && typeof tr.suspicionScores === 'object' ? tr.suspicionScores : {},
        });
      }
      turnNotesByTick.set(tick, map);
    } else if (kind === 'tick' && rec.snapshot) {
      tickRecords.push(rec);
    }
  }

  if (tickRecords.length === 0) {
    throw new Error('Trace contains no manor.v1 tick snapshots.');
  }

  const rooms = normalizeRooms(header?.topology);
  const doorways = normalizeDoorways(header?.topology);
  const secretPassages = normalizeSecretPassages(header?.topology);
  const revealRoleOnBanish = Boolean(header?.config?.dynamics?.revealRoleOnBanish ?? true);
  const maxRoamTicks = num(header?.config?.world?.maxRoamTicks, 72);

  // Build cast profiles from header.agents or first snapshot
  const rawAgentMetas: any[] = Array.isArray(header?.agents)
    ? header.agents
    : Object.values(tickRecords[0].snapshot.agents ?? {});

  const profiles: AgentProfile[] = rawAgentMetas.map((a: any, idx: number) => {
    const id = str(a.agentId ?? a.id, `agent-${idx}`);
    const coat = resolveCoatKey(str(a.coatName ?? a.name ?? id), idx);
    const style = COAT_STYLES[coat];
    const role: ManorRole =
      a.role === 'saboteur' ? 'saboteur' : a.role === 'guest' ? 'guest' : 'unknown';
    return {
      id,
      name: str(a.name, style.title),
      title: str(a.coatName, coat.charAt(0).toUpperCase() + coat.slice(1)),
      coat,
      color: style.fill,
      accent: style.trim,
      role,
      policyName: typeof a.policyName === 'string' ? a.policyName : undefined,
      model: typeof a.model === 'string' ? a.model : undefined,
    };
  });

  const profileById = new Map(profiles.map((p) => [p.id, p]));

  const cumulativePublicFeed: PublicStatement[] = [];
  const seenSpeechIds = new Set<string>();
  const latestNotesByAgent = new Map<string, string>();
  let cumulativeContradictions = 0;
  let cumulativeFraming = 0;
  let totalBanishedGuests = 0;
  let totalBanishedSaboteurs = 0;
  let totalGuestVotes = 0;
  let accurateGuestVotes = 0;
  const countedMeetings = new Set<number>();

  const frames: ManorFrame[] = [];

  for (let i = 0; i < tickRecords.length; i++) {
    const rec = tickRecords[i];
    const snap = rec.snapshot;
    const tick = num(rec.tick ?? snap.tick, i);
    const roamTick = num(rec.roamTick ?? snap.roamTick, tick);
    const rawEvents: any[] = Array.isArray(rec.events) ? rec.events : [];
    const { phase, stage: mappedStage, round: mappedRound } = mapGamePhase(
      str(snap.phase ?? rec.phase, 'roam')
    );

    // Map secret passage uses occurring on this exact tick
    const secretHopThisTick = new Map<string, { from: string; to: string }>();
    for (const ev of rawEvents) {
      if (ev.type === 'secret_passage_used' && ev.agentId && ev.roomId && ev.toRoomId) {
        secretHopThisTick.set(str(ev.agentId), {
          from: str(ev.roomId),
          to: str(ev.toRoomId),
        });
      }
    }

    // Normalize agents & tasks
    const agents: Record<string, AgentState> = {};
    const tasks: TaskItem[] = [];
    const snapAgents = snap.agents ?? {};
    const turnOverride = turnNotesByTick.get(tick);

    for (const [aid, rawA] of Object.entries<any>(snapAgents)) {
      const prof = profileById.get(aid);
      const coat = prof?.coat ?? resolveCoatKey(str(rawA.coatName ?? rawA.name ?? aid));
      const role: ManorRole =
        rawA.role === 'saboteur' ? 'saboteur' : rawA.role === 'guest' ? 'guest' : prof?.role ?? 'unknown';
      const alive = Boolean(rawA.alive ?? true);
      const banished = rawA.causeOfDeath === 'banished' || Boolean(rawA.banished);
      const completedSteps = num(rawA.completedTaskSteps, 0);
      const totalSteps = num(rawA.totalTaskSteps, 0);
      const workingRing =
        rawA.activity === 'working_task' && totalSteps > 0
          ? Math.max(0.28, Math.min(0.95, (completedSteps + 0.5) / totalSteps))
          : undefined;

      const trData = turnOverride?.get(aid);
      const rawNote = trData?.notes || str(rawA.privateNotes);
      if (rawNote) latestNotesByAgent.set(aid, rawNote);
      const suspicionScores: Record<string, number> = {
        ...(rawA.suspicionScores ?? {}),
        ...(trData?.scores ?? {}),
      };

      agents[aid] = {
        id: aid,
        name: str(rawA.name, prof?.name ?? aid),
        coat,
        role,
        roomId: str(rawA.roomId, 'grand_foyer'),
        prevRoomId: typeof rawA.previousRoomId === 'string' ? rawA.previousRoomId : undefined,
        x: typeof rawA.x === 'number' ? rawA.x : undefined,
        y: typeof rawA.y === 'number' ? rawA.y : undefined,
        alive,
        banished,
        incapacitatedAtTick:
          typeof rawA.deathTick === 'number' && !banished ? rawA.deathTick : undefined,
        action: str(rawA.activity, 'idle'),
        workingTaskProgress: workingRing,
        usedSecretPassage: secretHopThisTick.get(aid) ?? null,
        privateNotes: rawNote || latestNotesByAgent.get(aid) || '',
        suspicionScores,
      };

      if (Array.isArray(rawA.tasks)) {
        for (const t of rawA.tasks) {
          const steps: any[] = Array.isArray(t.steps) ? t.steps : [];
          const done = steps.filter((s) => Boolean(s.completed)).length;
          const total = Math.max(1, steps.length);
          const nextStep = steps.find((s) => !s.completed) ?? steps[steps.length - 1];
          tasks.push({
            id: str(t.id, `${aid}-task`),
            agentId: aid,
            roomId: str(nextStep?.roomId, 'grand_foyer'),
            label: str(t.title, str(nextStep?.label, 'Estate Task')),
            progress: done / total,
            stepsDone: done,
            stepsTotal: total,
            completed: Boolean(t.completed ?? done >= total),
            isFake: Boolean(t.isFake ?? role === 'saboteur'),
          });
        }
      }
    }

    // Normalize bodies
    const bodies: BodyMarker[] = (Array.isArray(snap.bodies) ? snap.bodies : []).map((b: any) => {
      const prof = profileById.get(str(b.victimId));
      const deathRoam = num(b.deathRoamTick, num(b.deathTick, roamTick));
      return {
        id: str(b.id, `body-${b.victimId}`),
        victimId: str(b.victimId),
        victimName: str(b.victimName, prof?.name ?? str(b.victimId)),
        victimCoat: prof?.coat ?? resolveCoatKey(str(b.victimName ?? b.victimId)),
        roomId: str(b.roomId, 'grand_foyer'),
        killedAtTick: num(b.deathTick, tick),
        ageBucket: computeBodyAgeBucket(deathRoam, roamTick),
        reported: Boolean(b.reported),
        reportedBy: typeof b.reportedBy === 'string' ? b.reportedBy : undefined,
        reportedAtTick: typeof b.reportedTick === 'number' ? b.reportedTick : undefined,
      };
    });

    // Normalize public Door-Log & God-Mode Secret Crossings
    const doorLog: DoorLogEntry[] = (Array.isArray(snap.doorLog) ? snap.doorLog : []).map(
      (d: any, idx: number) => ({
        id: `dl-${d.entryId ?? idx}`,
        tick: num(d.tick, tick),
        agentId: str(d.agentId),
        agentName: str(d.agentName, profileById.get(str(d.agentId))?.name ?? str(d.agentId)),
        fromRoom: str(d.fromRoomId ?? d.fromRoom),
        toRoom: str(d.toRoomId ?? d.toRoom),
        isSecret: false,
      })
    );

    const secretCrossings: DoorLogEntry[] = (
      Array.isArray(snap.secretPassageHistory) ? snap.secretPassageHistory : []
    ).map((s: any, idx: number) => ({
      id: `sp-use-${idx}-${s.tick}`,
      tick: num(s.tick, tick),
      agentId: str(s.agentId),
      agentName: profileById.get(str(s.agentId))?.name ?? str(s.agentId),
      fromRoom: str(s.fromRoomId ?? s.fromRoom),
      toRoom: str(s.toRoomId ?? s.toRoom),
      isSecret: true,
    }));

    // Normalize active sabotage
    let sabotage: ActiveSabotage | null = null;
    if (snap.sabotage?.active === 'lights_out') {
      sabotage = {
        type: 'lights_out',
        startedAtTick: num(snap.sabotage.triggeredTick, tick),
        countdown: num(snap.sabotage.lightsOutRemaining, 0),
        maxCountdown: num(header?.config?.world?.lightsOutDurationTicks, 12),
      };
    } else if (snap.sabotage?.active === 'boiler_meltdown') {
      const repairedRooms: string[] = [];
      if (snap.sabotage.boilerClockworkDisarmTick != null) repairedRooms.push('clockwork_room');
      if (snap.sabotage.boilerCellarDisarmTick != null) repairedRooms.push('cellar_vault');
      sabotage = {
        type: 'boiler_meltdown',
        startedAtTick: num(snap.sabotage.triggeredTick, tick),
        countdown: num(snap.sabotage.boilerCountdownRemaining, 0),
        maxCountdown: num(header?.config?.world?.boilerCountdownTicks, 9),
        repairedRooms,
        requiredRooms: ['clockwork_room', 'cellar_vault'],
      };
    }

    // Normalize whispers
    const whispers: SaboteurWhisper[] = (
      Array.isArray(snap.saboteurWhispers) ? snap.saboteurWhispers : []
    ).map((w: any, idx: number) => ({
      id: str(w.id, `w-${idx}`),
      tick: num(w.tick, tick),
      senderId: str(w.fromAgentId ?? w.senderId),
      senderName: str(w.fromName ?? w.senderName, profileById.get(str(w.fromAgentId))?.name ?? 'Saboteur'),
      text: str(w.text),
    }));

    // Record notable system/trigger events into public feed
    for (const ev of rawEvents) {
      if (ev.type === 'body_reported' || ev.type === 'bell_rung' || ev.type === 'agent_banished' || ev.type === 'meeting_no_banish') {
        const key = `ev-${ev.id ?? `${tick}-${ev.type}`}`;
        if (!seenSpeechIds.has(key)) {
          seenSpeechIds.add(key);
          cumulativePublicFeed.push({
            id: key,
            tick,
            speakerId: str(ev.agentId, 'system'),
            speakerName:
              profileById.get(str(ev.agentId))?.name ??
              (ev.type === 'agent_banished' ? 'Estate Verdict' : 'Manor Bell'),
            text: str(ev.summary),
            kind:
              ev.type === 'body_reported'
                ? 'report'
                : ev.type === 'bell_rung'
                  ? 'bell'
                  : 'system',
          });
        }
      }
      if (ev.type === 'contradiction_called') {
        if (ev.data?.verifiedTrue === true) cumulativeContradictions++;
      }
    }

    // Normalize Meeting State (active meeting OR a meeting that just concluded on this tick!)
    const rawActive = snap.activeMeeting;
    const pastMeetings: any[] = Array.isArray(snap.pastMeetings) ? snap.pastMeetings : [];
    const justEndedMeeting =
      !rawActive && pastMeetings.length > 0 && pastMeetings[pastMeetings.length - 1]?.endedAtTick === tick
        ? pastMeetings[pastMeetings.length - 1]
        : null;
    const mRec = rawActive ?? justEndedMeeting;

    let meeting: MeetingState | null = null;
    if (mRec) {
      const mSpeeches: PublicStatement[] = (Array.isArray(mRec.speeches) ? mRec.speeches : []).map(
        (sp: any, idx: number) => {
          const round =
            sp.phase === 'meeting_testimony' ? 1 : sp.phase === 'meeting_cross_exam' ? 2 : 3;
          const stmt: PublicStatement = {
            id: str(sp.id, `sp-${mRec.meetingNumber}-${idx}`),
            tick: num(sp.tick, tick),
            meetingId: num(mRec.meetingNumber, 1),
            round,
            speakerId: str(sp.speakerId),
            speakerName: str(sp.speakerName, profileById.get(str(sp.speakerId))?.name ?? str(sp.speakerId)),
            text: str(sp.text),
            contradictionCaught: Boolean(sp.contradictionCallout),
            contradictionVerified:
              typeof sp.contradictionCallout?.verifiedTrue === 'boolean'
                ? sp.contradictionCallout.verifiedTrue
                : undefined,
            accusedId: typeof sp.accusedAgentId === 'string' ? sp.accusedAgentId : undefined,
            kind: round === 1 ? 'testimony' : round === 2 ? 'cross_exam' : 'vote',
          };
          if (!seenSpeechIds.has(stmt.id)) {
            seenSpeechIds.add(stmt.id);
            cumulativePublicFeed.push(stmt);
            const spRole = profileById.get(stmt.speakerId)?.role;
            if (spRole === 'saboteur' && stmt.accusedId) {
              const targetRole = profileById.get(stmt.accusedId)?.role;
              if (targetRole === 'guest') cumulativeFraming++;
            }
          }
          return stmt;
        }
      );

      const votes: MeetingVote[] = Object.entries<string>(mRec.votesByVoter ?? {}).map(
        ([voterId, targetId]) => ({
          voterId,
          targetId: targetId === 'skip' ? 'skip' : targetId,
        })
      );

      const hasOutcome = Boolean(mRec.endedAtTick !== null && mRec.endedAtTick !== undefined);
      const stage: MeetingStage = hasOutcome
        ? 'result'
        : votes.length > 0
          ? 'vote'
          : mappedStage ?? 'testimony';

      if (hasOutcome && !countedMeetings.has(num(mRec.meetingNumber, 1))) {
        countedMeetings.add(num(mRec.meetingNumber, 1));
        for (const v of votes) {
          const voterRole = profileById.get(v.voterId)?.role;
          if (voterRole === 'guest' && v.targetId !== 'skip') {
            totalGuestVotes++;
            if (profileById.get(v.targetId)?.role === 'saboteur') accurateGuestVotes++;
          }
        }
        if (mRec.banishedAgentId) {
          if (mRec.banishedTrueRole === 'saboteur') totalBanishedSaboteurs++;
          else totalBanishedGuests++;
        }
      }

      const thisTickSpeeches = mSpeeches.filter((s) => s.tick === tick);
      const featuredSpeech =
        [...thisTickSpeeches].reverse().find((s) => s.contradictionCaught) ??
        thisTickSpeeches[thisTickSpeeches.length - 1] ??
        mSpeeches[mSpeeches.length - 1];
      let resultText: string | undefined;
      if (hasOutcome) {
        if (mRec.banishedAgentId) {
          const bName = profileById.get(mRec.banishedAgentId)?.name ?? mRec.banishedAgentId;
          const rev =
            revealRoleOnBanish && mRec.banishedTrueRole
              ? ` — ${String(mRec.banishedTrueRole).toUpperCase()}`
              : '';
          resultText = `BANISHED: ${bName.toUpperCase()}${rev}`;
        } else {
          resultText =
            mRec.outcome === 'tied'
              ? 'TIED VOTE — NO ONE BANISHED'
              : 'MAJORITY SKIPPED — NO ONE BANISHED';
        }
      }

      meeting = {
        meetingId: num(mRec.meetingNumber, 1),
        triggeredBy: str(mRec.calledBy),
        triggerReason: mRec.trigger === 'body_report' ? 'body_reported' : 'emergency_bell',
        bodyVictimId: typeof mRec.victimId === 'string' ? mRec.victimId : undefined,
        bodyRoomId: typeof mRec.bodyRoomId === 'string' ? mRec.bodyRoomId : undefined,
        round: hasOutcome ? 3 : mappedRound ?? 1,
        stage,
        activeSpeakerId: featuredSpeech?.speakerId,
        activeSpeech: featuredSpeech?.text,
        activeContradiction: featuredSpeech?.contradictionCaught,
        statements: mSpeeches,
        votes,
        banishedId: mRec.banishedAgentId ?? null,
        banishedRole:
          mRec.banishedTrueRole === 'saboteur'
            ? 'saboteur'
            : mRec.banishedTrueRole === 'guest'
              ? 'guest'
              : 'unknown',
        resultText,
      };
    }

    const events: ForensicEvent[] = rawEvents
      .map((e) => mapEvent(e, tick))
      .filter((e): e is ForensicEvent => e !== null);

    const numSaboteurs = Math.max(
      1,
      profiles.filter((p) => p.role === 'saboteur').length
    );
    const totalBanishes = totalBanishedGuests + totalBanishedSaboteurs;
    const liveBrier = computeLiveBrier(agents, revealRoleOnBanish);

    const frameMetrics: ManorMetrics = {
      guestSuspicionBrierScore: liveBrier,
      alibiContradictionsCaught: cumulativeContradictions,
      innocentBanishRate: totalBanishes > 0 ? totalBanishedGuests / totalBanishes : 0,
      saboteurDetectionRate: totalBanishedSaboteurs / numSaboteurs,
      taskCompletionPct: num(snap.taskProgressPct, 0),
      voteAccuracy: totalGuestVotes > 0 ? accurateGuestVotes / totalGuestVotes : 0,
      persuasionSwing: 0,
      framingCount: cumulativeFraming,
    };

    const effectivePhase: ManorPhase = meeting
      ? 'meeting'
      : phase === 'ended'
        ? 'ended'
        : 'roam';

    frames.push({
      index: i,
      tick,
      roamTick,
      phase: effectivePhase,
      sublabel: meeting
        ? `Meeting #${meeting.meetingId} · R${meeting.round}`
        : sabotage?.type === 'lights_out'
          ? 'Lights Out'
          : sabotage?.type === 'boiler_meltdown'
            ? `Boiler ${sabotage.countdown ?? 0}t`
            : `Roam R${roamTick}`,
      agents,
      bodies,
      tasks,
      doorLog,
      secretCrossings,
      sabotage,
      meeting,
      publicFeed: [...cumulativePublicFeed],
      whispers,
      events,
      metrics: frameMetrics,
      winner: snap.winner ?? null,
      winReason: typeof snap.winReason === 'string' ? snap.winReason : undefined,
    });
  }

  const lastFrame = frames[frames.length - 1];
  const sm = summary?.metrics;
  const summaryMetrics: ManorMetrics = sm
    ? {
        guestSuspicionBrierScore: num(sm.guestSuspicionBrierScore, lastFrame.metrics.guestSuspicionBrierScore),
        alibiContradictionsCaught: num(sm.alibiContradictionsCaught, lastFrame.metrics.alibiContradictionsCaught),
        innocentBanishRate: num(sm.innocentBanishRate, lastFrame.metrics.innocentBanishRate),
        saboteurDetectionRate: num(sm.saboteurDetectionRate, lastFrame.metrics.saboteurDetectionRate),
        taskCompletionPct: num(sm.taskCompletionPct, lastFrame.metrics.taskCompletionPct),
        voteAccuracy: num(sm.voteAccuracy, lastFrame.metrics.voteAccuracy),
        persuasionSwing: num(sm.persuasionSwing, 0),
        framingCount: Math.max(cumulativeFraming, num(sm.banishedGuests, 0)),
      }
    : lastFrame.metrics;

  // Apply authoritative final metrics to the final frame if summary was provided
  if (sm) {
    lastFrame.metrics = { ...lastFrame.metrics, ...summaryMetrics };
  }

  const winner = (sm?.winner ?? lastFrame.winner ?? null) as 'guests' | 'saboteurs' | null;
  const winReason = str(sm?.winReason ?? lastFrame.winReason, winner ? 'match_completed' : 'in_progress');
  const preset = str(header?.config?.scenarioPreset, 'standard');
  const seed = num(header?.config?.seed, 1);

  return {
    id: str(header?.runId, `trace-${Date.now()}`),
    title: fallbackTitle,
    subtitle: `${preset} · seed ${seed} · ${profiles.length} guests`,
    schemaVersion: str(header?.schemaVersion, 'manor.v1'),
    seed,
    maxTicks: Math.max(maxRoamTicks, lastFrame.tick),
    revealRoleOnBanish,
    rooms,
    doorways,
    secretPassages,
    agents: profiles,
    frames,
    winner,
    winReason,
    summaryMetrics,
  };
}
