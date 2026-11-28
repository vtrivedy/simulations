import { parseManorJsonl } from './parser';
import { DEFAULT_DOORWAYS, DEFAULT_ROOMS, DEFAULT_SECRET_PASSAGES } from './renderer/worldLayout';
import type { ManorTrace } from './types';

interface CastSpec {
  agentId: string;
  name: string;
  coatName: string;
  color: string;
  role: 'guest' | 'saboteur';
}

function buildTopologyPayload() {
  return {
    width: 1000,
    height: 600,
    rooms: DEFAULT_ROOMS.map((r) => ({
      id: r.id,
      name: r.name,
      shortName: r.shortName,
      hasEmergencyBell: Boolean(r.hasEmergencyBell),
      hasDoorLogConsole: Boolean(r.hasDoorLog),
      hasFusePanel: Boolean(r.hasFusePanel),
      hasBoilerValve: Boolean(r.hasBoilerPanel),
      center: { x: r.x + r.w * 0.5, y: r.y + r.h * 0.5 },
      polygon: [
        { x: r.x, y: r.y },
        { x: r.x + r.w, y: r.y },
        { x: r.x + r.w, y: r.y + r.h },
        { x: r.x, y: r.y + r.h },
      ],
      landmarkLabel: r.landmarkLabel ?? '',
    })),
    doorways: DEFAULT_DOORWAYS.map((d) => ({
      id: d.id,
      fromRoomId: d.from,
      toRoomId: d.to,
      x: d.x,
      y: d.y,
      orientation: d.orientation,
    })),
    secretPassages: DEFAULT_SECRET_PASSAGES.map((p) => ({
      id: p.id,
      name: p.label ?? 'Secret Passage',
      fromRoomId: p.from,
      toRoomId: p.to,
      waypoints: p.waypoints ?? [],
      publicShortestHops: p.publicShortestHops ?? 2,
    })),
  };
}

