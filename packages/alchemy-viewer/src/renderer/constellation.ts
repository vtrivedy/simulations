import type { ArchivistNote, ReagentDef, RecipeNode } from '../types';
import type { HitRegion } from './sprites';
import { drawRoundedRect, getReagentStyle, LAYOUT, PALETTE } from './theme';

/**
 * Draws the inlaid vellum parchment Hidden-Law Discovery Constellation Map
 * along the bottom-center of the workshop (4 Base Essences -> 6 Tier-2 -> 4 Tier-3 -> 2 Tier-4).
 * Undiscovered laws sit under parchment '?' seals; verified laws ignite in burnished gold;
 * refuted myths display crisp crimson 'MYTH REFUTED' wax stamps!
 */
export function drawDiscoveryConstellation(
  ctx: CanvasRenderingContext2D,
  recipes: RecipeNode[],
  notes: ArchivistNote[],
  reagents: Record<string, ReagentDef>,
  lawsDiscovered: number,
  totalLaws: number,
  timeSec: number,
  hits: HitRegion[]
): void {
  const r = LAYOUT.constellation;

  ctx.save();
  // Soft shadow + inset aged vellum scroll chart
  ctx.shadowColor = 'rgba(42, 24, 9, 0.24)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 4;
  drawRoundedRect(ctx, r.x, r.y, r.w, r.h, 15);
  const chartGrad = ctx.createLinearGradient(r.x, r.y, r.x + r.w, r.y + r.h);
  chartGrad.addColorStop(0, '#f4e7cb');
  chartGrad.addColorStop(0.5, '#ecdbb7');
  chartGrad.addColorStop(1, '#e1cba0');
  ctx.fillStyle = chartGrad;
  ctx.fill();
  ctx.restore();

  ctx.save();
  drawRoundedRect(ctx, r.x, r.y, r.w, r.h, 15);
  ctx.strokeStyle = 'rgba(148, 104, 48, 0.55)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Four brass corner thumbtacks holding the vellum chart to the workbench
  for (const [px, py] of [
    [r.x + 12, r.y + 12],
    [r.x + r.w - 12, r.y + 12],
    [r.x + 12, r.y + r.h - 12],
    [r.x + r.w - 12, r.y + r.h - 12],
  ]) {
    ctx.fillStyle = '#c7923e';
    ctx.beginPath();
    ctx.arc(px, py, 4.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#634014';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Header strip
  ctx.fillStyle = PALETTE.inkDark;
  ctx.font = '700 11.5px "Palatino Linotype", Georgia, serif';
  ctx.textAlign = 'left';
  ctx.fillText('HIDDEN-LAW DISCOVERY CONSTELLATION', r.x + 24, r.y + 22);

  // Crisp crimson MYTH REFUTED wax stamp cleanly positioned in header bar (zero overlap with Tier-4 nodes!)
  const refutedNotes = notes.filter((n) => n.refuted);
  if (refutedNotes.length > 0) {
    ctx.save();
    const sx = r.x + r.w - 224;
    const sy = r.y + 17.5;
    ctx.translate(sx, sy);
    ctx.rotate(-0.04);
    ctx.fillStyle = 'rgba(184, 42, 34, 0.14)';
    drawRoundedRect(ctx, -64, -9.5, 128, 19, 5);
    ctx.fill();
    ctx.strokeStyle = '#b82a22';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.fillStyle = '#991e17';
    ctx.font = '900 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`✕ ${refutedNotes.length} MYTH${refutedNotes.length > 1 ? 'S' : ''} REFUTED`, 0, 3);
    ctx.restore();
  }

  // Laws discovered counter pill
  ctx.fillStyle = 'rgba(199, 146, 62, 0.24)';
  drawRoundedRect(ctx, r.x + r.w - 150, r.y + 8, 128, 19, 8);
  ctx.fill();
  ctx.fillStyle = '#6e4710';
  ctx.font = '800 9.5px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`★ ${lawsDiscovered}/${totalLaws} LAWS VERIFIED`, r.x + r.w - 86, r.y + 20.5);

  // Organize nodes into 4 horizontal tier columns: T1 (4), T2 (6), T3 (4), T4 (2)
  const tier1 = recipes.filter((n) => n.tier === 1);
  const tier2 = recipes.filter((n) => n.tier === 2);
  const tier3 = recipes.filter((n) => n.tier === 3);
  const tier4 = recipes.filter((n) => n.tier === 4);

  const cols = [
    { label: 'TIER 1 · ESSENCES', x: r.x + 74, nodes: tier1 },
    { label: 'TIER 2 · COMPOUNDS', x: r.x + 252, nodes: tier2 },
    { label: 'TIER 3 · REFINEMENTS', x: r.x + 446, nodes: tier3 },
    { label: 'TIER 4 · MASTER ELIXIRS', x: r.x + 608, nodes: tier4 },
  ];

  // Compute node positions with generous bottom clearance so labels never touch the vellum frame
  const posMap = new Map<string, { x: number; y: number; node: RecipeNode }>();
  const topY = r.y + 54;
  const usableH = r.h - 84;

  for (const col of cols) {
    ctx.fillStyle = PALETTE.inkSoft;
    ctx.font = '700 8.5px "Avenir Next", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(col.label, col.x, r.y + 39);

    const n = col.nodes.length;
    col.nodes.forEach((node, idx) => {
      // Stagger T2 slightly across 2 neat sub-columns when 6 items so labels never touch!
      let nx = col.x;
      let ny = topY + (n === 1 ? usableH * 0.5 : (idx / Math.max(1, n - 1)) * usableH);
      if (col.nodes === tier2 && n >= 5) {
        nx = col.x + (idx % 2 === 0 ? -34 : 34);
        const row = Math.floor(idx / 2);
        const rows = Math.ceil(n / 2);
        ny = topY + 12 + (row / Math.max(1, rows - 1)) * (usableH - 24);
      } else if (n === 2) {
        ny = topY + usableH * (idx === 0 ? 0.28 : 0.72);
      }
      posMap.set(node.id, { x: nx, y: ny, node });
    });
  }

  // Draw glowing gold / faint sepia DAG connecting filaments
  for (const { x, y, node } of posMap.values()) {
    if (!node.inputs || node.inputs.length === 0) continue;
    for (const inpId of node.inputs) {
      const src = posMap.get(inpId);
      if (!src) continue;
      ctx.save();
      ctx.beginPath();
      const midX = (src.x + x) * 0.5;
      ctx.moveTo(src.x + 12, src.y);
      ctx.bezierCurveTo(midX, src.y, midX, y, x - 12, y);
      if (node.discovered) {
        ctx.strokeStyle = 'rgba(204, 144, 34, 0.78)';
        ctx.lineWidth = 2.1;
      } else if (node.partiallyObserved) {
        ctx.strokeStyle = 'rgba(184, 126, 48, 0.42)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 4]);
      } else {
        ctx.strokeStyle = 'rgba(138, 102, 62, 0.17)';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 4]);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  // Draw constellation nodes
  for (const { x, y, node } of posMap.values()) {
    const style = getReagentStyle(node.id, reagents, node.tier);
    const radius = node.tier === 4 ? 16 : node.tier === 1 ? 12 : 12.5;
    const isRevealed = node.tier === 1 || node.discovered;

    const tipBody = isRevealed
      ? `Tier ${node.tier} ${node.tier === 1 ? 'Base Essence' : 'Verified Law'}\n` +
        (node.bench ? `Bench: ${node.bench.replace('_', ' ')}\n` : '') +
        (node.optimalTemp != null ? `Optimal T*: ${node.optimalTemp}° (±${node.tolerance ?? 25}°)\n` : '') +
        (node.inputs.length === 2 ? `Inputs: ${node.inputs.join(' + ')}\n` : '') +
        (node.bestYieldPct != null ? `Best Yield: ${Math.round(node.bestYieldPct)}%` : '')
      : node.partiallyObserved
      ? `Tier ${node.tier} Compound (Partially Probed)\nRun controlled temperature sweeps to pinpoint T* and verify hypothesis.`
      : `Undiscovered Tier ${node.tier} Hidden Law\nShrouded under permuted-seed fog.`;

    hits.push({
      id: `recipe:${node.id}`,
      kind: 'recipe',
      x: x - radius - 6,
      y: y - radius - 4,
      w: (radius + 6) * 2,
      h: (radius + 8) * 2,
      title: isRevealed ? style.name : `Hidden Tier-${node.tier} Law (?)`,
      body: tipBody,
    });

    ctx.save();
    if (isRevealed) {
      // Luminous burnished-gold aura on verified laws
      if (node.tier >= 2) {
        const pulse = 0.7 + 0.3 * Math.sin(timeSec * 3 + x * 0.02);
        ctx.shadowColor = node.tier === 4 ? '#f2c44e' : style.glow;
        ctx.shadowBlur = node.tier === 4 ? 14 * pulse : 8 * pulse;
      }
      const g = ctx.createRadialGradient(x - 3, y - 3, 2, x, y, radius);
      g.addColorStop(0, style.glow);
      g.addColorStop(0.7, style.color);
      g.addColorStop(1, '#4a2e16');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.strokeStyle = node.tier === 4 ? '#f6d269' : '#c7923e';
      ctx.lineWidth = node.tier === 4 ? 2.4 : 1.7;
      ctx.stroke();

      // Tiny star emblem inside Tier-4 nodes
      if (node.tier === 4) {
        ctx.fillStyle = '#fff9df';
        ctx.font = '800 11px Georgia, serif';
        ctx.textAlign = 'center';
        ctx.fillText('✦', x, y + 4);
      }

      // Crisp short label right below node
      ctx.fillStyle = PALETTE.inkDark;
      ctx.font = node.tier === 4 ? '800 9.5px "Avenir Next", sans-serif' : '700 8.5px "Avenir Next", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(style.shortName, x, y + radius + 10);
    } else {
      // Shrouded parchment '?' wax seal for undiscovered laws
      ctx.fillStyle = node.partiallyObserved ? '#ebd09a' : '#dbc59e';
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = node.partiallyObserved ? '#c97c24' : '#9c7c52';
      ctx.lineWidth = node.partiallyObserved ? 1.8 : 1.3;
      if (node.partiallyObserved) ctx.setLineDash([3, 2]);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = node.partiallyObserved ? '#8a4c0e' : '#7b5c38';
      ctx.font = '800 11px Georgia, serif';
      ctx.textAlign = 'center';
      ctx.fillText('?', x, y + 4);
    }
    ctx.restore();
  }

  ctx.restore();
}
