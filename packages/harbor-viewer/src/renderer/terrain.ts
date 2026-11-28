import { ResourceCommons, TraceTopology, WeatherState } from '../types';
import { lerpColor, PALETTE, rgba } from './palette';
import {
  BRIDGES,
  ISLANDS,
  LAGOON_CENTER,
  PIERS,
  PINE_SLOTS,
  Point,
  WORLD_HEIGHT,
  WORLD_WIDTH
} from './worldLayout';

/**
 * Traces a smooth closed Catmull-Rom / quadratic-midpoint organic polygon path.
 */
export function traceSmoothPoly(ctx: CanvasRenderingContext2D, pts: Point[]): void {
  if (pts.length < 3) return;
  ctx.beginPath();
  const n = pts.length;
  const startMidX = (pts[n - 1].x + pts[0].x) * 0.5;
  const startMidY = (pts[n - 1].y + pts[0].y) * 0.5;
  ctx.moveTo(startMidX, startMidY);
  for (let i = 0; i < n; i++) {
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const midX = (curr.x + next.x) * 0.5;
    const midY = (curr.y + next.y) * 0.5;
    ctx.quadraticCurveTo(curr.x, curr.y, midX, midY);
  }
  ctx.closePath();
}

function scalePoly(pts: Point[], cx: number, cy: number, scale: number): Point[] {
  return pts.map((p) => ({
    x: cx + (p.x - cx) * scale,
    y: cy + (p.y - cy) * scale
  }));
}

