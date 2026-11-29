import { AGENT_IDS } from './palette';
import type {
  AgentId,
  LoadedTrace,
  MilestoneMarker,
  RadioLogEntry,
  RoundDecision,
  RoundDecisionSnapshot,
  StoryCaptionEntry,
  TickFrame,
  TraceHeader,
  TraceRecord,
  TraceSummary,
} from './types';

export function parseJsonlTrace(raw: string): LoadedTrace {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const records: TraceRecord[] = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      const parsed = JSON.parse(lines[i]) as TraceRecord;
      if (parsed && typeof parsed === 'object' && 'type' in parsed) {
        records.push(parsed);
      }
    } catch {
      throw new Error(`Invalid JSON on line ${i + 1}`);
    }
  }
  return buildLoadedTrace(records);
}

export function buildLoadedTrace(records: TraceRecord[]): LoadedTrace {
  let header: TraceHeader | undefined;
  const frames: TickFrame[] = [];
  const decisionsByRound = new Map<number, RoundDecision[]>();
  let summary: TraceSummary | undefined;

  for (const rec of records) {
    if (rec.type === 'header') {
      header = rec;
    } else if (rec.type === 'tick') {
      frames.push(rec);
    } else if (rec.type === 'round_decisions') {
      const snap = rec as RoundDecisionSnapshot;
      decisionsByRound.set(snap.round, snap.decisions);
    } else if (rec.type === 'summary') {
      summary = rec;
    }
  }

  if (!header) {
    throw new Error('Missing watershed-1.0 TraceHeader record.');
  }
  if (frames.length === 0) {
    throw new Error('Trace contains zero TickFrame records.');
  }

  frames.sort((a, b) => a.tick - b.tick);

  const W = header.width;
  const H = header.height;
  const totalCells = W * H;

  const trailsAtFrame: Uint8Array[] = [];
  const fogMeshAtFrame: Uint8Array[] = [];
  const fogAgentsAtFrame: Record<AgentId, Uint8Array>[] = [];
  const storyAtFrame: StoryCaptionEntry[] = [];
  const milestones: MilestoneMarker[] = [];
  const radioLog: RadioLogEntry[] = [];

  const curTrails = new Uint8Array(totalCells);
  const curFogMesh = new Uint8Array(totalCells);
  const curFogAgents: Record<AgentId, Uint8Array> = {
    alder: new Uint8Array(totalCells),
    birch: new Uint8Array(totalCells),
    cedar: new Uint8Array(totalCells),
    delta: new Uint8Array(totalCells),
    ember: new Uint8Array(totalCells),
  };

  // Seed initial Base Camp vision (radius 8) if frame 0 doesn't already populate it
  const hasInitialFog =
    (frames[0].fogDelta?.meshRevealed?.length ?? 0) > 0 ||
    Object.values(frames[0].fogDelta?.perAgentRevealed ?? {}).some((arr) => arr.length > 0);

  if (!hasInitialFog) {
    const bx = header.base.x;
    const by = header.base.y;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const d = Math.hypot(x - bx, y - by);
        if (d <= 8) {
          const idx = y * W + x;
          curFogMesh[idx] = 1;
          for (const id of AGENT_IDS) curFogAgents[id][idx] = 1;
        }
      }
    }
  }

  let surgeWave1Tick: number | null = null;
  let surgeWave2Tick: number | null = null;
  const isStaticWorld = header.meta.condition.toLowerCase().includes('static');

  let lastStory: StoryCaptionEntry = {
    tick: 0,
    kind: 'expedition_start',
    salience: 2,
    caption: 'Expedition launched from Base Camp — 5 Rangers fanning into the uncharted watershed.',
    coord: header.base,
  };

  const milestoneSeen = new Set<string>();

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];

    // 1. Cumulative Trails
    for (const c of f.trailsAdded ?? []) {
      if (c.x >= 0 && c.x < W && c.y >= 0 && c.y < H) {
        curTrails[c.y * W + c.x] = 1;
      }
    }
    trailsAtFrame.push(curTrails.slice());

    // 2. Cumulative Fog of War (Mesh + Per-Agent)
    const fd = f.fogDelta;
    if (fd) {
      for (const idx of fd.meshRevealed ?? []) {
        if (idx >= 0 && idx < totalCells) curFogMesh[idx] = 1;
      }
      for (const id of AGENT_IDS) {
        const arr = fd.perAgentRevealed?.[id];
        if (arr) {
          for (const idx of arr) {
            if (idx >= 0 && idx < totalCells) curFogAgents[id][idx] = 1;
          }
        }
      }
      // On tick-10 mesh merges, ensure merged agents share curFogMesh cleanly
      if (fd.meshMergedAgents && fd.meshMergedAgents.length > 0) {
        for (const rawId of fd.meshMergedAgents) {
          const aid = rawId as AgentId;
          if (curFogAgents[aid]) {
            for (let cell = 0; cell < totalCells; cell++) {
              if (curFogAgents[aid][cell]) curFogMesh[cell] = 1;
            }
          }
        }
        for (const a of f.agents) {
          if (a.inMesh && curFogAgents[a.id]) {
            for (let cell = 0; cell < totalCells; cell++) {
              if (curFogMesh[cell]) curFogAgents[a.id][cell] = 1;
            }
          }
        }
      }
    }

    // Also guarantee active sight around agents/online relays is always revealed in agent fog
    for (const a of f.agents) {
      const r = header.terrain[a.y]?.[a.x] === 'ridge' ? 8 : 5;
      const rSq = r * r;
      const yMin = Math.max(0, Math.floor(a.y - r));
      const yMax = Math.min(H - 1, Math.ceil(a.y + r));
      const xMin = Math.max(0, Math.floor(a.x - r));
      const xMax = Math.min(W - 1, Math.ceil(a.x + r));
      const agentGrid = curFogAgents[a.id];
      for (let y = yMin; y <= yMax; y++) {
        for (let x = xMin; x <= xMax; x++) {
          const dx = x - a.x;
          const dy = y - a.y;
          if (dx * dx + dy * dy <= rSq) {
            const idx = y * W + x;
            agentGrid[idx] = 1;
            if (a.inMesh) curFogMesh[idx] = 1;
          }
        }
      }
    }

    fogMeshAtFrame.push(curFogMesh.slice());
    fogAgentsAtFrame.push({
      alder: curFogAgents.alder.slice(),
      birch: curFogAgents.birch.slice(),
      cedar: curFogAgents.cedar.slice(),
      delta: curFogAgents.delta.slice(),
      ember: curFogAgents.ember.slice(),
    });

    // 3. Detect Surge Wave 1 & Wave 2 activation ticks
    if (!isStaticWorld) {
      for (const tg of f.telegraphs ?? []) {
        if (tg.kind === 'surge' && tg.roundsLeft === 0) {
          if (tg.waveOrIndex === 1 && surgeWave1Tick === null) surgeWave1Tick = f.tick;
          if (tg.waveOrIndex === 2 && surgeWave2Tick === null) surgeWave2Tick = f.tick;
        }
      }
      for (const ev of f.events ?? []) {
        const k = ev.kind.toLowerCase();
        if (k.includes('surge') && (k.includes('hit') || k.includes('submerg') || ev.caption.toLowerCase().includes('surge #1'))) {
          if (f.tick >= 70 && f.tick <= 95 && surgeWave1Tick === null) surgeWave1Tick = f.tick;
          if (f.tick >= 130 && f.tick <= 155 && surgeWave2Tick === null) surgeWave2Tick = f.tick;
        }
      }
      // Fallback: if beacons in basinWave 1/2 became submerged
      for (const b of f.beacons ?? []) {
        if (b.state === 'submerged') {
          const def = header.beacons.find((bd) => bd.id === b.id);
          if (def?.basinWave === 1 && surgeWave1Tick === null) surgeWave1Tick = f.tick;
          if (def?.basinWave === 2 && surgeWave2Tick === null) surgeWave2Tick = f.tick;
        }
      }
    }

    // 4. Story Caption Selection & Milestone Dots
    const evs = f.events ?? [];
    if (evs.length > 0) {
      const best = [...evs].sort((a, b) => b.salience - a.salience)[0];
      if (best.salience >= 2 || f.tick - lastStory.tick >= 6) {
        lastStory = {
          tick: f.tick,
          kind: best.kind,
          salience: best.salience,
          caption: best.caption,
          coord: best.coord,
        };
      }

      for (const ev of evs) {
        const k = ev.kind.toLowerCase();
        let mKind: MilestoneMarker['kind'] | null = null;
        if (k.includes('beacon_online') || k.includes('beacon_activated')) mKind = 'beacon';
        else if (k.includes('bridge_completed') || k.includes('bridge_built')) mKind = 'bridge';
        else if (k.includes('relay_built') || k.includes('relay_linked') || k.includes('relay_repaired')) mKind = 'relay';
        else if (
          k.includes('surge_hit') ||
          k.includes('storm_hit') ||
          k.includes('storm_jammed') ||
          k.includes('washout') ||
          k.includes('submerged')
        ) {
          mKind = 'hazard';
        }

        if (mKind) {
          const dedupKey = `${Math.floor(f.tick / 2)}:${mKind}`;
          if (!milestoneSeen.has(dedupKey)) {
            milestoneSeen.add(dedupKey);
            milestones.push({
              tick: f.tick,
              kind: mKind,
              caption: ev.caption,
              coord: ev.coord,
            });
          }
        }
      }
    }
    storyAtFrame.push(lastStory);

    // 5. Radio Log
    for (const p of f.radioPulses ?? []) {
      radioLog.push({
        tick: f.tick,
        round: f.round,
        fromAgent: p.fromAgent,
        toAgents: p.toAgents,
        text: p.text,
      });
    }
  }

  // Standard WATERSHED cadence fallback (only if non-static and trace had surge telegraphs)
  const hadSurgeTelegraph = frames.some((f) => f.telegraphs?.some((t) => t.kind === 'surge'));
  if (!isStaticWorld && hadSurgeTelegraph) {
    if (surgeWave1Tick === null) surgeWave1Tick = 80;
    if (surgeWave2Tick === null) surgeWave2Tick = 140;
  }

  return {
    header,
    frames,
    decisionsByRound,
    summary,
    trailsAtFrame,
    fogMeshAtFrame,
    fogAgentsAtFrame,
    surgeWave1Tick,
    surgeWave2Tick,
    storyAtFrame,
    milestones,
    radioLog,
  };
}
