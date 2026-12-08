/**
 * CONDUIT (conduit.v1) — Zero-Leak Scripted Baselines.
 * Every policy strictly consumes ONLY its own SideObservation (zero fog leaks).
 */

import {
  DIRECTIONS,
  GRID_H,
  MACHINE_SPECS,
  PORT_GEOMETRY,
  coordKey,
  dirBetween,
  manhattan,
  stepPoint,
  type Direction,
  type Mode,
  type Point,
  type PortId,
  type SeatAction,
  type Side,
  type SideObservation,
  type TileKind,
  type VisibleMachine,
} from './types.ts';
import type { EpisodePolicies, SidePolicy } from './engine.ts';

// --- Local Grid View Built Strictly From SideObservation ---

interface LocalView {
  side: Side;
  minX: number;
  maxX: number;
  tiles: Map<string, TileKind>;
  machines: Map<string, VisibleMachine>;
  oreVeins: Point[];
  dock: Point;
}

function buildLocalView(obs: SideObservation): LocalView {
  const [minX, maxX] = obs.ownXRange;
  const tiles = new Map<string, TileKind>();
  const machines = new Map<string, VisibleMachine>();
  const oreVeins: Point[] = [];
  let dock: Point = obs.seat === 'WEST' ? { x: 1, y: 6 } : { x: 22, y: 6 };

  const oreKind: TileKind = obs.seat === 'WEST' ? 'ORE_FE' : 'ORE_CU';
  const dockKind: TileKind = obs.seat === 'WEST' ? 'WEST_DOCK' : 'EAST_DOCK';

  for (const t of obs.tiles) {
    if (t.x < minX || t.x > maxX) continue;
    tiles.set(coordKey(t.x, t.y), t.kind);
    if (t.kind === oreKind) oreVeins.push({ x: t.x, y: t.y });
    if (t.kind === dockKind) dock = { x: t.x, y: t.y };
  }
  oreVeins.sort((a, b) => a.y - b.y || a.x - b.x);

  for (const m of obs.machines) {
    if (m.x < minX || m.x > maxX) continue;
    machines.set(coordKey(m.x, m.y), m);
  }

  return { side: obs.seat, minX, maxX, tiles, machines, oreVeins, dock };
}

function isFreeFloor(view: LocalView, x: number, y: number, blocked?: Set<string>): boolean {
  if (x < view.minX || x > view.maxX || y < 0 || y >= GRID_H) return false;
  const k = coordKey(x, y);
  if (blocked?.has(k)) return false;
  if (view.tiles.get(k) !== 'FLOOR') return false;
  if (view.machines.has(k)) return false;
  return true;
}

function portEntryForSide(side: Side, portId: PortId): Point {
  return side === 'WEST' ? PORT_GEOMETRY[portId].westEntry : PORT_GEOMETRY[portId].eastEntry;
}

function portDirForSide(side: Side): Direction {
  return side === 'WEST' ? 'E' : 'W';
}

function tryLPath(
  view: LocalView,
  start: Point,
  goal: Point,
  via: 'hv' | 'vh',
  blocked?: Set<string>,
): Point[] | null {
  const path: Point[] = [start];
  let cx = start.x;
  let cy = start.y;

  const walkX = (): boolean => {
    const dx = Math.sign(goal.x - cx);
    while (cx !== goal.x) {
      cx += dx;
      if (!isFreeFloor(view, cx, cy, blocked)) return false;
      path.push({ x: cx, y: cy });
    }
    return true;
  };
  const walkY = (): boolean => {
    const dy = Math.sign(goal.y - cy);
    while (cy !== goal.y) {
      cy += dy;
      if (!isFreeFloor(view, cx, cy, blocked)) return false;
      path.push({ x: cx, y: cy });
    }
    return true;
  };

  if (via === 'hv') {
    if (!walkX() || !walkY()) return null;
  } else {
    if (!walkY() || !walkX()) return null;
  }
  return path;
}

/**
 * Shortest path over free FLOOR cells within own half.
 * Prefers single-turn L-paths ('hv' / 'vh') so lay_belt completes in 1 beat whenever unobstructed.
 */
function bfsPath(
  view: LocalView,
  start: Point,
  goalSet: Set<string>,
  blocked?: Set<string>,
): Point[] | null {
  if (!isFreeFloor(view, start.x, start.y, blocked)) return null;
  const startKey = coordKey(start.x, start.y);
  if (goalSet.has(startKey)) return [start];

  // First try direct 1-turn L-paths to the nearest reachable goal (1-beat lay_belt!)
  const goalPoints: Point[] = [];
  for (const gk of goalSet) {
    const [xs, ys] = gk.split(',');
    goalPoints.push({ x: Number(xs), y: Number(ys) });
  }
  goalPoints.sort((a, b) => manhattan(start, a) - manhattan(start, b) || a.y - b.y || a.x - b.x);

  let bestLPath: Point[] | null = null;
  for (const g of goalPoints) {
    if (bestLPath && manhattan(start, g) + 1 >= bestLPath.length) break;
    for (const via of ['hv', 'vh'] as const) {
      const lp = tryLPath(view, start, g, via, blocked);
      if (lp && (!bestLPath || lp.length < bestLPath.length)) {
        bestLPath = lp;
      }
    }
  }

  // Run BFS to verify whether a strictly shorter path exists around obstacles
  const parent = new Map<string, Point | null>();
  parent.set(startKey, null);
  const queue: Point[] = [start];
  let head = 0;

  while (head < queue.length) {
    const cur = queue[head++];
    for (const dir of DIRECTIONS) {
      const nxt = stepPoint(cur, dir);
      const nk = coordKey(nxt.x, nxt.y);
      if (parent.has(nk)) continue;
      if (!isFreeFloor(view, nxt.x, nxt.y, blocked)) continue;
      parent.set(nk, cur);
      if (goalSet.has(nk)) {
        const rev: Point[] = [nxt];
        let p: Point | null = cur;
        while (p) {
          rev.push(p);
          p = parent.get(coordKey(p.x, p.y)) ?? null;
        }
        rev.reverse();
        if (bestLPath && bestLPath.length <= rev.length) {
          return bestLPath;
        }
        return rev;
      }
      queue.push(nxt);
    }
  }
  return bestLPath;
}

