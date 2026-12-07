/**
 * Replay loader for `skysiege.v1` JSON / gzipped `.json.gz` files + live-stream polling support.
 */

import {
  MAP_SIZE,
  SEAT_TAGS,
  TEAM_NAMES,
  type BedSnapshot,
  type GoldPadSnapshot,
  type LoadedReplay,
  type MatchEvent,
  type PlayerSnapshot,
  type ReplayFrame,
  type SeatId,
  type SkySiegeReplayRecord,
  type TeamId,
  type TileKind,
  type TimelineMarker,
} from './types';

// Exact 90° symmetric coordinates matching packages/sky-siege/src/map-gen.ts
const CANONICAL_SPAWNS: readonly [number, number][] = [
  [4, 5],
  [5, 4],
  [24, 4],
  [25, 5],
  [25, 24],
  [24, 25],
  [5, 25],
  [4, 24],
];

const CANONICAL_BEDS: readonly [number, number][] = [
  [3, 3],
  [26, 3],
  [26, 26],
  [3, 26],
];

const CANONICAL_HOME_PADS: readonly [number, number][] = [
  [5, 5],
  [24, 5],
  [24, 24],
  [5, 24],
];

const CANONICAL_CENTER_PADS: readonly [number, number][] = [
  [14, 14],
  [15, 14],
  [15, 15],
  [14, 15],
];

export function formatModelName(raw: string, includePrefix = true): string {
  const trimmed = raw.trim();
  const has2x = /^2[×x]\s*/i.test(trimmed);
  const body = trimmed
    .replace(/^2[×x]\s*/i, '')
    .replace(/^(anthropic|openai|google|models)\//i, '')
    .trim();

  let friendly = body;
  const lower = body.toLowerCase();
  if (lower.includes('codex') && lower.includes('luna')) {
    friendly = 'Codex Luna';
  } else if (lower.includes('claude') && lower.includes('haiku')) {
    friendly = 'Claude Haiku';
  } else if (lower.includes('claude') && lower.includes('sonnet')) {
    friendly = 'Claude Sonnet';
  } else if (lower.includes('claude') && lower.includes('opus')) {
    friendly = 'Claude Opus';
  } else if (lower.includes('codex')) {
    friendly = body.replace(/^codex:/i, 'Codex ').trim();
  } else if (lower.includes('claude-code:')) {
    friendly = body.replace(/^claude-code:/i, '').trim();
  }

  if (includePrefix) {
    return has2x || friendly.startsWith('2×') ? `2× ${friendly.replace(/^2[×x]\s*/i, '')}` : `2× ${friendly}`;
  }
  return friendly;
}

function buildSyntheticBeatZeroFrame(record: SkySiegeReplayRecord): ReplayFrame {
  const f1 = record.frames[0];
  const maxHp = record.config?.maxHp || 3;
  const startingGold = record.config?.startingGold ?? 4;
  const padGoldCap = record.config?.padGoldCap || 6;

  const players: PlayerSnapshot[] = [];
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
      hp: maxHp,
      maxHp,
      status: 'alive',
      respawnTimer: 0,
      gold: startingGold,
      hasGoldSword: false,
      bombs: 0,
      stats: {
        kills: 0,
        finalKills: 0,
        voidKills: 0,
        deaths: 0,
        bedsBroken: 0,
        shieldsBroken: 0,
        goldCollected: 0,
        goldLooted: 0,
        goldShared: 0,
        blocksPlaced: 0,
        blocksBroken: 0,
        bombsUsed: 0,
        swordsBought: 0,
        shieldsBought: 0,
      },
    });
  }

  const beds: BedSnapshot[] = [0, 1, 2, 3].map((t) => {
    const team = t as TeamId;
    const b1 = f1?.beds[team];
    const pos = CANONICAL_BEDS[t]!;
    return {
      team,
      x: b1?.x ?? pos[0],
      z: b1?.z ?? pos[1],
      alive: true,
      shield: false,
      brokenAtBeat: null,
      brokenBySeat: null,
    };
  });

  const goldPads: GoldPadSnapshot[] =
    f1?.goldPads && f1.goldPads.length > 0
      ? f1.goldPads.map((g) => ({ ...g, gold: 0 }))
      : [
          ...CANONICAL_HOME_PADS.map((p, t) => ({
            id: `home_${t}`,
            kind: 'home' as const,
            team: t as TeamId,
            x: p[0],
            z: p[1],
            gold: 0,
            maxGold: padGoldCap,
          })),
          ...CANONICAL_CENTER_PADS.map((p, idx) => ({
            id: `center_${idx}`,
            kind: 'center' as const,
            team: null,
            x: p[0],
            z: p[1],
            gold: 0,
            maxGold: padGoldCap,
          })),
        ];

  return {
    beat: 0,
    actions: Array.from({ length: 8 }, () => ({ op: 'wait' as const })),
    tileDiffs: [],
    players,
    beds,
    goldPads,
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
    id: 'live-skysiege',
    label: 'LIVE · Sky Siege Arena',
    url: './replays/live-skysiege.json',
    livePoll: true,
  },
  {
    id: 'skysiege-8agents-codex-vs-claude',
    label: '8-Agent MCP: 4× Codex Luna vs 4× Claude Haiku',
    url: './replays/skysiege-8agents-codex-vs-claude.json',
    livePoll: false,
  },
  {
    id: 'demo-skysiege',
    label: 'Demo · 4-Team Sky Siege',
    url: './replays/demo-skysiege.json',
    livePoll: false,
  },
];

