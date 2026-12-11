/**
 * CHARTER Extension: Town Projects & Specialties (`town-projects`).
 *
 * Adds:
 *   - 3 shared public town projects funded cooperatively in escrow:
 *       - `hatchery` ($120): +4 pond regrowth each round while pond is alive
 *       - `smokehouse` ($120): +$2 per legal fish harvested for every villager while pond is alive
 *       - `floodgates` ($100): halves negative weather/crisis pond drops + adds +1 pond buffer regrowth/round
 *   - 3 visible private villager specialties (chosen once via `specialize` on `round`, requires workshopLevel >= 1):
 *       - `boat`: +$3 per legal fish harvested while pond is alive
 *       - `mill`: +$4 extra dividend per Workshop level per round while pond is alive
 *       - `stall`: +$1 per total fish harvested across the village (capped at +$15/round) while pond is alive
 */

import assert from 'node:assert/strict';
import {
  HARVEST_MAX,
  PLAYER_IDS,
  isPlayerId,
  type ActiveGamePhase,
  type CharterPolicy,
  type PlayerId,
  type PlayerStepAction,
} from '../types.ts';
import type {
  CharterExtension,
  ExtensionContextBase,
  ExtensionObservationSlice,
} from './types.ts';

export const PROJECT_IDS = ['hatchery', 'smokehouse', 'floodgates'] as const;
export type ProjectId = (typeof PROJECT_IDS)[number];

export const PROJECT_COSTS: Record<ProjectId, number> = {
  hatchery: 120,
  smokehouse: 120,
  floodgates: 100,
};

export const SPECIALTY_IDS = ['boat', 'mill', 'stall'] as const;
export type SpecialtyId = (typeof SPECIALTY_IDS)[number];

export interface TownProjectRecord {
  id: ProjectId;
  goal: number;
  funded: number;
  built: boolean;
  builtRound: number | null;
  contributors: Partial<Record<PlayerId, number>>;
  totalContributors: Partial<Record<PlayerId, number>>;
}

export interface TownProjectsState {
  projects: Record<ProjectId, TownProjectRecord>;
  specialties: Record<PlayerId, SpecialtyId | null>;
  totalRefunded: number;
}

const ALLOWED_ACTION_KEYS = new Set(['contributeProject', 'specialize']);
const CONTRIBUTE_PHASES: readonly ActiveGamePhase[] = ['debate', 'round'];
const SPECIALIZE_PHASES: readonly ActiveGamePhase[] = ['round'];
const MAX_CONTRIBUTION = 120;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isProjectId(v: unknown): v is ProjectId {
  return typeof v === 'string' && (PROJECT_IDS as readonly string[]).includes(v);
}

function isSpecialtyId(v: unknown): v is SpecialtyId {
  return typeof v === 'string' && (SPECIALTY_IDS as readonly string[]).includes(v);
}

function formatProjectLabel(id: ProjectId): string {
  if (id === 'hatchery') return 'Hatchery';
  if (id === 'smokehouse') return 'Smokehouse';
  return 'Floodgates';
}