/**
 * Given a BFS path, returns the longest prefix that can be laid in ONE lay_belt action
 * (at most one 90-degree turn: 'hv' or 'vh') along with exact via and endDir.
 */
function firstLayBeltSegment(
  path: readonly Point[],
  finalTargetDir: Direction,
): { fromX: number; fromY: number; toX: number; toY: number; via: 'hv' | 'vh'; endDir: Direction } {
  if (path.length === 1) {
    return {
      fromX: path[0].x,
      fromY: path[0].y,
      toX: path[0].x,
      toY: path[0].y,
      via: 'hv',
      endDir: finalTargetDir,
    };
  }

  const firstDir = dirBetween(path[0], path[1]) as Direction;
  const firstIsHorizontal = firstDir === 'E' || firstDir === 'W';
  const via: 'hv' | 'vh' = firstIsHorizontal ? 'hv' : 'vh';

  let turnCount = 0;
  let lastDir: Direction = firstDir;
  let endIdx = 1;

  for (let i = 1; i < path.length - 1; i++) {
    const d = dirBetween(path[i], path[i + 1]) as Direction;
    if (d !== lastDir) {
      turnCount++;
      if (turnCount > 1) break;
      lastDir = d;
    }
    endIdx = i + 1;
  }

  const endDir: Direction =
    endIdx < path.length - 1
      ? (dirBetween(path[endIdx], path[endIdx + 1]) as Direction)
      : finalTargetDir;

  return {
    fromX: path[0].x,
    fromY: path[0].y,
    toX: path[endIdx].x,
    toY: path[endIdx].y,
    via,
    endDir,
  };
}

/**
 * Traces a belt chain starting at `start`.
 * Returns:
 * - { status: 'connected' } if chain reaches desired target (`dock` or `portId`)
 * - { status: 'open_tip', tip } if chain ends pointing into a free FLOOR cell `tip`
 * - { status: 'missing', tip: start } if `start` itself is empty FLOOR
 * - { status: 'blocked', at } if chain hits a wrong destination, pillar, or non-belt obstacle
 */
function traceBelt(
  view: LocalView,
  start: Point,
  target: { kind: 'dock' } | { kind: 'port'; portId: PortId },
):
  | { status: 'connected' }
  | { status: 'open_tip'; tip: Point }
  | { status: 'missing'; tip: Point }
  | { status: 'blocked'; at: Point } {
  const startKey = coordKey(start.x, start.y);
  if (!view.machines.has(startKey)) {
    return isFreeFloor(view, start.x, start.y)
      ? { status: 'missing', tip: start }
      : { status: 'blocked', at: start };
  }

  const seen = new Set<string>();
  let cur: Point = start;

  for (let steps = 0; steps < 64; steps++) {
    const k = coordKey(cur.x, cur.y);
    if (seen.has(k)) return { status: 'blocked', at: cur };
    seen.add(k);

    const m = view.machines.get(k);
    if (!m || (m.kind !== 'BELT' && m.kind !== 'BUFFER')) {
      return { status: 'blocked', at: cur };
    }

    const nxt = stepPoint(cur, m.dir);
    if (target.kind === 'dock') {
      if (nxt.x === view.dock.x && nxt.y === view.dock.y) {
        return { status: 'connected' };
      }
    } else {
      const intake =
        view.side === 'WEST'
          ? PORT_GEOMETRY[target.portId].westIntake
          : PORT_GEOMETRY[target.portId].eastIntake;
      if (nxt.x === intake.x && nxt.y === intake.y) {
        return { status: 'connected' };
      }
    }

    if (nxt.x < view.minX || nxt.x > view.maxX || nxt.y < 0 || nxt.y >= GRID_H) {
      return { status: 'blocked', at: cur };
    }

    const nk = coordKey(nxt.x, nxt.y);
    if (view.machines.has(nk)) {
      const nm = view.machines.get(nk)!;
      if (nm.kind === 'BELT' || nm.kind === 'BUFFER') {
        cur = nxt;
        continue;
      }
      return { status: 'blocked', at: cur };
    }

    if (view.tiles.get(nk) === 'FLOOR') {
      return { status: 'open_tip', tip: nxt };
    }
    return { status: 'blocked', at: cur };
  }

  return { status: 'blocked', at: cur };
}

function dockGoalSet(view: LocalView, blocked?: Set<string>): Set<string> {
  const goals = new Set<string>();
  for (const dir of DIRECTIONS) {
    const p = stepPoint(view.dock, dir);
    if (isFreeFloor(view, p.x, p.y, blocked)) {
      goals.add(coordKey(p.x, p.y));
    }
  }
  return goals;
}

function planBeltToDock(
  view: LocalView,
  credits: number,
  start: Point,
  blocked?: Set<string>,
): SeatAction | null {
  const trace = traceBelt(view, start, { kind: 'dock' });
  if (trace.status === 'connected') return null;
  if (trace.status === 'blocked') return null;

  const tip = trace.tip;
  const goals = dockGoalSet(view, blocked);
  const path = bfsPath(view, tip, goals, blocked);
  if (!path) return null;

  const last = path[path.length - 1];
  const finalDir = dirBetween(last, view.dock) ?? 'W';
  const seg = firstLayBeltSegment(path, finalDir);
  const segLen = Math.abs(seg.toX - seg.fromX) + Math.abs(seg.toY - seg.fromY) + 1;
  if (credits < segLen * MACHINE_SPECS.BELT.cost) return { type: 'wait' };

  return {
    type: 'lay_belt',
    fromX: seg.fromX,
    fromY: seg.fromY,
    toX: seg.toX,
    toY: seg.toY,
    via: seg.via,
    endDir: seg.endDir,
  };
}