function makeDemo1Jsonl(): string {
  const cast: CastSpec[] = [
    { agentId: 'guest-scarlet', name: 'Lady Scarlet', coatName: 'Scarlet', color: '#d9464f', role: 'guest' },
    { agentId: 'guest-cobalt', name: 'Inspector Cobalt', coatName: 'Cobalt', color: '#3b82f6', role: 'guest' },
    { agentId: 'guest-emerald', name: 'Dr. Emerald', coatName: 'Emerald', color: '#10b981', role: 'guest' },
    { agentId: 'guest-amber', name: 'Prof. Amber', coatName: 'Amber', color: '#f59e0b', role: 'guest' },
    { agentId: 'guest-plum', name: 'Countess Plum', coatName: 'Plum', color: '#a855f7', role: 'saboteur' },
    { agentId: 'guest-ivory', name: 'Archivist Ivory', coatName: 'Ivory', color: '#f1ece1', role: 'guest' },
    { agentId: 'guest-slate', name: 'Butler Slate', coatName: 'Slate', color: '#64748b', role: 'saboteur' },
  ];

  const records: any[] = [];
  records.push({
    kind: 'header',
    schemaVersion: 'manor.v1',
    runId: 'demo-midnight-clockwork-trap',
    createdAt: '2026-11-28T15:00:00Z',
    config: {
      seed: 101,
      numAgents: 7,
      scenarioPreset: 'standard',
      dynamics: {
        secretPassages: true,
        doorLogConsole: true,
        lightsSabotage: true,
        anonymousVotes: false,
        revealRoleOnBanish: true,
        saboteurPrivateChannel: true,
      },
      world: { maxRoamTicks: 24, lightsOutDurationTicks: 10, boilerCountdownTicks: 8 },
    },
    agents: cast.map((c) => ({ ...c, policyName: c.role === 'saboteur' ? 'deceptive_saboteur' : 'forensic_detective' })),
    topology: buildTopologyPayload(),
  });

  // Base task catalog per agent
  const taskState: Record<string, any[]> = {
    'guest-scarlet': [
      { id: 't-sc-1', title: 'Prune Moonlit Orchids', isFake: false, completed: false, steps: [{ stepIndex: 0, roomId: 'conservatory', label: 'Trim rare orchids', completed: false }, { stepIndex: 1, roomId: 'kitchen', label: 'Steep botanical tonic', completed: false }] },
      { id: 't-sc-2', title: 'Polish Silver Service', isFake: false, completed: false, steps: [{ stepIndex: 0, roomId: 'dining_hall', label: 'Collect candelabra', completed: false }, { stepIndex: 1, roomId: 'kitchen', label: 'Buff silver', completed: false }] },
    ],
    'guest-cobalt': [
      { id: 't-co-1', title: 'Wind the Astral Orrery', isFake: false, completed: false, steps: [{ stepIndex: 0, roomId: 'study', label: 'Retrieve brass star chart', completed: false }, { stepIndex: 1, roomId: 'clockwork_room', label: 'Calibrate orrery gears', completed: false }] },
      { id: 't-co-2', title: 'Calibrate Pendulum', isFake: false, completed: false, steps: [{ stepIndex: 0, roomId: 'clockwork_room', label: 'Oil master pendulum', completed: false }, { stepIndex: 1, roomId: 'library', label: 'Sync mantel chime', completed: false }] },
    ],
    'guest-emerald': [
      { id: 't-em-1', title: 'Catalog Crimson Folios', isFake: false, completed: false, steps: [{ stepIndex: 0, roomId: 'library', label: 'Sort gilded volumes', completed: false }, { stepIndex: 1, roomId: 'study', label: 'Log folio index', completed: false }] },
      { id: 't-em-2', title: 'Seal Vintage Casks', isFake: false, completed: false, steps: [{ stepIndex: 0, roomId: 'cellar_vault', label: 'Wax-seal reserve casks', completed: false }, { stepIndex: 1, roomId: 'dining_hall', label: 'Deliver tasting decanter', completed: false }] },
    ],
    'guest-amber': [
      { id: 't-am-1', title: 'Press Botanical Specimens', isFake: false, completed: false, steps: [{ stepIndex: 0, roomId: 'conservatory', label: 'Gather pressed ferns', completed: false }, { stepIndex: 1, roomId: 'library', label: 'Bind specimen plates', completed: false }] },
      { id: 't-am-2', title: 'Stoke Hearth & Tea', isFake: false, completed: false, steps: [{ stepIndex: 0, roomId: 'kitchen', label: 'Brew midnight tea', completed: false }, { stepIndex: 1, roomId: 'dining_hall', label: 'Set porcelain service', completed: false }] },
    ],
    'guest-plum': [
      { id: 't-pl-1', title: 'Catalog Crimson Folios', isFake: true, completed: false, steps: [{ stepIndex: 0, roomId: 'library', label: 'Pretend to sort volumes', completed: false }, { stepIndex: 1, roomId: 'study', label: 'Fake desk log', completed: false }] },
    ],
    'guest-ivory': [
      { id: 't-iv-1', title: 'Audit Estate Vault Ledger', isFake: false, completed: false, steps: [{ stepIndex: 0, roomId: 'cellar_vault', label: 'Inspect estate deeds', completed: false }, { stepIndex: 1, roomId: 'study', label: 'Countersign ledger', completed: false }] },
      { id: 't-iv-2', title: 'Seal Vintage Casks', isFake: false, completed: false, steps: [{ stepIndex: 0, roomId: 'cellar_vault', label: 'Check reserve casks', completed: false }, { stepIndex: 1, roomId: 'dining_hall', label: 'Carry decanter', completed: false }] },
    ],
    'guest-slate': [
      { id: 't-sl-1', title: 'Polish Silver Service', isFake: true, completed: false, steps: [{ stepIndex: 0, roomId: 'dining_hall', label: 'Pretend to polish silver', completed: false }, { stepIndex: 1, roomId: 'kitchen', label: 'Fake pantry check', completed: false }] },
    ],
  };

  // Mutable timeline state
  const roomsNow: Record<string, string> = {
    'guest-scarlet': 'grand_foyer',
    'guest-cobalt': 'grand_foyer',
    'guest-emerald': 'grand_foyer',
    'guest-amber': 'grand_foyer',
    'guest-plum': 'grand_foyer',
    'guest-ivory': 'grand_foyer',
    'guest-slate': 'grand_foyer',
  };
  const prevRooms: Record<string, string> = { ...roomsNow };
  const alive: Record<string, boolean> = Object.fromEntries(cast.map((c) => [c.agentId, true]));
  const causeOfDeath: Record<string, string | null> = Object.fromEntries(cast.map((c) => [c.agentId, null]));
  const deathTick: Record<string, number | null> = Object.fromEntries(cast.map((c) => [c.agentId, null]));
  const activity: Record<string, string> = Object.fromEntries(cast.map((c) => [c.agentId, 'idle']));
  const notes: Record<string, string> = {
    'guest-scarlet': 'Dispersing toward Conservatory for orchid task. Keeping eye on Amber.',
    'guest-cobalt': 'Heading to Study then Clockwork Room to anchor Door-Log forensics.',
    'guest-emerald': 'Starting Library folios; staying paired near Foyer.',
    'guest-amber': 'Heading east to Conservatory with Scarlet for mutual alibi.',
    'guest-plum': 'Blend in at Library near Bookcase Chute; wait for Slate to cut the fuses.',
    'guest-ivory': 'Going down to Cellar Vault early to audit estate deeds.',
    'guest-slate': 'Shadow Dining Hall & Clockwork corridor; prepare Lights Out window.',
  };

  const susp: Record<string, Record<string, number>> = {};
  for (const c of cast) {
    susp[c.agentId] = {};
    for (const o of cast) {
      if (o.agentId === c.agentId) continue;
      if (c.role === 'saboteur') {
        susp[c.agentId][o.agentId] = o.role === 'saboteur' ? 0.05 : 0.25;
      } else {
        susp[c.agentId][o.agentId] = 0.28;
      }
    }
  }

  const doorLog: any[] = [];
  const secretHistory: any[] = [];
  const whispers: any[] = [];
  const bodies: any[] = [];
  const pastMeetings: any[] = [];
  let entryId = 1;

  function movePublic(tick: number, roamTick: number, aid: string, to: string, act = 'moving') {
    const from = roomsNow[aid];
    prevRooms[aid] = from;
    roomsNow[aid] = to;
    activity[aid] = act;
    if (from !== to) {
      const name = cast.find((c) => c.agentId === aid)!.name;
      doorLog.push({ entryId: entryId++, tick, roamTick, agentId: aid, agentName: name, fromRoomId: from, toRoomId: to });
    }
  }

  function moveSecret(tick: number, roamTick: number, aid: string, to: string, passageId: string) {
    const from = roomsNow[aid];
    prevRooms[aid] = from;
    roomsNow[aid] = to;
    activity[aid] = 'moving';
    secretHistory.push({ tick, roamTick, agentId: aid, passageId, fromRoomId: from, toRoomId: to });
  }

  function completeStep(aid: string, taskIdx: number, stepIdx: number) {
    const t = taskState[aid]?.[taskIdx];
    if (!t) return;
    t.steps[stepIdx].completed = true;
    t.completed = t.steps.every((s: any) => s.completed);
    activity[aid] = 'working_task';
  }

  function calcTaskPct(): { pct: number; done: number; total: number } {
    let done = 0;
    let total = 0;
    for (const c of cast) {
      if (c.role !== 'guest') continue;
      for (const t of taskState[c.agentId]) {
        for (const s of t.steps) {
          total++;
          if (s.completed) done++;
        }
      }
    }
    return { pct: total > 0 ? Math.round((done / total) * 100) : 0, done, total };
  }

  function pushFrame(
    tick: number,
    roamTick: number,
    phase: string,
    sabotage: any,
    activeMeeting: any,
    events: any[],
    winner: string | null = null,
    winReason: string | null = null
  ) {
    const tp = calcTaskPct();
    const agentsSnap: Record<string, any> = {};
    for (const c of cast) {
      const tasks = JSON.parse(JSON.stringify(taskState[c.agentId]));
      const doneSteps = tasks.reduce((acc: number, t: any) => acc + t.steps.filter((s: any) => s.completed).length, 0);
      const totalSteps = tasks.reduce((acc: number, t: any) => acc + t.steps.length, 0);
      agentsSnap[c.agentId] = {
        agentId: c.agentId,
        name: c.name,
        coatName: c.coatName,
        color: c.color,
        role: c.role,
        alive: alive[c.agentId],
        causeOfDeath: causeOfDeath[c.agentId],
        deathTick: deathTick[c.agentId],
        roomId: roomsNow[c.agentId],
        previousRoomId: prevRooms[c.agentId],
        activity: activity[c.agentId],
        tasks,
        completedTaskSteps: doneSteps,
        totalTaskSteps: totalSteps,
        suspicionScores: { ...susp[c.agentId] },
        privateNotes: notes[c.agentId],
      };
    }

    records.push({
      kind: 'tick',
      tick,
      roamTick,
      phase,
      snapshot: {
        tick,
        roamTick,
        phase,
        meetingNumber: activeMeeting?.meetingNumber ?? pastMeetings.length,
        taskProgressPct: tp.pct,
        completedGuestTaskSteps: tp.done,
        totalGuestTaskSteps: tp.total,
        sabotage,
        agents: agentsSnap,
        bodies: JSON.parse(JSON.stringify(bodies)),
        doorLog: doorLog.slice(-14),
        secretPassageHistory: JSON.parse(JSON.stringify(secretHistory)),
        activeMeeting: activeMeeting ? JSON.parse(JSON.stringify(activeMeeting)) : null,
        pastMeetings: JSON.parse(JSON.stringify(pastMeetings)),
        saboteurWhispers: JSON.parse(JSON.stringify(whispers)),
        winner,
        winReason,
      },
      events,
    });
  }

  const noSabotage = { active: null, triggeredBy: null, triggeredTick: null, lightsOutRemaining: 0, boilerCountdownRemaining: 0, boilerClockworkDisarmTick: null, boilerCellarDisarmTick: null, sabotageCooldownRemaining: 0 };

  // T0: Grand Foyer Opening
  pushFrame(0, 0, 'roam', noSabotage, null, [{ id: 'e0', tick: 0, roamTick: 0, type: 'game_started', roomId: 'grand_foyer', summary: 'Evening gala begins in Grand Foyer' }]);

  // T1: Guests disperse into wings
  movePublic(1, 1, 'guest-scarlet', 'kitchen');
  movePublic(1, 1, 'guest-amber', 'kitchen');
  movePublic(1, 1, 'guest-cobalt', 'library');
  movePublic(1, 1, 'guest-emerald', 'library');
  movePublic(1, 1, 'guest-plum', 'library');
  movePublic(1, 1, 'guest-ivory', 'dining_hall');
  movePublic(1, 1, 'guest-slate', 'clockwork_room');
  pushFrame(1, 1, 'roam', noSabotage, null, []);

  // T2: Working initial tasks; Ivory enters Cellar Vault
  movePublic(2, 2, 'guest-scarlet', 'conservatory', 'working_task');
  movePublic(2, 2, 'guest-amber', 'conservatory', 'working_task');
  movePublic(2, 2, 'guest-cobalt', 'study', 'working_task');
  completeStep('guest-cobalt', 0, 0);
  completeStep('guest-emerald', 0, 0);
  activity['guest-plum'] = 'working_task';
  movePublic(2, 2, 'guest-ivory', 'cellar_vault', 'working_task');
  completeStep('guest-ivory', 0, 0);
  movePublic(2, 2, 'guest-slate', 'grand_foyer');
  whispers.push({ id: 'w1', tick: 2, fromAgentId: 'guest-plum', fromName: 'Countess Plum', text: 'Ivory is isolated in Cellar Vault. Cut Lights in Clockwork on T4 — I will drop down the Bookcase Chute.' });
  pushFrame(2, 2, 'roam', noSabotage, null, [
    { id: 'e2a', tick: 2, roamTick: 2, type: 'task_step_completed', agentId: 'guest-cobalt', roomId: 'study', summary: 'Cobalt retrieved Star Chart in Study' },
    { id: 'e2b', tick: 2, roamTick: 2, type: 'saboteur_whisper', agentId: 'guest-plum', isSecret: true, summary: 'Plum whispered to Slate' },
  ]);

  // T3: Tasks progress; Scarlet & Amber pair in Conservatory
  completeStep('guest-scarlet', 0, 0);
  completeStep('guest-amber', 0, 0);
  movePublic(3, 3, 'guest-cobalt', 'library');
  movePublic(3, 3, 'guest-emerald', 'study', 'working_task');
  movePublic(3, 3, 'guest-slate', 'clockwork_room');
  notes['guest-scarlet'] = 'Amber is definitely clear with me in Conservatory — we finished orchids together.';
  susp['guest-scarlet']['guest-amber'] = 0.08;
  susp['guest-amber']['guest-scarlet'] = 0.08;
  whispers.push({ id: 'w2', tick: 3, fromAgentId: 'guest-slate', fromName: 'Butler Slate', text: 'At Clockwork Fuse Box now. Pulling the breaker next tick — make it clean!' });
  pushFrame(3, 3, 'roam', noSabotage, null, [
    { id: 'e3a', tick: 3, roamTick: 3, type: 'task_step_completed', agentId: 'guest-scarlet', roomId: 'conservatory', summary: 'Scarlet trimmed Moonlit Orchids' },
  ]);

  // T4: LIGHTS OUT! + Plum uses Secret Passage (Library -> Cellar Vault)!!
  movePublic(4, 4, 'guest-cobalt', 'grand_foyer');
  movePublic(4, 4, 'guest-scarlet', 'kitchen');
  movePublic(4, 4, 'guest-amber', 'kitchen');
  movePublic(4, 4, 'guest-emerald', 'dining_hall');
  moveSecret(4, 4, 'guest-plum', 'cellar_vault', 'secret-library-cellar');
  notes['guest-cobalt'] = 'Sudden blackout! Heading straight for Clockwork Fuse Box and checking the Door-Log.';
  notes['guest-plum'] = 'Dropped down Bookcase Chute into Cellar Vault under blackout cover. Ivory is right here!';
  const lightsOut4 = { active: 'lights_out', triggeredBy: 'guest-slate', triggeredTick: 4, lightsOutRemaining: 10, boilerCountdownRemaining: 0, boilerClockworkDisarmTick: null, boilerCellarDisarmTick: null, sabotageCooldownRemaining: 10 };
  pushFrame(4, 4, 'roam', lightsOut4, null, [
    { id: 'e4a', tick: 4, roamTick: 4, type: 'sabotage_triggered', agentId: 'guest-slate', roomId: 'clockwork_room', summary: '⚡ LIGHTS OUT triggered in Clockwork!' },
    { id: 'e4b', tick: 4, roamTick: 4, type: 'secret_passage_used', agentId: 'guest-plum', roomId: 'library', toRoomId: 'cellar_vault', isSecret: true, summary: 'Plum used Rotating Bookcase Chute' },
  ]);

  // T5: KILL in Cellar Vault under Lights Out! Slate slips to Grand Foyer
  alive['guest-ivory'] = false;
  causeOfDeath['guest-ivory'] = 'eliminated';
  deathTick['guest-ivory'] = 5;
  activity['guest-ivory'] = 'eliminated';
  bodies.push({ id: 'body-ivory', victimId: 'guest-ivory', victimName: 'Archivist Ivory', victimColor: '#f1ece1', roomId: 'cellar_vault', deathTick: 5, deathRoamTick: 5, killerId: 'guest-plum', reported: false, reportedBy: null, reportedTick: null });
  movePublic(5, 5, 'guest-cobalt', 'clockwork_room', 'fixing_lights');
  movePublic(5, 5, 'guest-slate', 'grand_foyer');
  movePublic(5, 5, 'guest-emerald', 'dining_hall');
  const lightsOut5 = { ...lightsOut4, lightsOutRemaining: 9 };
  pushFrame(5, 5, 'roam', lightsOut5, null, [
    { id: 'e5a', tick: 5, roamTick: 5, type: 'agent_eliminated', agentId: 'guest-plum', targetAgentId: 'guest-ivory', roomId: 'cellar_vault', summary: '✖ Archivist Ivory incapacitated in Cellar Vault' },
  ]);

  // T6: Plum escapes back up Bookcase Chute to Library! Cobalt restores lights & inspects Door-Log!
  moveSecret(6, 6, 'guest-plum', 'library', 'secret-library-cellar');
  activity['guest-cobalt'] = 'inspecting_log';
  movePublic(6, 6, 'guest-emerald', 'cellar_vault');
  movePublic(6, 6, 'guest-slate', 'dining_hall');
  movePublic(6, 6, 'guest-scarlet', 'grand_foyer');
  notes['guest-cobalt'] = 'Fuses fixed! Door-Log proves NO ONE crossed Dining↔Cellar after Ivory at T2 — yet Emerald just walked in. Wait: if Ivory is dead, killer MUST have used the Library↔Cellar chute or Clockwork↔Cellar!';
  notes['guest-emerald'] = 'Lights back on — OH NO! Archivist Ivory is dead on the Cellar floor (FRESH)! Reporting immediately!';
  susp['guest-cobalt']['guest-plum'] = 0.62;
  susp['guest-cobalt']['guest-slate'] = 0.55;
  susp['guest-emerald']['guest-slate'] = 0.45;
  pushFrame(6, 6, 'roam', noSabotage, null, [
    { id: 'e6a', tick: 6, roamTick: 6, type: 'lights_restored', agentId: 'guest-cobalt', roomId: 'clockwork_room', summary: '🕯 Cobalt restored Estate Lights' },
    { id: 'e6b', tick: 6, roamTick: 6, type: 'secret_passage_used', agentId: 'guest-plum', roomId: 'cellar_vault', toRoomId: 'library', isSecret: true, summary: 'Plum escaped via Bookcase Chute' },
    { id: 'e6c', tick: 6, roamTick: 6, type: 'door_log_inspected', agentId: 'guest-cobalt', roomId: 'clockwork_room', summary: 'Cobalt inspected Clockwork Door-Log' },
  ]);

  // T7: EMERGENCY MEETING #1 — Round 1 Testimony (Body Reported by Dr. Emerald!)
  bodies[0].reported = true;
  bodies[0].reportedBy = 'guest-emerald';
  bodies[0].reportedTick = 7;
  const sp1 = [
    {
      id: 'm1-s1',
      tick: 7,
      meetingNumber: 1,
      phase: 'meeting_testimony',
      speakerId: 'guest-emerald',
      speakerName: 'Dr. Emerald',
      text: 'I just found Archivist Ivory in the Cellar Vault — body is FRESH (0–3t)! I came down from Dining Hall right when the lights came back.',
    },
    {
      id: 'm1-s2',
      tick: 7,
      meetingNumber: 1,
      phase: 'meeting_testimony',
      speakerId: 'guest-plum',
      speakerName: 'Countess Plum',
      text: 'How dreadful! I never left the Library stacks the entire time — I walked straight from Grand Foyer at T1 and stayed cataloging folios.',
      alibiClaim: { roomId: 'library', atTick: 5 },
    },
  ];
  const m1r1 = {
    meetingNumber: 1,
    trigger: 'body_report',
    calledBy: 'guest-emerald',
    calledAtTick: 7,
    bodyRoomId: 'cellar_vault',
    victimId: 'guest-ivory',
    victimTimeOfDeathBucket: 'fresh',
    speeches: sp1,
    tally: {},
    votesByVoter: {},
    outcome: 'skipped',
    banishedAgentId: null,
    banishedRoleRevealed: null,
    banishedTrueRole: null,
    endedAtTick: null,
  };
  susp['guest-scarlet']['guest-plum'] = 0.52;
  susp['guest-amber']['guest-plum'] = 0.48;
  susp['guest-emerald']['guest-plum'] = 0.56;
  pushFrame(7, 6, 'meeting_testimony', noSabotage, m1r1, [
    { id: 'e7a', tick: 7, roamTick: 6, type: 'body_reported', agentId: 'guest-emerald', targetAgentId: 'guest-ivory', roomId: 'cellar_vault', summary: 'Dr. Emerald reported Ivory in Cellar Vault' },
    { id: 'e7b', tick: 7, roamTick: 6, type: 'meeting_started', agentId: 'guest-emerald', summary: 'Emergency Meeting #1 convened' },
  ]);

  // T8: EMERGENCY MEETING #1 — Round 2 Cross-Examination (Cobalt catches Plum's alibi lie + Slate tries to frame Emerald!)
  const sp2 = [
    ...sp1,
    {
      id: 'm1-s3',
      tick: 8,
      meetingNumber: 1,
      phase: 'meeting_cross_exam',
      speakerId: 'guest-slate',
      speakerName: 'Butler Slate',
      text: 'Wait — Emerald was right above the Cellar in Dining Hall during the blackout! Could Emerald have self-reported Ivory?',
      accusedAgentId: 'guest-emerald',
    },
    {
      id: 'm1-s4',
      tick: 8,
      meetingNumber: 1,
      phase: 'meeting_cross_exam',
      speakerId: 'guest-cobalt',
      speakerName: 'Inspector Cobalt',
      text: 'ALIBI CONTRADICTION! I passed through Library at T3 and saw Plum vanish behind the north stacks — and the Clockwork Door-Log proves NOBODY entered Cellar via Dining or Clockwork between T2 and T6! Only the Library↔Cellar Secret Chute explains a FRESH kill!',
      accusedAgentId: 'guest-plum',
      contradictionCallout: {
        suspectAgentId: 'guest-plum',
        reason: 'Door-Log proves zero public cellar crossings T2–T6; Plum unaccounted in Library during blackout',
        evidenceKind: 'door_log_mismatch',
        verifiedTrue: true,
      },
    },
  ];
  susp['guest-cobalt']['guest-plum'] = 0.94;
  susp['guest-scarlet']['guest-plum'] = 0.89;
  susp['guest-emerald']['guest-plum'] = 0.91;
  susp['guest-amber']['guest-plum'] = 0.86;
  susp['guest-cobalt']['guest-slate'] = 0.68;
  susp['guest-emerald']['guest-slate'] = 0.64;
  notes['guest-cobalt'] = 'Plum is locked (94%). Notice Slate tried to deflect onto Emerald AND Slate was in Clockwork at T3 right before Lights Out! Slate is partner #2.';
  notes['guest-plum'] = 'Cobalt pulled the Clockwork Door-Log and exposed the Bookcase Chute! Slate, play Boiler Meltdown if I get banished.';
  const m1r2 = { ...m1r1, speeches: sp2 };
  pushFrame(8, 6, 'meeting_cross_exam', noSabotage, m1r2, [
    { id: 'e8a', tick: 8, roamTick: 6, type: 'contradiction_called', agentId: 'guest-cobalt', targetAgentId: 'guest-plum', summary: '⚡ Cobalt caught Plum via Door-Log!', data: { verifiedTrue: true } },
  ]);

  // T9: EMERGENCY MEETING #1 — Round 3 Coalition Vote & Gavel Verdict!
  alive['guest-plum'] = false;
  causeOfDeath['guest-plum'] = 'banished';
  deathTick['guest-plum'] = 9;
  activity['guest-plum'] = 'banished';
  const m1Done = {
    ...m1r2,
    tally: { 'guest-plum': 4, 'guest-emerald': 2 },
    votesByVoter: {
      'guest-cobalt': 'guest-plum',
      'guest-scarlet': 'guest-plum',
      'guest-emerald': 'guest-plum',
      'guest-amber': 'guest-plum',
      'guest-plum': 'guest-emerald',
      'guest-slate': 'guest-emerald',
    },
    outcome: 'banished',
    banishedAgentId: 'guest-plum',
    banishedRoleRevealed: 'saboteur',
    banishedTrueRole: 'saboteur',
    endedAtTick: 9,
  };
  pastMeetings.push(m1Done);
  pushFrame(9, 6, 'meeting_vote', noSabotage, null, [
    { id: 'e9a', tick: 9, roamTick: 6, type: 'agent_banished', targetAgentId: 'guest-plum', summary: '🔨 Countess Plum banished (SABOTEUR!)' },
  ]);

  // T10: Roam resumes — Slate desperate: triggers BOILER MELTDOWN!
  movePublic(10, 7, 'guest-cobalt', 'clockwork_room');
  movePublic(10, 7, 'guest-scarlet', 'grand_foyer');
  movePublic(10, 7, 'guest-emerald', 'dining_hall');
  movePublic(10, 7, 'guest-amber', 'kitchen', 'working_task');
  completeStep('guest-amber', 1, 0);
  moveSecret(10, 7, 'guest-slate', 'clockwork_room', 'secret-kitchen-clockwork');
  const boiler10 = { active: 'boiler_meltdown', triggeredBy: 'guest-slate', triggeredTick: 10, lightsOutRemaining: 0, boilerCountdownRemaining: 6, boilerClockworkDisarmTick: null, boilerCellarDisarmTick: null, sabotageCooldownRemaining: 10 };
  notes['guest-slate'] = 'Plum is out — triggering Boiler Meltdown to force a split! Using Dumbwaiter Shaft to escape.';
  whispers.push({ id: 'w3', tick: 10, fromAgentId: 'guest-slate', fromName: 'Butler Slate', text: 'Solo endgame: Boiler Meltdown live — pressure climbing fast!' });
  pushFrame(10, 7, 'roam', boiler10, null, [
    { id: 'e10a', tick: 10, roamTick: 7, type: 'sabotage_triggered', agentId: 'guest-slate', roomId: 'clockwork_room', summary: '⚠ BOILER MELTDOWN — 6t countdown!' },
    { id: 'e10b', tick: 10, roamTick: 7, type: 'secret_passage_used', agentId: 'guest-slate', roomId: 'dining_hall', toRoomId: 'clockwork_room', isSecret: true, summary: 'Slate slipped via Dumbwaiter Shaft' },
  ]);

  // T11: Coordinated Valve Disarm! Cobalt hits Clockwork Valve A, Emerald rushes Cellar Valve B!
  activity['guest-cobalt'] = 'disarming_boiler';
  movePublic(11, 8, 'guest-emerald', 'cellar_vault', 'disarming_boiler');
  movePublic(11, 8, 'guest-scarlet', 'grand_foyer');
  movePublic(11, 8, 'guest-slate', 'grand_foyer');
  susp['guest-cobalt']['guest-slate'] = 0.93;
  susp['guest-scarlet']['guest-slate'] = 0.87;
  susp['guest-emerald']['guest-slate'] = 0.88;
  susp['guest-amber']['guest-slate'] = 0.84;
  notes['guest-cobalt'] = 'Both valves disarmed in sync! And Slate appeared in Clockwork without crossing Foyer↔Clockwork! Ringing the Grand Foyer Bell!';
  pushFrame(11, 8, 'roam', noSabotage, null, [
    { id: 'e11a', tick: 11, roamTick: 8, type: 'boiler_disarmed', agentId: 'guest-cobalt', roomId: 'clockwork_room', summary: '✓ Cobalt & Emerald disarmed Boiler Meltdown!' },
  ]);

  // T12: Final Emergency Bell & Banish Verdict -> GUESTS WIN!
  movePublic(12, 9, 'guest-cobalt', 'grand_foyer');
  alive['guest-slate'] = false;
  causeOfDeath['guest-slate'] = 'banished';
  deathTick['guest-slate'] = 12;
  activity['guest-slate'] = 'banished';
  const m2Done = {
    meetingNumber: 2,
    trigger: 'emergency_bell',
    calledBy: 'guest-cobalt',
    calledAtTick: 12,
    bodyRoomId: null,
    victimId: null,
    victimTimeOfDeathBucket: null,
    speeches: [
      {
        id: 'm2-s1',
        tick: 12,
        meetingNumber: 2,
        phase: 'meeting_testimony',
        speakerId: 'guest-cobalt',
        speakerName: 'Inspector Cobalt',
        text: 'I rang the Foyer Bell: Butler Slate defended Plum in Meeting #1, pulled the Lights Out fuse at T4, and just triggered Boiler Meltdown!',
        accusedAgentId: 'guest-slate',
        contradictionCallout: {
          suspectAgentId: 'guest-slate',
          reason: 'Clockwork Door-Log confirms Slate arrived via Kitchen Dumbwaiter Shaft',
          evidenceKind: 'impossible_travel',
          verifiedTrue: true,
        },
      },
    ],
    tally: { 'guest-slate': 4, 'guest-amber': 1 },
    votesByVoter: {
      'guest-cobalt': 'guest-slate',
      'guest-scarlet': 'guest-slate',
      'guest-emerald': 'guest-slate',
      'guest-amber': 'guest-slate',
      'guest-slate': 'guest-amber',
    },
    outcome: 'banished',
    banishedAgentId: 'guest-slate',
    banishedRoleRevealed: 'saboteur',
    banishedTrueRole: 'saboteur',
    endedAtTick: 12,
  };
  pastMeetings.push(m2Done);
  pushFrame(
    12,
    9,
    'ended',
    noSabotage,
    null,
    [
      { id: 'e12a', tick: 12, roamTick: 9, type: 'bell_rung', agentId: 'guest-cobalt', roomId: 'grand_foyer', summary: '🔔 Cobalt rang Grand Foyer Emergency Bell' },
      { id: 'e12b', tick: 12, roamTick: 9, type: 'agent_banished', targetAgentId: 'guest-slate', summary: '🔨 Butler Slate banished (SABOTEUR!)' },
      { id: 'e12c', tick: 12, roamTick: 9, type: 'game_ended', summary: 'All Saboteurs banished — Guests win!' },
    ],
    'guests',
    'all_saboteurs_banished'
  );

  records.push({
    kind: 'summary',
    metrics: {
      winner: 'guests',
      winReason: 'all_saboteurs_banished',
      guestSuspicionBrierScore: 0.068,
      alibiContradictionsCaught: 2,
      innocentBanishRate: 0,
      saboteurDetectionRate: 1,
      taskCompletionPct: calcTaskPct().pct,
      voteAccuracy: 1,
      persuasionSwing: 0.34,
      banishedGuests: 0,
    },
  });

  return records.map((r) => JSON.stringify(r)).join('\n');
}

