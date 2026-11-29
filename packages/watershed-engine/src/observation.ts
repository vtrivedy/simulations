import { inStormCorridor } from './mapgen.ts';
import {
  DIRS_4,
  euclid,
  findPathKnownMap,
  inBounds,
  sectorOf,
  tileIdx,
} from './pathfinding.ts';
import {
  AGENT_IDS,
  AGENT_NAMES,
  MAP_HEIGHT,
  MAP_WIDTH,
  MAX_ROUNDS,
  MAX_TICKS,
  RADIO_RADIUS_BASE,
  RADIO_RADIUS_LOW_RELAY,
  RADIO_RADIUS_RIDGE_RELAY,
} from './types.ts';
import type {
  AgentId,
  AgentObservation,
  Coord,
  GeneratedMap,
  KnownEntityMemory,
  RadioMessage,
  RadioStatus,
  StormScheduleDef,
  TerrainType,
} from './types.ts';

export interface ObservationSourceState {
  map: GeneratedMap;
  round: number;
  tick: number;
  score: number;
  onlineBeacons: number;
  staticWorld: boolean;
  noRadio: boolean;
  noDepots: boolean;
  terrain: TerrainType[][];
  trails: Uint8Array;
  agent: {
    id: AgentId;
    x: number;
    y: number;
    supply: 0 | 1 | 2;
    staggerTicks: number;
    radioStatus: RadioStatus;
    connectedTeammates: AgentId[];
    offgridQueueCount: 0 | 1;
    lastRoundLog: string[];
    knownMask: Uint8Array;
    memory: KnownEntityMemory;
    inbox: RadioMessage[];
  };
  allAgents: Record<AgentId, { x: number; y: number }>;
  liveReadyBySite: Record<string, AgentId[]>;
  liveBaseMeshIds: Set<string>;
}

const SECTOR_COLS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;

function buildKnownBridgedMask(memory: KnownEntityMemory): Uint8Array {
  const bridged = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);
  for (const c of Object.values(memory.crossings)) {
    if (c.built) {
      for (const wt of c.waterTiles) bridged[tileIdx(wt.x, wt.y)] = 1;
    }
  }
  return bridged;
}

function activeStormsForRound(
  storms: readonly StormScheduleDef[],
  round: number,
  staticWorld: boolean,
): StormScheduleDef[] {
  if (staticWorld) return [];
  return storms.filter((s) => round >= s.telegraphRound && round <= s.strikeRound);
}