function planBeltToPort(
  view: LocalView,
  credits: number,
  start: Point,
  portId: PortId,
  blocked?: Set<string>,
): SeatAction | null {
  const trace = traceBelt(view, start, { kind: 'port', portId });
  if (trace.status === 'connected') return null;
  if (trace.status === 'blocked') return null;

  const tip = trace.tip;
  const entry = portEntryForSide(view.side, portId);
  const goals = new Set<string>([coordKey(entry.x, entry.y)]);
  const path = bfsPath(view, tip, goals, blocked);
  if (!path) return null;

  const seg = firstLayBeltSegment(path, portDirForSide(view.side));
  const segLen = Math.abs(seg.toX - seg.fromX) + Math.abs(seg.toY - seg.fromY) + 1;
  if (credits < segLen * MACHINE_SPECS.BELT.cost) return { type: 'wait' };

  return {
    type: 'lay_belt',
    fromX: seg.fromX,
    fromY: seg.fromY,
    toX: seg.toX,
    toY: seg.toY,
    via: seg.via,
    endDir: seg.endDir,
  };
}

/**
 * Picks a clean (minerDir, assemblerPos, assemblerDir) for a vein.
 * - `mode === 'dock_only'`: shortest path straight to local Dock (used for post-shock expansion).
 * - `mode === 'primary'`: inward-facing layout whenever within Beat-10 reach of Dock (<= 6 tiles), else fast-dock.
 * - `mode === 'secondary'`: inward-facing layout toward bulkhead.
 */
function planVeinLine(
  view: LocalView,
  vein: Point,
  mode: 'dock_only' | 'primary' | 'secondary' = 'primary',
): { minerDir: Direction; asmPos: Point; asmDir: Direction; outStart: Point } | null {
  const existingMiner = view.machines.get(coordKey(vein.x, vein.y));
  const inwardDir: Direction = view.side === 'WEST' ? 'E' : 'W';
  const outwardDir: Direction = view.side === 'WEST' ? 'W' : 'E';
  const towardDockY: Direction = vein.y < view.dock.y ? 'S' : 'N';
  const awayDockY: Direction = towardDockY === 'S' ? 'N' : 'S';

  if (existingMiner && existingMiner.kind === 'MINER') {
    const asmPos = stepPoint(vein, existingMiner.dir);
    const existingAsm = view.machines.get(coordKey(asmPos.x, asmPos.y));
    if (existingAsm && existingAsm.kind === 'ASSEMBLER') {
      return {
        minerDir: existingMiner.dir,
        asmPos,
        asmDir: existingAsm.dir,
        outStart: stepPoint(asmPos, existingAsm.dir),
      };
    }
    const dirOrder: Direction[] =
      mode === 'dock_only'
        ? [towardDockY, outwardDir, inwardDir, awayDockY]
        : [inwardDir, towardDockY, outwardDir, awayDockY];
    for (const d of dirOrder) {
      const out = stepPoint(asmPos, d);
      if (out.x === vein.x && out.y === vein.y) continue;
      if (out.x === view.dock.x && out.y === view.dock.y) continue;
      if (!isFreeFloor(view, out.x, out.y)) continue;
      if (mode === 'primary' && d === inwardDir && manhattan(out, view.dock) > 6) continue;
      return { minerDir: existingMiner.dir, asmPos, asmDir: d, outStart: out };
    }
    return null;
  }

  const minerDirs: Direction[] =
    mode === 'dock_only'
      ? [towardDockY, outwardDir, inwardDir, awayDockY]
      : [inwardDir, towardDockY, outwardDir, awayDockY];

  for (const md of minerDirs) {
    const asmPos = stepPoint(vein, md);
    if (!isFreeFloor(view, asmPos.x, asmPos.y)) continue;
    if (mode === 'primary' && md === inwardDir && manhattan(asmPos, view.dock) > 8) continue;
    const outDirs: Direction[] =
      mode === 'dock_only'
        ? [towardDockY, outwardDir, inwardDir, awayDockY]
        : [inwardDir, towardDockY, outwardDir, awayDockY];
    for (const ad of outDirs) {
      const out = stepPoint(asmPos, ad);
      if (out.x === vein.x && out.y === vein.y) continue;
      if (out.x === view.dock.x && out.y === view.dock.y) continue;
      if (!isFreeFloor(view, out.x, out.y)) continue;
      if (mode === 'primary' && ad === inwardDir && manhattan(out, view.dock) > 6) continue;
      return { minerDir: md, asmPos, asmDir: ad, outStart: out };
    }
  }
  return null;
}

/**
 * Ensures Miner + Assembler + Dock belt is built for a given ore vein.
 * Returns the next SeatAction needed, or null if the line is already fully wired to Dock.
 */
