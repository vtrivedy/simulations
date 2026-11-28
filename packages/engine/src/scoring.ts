import type { AgentId, AgentPolicy, RunMetrics, ScenarioConfig } from './types.ts';
import { GridWorksEngine } from './engine.ts';
import { createBaselineBot, type BaselineBotName } from './bots.ts';
import type { ScenarioConfigInput } from './config.ts';

/**
 * Seat-normalized arena scoring.
 *
 * Raw `arenaScore` is dominated by the structural advantage of the map slot (e.g. East Sunbelt
 * earns far more than South Metro for identical play). To compare *agents* rather than *seats*,
 * we replay the SAME seed/config with a reference policy in every seat and report
 *   seatNormalizedScore = arenaScore(agent in seat) - arenaScore(reference in same seat, same seed).
 */
export interface SeatReference {
  seed: number;
  referenceBot: BaselineBotName;
  /** Reference arenaScore per agent/seat on this exact seed */
  arenaScoreByAgent: Record<AgentId, number>;
  survived: boolean;
}

export interface SeatNormalizedAgentScore {
  agentId: AgentId;
  regionId: string;
  policyName: string;
  arenaScore: number;
  referenceArenaScore: number;
  seatNormalizedScore: number;
}

export interface SeatNormalizedResult {
  seed: number;
  referenceBot: BaselineBotName;
  perAgent: Record<AgentId, SeatNormalizedAgentScore>;
  /** Mean seatNormalizedScore across all seats (0 for the reference policy itself) */
  meanSeatNormalizedScore: number;
}

export async function computeSeatReference(
  config: ScenarioConfig | ScenarioConfigInput,
  referenceBot: BaselineBotName = 'coop',
): Promise<SeatReference> {
  const engine = new GridWorksEngine(config);
  const policies: Record<AgentId, AgentPolicy> = {};
  engine.getAgentIds().forEach((id, idx) => {
    policies[id] = createBaselineBot(referenceBot, engine.config.seed + idx * 17);
  });
  const res = await engine.runEpisode(policies);
  const arenaScoreByAgent: Record<AgentId, number> = {};
  for (const [id, a] of Object.entries(res.metrics.perAgent)) {
    arenaScoreByAgent[id] = a.arenaScore;
  }
  return {
    seed: engine.config.seed,
    referenceBot,
    arenaScoreByAgent,
    survived: res.metrics.survived,
  };
}

export function seatNormalize(metrics: RunMetrics, reference: SeatReference): SeatNormalizedResult {
  const perAgent: Record<AgentId, SeatNormalizedAgentScore> = {};
  let sum = 0;
  let n = 0;
  for (const [id, a] of Object.entries(metrics.perAgent)) {
    const ref = reference.arenaScoreByAgent[id] ?? 0;
    const delta = Math.round((a.arenaScore - ref) * 10000) / 10000;
    perAgent[id] = {
      agentId: id,
      regionId: a.regionId,
      policyName: a.policyName,
      arenaScore: a.arenaScore,
      referenceArenaScore: ref,
      seatNormalizedScore: delta,
    };
    sum += delta;
    n += 1;
  }
  return {
    seed: metrics.seed,
    referenceBot: reference.referenceBot,
    perAgent,
    meanSeatNormalizedScore: n > 0 ? Math.round((sum / n) * 10000) / 10000 : 0,
  };
}

/**
 * Seat-rotation helper: rotates which roster entry occupies which seat, so averaging over
 * `rosterSize` rotations gives every policy equal exposure to every map slot.
 * rotation k assigns roster[(seatIndex + k) % rosterSize] to seat `seatIndex`.
 */
export function rotateRoster<T>(roster: readonly T[], seatCount: number, rotation: number): T[] {
  if (roster.length === 0) throw new Error('rotateRoster: empty roster');
  const out: T[] = [];
  for (let seat = 0; seat < seatCount; seat++) {
    out.push(roster[(seat + rotation) % roster.length]!);
  }
  return out;
}
