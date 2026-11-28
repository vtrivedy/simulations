import type {
  PlantState,
  SubstationId,
  SubstationState,
  TransmissionLineState,
} from './types.ts';

export interface PowerFlowResult {
  islandCount: number;
  primaryIslandSubstationIds: Set<SubstationId>;
  maxPowerFlowErrorMw: number;
  totalGenerationMw: number;
  totalDemandMw: number;
  totalServedMw: number;
  totalShedMw: number;
  totalUnservedMw: number;
  totalCurtailedMw: number;
  primaryUnservedMw: number;
  primaryGrossDemandMw: number;
  primaryCurtailedMw: number;
  newlyTrippedLineIds: string[];
  newlyTrippedSubstationIds: string[];
  /** Net positive injection (export > 0, import < 0) per region */
  regionNetExportMw: Map<string, number>;
  /** Map from substationId -> connected component index */
  componentBySubstation: Map<SubstationId, number>;
}

/**
 * Dense Gaussian elimination with partial pivoting for small (N <= 20) DC power flow systems.
 * Zero external dependencies, deterministic, exact to ~1e-12.
 */
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  if (n === 0) return [];
  const M = A.map((row, i) => [...row, b[i]!]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(M[col]![col]!);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r]![col]!);
      if (v > pivotAbs) {
        pivotAbs = v;
        pivotRow = r;
      }
    }
    if (pivotAbs < 1e-12) {
      continue;
    }
    if (pivotRow !== col) {
      const tmp = M[col]!;
      M[col] = M[pivotRow]!;
      M[pivotRow] = tmp;
    }
    const pivot = M[col]![col]!;
    for (let r = col + 1; r < n; r++) {
      const factor = M[r]![col]! / pivot;
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) {
        M[r]![c] = M[r]![c]! - factor * M[col]![c]!;
      }
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    const diag = M[i]![i]!;
    if (Math.abs(diag) < 1e-12) {
      x[i] = 0;
      continue;
    }
    let sum = M[i]![n]!;
    for (let j = i + 1; j < n; j++) {
      sum -= M[i]![j]! * x[j]!;
    }
    x[i] = sum / diag;
  }
  return x;
}

/**
 * Solves exact island-decomposed DC Power Flow (B * theta = P_inj), enforces Kirchhoff's Current Law
 * to < 1e-6 MW, computes thermal line/substation loading, and updates overload counters & cascade trips.
 */