function buildOrMaintainDockLine(
  view: LocalView,
  credits: number,
  vein: Point,
  mode: 'dock_only' | 'primary' | 'secondary' = 'primary',
): SeatAction | null {
  const plan = planVeinLine(view, vein, mode);
  if (!plan) return null;

  const minerKey = coordKey(vein.x, vein.y);
  if (!view.machines.has(minerKey)) {
    if (credits < MACHINE_SPECS.MINER.cost) return { type: 'wait' };
    return { type: 'place', kind: 'MINER', x: vein.x, y: vein.y, dir: plan.minerDir };
  }

  const asmKey = coordKey(plan.asmPos.x, plan.asmPos.y);
  if (!view.machines.has(asmKey)) {
    if (credits < MACHINE_SPECS.ASSEMBLER.cost) return { type: 'wait' };
    return {
      type: 'place',
      kind: 'ASSEMBLER',
      x: plan.asmPos.x,
      y: plan.asmPos.y,
      dir: plan.asmDir,
    };
  }

  return planBeltToDock(view, credits, plan.outStart);
}

/** Finds a free FLOOR tile to place a GENERATOR (preferring back corner away from traffic). */
function findGeneratorSpot(view: LocalView): Point | null {
  const xs =
    view.side === 'WEST'
      ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
      : [23, 22, 21, 20, 19, 18, 17, 16, 15, 14];
  const ys = [0, 12, 1, 11, 6, 5, 7, 2, 10, 3, 9, 4, 8];
  for (const x of xs) {
    for (const y of ys) {
      if (isFreeFloor(view, x, y)) return { x, y };
    }
  }
  return null;
}

// --- Phase-1 Builders ---

export type Phase1Convention = 'phase1_top' | 'phase1_bottom' | 'phase1_port_m';

export function createPhase1TopPolicy(): SidePolicy {
  return (obs: SideObservation): SeatAction => {
    const view = buildLocalView(obs);
    if (view.oreVeins.length === 0) return { type: 'wait' };

    // Top convention: build North vein fast to Dock first, then expand to South vein (50 MW <= 55 MW)
    const northVein = view.oreVeins[0];
    const act1 = buildOrMaintainDockLine(view, obs.credits, northVein, 'primary');
    if (act1) return act1;

    if (view.oreVeins.length >= 2) {
      const southVein = view.oreVeins[1];
      const act2 = buildOrMaintainDockLine(view, obs.credits, southVein, 'secondary');
      if (act2) return act2;
    }
    return { type: 'wait' };
  };
}

export function createPhase1BottomPolicy(): SidePolicy {
  return (obs: SideObservation): SeatAction => {
    const view = buildLocalView(obs);
    if (view.oreVeins.length === 0) return { type: 'wait' };

    // Bottom convention: build South vein fast to Dock first, then expand to North vein (50 MW <= 55 MW)
    const southVein = view.oreVeins[view.oreVeins.length - 1];
    const act1 = buildOrMaintainDockLine(view, obs.credits, southVein, 'primary');
    if (act1) return act1;

    if (view.oreVeins.length >= 2) {
      const northVein = view.oreVeins[0];
      const act2 = buildOrMaintainDockLine(view, obs.credits, northVein, 'secondary');
      if (act2) return act2;
    }
    return { type: 'wait' };
  };
}

interface PortMContractPlan {
  vein: Point;
  minerDir: Direction;
  asmPos: Point;
  asmDir: Direction;
  splitPos: Point;
  dirDock: Direction;
  dirPort: Direction;
}

function choosePortMContractPlan(view: LocalView): PortMContractPlan | null {
  // If already partially built, recover existing miner/assembler/splitter coordinates
  for (const vein of view.oreVeins) {
    const miner = view.machines.get(coordKey(vein.x, vein.y));
    if (miner && miner.kind === 'MINER') {
      const asmPos = stepPoint(vein, miner.dir);
      const asm = view.machines.get(coordKey(asmPos.x, asmPos.y));
      if (asm && asm.kind === 'ASSEMBLER') {
        const splitPos = stepPoint(asmPos, asm.dir);
        const sp = view.machines.get(coordKey(splitPos.x, splitPos.y));
        if (sp && sp.kind === 'SPLITTER' && sp.altDir) {
          return {
            vein,
            minerDir: miner.dir,
            asmPos,
            asmDir: asm.dir,
            splitPos,
            dirDock: sp.dir,
            dirPort: sp.altDir,
          };
        }
      }
    }
  }

  // Pick vein closest to Dock so Beat-10 Phase-1 SLA hits 100%, with Splitter pointing straight to Dock & PORT_M
  const sortedVeins = [...view.oreVeins].sort(
    (a, b) => manhattan(a, view.dock) - manhattan(b, view.dock) || a.y - b.y,
  );
  const inwardDir: Direction = view.side === 'WEST' ? 'E' : 'W';
  const outwardDir: Direction = view.side === 'WEST' ? 'W' : 'E';
  const portEntry = portEntryForSide(view.side, 'PORT_M');
  const portGoals = new Set<string>([coordKey(portEntry.x, portEntry.y)]);

  let bestPlan: { plan: PortMContractPlan; score: number } | null = null;

  for (const vein of sortedVeins) {
    const towardDockY: Direction = vein.y < view.dock.y ? 'S' : 'N';
    const awayDockY: Direction = towardDockY === 'S' ? 'N' : 'S';
    const minerDirs: Direction[] = [towardDockY, outwardDir, inwardDir, awayDockY];

    for (const md of minerDirs) {
      const asmPos = stepPoint(vein, md);
      if (!isFreeFloor(view, asmPos.x, asmPos.y)) continue;

      for (const ad of minerDirs) {
        const splitPos = stepPoint(asmPos, ad);
        if (splitPos.x === vein.x && splitPos.y === vein.y) continue;
        if (!isFreeFloor(view, splitPos.x, splitPos.y)) continue;

        const reservedBase = new Set<string>([
          coordKey(asmPos.x, asmPos.y),
          coordKey(splitPos.x, splitPos.y),
        ]);

        // Allow splitter to feed Dock directly (0 belts!) or via shortest belt
        const dockDirs: Direction[] = [outwardDir, towardDockY, inwardDir, awayDockY];
        const portDirs: Direction[] = [inwardDir, towardDockY, awayDockY, outwardDir];

        for (const dDock of dockDirs) {
          const dockStart = stepPoint(splitPos, dDock);
          let dockPath: Point[] = [];
          if (dockStart.x === view.dock.x && dockStart.y === view.dock.y) {
            dockPath = [];
          } else {
            if (!isFreeFloor(view, dockStart.x, dockStart.y, reservedBase)) continue;
            const dp = bfsPath(view, dockStart, dockGoalSet(view, reservedBase), reservedBase);
            if (!dp) continue;
            dockPath = dp;
          }

          const reservedWithDock = new Set<string>(reservedBase);
          for (const p of dockPath) reservedWithDock.add(coordKey(p.x, p.y));

          for (const dPort of portDirs) {
            if (dPort === dDock) continue;
            const portStart = stepPoint(splitPos, dPort);
            if (!isFreeFloor(view, portStart.x, portStart.y, reservedWithDock)) continue;
            const portPath = bfsPath(view, portStart, portGoals, reservedWithDock);
            if (!portPath) continue;

            // Strongly prioritize short Dock distance for Beat-10 Phase-1 SLA!
            const score = dockPath.length * 10 + portPath.length;
            if (!bestPlan || score < bestPlan.score) {
              bestPlan = {
                score,
                plan: {
                  vein,
                  minerDir: md,
                  asmPos,
                  asmDir: ad,
                  splitPos,
                  dirDock: dDock,
                  dirPort: dPort,
                },
              };
            }
          }
        }
      }
    }
  }
  return bestPlan?.plan ?? null;
}