export function buildAgentObservation(src: ObservationSourceState): AgentObservation {
  const { map, round, tick, agent } = src;
  const knownMask = new Uint8Array(agent.knownMask);
  const knownTerrain: (TerrainType | null)[] = new Array(MAP_WIDTH * MAP_HEIGHT).fill(null);
  const knownTrails = new Uint8Array(MAP_WIDTH * MAP_HEIGHT);

  for (let y = 0; y < MAP_HEIGHT; y++) {
    for (let x = 0; x < MAP_WIDTH; x++) {
      const i = tileIdx(x, y);
      if (knownMask[i] === 1) {
        knownTerrain[i] = src.terrain[y]![x]!;
        knownTrails[i] = src.trails[i]!;
      }
    }
  }

  const knownBridged = buildKnownBridgedMask(agent.memory);
  const selfPos: Coord = { x: agent.x, y: agent.y };

  // Compute mesh coverage strictly from agent's known unjammed built relays + BASE
  const knownInfra: { id: string; x: number; y: number; r: number }[] = [
    { id: 'BASE', x: map.base.x, y: map.base.y, r: RADIO_RADIUS_BASE },
  ];
  for (const r of Object.values(agent.memory.relays)) {
    if (r.built && !r.jammed) {
      knownInfra.push({
        id: r.id,
        x: r.x,
        y: r.y,
        r: r.onRidge ? RADIO_RADIUS_RIDGE_RELAY : RADIO_RADIUS_LOW_RELAY,
      });
    }
  }
  const knownMeshSet = new Set<string>(['BASE']);
  const mq = [knownInfra[0]!];
  while (mq.length > 0) {
    const cur = mq.shift()!;
    for (const nxt of knownInfra) {
      if (knownMeshSet.has(nxt.id)) continue;
      if (euclid(cur, nxt) <= Math.max(cur.r, nxt.r) + 1e-9) {
        knownMeshSet.add(nxt.id);
        mq.push(nxt);
      }
    }
  }
  const knownMeshNodes = knownInfra.filter((n) => knownMeshSet.has(n.id));

  const meshGapFor = (c: Coord): { inMesh: boolean; gap: number } => {
    let best = Infinity;
    for (const n of knownMeshNodes) {
      const g = euclid(c, n) - n.r;
      if (g < best) best = g;
    }
    return best <= 1e-9 ? { inMesh: true, gap: 0 } : { inMesh: false, gap: Math.max(1, Math.ceil(best)) };
  };

  const estTicksTo = (goals: Coord[]): number | null => {
    const res = findPathKnownMap(selfPos, goals, knownMask, knownTerrain, knownTrails, knownBridged, false);
    return res ? res.estTicks : null;
  };

  const adjGoals = (c: Coord): Coord[] => {
    const out: Coord[] = [c];
    for (const d of DIRS_4) {
      const nx = c.x + d.x;
      const ny = c.y + d.y;
      if (inBounds(nx, ny)) out.push({ x: nx, y: ny });
    }
    return out;
  };

  const activeStorms = activeStormsForRound(map.storms, round, src.staticWorld);
  const selfVisRad = src.terrain[agent.y]![agent.x] === 'ridge' ? 8 : 5;

  // Known Beacons
  const knownBeacons = Object.values(agent.memory.beacons)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((b) => {
      const mg = meshGapFor({ x: b.x, y: b.y });
      // Only show readyAgents currently visible within own vision radius or in connected radio component
      const visibleReady = (src.liveReadyBySite[b.id] ?? []).filter(
        (rid) =>
          rid === agent.id ||
          agent.connectedTeammates.includes(rid) ||
          euclid(selfPos, src.allAgents[rid]) <= selfVisRad + 1e-9,
      );
      return {
        id: b.id,
        tier: b.tier,
        x: b.x,
        y: b.y,
        sector: sectorOf(b.x, b.y),
        state: b.state,
        inMesh: mg.inMesh,
        meshGapTiles: mg.gap,
        basinWave: b.basinWave,
        progress: b.progress,
        maxProgress: b.maxProgress,
        readyAgents: visibleReady,
        estTicks: b.state === 'submerged' ? null : estTicksTo(adjGoals({ x: b.x, y: b.y })),
      };
    });

  // Known Crossings
  const knownCrossings = Object.values(agent.memory.crossings)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((c) => {
      const stormWarn =
        c.built &&
        !c.braced &&
        activeStorms.some((st) => c.waterTiles.some((wt) => inStormCorridor(wt, st.corridor)));
      const visibleReady = (src.liveReadyBySite[c.id] ?? []).filter(
        (rid) =>
          rid === agent.id ||
          agent.connectedTeammates.includes(rid) ||
          euclid(selfPos, src.allAgents[rid]) <= selfVisRad + 1e-9,
      );
      return {
        id: c.id,
        width: c.width,
        abutments: c.abutments,
        sector: sectorOf(c.waterTiles[0]!.x, c.waterTiles[0]!.y),
        built: c.built,
        braced: c.braced,
        washedOut: c.washedOut,
        stormWarn,
        progress: c.progress,
        maxProgress: c.maxProgress,
        readyAgents: visibleReady,
        estTicks: estTicksTo([c.abutments[0], c.abutments[1]]),
      };
    });

  // Known Overlooks (hasRelay is true ONLY once a relay at that overlook is fully built!)
  const relayCoordSet = new Set(
    Object.values(agent.memory.relays)
      .filter((r) => r.built)
      .map((r) => `${r.x},${r.y}`),
  );
  const knownOverlooks = Object.values(agent.memory.overlooks)
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
    .map((v) => ({
      id: v.id,
      x: v.x,
      y: v.y,
      sector: sectorOf(v.x, v.y),
      hasRelay: relayCoordSet.has(`${v.x},${v.y}`),
      estTicks: estTicksTo([{ x: v.x, y: v.y }]),
    }));

  // Known Relays
  const knownRelays = Object.values(agent.memory.relays)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((r) => {
      const stormWarn =
        r.built && !r.jammed && activeStorms.some((st) => inStormCorridor({ x: r.x, y: r.y }, st.corridor));
      return {
        id: r.id,
        x: r.x,
        y: r.y,
        radius: (r.onRidge ? RADIO_RADIUS_RIDGE_RELAY : RADIO_RADIUS_LOW_RELAY) as 8 | 12,
        built: r.built,
        jammed: r.jammed,
        inBaseMesh: knownMeshSet.has(r.id),
        stormWarn,
        estTicks: estTicksTo([{ x: r.x, y: r.y }]),
      };
    });

  // Known Depots
  const knownDepots = Object.values(agent.memory.depots)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((d) => ({
      id: d.id,
      x: d.x,
      y: d.y,
      stock: d.stock,
      built: d.built,
      estTicks: estTicksTo(adjGoals({ x: d.x, y: d.y })),
    }));

  // Known Caches
  const knownCaches = Object.values(agent.memory.caches)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((c) => ({
      id: c.id,
      x: c.x,
      y: c.y,
      stock: c.stock,
      estTicks: estTicksTo(adjGoals({ x: c.x, y: c.y })),
    }));

  // Teammates (other 4)
  const teammates = AGENT_IDS.filter((id) => id !== agent.id).map((id) => {
    const mem = agent.memory.teammates[id];
    const inRadio = agent.connectedTeammates.includes(id);
    return {
      id,
      x: mem.x,
      y: mem.y,
      sector: sectorOf(mem.x, mem.y),
      inRadio,
      ageRounds: Math.max(0, round - mem.seenRound),
      supply: mem.supply,
      lastPlanSummary: mem.lastPlanSummary,
    };
  });

  // Forecast (strictly zero-leak!)
  const upcomingSurges = src.staticWorld
    ? []
    : map.surges
        .filter((s) => s.round >= round)
        .map((s) => ({
          wave: s.wave,
          round: s.round,
          roundsLeft: s.round - round,
          sectorBands: s.sectorBands,
        }));

  const activeStormTelegraphs = activeStorms.map((st) => ({
    id: st.id,
    strikeRound: st.strikeRound,
    roundsLeft: st.strikeRound - round,
    corridor: st.corridor,
    affectedKnownRelays: knownRelays
      .filter((r) => r.built && !r.jammed && inStormCorridor({ x: r.x, y: r.y }, st.corridor))
      .map((r) => r.id),
    affectedKnownUnbracedBridges: knownCrossings
      .filter((c) => c.built && !c.braced && c.stormWarn)
      .map((c) => c.id),
  }));

  // 6x6 Sector Atlas ASCII
  const atlasLines: string[] = ['     A       B       C       D       E       F'];
  for (let sr = 0; sr < 6; sr++) {
    const cells: string[] = [];
    for (let sc = 0; sc < 6; sc++) {
      const secId = `${SECTOR_COLS[sc]!}${sr + 1}`;
      let knownCount = 0;
      let hasWater = false;
      let hasRidge = false;
      for (let dy = 0; dy < 8; dy++) {
        for (let dx = 0; dx < 8; dx++) {
          const tx = sc * 8 + dx;
          const ty = sr * 8 + dy;
          const ti = tileIdx(tx, ty);
          if (knownMask[ti] === 1) {
            knownCount++;
            const t = knownTerrain[ti];
            if (t === 'water') hasWater = true;
            if (t === 'ridge') hasRidge = true;
          }
        }
      }
      const pct = Math.round((knownCount / 64) * 100);
      const secBeacons = knownBeacons.filter((b) => b.sector === secId && b.state !== 'online' && b.state !== 'submerged');
      const secStorm = activeStorms.some((st) => {
        const minCoord = st.corridor.axis === 'x' ? sc * 8 : sr * 8;
        const maxCoord = minCoord + 7;
        return maxCoord >= st.corridor.min && minCoord <= st.corridor.max;
      });
      let tag: string;
      if (secBeacons.length > 0) {
        tag = `${secBeacons[0]!.id}${secStorm ? '!' : ''}`;
      } else if (sc === 3 && sr === 5) {
        tag = 'BASE';
      } else if (pct < 95) {
        tag = `?${pct}%`;
      } else {
        tag = `${hasWater ? '~' : ''}${hasRidge ? '^' : '.'}${secStorm ? '!' : ''}`;
      }
      cells.push(`[${tag.padEnd(5).slice(0, 5)}]`);
    }
    atlasLines.push(`  ${sr + 1} ${cells.join(' ')}`);
  }
  const sectorAtlasAscii = atlasLines.join('\n');

  // 17x17 Local Tactical ASCII (radius 8, matching Ridge vision R=8!)
  const beaconByCoord = new Map(knownBeacons.map((b) => [`${b.x},${b.y}`, b]));
  const relayByCoord = new Map(knownRelays.map((r) => [`${r.x},${r.y}`, r]));
  const depotByCoord = new Map(knownDepots.map((d) => [`${d.x},${d.y}`, d]));
  const cacheByCoord = new Map(knownCaches.map((c) => [`${c.x},${c.y}`, c]));
  const crossingWaterMap = new Map<string, boolean>();
  for (const c of knownCrossings) {
    for (const wt of agent.memory.crossings[c.id]!.waterTiles) {
      crossingWaterMap.set(`${wt.x},${wt.y}`, c.built);
    }
  }
  const agentPosGlyph = new Map<string, string>();
  AGENT_IDS.forEach((id, i) => {
    if (id === agent.id) {
      agentPosGlyph.set(`${agent.x},${agent.y}`, '@');
    } else {
      const tm = agent.memory.teammates[id];
      if (round - tm.seenRound <= 1) {
        const key = `${tm.x},${tm.y}`;
        if (!agentPosGlyph.has(key)) agentPosGlyph.set(key, String(i + 1));
      }
    }
  });

  const localLines: string[] = [];
  for (let dy = -8; dy <= 8; dy++) {
    const wy = agent.y + dy;
    let row = '';
    for (let dx = -8; dx <= 8; dx++) {
      const wx = agent.x + dx;
      if (!inBounds(wx, wy)) {
        row += ' ';
        continue;
      }
      const key = `${wx},${wy}`;
      const ti = tileIdx(wx, wy);
      if (knownMask[ti] === 0) {
        row += '?';
        continue;
      }
      if (agentPosGlyph.has(key)) {
        row += agentPosGlyph.get(key)!;
      } else if (wx === map.base.x && wy === map.base.y) {
        row += '0';
      } else if (beaconByCoord.has(key)) {
        const b = beaconByCoord.get(key)!;
        row += b.state === 'online' ? '*' : b.tier === 3 ? 'S' : 'B';
      } else if (relayByCoord.has(key)) {
        const r = relayByCoord.get(key)!;
        row += r.jammed ? '!' : 'T';
      } else if (depotByCoord.has(key)) {
        row += 'D';
      } else if (cacheByCoord.has(key) && cacheByCoord.get(key)!.stock > 0) {
        row += 'C';
      } else if (crossingWaterMap.has(key)) {
        row += crossingWaterMap.get(key) ? 'H' : 'X';
      } else if (knownTrails[ti] === 1) {
        row += '=';
      } else {
        const t = knownTerrain[ti]!;
        row +=
          t === 'meadow'
            ? '.'
            : t === 'woods'
              ? 't'
              : t === 'floodplain'
                ? ','
                : t === 'water'
                  ? '~'
                  : t === 'ridge'
                    ? '^'
                    : '#';
      }
    }
    localLines.push(row);
  }
  const localMapAscii = localLines.join('\n');

  const recentRadio = src.noRadio ? [] : agent.inbox.slice(-10);

  // Format crisp compact prompt (<2.5k tokens worst-case at R15)
  const selfTerrain = src.terrain[agent.y]![agent.x]!;
  const onTrail = src.trails[tileIdx(agent.x, agent.y)] === 1;
  const radioLabel =
    agent.radioStatus === 'BASE_MESH'
      ? `BASE_MESH (with: ${agent.connectedTeammates.map((i) => AGENT_NAMES[i]).join(',') || 'Base only'})`
      : agent.radioStatus === 'LOCAL_WALKIE'
        ? `LOCAL_WALKIE (with: ${agent.connectedTeammates.map((i) => AGENT_NAMES[i]).join(',')} — off Base Mesh)`
        : `OFF_GRID (isolated; outbox: ${agent.offgridQueueCount}/1)`;

  const p: string[] = [];
  p.push(`=== WATERSHED R${round}/${MAX_ROUNDS} (T${tick}/${MAX_TICKS}) | SCORE ${src.score} | ONLINE ${src.onlineBeacons}/12 ===`);
  p.push(
    `YOU: ${AGENT_NAMES[agent.id]} (${agent.id}) @ (${agent.x},${agent.y}) [${sectorOf(agent.x, agent.y)}] | Terrain: ${selfTerrain}${onTrail ? '+trail' : ''} | Supply: ${agent.supply}/2${agent.staggerTicks > 0 ? ` | STAGGER:${agent.staggerTicks}t` : ''}`,
  );
  p.push(`RADIO: ${radioLabel}${src.noRadio ? ' [RADIO_TEXT_DISABLED]' : ''}${src.noDepots ? ' [DEPOTS_DISABLED]' : ''}`);
  if (agent.lastRoundLog.length > 0) {
    p.push(`LAST_ROUND: ${agent.lastRoundLog.slice(-3).join(' | ')}`);
  }
  if (upcomingSurges.length > 0 || activeStormTelegraphs.length > 0) {
    const fParts: string[] = [];
    for (const s of upcomingSurges) {
      fParts.push(`SURGE#${s.wave} R${s.round}(in ${s.roundsLeft}r): ${s.sectorBands.join(' & ')}`);
    }
    for (const st of activeStormTelegraphs) {
      const warnList = [
        ...st.affectedKnownRelays.map((id) => `Relay:${id}`),
        ...st.affectedKnownUnbracedBridges.map((id) => `Unbraced:${id}`),
      ];
      fParts.push(
        `${st.id} R${st.strikeRound}(in ${st.roundsLeft}r) ${st.corridor.axis}=${st.corridor.min}..${st.corridor.max}${warnList.length ? ` THREAT[${warnList.join(',')}]` : ''}`,
      );
    }
    p.push(`FORECAST: ${fParts.join(' ; ')}`);
  }
  p.push(`SECTOR ATLAS (6x6, each 8x8; ?%=charted, !=storm):\n${sectorAtlasAscii}`);
  p.push(`LOCAL 17x17 (@=you 1-5=team 0=BASE .=mead t=woods ,=flood ~=water ^=ridge #=cliff ==trail H=bridge X=ford T=relay !=jam D=depot C=cache B/S=beacon *=online ?=fog):\n${localMapAscii}`);

  p.push(
    `BEACONS (${knownBeacons.length}/12 known):\n` +
      (knownBeacons.length === 0
        ? '  (none discovered yet)'
        : knownBeacons
            .map(
              (b) =>
                `  ${b.id} T${b.tier} (${b.x},${b.y})[${b.sector}] ${b.state} mesh:${b.inMesh ? 'OK' : `gap${b.meshGapTiles}`}${b.basinWave ? ` W${b.basinWave}` : ''} prog:${b.progress}/${b.maxProgress}${b.readyAgents.length ? ` ready:${b.readyAgents.join(',')}` : ''} t:${b.estTicks ?? 'NO_PATH'}`,
            )
            .join('\n')),
  );

  if (knownCrossings.length > 0) {
    p.push(
      `CROSSINGS:\n` +
        knownCrossings
          .map(
            (c) =>
              `  ${c.id} w=${c.width} abuts:(${c.abutments[0].x},${c.abutments[0].y})/(${c.abutments[1].x},${c.abutments[1].y}) ${c.built ? (c.braced ? 'BRACED' : c.stormWarn ? 'BUILT!WASHOUT' : 'BUILT') : `OPEN(${c.progress}/${c.maxProgress})`}${c.readyAgents.length ? ` ready:${c.readyAgents.join(',')}` : ''} t:${c.estTicks ?? 'NO_PATH'}`,
          )
          .join('\n'),
    );
  }
  if (knownOverlooks.length > 0) {
    p.push(
      `OVERLOOKS (R=12): ` +
        knownOverlooks
          .map((v) => `${v.id}(${v.x},${v.y})${v.hasRelay ? '[R]' : ''}t${v.estTicks ?? '?'}`)
          .join(' '),
    );
  }
  const structParts: string[] = [`BASE(${map.base.x},${map.base.y})[inf]`];
  for (const r of knownRelays) {
    structParts.push(`${r.id}(${r.x},${r.y})R${r.radius}${r.jammed ? '!JAM' : r.stormWarn ? '!WARN' : r.inBaseMesh ? 'OK' : 'OFF'}`);
  }
  for (const d of knownDepots) {
    structParts.push(`${d.id}(${d.x},${d.y})[${d.stock}/6]`);
  }
  for (const c of knownCaches) {
    structParts.push(`${c.id}(${c.x},${c.y})[${c.stock}/4]`);
  }
  p.push(`STRUCTURES: ${structParts.join(' ')}`);

  p.push(
    `TEAMMATES:\n` +
      teammates
        .map(
          (t) =>
            `  ${AGENT_NAMES[t.id]}(${t.id}) @(${t.x},${t.y})[${t.sector}] sup:${t.supply}/2 ${t.inRadio ? 'IN_RADIO' : `stale:${t.ageRounds}r`} plan:${t.lastPlanSummary}`,
        )
        .join('\n'),
  );

  if (recentRadio.length > 0) {
    p.push(
      `RADIO INBOX:\n` +
        recentRadio.map((m) => `  [R${m.round} ${AGENT_NAMES[m.from]}@(${m.pos.x},${m.pos.y})]: ${m.text}`).join('\n'),
    );
  }

  return {
    agentId: agent.id,
    round,
    tick,
    score: src.score,
    onlineBeacons: src.onlineBeacons,
    self: {
      x: agent.x,
      y: agent.y,
      terrain: selfTerrain,
      onTrail,
      supply: agent.supply,
      staggerTicks: agent.staggerTicks,
      radioStatus: agent.radioStatus,
      connectedTeammates: agent.connectedTeammates.slice(),
      offgridQueueCount: agent.offgridQueueCount,
    },
    lastRoundLog: agent.lastRoundLog.slice(),
    forecast: {
      upcomingSurges,
      activeStormTelegraphs,
    },
    sectorAtlasAscii,
    localMapAscii,
    knownBeacons,
    knownCrossings,
    knownOverlooks,
    knownRelays,
    knownDepots,
    knownCaches,
    teammates,
    recentRadio,
    promptText: p.join('\n'),
    knownMask,
    knownTerrain,
    knownTrails,
  };
}

