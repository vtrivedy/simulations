/**
 * Replay loader for bedwars.v1 JSON / gzipped .json.gz files + live-stream polling support.
 */

import {
  INVENTORY_ITEMS,
  MAP_SIZE,
  SEAT_TAGS,
  TEAM_NAMES,
  type BedwarsReplayRecord,
  type Inventory,
  type LoadedReplay,
  type MatchEvent,
  type ReplayBedSnapshot,
  type ReplayChestSnapshot,
  type ReplayFrame,
  type ReplayGeneratorSnapshot,
  type ReplayPlayerSnapshot,
  type SeatId,
  type TeamId,
  type TileKind,
  type TimelineMarker,
} from './types';

function emptyInv(): Inventory {
  const inv = {} as Inventory;
  for (const k of INVENTORY_ITEMS) inv[k] = 0;
  return inv;
}

const CANONICAL_SPAWNS: readonly [number, number][] = [
  [7, 7],
  [9, 8],
  [34, 7],
  [33, 9],
  [34, 34],
  [32, 33],
  [7, 34],
  [8, 32],
];

const CANONICAL_BEDS: readonly [number, number][] = [
  [6, 6],
  [35, 6],
  [35, 35],
  [6, 35],
];

const CANONICAL_CHESTS: readonly [number, number][] = [
  [7, 9],
  [32, 7],
  [34, 32],
  [9, 34],
];

function buildSyntheticBeatZeroFrame(record: BedwarsReplayRecord): ReplayFrame {
  const f1 = record.frames[0];
  const players: ReplayPlayerSnapshot[] = [];
  for (let s = 0; s < 8; s++) {
    const seatId = s as SeatId;
    const team = Math.floor(s / 2) as TeamId;
    const spawn = CANONICAL_SPAWNS[s]!;
    players.push({
      seatId,
      tag: f1?.players[s]?.tag ?? SEAT_TAGS[s]!,
      team,
      x: spawn[0],
      z: spawn[1],
      hp: record.config.maxHp || 20,
      status: 'alive',
      respawnTimer: 0,
      swordTier: 0,
      armorTier: 0,
      hasPickaxe: false,
      inv: emptyInv(),
      stats: {
        kills: 0,
        finalKills: 0,
        voidKills: 0,
        deaths: 0,
        bedsBroken: 0,
        damageDealt: 0,
        blocksPlaced: 0,
        blocksBroken: 0,
        itemsBought: 0,
        upgradesBought: 0,
        tntUsed: 0,
        pearlsUsed: 0,
        gapplesUsed: 0,
        itemsShared: 0,
      },
    });
  }

  const beds: ReplayBedSnapshot[] = [0, 1, 2, 3].map((t) => {
    const team = t as TeamId;
    const b1 = f1?.beds[team];
    const pos = CANONICAL_BEDS[t]!;
    return {
      team,
      x: b1?.x ?? pos[0],
      z: b1?.z ?? pos[1],
      alive: true,
      defenseLayers: [],
      brokenAtBeat: null,
      brokenBySeat: null,
    };
  });

  const generators: ReplayGeneratorSnapshot[] = (f1?.generators ?? []).map((g) => ({
    ...g,
    iron: 0,
    gold: 0,
    diamond: 0,
    emerald: 0,
  }));

  const chests: ReplayChestSnapshot[] = [0, 1, 2, 3].map((t) => {
    const team = t as TeamId;
    const c1 = f1?.chests[team];
    const pos = CANONICAL_CHESTS[t]!;
    return {
      team,
      x: c1?.x ?? pos[0],
      z: c1?.z ?? pos[1],
      inv: emptyInv(),
    };
  });

  return {
    beat: 0,
    actions: Array.from({ length: 8 }, () => ({ type: 'wait' })),
    tileDiffs: [],
    players,
    beds,
    generators,
    chests,
    upgrades: [0, 1, 2, 3].map(() => ({ sharpness: false, protection: false, forge: false })),
    events: [],
    teamChat: [[], [], [], []],
    globalChat: [],
    stateHash: 'beat-0',
  };
}

export interface BuiltinReplayEntry {
  readonly id: string;
  readonly label: string;
  readonly url: string;
  readonly livePoll?: boolean;
}