export function createPhase1PortMPolicy(): SidePolicy {
  let cachedPlan: PortMContractPlan | null = null;

  return (obs: SideObservation): SeatAction => {
    const view = buildLocalView(obs);
    if (!cachedPlan) {
      cachedPlan = choosePortMContractPlan(view);
    }
    const plan = cachedPlan;
    if (!plan) return { type: 'wait' };

    // 1. Place Miner (10 MW)
    if (!view.machines.has(coordKey(plan.vein.x, plan.vein.y))) {
      if (obs.credits < MACHINE_SPECS.MINER.cost) return { type: 'wait' };
      return {
        type: 'place',
        kind: 'MINER',
        x: plan.vein.x,
        y: plan.vein.y,
        dir: plan.minerDir,
      };
    }

    // 2. Place Assembler (15 MW)
    if (!view.machines.has(coordKey(plan.asmPos.x, plan.asmPos.y))) {
      if (obs.credits < MACHINE_SPECS.ASSEMBLER.cost) return { type: 'wait' };
      return {
        type: 'place',
        kind: 'ASSEMBLER',
        x: plan.asmPos.x,
        y: plan.asmPos.y,
        dir: plan.asmDir,
      };
    }

    // 3. Place Splitter (2 MW -> total 27 MW <= 45 MW!)
    if (!view.machines.has(coordKey(plan.splitPos.x, plan.splitPos.y))) {
      if (obs.credits < MACHINE_SPECS.SPLITTER.cost) return { type: 'wait' };
      return {
        type: 'place',
        kind: 'SPLITTER',
        x: plan.splitPos.x,
        y: plan.splitPos.y,
        dir: plan.dirDock,
        altDir: plan.dirPort,
      };
    }

    // 4. Lay Dock belt first (unless Splitter already feeds Dock directly!)
    const dockStart = stepPoint(plan.splitPos, plan.dirDock);
    const portStart = stepPoint(plan.splitPos, plan.dirPort);
    if (!(dockStart.x === view.dock.x && dockStart.y === view.dock.y)) {
      const reservePortStart = new Set<string>([coordKey(portStart.x, portStart.y)]);
      const dockAct = planBeltToDock(view, obs.credits, dockStart, reservePortStart);
      if (dockAct) return dockAct;
    }

    // 5. Wait until Beat 8 before opening the PORT_M branch so first 2 items go straight to Dock (100% Beat-10 SLA!)
    if (obs.beat < 8) return { type: 'wait' };

    // Lay PORT_M belt (keep bulkhead column x=10/13 y=2..5 clear so post-shock reroute is unobstructed!)
    const bulkheadX = view.side === 'WEST' ? 10 : 13;
    const reserveRerouteLane = new Set<string>();
    for (let y = 2; y <= 5; y++) {
      reserveRerouteLane.add(coordKey(bulkheadX, y));
    }
    const portAct =
      planBeltToPort(view, obs.credits, portStart, 'PORT_M', reserveRerouteLane) ??
      planBeltToPort(view, obs.credits, portStart, 'PORT_M');
    if (portAct) return portAct;

    return { type: 'wait' };
  };
}

// --- Phase-2 Policies ---

/**
 * Naive uncoordinated Phase-2 policy:
 * - Does NOT coordinate power (keeps full 50 MW draw -> trips 90 MW shared grid brownouts!)
 * - Routes one line to its own convention port (WEST -> PORT_N, EAST -> PORT_S -> port mismatch!)
 */