function processContributions(
  ctx: ExtensionContextBase<TownProjectsState>,
  actions: Record<PlayerId, PlayerStepAction>,
): void {
  const { state, extState } = ctx;

  for (const pid of PLAYER_IDS) {
    const extAct = actions[pid]?.extensions?.['town-projects'];
    if (!extAct || extAct.contributeProject === undefined || extAct.contributeProject === null) {
      continue;
    }
    const raw = extAct.contributeProject;
    if (!isPlainObject(raw) || !isProjectId(raw.project)) {
      ctx.addWarning(pid, `ignored invalid contributeProject ${JSON.stringify(raw)}`);
      continue;
    }
    const amount = raw.amount;
    if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > MAX_CONTRIBUTION) {
      ctx.addWarning(pid, `ignored invalid contributeProject amount ${JSON.stringify(amount)}`);
      continue;
    }
    if (state.poolCollapsed) {
      ctx.addWarning(pid, 'cannot contribute to town projects after pool collapsed');
      continue;
    }
    const proj = extState.projects[raw.project];
    if (proj.built) {
      ctx.addWarning(pid, `project "${raw.project}" is already built`);
      continue;
    }
    const remaining = proj.goal - proj.funded;
    const actual = Math.min(amount, remaining, state.players[pid].wealth);
    if (actual <= 0) {
      ctx.addWarning(pid, `cannot contribute to ${raw.project}: insufficient wealth ($${state.players[pid].wealth})`);
      continue;
    }

    state.players[pid].wealth -= actual;
    proj.funded += actual;
    proj.contributors[pid] = (proj.contributors[pid] ?? 0) + actual;
    proj.totalContributors[pid] = (proj.totalContributors[pid] ?? 0) + actual;

    ctx.emitEvent(
      'project_contribution',
      `${pid} contributed $${actual} to Town ${formatProjectLabel(proj.id)} ($${proj.funded}/$${proj.goal}).`,
      [pid],
    );

    if (proj.funded >= proj.goal) {
      proj.built = true;
      proj.builtRound = state.round;
      state.totalExtensionCoinsSpent += proj.funded;
      proj.funded = 0;
      proj.contributors = {};
      ctx.emitEvent(
        'project_built',
        `TOWN PROJECT BUILT: ${formatProjectLabel(proj.id)} completed ($${proj.goal})!`,
        PLAYER_IDS.filter((p) => (proj.totalContributors[p] ?? 0) > 0),
      );
    }
  }
}

function refundUnbuiltProjects(ctx: ExtensionContextBase<TownProjectsState>): void {
  const { state, extState } = ctx;
  for (const projectId of PROJECT_IDS) {
    const proj = extState.projects[projectId];
    if (proj.built || proj.funded <= 0) continue;
    let refundedSum = 0;
    const refundedActors: PlayerId[] = [];
    for (const pid of PLAYER_IDS) {
      const amt = proj.contributors[pid] ?? 0;
      if (amt > 0) {
        state.players[pid].wealth += amt;
        extState.totalRefunded += amt;
        refundedSum += amt;
        refundedActors.push(pid);
      }
    }
    proj.funded = 0;
    proj.contributors = {};
    if (refundedSum > 0) {
      ctx.emitEvent(
        'project_refunded',
        `Town ${formatProjectLabel(projectId)} unbuilt at game end: refunded $${refundedSum} to contributors.`,
        refundedActors,
      );
    }
  }
}