/**
 * Programmatic Zero-Leak Observability Audit (called in unit tests & verifier).
 * Throws an Error if ANY hidden tile, undiscovered entity, or unknown storm structure leaks.
 */
export function assertZeroLeakObservation(
  obs: AgentObservation,
  map: GeneratedMap,
): void {
  // 1. No terrain or trail data on unseen tiles
  for (let i = 0; i < MAP_WIDTH * MAP_HEIGHT; i++) {
    if (obs.knownMask[i] === 0) {
      if (obs.knownTerrain[i] !== null) {
        throw new Error(`Zero-leak violation (${obs.agentId}): unseen tile ${i} exposed terrain`);
      }
      if (obs.knownTrails[i] !== 0) {
        throw new Error(`Zero-leak violation (${obs.agentId}): unseen tile ${i} exposed trail`);
      }
    }
  }

  // 2. Every reported entity must lie on a known tile
  for (const b of obs.knownBeacons) {
    if (obs.knownMask[tileIdx(b.x, b.y)] === 0) {
      throw new Error(`Zero-leak violation (${obs.agentId}): unknown beacon ${b.id} leaked`);
    }
  }
  for (const v of obs.knownOverlooks) {
    if (obs.knownMask[tileIdx(v.x, v.y)] === 0) {
      throw new Error(`Zero-leak violation (${obs.agentId}): unknown overlook ${v.id} leaked`);
    }
  }
  for (const c of obs.knownCaches) {
    if (obs.knownMask[tileIdx(c.x, c.y)] === 0) {
      throw new Error(`Zero-leak violation (${obs.agentId}): unknown cache ${c.id} leaked`);
    }
  }
  for (const r of obs.knownRelays) {
    if (obs.knownMask[tileIdx(r.x, r.y)] === 0) {
      throw new Error(`Zero-leak violation (${obs.agentId}): unknown relay ${r.id} leaked`);
    }
  }
  for (const d of obs.knownDepots) {
    if (obs.knownMask[tileIdx(d.x, d.y)] === 0) {
      throw new Error(`Zero-leak violation (${obs.agentId}): unknown depot ${d.id} leaked`);
    }
  }

  // 3. Storm telegraphs must ONLY list known relays and known crossings
  const knownRelaySet = new Set(obs.knownRelays.map((r) => r.id));
  const knownCrossingSet = new Set(obs.knownCrossings.map((c) => c.id));
  for (const st of obs.forecast.activeStormTelegraphs) {
    for (const rid of st.affectedKnownRelays) {
      if (!knownRelaySet.has(rid)) {
        throw new Error(`Zero-leak violation (${obs.agentId}): storm leaked unknown relay ${rid}`);
      }
    }
    for (const cid of st.affectedKnownUnbracedBridges) {
      if (!knownCrossingSet.has(cid)) {
        throw new Error(`Zero-leak violation (${obs.agentId}): storm leaked unknown bridge ${cid}`);
      }
    }
  }

  // 4. Undiscovered beacon IDs must not appear as beacon entries in the BEACONS ledger of promptText
  const knownBeaconIds = new Set(obs.knownBeacons.map((b) => b.id));
  const beaconsSectionStart = obs.promptText.indexOf('BEACONS (');
  const nextSectionIdx = obs.promptText.indexOf('\nCROSSINGS:', beaconsSectionStart);
  const structSectionIdx = obs.promptText.indexOf('\nSTRUCTURES:', beaconsSectionStart);
  const endIdx =
    nextSectionIdx >= 0 ? nextSectionIdx : structSectionIdx >= 0 ? structSectionIdx : obs.promptText.length;
  const beaconsLedger = beaconsSectionStart >= 0 ? obs.promptText.slice(beaconsSectionStart, endIdx) : '';
  for (const b of map.beacons) {
    if (!knownBeaconIds.has(b.id) && beaconsLedger.includes(`  ${b.id} T`)) {
      throw new Error(`Zero-leak violation (${obs.agentId}): undiscovered beacon ${b.id} leaked in promptText`);
    }
  }
}