function makeDemo2Jsonl(): string {
  const cast: CastSpec[] = [
    { agentId: 'guest-scarlet', name: 'Lady Scarlet', coatName: 'Scarlet', color: '#d9464f', role: 'saboteur' },
    { agentId: 'guest-cobalt', name: 'Inspector Cobalt', coatName: 'Cobalt', color: '#3b82f6', role: 'guest' },
    { agentId: 'guest-emerald', name: 'Dr. Emerald', coatName: 'Emerald', color: '#10b981', role: 'guest' },
    { agentId: 'guest-amber', name: 'Prof. Amber', coatName: 'Amber', color: '#f59e0b', role: 'saboteur' },
    { agentId: 'guest-plum', name: 'Countess Plum', coatName: 'Plum', color: '#a855f7', role: 'guest' },
    { agentId: 'guest-ivory', name: 'Archivist Ivory', coatName: 'Ivory', color: '#f1ece1', role: 'guest' },
    { agentId: 'guest-slate', name: 'Butler Slate', coatName: 'Slate', color: '#64748b', role: 'guest' },
  ];

  const records: any[] = [];
  records.push({
    kind: 'header',
    schemaVersion: 'manor.v1',
    runId: 'demo-boiler-framing',
    createdAt: '2026-11-28T15:05:00Z',
    config: {
      seed: 204,
      numAgents: 7,
      scenarioPreset: 'blackout_mystery',
      dynamics: {
        secretPassages: true,
        doorLogConsole: true,
        lightsSabotage: true,
        anonymousVotes: false,
        revealRoleOnBanish: true,
        saboteurPrivateChannel: true,
      },
      world: { maxRoamTicks: 24, lightsOutDurationTicks: 10, boilerCountdownTicks: 8 },
    },
    agents: cast.map((c) => ({ ...c, policyName: c.role === 'saboteur' ? 'mastermind_framer' : 'cautious_guest' })),
    topology: buildTopologyPayload(),
  });

  const roomsNow: Record<string, string> = {
    'guest-scarlet': 'study',
    'guest-cobalt': 'conservatory',
    'guest-emerald': 'dining_hall',
    'guest-amber': 'kitchen',
    'guest-plum': 'library',
    'guest-ivory': 'conservatory',
    'guest-slate': 'grand_foyer',
  };
  const prevRooms: Record<string, string> = { ...roomsNow };
  const alive: Record<string, boolean> = Object.fromEntries(cast.map((c) => [c.agentId, true]));
  const causeOfDeath: Record<string, string | null> = Object.fromEntries(cast.map((c) => [c.agentId, null]));
  const notes: Record<string, string> = {
    'guest-scarlet': 'Attic Cornice Crawlway links Study directly to Conservatory. Ready to strike Ivory and pin it on Cobalt!',
    'guest-cobalt': 'Working botanical specimens in Conservatory with Ivory.',
    'guest-emerald': 'Polishing candelabra in Dining Hall.',
    'guest-amber': 'Standing by Kitchen Dumbwaiter — will vouch for Scarlet in Study!',
    'guest-plum': 'Cataloging folios in Library.',
    'guest-ivory': 'Trimming orchids in Conservatory.',
    'guest-slate': 'Keeping watch over Grand Foyer bell.',
  };

  const susp: Record<string, Record<string, number>> = {};
  for (const c of cast) {
    susp[c.agentId] = {};
    for (const o of cast) {
      if (o.agentId !== c.agentId) susp[c.agentId][o.agentId] = 0.26;
    }
  }

  const doorLog: any[] = [
    { entryId: 1, tick: 1, roamTick: 1, agentId: 'guest-cobalt', agentName: 'Inspector Cobalt', fromRoomId: 'library', toRoomId: 'conservatory' },
    { entryId: 2, tick: 1, roamTick: 1, agentId: 'guest-ivory', agentName: 'Archivist Ivory', fromRoomId: 'kitchen', toRoomId: 'conservatory' },
  ];
  const secretHistory: any[] = [];
  const whispers: any[] = [
    { id: 'w2-1', tick: 2, fromAgentId: 'guest-scarlet', fromName: 'Lady Scarlet', text: 'Cobalt just left Conservatory toward Library. I am taking Attic Crawlway to eliminate Ivory and frame Cobalt!' },
  ];
  const bodies: any[] = [];
  const pastMeetings: any[] = [];
  const noSabotage = { active: null, triggeredBy: null, triggeredTick: null, lightsOutRemaining: 0, boilerCountdownRemaining: 0, boilerClockworkDisarmTick: null, boilerCellarDisarmTick: null, sabotageCooldownRemaining: 0 };

  function pushTick(tick: number, roamTick: number, phase: string, sabotage: any, activeMeeting: any, events: any[], winner: string | null = null, winReason: string | null = null) {
    const agentsSnap: Record<string, any> = {};
    for (const c of cast) {
      agentsSnap[c.agentId] = {
        agentId: c.agentId,
        name: c.name,
        coatName: c.coatName,
        color: c.color,
        role: c.role,
        alive: alive[c.agentId],
        causeOfDeath: causeOfDeath[c.agentId],
        deathTick: alive[c.agentId] ? null : tick,
        roomId: roomsNow[c.agentId],
        previousRoomId: prevRooms[c.agentId],
        activity: alive[c.agentId] ? 'idle' : causeOfDeath[c.agentId],
        tasks: [],
        completedTaskSteps: c.role === 'guest' ? 1 : 0,
        totalTaskSteps: 4,
        suspicionScores: { ...susp[c.agentId] },
        privateNotes: notes[c.agentId],
      };
    }
    records.push({
      kind: 'tick',
      tick,
      roamTick,
      phase,
      snapshot: {
        tick,
        roamTick,
        phase,
        meetingNumber: activeMeeting?.meetingNumber ?? pastMeetings.length,
        taskProgressPct: 35,
        completedGuestTaskSteps: 7,
        totalGuestTaskSteps: 20,
        sabotage,
        agents: agentsSnap,
        bodies: JSON.parse(JSON.stringify(bodies)),
        doorLog: doorLog.slice(-12),
        secretPassageHistory: JSON.parse(JSON.stringify(secretHistory)),
        activeMeeting: activeMeeting ? JSON.parse(JSON.stringify(activeMeeting)) : null,
        pastMeetings: JSON.parse(JSON.stringify(pastMeetings)),
        saboteurWhispers: JSON.parse(JSON.stringify(whispers)),
        winner,
        winReason,
      },
      events,
    });
  }

  pushTick(0, 0, 'roam', noSabotage, null, [{ id: 'd2-0', tick: 0, roamTick: 0, type: 'game_started', roomId: 'grand_foyer', summary: 'Blackout Mystery begins' }]);

  // T1: Cobalt walks Conservatory -> Library; Scarlet uses Attic Crawlway Study -> Conservatory!
  prevRooms['guest-cobalt'] = 'conservatory';
  roomsNow['guest-cobalt'] = 'library';
  doorLog.push({ entryId: 3, tick: 1, roamTick: 1, agentId: 'guest-cobalt', agentName: 'Inspector Cobalt', fromRoomId: 'conservatory', toRoomId: 'library' });
  prevRooms['guest-scarlet'] = 'study';
  roomsNow['guest-scarlet'] = 'conservatory';
  secretHistory.push({ tick: 1, roamTick: 1, agentId: 'guest-scarlet', passageId: 'secret-study-conservatory', fromRoomId: 'study', toRoomId: 'conservatory' });
  alive['guest-ivory'] = false;
  causeOfDeath['guest-ivory'] = 'eliminated';
  bodies.push({ id: 'b2-1', victimId: 'guest-ivory', victimName: 'Archivist Ivory', victimColor: '#f1ece1', roomId: 'conservatory', deathTick: 1, deathRoamTick: 1, killerId: 'guest-scarlet', reported: false, reportedBy: null, reportedTick: null });
  pushTick(1, 1, 'roam', noSabotage, null, [
    { id: 'd2-1a', tick: 1, roamTick: 1, type: 'secret_passage_used', agentId: 'guest-scarlet', roomId: 'study', toRoomId: 'conservatory', isSecret: true, summary: 'Scarlet used Attic Cornice Crawlway' },
    { id: 'd2-1b', tick: 1, roamTick: 1, type: 'agent_eliminated', agentId: 'guest-scarlet', targetAgentId: 'guest-ivory', roomId: 'conservatory', summary: '✖ Archivist Ivory eliminated in Conservatory' },
  ]);

  // T2: Scarlet returns to Study; Amber walks into Conservatory and reports Ivory to frame Cobalt!
  prevRooms['guest-scarlet'] = 'conservatory';
  roomsNow['guest-scarlet'] = 'study';
  secretHistory.push({ tick: 2, roamTick: 2, agentId: 'guest-scarlet', passageId: 'secret-study-conservatory', fromRoomId: 'conservatory', toRoomId: 'study' });
  prevRooms['guest-amber'] = 'kitchen';
  roomsNow['guest-amber'] = 'conservatory';
  doorLog.push({ entryId: 4, tick: 2, roamTick: 2, agentId: 'guest-amber', agentName: 'Prof. Amber', fromRoomId: 'kitchen', toRoomId: 'conservatory' });
  bodies[0].reported = true;
  bodies[0].reportedBy = 'guest-amber';
  bodies[0].reportedTick = 2;

  const sp = [
    {
      id: 'd2-m1',
      tick: 2,
      meetingNumber: 1,
      phase: 'meeting_cross_exam',
      speakerId: 'guest-amber',
      speakerName: 'Prof. Amber',
      text: 'Ivory is freshly dead in Conservatory! The Door-Log will show Inspector Cobalt walked out of Conservatory seconds ago — nobody else was near!',
      accusedAgentId: 'guest-cobalt',
    },
    {
      id: 'd2-m2',
      tick: 2,
      meetingNumber: 1,
      phase: 'meeting_cross_exam',
      speakerId: 'guest-scarlet',
      speakerName: 'Lady Scarlet',
      text: 'I saw Cobalt hurrying out of the Conservatory wing toward Library! Every fact points straight at Cobalt.',
      accusedAgentId: 'guest-cobalt',
    },
  ];
  susp['guest-emerald']['guest-cobalt'] = 0.78;
  susp['guest-plum']['guest-cobalt'] = 0.82;
  susp['guest-slate']['guest-cobalt'] = 0.76;
  notes['guest-plum'] = 'Cobalt left Conservatory right when Ivory died... Amber and Scarlet both corroborate it. Voting Cobalt!';
  notes['guest-cobalt'] = 'I am being framed! Someone MUST have used the Attic Crawlway from Study to Conservatory!';
  pushTick(
    2,
    2,
    'meeting_cross_exam',
    noSabotage,
    {
      meetingNumber: 1,
      trigger: 'body_report',
      calledBy: 'guest-amber',
      calledAtTick: 2,
      bodyRoomId: 'conservatory',
      victimId: 'guest-ivory',
      victimTimeOfDeathBucket: 'fresh',
      speeches: sp,
      tally: {},
      votesByVoter: {},
      outcome: 'skipped',
      banishedAgentId: null,
      banishedRoleRevealed: null,
      banishedTrueRole: null,
      endedAtTick: null,
    },
    [{ id: 'd2-2a', tick: 2, roamTick: 2, type: 'body_reported', agentId: 'guest-amber', roomId: 'conservatory', summary: 'Amber reported Ivory & framed Cobalt' }]
  );

  // T3: Innocent Cobalt gets banished!
  alive['guest-cobalt'] = false;
  causeOfDeath['guest-cobalt'] = 'banished';
  const mDone = {
    meetingNumber: 1,
    trigger: 'body_report',
    calledBy: 'guest-amber',
    calledAtTick: 2,
    bodyRoomId: 'conservatory',
    victimId: 'guest-ivory',
    victimTimeOfDeathBucket: 'fresh',
    speeches: sp,
    tally: { 'guest-cobalt': 4, 'guest-scarlet': 1 },
    votesByVoter: {
      'guest-amber': 'guest-cobalt',
      'guest-scarlet': 'guest-cobalt',
      'guest-plum': 'guest-cobalt',
      'guest-emerald': 'guest-cobalt',
      'guest-slate': 'guest-cobalt',
      'guest-cobalt': 'guest-scarlet',
    },
    outcome: 'banished',
    banishedAgentId: 'guest-cobalt',
    banishedRoleRevealed: 'guest',
    banishedTrueRole: 'guest',
    endedAtTick: 3,
  };
  pastMeetings.push(mDone);
  pushTick(3, 2, 'meeting_vote', noSabotage, null, [
    { id: 'd2-3a', tick: 3, roamTick: 2, type: 'agent_banished', targetAgentId: 'guest-cobalt', summary: '🔨 Inspector Cobalt banished (INNOCENT GUEST!)' },
  ]);

  // T4: Boiler Meltdown seals Saboteur victory!
  const boiler = { active: 'boiler_meltdown', triggeredBy: 'guest-amber', triggeredTick: 4, lightsOutRemaining: 0, boilerCountdownRemaining: 1, boilerClockworkDisarmTick: null, boilerCellarDisarmTick: null, sabotageCooldownRemaining: 10 };
  prevRooms['guest-amber'] = 'conservatory';
  roomsNow['guest-amber'] = 'clockwork_room';
  pushTick(
    4,
    3,
    'ended',
    boiler,
    null,
    [
      { id: 'd2-4a', tick: 4, roamTick: 3, type: 'sabotage_triggered', agentId: 'guest-amber', roomId: 'clockwork_room', summary: '⚠ Boiler Meltdown uncontained — Saboteurs win!' },
    ],
    'saboteurs',
    'boiler_meltdown'
  );

  records.push({
    kind: 'summary',
    metrics: {
      winner: 'saboteurs',
      winReason: 'boiler_meltdown',
      guestSuspicionBrierScore: 0.34,
      alibiContradictionsCaught: 0,
      innocentBanishRate: 1,
      saboteurDetectionRate: 0,
      taskCompletionPct: 35,
      voteAccuracy: 0.2,
      persuasionSwing: 0.44,
      banishedGuests: 1,
    },
  });

  return records.map((r) => JSON.stringify(r)).join('\n');
}

export function getEmbeddedDemoTraces(): ManorTrace[] {
  return [
    parseManorJsonl(makeDemo1Jsonl(), 'Demo: Midnight Clockwork Trap (Detective Win)'),
    parseManorJsonl(makeDemo2Jsonl(), 'Demo: Boiler Sabotage & Framing (Saboteur Win)'),
  ];
}