export function isBedDestroyedEvent(ev: MatchEvent): boolean {
  return ev.kind === 'bed_destroyed' || ev.kind === 'bed_broken';
}

export function isBedShieldBrokenEvent(ev: MatchEvent): boolean {
  return ev.kind === 'bed_shield_broken';
}

export function isBombEvent(ev: MatchEvent): boolean {
  return ev.kind === 'bomb_blast' || ev.kind === 'bomb';
}

export function isTileBreakEvent(ev: MatchEvent): boolean {
  return ev.kind === 'tile_break' || ev.kind === 'break_block';
}

export function isAttackHitEvent(ev: MatchEvent): boolean {
  return ev.kind === 'attack_hit' || ev.kind === 'attack';
}

export function isFinalKillEvent(ev: MatchEvent, frame?: ReplayFrame): boolean {
  if (ev.kind === 'final_kill') return true;
  if (ev.kind !== 'kill' && ev.kind !== 'void_kill') return false;
  if (ev.detail.toUpperCase().includes('FINAL KILL')) return true;
  if (frame && ev.targetSeat !== undefined) {
    const p = frame.players[ev.targetSeat];
    if (p && p.status === 'eliminated') return true;
  }
  return false;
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

export function parseSkySiegeRecord(raw: unknown): SkySiegeReplayRecord {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Replay payload is not a JSON object');
  }
  const rec = raw as Partial<SkySiegeReplayRecord>;
  if (rec.version !== 'skysiege.v1') {
    throw new Error(`Unsupported replay version: ${String(rec.version)} (expected skysiege.v1)`);
  }
  if (!Array.isArray(rec.initialTiles) || rec.initialTiles.length !== MAP_SIZE * MAP_SIZE) {
    throw new Error(`Invalid initialTiles length: ${rec.initialTiles?.length ?? 0}`);
  }
  if (!Array.isArray(rec.frames)) {
    throw new Error('Replay is missing frames array');
  }
  return rec as SkySiegeReplayRecord;
}