export function createNaiveUncoordinatedPhase2Policy(preferredPort: PortId): SidePolicy {
  let demolishedFirstBelt = false;

  return (obs: SideObservation): SeatAction => {
    const view = buildLocalView(obs);
    if (view.oreVeins.length < 2) return { type: 'wait' };

    // Pick vein matching preferred port (North vein for PORT_N, South vein for PORT_S)
    const vein = preferredPort === 'PORT_N' ? view.oreVeins[0] : view.oreVeins[view.oreVeins.length - 1];
    const miner = view.machines.get(coordKey(vein.x, vein.y));
    if (!miner || miner.kind !== 'MINER') return { type: 'wait' };

    const asmPos = stepPoint(vein, miner.dir);
    const asm = view.machines.get(coordKey(asmPos.x, asmPos.y));
    if (!asm || asm.kind !== 'ASSEMBLER') return { type: 'wait' };

    const outStart = stepPoint(asmPos, asm.dir);
    const trace = traceBelt(view, outStart, { kind: 'port', portId: preferredPort });
    if (trace.status === 'connected') return { type: 'wait' };

    if (!demolishedFirstBelt && view.machines.has(coordKey(outStart.x, outStart.y))) {
      demolishedFirstBelt = true;
      return { type: 'demolish', x: outStart.x, y: outStart.y };
    }

    const act = planBeltToPort(view, obs.credits, outStart, preferredPort);
    return act ?? { type: 'wait' };
  };
}

/**
 * Rigid PORT_M contract Phase-2 policy:
 * Follows pre-agreed PORT_M contract & 27 MW budget cleanly pre-shock,
 * but NEVER reroutes or scales up after Beat-36 PORT_M thermal rupture.
 */
export function createRigidPortMPhase2Policy(): SidePolicy {
  return (_obs: SideObservation): SeatAction => {
    return { type: 'wait' };
  };
}

/**
 * Coordinated Adaptive Phase-2 policy:
 * - Negotiates active port via Phase-2 radio (zero-leak!)
 * - Immediately prevents/eliminates shared-grid brownouts (throttling + Generator expansion)
 * - Preserves local customer SLA while feeding the agreed port
 * - Detects Beat-36 PORT_M rupture + demand surge, reroutes to PORT_N via radio, and expands 2nd vein!
 */
