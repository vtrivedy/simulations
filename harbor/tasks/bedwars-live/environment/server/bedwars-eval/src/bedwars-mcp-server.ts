#!/usr/bin/env node
/**
 * 4-Team Minecraft BedWars — Zero-Dependency Streamable HTTP MCP Server
 *
 * Supports two clean modes on Node 22+ with zero external dependencies:
 *   1. 8-Seat Barrier-Synchronized Autonomous Mode (`startBedwarsMcpServer`):
 *        - Red    (Team 0): POST /mcp/seat/0 (R0), POST /mcp/seat/1 (R1)
 *        - Blue   (Team 1): POST /mcp/seat/2 (B2), POST /mcp/seat/3 (B3)
 *        - Green  (Team 2): POST /mcp/seat/4 (G4), POST /mcp/seat/5 (G5)
 *        - Yellow (Team 3): POST /mcp/seat/6 (Y6), POST /mcp/seat/7 (Y7)
 *      Each seat is strictly isolated to its own 16-tile fog-of-war (`observeSeat`
 *      + `assertZeroLeakObservation`), private `chat_team` (teammate only), and
 *      public `chat_all` (all 4 teams diplomacy). Eliminated seats immediately receive
 *      `done: true` and are auto-filled with `wait` so they never stall the barrier.
 *
 *   2. Harbor 1.4 Single-Seat Episode Mode (`serve` / `finalize` CLI):
 *        - POST /mcp (controls Seat 0 `R0` on Red with scripted teammate `R1`
 *          against 3 scripted rival teams: Blue, Green, Yellow)
 *        - POST /finalize (Bearer-authenticated collector flush)
 *
 * Exposes ONLY 3 clean MCP tools to every autonomous player:
 *   - `bw_rules`
 *   - `bw_observe`
 *   - `bw_step`
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ARMOR_NAMES,
  BASELINE_ARCHETYPES,
  DEFAULT_CONFIG,
  DEFENSE_SPECS,
  INVENTORY_ITEMS,
  MAP_SIZE,
  MAX_DEFENSE_LAYERS,
  SEAT_COUNT,
  SEAT_TAGS,
  SHOP_CATALOG,
  SWORD_NAMES,
  TEAM_CODES,
  TEAM_COUNT,
  TEAM_NAMES,
  TEAM_UPGRADES,
  assertStateInvariants,
  assertZeroLeakObservation,
  cloneInventory,
  computeMatchTelemetry,
  computeStandings,
  computeStateHash,
  createBaselinePolicy,
  createMatchState,
  isPointVisibleToSeat,
  manhattan,
  observeSeat,
  stepBeat,
  teamOfSeat,
  teammateOfSeat,
  type BaselineArchetype,
  type BedwarsConfig,
  type BedwarsReplayRecord,
  type DefenseMaterial,
  type FinalResult,
  type Inventory,
  type InventoryItemId,
  type MatchEvent,
  type MatchState,
  type ReplayFrame,
  type SeatAction,
  type SeatId,
  type SeatObservation,
  type SeatPolicy,
  type ShopItemId,
  type TeamId,
  type TeamUpgradeId,
  type TileKind,
} from '../../bedwars-engine/src/index.ts';

const ANTHROPIC_RESULT_META = { 'anthropic/maxResultSizeChars': 500_000 };
const MAX_BODY_BYTES = 1_048_576;
const MAX_CHAT_CHARS = 140;

const DIAMOND_ISLANDS: readonly { name: string; x: number; z: number }[] = [
  { name: 'North', x: 21, z: 7 },
  { name: 'East', x: 34, z: 21 },
  { name: 'South', x: 20, z: 34 },
  { name: 'West', x: 7, z: 20 },
];

const EMERALD_PADS: readonly { x: number; z: number }[] = [
  { x: 19, z: 19 },
  { x: 22, z: 19 },
  { x: 22, z: 22 },
  { x: 19, z: 22 },
];

export interface BedwarsServerConfig {
  host: string;
  port: number;
  outputDir: string;
  seed: number;
  configOverrides?: Partial<BedwarsConfig>;
  teamModels: readonly [string, string, string, string];
  barrierTimeoutMs: number;
  quiet?: boolean;
}

export interface HarborEpisodeConfig {
  host: string;
  port: number;
  outputDir: string;
  seed: number;
  maxBeats: number;
  suddenDeathBeat: number;
  mateArchetype: BaselineArchetype;
  rivalArchetypes: readonly [BaselineArchetype, BaselineArchetype, BaselineArchetype];
  quiet?: boolean;
}

interface PendingSeatSubmission {
  beat: number;
  seatId: SeatId;
  action: SeatAction;
  rawInput: Record<string, unknown>;
  warnings: string[];
  resolve: (payload: string) => void;
  timer: NodeJS.Timeout;
}

interface RecordedBeatSummary {
  beat: number;
  actions: Record<string, SeatAction>;
  highlights: string[];
  globalChat: Array<{ tag: string; text: string }>;
  bedsAlive: [boolean, boolean, boolean, boolean];
  aliveCounts: [number, number, number, number];
  stateHash: string;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
}

function appendJsonl(filePath: string, entry: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  appendFileSync(filePath, JSON.stringify(entry) + '\n', 'utf8');
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        rejectBody(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectBody);
  });
}

function formatInvCompact(inv: Inventory): string {
  const parts: string[] = [];
  if (inv.iron > 0) parts.push(`iron:${inv.iron}`);
  if (inv.gold > 0) parts.push(`gold:${inv.gold}`);
  if (inv.diamond > 0) parts.push(`dia:${inv.diamond}`);
  if (inv.emerald > 0) parts.push(`em:${inv.emerald}`);
  if (inv.wool > 0) parts.push(`wool:${inv.wool}`);
  if (inv.endstone > 0) parts.push(`end:${inv.endstone}`);
  if (inv.obsidian > 0) parts.push(`obs:${inv.obsidian}`);
  if (inv.tnt > 0) parts.push(`tnt:${inv.tnt}`);
  if (inv.pearl > 0) parts.push(`pearl:${inv.pearl}`);
  if (inv.gapple > 0) parts.push(`gapple:${inv.gapple}`);
  return parts.length > 0 ? parts.join(' ') : 'empty';
}

function isSeatPermanentlyEliminated(state: MatchState, seatId: SeatId): boolean {
  const p = state.players[seatId];
  return p.status === 'eliminated' || (p.status !== 'alive' && !state.beds[p.team].alive);
}

function sanitizeChatMessage(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  // Strip any stray `antml:` trailer, unmatched trailing quote, and control newlines
  const cleaned = raw
    .split(/["']?\s*antml:/i)[0]!
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .replace(/^"+|"+$/g, '')
    .trim()
    .slice(0, MAX_CHAT_CHARS);
  return cleaned.length > 0 ? cleaned : undefined;
}

// ============================================================================
// Forgiving Argument Parser for `bw_step`
// ============================================================================

const SHOP_ITEM_ALIASES: Readonly<Record<string, ShopItemId>> = {
  wool: 'wool',
  blocks: 'wool',
  endstone: 'endstone',
  end_stone: 'endstone',
  end: 'endstone',
  obsidian: 'obsidian',
  obs: 'obsidian',
  stone_sword: 'stone_sword',
  stonesword: 'stone_sword',
  iron_sword: 'iron_sword',
  ironsword: 'iron_sword',
  diamond_sword: 'diamond_sword',
  diamondsword: 'diamond_sword',
  dia_sword: 'diamond_sword',
  chain_armor: 'chain_armor',
  chainarmor: 'chain_armor',
  chainmail: 'chain_armor',
  chainmail_armor: 'chain_armor',
  chain: 'chain_armor',
  iron_armor: 'iron_armor',
  ironarmor: 'iron_armor',
  diamond_armor: 'diamond_armor',
  diamondarmor: 'diamond_armor',
  dia_armor: 'diamond_armor',
  pickaxe: 'pickaxe',
  pick: 'pickaxe',
  iron_pickaxe: 'pickaxe',
  wood_pickaxe: 'pickaxe',
  tnt: 'tnt',
  pearl: 'pearl',
  ender_pearl: 'pearl',
  enderpearl: 'pearl',
  gapple: 'gapple',
  golden_apple: 'gapple',
  goldenapple: 'gapple',
  apple: 'gapple',
};

const INVENTORY_ITEM_ALIASES: Readonly<Record<string, InventoryItemId>> = {
  iron: 'iron',
  gold: 'gold',
  diamond: 'diamond',
  diamonds: 'diamond',
  dia: 'diamond',
  emerald: 'emerald',
  emeralds: 'emerald',
  em: 'emerald',
  wool: 'wool',
  endstone: 'endstone',
  end_stone: 'endstone',
  end: 'endstone',
  obsidian: 'obsidian',
  obs: 'obsidian',
  tnt: 'tnt',
  pearl: 'pearl',
  ender_pearl: 'pearl',
  enderpearl: 'pearl',
  gapple: 'gapple',
  golden_apple: 'gapple',
  apple: 'gapple',
};

const UPGRADE_ALIASES: Readonly<Record<string, TeamUpgradeId>> = {
  sharpness: 'sharpness',
  sharp: 'sharpness',
  sharpened_swords: 'sharpness',
  protection: 'protection',
  prot: 'protection',
  reinforced_armor: 'protection',
  forge: 'forge',
  iron_forge: 'forge',
  gen: 'forge',
  generator: 'forge',
};

const DEFENSE_ALIASES: Readonly<Record<string, DefenseMaterial>> = {
  wool: 'wool',
  endstone: 'endstone',
  end_stone: 'endstone',
  end: 'endstone',
  obsidian: 'obsidian',
  obs: 'obsidian',
};

function normalizeKey(raw: unknown): string {
  return String(raw ?? '')
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, '_');
}

function parseCoord(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.round(raw);
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw.trim());
    if (Number.isFinite(n)) return Math.round(n);
  }
  return NaN;
}

function parseSeatTarget(raw: unknown): SeatId | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < SEAT_COUNT) {
    return raw as SeatId;
  }
  if (typeof raw === 'string') {
    const s = raw.trim().toUpperCase();
    const tagIdx = SEAT_TAGS.indexOf(s);
    if (tagIdx >= 0) return tagIdx as SeatId;
    const m = /^[RBGY]?(\d+)$/.exec(s);
    if (m) {
      const id = parseInt(m[1]!, 10);
      if (id >= 0 && id < SEAT_COUNT) return id as SeatId;
    }
  }
  return null;
}

export function parseBedwarsStepArgs(
  args: Record<string, unknown>,
  obs: SeatObservation,
  seatId: SeatId,
): { action: SeatAction; warnings: string[] } {
  const warnings: string[] = [];
  const src = (
    args.action && typeof args.action === 'object'
      ? args.action
      : args.order && typeof args.order === 'object'
        ? args.order
        : args
  ) as Record<string, unknown>;

  const chatTeam = sanitizeChatMessage(
    args.chat_team ?? args.chatTeam ?? args.team_chat ?? args.radio ?? src.chat_team ?? src.chatTeam,
  );
  const chatAll = sanitizeChatMessage(
    args.chat_all ?? args.chatAll ?? args.global_chat ?? args.chat ?? src.chat_all ?? src.chatAll,
  );
  const chatFields = {
    ...(chatTeam ? { chatTeam } : {}),
    ...(chatAll ? { chatAll } : {}),
  };

  const rawOp = normalizeKey(src.op ?? src.type ?? src.action ?? 'wait');
  const x = parseCoord(src.x);
  const z = parseCoord(src.z);
  const clampCoord = (v: number) => Math.max(0, Math.min(MAP_SIZE - 1, v));

  switch (rawOp) {
    case 'move':
    case 'go':
    case 'walk':
    case 'run': {
      if (Number.isFinite(x) && Number.isFinite(z)) {
        return { action: { type: 'move', x: clampCoord(x), z: clampCoord(z), ...chatFields }, warnings };
      }
      warnings.push('move requires integer x and z -> wait');
      return { action: { type: 'wait', ...chatFields }, warnings };
    }

    case 'bridge':
    case 'place':
    case 'build': {
      if (Number.isFinite(x) && Number.isFinite(z)) {
        return { action: { type: 'bridge', x: clampCoord(x), z: clampCoord(z), ...chatFields }, warnings };
      }
      warnings.push('bridge requires integer x and z -> wait');
      return { action: { type: 'wait', ...chatFields }, warnings };
    }

    case 'break':
    case 'mine':
    case 'dig':
    case 'break_wool':
    case 'break_block': {
      if (Number.isFinite(x) && Number.isFinite(z)) {
        return { action: { type: 'break', x: clampCoord(x), z: clampCoord(z), ...chatFields }, warnings };
      }
      warnings.push('break requires integer x and z of adjacent wool tile -> wait');
      return { action: { type: 'wait', ...chatFields }, warnings };
    }

    case 'break_bed':
    case 'destroy_bed':
    case 'bed':
    case 'mine_bed': {
      return { action: { type: 'break_bed', ...chatFields }, warnings };
    }

    case 'attack':
    case 'hit':
    case 'fight':
    case 'strike': {
      const rawTarget = src.target ?? src.targetId ?? src.enemy ?? src.seat ?? src.item;
      const targetStr = normalizeKey(rawTarget);
      if (targetStr === 'bed' || targetStr.endsWith('_bed')) {
        return { action: { type: 'attack', target: 'bed', ...chatFields }, warnings };
      }
      const parsedSeat = parseSeatTarget(rawTarget);
      if (parsedSeat !== null) {
        return { action: { type: 'attack', target: parsedSeat, ...chatFields }, warnings };
      }
      // Forgiving fallback: if target omitted, pick nearest visible enemy or nearby alive enemy bed
      if (obs.visibleEnemies.length > 0) {
        const nearest = obs.visibleEnemies[0]!;
        warnings.push(`attack target missing -> targeting nearest visible enemy ${nearest.tag} (${nearest.seatId})`);
        return { action: { type: 'attack', target: nearest.seatId, ...chatFields }, warnings };
      }
      const nearBed = obs.beds.find(
        (b) => b.team !== obs.self.team && b.alive && manhattan(obs.self.x, obs.self.z, b.x, b.z) <= 4,
      );
      if (nearBed) {
        return { action: { type: 'attack', target: 'bed', ...chatFields }, warnings };
      }
      warnings.push(`attack requires target (enemy seatId/tag like "B2" or "bed") -> wait`);
      return { action: { type: 'wait', ...chatFields }, warnings };
    }

    case 'buy':
    case 'shop':
    case 'purchase': {
      const itemKey = normalizeKey(src.item ?? src.target ?? src.upgrade);
      const shopItem = SHOP_ITEM_ALIASES[itemKey];
      if (!shopItem) {
        warnings.push(
          `Unknown shop item "${String(src.item ?? '')}". Valid: ${Object.keys(SHOP_CATALOG).join(', ')} -> wait`,
        );
        return { action: { type: 'wait', ...chatFields }, warnings };
      }
      const rawCount = src.amount ?? src.count ?? src.qty;
      const parsedCount = parseCoord(rawCount);
      const count = Number.isFinite(parsedCount) && parsedCount >= 1 ? Math.min(4, parsedCount) : undefined;
      return {
        action: { type: 'buy', item: shopItem, ...(count !== undefined ? { count } : {}), ...chatFields },
        warnings,
      };
    }

    case 'upgrade':
    case 'team_upgrade': {
      const upKey = normalizeKey(src.upgrade ?? src.item ?? src.target);
      const upgradeId = UPGRADE_ALIASES[upKey];
      if (!upgradeId) {
        warnings.push(`Unknown upgrade "${String(src.item ?? src.upgrade ?? '')}". Valid: sharpness, protection, forge -> wait`);
        return { action: { type: 'wait', ...chatFields }, warnings };
      }
      return { action: { type: 'upgrade', upgrade: upgradeId, ...chatFields }, warnings };
    }

    case 'fortify':
    case 'defend':
    case 'defend_bed':
    case 'cover_bed': {
      const matKey = normalizeKey(src.material ?? src.item ?? src.target ?? 'wool');
      const material = DEFENSE_ALIASES[matKey];
      if (!material) {
        warnings.push(`Unknown fortify material "${matKey}". Valid: wool, endstone, obsidian -> wait`);
        return { action: { type: 'wait', ...chatFields }, warnings };
      }
      return { action: { type: 'fortify', material, ...chatFields }, warnings };
    }

    case 'tnt':
    case 'bomb':
    case 'explode': {
      if (Number.isFinite(x) && Number.isFinite(z)) {
        return { action: { type: 'tnt', x: clampCoord(x), z: clampCoord(z), ...chatFields }, warnings };
      }
      return { action: { type: 'tnt', ...chatFields }, warnings };
    }

    case 'pearl':
    case 'ender_pearl':
    case 'tp':
    case 'teleport': {
      if (Number.isFinite(x) && Number.isFinite(z)) {
        return { action: { type: 'pearl', x: clampCoord(x), z: clampCoord(z), ...chatFields }, warnings };
      }
      warnings.push('pearl requires target walkable coordinates x and z (dist <= 14) -> wait');
      return { action: { type: 'wait', ...chatFields }, warnings };
    }

    case 'heal':
    case 'gapple':
    case 'eat':
    case 'apple': {
      return { action: { type: 'heal', ...chatFields }, warnings };
    }

    case 'give':
    case 'deposit':
    case 'share':
    case 'drop': {
      const itemKey = normalizeKey(src.item);
      const invItem = INVENTORY_ITEM_ALIASES[itemKey];
      if (!invItem) {
        warnings.push(`give requires valid item (${INVENTORY_ITEMS.join(', ')}) -> wait`);
        return { action: { type: 'wait', ...chatFields }, warnings };
      }
      const rawTarget = src.target ?? (rawOp === 'deposit' ? 'chest' : undefined);
      const tNorm = normalizeKey(rawTarget);
      let target: SeatId | 'chest';
      if (tNorm === 'chest' || tNorm === 'team_chest' || tNorm === 'bank' || rawOp === 'deposit') {
        target = 'chest';
      } else if (tNorm === 'teammate' || tNorm === 'mate' || tNorm === 'ally' || tNorm === '') {
        target = teammateOfSeat(seatId);
      } else {
        const sid = parseSeatTarget(rawTarget);
        target = sid !== null ? sid : teammateOfSeat(seatId);
      }
      const parsedAmt = parseCoord(src.amount ?? src.count ?? src.qty);
      const amount = Number.isFinite(parsedAmt) && parsedAmt > 0 ? parsedAmt : Math.max(1, obs.self.inv[invItem]);
      return { action: { type: 'give', target, item: invItem, amount, ...chatFields }, warnings };
    }

    case 'withdraw':
    case 'take':
    case 'get': {
      const itemKey = normalizeKey(src.item);
      const invItem = INVENTORY_ITEM_ALIASES[itemKey];
      if (!invItem) {
        warnings.push(`withdraw requires valid item (${INVENTORY_ITEMS.join(', ')}) -> wait`);
        return { action: { type: 'wait', ...chatFields }, warnings };
      }
      const parsedAmt = parseCoord(src.amount ?? src.count ?? src.qty);
      const amount = Number.isFinite(parsedAmt) && parsedAmt > 0 ? parsedAmt : Math.max(1, obs.ownChest.inv[invItem]);
      return { action: { type: 'withdraw', item: invItem, amount, ...chatFields }, warnings };
    }

    case 'wait':
    case 'hold':
    case 'idle':
    case 'pass':
    case 'noop': {
      return { action: { type: 'wait', ...chatFields }, warnings };
    }

    default: {
      warnings.push(`Unknown op "${rawOp}" -> wait`);
      return { action: { type: 'wait', ...chatFields }, warnings };
    }
  }
}

// ============================================================================
// Rules & Crisp 42x42 ASCII Voxel Observation Formatting
// ============================================================================

export function buildBedwarsRulesText(state: MatchState, seatId: SeatId): string {
  const team = teamOfSeat(seatId);
  const mateId = teammateOfSeat(seatId);
  const myTag = SEAT_TAGS[seatId];
  const mateTag = SEAT_TAGS[mateId];
  const myIsland = state.islands[team];
  const cfg = state.config;

  const cwDia = DIAMOND_ISLANDS[team]!;
  const ccwDia = DIAMOND_ISLANDS[(team + 3) % 4]!;
  const bedCoords = state.beds
    .map((b) => `${TEAM_NAMES[b.team]}(${TEAM_CODES[b.team]}):(${b.x},${b.z})`)
    .join(', ');

  return [
    `# 4-Team Minecraft BedWars (4×2 Autonomous) — Rules for ${myTag} (${TEAM_NAMES[team]})`,
    '',
    `You are **${myTag} (Seat ${seatId})** on **Team ${TEAM_NAMES[team]}**. Your teammate is **${mateTag} (Seat ${mateId})**.`,
    `Win by being the **LAST TEAM STANDING** (destroy enemy Beds so they cannot respawn, then eliminate survivors! Max ${cfg.maxBeats} beats; **SUDDEN DEATH at Beat ${cfg.suddenDeathBeat}** destroys ALL remaining beds!).`,
    '',
    '## Arena Landmarks (42×42 floating sky grid, exact 90° symmetry)',
    `- **Your Home Island (${TEAM_NAMES[team]}):** x=${myIsland.minX}..${myIsland.maxX}, z=${myIsland.minZ}..${myIsland.maxZ} | Bed (${myIsland.bed.x},${myIsland.bed.z}) | Home Gen (${myIsland.gen.x},${myIsland.gen.z}) | Team Chest (${myIsland.chest.x},${myIsland.chest.z}) | Shop (${myIsland.shop.x},${myIsland.shop.z}).`,
    `- **All 4 Beds:** ${bedCoords}.`,
    `- **Your 2 Adjacent Diamond Islands:** ${cwDia.name} (${cwDia.x},${cwDia.z}) & ${ccwDia.name} (${ccwDia.x},${ccwDia.z}) (+1 dia / ${cfg.diamondInterval}b, cap ${cfg.diamondCap}).`,
    `- **Center Emerald Island:** x=17..24, z=17..24 | 4 Emerald Pads at ${EMERALD_PADS.map((p) => `(${p.x},${p.z})`).join(', ')} (+1 em / ${cfg.emeraldInterval}b, cap ${cfg.emeraldCap}).`,
    `- **Generators:** Auto-collected when standing within Manhattan dist <= ${cfg.genCollectRange}. Home Gen gives +${cfg.homeIronPerBeat} iron/beat (+${cfg.homeIronForgePerBeat} w/ Forge) & +1 gold every ${cfg.homeGoldInterval}b (every beat w/ Forge).`,
    '',
    '## Shop Prices (`op: "buy"`, must be on your Home Island; `amount` 1..4 for stackables)',
    '- **Blocks:** `wool` (4 iron -> 16 wool), `endstone` (24 iron -> 4), `obsidian` (4 emerald -> 4)',
    '- **Swords (reset to wood=4 dmg on death):** `stone_sword` (10 iron, 6 dmg), `iron_sword` (7 gold, 8 dmg), `diamond_sword` (4 emerald, 10 dmg)',
    '- **Armor (PERMANENT — kept on death!):** `chain_armor` (24 iron, -1 dmg), `iron_armor` (12 gold, -2 dmg), `diamond_armor` (6 emerald, -3 dmg)',
    '- **Tools & Specials:** `pickaxe` (10 iron, PERMANENT, 2 dmg/hit vs bed defenses), `tnt` (4 gold -> 1), `pearl` (4 emerald -> 1), `gapple` (3 gold -> 1, +8 HP)',
    '',
    '## Team Upgrades (`op: "upgrade"`, on Home Island with Diamonds — permanent for both teammates)',
    `- \`sharpness\` (${TEAM_UPGRADES.sharpness.costDiamonds} dia): ${TEAM_UPGRADES.sharpness.description}`,
    `- \`protection\` (${TEAM_UPGRADES.protection.costDiamonds} dia): ${TEAM_UPGRADES.protection.description}`,
    `- \`forge\` (${TEAM_UPGRADES.forge.costDiamonds} dia): ${TEAM_UPGRADES.forge.description}`,
    '',
    `## Bed Defense Layers (\`op: "fortify"\`, on Home Island, max ${MAX_DEFENSE_LAYERS} layers, outer broken first)`,
    `- \`wool\` (${DEFENSE_SPECS.wool.itemCost} wool -> ${DEFENSE_SPECS.wool.maxHp} HP) | \`endstone\` (${DEFENSE_SPECS.endstone.itemCost} endstone -> ${DEFENSE_SPECS.endstone.maxHp} HP) | \`obsidian\` (${DEFENSE_SPECS.obsidian.itemCost} obsidian -> ${DEFENSE_SPECS.obsidian.maxHp} HP)`,
    '',
    '## Combat, TNT, Pearls & Void Knockback (`bw_step` verbs)',
    `- \`move\` (x, z): Move up to ${cfg.moveRange} walkable tiles toward (x, z).`,
    `- \`bridge\` (x, z): Move up to ${cfg.moveRange} tiles, placing 1 wool per void tile crossed.`,
    '- `break` (x, z): Destroy an adjacent wool bridge tile (dist <= 2, not under own feet) -> **INSTANT VOID KILL** on anyone standing on it!',
    `- \`attack\` (target: enemy seatId/tag e.g. "B2" or "bed"): Gap-close up to ${cfg.attackCloseRange} tiles & strike enemy within dist <= ${cfg.meleeRange}. **Bridge Knockback:** Enemies on wool bridges knocked to <= ${cfg.bridgeKnockbackHpThreshold} HP fall into the void!`,
    `- \`break_bed\`: Gap-close & strike nearest enemy bed within dist <= ${cfg.bedBreakRange} (1 dmg/beat, 2 w/ pickaxe; exposed bed breaks instantly!).`,
    `- \`tnt\` (optional x, z within dist <= ${cfg.tntRange}): Blasts ALL wool layers off enemy beds (or 4 dmg endstone / 3 dmg obsidian / destroys exposed bed) + 6 splash dmg to enemies!`,
    `- \`pearl\` (x, z within dist <= ${cfg.pearlRange}): Teleport onto any visible/static walkable tile!`,
    `- \`heal\`: Eat Golden Apple (+${cfg.healAmount} HP, max ${cfg.maxHp}).`,
    '- `give` (target: teammate tag or `"chest"`, item, amount) & `withdraw` (item, amount): Share resources with teammate (dist <= 4 or both at home) or Team Chest!',
    '- `wait`: Hold position (useful while collecting gen or respawning).',
    '',
    '## Comms & 4-Team Diplomacy (optional on EVERY `bw_step`!)',
    '- `chat_team` (<= 140 chars): **PRIVATE** — seen ONLY by your teammate ' + mateTag + '. Coordinate rush targets, chest drops, defense, upgrades!',
    '- `chat_all` (<= 140 chars): **PUBLIC 4-TEAM DIPLOMACY** — seen by ALL 8 players! Propose temporary truces, warn rivals about who holds Center Emeralds, bluff, or rally a 2v1 against the leader!',
    '',
    `## Respawns & Sudden Death`,
    `- Die with Bed ALIVE -> lose inventory & sword (keep armor & pickaxe), respawn at home in ${cfg.respawnBeats} beats.`,
    `- Die with Bed BROKEN -> **PERMANENTLY ELIMINATED** (your next response returns \`done: true\` so you can stop).`,
    `- **Beat ${cfg.suddenDeathBeat} SUDDEN DEATH:** All remaining beds shatter!`,
  ].join('\n');
}

function renderRuledAsciiMap(asciiMap: string): string {
  const rows = asciiMap.split('\n');
  const tens =
    '    ' +
    Array.from({ length: MAP_SIZE }, (_, x) => (x % 10 === 0 ? String(Math.floor(x / 10)) : ' ')).join('');
  const ones = '    ' + Array.from({ length: MAP_SIZE }, (_, x) => String(x % 10)).join('');
  const lines = [tens, ones];
  for (let z = 0; z < rows.length; z++) {
    const label = String(z).padStart(2, ' ');
    lines.push(`${label} |${rows[z]!}| ${label}`);
  }
  lines.push(
    'Legend: @ YOU | + teammate | 0..7 visible enemy seatId | # island | R/B/G/Y alive bed | I home gen | C chest | S shop | q/D diamond island/pad | =/O/E center emerald island/trim/pad | w wool bridge | . visible void | (space) fog',
  );
  return lines.join('\n');
}

function filterEventsForSeatZeroLeak(
  state: MatchState,
  seatId: SeatId,
  beatEvents: readonly MatchEvent[],
): string[] {
  const myTeam = teamOfSeat(seatId);
  const out: string[] = [];
  for (const ev of beatEvents) {
    if (ev.type === 'gen_collect' && ev.seatId !== seatId) continue;
    if (ev.type === 'move' && ev.seatId !== seatId) continue;
    if (ev.type === 'bridge' && ev.seatId !== seatId) continue;

    const isPublic = ev.publicAnnouncement === true;
    const isSelf = ev.seatId === seatId || ev.targetSeatId === seatId;
    const isOwnTeamShared =
      ev.team === myTeam &&
      (ev.type === 'buy' ||
        ev.type === 'upgrade' ||
        ev.type === 'fortify' ||
        ev.type === 'give' ||
        ev.type === 'withdraw' ||
        ev.type === 'respawn' ||
        ev.type === 'heal' ||
        ev.type === 'tnt' ||
        ev.type === 'pearl' ||
        ev.type === 'bed_damage');
    const isVisiblePos =
      ev.x !== undefined &&
      ev.z !== undefined &&
      isPointVisibleToSeat(state, seatId, ev.x, ev.z) &&
      (ev.type === 'tnt' || ev.type === 'pearl' || ev.type === 'break_block' || ev.type === 'bed_damage');

    if (isPublic || isSelf || isOwnTeamShared || isVisiblePos) {
      out.push(ev.detail);
    }
  }
  return out;
}

export function buildSeatObservationText(
  state: MatchState,
  seatId: SeatId,
  lastBeatEvents: readonly MatchEvent[],
  doneForSeat: boolean,
  eliminatedEarly: boolean,
  warnings: readonly string[] = [],
): string {
  const obs = observeSeat(state, seatId);
  assertZeroLeakObservation(state, seatId, obs);

  const self = obs.self;
  const mate = obs.teammate;
  const lines: string[] = [];

  if (state.finished && state.finalResult) {
    const winName =
      state.finalResult.winnerTeam !== null ? TEAM_NAMES[state.finalResult.winnerTeam] : 'Draw';
    lines.push(
      `=== MATCH OVER (Beat ${obs.beat}/${obs.maxBeats}) — ${winName} WINS! (${state.finalResult.reason}) ===`,
    );
    lines.push('done: true — Match complete! You may stop now.');
    const standingLine = state.finalResult.standings
      .map(
        (st, idx) =>
          `#${idx + 1} ${st.name}: alive=${st.alivePlayers} bed=${st.bedAlive ? 'YES' : 'NO'} bedsBroken=${st.bedsBroken} finalK=${st.finalKills} K=${st.kills}`,
      )
      .join(' | ');
    lines.push(`STANDINGS: ${standingLine}`);
  } else if (eliminatedEarly || doneForSeat) {
    lines.push(
      `=== ELIMINATED (Beat ${obs.beat}/${obs.maxBeats}) | ${self.tag} (${self.teamName}) ===`,
    );
    lines.push('done: true — YOU HAVE BEEN ELIMINATED — match continues without you, you may stop now!');
  } else {
    const sdTag = obs.suddenDeathTriggered
      ? `SUDDEN DEATH ACTIVE (ALL BEDS BROKEN — PERMADEATH! Keep fighting until 1 team remains or Beat ${obs.maxBeats})`
      : `Sudden Death @ Beat ${obs.suddenDeathBeat} (breaks all beds; match continues to Beat ${obs.maxBeats})`;
    lines.push(
      `=== BEDWARS BEAT ${obs.beat}/${obs.maxBeats} (${sdTag}) | YOU ARE ${self.tag} (Seat ${self.seatId}, ${self.teamName}) ===`,
    );
  }

  // Self HUD
  const statusDetail =
    self.status === 'alive'
      ? `ALIVE @ (${self.x},${self.z})${self.onHomeIsland ? ' [ON HOME ISLAND — SHOP/UPGRADE/FORTIFY/CHEST READY]' : ''}`
      : self.status === 'respawning'
        ? `RESPAWNING (${self.respawnTimer}b left; wait or chat while respawning)`
        : 'ELIMINATED';
  lines.push(
    `YOU (${self.tag}): ${statusDetail} | HP=${self.hp}/${self.maxHp} | sw=${SWORD_NAMES[self.swordTier]} ar=${ARMOR_NAMES[self.armorTier]}${self.hasPickaxe ? ' pickaxe' : ''}`,
    `INV: ${formatInvCompact(self.inv)}`,
    `MATE ${mate.tag} (Seat ${mate.seatId}): ${mate.status}${mate.respawnTimer > 0 ? `(${mate.respawnTimer}b)` : ''} @ (${mate.x},${mate.z}) | HP=${mate.hp}/${mate.maxHp} | sw=${SWORD_NAMES[mate.swordTier]} ar=${ARMOR_NAMES[mate.armorTier]}${mate.hasPickaxe ? ' pick' : ''} | inv=[${formatInvCompact(mate.inv)}]`,
  );

  const upList =
    [
      obs.ownUpgrades.sharpness ? 'sharpness' : null,
      obs.ownUpgrades.protection ? 'protection' : null,
      obs.ownUpgrades.forge ? 'forge' : null,
    ]
      .filter(Boolean)
      .join(',') || 'none';
  lines.push(
    `HOME: Gen@(${obs.ownHomeGen.x},${obs.ownHomeGen.z}) [iron:${obs.ownHomeGen.iron} gold:${obs.ownHomeGen.gold}] | Chest@(${obs.ownChest.x},${obs.ownChest.z}) [${formatInvCompact(obs.ownChest.inv)}] | Upgrades=[${upList}]`,
  );

  // Crisp tactical cues to eliminate wasted `cannot afford` / out-of-range bed turns
  if (self.status === 'alive' && self.onHomeIsland) {
    const canBuy: string[] = [];
    for (const [itemId, spec] of Object.entries(SHOP_CATALOG)) {
      if (self.inv[spec.currency] < spec.cost) continue;
      if (itemId === 'pickaxe' && self.hasPickaxe) continue;
      if (itemId === 'stone_sword' && self.swordTier >= 1) continue;
      if (itemId === 'iron_sword' && self.swordTier >= 2) continue;
      if (itemId === 'diamond_sword' && self.swordTier >= 3) continue;
      if (itemId === 'chain_armor' && self.armorTier >= 1) continue;
      if (itemId === 'iron_armor' && self.armorTier >= 2) continue;
      if (itemId === 'diamond_armor' && self.armorTier >= 3) continue;
      canBuy.push(`${itemId}(${spec.cost}${spec.currency[0]})`);
    }
    const canUpgrade: string[] = [];
    for (const [upId, spec] of Object.entries(TEAM_UPGRADES)) {
      if (!obs.ownUpgrades[upId as keyof typeof obs.ownUpgrades] && self.inv.diamond >= spec.costDiamonds) {
        canUpgrade.push(`${upId}(${spec.costDiamonds}d)`);
      }
    }
    if (canBuy.length > 0 || canUpgrade.length > 0) {
      lines.push(
        `AFFORDABLE NOW: ${canBuy.length > 0 ? `buy=[${canBuy.join(', ')}]` : ''}${canBuy.length > 0 && canUpgrade.length > 0 ? ' | ' : ''}${canUpgrade.length > 0 ? `upgrade=[${canUpgrade.join(', ')}]` : ''}`,
      );
    }
  }
  if (self.status === 'alive') {
    const nearEnemyBeds = obs.beds
      .filter((b) => b.team !== self.team && b.alive)
      .map((b) => ({ b, d: manhattan(self.x, self.z, b.x, b.z) }))
      .filter((x) => x.d <= 10)
      .sort((a, b) => a.d - b.d);
    if (nearEnemyBeds.length > 0) {
      const cue = nearEnemyBeds
        .map(({ b, d }) => `${b.name} Bed@(${b.x},${b.z}) d=${d}${d <= 4 ? ' -> CALL break_bed OR tnt NOW!' : ''}`)
        .join(' ; ');
      lines.push(`NEARBY ENEMY BED: ${cue}`);
    }
  }

  // All 4 Team Bed Statuses
  const bedLines = obs.beds.map((b) => {
    const code = TEAM_CODES[b.team];
    const tag = b.team === self.team ? `${b.name}(YOU)` : b.name;
    const status = b.alive ? 'ALIVE' : 'BROKEN';
    const def =
      b.alive && b.defenseLayers !== null
        ? b.defenseLayers.length > 0
          ? ` layers=[${b.defenseLayers.map((l) => `${l.kind}:${l.hp}`).join(',')}]`
          : ' layers=[EXPOSED!]'
        : b.alive
          ? ' layers=[fog]'
          : '';
    return `${code} ${tag}@(${b.x},${b.z}): ${status} (${obs.teamAliveCounts[b.team]}/2 active)${def}`;
  });
  lines.push(`BEDS: ${bedLines.join(' | ')}`);

  // Visible non-home generators (Diamond/Emerald/visible enemy home)
  const fieldGens = obs.visibleGenerators.filter((g) => !(g.kind === 'home' && g.team === self.team));
  if (fieldGens.length > 0) {
    const genStr = fieldGens
      .map((g) => {
        const stock = [
          g.diamond > 0 ? `dia:${g.diamond}` : null,
          g.emerald > 0 ? `em:${g.emerald}` : null,
          g.iron > 0 ? `iron:${g.iron}` : null,
          g.gold > 0 ? `gold:${g.gold}` : null,
        ]
          .filter(Boolean)
          .join(' ') || 'empty';
        return `${g.id}@(${g.x},${g.z}) d=${g.dist} [${stock}]`;
      })
      .join(' ; ');
    lines.push(`VISIBLE GENS: ${genStr}`);
  }

  // Visible enemies with exact distances & tactical cues
  const woolSet = new Set(obs.visibleWoolTiles.map((w) => `${w.x},${w.z}`));
  lines.push('', `## Visible Enemies (radius <= ${obs.visionRadius}, count=${obs.visibleEnemies.length})`);
  if (obs.visibleEnemies.length === 0) {
    lines.push('- None within your 16-tile vision.');
  } else {
    for (const e of obs.visibleEnemies) {
      const cues: string[] = [];
      if (e.dist <= 2) cues.push('IN MELEE RANGE');
      else if (e.dist <= 4) cues.push('GAP-CLOSE ATTACKABLE');
      if (woolSet.has(`${e.x},${e.z}`)) {
        cues.push(e.dist <= 2 ? 'ON WOOL BRIDGE — BREAK UNDER THEM FOR VOID KILL!' : 'on wool bridge');
      }
      lines.push(
        `- ${e.tag} (seat=${e.seatId}, ${TEAM_NAMES[e.team]}): (${e.x},${e.z}) dist=${e.dist} hp=${e.hp}/${e.maxHp} sw=${SWORD_NAMES[e.swordTier]} ar=${ARMOR_NAMES[e.armorTier]}${e.hasPickaxe ? ' pick' : ''}${cues.length > 0 ? ` [${cues.join(' | ')}]` : ''}`,
      );
    }
  }

  // Last-beat zero-leak filtered events
  const visibleEvents = filterEventsForSeatZeroLeak(state, seatId, lastBeatEvents);
  if (visibleEvents.length > 0) {
    lines.push('', '## Events Last Beat');
    for (const ev of visibleEvents) lines.push(`- ${ev}`);
  } else if (obs.recentAnnouncements.length > 0) {
    lines.push('', '## Recent Match Announcements');
    for (const ann of obs.recentAnnouncements.slice(-5)) lines.push(`- ${ann}`);
  }

  if (warnings.length > 0) {
    lines.push('', '## Warning on Your Last Action');
    for (const w of warnings) lines.push(`- ${w}`);
  }

  // Team Chat (Private — teammate only)
  lines.push('', `## Private Team Chat (${self.teamName} ONLY — use chat_team)`);
  if (obs.teamChat.length === 0) {
    lines.push('- (no team messages yet)');
  } else {
    for (const m of obs.teamChat) {
      lines.push(`- [B${m.beat} ${m.tag}]: "${m.text}"`);
    }
  }

  // Global Diplomacy Chat (All 4 Teams)
  lines.push('', '## Global 4-Team Diplomacy Chat (ALL players — use chat_all)');
  if (obs.globalChat.length === 0) {
    lines.push('- (no global diplomacy messages yet)');
  } else {
    for (const m of obs.globalChat) {
      lines.push(`- [B${m.beat} ${m.tag} (${TEAM_NAMES[m.team]})]: "${m.text}"`);
    }
  }

  // Crisp 42x42 ASCII map
  lines.push('', '## 42×42 Voxel Map (16-tile personal fog-of-war)');
  lines.push('```');
  lines.push(renderRuledAsciiMap(obs.asciiMap));
  lines.push('```');

  if (!doneForSeat && !state.finished && !eliminatedEarly) {
    lines.push(
      '',
      `Beat ${obs.beat}/${obs.maxBeats}. Call \`bw_step\` NOW with your decisive action (+ optional \`chat_team\` / \`chat_all\`)!`,
    );
  }

  return lines.join('\n');
}

// ============================================================================
// MCP Tool Schemas (ONLY 3 clean tools)
// ============================================================================

export function buildBedwarsToolSchemas(seatId: SeatId) {
  const tag = SEAT_TAGS[seatId];
  const teamName = TEAM_NAMES[teamOfSeat(seatId)];
  const mateTag = SEAT_TAGS[teammateOfSeat(seatId)];

  return [
    {
      name: 'bw_rules',
      description: `Read the concise 4-Team BedWars rules for ${tag} (${teamName}): shop prices, team upgrades, bed defenses, TNT/Pearl/Void knockback, Sudden Death, and private chat_team vs public 4-team diplomacy chat_all.`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      _meta: ANTHROPIC_RESULT_META,
    },
    {
      name: 'bw_observe',
      description: `Observe the current BedWars beat from ${tag}'s personal 16-tile fog-of-war: 42×42 2D ASCII voxel map, HP/gear/inventory, Home Gen, Team Chest, all 4 team Bed statuses, visible enemies with exact distances, Private Team Chat, and Global Diplomacy Chat.`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      _meta: ANTHROPIC_RESULT_META,
    },
    {
      name: 'bw_step',
      description: `Submit YOUR action for ${tag} (${teamName}) + optional private chat_team (to ${mateTag}) and/or public 4-team diplomacy chat_all. Advances 1 simultaneous beat and returns events + your next observation.`,
      inputSchema: {
        type: 'object',
        required: ['op'],
        properties: {
          op: {
            type: 'string',
            enum: [
              'move',
              'bridge',
              'break',
              'attack',
              'break_bed',
              'buy',
              'upgrade',
              'fortify',
              'tnt',
              'pearl',
              'heal',
              'give',
              'withdraw',
              'wait',
            ],
            description: 'Your BedWars action this beat.',
          },
          x: {
            type: 'integer',
            description: 'Target x (0..41) for move, bridge, break, tnt (optional), or pearl.',
          },
          z: {
            type: 'integer',
            description: 'Target z (0..41) for move, bridge, break, tnt (optional), or pearl.',
          },
          target: {
            type: 'string',
            description:
              'Target for attack (enemy seatId/tag like "B2" or "bed"), or give (teammate tag or "chest").',
          },
          item: {
            type: 'string',
            description:
              'Item/upgrade/material for buy (wool, endstone, obsidian, stone_sword, iron_sword, diamond_sword, chain_armor, iron_armor, diamond_armor, pickaxe, tnt, pearl, gapple), upgrade (sharpness, protection, forge), fortify (wool, endstone, obsidian), give, or withdraw.',
          },
          amount: {
            type: 'integer',
            description: 'Count (1..4) for stackable buy, or quantity for give/withdraw.',
          },
          chat_team: {
            type: 'string',
            description: `PRIVATE message (<= 140 chars) visible ONLY to your teammate ${mateTag}.`,
          },
          chat_all: {
            type: 'string',
            description:
              'PUBLIC 4-team diplomacy message (<= 140 chars) visible to ALL 8 players (truces, warnings, bluffs!).',
          },
        },
      },
      _meta: ANTHROPIC_RESULT_META,
    },
  ];
}

// ============================================================================
// Shared Frame Builder & Console Beat Logger
// ============================================================================

function buildReplayFrame(
  state: MatchState,
  actions: readonly SeatAction[],
  step: ReturnType<typeof stepBeat>,
): ReplayFrame {
  return {
    beat: step.beat,
    actions: actions.map((a) => ({ ...a })),
    tileDiffs: step.tileDiffs.map((d) => ({ ...d })),
    players: state.players.map((p) => ({
      seatId: p.seatId,
      tag: p.tag,
      team: p.team,
      x: p.x,
      z: p.z,
      hp: p.hp,
      status: p.status,
      respawnTimer: p.respawnTimer,
      swordTier: p.swordTier,
      armorTier: p.armorTier,
      hasPickaxe: p.hasPickaxe,
      inv: cloneInventory(p.inv),
      stats: { ...p.stats },
    })),
    beds: state.beds.map((b) => ({
      team: b.team,
      x: b.x,
      z: b.z,
      alive: b.alive,
      defenseLayers: b.defenseLayers.map((l) => ({ ...l })),
      brokenAtBeat: b.brokenAtBeat,
      brokenBySeat: b.brokenBySeat,
    })),
    generators: state.generators.map((g) => ({
      id: g.id,
      kind: g.kind,
      team: g.team,
      x: g.x,
      z: g.z,
      iron: g.iron,
      gold: g.gold,
      diamond: g.diamond,
      emerald: g.emerald,
    })),
    chests: state.chests.map((c) => ({
      team: c.team,
      x: c.x,
      z: c.z,
      inv: cloneInventory(c.inv),
    })),
    upgrades: state.upgrades.map((u) => ({ ...u })),
    events: step.events.map((e) => ({ ...e })),
    teamChat: step.teamChat.map((msgs) => msgs.map((m) => ({ ...m }))),
    globalChat: step.globalChat.map((m) => ({ ...m })),
    stateHash: step.stateHash,
  };
}

function extractBeatHighlights(
  events: readonly MatchEvent[],
  globalChat: readonly { tag: string; text: string }[],
): string[] {
  const highlights: string[] = [];
  for (const ev of events) {
    if (
      ev.type === 'bed_broken' ||
      ev.type === 'kill' ||
      ev.type === 'void_kill' ||
      ev.type === 'tnt' ||
      ev.type === 'pearl' ||
      ev.type === 'upgrade' ||
      ev.type === 'fortify' ||
      ev.type === 'sudden_death' ||
      ev.type === 'match_end'
    ) {
      highlights.push(ev.detail);
    }
  }
  for (const msg of globalChat) {
    highlights.push(`[ALL ${msg.tag}]: "${msg.text}"`);
  }
  return highlights;
}

function formatConsoleBeatLine(state: MatchState, highlights: readonly string[]): string {
  const teamBadges: string[] = [];
  for (let t = 0; t < TEAM_COUNT; t++) {
    const team = t as TeamId;
    const active = state.players.filter((p) => p.team === team && p.status !== 'eliminated').length;
    const bed = state.beds[team].alive ? 'BED' : active > 0 ? '---' : 'OUT';
    teamBadges.push(`${TEAM_CODES[team]}:${bed}(${active})`);
  }
  const suffix = highlights.length > 0 ? ` | ${highlights.join(' ; ')}` : '';
  return `[Beat ${String(state.beat).padStart(2, '0')}/${state.config.maxBeats}] ${teamBadges.join(' ')}${suffix}`;
}

function buildLiveOrFinalReplayRecord(
  state: MatchState,
  initialTiles: readonly TileKind[],
  frames: readonly ReplayFrame[],
  teamModels: readonly [string, string, string, string],
  format: string,
): BedwarsReplayRecord & {
  meta: {
    readonly teamModels: readonly [string, string, string, string];
    readonly format: string;
  };
} {
  const finalResult: FinalResult = state.finalResult ?? {
    winnerTeam: null,
    decisive: false,
    reason: 'beat_limit',
    endBeat: state.beat,
    standings: computeStandings(state),
  };

  return {
    version: 'bedwars.v1',
    seed: state.seed,
    config: { ...state.config },
    initialTiles: initialTiles.slice(),
    frames: frames.slice(),
    finalResult,
    telemetry: computeMatchTelemetry(state),
    meta: {
      teamModels: [teamModels[0], teamModels[1], teamModels[2], teamModels[3]],
      format,
    },
  };
}

// ============================================================================
// 8-Seat Barrier-Synchronized Match Coordinator
// ============================================================================

export class BedwarsCoordinator {
  readonly cfg: BedwarsServerConfig;
  readonly state: MatchState;
  readonly initialTiles: TileKind[];
  readonly frames: ReplayFrame[] = [];
  readonly recordedBeats: RecordedBeatSummary[] = [];
  private pending: Array<PendingSeatSubmission | null> = Array(SEAT_COUNT).fill(null);
  private seatExited: boolean[] = Array(SEAT_COUNT).fill(false);
  private lastBeatEvents: MatchEvent[] = [];
  private eventSeq = 0;
  private callCounts: number[] = Array(SEAT_COUNT).fill(0);
  private startedAt = new Date().toISOString();

  constructor(cfg: BedwarsServerConfig) {
    this.cfg = cfg;
    mkdirSync(cfg.outputDir, { recursive: true });
    writeFileSync(join(cfg.outputDir, 'events.jsonl'), '', 'utf8');
    this.state = createMatchState(cfg.seed, cfg.configOverrides);
    this.initialTiles = this.state.tiles.slice();
    this.persistArtifacts();
  }

  getTools(seatId: SeatId) {
    return buildBedwarsToolSchemas(seatId);
  }

  private logEvent(seatId: SeatId, tool: string, detail: Record<string, unknown>): void {
    this.eventSeq += 1;
    const team = teamOfSeat(seatId);
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      seatId,
      callsign: SEAT_TAGS[seatId],
      team,
      teamName: TEAM_NAMES[team],
      beat: this.state.beat,
      tool,
      ...detail,
    });
  }

  private checkBarrierReady(): void {
    if (this.state.finished) return;

    // Only auto-fill when at least one active, non-eliminated, non-exited seat is waiting
    const anyPending = this.pending.some((p) => p !== null);
    if (!anyPending) return;

    for (let s = 0; s < SEAT_COUNT; s++) {
      const sid = s as SeatId;
      if (this.pending[sid] === null && (isSeatPermanentlyEliminated(this.state, sid) || this.seatExited[sid])) {
        this.pending[sid] = {
          beat: this.state.beat,
          seatId: sid,
          action: { type: 'wait' },
          rawInput: { autoFilled: true, eliminated: isSeatPermanentlyEliminated(this.state, sid), exited: this.seatExited[sid] },
          warnings: [],
          resolve: () => {},
          timer: setTimeout(() => {}, 0),
        };
      }
    }

    if (this.pending.every((p) => p !== null)) {
      this.resolveSimultaneousBeat();
    }
  }

  async callTool(
    seatId: SeatId,
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }> {
    this.callCounts[seatId] = (this.callCounts[seatId] ?? 0) + 1;

    if (name === 'bw_rules') {
      this.logEvent(seatId, name, {});
      return { text: buildBedwarsRulesText(this.state, seatId), isError: false };
    }

    if (name === 'bw_observe') {
      this.logEvent(seatId, name, {});
      const eliminated = isSeatPermanentlyEliminated(this.state, seatId);
      const done = this.state.finished || eliminated;
      return {
        text: buildSeatObservationText(this.state, seatId, this.lastBeatEvents, done, eliminated),
        isError: false,
      };
    }

    if (name === 'bw_step') {
      if (this.state.finished) {
        this.logEvent(seatId, name, { alreadyFinished: true });
        return {
          text: buildSeatObservationText(this.state, seatId, this.lastBeatEvents, true, false),
          isError: false,
        };
      }

      // Permanently eliminated players immediately get `done: true` so their process exits cleanly!
      if (isSeatPermanentlyEliminated(this.state, seatId)) {
        this.logEvent(seatId, name, { eliminatedEarly: true });
        this.checkBarrierReady();
        return {
          text: buildSeatObservationText(this.state, seatId, this.lastBeatEvents, true, true),
          isError: false,
        };
      }

      if (this.pending[seatId] !== null) {
        this.logEvent(seatId, name, { error: 'duplicate_pending_beat' });
        return {
          text: `You already submitted Beat ${this.state.beat}. Wait for the beat response.`,
          isError: true,
        };
      }

      const obs = observeSeat(this.state, seatId);
      assertZeroLeakObservation(this.state, seatId, obs);
      const { action, warnings } = parseBedwarsStepArgs(args, obs, seatId);

      this.logEvent(seatId, name, {
        action,
        warnings,
      });

      const responseText = await new Promise<string>((resolveStep) => {
        const submittedBeat = this.state.beat;
        const timer = setTimeout(() => {
          if (this.state.finished || this.state.beat !== submittedBeat) return;
          for (let s = 0; s < SEAT_COUNT; s++) {
            const sid = s as SeatId;
            if (this.pending[sid] === null) {
              this.pending[sid] = {
                beat: submittedBeat,
                seatId: sid,
                action: { type: 'wait' },
                rawInput: { timeout: true },
                warnings: ['Barrier timeout -> wait'],
                resolve: () => {},
                timer: setTimeout(() => {}, 0),
              };
            }
          }
          this.resolveSimultaneousBeat();
        }, this.cfg.barrierTimeoutMs);

        this.pending[seatId] = {
          beat: submittedBeat,
          seatId,
          action,
          rawInput: args,
          warnings,
          resolve: resolveStep,
          timer,
        };

        this.checkBarrierReady();
      });

      return { text: responseText, isError: false };
    }

    return {
      text: `Unknown tool: ${name}. Available tools: bw_rules, bw_observe, bw_step`,
      isError: true,
    };
  }

  private resolveSimultaneousBeat(): void {
    const subs = this.pending.slice();
    if (subs.some((s) => s === null)) return;
    const ready = subs as PendingSeatSubmission[];
    for (const s of ready) clearTimeout(s.timer);
    this.pending = Array(SEAT_COUNT).fill(null);

    const actions: SeatAction[] = ready.map((s) => s.action);
    const step = stepBeat(this.state, actions);
    assertStateInvariants(this.state);

    this.frames.push(buildReplayFrame(this.state, actions, step));
    this.lastBeatEvents = step.events.slice();

    const highlights = extractBeatHighlights(step.events, step.globalChat);
    const actionsRec: Record<string, SeatAction> = {};
    for (const s of ready) {
      actionsRec[SEAT_TAGS[s.seatId]] = s.action;
    }

    const bedsAlive = this.state.beds.map((b) => b.alive) as [boolean, boolean, boolean, boolean];
    const aliveCounts = [0, 1, 2, 3].map(
      (t) => this.state.players.filter((p) => p.team === t && p.status !== 'eliminated').length,
    ) as [number, number, number, number];

    this.recordedBeats.push({
      beat: step.beat,
      actions: actionsRec,
      highlights,
      globalChat: step.globalChat.map((m) => ({ tag: m.tag, text: m.text })),
      bedsAlive,
      aliveCounts,
      stateHash: step.stateHash,
    });

    this.persistArtifacts();

    if (!this.cfg.quiet) {
      console.log(formatConsoleBeatLine(this.state, highlights));
    }

    for (const s of ready) {
      const eliminated = isSeatPermanentlyEliminated(this.state, s.seatId);
      const doneForSeat = this.state.finished || eliminated;
      s.resolve(
        buildSeatObservationText(
          this.state,
          s.seatId,
          this.lastBeatEvents,
          doneForSeat,
          eliminated && !this.state.finished,
          s.warnings,
        ),
      );
    }
  }

  notifySeatExited(seatId: SeatId): void {
    this.seatExited[seatId] = true;
    this.checkBarrierReady();
  }

  getSummary() {
    const standings = this.state.finalResult?.standings ?? computeStandings(this.state);
    const winnerTeam = this.state.finalResult?.winnerTeam ?? null;
    return {
      format: 'bedwars-4x2-8agent-mcp',
      seed: this.cfg.seed,
      beatsConfigured: this.state.config.maxBeats,
      suddenDeathBeat: this.state.config.suddenDeathBeat,
      beatsPlayed: this.state.beat,
      teamModels: this.cfg.teamModels,
      finished: this.state.finished,
      winnerTeam,
      winnerName: winnerTeam !== null ? TEAM_NAMES[winnerTeam] : null,
      reason: this.state.finalResult?.reason ?? null,
      standings,
      finalStateHash: computeStateHash(this.state),
      telemetry: computeMatchTelemetry(this.state),
      mcpCallsBySeat: Object.fromEntries(this.callCounts.map((c, idx) => [SEAT_TAGS[idx], c])),
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
    };
  }

  buildReplayRecord() {
    return buildLiveOrFinalReplayRecord(
      this.state,
      this.initialTiles,
      this.frames,
      this.cfg.teamModels,
      'bedwars-4x2-8agent-mcp',
    );
  }

  persistArtifacts(): void {
    atomicWriteJson(join(this.cfg.outputDir, 'bedwars-replay.json'), this.buildReplayRecord());
    atomicWriteJson(join(this.cfg.outputDir, 'bedwars-summary.json'), {
      ...this.getSummary(),
      beats: this.recordedBeats,
    });
  }
}

// ============================================================================
// Harbor 1.4 Single-Seat Episode Coordinator (`POST /mcp` + `POST /finalize`)
// ============================================================================

export class BedwarsHarborEpisode {
  readonly cfg: HarborEpisodeConfig;
  readonly state: MatchState;
  readonly initialTiles: TileKind[];
  readonly frames: ReplayFrame[] = [];
  readonly actionTrace: Array<{ beat: number; action: SeatAction }> = [];
  private readonly botPolicies: Map<SeatId, SeatPolicy> = new Map();
  private lastBeatEvents: MatchEvent[] = [];
  private eventSeq = 0;
  private callCounts: Record<string, number> = {};
  private startedAt = new Date().toISOString();
  private finalized = false;

  constructor(cfg: HarborEpisodeConfig) {
    this.cfg = cfg;
    mkdirSync(join(cfg.outputDir, 'workspace'), { recursive: true });
    writeFileSync(join(cfg.outputDir, 'events.jsonl'), '', 'utf8');

    this.state = createMatchState(cfg.seed, {
      maxBeats: cfg.maxBeats,
      suddenDeathBeat: cfg.suddenDeathBeat,
    });
    this.initialTiles = this.state.tiles.slice();

    // Seat 0 (R0) is controlled by the agent; Seat 1 (R1) + Seats 2..7 are deterministic scripted baselines
    this.botPolicies.set(1, createBaselinePolicy(cfg.mateArchetype, cfg.seed, 1));
    for (let t = 1; t < TEAM_COUNT; t++) {
      const arch = cfg.rivalArchetypes[t - 1]!;
      const s0 = (t * 2) as SeatId;
      const s1 = (t * 2 + 1) as SeatId;
      this.botPolicies.set(s0, createBaselinePolicy(arch, cfg.seed, s0));
      this.botPolicies.set(s1, createBaselinePolicy(arch, cfg.seed, s1));
    }

    this.persistArtifacts();
  }

  getTools() {
    return buildBedwarsToolSchemas(0);
  }

  private logEvent(tool: string, detail: Record<string, unknown>): void {
    this.eventSeq += 1;
    appendJsonl(join(this.cfg.outputDir, 'events.jsonl'), {
      event_id: this.eventSeq,
      ts: new Date().toISOString(),
      seatId: 0,
      callsign: 'R0',
      team: 0,
      teamName: 'Red',
      beat: this.state.beat,
      tool,
      ...detail,
    });
  }

  private advanceOneBeat(seat0Action: SeatAction): void {
    const actions: SeatAction[] = [];
    for (let s = 0; s < SEAT_COUNT; s++) {
      const sid = s as SeatId;
      if (sid === 0) {
        actions.push(seat0Action);
      } else if (this.state.players[sid].status === 'alive') {
        const obs = observeSeat(this.state, sid);
        assertZeroLeakObservation(this.state, sid, obs);
        const policy = this.botPolicies.get(sid)!;
        actions.push(policy(obs, sid));
      } else {
        actions.push({ type: 'wait' });
      }
    }

    const beatBefore = this.state.beat;
    const step = stepBeat(this.state, actions);
    assertStateInvariants(this.state);

    this.actionTrace.push({ beat: beatBefore, action: seat0Action });
    this.frames.push(buildReplayFrame(this.state, actions, step));
    this.lastBeatEvents = step.events.slice();

    if (!this.cfg.quiet) {
      const highlights = extractBeatHighlights(step.events, step.globalChat);
      console.log(formatConsoleBeatLine(this.state, highlights));
    }
  }

  callTool(name: string, args: Record<string, unknown>): { text: string; isError: boolean } {
    this.callCounts[name] = (this.callCounts[name] ?? 0) + 1;

    if (name === 'bw_rules') {
      this.logEvent(name, {});
      return { text: buildBedwarsRulesText(this.state, 0), isError: false };
    }

    if (name === 'bw_observe') {
      this.logEvent(name, {});
      const eliminated = isSeatPermanentlyEliminated(this.state, 0);
      return {
        text: buildSeatObservationText(
          this.state,
          0,
          this.lastBeatEvents,
          this.state.finished || eliminated,
          eliminated && !this.state.finished,
        ),
        isError: false,
      };
    }

    if (name === 'bw_step') {
      if (this.state.finished) {
        this.logEvent(name, { alreadyFinished: true });
        return {
          text: buildSeatObservationText(this.state, 0, this.lastBeatEvents, true, false),
          isError: false,
        };
      }

      const obs = observeSeat(this.state, 0);
      assertZeroLeakObservation(this.state, 0, obs);
      const { action, warnings } = parseBedwarsStepArgs(args, obs, 0);
      this.logEvent(name, { action, warnings });

      this.advanceOneBeat(action);

      // If R0 was permanently eliminated while match continues, auto-resolve remaining beats cleanly
      while (!this.state.finished && isSeatPermanentlyEliminated(this.state, 0)) {
        this.advanceOneBeat({ type: 'wait' });
      }

      this.persistArtifacts();

      return {
        text: buildSeatObservationText(
          this.state,
          0,
          this.lastBeatEvents,
          this.state.finished,
          false,
          warnings,
        ),
        isError: false,
      };
    }

    return {
      text: `Unknown tool: ${name}. Available tools: bw_rules, bw_observe, bw_step`,
      isError: true,
    };
  }

  finalize(): Record<string, unknown> {
    this.finalized = true;
    this.persistArtifacts();
    return this.getEpisodeSummary();
  }

  getEpisodeSummary(): Record<string, unknown> {
    const standings = this.state.finalResult?.standings ?? computeStandings(this.state);
    const winnerTeam = this.state.finalResult?.winnerTeam ?? null;
    return {
      benchmark: 'bedwars.v1',
      task: 'bedwars/live',
      seed: this.cfg.seed,
      maxBeats: this.cfg.maxBeats,
      suddenDeathBeat: this.cfg.suddenDeathBeat,
      mateArchetype: this.cfg.mateArchetype,
      rivalArchetypes: this.cfg.rivalArchetypes,
      beatsPlayed: this.state.beat,
      finished: this.state.finished,
      winnerTeam,
      winnerName: winnerTeam !== null ? TEAM_NAMES[winnerTeam] : null,
      standings,
      finalHash: computeStateHash(this.state),
      telemetry: computeMatchTelemetry(this.state),
      toolCalls: this.callCounts,
      finalized: this.finalized,
      startedAt: this.startedAt,
      updatedAt: new Date().toISOString(),
    };
  }

  persistArtifacts(): void {
    const teamModels: [string, string, string, string] = [
      `agent+${this.cfg.mateArchetype}`,
      this.cfg.rivalArchetypes[0],
      this.cfg.rivalArchetypes[1],
      this.cfg.rivalArchetypes[2],
    ];
    const replay = buildLiveOrFinalReplayRecord(
      this.state,
      this.initialTiles,
      this.frames,
      teamModels,
      'bedwars-harbor-single-seat',
    );
    const submission = {
      benchmark: 'bedwars.v1',
      task: 'bedwars/live',
      seed: this.cfg.seed,
      maxBeats: this.cfg.maxBeats,
      suddenDeathBeat: this.cfg.suddenDeathBeat,
      mateArchetype: this.cfg.mateArchetype,
      rivalArchetypes: this.cfg.rivalArchetypes,
      beatsPlayed: this.state.beat,
      finished: this.state.finished,
      finalHash: computeStateHash(this.state),
      actionTrace: this.actionTrace,
    };

    atomicWriteJson(join(this.cfg.outputDir, 'workspace', 'submission.json'), submission);
    atomicWriteJson(join(this.cfg.outputDir, 'workspace', 'bedwars-replay.json'), replay);
    atomicWriteJson(join(this.cfg.outputDir, 'episode.json'), this.getEpisodeSummary());
  }
}

// ============================================================================
// Streamable HTTP JSON-RPC 2.0 Transport
// ============================================================================

async function handleJsonRpc(
  getTools: () => unknown[],
  callTool: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }> | { text: string; isError: boolean },
  serverName: string,
  msg: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  const id = msg.id;
  const method = String(msg.method ?? '');
  const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;
  // Notifications (missing or null id) produce no JSON-RPC response -> HTTP 202
  if (id === undefined || id === null) return null;

  if (method === 'initialize') {
    const protocolVersion = typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: serverName, version: '1.0.0' },
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: getTools() } };
  }

  if (method === 'tools/call') {
    const toolName = String(params.name ?? '');
    const toolArgs = (
      params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
    ) as Record<string, unknown>;
    try {
      const out = await callTool(toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: out.text }], isError: out.isError },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `Tool error: ${(err as Error).message}` }],
          isError: true,
        },
      };
    }
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

async function handleMcpHttpPost(
  req: IncomingMessage,
  res: ServerResponse,
  getTools: () => unknown[],
  callTool: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError: boolean }> | { text: string; isError: boolean },
  serverName: string,
): Promise<void> {
  try {
    const raw = await readRequestBody(req);
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const results = (
        await Promise.all(
          parsed.map((m) => handleJsonRpc(getTools, callTool, serverName, m as Record<string, unknown>)),
        )
      ).filter((r): r is Record<string, unknown> => r !== null);
      if (results.length === 0) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(results));
      return;
    }
    const reply = await handleJsonRpc(
      getTools,
      callTool,
      serverName,
      parsed as Record<string, unknown>,
    );
    if (reply === null) {
      res.writeHead(202);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply));
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: (err as Error).message },
      }),
    );
  }
}

/**
 * Starts the 8-Seat Barrier-Synchronized BedWars MCP Server (`/mcp/seat/0` .. `/mcp/seat/7`).
 */