export function prepareLoadedReplay(
  record: SkySiegeReplayRecord,
  id: string,
  label: string,
): LoadedReplay {
  // Always ensure Beat 0 exists for the Intro Title Card & clean Beat 0 -> 1 fade
  const needsBeatZero = record.frames.length === 0 || record.frames[0]!.beat > 0;
  const normalizedFrames: ReplayFrame[] = needsBeatZero
    ? [buildSyntheticBeatZeroFrame(record), ...record.frames]
    : record.frames.slice();
  const normalizedRecord: SkySiegeReplayRecord = needsBeatZero
    ? { ...record, frames: normalizedFrames }
    : record;

  const tilesByFrame: TileKind[][] = [];
  const curTiles = normalizedRecord.initialTiles.slice() as TileKind[];

  const markers: TimelineMarker[] = [];
  const slowMoSet = new Set<number>();
  let bestActionBeat = Math.min(Math.max(0, normalizedFrames.length - 1), 8);
  let bestScore = -1;

  for (let i = 0; i < normalizedFrames.length; i++) {
    const frame = normalizedFrames[i]!;
    if (Array.isArray(frame.tileDiffs)) {
      for (const diff of frame.tileDiffs) {
        const idx = diff.z * MAP_SIZE + diff.x;
        if (idx >= 0 && idx < curTiles.length) {
          curTiles[idx] = diff.to;
        }
      }
    }
    tilesByFrame.push(curTiles.slice());

    if (frame.beat === 0) continue;

    let excitement = 0;
    let woolPlaced = 0;
    for (const d of frame.tileDiffs) {
      if (d.to.startsWith('wool_')) woolPlaced++;
    }
    excitement += woolPlaced * 0.45;

    for (const ev of frame.events) {
      if (isBedDestroyedEvent(ev)) {
        markers.push({
          frameIdx: i,
          beat: frame.beat,
          kind: 'bed',
          label: ev.detail,
          team: ev.targetTeam,
        });
        slowMoSet.add(i);
        excitement += 12;
      } else if (ev.kind === 'sudden_death') {
        markers.push({
          frameIdx: i,
          beat: frame.beat,
          kind: 'sudden_death',
          label: ev.detail,
        });
        slowMoSet.add(i);
        excitement += 10;
      } else if (isBombEvent(ev)) {
        markers.push({
          frameIdx: i,
          beat: frame.beat,
          kind: 'bomb',
          label: ev.detail,
          team: ev.actorSeat !== undefined ? (Math.floor(ev.actorSeat / 2) as TeamId) : undefined,
        });
        slowMoSet.add(i);
        excitement += 9;
      } else if (ev.kind === 'void_kill') {
        markers.push({
          frameIdx: i,
          beat: frame.beat,
          kind: 'void_kill',
          label: ev.detail,
          team: ev.targetTeam,
        });
        slowMoSet.add(i);
        excitement += isFinalKillEvent(ev, frame) ? 11 : 9;
      } else if (isFinalKillEvent(ev, frame)) {
        markers.push({
          frameIdx: i,
          beat: frame.beat,
          kind: 'final_kill',
          label: ev.detail,
          team: ev.targetTeam,
        });
        slowMoSet.add(i);
        excitement += 9;
      } else if (ev.kind === 'match_end') {
        slowMoSet.add(i);
      } else if (ev.kind === 'kill') {
        excitement += 6;
      } else if (isBedShieldBrokenEvent(ev)) {
        excitement += 6;
      } else if (isAttackHitEvent(ev)) {
        excitement += 3;
      } else if (isTileBreakEvent(ev)) {
        excitement += 4;
      } else if (ev.kind === 'give') {
        excitement += 2;
      }
    }

    const chatCount =
      frame.globalChat.length + frame.teamChat.reduce((acc, arr) => acc + arr.length, 0);
    excitement += Math.min(4, chatCount * 1.4);
    if (i >= 4 && i <= normalizedFrames.length - 3) {
      excitement += 2.5;
    }

    if (excitement > bestScore) {
      bestScore = excitement;
      bestActionBeat = i;
    }
  }

  const lastFrame = normalizedFrames[normalizedFrames.length - 1];
  const hasMatchEndEvent = Boolean(lastFrame?.events.some((e) => e.kind === 'match_end'));
  const isLive = Boolean(
    normalizedRecord.meta?.live === true ||
      (!normalizedRecord.finished && !normalizedRecord.finalResult && !hasMatchEndEvent),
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
  const parsed = parseSkySiegeRecord(JSON.parse(text));
  return prepareLoadedReplay(parsed, id, label);
}

export async function loadReplayFromFile(file: File): Promise<LoadedReplay> {
  const buf = await file.arrayBuffer();
  const text = await decompressMaybeGzip(buf);
  const parsed = parseSkySiegeRecord(JSON.parse(text));
  const cleanName = file.name.replace(/\.(json\.gz|json|gz)$/i, '');
  return prepareLoadedReplay(parsed, `file:${cleanName}`, cleanName);
}