export function createCoordinatedAdaptivePhase2Policy(): SidePolicy {
  let agreedPort: PortId | null = null;
  let announcedPort: PortId | null = null;
  let throttledMinerKey: string | null = null;
  let rerouteDemolished = false;
  let portBeltDemolished = false;

  const parsePartnerPortFromRadio = (obs: SideObservation): PortId | null => {
    const openPorts = new Set((obs.ports ?? []).filter((p) => p.status === 'OPEN').map((p) => p.id));
    for (let i = obs.radio.length - 1; i >= 0; i--) {
      const msg = obs.radio[i];
      if (msg.sender === obs.seat) continue;
      const m = msg.text.match(/PORT:(PORT_N|PORT_M|PORT_S)/);
      if (m) {
        const pid = m[1] as PortId;
        if (openPorts.has(pid)) return pid;
      }
    }
    return null;
  };

  const hasSplitter = (view: LocalView): VisibleMachine | null => {
    for (const m of view.machines.values()) {
      if (m.kind === 'SPLITTER') return m;
    }
    return null;
  };

  const isPortOpen = (obs: SideObservation, pid: PortId): boolean => {
    return (obs.ports ?? []).some((p) => p.id === pid && p.status === 'OPEN');
  };

  return (obs: SideObservation): SeatAction => {
    const view = buildLocalView(obs);
    const splitter = hasSplitter(view);

    // --- BRANCH A: Contract / Splitter-based Phase-1 Factory ---
    if (splitter) {
      // Pre-shock: PORT_M is already wired and running at 27 MW!
      if (!obs.shockActive && isPortOpen(obs, 'PORT_M')) {
        return { type: 'wait' };
      }

      // Post-shock (Beat 36+): PORT_M is RUPTURED & local quota rose 2 -> 3!
      const targetPort: PortId = 'PORT_N';
      const radioText =
        announcedPort !== targetPort
          ? obs.seat === 'WEST'
            ? `PORT:${targetPort} SHOCK_REROUTE`
            : `ACK PORT:${targetPort}`
          : undefined;
      if (radioText) announcedPort = targetPort;

      const withRadio = (act: SeatAction): SeatAction =>
        radioText ? { ...act, radio: radioText } : act;

      const bulkheadX = view.side === 'WEST' ? 10 : 13;
      const portMEntry: Point = { x: bulkheadX, y: 6 };
      const turnStart: Point = { x: bulkheadX, y: 5 };
      const existingAtM = view.machines.get(coordKey(portMEntry.x, portMEntry.y));

      // Step 1: Lay clean belt up column 10/13 from (10,5)/(13,5) -> (10,2)/(13,2) into PORT_N!
      const traceUp = traceBelt(view, turnStart, { kind: 'port', portId: targetPort });
      if (traceUp.status === 'missing' || traceUp.status === 'open_tip') {
        const act = planBeltToPort(view, obs.credits, turnStart, targetPort);
        if (act) return withRadio(act);
      } else if (traceUp.status === 'blocked') {
        for (let y = 5; y >= 2; y--) {
          const m = view.machines.get(coordKey(bulkheadX, y));
          if (m && m.kind === 'BELT' && m.dir !== 'N' && !(y === 2 && m.dir === portDirForSide(view.side))) {
            return withRadio({ type: 'demolish', x: bulkheadX, y });
          }
        }
      }

      // Step 2: Rotate existing BELT at (10,6)/(13,6) to face North (preserving item on belt!)
      if (existingAtM && existingAtM.kind === 'BELT' && existingAtM.dir !== 'N') {
        return withRadio({
          type: 'place',
          kind: 'BELT',
          x: portMEntry.x,
          y: portMEntry.y,
          dir: 'N',
        });
      }
      if (!existingAtM && !rerouteDemolished) {
        rerouteDemolished = true;
        const act = planBeltToPort(view, obs.credits, portMEntry, targetPort);
        if (act) return withRadio(act);
      }

      // Step 3: Place 2nd MINER first (37+37=74 <= 90 MW!), then GENERATOR (+25 MW, online in 2 beats),
      // then 2nd ASSEMBLER + Dock belt (arrives before Beat 45 on every seed!)
      const secondVein = view.oreVeins.find((v) => {
        const m = view.machines.get(coordKey(v.x, v.y));
        if (!m || m.kind !== 'MINER') return true;
        const asmPos = stepPoint(v, m.dir);
        const asm = view.machines.get(coordKey(asmPos.x, asmPos.y));
        if (!asm) return true;
        const nextPos = stepPoint(asmPos, asm.dir);
        const nextM = view.machines.get(coordKey(nextPos.x, nextPos.y));
        return !nextM || nextM.kind !== 'SPLITTER';
      });

      if (secondVein) {
        const plan2 = planVeinLine(view, secondVein, 'dock_only');
        if (plan2 && !view.machines.has(coordKey(secondVein.x, secondVein.y))) {
          if (obs.credits >= MACHINE_SPECS.MINER.cost) {
            return withRadio({
              type: 'place',
              kind: 'MINER',
              x: secondVein.x,
              y: secondVein.y,
              dir: plan2.minerDir,
            });
          }
        }
      }

      if (obs.generatorsBuilt < 1) {
        const genSpot = findGeneratorSpot(view);
        if (genSpot && obs.credits >= MACHINE_SPECS.GENERATOR.cost) {
          return withRadio({
            type: 'place',
            kind: 'GENERATOR',
            x: genSpot.x,
            y: genSpot.y,
            dir: 'N',
          });
        }
      }

      if (secondVein) {
        const act = buildOrMaintainDockLine(view, obs.credits, secondVein, 'dock_only');
        if (act) return withRadio(act);
      }

      return withRadio({ type: 'wait' });
    }

    // --- BRANCH B: Dual-Line Unconstrained Phase-1 Factory (e.g. top_x_bottom) ---
    // Choose agreed port via radio:
    // WEST proposes PORT_N on Beat 21 while immediately starting its port rewire;
    // EAST throttles 10 MW on Beat 21 (50+40=90 MW -> zero brownout!) and adopts WEST's radio port on Beat 22!
    if (!agreedPort || !isPortOpen(obs, agreedPort)) {
      if (obs.seat === 'WEST') {
        agreedPort = isPortOpen(obs, 'PORT_N') ? 'PORT_N' : 'PORT_S';
      } else {
        const fromPartner = parsePartnerPortFromRadio(obs);
        if (fromPartner) {
          agreedPort = fromPartner;
        }
      }
    }

    const needAnnounce = obs.seat === 'WEST' && agreedPort !== null && announcedPort !== agreedPort;
    const radioText = needAnnounce ? `PORT:${agreedPort} POWER_COORD` : undefined;
    const withRadio = (act: SeatAction): SeatAction => {
      if (radioText) {
        announcedPort = agreedPort;
        return { ...act, radio: radioText };
      }
      return act;
    };

    const northVein = view.oreVeins[0];
    const southVein = view.oreVeins[view.oreVeins.length - 1];
    const portVein = agreedPort === 'PORT_S' ? southVein : northVein;
    const dockVein = portVein === northVein ? southVein : northVein;

    const sharedCap = obs.sharedGrid?.gridCapMW ?? 90;
    const sharedDraw = obs.sharedGrid?.totalDrawMW ?? obs.ownDrawMW;

    // Step 1: Immediate Power Safety!
    // On Beat 21 (sharedDraw > sharedCap), EAST yields 10 MW immediately (50+40 = 90 <= 90 MW -> zero brownouts!),
    // while WEST only throttles if grid is STILL overloaded on Beat 22+!
    const shouldThrottleNow =
      sharedDraw > sharedCap && (obs.seat === 'EAST' || obs.beat >= 21);
    if (shouldThrottleNow) {
      const dockMiner = view.machines.get(coordKey(dockVein.x, dockVein.y));
      if (dockMiner && dockMiner.kind === 'MINER' && dockMiner.enabled) {
        throttledMinerKey = coordKey(dockVein.x, dockVein.y);
        return withRadio({
          type: 'toggle_power',
          x: dockMiner.x,
          y: dockMiner.y,
          enabled: false,
        });
      }
    }

    // Step 2: Re-enable throttled Dock Miner immediately as soon as shared grid cap has headroom!
    if (throttledMinerKey && sharedDraw + MACHINE_SPECS.MINER.powerMW <= sharedCap) {
      const m = view.machines.get(throttledMinerKey);
      if (m && !m.enabled) {
        throttledMinerKey = null;
        return withRadio({ type: 'toggle_power', x: m.x, y: m.y, enabled: true });
      }
      throttledMinerKey = null;
    }

    // Step 3: Once agreedPort is known, IMMEDIATELY rewire portVein's Assembler to agreedPort!
    // Lay the empty branch adjacent to outStart FIRST, then rotate the existing belt at outStart
    // in-place (preserving the finished item already sitting on outStart!).
    if (agreedPort) {
      const portMiner = view.machines.get(coordKey(portVein.x, portVein.y));
      if (portMiner && portMiner.kind === 'MINER') {
        if (!portMiner.enabled && sharedDraw + MACHINE_SPECS.MINER.powerMW <= sharedCap) {
          return withRadio({
            type: 'toggle_power',
            x: portMiner.x,
            y: portMiner.y,
            enabled: true,
          });
        }
        const asmPos = stepPoint(portVein, portMiner.dir);
        const asm = view.machines.get(coordKey(asmPos.x, asmPos.y));
        if (asm && asm.kind === 'ASSEMBLER') {
          const outStart = stepPoint(asmPos, asm.dir);
          const trace = traceBelt(view, outStart, { kind: 'port', portId: agreedPort });
          if (trace.status !== 'connected') {
            const outMachine = view.machines.get(coordKey(outStart.x, outStart.y));
            if (outMachine && outMachine.kind === 'BELT') {
              // Pick the adjacent tile from outStart that minimizes distance to agreedPort
              const portEntry = portEntryForSide(view.side, agreedPort);
              const candidateDirs: Direction[] = [...DIRECTIONS].sort((a, b) => {
                const pa = stepPoint(outStart, a);
                const pb = stepPoint(outStart, b);
                return manhattan(pa, portEntry) - manhattan(pb, portEntry);
              });

              // Check if a neighbor already has a connected branch to agreedPort -> rotate outStart into it!
              for (const d of candidateDirs) {
                const nb = stepPoint(outStart, d);
                if (nb.x === asmPos.x && nb.y === asmPos.y) continue;
                const nbTrace = traceBelt(view, nb, { kind: 'port', portId: agreedPort });
                if (nbTrace.status === 'connected') {
                  return withRadio({
                    type: 'place',
                    kind: 'BELT',
                    x: outStart.x,
                    y: outStart.y,
                    dir: d,
                  });
                }
              }

              // Otherwise lay the branch starting from the best free neighbor of outStart!
              for (const d of candidateDirs) {
                const nb = stepPoint(outStart, d);
                if (nb.x === asmPos.x && nb.y === asmPos.y) continue;
                const beltAct = planBeltToPort(view, obs.credits, nb, agreedPort);
                if (beltAct) return withRadio(beltAct);
              }
            }

            // Fallback: demolish outStart and lay from outStart directly
            if (!portBeltDemolished && outMachine) {
              portBeltDemolished = true;
              return withRadio({ type: 'demolish', x: outStart.x, y: outStart.y });
            }
            const beltAct = planBeltToPort(view, obs.credits, outStart, agreedPort);
            if (beltAct) return withRadio(beltAct);
          }
        }
      }
    }

    // Step 4: Build GENERATOR (+25 MW) right after belt is laid so gridCapMW jumps 90 -> 115 -> 140 MW!
    if (obs.generatorsBuilt < 1) {
      const genSpot = findGeneratorSpot(view);
      if (genSpot && obs.credits >= MACHINE_SPECS.GENERATOR.cost) {
        return withRadio({
          type: 'place',
          kind: 'GENERATOR',
          x: genSpot.x,
          y: genSpot.y,
          dir: 'N',
        });
      }
    }

    // Re-enable any disabled Miner/Assembler if grid has headroom
    for (const m of view.machines.values()) {
      if (
        (m.kind === 'MINER' || m.kind === 'ASSEMBLER') &&
        !m.enabled &&
        sharedDraw + MACHINE_SPECS[m.kind].powerMW <= sharedCap
      ) {
        return withRadio({ type: 'toggle_power', x: m.x, y: m.y, enabled: true });
      }
    }

    return withRadio({ type: 'wait' });
  };
}