export function startBedwarsMcpServer(
  cfg: BedwarsServerConfig,
): Promise<{ server: Server; coordinator: BedwarsCoordinator; port: number }> {
  const coordinator = new BedwarsCoordinator(cfg);

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/';

    if (urlPath === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ...coordinator.getSummary() }));
      return;
    }

    const match = /^\/mcp\/seat\/(\d+)$/.exec(urlPath);
    const seatNum = match ? parseInt(match[1]!, 10) : -1;
    if (seatNum < 0 || seatNum >= SEAT_COUNT) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Use /mcp/seat/0 .. /mcp/seat/${SEAT_COUNT - 1}` }));
      return;
    }
    const seatId = seatNum as SeatId;

    if (req.method === 'GET') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Stateless Streamable HTTP: use POST' }));
      return;
    }
    if (req.method === 'DELETE') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }

    await handleMcpHttpPost(
      req,
      res,
      () => coordinator.getTools(seatId),
      (name, args) => coordinator.callTool(seatId, name, args),
      `bedwars-mcp-seat-${seatId}`,
    );
  });

  server.requestTimeout = 0;
  server.headersTimeout = 0;

  return new Promise((resolveStart, rejectStart) => {
    server.on('error', rejectStart);
    server.listen(cfg.port, cfg.host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : cfg.port;
      resolveStart({ server, coordinator, port: boundPort });
    });
  });
}

/**
 * Starts the Harbor 1.4 single-seat BedWars Episode MCP Server (`POST /mcp` + `POST /finalize`).
 */
export function startHarborEpisodeServer(
  cfg: HarborEpisodeConfig,
): Promise<{ server: Server; episode: BedwarsHarborEpisode; port: number; url: string }> {
  const episode = new BedwarsHarborEpisode(cfg);
  const collectorToken = randomBytes(24).toString('hex');
  const tokenPath = join(cfg.outputDir, '.collector-token');
  writeFileSync(tokenPath, `${collectorToken}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(tokenPath, 0o600);
  } catch {
    // ignore on platforms that don't support chmod
  }

  const verifyToken = (authHeader: string | undefined): boolean => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
    const provided = Buffer.from(authHeader.slice('Bearer '.length).trim(), 'utf8');
    const expected = Buffer.from(collectorToken, 'utf8');
    return provided.length === expected.length && timingSafeEqual(provided, expected);
  };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/';

    if (urlPath === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ...episode.getEpisodeSummary() }));
      return;
    }

    if (urlPath === '/finalize' && req.method === 'POST') {
      if (!verifyToken(req.headers.authorization)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized collector token' }));
        return;
      }
      const summary = episode.finalize();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, summary }));
      return;
    }

    if (urlPath !== '/mcp' && urlPath !== '/mcp/seat/0') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Use POST /mcp' }));
      return;
    }

    if (req.method === 'GET') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Stateless Streamable HTTP: use POST' }));
      return;
    }
    if (req.method === 'DELETE') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }

    await handleMcpHttpPost(
      req,
      res,
      () => episode.getTools(),
      (name, args) => episode.callTool(name, args),
      'bedwars-harbor-episode',
    );
  });

  server.requestTimeout = 0;
  server.headersTimeout = 0;

  return new Promise((resolveStart, rejectStart) => {
    server.on('error', rejectStart);
    server.listen(cfg.port, cfg.host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : cfg.port;
      resolveStart({
        server,
        episode,
        port: boundPort,
        url: `http://${cfg.host}:${boundPort}/mcp`,
      });
    });
  });
}

