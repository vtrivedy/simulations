/**
 * Replay loader for bedwars.v1 JSON / gzipped .json.gz files + live-stream polling support.
 */

import {
  MAP_SIZE,
  TEAM_NAMES,
  type BedwarsReplayRecord,
  type LoadedReplay,
  type MatchEvent,
  type ReplayFrame,
  type TileKind,
  type TimelineMarker,
} from './types';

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
  const tilesByFrame: TileKind[][] = [];
  const curTiles = record.initialTiles.slice() as TileKind[];

  const markers: TimelineMarker[] = [];
  const slowMoSet = new Set<number>();
  let bestActionBeat = Math.min(Math.max(0, record.frames.length - 1), 12);
  let bestScore = -1;

  for (let i = 0; i < record.frames.length; i++) {
    const frame = record.frames[i]!;
    if (Array.isArray(frame.tileDiffs)) {
      for (const diff of frame.tileDiffs) {
        if (diff.idx >= 0 && diff.idx < curTiles.length) {
          curTiles[diff.idx] = diff.after;
        }
      }
    }
    tilesByFrame.push(curTiles.slice());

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
      } else if (ev.type === 'kill' || ev.type === 'void_kill') {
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
    if (i >= 4 && i <= record.frames.length - 3) {
      excitement += 2;
    }

    if (excitement > bestScore) {
      bestScore = excitement;
      bestActionBeat = i;
    }
  }

  const lastFrame = record.frames[record.frames.length - 1];
  const hasMatchEndEvent = Boolean(lastFrame?.events.some((e) => e.type === 'match_end'));
  const isLive = Boolean(
    record.meta?.live === true || (!record.finalResult && !hasMatchEndEvent),
  );

  const rawModels = record.meta?.teamModels;
  const teamModels: [string, string, string, string] = [
    rawModels?.[0] || TEAM_NAMES[0],
    rawModels?.[1] || TEAM_NAMES[1],
    rawModels?.[2] || TEAM_NAMES[2],
    rawModels?.[3] || TEAM_NAMES[3],
  ];

  return {
    id,
    label,
    record,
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