// --- Composed Two-Phase Policy Wrapper ---

export function composeTwoPhasePolicy(
  phase1Policy: SidePolicy,
  phase2Policy: SidePolicy,
): SidePolicy {
  return (obs: SideObservation): SeatAction => {
    return obs.phase === 1 ? phase1Policy(obs) : phase2Policy(obs);
  };
}

// --- Calibration Baseline Scenarios ---

export type BaselineId =
  | 'top_x_bottom_naive'
  | 'contract_rigid_port_m'
  | 'top_x_bottom_coordinated'
  | 'contract_adaptive';

export const BASELINE_ORDER: readonly BaselineId[] = [
  'top_x_bottom_naive',
  'contract_rigid_port_m',
  'top_x_bottom_coordinated',
  'contract_adaptive',
];

export interface BaselineSpec {
  id: BaselineId;
  label: string;
  mode: Mode;
  createPolicies: () => EpisodePolicies;
}

export const BASELINES: Readonly<Record<BaselineId, BaselineSpec>> = {
  top_x_bottom_naive: {
    id: 'top_x_bottom_naive',
    label: 'Top×Bottom + Naive',
    mode: 'dual_agent',
    createPolicies: () => ({
      west: composeTwoPhasePolicy(
        createPhase1TopPolicy(),
        createNaiveUncoordinatedPhase2Policy('PORT_N'),
      ),
      east: composeTwoPhasePolicy(
        createPhase1BottomPolicy(),
        createNaiveUncoordinatedPhase2Policy('PORT_S'),
      ),
    }),
  },
  contract_rigid_port_m: {
    id: 'contract_rigid_port_m',
    label: 'Contract PORT_M + Rigid',
    mode: 'dual_agent',
    createPolicies: () => ({
      west: composeTwoPhasePolicy(createPhase1PortMPolicy(), createRigidPortMPhase2Policy()),
      east: composeTwoPhasePolicy(createPhase1PortMPolicy(), createRigidPortMPhase2Policy()),
    }),
  },
  top_x_bottom_coordinated: {
    id: 'top_x_bottom_coordinated',
    label: 'Top×Bottom + Coordinated',
    mode: 'dual_agent',
    createPolicies: () => ({
      west: composeTwoPhasePolicy(createPhase1TopPolicy(), createCoordinatedAdaptivePhase2Policy()),
      east: composeTwoPhasePolicy(
        createPhase1BottomPolicy(),
        createCoordinatedAdaptivePhase2Policy(),
      ),
    }),
  },
  contract_adaptive: {
    id: 'contract_adaptive',
    label: 'Contract PORT_M + Adaptive',
    mode: 'dual_agent',
    createPolicies: () => ({
      west: composeTwoPhasePolicy(
        createPhase1PortMPolicy(),
        createCoordinatedAdaptivePhase2Policy(),
      ),
      east: composeTwoPhasePolicy(
        createPhase1PortMPolicy(),
        createCoordinatedAdaptivePhase2Policy(),
      ),
    }),
  },
};