export const BUILTIN_REPLAYS: readonly BuiltinReplayEntry[] = [
  {
    id: 'live-bedwars',
    label: 'LIVE · BedWars Arena',
    url: './replays/live-bedwars.json',
    livePoll: true,
  },
  {
    id: 'bedwars-8agents-codex-vs-claude',
    label: '8-Agent MCP: 4× Codex (Luna) vs 4× Claude (Haiku)',
    url: './replays/bedwars-8agents-codex-vs-claude.json',
    livePoll: false,
  },
  {
    id: 'demo-bedwars',
    label: 'Demo · 4-Team Sky Brawl',
    url: './replays/demo-bedwars.json',
    livePoll: false,
  },
];

export function isFinalKillEvent(ev: MatchEvent, frame?: ReplayFrame): boolean {
  if (ev.type === 'final_kill') return true;
  if (ev.type !== 'kill' && ev.type !== 'void_kill') return false;
  if (ev.detail.toUpperCase().includes('FINAL KILL')) return true;
  if (frame && ev.targetSeatId !== undefined) {
    const p = frame.players[ev.targetSeatId];
    if (p && p.status === 'eliminated') return true;
  }
  return false;
}

export function isBedBrokenEvent(ev: MatchEvent): boolean {
  return ev.type === 'bed_broken' || ev.type === 'bed_break';
}

export async function decompressMaybeGzip(buffer: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buffer);
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!isGzip) {
    return new TextDecoder().decode(bytes);
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser does not support DecompressionStream("gzip")');
  }
  const stream = new Response(bytes).body!.pipeThrough(new DecompressionStream('gzip'));
  return await new Response(stream).text();
}

export function parseBedwarsRecord(raw: unknown): BedwarsReplayRecord {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Replay payload is not a JSON object');
  }
  const rec = raw as Partial<BedwarsReplayRecord>;
  if (rec.version !== 'bedwars.v1') {
    throw new Error(`Unsupported replay version: ${String(rec.version)} (expected bedwars.v1)`);
  }
  if (!Array.isArray(rec.initialTiles) || rec.initialTiles.length !== MAP_SIZE * MAP_SIZE) {
    throw new Error(`Invalid initialTiles length: ${rec.initialTiles?.length ?? 0}`);
  }
  if (!Array.isArray(rec.frames)) {
    throw new Error('Replay is missing frames array');
  }
  return rec as BedwarsReplayRecord;
}