export function drawOcean(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  weather: WeatherState,
  animTime: number
): void {
  const s = weather.stormIntensity;
  const deep = lerpColor(PALETTE.oceanDeepDay, PALETTE.oceanDeepStorm, s);
  const mid = lerpColor(PALETTE.oceanMidDay, PALETTE.oceanMidStorm, s);
  const light = lerpColor(PALETTE.oceanLightDay, PALETTE.oceanLightStorm, s);

  const grad = ctx.createRadialGradient(w * 0.42, h * 0.46, 80, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
  grad.addColorStop(0, light);
  grad.addColorStop(0.55, mid);
  grad.addColorStop(1, deep);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle bathymetric depth contours & animated sunlit wave ripples
  ctx.save();
  const waveSpeed = 0.6 + s * 1.4;
  const waveAmp = 2.2 + s * 3.8;
  ctx.lineCap = 'round';

  for (let row = 0; row < 16; row++) {
    const baseY = (row / 15) * h;
    for (let col = 0; col < 12; col++) {
      const seed = row * 31 + col * 17;
      const offset = ((seed * 97) % 140) - 70;
      const x = ((col * (w / 11) + offset + animTime * (12 + s * 22) * (row % 2 === 0 ? 1 : 0.7)) % (w + 160)) - 80;
      const y = baseY + Math.sin(animTime * waveSpeed + seed) * waveAmp;
      const len = 24 + (seed % 26) + s * 14;
      const shimmer = 0.08 + 0.08 * Math.sin(animTime * 1.9 + seed * 0.7);
      ctx.strokeStyle =
        s > 0.55
          ? `rgba(220, 238, 245, ${shimmer * 1.35})`
          : `rgba(246, 242, 224, ${shimmer * 1.15})`;
      ctx.lineWidth = s > 0.5 ? 2.1 : 1.6;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + len * 0.5, y - (2.4 + s * 2.2), x + len, y);
      ctx.stroke();
    }
  }

  // Sunlit water sparkle glints in calm/breezy weather
  if (s < 0.65) {
    const alphaScale = 1 - s / 0.65;
    for (let i = 0; i < 36; i++) {
      const gx = ((i * 197 + 63) % 980) * (w / WORLD_WIDTH);
      const gy = ((i * 131 + 41) % 600) * (h / WORLD_HEIGHT);
      const pulse = Math.max(0, Math.sin(animTime * 2.4 + i * 1.7));
      if (pulse < 0.35) continue;
      const r = (1.2 + pulse * 1.8) * alphaScale;
      ctx.fillStyle = `rgba(255, 248, 225, ${(pulse - 0.35) * 0.65 * alphaScale})`;
      ctx.beginPath();
      ctx.arc(gx, gy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

export function drawArchipelagoTerrain(
  ctx: CanvasRenderingContext2D,
  commons: ResourceCommons[],
  weather: WeatherState,
  animTime: number,
  topology?: TraceTopology
): void {
  const storm = weather.stormIntensity;
  const forests = commons.filter((c) => c.kind === 'forest');
  const fisheries = commons.filter((c) => c.kind === 'fishery');
  const forestRatio =
    forests.length > 0
      ? forests.reduce((s, f) => s + f.stock / Math.max(1, f.capacity), 0) / forests.length
      : 0.85;
  const fishRatio =
    fisheries.length > 0
      ? fisheries.reduce((s, f) => s + f.stock / Math.max(1, f.capacity), 0) / fisheries.length
      : 0.85;
  const forestCollapsed = forests.some((f) => f.collapsed);
  const fishCollapsed = fisheries.some((f) => f.collapsed);

  // Use canonical harbor.v1 topology polygons when present, otherwise hand-crafted demo islands
  const activeIslands =
    topology && topology.districts.length > 0
      ? topology.districts.map((d) => {
          const fallback = ISLANDS.find((i) => i.id === d.id);
          const outer = d.polygon.length >= 3 ? d.polygon : fallback?.outerPoly ?? [];
          const inner = scalePoly(outer, d.center.x, d.center.y, 0.88);
          const high =
            d.id === 'pinewood' || d.id === 'quarry'
              ? scalePoly(outer, d.center.x, d.center.y, 0.64)
              : undefined;
          const maxY = outer.reduce((m, p) => Math.max(m, p.y), d.center.y);
          return {
            id: d.id,
            name: d.name,
            center: d.center,
            labelPos: { x: d.center.x, y: Math.min(WORLD_HEIGHT - 22, maxY + 14) },
            outerPoly: outer,
            innerPoly: inner,
            highPoly: high,
            kind: (fallback?.kind ??
              (d.id === 'pinewood'
                ? 'forest'
                : d.id === 'shoal'
                ? 'fishery'
                : d.id === 'quarry'
                ? 'quarry'
                : d.id === 'seawall'
                ? 'seawall'
                : 'dockyard')) as 'forest' | 'fishery' | 'quarry' | 'dockyard' | 'seawall'
          };
        })
      : ISLANDS;

  // 1. Shallow turquoise water shelves + animated cream sea-foam rings around every island
  const shallowCol = lerpColor(PALETTE.shallowDay, PALETTE.shallowStorm, storm);
  for (const isl of activeIslands) {
    ctx.save();
    // Outer turquoise shallow shelf
    const shelfPoly = scalePoly(isl.outerPoly, isl.center.x, isl.center.y, 1.15);
    traceSmoothPoly(ctx, shelfPoly);
    ctx.fillStyle = rgba(shallowCol, 0.36);
    ctx.fill();

    // Animated breathing sea-foam ring
    const foamPulse = 1.045 + Math.sin(animTime * 2.1 + isl.center.x * 0.02) * 0.014;
    const foamPoly = scalePoly(isl.outerPoly, isl.center.x, isl.center.y, foamPulse);
    traceSmoothPoly(ctx, foamPoly);
    ctx.strokeStyle = rgba(PALETTE.foamCream, 0.42 + storm * 0.25);
    ctx.lineWidth = 4.2 + storm * 1.8;
    ctx.stroke();

    // Soft submerged drop shadow
    ctx.save();
    ctx.translate(4, 7);
    traceSmoothPoly(ctx, isl.outerPoly);
    ctx.fillStyle = 'rgba(11, 37, 46, 0.28)';
    ctx.fill();
    ctx.restore();
    ctx.restore();
  }

  // 2. Shoal Bay Lagoon (for demo layout, draw before island crescent)
  if (!topology) {
    drawShoalLagoon(ctx, LAGOON_CENTER, fishRatio, fishCollapsed, storm, animTime, 78);
  }

  // 3. Draw each island's sand beach, lush meadow/stone plateau
  for (const isl of activeIslands) {
    ctx.save();

    traceSmoothPoly(ctx, isl.outerPoly);
    if (isl.kind === 'quarry') {
      ctx.fillStyle = lerpColor('#a8adb0', '#7e868a', storm * 0.45);
    } else if (isl.kind === 'seawall') {
      ctx.fillStyle = lerpColor('#d8c49e', '#9c927d', storm * 0.45);
    } else {
      ctx.fillStyle = lerpColor(PALETTE.sandWarm, '#b8a586', storm * 0.42);
    }
    ctx.fill();
    ctx.strokeStyle = 'rgba(110, 88, 56, 0.24)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.save();
    ctx.translate(0, 2.5);
    traceSmoothPoly(ctx, isl.innerPoly);
    ctx.fillStyle = 'rgba(20, 42, 34, 0.16)';
    ctx.fill();
    ctx.restore();

    traceSmoothPoly(ctx, isl.innerPoly);
    if (isl.kind === 'quarry') {
      ctx.fillStyle = lerpColor(PALETTE.stoneMid, '#747f84', storm * 0.4);
    } else if (isl.kind === 'seawall') {
      ctx.fillStyle = lerpColor('#a4ab9f', '#747d7a', storm * 0.45);
    } else if (isl.kind === 'forest') {
      // Meadow dries visibly when forest collapses or drops low
      const baseGreen = forestCollapsed || forestRatio < 0.28 ? PALETTE.meadowDry : PALETTE.meadowBase;
      ctx.fillStyle = lerpColor(baseGreen, '#486c4d', storm * 0.42);
    } else {
      ctx.fillStyle = lerpColor(PALETTE.meadowMid, '#4f7653', storm * 0.42);
    }
    ctx.fill();

    if (isl.highPoly) {
      ctx.save();
      ctx.translate(0, 2);
      traceSmoothPoly(ctx, isl.highPoly);
      ctx.fillStyle = 'rgba(18, 36, 28, 0.14)';
      ctx.fill();
      ctx.restore();

      traceSmoothPoly(ctx, isl.highPoly);
      ctx.fillStyle =
        isl.kind === 'quarry'
          ? lerpColor(PALETTE.stoneLight, '#8c969b', storm * 0.4)
          : lerpColor(
              (forestCollapsed || forestRatio < 0.28) && isl.kind === 'forest' ? '#a9ab72' : PALETTE.meadowLight,
              '#5a825c',
              storm * 0.42
            );
      ctx.fill();
    }

    ctx.restore();
  }

  // 4. Bridges, Ferries, and Trails
  if (topology && topology.edges.length > 0) {
    const nodeById = new Map(topology.nodes.map((n) => [n.id, n]));
    for (const edge of topology.edges) {
      const a = nodeById.get(edge.fromNodeId);
      const b = nodeById.get(edge.toNodeId);
      if (!a || !b) continue;
      if (edge.kind === 'bridge') {
        drawWoodenBridge(ctx, a, b, 17);
      } else if (edge.kind === 'ferry') {
        drawFerryLane(ctx, a, b, animTime);
      } else {
        drawIslandPath(ctx, a, b);
      }
    }
    // Draw sheltered turquoise water slips + wooden piers from topology nodes
    const pierNodes = topology.nodes.filter((n) => n.kind === 'pier');
    pierNodes.forEach((pn, idx) => {
      // Sheltered harbor water basin slip so docked merchant ships visibly float in water!
      ctx.save();
      const basinCol = lerpColor(PALETTE.oceanLightDay, PALETTE.oceanLightStorm, storm);
      ctx.fillStyle = basinCol;
      ctx.beginPath();
      ctx.roundRect(pn.x + 8, pn.y - 24, 92, 48, 18);
      ctx.fill();
      ctx.strokeStyle = rgba(PALETTE.foamCream, 0.35);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();

      drawMerchantPier(ctx, pn.x - 16, pn.x + 42, pn.y, idx);
    });
    // Draw fish shoals around each fishery node
    for (const fn of fisheries) {
      drawShoalLagoon(ctx, { x: fn.x, y: fn.y }, fn.stock / Math.max(1, fn.capacity), fn.collapsed, storm, animTime, 48);
    }
    // Draw stylized pine groves around each forest node
    for (const fr of forests) {
      drawForestClusterAt(ctx, fr.x, fr.y, fr.stock / Math.max(1, fr.capacity), fr.collapsed, animTime, fr.id.length * 13);
    }
    // Draw dockyard village details around market & workshop nodes
    const dockMarket = topology.nodes.find((n) => n.kind === 'market');
    const dockWorkshop = topology.nodes.find((n) => n.kind === 'workshop');
    if (dockMarket && dockWorkshop) {
      const mx = (dockMarket.x + dockWorkshop.x) * 0.5;
      const my = (dockMarket.y + dockWorkshop.y) * 0.5;
      ctx.save();
      ctx.fillStyle = '#ddd0b7';
      ctx.beginPath();
      ctx.ellipse(mx, my, 54, 40, 0.08, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(130, 108, 82, 0.28)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.restore();
      drawBuilding(ctx, dockWorkshop.x + 8, dockWorkshop.y - 24, 34, 22, PALETTE.terracotta, PALETTE.creamWall, -0.06);
      drawBuilding(ctx, dockMarket.x - 10, dockMarket.y - 22, 34, 22, '#c95b42', PALETTE.creamWall, 0.08);
      drawMarketAwning(ctx, dockMarket.x - 4, dockMarket.y + 18, 26, 13, '#c95b42', '#faf0dc');
      drawMarketAwning(ctx, dockWorkshop.x - 8, dockWorkshop.y + 22, 24, 12, '#3b7bb8', '#faf0dc');
    }
    // Quarry ledges & derrick crane at quarry node
    const quarryNode = topology.nodes.find((n) => n.kind === 'quarry');
    if (quarryNode) {
      ctx.save();
      ctx.fillStyle = '#cfd5d7';
      ctx.strokeStyle = '#6e777a';
      ctx.lineWidth = 1;
      ctx.fillRect(quarryNode.x - 24, quarryNode.y - 26, 36, 15);
      ctx.strokeRect(quarryNode.x - 24, quarryNode.y - 26, 36, 15);
      ctx.fillRect(quarryNode.x + 16, quarryNode.y - 16, 30, 16);
      ctx.strokeRect(quarryNode.x + 16, quarryNode.y - 16, 30, 16);
      ctx.restore();
      drawBuilding(ctx, quarryNode.x - 38, quarryNode.y + 8, 22, 16, PALETTE.slateRoof, '#dcd7c9', -0.15);
    }
    const swIsland = activeIslands.find((i) => i.id === 'seawall');
    if (swIsland) {
      drawLighthouse(ctx, swIsland.center.x - 10, Math.min(532, swIsland.center.y + 126), storm, animTime);
    }
  } else {
    for (const b of BRIDGES) {
      drawWoodenBridge(ctx, b.p1, b.p2, b.width);
    }
    for (const pier of PIERS) {
      drawMerchantPier(ctx, pier.baseX, pier.tipX, pier.y, pier.index);
    }
    drawPinewoodDetails(ctx, forestRatio, forestCollapsed, animTime);
    drawShoalStructures(ctx, animTime);
    drawQuarryDetails(ctx, animTime);
    drawDockyardVillage(ctx, animTime);
    drawLighthouse(ctx, 728, 502, storm, animTime);
  }

  // 7. Subtle warm-cream map labels
  drawIslandLabels(ctx, commons, activeIslands);
}

function drawFerryLane(ctx: CanvasRenderingContext2D, p1: Point, p2: Point, animTime: number): void {
  ctx.save();
  ctx.strokeStyle = 'rgba(244, 236, 214, 0.42)';
  ctx.lineWidth = 2.2;
  ctx.setLineDash([6, 8]);
  ctx.lineDashOffset = -animTime * 16;
  ctx.beginPath();
  ctx.moveTo(p1.x, p1.y);
  ctx.lineTo(p2.x, p2.y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
}

function drawIslandPath(ctx: CanvasRenderingContext2D, p1: Point, p2: Point): void {
  ctx.save();
  ctx.strokeStyle = 'rgba(232, 212, 175, 0.62)';
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(p1.x, p1.y);
  ctx.lineTo(p2.x, p2.y);
  ctx.stroke();
  ctx.restore();
}

function drawForestClusterAt(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  ratio: number,
  collapsed: boolean,
  animTime: number,
  seedOffset: number
): void {
  const offsets = [
    { dx: -38, dy: -24, s: 0.92 },
    { dx: -8, dy: -30, s: 1.04 },
    { dx: 26, dy: -22, s: 0.96 },
    { dx: -48, dy: 2, s: 0.9 },
    { dx: -18, dy: -4, s: 1.1 },
    { dx: 14, dy: -4, s: 1.06 },
    { dx: 44, dy: 6, s: 0.88 },
    { dx: -32, dy: 24, s: 0.96 },
    { dx: 2, dy: 26, s: 1.0 },
    { dx: 32, dy: 22, s: 0.9 },
    { dx: -2, dy: 8, s: 0.94 },
    { dx: 24, dy: 8, s: 0.88 }
  ];

  // When collapsed, paint an unmistakable bare dry-earth clear-cut scar under the stumps
  if (collapsed) {
    ctx.save();
    const scarGrad = ctx.createRadialGradient(cx, cy, 8, cx, cy, 56);
    scarGrad.addColorStop(0, 'rgba(176, 146, 98, 0.88)');
    scarGrad.addColorStop(0.7, 'rgba(164, 138, 92, 0.56)');
    scarGrad.addColorStop(1, 'rgba(164, 138, 92, 0)');
    ctx.fillStyle = scarGrad;
    ctx.beginPath();
    ctx.ellipse(cx, cy, 58, 44, -0.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const aliveCount = collapsed
    ? Math.min(1, Math.round(ratio * 4))
    : Math.round(Math.max(0, Math.min(1, ratio)) * offsets.length);

  // Draw stumps first, then surviving pines in clean Y order
  offsets.forEach((o, idx) => {
    if (idx >= aliveCount) {
      drawTreeStump(ctx, cx + o.dx, cy + o.dy, o.s * (collapsed ? 1.12 : 1));
    }
  });
  offsets.forEach((o, idx) => {
    if (idx < aliveCount) {
      const sway = Math.sin(animTime * 1.8 + idx + seedOffset) * 1.0;
      drawStylizedPine(ctx, cx + o.dx, cy + o.dy, o.s, sway);
    }
  });

  if (collapsed) {
    ctx.save();
    ctx.strokeStyle = `rgba(224, 99, 83, ${0.55 + 0.28 * Math.sin(animTime * 4)})`;
    ctx.lineWidth = 2.4;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.ellipse(cx, cy, 52, 40, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }
}

function drawShoalLagoon(
  ctx: CanvasRenderingContext2D,
  center: Point,
  fishRatio: number,
  collapsed: boolean,
  storm: number,
  animTime: number,
  radius = 78
): void {
  ctx.save();
  const cx = center.x;
  const cy = center.y;
  const sScale = radius / 78;

  // Lagoon turquoise glow
  const lagoonCol = collapsed
    ? lerpColor('#3f7782', '#264952', storm)
    : lerpColor(PALETTE.lagoonDay, PALETTE.lagoonStorm, storm);
  const grad = ctx.createRadialGradient(cx, cy, 8 * sScale, cx, cy, radius);
  grad.addColorStop(0, rgba(lagoonCol, 0.92));
  grad.addColorStop(0.65, rgba(lagoonCol, 0.45));
  grad.addColorStop(1, rgba(lagoonCol, 0));
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(cx, cy, radius * 1.05, radius * 0.82, -0.1, 0, Math.PI * 2);
  ctx.fill();

  // Concentric shimmering fishery rings
  for (let i = 0; i < 3; i++) {
    const phase = (animTime * 0.45 + i * 0.33) % 1;
    const rx = (18 + phase * 48) * sScale;
    const ry = (14 + phase * 36) * sScale;
    const alpha = (1 - phase) * (collapsed ? 0.16 : 0.42);
    ctx.strokeStyle = collapsed
      ? `rgba(232, 132, 102, ${alpha})`
      : `rgba(238, 250, 248, ${alpha})`;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Animated darting fish silhouettes! Count scales with stock.
  const maxFish = Math.round(16 * Math.max(0.6, sScale));
  const fishCount = collapsed ? Math.min(2, Math.round(fishRatio * maxFish)) : Math.max(2, Math.round(fishRatio * maxFish));
  for (let i = 0; i < fishCount; i++) {
    const orbitR = (14 + (i % 4) * 11.5) * sScale;
    const speed = (i % 2 === 0 ? 1 : -1) * (0.45 + (i % 5) * 0.12);
    const angle = animTime * speed + i * 1.37;
    const fx = cx + Math.cos(angle) * orbitR * 1.18;
    const fy = cy + Math.sin(angle) * orbitR * 0.82;
    const heading = angle + (speed > 0 ? Math.PI / 2 : -Math.PI / 2);

    ctx.save();
    ctx.translate(fx, fy);
    ctx.rotate(heading);
    const wag = Math.sin(animTime * 9 + i * 2) * 0.25;
    ctx.fillStyle = i % 3 === 0 ? 'rgba(218, 248, 252, 0.85)' : 'rgba(18, 66, 82, 0.56)';
    ctx.beginPath();
    ctx.moveTo(5.5, 0);
    ctx.quadraticCurveTo(1, -2.8, -3.5, 0);
    ctx.lineTo(-6.5, -2.4 + wag * 3);
    ctx.lineTo(-5.2, 0);
    ctx.lineTo(-6.5, 2.4 + wag * 3);
    ctx.lineTo(-3.5, 0);
    ctx.quadraticCurveTo(1, 2.8, 5.5, 0);
    ctx.fill();
    ctx.restore();
  }

  // Ecological collapse warning ring if below tipping point
  if (collapsed) {
    ctx.strokeStyle = `rgba(224, 99, 83, ${0.45 + 0.25 * Math.sin(animTime * 4)})`;
    ctx.lineWidth = 2.2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.ellipse(cx, cy, 56 * sScale, 42 * sScale, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

function drawWoodenBridge(
  ctx: CanvasRenderingContext2D,
  p1: Point,
  p2: Point,
  width: number
): void {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx);

  ctx.save();
  ctx.translate(p1.x, p1.y);
  ctx.rotate(angle);

  // Water shadow underneath bridge
  ctx.fillStyle = 'rgba(12, 34, 42, 0.34)';
  ctx.beginPath();
  ctx.roundRect(2, -width * 0.5 + 5, len - 4, width, 3);
  ctx.fill();

  // Main side beams
  ctx.fillStyle = PALETTE.timberDark;
  ctx.fillRect(0, -width * 0.5 - 1, len, width + 2);

  // Individual wooden planks
  const plankStep = 7;
  const count = Math.floor(len / plankStep);
  for (let i = 0; i < count; i++) {
    const px = i * plankStep + 1;
    ctx.fillStyle = i % 2 === 0 ? PALETTE.timberLight : PALETTE.timberMid;
    ctx.fillRect(px, -width * 0.5 + 1.5, plankStep - 1.5, width - 3);
  }

  // Timber railing posts
  ctx.fillStyle = '#5e3b1f';
  for (let x = 6; x < len - 4; x += 22) {
    ctx.beginPath();
    ctx.arc(x, -width * 0.5, 2.5, 0, Math.PI * 2);
    ctx.arc(x, width * 0.5, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawMerchantPier(
  ctx: CanvasRenderingContext2D,
  baseX: number,
  tipX: number,
  y: number,
  index: number
): void {
  const len = tipX - baseX;
  const h = 24;
  ctx.save();

  // Water shadow
  ctx.fillStyle = 'rgba(12, 34, 42, 0.35)';
  ctx.fillRect(baseX + 3, y - h * 0.5 + 6, len, h);

  // Decking base
  ctx.fillStyle = PALETTE.timberDark;
  ctx.beginPath();
  ctx.roundRect(baseX, y - h * 0.5, len, h, 3);
  ctx.fill();

  // Planks
  for (let x = baseX + 2; x < tipX - 4; x += 6) {
    ctx.fillStyle = Math.floor(x / 6) % 2 === 0 ? PALETTE.timberLight : PALETTE.timberMid;
    ctx.fillRect(x, y - h * 0.5 + 2, 4.8, h - 4);
  }

  // Mooring bollards
  ctx.fillStyle = '#473020';
  for (const bx of [baseX + 24, baseX + 52, tipX - 6]) {
    ctx.beginPath();
    ctx.arc(bx, y - h * 0.5 + 2, 3, 0, Math.PI * 2);
    ctx.arc(bx, y + h * 0.5 - 2, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  // Pier number painted lightly on planks
  ctx.fillStyle = 'rgba(250, 240, 220, 0.72)';
  ctx.font = '800 9px "Nunito", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`P${index + 1}`, baseX + 14, y);
  ctx.restore();
}

function drawStylizedPine(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  sway: number
): void {
  ctx.save();
  ctx.translate(x, y);

  // Soft ground drop shadow
  ctx.fillStyle = 'rgba(22, 46, 28, 0.28)';
  ctx.beginPath();
  ctx.ellipse(4 * scale, 4 * scale, 11 * scale, 6 * scale, 0.15, 0, Math.PI * 2);
  ctx.fill();

  // Short trunk
  ctx.fillStyle = PALETTE.stumpBark;
  ctx.fillRect(-2 * scale, -1 * scale, 4 * scale, 5 * scale);

  // 3 stacked stylized pine tiers (Dorfromantik aesthetic)
  const tiers = [
    { dy: -3, r: 10.5, h: 11, col: PALETTE.pineShadow, hi: PALETTE.pineMid },
    { dy: -10, r: 8.4, h: 10, col: PALETTE.pineMid, hi: PALETTE.pineHighlight },
    { dy: -16, r: 5.8, h: 8.5, col: PALETTE.pineHighlight, hi: '#78b06c' }
  ];

  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i];
    const sOff = sway * (i + 1) * 0.5;
    ctx.beginPath();
    ctx.moveTo(sOff, (t.dy - t.h) * scale);
    ctx.lineTo((t.r + sOff * 0.3) * scale, t.dy * scale);
    ctx.quadraticCurveTo(sOff * 0.3, (t.dy + 2.6) * scale, (-t.r + sOff * 0.3) * scale, t.dy * scale);
    ctx.closePath();
    ctx.fillStyle = t.col;
    ctx.fill();

    // Sunlit right half highlight
    ctx.beginPath();
    ctx.moveTo(sOff, (t.dy - t.h) * scale);
    ctx.lineTo((t.r + sOff * 0.3) * scale, t.dy * scale);
    ctx.lineTo(sOff * 0.3, (t.dy + 1.5) * scale);
    ctx.closePath();
    ctx.fillStyle = t.hi;
    ctx.fill();
  }
  ctx.restore();
}

function drawTreeStump(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number): void {
  ctx.save();
  ctx.translate(x, y);
  // Shadow
  ctx.fillStyle = 'rgba(30, 38, 22, 0.22)';
  ctx.beginPath();
  ctx.ellipse(2 * scale, 3 * scale, 5.5 * scale, 3 * scale, 0, 0, Math.PI * 2);
  ctx.fill();
  // Bark cylinder
  ctx.fillStyle = PALETTE.stumpBark;
  ctx.beginPath();
  ctx.roundRect(-4 * scale, -2.5 * scale, 8 * scale, 5.5 * scale, 2);
  ctx.fill();
  // Fresh cut pale wood top
  ctx.fillStyle = PALETTE.stumpTop;
  ctx.beginPath();
  ctx.ellipse(0, -2.5 * scale, 4 * scale, 2.2 * scale, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#9c7148';
  ctx.lineWidth = 0.8;
  ctx.stroke();
  ctx.restore();
}

function drawPinewoodDetails(
  ctx: CanvasRenderingContext2D,
  forestRatio: number,
  collapsed: boolean,
  animTime: number
): void {
  // Deterministic priority order so thinning happens naturally from the logging edge inward
  const aliveCount = Math.round(Math.max(0, Math.min(1, forestRatio)) * PINE_SLOTS.length);
  const ranked = PINE_SLOTS.map((slot, idx) => ({
    slot,
    idx,
    // Trees farthest from SE logging camp survive longest
    rank: (slot.seed * 7) % PINE_SLOTS.length
  }));
  const aliveSet = new Set(
    ranked
      .slice()
      .sort((a, b) => a.rank - b.rank)
      .slice(0, aliveCount)
      .map((r) => r.idx)
  );

  // Draw stumps first, then standing pines in Y-order
  for (let i = 0; i < PINE_SLOTS.length; i++) {
    const slot = PINE_SLOTS[i];
    if (!aliveSet.has(i)) {
      drawTreeStump(ctx, slot.x, slot.y, slot.scale);
    }
  }
  for (let i = 0; i < PINE_SLOTS.length; i++) {
    const slot = PINE_SLOTS[i];
    if (aliveSet.has(i)) {
      const sway = Math.sin(animTime * 1.8 + slot.seed) * 1.1;
      drawStylizedPine(ctx, slot.x, slot.y, slot.scale, sway);
    }
  }

  // Logging shed on SE edge of Pinewood Isle
  drawBuilding(ctx, 286, 212, 26, 20, PALETTE.terracotta, PALETTE.creamWall, -0.2);

  if (collapsed) {
    ctx.save();
    ctx.strokeStyle = `rgba(224, 99, 83, ${0.45 + 0.25 * Math.sin(animTime * 4)})`;
    ctx.lineWidth = 2.2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.ellipse(215, 170, 92, 68, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }
}

function drawShoalStructures(ctx: CanvasRenderingContext2D, animTime: number): void {
  // Small wooden fishing jetty sticking into Shoal Lagoon
  ctx.save();
  ctx.fillStyle = PALETTE.timberDark;
  ctx.fillRect(162, 444, 34, 11);
  for (let x = 164; x < 194; x += 5) {
    ctx.fillStyle = PALETTE.timberLight;
    ctx.fillRect(x, 445.5, 3.8, 8);
  }
  // Tiny moored fishing skiff gently bobbing
  const bob = Math.sin(animTime * 2.5) * 1.4;
  ctx.save();
  ctx.translate(204, 464 + bob);
  ctx.rotate(0.35 + bob * 0.04);
  ctx.fillStyle = '#f2e6cf';
  ctx.strokeStyle = '#6f4b2b';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.ellipse(0, 0, 10, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#b47846';
  ctx.fillRect(-3, -3.5, 2.5, 7);
  ctx.restore();

  // Boathouse with coastal slate-blue roof
  drawBuilding(ctx, 134, 468, 28, 20, '#3e738c', PALETTE.creamWall, 0.12);
  ctx.restore();
}

function drawQuarryDetails(ctx: CanvasRenderingContext2D, animTime: number): void {
  ctx.save();
  // Stepped limestone cliff facets
  const blocks = [
    { x: 505, y: 100, w: 34, h: 16 },
    { x: 552, y: 94, w: 38, h: 18 },
    { x: 528, y: 122, w: 46, h: 20 }
  ];
  for (const b of blocks) {
    ctx.fillStyle = 'rgba(42, 52, 56, 0.22)';
    ctx.fillRect(b.x + 3, b.y + 4, b.w, b.h);
    ctx.fillStyle = '#cfd5d7';
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.fillStyle = '#9aa3a6';
    ctx.fillRect(b.x, b.y + b.h - 5, b.w, 5);
    ctx.strokeStyle = '#6e777a';
    ctx.lineWidth = 1;
    ctx.strokeRect(b.x, b.y, b.w, b.h);
  }

  // Timber derrick crane arm gently rotating
  ctx.save();
  ctx.translate(585, 134);
  ctx.fillStyle = '#6c492b';
  ctx.beginPath();
  ctx.arc(0, 0, 6, 0, Math.PI * 2);
  ctx.fill();
  const craneAngle = -0.6 + Math.sin(animTime * 0.55) * 0.25;
  ctx.rotate(craneAngle);
  ctx.strokeStyle = '#8b5b34';
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(28, 0);
  ctx.stroke();
  ctx.fillStyle = '#f2c15a';
  ctx.beginPath();
  ctx.arc(27, 0, 2.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Quarry office shed
  drawBuilding(ctx, 478, 136, 24, 18, PALETTE.slateRoof, '#dcd7c9', -0.15);
  ctx.restore();
}

function drawBuilding(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  roofColor: string,
  wallColor: string,
  angle = 0
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  // Soft ground shadow
  ctx.fillStyle = 'rgba(18, 34, 40, 0.28)';
  ctx.beginPath();
  ctx.roundRect(-w * 0.5 + 4, -h * 0.5 + 5, w, h, 3);
  ctx.fill();

  // Base wall
  ctx.fillStyle = wallColor;
  ctx.beginPath();
  ctx.roundRect(-w * 0.5, -h * 0.5 + 2, w, h, 2.5);
  ctx.fill();

  // Pitched roof (two-tone sunlit & shaded halves)
  ctx.fillStyle = roofColor;
  ctx.beginPath();
  ctx.roundRect(-w * 0.5 - 1.5, -h * 0.5 - 1.5, w + 3, h + 1, 3);
  ctx.fill();

  // Shaded lower roof pitch
  ctx.fillStyle = 'rgba(20, 18, 16, 0.16)';
  ctx.fillRect(-w * 0.5 - 1.5, 0, w + 3, h * 0.5 - 0.5);

  // Ridge line
  ctx.strokeStyle = 'rgba(255, 248, 232, 0.45)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(-w * 0.5 + 1, -1);
  ctx.lineTo(w * 0.5 - 1, -1);
  ctx.stroke();

  ctx.restore();
}

function drawDockyardVillage(ctx: CanvasRenderingContext2D, animTime: number): void {
  ctx.save();

  // Cobblestone market plaza in center of Old Dockyard
  ctx.fillStyle = '#ddd0b7';
  ctx.beginPath();
  ctx.ellipse(492, 326, 62, 46, 0.08, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(130, 108, 82, 0.28)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Tactile cobblestone speckles & central compass medallion
  ctx.fillStyle = 'rgba(148, 128, 98, 0.26)';
  for (let i = 0; i < 18; i++) {
    const a = i * 2.39996;
    const rr = 14 + (i % 5) * 8.5;
    ctx.beginPath();
    ctx.arc(492 + Math.cos(a) * rr * 1.15, 326 + Math.sin(a) * rr * 0.85, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(166, 112, 66, 0.25)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(492, 326, 12, 0, Math.PI * 2);
  ctx.stroke();

  // Sawmill (NW Dockyard)
  drawBuilding(ctx, 438, 282, 38, 26, PALETTE.terracotta, PALETTE.creamWall, -0.1);
  // Lumber stack beside sawmill
  ctx.fillStyle = '#c4864b';
  ctx.fillRect(410, 298, 16, 8);
  ctx.strokeStyle = '#6d4423';
  ctx.lineWidth = 1;
  ctx.strokeRect(410, 298, 16, 8);

  // Smokehouse & Provisions Kitchen (SW Dockyard)
  drawBuilding(ctx, 434, 360, 34, 24, '#b8503b', '#f2e4cc', 0.12);
  // Stone chimney + gentle animated cream smoke puffs!
  ctx.fillStyle = '#6f777a';
  ctx.fillRect(444, 346, 7, 7);
  for (let i = 0; i < 3; i++) {
    const p = (animTime * 0.35 + i * 0.33) % 1;
    const sx = 448 + p * 14 + Math.sin(animTime * 2 + i) * 2;
    const sy = 345 - p * 22;
    const sr = 3 + p * 6;
    ctx.fillStyle = `rgba(250, 244, 232, ${(1 - p) * 0.48})`;
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Guild Hall (NE Dockyard)
  drawBuilding(ctx, 536, 286, 36, 26, '#c95b42', PALETTE.creamWall, 0.06);

  // Two striped market stalls on the plaza
  drawMarketAwning(ctx, 524, 346, 26, 14, '#c95b42', '#faf0dc');
  drawMarketAwning(ctx, 492, 372, 24, 13, '#3b7bb8', '#faf0dc');

  // Ornamental harbor trees around the plaza
  drawStylizedPine(ctx, 562, 326, 0.72, Math.sin(animTime * 1.6) * 0.6);
  drawStylizedPine(ctx, 396, 324, 0.68, Math.sin(animTime * 1.6 + 1) * 0.6);

  ctx.restore();
}

function drawMarketAwning(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  c1: string,
  c2: string
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = 'rgba(20, 32, 36, 0.24)';
  ctx.beginPath();
  ctx.roundRect(-w * 0.5 + 2.5, -h * 0.5 + 3.5, w, h, 3);
  ctx.fill();

  const stripes = 5;
  const sw = w / stripes;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 === 0 ? c1 : c2;
    ctx.fillRect(-w * 0.5 + i * sw, -h * 0.5, sw + 0.4, h);
  }
  ctx.strokeStyle = 'rgba(70, 42, 28, 0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(-w * 0.5, -h * 0.5, w, h);
  ctx.restore();
}

function drawLighthouse(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  storm: number,
  animTime: number
): void {
  ctx.save();
  ctx.translate(x, y);

  // Sweeping golden lighthouse beam (stronger during storm/dusk!)
  const beamAlpha = 0.12 + storm * 0.34;
  const beamAngle = animTime * 0.72;
  ctx.save();
  ctx.rotate(beamAngle);
  const beamGrad = ctx.createRadialGradient(0, 0, 4, 0, 0, 145);
  beamGrad.addColorStop(0, `rgba(255, 232, 150, ${beamAlpha * 1.3})`);
  beamGrad.addColorStop(1, 'rgba(255, 232, 150, 0)');
  ctx.fillStyle = beamGrad;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, 145, -0.22, 0.22);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Shadow
  ctx.fillStyle = 'rgba(18, 32, 40, 0.34)';
  ctx.beginPath();
  ctx.ellipse(5, 6, 13, 11, 0, 0, Math.PI * 2);
  ctx.fill();

  // Stone base plinth
  ctx.fillStyle = '#b4bcbe';
  ctx.beginPath();
  ctx.arc(0, 0, 12.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#5c666a';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Red & cream lighthouse tower rings (top-down perspective)
  ctx.fillStyle = '#faf0dc';
  ctx.beginPath();
  ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#cf523e';
  ctx.beginPath();
  ctx.arc(0, 0, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffe596';
  ctx.beginPath();
  ctx.arc(0, 0, 3.8, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawIslandLabels(
  ctx: CanvasRenderingContext2D,
  commons: ResourceCommons[],
  islands: Array<{ id: string; name: string; labelPos: Point }>
): void {
  const forests = commons.filter((c) => c.kind === 'forest');
  const fisheries = commons.filter((c) => c.kind === 'fishery');
  const quarries = commons.filter((c) => c.kind === 'quarry');

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const isl of islands) {
    let sub = '';
    let warn = false;
    if (isl.id === 'pinewood' && forests.length > 0) {
      const pct = Math.round(
        (forests.reduce((s, f) => s + f.stock / Math.max(1, f.capacity), 0) / forests.length) * 100
      );
      const col = forests.some((f) => f.collapsed);
      sub = col ? `COLLAPSED (${pct}%)` : `Timber ${pct}%`;
      warn = col || pct < 30;
    } else if (isl.id === 'shoal' && fisheries.length > 0) {
      const pct = Math.round(
        (fisheries.reduce((s, f) => s + f.stock / Math.max(1, f.capacity), 0) / fisheries.length) * 100
      );
      const col = fisheries.some((f) => f.collapsed);
      sub = col ? `COLLAPSED (${pct}%)` : `Fish ${pct}%`;
      warn = col || pct < 30;
    } else if (isl.id === 'quarry' && quarries.length > 0) {
      const pct = Math.round(
        (quarries.reduce((s, f) => s + f.stock / Math.max(1, f.capacity), 0) / quarries.length) * 100
      );
      sub = `Stone ${pct}%`;
    } else if (isl.id === 'dockyard') {
      sub = 'Mill · Market';
    }

    const x = isl.labelPos.x;
    const y = isl.labelPos.y;
    const labelW = Math.max(92, isl.name.length * 6.8 + 18);
    const pillH = sub ? 28 : 19;

    // Warm translucent parchment-slate cartography badge
    ctx.fillStyle = warn ? 'rgba(130, 38, 32, 0.86)' : 'rgba(24, 38, 46, 0.72)';
    ctx.beginPath();
    ctx.roundRect(x - labelW * 0.5, y - pillH * 0.5, labelW, pillH, 8);
    ctx.fill();
    ctx.strokeStyle = warn ? 'rgba(245, 160, 140, 0.65)' : 'rgba(244, 231, 206, 0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.font = '800 10.5px "Nunito", -apple-system, sans-serif';
    ctx.fillStyle = '#faf3e3';
    ctx.fillText(isl.name, x, sub ? y - 5 : y);

    if (sub) {
      ctx.font = '700 9px "JetBrains Mono", monospace';
      ctx.fillStyle = warn ? '#ffd0c7' : '#a9d9d6';
      ctx.fillText(sub, x, y + 7);
    }
  }
  ctx.restore();
}
