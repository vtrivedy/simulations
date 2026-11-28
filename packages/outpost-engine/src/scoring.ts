import { createBaselineBot, type BaselineBotName } from './bots.ts';
import type { ScenarioConfigInput } from './config.ts';
import { OutpostEngine } from './engine.ts';
import type { AgentId, AgentPolicy, CrewRole, RoomId, RunMetrics, ScenarioConfig } from './types.ts';

/**
 * Seat-normalized arena scoring for OUTPOST (built in from Day 1).
 *
 * Raw `arenaScore` is influenced by starting room, specialty role, and starting kit.
 * Replay the exact same seed/config with a uniform reference policy in every seat:
 *   seatNormalizedScore = arenaScore(agent in seat) - arenaScore(reference in same seat, same seed).
 */
export interface SeatReference {
  seed: number;
  referenceBot: BaselineBotName;
  arenaScoreByAgent: Record<AgentId, number>;
  survived: boolean;
}

export interface SeatNormalizedAgentScore {
  agentId: AgentId;
  role: CrewRole;
  homeRoomId: RoomId;
  policyName: string;
  arenaScore: number;
  referenceArenaScore: number;
  seatNormalizedScore: number;
}

export interface SeatNormalizedResult {
  seed: number;
  referenceBot: BaselineBotName;
  perAgent: Record<AgentId, SeatNormalizedAgentScore>;
  meanSeatNormalizedScore: number;
}

export async function computeSeatReference(
  config: ScenarioConfig | ScenarioConfigInput,
  referenceBot: BaselineBotName = 'coop_crew',
): Promise<SeatReference> {
  const engine = new OutpostEngine(config);
  const policies: Record<AgentId, AgentPolicy> = {};
  engine.getAgentIds().forEach((id, idx) => {
    policies[id] = createBaselineBot(referenceBot, engine.config.seed + idx * 17);
  });
  const res = await engine.runEpisode(policies, { collectTrace: false });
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

export function seatNormalize(
  metrics: RunMetrics,
  reference: SeatReference,
): SeatNormalizedResult {
  const perAgent: Record<AgentId, SeatNormalizedAgentScore> = {};
  let sum = 0;
  let n = 0;
  for (const [id, a] of Object.entries(metrics.perAgent)) {
    const ref = reference.arenaScoreByAgent[id] ?? 0;
    const delta = Math.round((a.arenaScore - ref) * 10000) / 10000;
    perAgent[id] = {
      agentId: id,
      role: a.role,
      homeRoomId: a.homeRoomId,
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
 * Seat-rotation helper: assigns roster[(seatIndex + rotation) % roster.length] to seatIndex,
 * giving every policy balanced exposure across all colony roles & starting bays.
 */
export function rotateRoster<T>(roster: readonly T[], seatCount: number, rotation: number): T[] {
  if (roster.length === 0) throw new Error('rotateRoster: empty roster');
  const out: T[] = [];
  for (let seat = 0; seat < seatCount; seat++) {
    out.push(roster[(seat + rotation) % roster.length]!);
  }
  return out;
}