export function prepareLoadedReplay(
  record: BedwarsReplayRecord,
  id: string,
  label: string,
): LoadedReplay {
  // Ensure a clean Beat-0 opening frame exists for the intro title card & smooth Beat 0 -> 1 fade
  const needsBeatZero = record.frames.length > 0 && record.frames[0]!.beat > 0;
  const normalizedFrames: ReplayFrame[] = needsBeatZero
    ? [buildSyntheticBeatZeroFrame(record), ...record.frames]
    : record.frames.slice();
  const normalizedRecord: BedwarsReplayRecord = needsBeatZero
    ? { ...record, frames: normalizedFrames }
    : record;

  const tilesByFrame: TileKind[][] = [];
  const curTiles = normalizedRecord.initialTiles.slice() as TileKind[];

  const markers: TimelineMarker[] = [];
  const slowMoSet = new Set<number>();
  let bestActionBeat = Math.min(Math.max(0, normalizedFrames.length - 1), 12);
  let bestScore = -1;

  for (let i = 0; i < normalizedFrames.length; i++) {
    const frame = normalizedFrames[i]!;
    if (Array.isArray(frame.tileDiffs)) {
      for (const diff of frame.tileDiffs) {
        if (diff.idx >= 0 && diff.idx < curTiles.length) {
          curTiles[diff.idx] = diff.after;
        }
      }
    }
    tilesByFrame.push(curTiles.slice());

    if (frame.beat === 0) continue;

    let excitement = 0;
    let woolPlaced = 0;
    for (const d of frame.tileDiffs) {
      if (d.after.startsWith('wool_')) woolPlaced++;
    }
    excitement += woolPlaced * 0.4;

    for (const ev of frame.events) {
      if (isBedBrokenEvent(ev)) {
        markers.push({
          frameIdx: i,
          beat: frame.beat,
          kind: 'bed',
          label: ev.detail,
          team: ev.targetTeam ?? ev.team,
        });
        slowMoSet.add(i);
        excitement += 10;
      } else if (ev.type === 'sudden_death') {
        markers.push({
          frameIdx: i,
          beat: frame.beat,
          kind: 'sudden_death',
          label: ev.detail,
        });
        slowMoSet.add(i);
        excitement += 9;
      } else if (ev.type === 'tnt') {
        markers.push({
          frameIdx: i,
          beat: frame.beat,
          kind: 'tnt',
          label: ev.detail,
          team: ev.team,
        });
        slowMoSet.add(i);
        excitement += 7;
      } else if (ev.type === 'pearl') {
        markers.push({
          frameIdx: i,
          beat: frame.beat,
          kind: 'pearl',
          label: ev.detail,
          team: ev.team,
        });
        excitement += 6;
      } else if (ev.type === 'void_kill') {
        markers.push({
          frameIdx: i,
          beat: frame.beat,
          kind: 'final_kill',
          label: ev.detail,
          team: ev.team,
        });
        slowMoSet.add(i);
        excitement += isFinalKillEvent(ev, frame) ? 9 : 7;
      } else if (isFinalKillEvent(ev, frame)) {
        markers.push({
          frameIdx: i,
          beat: frame.beat,
          kind: 'final_kill',
          label: ev.detail,
          team: ev.team,
        });
        slowMoSet.add(i);
        excitement += 8;
      } else if (ev.type === 'kill') {
        excitement += 5;
      } else if (ev.type === 'bed_damage') {
        excitement += 4;
      } else if (ev.type === 'attack') {
        excitement += 2.5;
      }
    }

    // Bonus for mid-game frames where bridges & chat exist
    const chatCount =
      frame.globalChat.length + frame.teamChat.reduce((acc, arr) => acc + arr.length, 0);
    excitement += Math.min(4, chatCount * 1.5);
    if (i >= 4 && i <= normalizedFrames.length - 3) {
      excitement += 2;
    }

    if (excitement > bestScore) {
      bestScore = excitement;
      bestActionBeat = i;
    }
  }

  const lastFrame = normalizedFrames[normalizedFrames.length - 1];
  const hasMatchEndEvent = Boolean(lastFrame?.events.some((e) => e.type === 'match_end'));
  const isLive = Boolean(
    normalizedRecord.meta?.live === true || (!normalizedRecord.finalResult && !hasMatchEndEvent),
  );

  const rawModels = normalizedRecord.meta?.teamModels;
  const teamModels: [string, string, string, string] = [
    rawModels?.[0] || TEAM_NAMES[0],
    rawModels?.[1] || TEAM_NAMES[1],
    rawModels?.[2] || TEAM_NAMES[2],
    rawModels?.[3] || TEAM_NAMES[3],
  ];

  return {
    id,
    label,
    record: normalizedRecord,
    tilesByFrame,
    markers,
    slowMoFocusBeats: Array.from(slowMoSet).sort((a, b) => a - b),
    bestActionBeat,
    isLive,
    teamModels,
  };
}

export async function fetchReplayFromUrl(
  url: string,
  id: string,
  label: string,
  noCache = false,
): Promise<LoadedReplay> {
  const fetchUrl = noCache ? `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}` : url;
  const resp = await fetch(fetchUrl, { cache: noCache ? 'no-store' : 'default' });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} loading ${url}`);
  }
  const buf = await resp.arrayBuffer();
  const text = await decompressMaybeGzip(buf);
  const parsed = parseBedwarsRecord(JSON.parse(text));
  return prepareLoadedReplay(parsed, id, label);
}

export async function loadReplayFromFile(file: File): Promise<LoadedReplay> {
  const buf = await file.arrayBuffer();
  const text = await decompressMaybeGzip(buf);
  const parsed = parseBedwarsRecord(JSON.parse(text));
  const cleanName = file.name.replace(/\.(json\.gz|json|gz)$/i, '');
  return prepareLoadedReplay(parsed, `file:${cleanName}`, cleanName);
}