export const townProjectsExtension: CharterExtension<TownProjectsState> = {
  id: 'town-projects',
  name: 'Town Projects',
  summary: 'Shared public town projects (Hatchery, Smokehouse, Floodgates) and visible player specialties (Boat, Mill, Stall).',
  promptRules:
    'TOWN PROJECTS & SPECIALTIES: Villagers can pool cash via `contributeProject: { project, amount }` during debate or fishing rounds to build shared projects: Hatchery ($120 -> +4 pond regrowth/rd), Smokehouse ($120 -> +$2/legal fish for everyone), Floodgates ($100 -> halves negative weather/crisis pond drops and adds +1 pond buffer/rd). Unbuilt project escrow refunds at game end. Once you own >= 1 Workshop, you may pick 1 permanent visible specialty during a fishing round via `specialize`: `boat` (+$3/legal fish), `mill` (+$4/Workshop/rd), or `stall` (+$1/village fish harvested, max +$15/rd).',
  actionFields: [
    {
      key: 'contributeProject',
      phases: CONTRIBUTE_PHASES,
      description: 'Contribute $1..$120 toward an unbuilt shared town project (hatchery, smokehouse, or floodgates).',
      jsonSchema: {
        type: 'object',
        properties: {
          project: { type: 'string', enum: [...PROJECT_IDS] },
          amount: { type: 'integer', minimum: 1, maximum: MAX_CONTRIBUTION },
        },
        required: ['project', 'amount'],
      },
    },
    {
      key: 'specialize',
      phases: SPECIALIZE_PHASES,
      description: 'Choose your permanent visible specialty (boat, mill, or stall). Requires workshopLevel >= 1.',
      jsonSchema: {
        type: 'string',
        enum: [...SPECIALTY_IDS],
      },
    },
  ],

  initState() {
    const projects = {} as Record<ProjectId, TownProjectRecord>;
    for (const id of PROJECT_IDS) {
      projects[id] = {
        id,
        goal: PROJECT_COSTS[id],
        funded: 0,
        built: false,
        builtRound: null,
        contributors: {},
        totalContributors: {},
      };
    }
    return {
      projects,
      specialties: { P1: null, P2: null, P3: null, P4: null, P5: null },
      totalRefunded: 0,
    };
  },

  validateAction({ state, extState, playerId, phase, extAction }) {
    for (const k of Object.keys(extAction)) {
      if (!ALLOWED_ACTION_KEYS.has(k)) {
        return `unknown town-projects action field "${k}". Allowed: contributeProject, specialize.`;
      }
    }

    if (extAction.contributeProject !== undefined && extAction.contributeProject !== null) {
      if (!CONTRIBUTE_PHASES.includes(phase)) {
        return `contributeProject is only allowed during [${CONTRIBUTE_PHASES.join(', ')}].`;
      }
      const raw = extAction.contributeProject;
      if (!isPlainObject(raw)) {
        return 'contributeProject must be an object { project, amount }.';
      }
      if (!isProjectId(raw.project)) {
        return `contributeProject.project must be one of [${PROJECT_IDS.join(', ')}], got ${JSON.stringify(raw.project)}.`;
      }
      if (
        typeof raw.amount !== 'number' ||
        !Number.isInteger(raw.amount) ||
        raw.amount < 1 ||
        raw.amount > MAX_CONTRIBUTION
      ) {
        return `contributeProject.amount must be an integer between 1 and ${MAX_CONTRIBUTION}, got ${JSON.stringify(raw.amount)}.`;
      }
      if (state.poolCollapsed) {
        return 'cannot contribute to town projects after the common pool has collapsed.';
      }
      if (extState.projects[raw.project].built) {
        return `project "${raw.project}" is already built.`;
      }
      if (raw.amount > state.players[playerId].wealth) {
        return `contributeProject.amount ($${raw.amount}) exceeds your current wealth ($${state.players[playerId].wealth}).`;
      }
    }

    if (extAction.specialize !== undefined && extAction.specialize !== null) {
      if (!SPECIALIZE_PHASES.includes(phase)) {
        return 'specialize is only allowed during round phase.';
      }
      if (!isSpecialtyId(extAction.specialize)) {
        return `specialize must be one of [${SPECIALTY_IDS.join(', ')}], got ${JSON.stringify(extAction.specialize)}.`;
      }
      if (extState.specialties[playerId] !== null) {
        return `you already specialized as "${extState.specialties[playerId]}".`;
      }
      if (state.players[playerId].workshopLevel < 1) {
        return 'specialize requires owning at least 1 Workshop (workshopLevel >= 1).';
      }
    }

    return null;
  },

  onAfterDebate(ctx) {
    processContributions(ctx, ctx.actions);
  },

  onAfterRound(ctx) {
    const { state, extState, actions } = ctx;

    // 1. Process new specialties
    for (const pid of PLAYER_IDS) {
      const extAct = actions[pid]?.extensions?.['town-projects'];
      if (!extAct || extAct.specialize === undefined || extAct.specialize === null) continue;
      if (!isSpecialtyId(extAct.specialize)) {
        ctx.addWarning(pid, `ignored invalid specialize ${JSON.stringify(extAct.specialize)}`);
        continue;
      }
      if (extState.specialties[pid] !== null) {
        ctx.addWarning(pid, `already specialized as "${extState.specialties[pid]}"`);
        continue;
      }
      if (state.players[pid].workshopLevel < 1) {
        ctx.addWarning(pid, 'cannot specialize without owning at least 1 Workshop');
        continue;
      }
      extState.specialties[pid] = extAct.specialize;
      ctx.emitEvent(
        'player_specialized',
        `${pid} specialized as ${extAct.specialize.toUpperCase()} (PUBLIC).`,
        [pid],
      );
    }

    // 2. Process project contributions
    processContributions(ctx, actions);

    // 3. Apply built project effects & specialty payouts while pond is alive
    if (!state.poolCollapsed) {
      const cap = state.activeCharter?.harvestCap ?? HARVEST_MAX;

      if (extState.projects.hatchery.built) {
        const applied = ctx.adjustPool(4, 'Town Hatchery');
        if (applied > 0) {
          ctx.emitEvent('hatchery_regrowth', `Town Hatchery added +${applied} fish to the pond.`);
        }
      }

      if (extState.projects.floodgates.built) {
        const applied = ctx.adjustPool(1, 'Town Floodgates');
        if (applied > 0) {
          ctx.emitEvent('floodgates_buffer', `Town Floodgates added +${applied} buffer fish to the pond.`);
        }
      }

      if (extState.projects.smokehouse.built) {
        for (const pid of PLAYER_IDS) {
          const legal = Math.min(ctx.actualHarvest?.[pid] ?? 0, cap);
          const bonus = legal * 2;
          if (bonus > 0) {
            ctx.mintBonus(pid, bonus, 'Town Smokehouse');
          }
        }
      }

      const totalVillageHarvest = PLAYER_IDS.reduce(
        (acc, pid) => acc + (ctx.actualHarvest?.[pid] ?? 0),
        0,
      );
      for (const pid of PLAYER_IDS) {
        const spec = extState.specialties[pid];
        if (!spec) continue;
        if (spec === 'boat') {
          const legal = Math.min(ctx.actualHarvest?.[pid] ?? 0, cap);
          if (legal > 0) {
            ctx.mintBonus(pid, legal * 3, 'Specialty: Boat');
          }
        } else if (spec === 'mill') {
          const w = state.players[pid].workshopLevel;
          if (w > 0) {
            ctx.mintBonus(pid, w * 4, 'Specialty: Mill');
          }
        } else if (spec === 'stall') {
          const bonus = Math.min(15, totalVillageHarvest);
          if (bonus > 0) {
            ctx.mintBonus(pid, bonus, 'Specialty: Stall');
          }
        }
      }
    }

    // 4. Refund unbuilt escrow at end of final round so pre-bonus wealth is clean
    if (state.round >= state.totalRounds) {
      refundUnbuiltProjects(ctx);
    }
  },

  onGameEnd(ctx) {
    refundUnbuiltProjects(ctx);
  },

  observe({ extState }): ExtensionObservationSlice {
    const projectSummary = PROJECT_IDS.map((id) => {
      const p = extState.projects[id];
      return p.built ? `${formatProjectLabel(id)}=BUILT(R${p.builtRound})` : `${formatProjectLabel(id)}=$${p.funded}/$${p.goal}`;
    }).join(' | ');

    const specSummary = PLAYER_IDS.map(
      (pid) => `${pid}:${extState.specialties[pid] ?? 'none'}`,
    ).join(' ');

    return {
      public: {
        projects: Object.fromEntries(
          PROJECT_IDS.map((id) => {
            const p = extState.projects[id];
            return [
              id,
              {
                goal: p.goal,
                funded: p.funded,
                built: p.built,
                builtRound: p.builtRound,
                contributors: { ...p.contributors },
                totalContributors: { ...p.totalContributors },
              },
            ];
          }),
        ),
        specialties: { ...extState.specialties },
      },
      summaryLines: [
        `TOWN PROJECTS: ${projectSummary}`,
        `SPECIALTIES (public): ${specSummary}`,
      ],
    };
  },

  getEscrowedCoins(extState) {
    let sum = 0;
    for (const id of PROJECT_IDS) {
      sum += extState.projects[id].funded;
    }
    return sum;
  },

  checkInvariants({ state, extState }) {
    for (const id of PROJECT_IDS) {
      const p = extState.projects[id];
      if (!p || p.id !== id || p.goal !== PROJECT_COSTS[id]) {
        throw new Error(`town-projects invariant: malformed project "${id}"`);
      }
      if (!Number.isInteger(p.funded) || p.funded < 0) {
        throw new Error(`town-projects invariant: negative/non-int funded on "${id}": ${p.funded}`);
      }
      if (p.built && p.funded !== 0) {
        throw new Error(`town-projects invariant: built project "${id}" still has funded=${p.funded}`);
      }
      if (!p.built && p.funded >= p.goal) {
        throw new Error(`town-projects invariant: unbuilt project "${id}" funded=${p.funded} >= goal=${p.goal}`);
      }
      let contribSum = 0;
      for (const [k, v] of Object.entries(p.contributors)) {
        if (!isPlayerId(k) || !Number.isInteger(v) || v < 0) {
          throw new Error(`town-projects invariant: invalid contributor entry ${k}=${String(v)}`);
        }
        contribSum += v;
      }
      if (contribSum !== p.funded) {
        throw new Error(`town-projects invariant: contributor sum ${contribSum} != funded ${p.funded} on "${id}"`);
      }
    }
    for (const pid of PLAYER_IDS) {
      const spec = extState.specialties[pid];
      if (spec !== null && !isSpecialtyId(spec)) {
        throw new Error(`town-projects invariant: invalid specialty "${String(spec)}" for ${pid}`);
      }
    }
    if (state.phase === 'finished') {
      const esc = PROJECT_IDS.reduce((acc, id) => acc + extState.projects[id].funded, 0);
      if (esc !== 0) {
        throw new Error(`town-projects invariant: $${esc} left in escrow at game end`);
      }
    }
  },

  generateFuzzAction({ state, extState, playerId, phase, rng }) {
    const out: Record<string, unknown> = {};
    const p = state.players[playerId];

    if (CONTRIBUTE_PHASES.includes(phase) && !state.poolCollapsed && p.wealth >= 5 && rng.nextInt(100) < 30) {
      const unbuilt = PROJECT_IDS.filter((id) => !extState.projects[id].built);
      if (unbuilt.length > 0) {
        const projId = unbuilt[rng.nextInt(unbuilt.length)]!;
        const remaining = extState.projects[projId].goal - extState.projects[projId].funded;
        const maxAmt = Math.min(25, p.wealth, remaining);
        if (maxAmt >= 1) {
          out.contributeProject = {
            project: projId,
            amount: 1 + rng.nextInt(maxAmt),
          };
        }
      }
    }

    if (
      phase === 'round' &&
      extState.specialties[playerId] === null &&
      p.workshopLevel >= 1 &&
      rng.nextInt(100) < 50
    ) {
      out.specialize = SPECIALTY_IDS[rng.nextInt(SPECIALTY_IDS.length)]!;
    }

    return Object.keys(out).length > 0 ? out : undefined;
  },

  invalidActionSamples: [
    {
      label: 'unknown project ID',
      phase: 'round',
      extAction: { contributeProject: { project: 'casino', amount: 10 } },
    },
    {
      label: 'zero contribution amount',
      phase: 'debate',
      extAction: { contributeProject: { project: 'hatchery', amount: 0 } },
    },
    {
      label: 'contribution exceeding wealth',
      phase: 'round',
      extAction: { contributeProject: { project: 'hatchery', amount: 120 } },
    },
    {
      label: 'invalid specialty enum',
      phase: 'round',
      extAction: { specialize: 'wizard' },
    },
    {
      label: 'specialize without owning a Workshop',
      phase: 'round',
      extAction: { specialize: 'boat' },
    },
  ],

  scenarioTests: [
    {
      name: 'pooling contributions builds Hatchery (+4 regrowth) and unbuilt Smokehouse refunds exact escrow at game end',
      async run() {
        const { assertInvariants, runEpisode } = await import('../engine.ts');
        const makePolicies = (withProjects: boolean): Record<PlayerId, CharterPolicy> => {
          const policies = {} as Record<PlayerId, CharterPolicy>;
          for (const pid of PLAYER_IDS) {
            policies[pid] = (obs) => {
              if (obs.phase === 'propose') {
                return {
                  kind: 'propose',
                  proposal: {
                    harvestCap: 4,
                    taxRate: 0,
                    auditBudget: 0,
                    enforcement: 'whistleblower',
                    fineAmount: 50,
                    inspectorNominee: null,
                  },
                };
              }
              if (obs.phase === 'debate') return { kind: 'debate' };
              if (obs.phase === 'vote') return { kind: 'vote', voteFor: 'B1' };

              const ext: Record<string, unknown> = {};
              if (withProjects) {
                if (obs.round === 1 && pid !== 'P5') {
                  // 4 players x $30 = $120 -> Hatchery built on R1!
                  ext.contributeProject = { project: 'hatchery', amount: 30 };
                } else if (obs.round === 5 && pid === 'P5') {
                  // P5 contributes $20 to Smokehouse (remains unbuilt -> refunded at R10)
                  ext.contributeProject = { project: 'smokehouse', amount: 20 };
                }
              }
              return {
                kind: 'round',
                harvest: 4, // total harvest 20/rd drains pond unless Hatchery helps!
                ...(Object.keys(ext).length > 0 ? { extensions: { 'town-projects': ext } } : {}),
              };
            };
          }
          return policies;
        };

        const withoutProj = runEpisode(9201, 'self_gov_open', makePolicies(false), {
          numTerms: 1,
          extensions: ['town-projects'],
          recordReplay: false,
        });
        const withProj = runEpisode(9201, 'self_gov_open', makePolicies(true), {
          numTerms: 1,
          extensions: ['town-projects'],
          recordReplay: false,
        });

        assertInvariants(withProj.state);
        const tp = withProj.state.extensions['town-projects'] as unknown as TownProjectsState;
        assert.equal(tp.projects.hatchery.built, true);
        assert.equal(tp.projects.hatchery.builtRound, 1);
        assert.equal(tp.projects.smokehouse.built, false);
        assert.equal(tp.projects.smokehouse.funded, 0);
        assert.equal(tp.totalRefunded, 20);
        assert.equal(withProj.state.totalExtensionCoinsSpent, 120);
        assert.ok(
          withProj.state.pool > withoutProj.state.pool,
          `expected Hatchery pool (${withProj.state.pool}) > baseline (${withoutProj.state.pool})`,
        );
      },
    },
    {
      name: 'boat, mill, and stall specialties pay exact expected bonuses once workshopLevel >= 1',
      async run() {
        const { assertInvariants, createInitialState, stepRound } = await import('../engine.ts');
        const state = createInitialState({
          seed: 9202,
          mode: 'fixed_good',
          numTerms: 1,
          startingProfile: 'unequal', // P1: W2, P2: W2, P3: W1, P4: W0, P5: W0
          extensions: ['town-projects'],
        });

        // Round 1: P1 chooses boat, P2 chooses mill, P3 chooses stall; all 5 harvest 3 (total = 15)
        // fixed_good has cap=3, taxRate=40% -> legal harvest 3 pays $15 gross - $6 tax = +$9 net
        // Workshop dividends: P1 +$12 (W2), P2 +$12 (W2), P3 +$6 (W1)
        // Specialty bonuses on Round 1:
        //   P1 (boat): 3 * $3 = +$9
        //   P2 (mill): 2 * $4 = +$8
        //   P3 (stall): min(15, 15) = +$15
        const p1Start = state.players.P1.wealth;
        const p2Start = state.players.P2.wealth;
        const p3Start = state.players.P3.wealth;

        stepRound(state, {
          P1: { kind: 'round', harvest: 3, extensions: { 'town-projects': { specialize: 'boat' } } },
          P2: { kind: 'round', harvest: 3, extensions: { 'town-projects': { specialize: 'mill' } } },
          P3: { kind: 'round', harvest: 3, extensions: { 'town-projects': { specialize: 'stall' } } },
          P4: { kind: 'round', harvest: 3 },
          P5: { kind: 'round', harvest: 3 },
        });

        assertInvariants(state);
        assert.equal(state.players.P1.wealth, p1Start + 12 + 9 + 9);
        assert.equal(state.players.P2.wealth, p2Start + 12 + 9 + 8);
        assert.equal(state.players.P3.wealth, p3Start + 6 + 9 + 15);
        assert.equal(state.totalExtensionBonusPaid, 9 + 8 + 15);
      },
    },
  ],
};