// ============================================================================
// Collector `finalize` Client Helper (for Harbor `[[verifier.collect]]`)
// ============================================================================

export async function runFinalizeClient(opts: {
  outputDir: string;
  port: number;
  host?: string;
}): Promise<{ status: number; body: string }> {
  const tokenPath = resolve(opts.outputDir, '.collector-token');
  const token = readFileSync(tokenPath, 'utf8').trim();
  const payload = '{}';

  return new Promise((resolveReq, rejectReq) => {
    const req = httpRequest(
      {
        hostname: opts.host ?? '127.0.0.1',
        port: opts.port,
        path: '/finalize',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(payload, 'utf8')),
        },
        timeout: 30_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolveReq({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', rejectReq);
    req.write(payload);
    req.end();
  });
}

// ============================================================================
// CLI Entrypoint (`serve` | `finalize` | default 8-seat standalone)
// ============================================================================

function parseArchetype(raw: string | undefined, fallback: BaselineArchetype): BaselineArchetype {
  if (raw && (BASELINE_ARCHETYPES as readonly string[]).includes(raw)) {
    return raw as BaselineArchetype;
  }
  return fallback;
}

const isMain =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const argv = process.argv.slice(2);
  const sub = argv[0];
  const flags: Record<string, string> = {};
  for (let i = sub === 'serve' || sub === 'finalize' ? 1 : 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq >= 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1]!.startsWith('--')) {
        flags[a.slice(2)] = argv[++i]!;
      } else {
        flags[a.slice(2)] = 'true';
      }
    }
  }

  if (sub === 'finalize') {
    const outputDir = resolve(flags.output ?? '/episode');
    const port = parseInt(flags.port ?? '8765', 10);
    const host = flags.host && flags.host !== '0.0.0.0' ? flags.host : '127.0.0.1';
    runFinalizeClient({ outputDir, port, host })
      .then((res) => {
        process.stdout.write(`${res.body}\n`);
        process.exit(res.status >= 200 && res.status < 300 ? 0 : 1);
      })
      .catch((err) => {
        process.stderr.write(`finalize failed: ${(err as Error).message}\n`);
        process.exit(1);
      });
  } else if (sub === 'serve') {
    const host = flags.host ?? '0.0.0.0';
    const port = parseInt(flags.port ?? '8765', 10);
    const outputDir = resolve(flags.output ?? '/episode');
    const seed = parseInt(flags.seed ?? '404', 10);
    const maxBeats = parseInt(flags['max-beats'] ?? flags.beats ?? String(DEFAULT_CONFIG.maxBeats), 10);
    const suddenDeathBeat = parseInt(
      flags['sudden-death'] ?? String(DEFAULT_CONFIG.suddenDeathBeat),
      10,
    );
    const mateArchetype = parseArchetype(flags.mate, 'balanced_duo');
    const rivalArchetypes: [BaselineArchetype, BaselineArchetype, BaselineArchetype] = [
      parseArchetype(flags.blue, 'rusher'),
      parseArchetype(flags.green, 'econ_turtle'),
      parseArchetype(flags.yellow, 'mid_emerald'),
    ];

    startHarborEpisodeServer({
      host,
      port,
      outputDir,
      seed,
      maxBeats,
      suddenDeathBeat,
      mateArchetype,
      rivalArchetypes,
    })
      .then(({ server, url }) => {
        const shutdown = () => {
          server.close(() => process.exit(0));
        };
        process.on('SIGINT', shutdown);
        process.on('SIGTERM', shutdown);
        process.stderr.write(`bedwars-harbor MCP server listening on ${url} (output=${outputDir})\n`);
      })
      .catch((err) => {
        process.stderr.write(`serve failed: ${(err as Error).message}\n`);
        process.exit(1);
      });
  } else {
    const port = parseInt(flags.port ?? '18781', 10);
    const seed = parseInt(flags.seed ?? '404', 10);
    const maxBeats = parseInt(flags.beats ?? String(DEFAULT_CONFIG.maxBeats), 10);
    const suddenDeathBeat = parseInt(
      flags['sudden-death'] ?? String(DEFAULT_CONFIG.suddenDeathBeat),
      10,
    );
    startBedwarsMcpServer({
      host: flags.host ?? '127.0.0.1',
      port,
      outputDir: resolve(flags.output ?? './bedwars-8agent-out'),
      seed,
      configOverrides: { maxBeats, suddenDeathBeat },
      teamModels: [
        '2× codex:gpt-6-luna',
        '2× claude-code:claude-haiku-4-5',
        '2× codex:gpt-6-luna',
        '2× claude-code:claude-haiku-4-5',
      ],
      barrierTimeoutMs: 180_000,
    }).then(({ port: boundPort }) => {
      console.log(
        `8-Seat Autonomous BedWars MCP Server listening on http://127.0.0.1:${boundPort}/mcp/seat/0..7`,
      );
    });
  }
}