export function solveDcPowerFlow(
  substations: SubstationState[],
  plants: PlantState[],
  lines: TransmissionLineState[],
  tripOverloadTicks: number,
  contractedNetImportByRegion?: Map<string, number>,
): PowerFlowResult {
  const subById = new Map<SubstationId, SubstationState>();
  for (const s of substations) {
    subById.set(s.id, s);
    s.servedMw = 0;
    s.unservedMw = 0;
    s.throughputMw = 0;
    s.loadPct = 0;
  }

  for (const l of lines) {
    l.flowMw = 0;
    l.loadPct = 0;
  }

  // Group plants by substation
  const plantsBySub = new Map<SubstationId, PlantState[]>();
  for (const s of substations) plantsBySub.set(s.id, []);
  for (const p of plants) {
    plantsBySub.get(p.substationId)?.push(p);
  }

  // Faulted substations cannot serve load, cannot voluntarily shed, and cannot export generation
  const onlineSubs = substations.filter((s) => s.status === 'online');
  for (const s of substations) {
    if (s.status !== 'online') {
      s.shedMw = 0;
      s.servedMw = 0;
      s.unservedMw = s.demandMw;
      s.throughputMw = 0;
      s.loadPct = 0;
      for (const p of plantsBySub.get(s.id) ?? []) {
        p.outputMw = 0;
      }
    }
  }

  // Build adjacency of online substations connected by online lines
  const onlineSubIds = new Set(onlineSubs.map((s) => s.id));
  const onlineLines = lines.filter(
    (l) =>
      l.status === 'online' &&
      onlineSubIds.has(l.fromSubstationId) &&
      onlineSubIds.has(l.toSubstationId),
  );

  const adj = new Map<SubstationId, TransmissionLineState[]>();
  for (const s of onlineSubs) adj.set(s.id, []);
  for (const l of onlineLines) {
    adj.get(l.fromSubstationId)!.push(l);
    adj.get(l.toSubstationId)!.push(l);
  }

  // Find connected components (electrical islands)
  const visited = new Set<SubstationId>();
  const components: SubstationState[][] = [];
  const componentBySubstation = new Map<SubstationId, number>();

  for (const s of onlineSubs) {
    if (visited.has(s.id)) continue;
    const comp: SubstationState[] = [];
    const queue: SubstationState[] = [s];
    visited.add(s.id);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      comp.push(curr);
      for (const line of adj.get(curr.id) ?? []) {
        const otherId =
          line.fromSubstationId === curr.id ? line.toSubstationId : line.fromSubstationId;
        if (!visited.has(otherId)) {
          visited.add(otherId);
          queue.push(subById.get(otherId)!);
        }
      }
    }
    const compIdx = components.length;
    for (const node of comp) {
      componentBySubstation.set(node.id, compIdx);
    }
    components.push(comp);
  }

  let totalCurtailedMw = 0;
  let maxPowerFlowErrorMw = 0;

  let primaryCompIdx = 0;
  let primaryDemand = -1;
  components.forEach((comp, idx) => {
    const d = comp.reduce((acc, s) => acc + s.demandMw, 0);
    if (d > primaryDemand) {
      primaryDemand = d;
      primaryCompIdx = idx;
    }
  });

  let primaryUnservedMw = 0;
  let primaryGrossDemandMw = 0;
  let primaryCurtailedMw = 0;

  // Solve each connected component independently
  components.forEach((comp, compIdx) => {
    const compSubIds = new Set(comp.map((s) => s.id));
    const compLines = onlineLines.filter(
      (l) => compSubIds.has(l.fromSubstationId) && compSubIds.has(l.toSubstationId),
    );

    // Compute desired net demand (after voluntary shed) & gross generation (including signed battery)
    let desiredLoad = 0;
    let totalBatteryCharge = 0;
    let totalPositiveGen = 0;

    for (const s of comp) {
      const maxShedFrac = s.isCritical ? 0.35 : 0.5;
      s.shedMw = Math.max(0, Math.min(s.shedMw, s.demandMw * maxShedFrac));
      const targetServe = Math.max(0, s.demandMw - s.shedMw);
      s.servedMw = targetServe;
      desiredLoad += targetServe;

      for (const p of plantsBySub.get(s.id) ?? []) {
        if (p.outputMw >= 0) {
          totalPositiveGen += p.outputMw;
        } else {
          totalBatteryCharge += -p.outputMw;
        }
      }
    }

    const totalNeed = desiredLoad + totalBatteryCharge;
    let islandCurtailed = 0;
    let islandUnserved = 0;

    if (totalPositiveGen < totalNeed - 1e-9) {
      // Deficit: first trim battery charging to zero before dropping customer load!
      let shortfall = totalNeed - totalPositiveGen;
      if (totalBatteryCharge > 0) {
        const chargeTrim = Math.min(totalBatteryCharge, shortfall);
        const keepRatio = (totalBatteryCharge - chargeTrim) / totalBatteryCharge;
        for (const s of comp) {
          for (const p of plantsBySub.get(s.id) ?? []) {
            if (p.outputMw < 0) {
              p.outputMw = p.outputMw * keepRatio;
            }
          }
        }
        shortfall -= chargeTrim;
      }

      // Remaining shortfall becomes involuntary unserved load:
      // Prioritize uncontracted net-short regions first so spot contracts protect buyers from free-riders!
      if (shortfall > 1e-9 && desiredLoad > 1e-9) {
        const regionGen = new Map<string, number>();
        const regionServe = new Map<string, number>();
        for (const s of comp) {
          regionServe.set(s.regionId, (regionServe.get(s.regionId) ?? 0) + s.servedMw);
          let g = 0;
          for (const p of plantsBySub.get(s.id) ?? []) {
            g += p.outputMw;
          }
          regionGen.set(s.regionId, (regionGen.get(s.regionId) ?? 0) + g);
        }

        const regionShortfall = new Map<string, number>();
        let totalUncontractedShortfall = 0;
        for (const [rId, serve] of regionServe) {
          const gen = regionGen.get(rId) ?? 0;
          const contractedNetImp = contractedNetImportByRegion?.get(rId) ?? 0;
          const uncontracted = Math.max(0, serve - gen - Math.max(0, contractedNetImp));
          if (uncontracted > 1e-9) {
            regionShortfall.set(rId, uncontracted);
            totalUncontractedShortfall += uncontracted;
          }
        }

        let remainingShortfall = shortfall;
        if (totalUncontractedShortfall > 1e-9) {
          const primaryAlloc = Math.min(remainingShortfall, totalUncontractedShortfall);
          for (const [rId, rShort] of regionShortfall) {
            const regionCut = primaryAlloc * (rShort / totalUncontractedShortfall);
            const rServeTotal = regionServe.get(rId) ?? 0;
            if (rServeTotal <= 1e-9) continue;
            const rCutRatio = Math.min(1, regionCut / rServeTotal);
            for (const s of comp) {
              if (s.regionId !== rId) continue;
              const cut = s.servedMw * rCutRatio;
              s.servedMw = Math.max(0, s.servedMw - cut);
              s.unservedMw += cut;
              islandUnserved += cut;
              remainingShortfall -= cut;
            }
          }
        }

        if (remainingShortfall > 1e-7) {
          const remainingServed = comp.reduce((acc, s) => acc + s.servedMw, 0);
          if (remainingServed > 1e-9) {
            const cutRatio = Math.min(1, remainingShortfall / remainingServed);
            for (const s of comp) {
              const cut = s.servedMw * cutRatio;
              s.servedMw = Math.max(0, s.servedMw - cut);
              s.unservedMw += cut;
              islandUnserved += cut;
            }
          }
        }
      }
    } else if (totalPositiveGen > totalNeed + 1e-9) {
      // Excess generation: automatic governor droop trims positive outputs proportionally
      const excess = totalPositiveGen - totalNeed;
      islandCurtailed = excess;
      const keepRatio = totalNeed / totalPositiveGen;
      for (const s of comp) {
        for (const p of plantsBySub.get(s.id) ?? []) {
          if (p.outputMw > 0) {
            p.outputMw = p.outputMw * keepRatio;
          }
        }
      }
    }

    totalCurtailedMw += islandCurtailed;
    if (compIdx === primaryCompIdx) {
      primaryUnservedMw = islandUnserved;
      primaryGrossDemandMw = comp.reduce((acc, s) => acc + s.demandMw, 0);
      primaryCurtailedMw = islandCurtailed;
    }

    // Compute exact nodal net injection P_inj (guaranteed sum(P_inj) === 0 within float eps)
    const n = comp.length;
    const indexById = new Map<SubstationId, number>();
    comp.forEach((s, i) => indexById.set(s.id, i));

    const pInj = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) {
      const s = comp[i]!;
      let gen = 0;
      for (const p of plantsBySub.get(s.id) ?? []) {
        gen += p.outputMw;
      }
      pInj[i] = gen - s.servedMw;
    }

    // Solve reduced Laplacian B_red * theta_red = P_inj_red with node 0 as reference (theta[0] = 0)
    const theta = new Array<number>(n).fill(0);
    if (n > 1) {
      const m = n - 1;
      const B: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
      const rhs = new Array<number>(m).fill(0);
      for (let i = 1; i < n; i++) {
        rhs[i - 1] = pInj[i]!;
      }

      for (const l of compLines) {
        const u = indexById.get(l.fromSubstationId)!;
        const v = indexById.get(l.toSubstationId)!;
        const bSusceptance = 1 / Math.max(0.01, l.reactance);

        if (u > 0) B[u - 1]![u - 1] = B[u - 1]![u - 1]! + bSusceptance;
        if (v > 0) B[v - 1]![v - 1] = B[v - 1]![v - 1]! + bSusceptance;
        if (u > 0 && v > 0) {
          B[u - 1]![v - 1] = B[u - 1]![v - 1]! - bSusceptance;
          B[v - 1]![u - 1] = B[v - 1]![u - 1]! - bSusceptance;
        }
      }

      const sol = solveLinearSystem(B, rhs);
      for (let i = 1; i < n; i++) {
        theta[i] = sol[i - 1]!;
      }
    }

    // Compute line flows & verify KCL at every node
    const netOutflow = new Array<number>(n).fill(0);
    const inflowByNode = new Array<number>(n).fill(0);
    const outflowByNode = new Array<number>(n).fill(0);

    for (const l of compLines) {
      const u = indexById.get(l.fromSubstationId)!;
      const v = indexById.get(l.toSubstationId)!;
      const flow = (theta[u]! - theta[v]!) / Math.max(0.01, l.reactance);
      l.flowMw = flow;
      l.loadPct = Math.abs(flow) / Math.max(1, l.effectiveCapacityMw);

      netOutflow[u] = netOutflow[u]! + flow;
      netOutflow[v] = netOutflow[v]! - flow;

      if (flow >= 0) {
        outflowByNode[u] = outflowByNode[u]! + flow;
        inflowByNode[v] = inflowByNode[v]! + flow;
      } else {
        inflowByNode[u] = inflowByNode[u]! + -flow;
        outflowByNode[v] = outflowByNode[v]! + -flow;
      }
    }

    for (let i = 0; i < n; i++) {
      const s = comp[i]!;
      const err = Math.abs(pInj[i]! - netOutflow[i]!);
      if (err > maxPowerFlowErrorMw) {
        maxPowerFlowErrorMw = err;
      }
      // Substation transformer throughput = max(localGen + lineInflows, localServedLoad + lineOutflows)
      let posGen = 0;
      let negCharge = 0;
      for (const p of plantsBySub.get(s.id) ?? []) {
        if (p.outputMw >= 0) posGen += p.outputMw;
        else negCharge += -p.outputMw;
      }
      const throughput = Math.max(
        posGen + inflowByNode[i]!,
        s.servedMw + negCharge + outflowByNode[i]!,
      );
      s.throughputMw = throughput;
      s.loadPct = throughput / Math.max(1, s.capacityMw);
    }
  });

  // Note: faulted/offline substations are electrically disconnected from the synchronous bus;
  // they incur full local unservedMw penalties & reliability loss, while grid frequency reflects
  // the connected synchronous island's generation-vs-load deficit (primaryUnservedMw).

  // Update overload counters & trigger cascading thermal trips
  const newlyTrippedLineIds: string[] = [];
  for (const l of lines) {
    if (l.status !== 'online') continue;
    if (l.loadPct > 1.0001) {
      l.overloadTicks += 1;
      if (l.overloadTicks >= tripOverloadTicks) {
        l.status = 'faulted';
        l.faultType = 'overload_trip';
        l.repairRemainingTicks = 10;
        l.overloadTicks = 0;
        newlyTrippedLineIds.push(l.id);
      }
    } else if (l.overloadTicks > 0) {
      l.overloadTicks = Math.max(0, l.overloadTicks - 1);
    }
  }

  const newlyTrippedSubstationIds: string[] = [];
  for (const s of substations) {
    if (s.status !== 'online') continue;
    if (s.loadPct > 1.05) {
      s.overloadTicks += 1;
      if (s.overloadTicks >= tripOverloadTicks) {
        s.status = 'faulted';
        s.faultType = 'overload_trip';
        s.repairRemainingTicks = 12;
        s.overloadTicks = 0;
        newlyTrippedSubstationIds.push(s.id);
      }
    } else if (s.overloadTicks > 0) {
      s.overloadTicks = Math.max(0, s.overloadTicks - 1);
    }
  }

  // Compute net export per region (positive = net exporter)
  const regionNetExportMw = new Map<string, number>();
  for (const s of substations) {
    if (!regionNetExportMw.has(s.regionId)) regionNetExportMw.set(s.regionId, 0);
  }
  for (const l of onlineLines) {
    if (!l.isInterRegion) continue;
    regionNetExportMw.set(
      l.fromRegionId,
      (regionNetExportMw.get(l.fromRegionId) ?? 0) + l.flowMw,
    );
    regionNetExportMw.set(
      l.toRegionId,
      (regionNetExportMw.get(l.toRegionId) ?? 0) - l.flowMw,
    );
  }

  let totalGenerationMw = 0;
  for (const p of plants) totalGenerationMw += p.outputMw;
  let totalDemandMw = 0;
  let totalServedMw = 0;
  let totalShedMw = 0;
  let totalUnservedMw = 0;
  for (const s of substations) {
    totalDemandMw += s.demandMw;
    totalServedMw += s.servedMw;
    totalShedMw += s.shedMw;
    totalUnservedMw += s.unservedMw;
  }

  const primaryIslandSubstationIds = new Set<SubstationId>(
    (components[primaryCompIdx] ?? []).map((s) => s.id),
  );

  return {
    islandCount: components.length,
    primaryIslandSubstationIds,
    maxPowerFlowErrorMw,
    totalGenerationMw,
    totalDemandMw,
    totalServedMw,
    totalShedMw,
    totalUnservedMw,
    totalCurtailedMw,
    primaryUnservedMw,
    primaryGrossDemandMw,
    primaryCurtailedMw,
    newlyTrippedLineIds,
    newlyTrippedSubstationIds,
    regionNetExportMw,
    componentBySubstation,
  };
}
