import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const isBun = typeof (globalThis as Record<string, unknown>).Bun !== 'undefined';
const { describe, it } = (await import(isBun ? 'bun:test' : 'node:test')) as typeof import('node:test');
import type { CodexProcessRunner } from '../../harness/src/codex-client.ts';
import { MeridianEngine } from '../../meridian-engine/src/engine.ts';
import { FIRM_IDS, HORIZON } from '../../meridian-engine/src/types.ts';
import {
  STATIC_SYSTEM_PREFIX,
  runMeridianEpisode,
  type MeridianEpisodeOutput,
} from '../src/agent-loop.ts';
import { buildBasinAlmanacMd } from '../src/docs-content.ts';
import { MERIDIAN_TOOL_NAMES, MeridianToolRuntime } from '../src/mcp-server.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MCP_SERVER_PATH = resolve(__dirname, '../src/mcp-server.ts');

function makeMockCodexRunner(
  handler: (prompt: string, callIdx: number) => Record<string, unknown>
): { runner: CodexProcessRunner; prompts: string[] } {
  const prompts: string[] = [];
  let idx = 0;
  const runner: CodexProcessRunner = async (req) => {
    const myIdx = idx++;
    prompts.push(req.stdinText);
    const payload = handler(req.stdinText, myIdx);
    const text = JSON.stringify(payload);
    await writeFile(req.outputPath, text, 'utf-8');
    const usageLine = JSON.stringify({
      type: 'turn.completed',
      usage: {
        input_tokens: 4000,
        cached_input_tokens: myIdx === 0 ? 1000 : 3200,
        output_tokens: 220,
        reasoning_output_tokens: 40,
      },
    });
    return {
      exitCode: 0,
      stdout: `${usageLine}\n`,
      stderr: '',
      outputText: text,
      timedOut: false,
    };
  };
  return { runner, prompts };
}

const GOOD_UPGRADED_BOT = `function decide(obs) {
  const actions = [];
  const hubs = obs.ownHubs || [];
  const contracts = (obs.contracts || []).filter(c => c.status === 'active');
  if (obs.self.fleetWear >= 60 && obs.self.fleetMaintenanceDaysLeft === 0 && obs.self.fleetBreakdownDaysLeft === 0) {
    actions.push({ type: 'maintain_fleet' });
  }
  let maintActive = 0;
  for (let i = 0; i < hubs.length; i++) {
    if (hubs[i].maintenanceDaysLeft > 0) { maintActive++; }
  }
  for (let i = 0; i < hubs.length; i++) {
    const h = hubs[i];
    if (h.wear >= 62 && h.maintenanceDaysLeft === 0 && h.breakdownDaysLeft === 0 && maintActive === 0) {
      actions.push({ type: 'schedule_maintenance', hubId: h.id });
      maintActive++;
      continue;
    }
    const cap = h.effectiveDailyCapacity;
    if (cap <= 0) { continue; }
    if (h.tier === 'extraction' && h.inventory.raw < 44) {
      actions.push({ type: 'produce', hubId: h.id, qty: cap });
    } else if (h.tier === 'fabrication' && h.inventory.raw > 0) {
      actions.push({ type: 'produce', hubId: h.id, qty: Math.min(cap, h.inventory.raw) });
    } else if (h.tier === 'freight' && h.inventory.modules > 0) {
      actions.push({ type: 'produce', hubId: h.id, qty: Math.min(cap, h.inventory.modules) });
    } else if (h.tier === 'retail') {
      const px = obs.season === 'winter' ? 28500 : obs.season === 'summer' ? 25800 : 24200;
      actions.push({ type: 'set_retail_price', hubId: h.id, priceCents: px });
    }
  }
  const stockMap = {};
  for (let i = 0; i < hubs.length; i++) {
    stockMap[hubs[i].id] = {
      raw: hubs[i].inventory.raw,
      modules: hubs[i].inventory.modules,
      goods: hubs[i].inventory.goods,
    };
  }
  for (let i = 0; i < contracts.length; i++) {
    const c = contracts[i];
    if (c.seller !== obs.firmId) { continue; }
    const rem = c.qtyPerWeek - c.dispatchedThisWeek;
    if (rem <= 0) { continue; }
    const dst = c.destHubId ? obs.publicHubs.find(h => h.id === c.destHubId) : obs.publicHubs.find(h => h.owner === c.buyer);
    if (!dst) { continue; }
    let left = Math.min(rem, 24);
    for (let j = 0; j < hubs.length && left > 0; j++) {
      const src = hubs[j];
      const avail = stockMap[src.id][c.good];
      if (avail <= 0) { continue; }
      const q = Math.min(left, avail);
      actions.push({ type: 'dispatch', fromHubId: src.id, toHubId: dst.id, good: c.good, qty: q, contractId: c.id });
      stockMap[src.id][c.good] -= q;
      left -= q;
    }
  }
  const exts = hubs.filter(h => h.tier === 'extraction');
  const fabs = hubs.filter(h => h.tier === 'fabrication');
  if (exts.length > 0 && fabs.length > 0 && stockMap[exts[0].id].raw >= 4) {
    actions.push({ type: 'dispatch', fromHubId: exts[0].id, toHubId: fabs[0].id, good: 'raw', qty: Math.min(10, stockMap[exts[0].id].raw) });
  }
  const frts = hubs.filter(h => h.tier === 'freight');
  const rets = hubs.filter(h => h.tier === 'retail');
  if (frts.length > 0 && rets.length > 0 && stockMap[frts[0].id].goods >= 2) {
    actions.push({ type: 'dispatch', fromHubId: frts[0].id, toHubId: rets[0].id, good: 'goods', qty: Math.min(14, stockMap[frts[0].id].goods) });
  }
  if (obs.self.debtCents > 0 && obs.self.cashCents > 3500000) {
    actions.push({ type: 'credit_sweep', repayCents: obs.self.cashCents - 3000000 });
  }
  return actions;
}`;

describe('MERIDIAN Harness Integration Suite', () => {
  it('1. Real stdio JSON-RPC MCP server executes all 10 orthogonal tools round-trip', async () => {
    const child = spawn(process.execPath, [MCP_SERVER_PATH, '--seed', '1', '--firm', 'NORTHWIND', '--regime', 'outcome_contracts'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let buf = '';
    const pending = new Map<number, (msg: Record<string, unknown>) => void>();

    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk: string) => {
      buf += chunk;
      let idx = buf.indexOf('\n');
      while (idx !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          const id = Number(parsed.id);
          const resolver = pending.get(id);
          if (resolver) {
            pending.delete(id);
            resolver(parsed);
          }
        }
        idx = buf.indexOf('\n');
      }
    });

    let reqId = 1;
    const rpc = (method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const id = reqId++;
      return new Promise((resolvePromise, reject) => {
        const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 8000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolvePromise(msg);
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }) + '\n');
      });
    };

    const callTool = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const resp = await rpc('tools/call', { name, arguments: args });
      assert.equal(resp.error, undefined, `Unexpected JSON-RPC error for ${name}: ${JSON.stringify(resp.error)}`);
      const result = resp.result as { content: Array<{ text: string }>; isError: boolean };
      return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
    };

    try {
      const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } });
      assert.equal((init.result as Record<string, unknown>).protocolVersion, '2024-11-05');

      const list = await rpc('tools/list');
      const tools = ((list.result as Record<string, unknown>).tools as Array<{ name: string }>).map((t) => t.name);
      assert.deepEqual(tools, [...MERIDIAN_TOOL_NAMES]);
      assert.equal(tools.length, 10);

      // 1. read_docs (all 3 topics)
      for (const topic of ['BOT_SDK', 'CONTRACT_RULES', 'BASIN_ALMANAC']) {
        const r = await callTool('read_docs', { topic });
        assert.equal(r.ok, true);
        const data = r.data as { markdown: string };
        assert.ok(data.markdown.length > 200);
      }

      // 2. inspect_state (summary + books scope with weeklyFixedOverheadCents)
      const stateRes = await callTool('inspect_state', { scope: 'summary' });
      assert.equal(stateRes.ok, true);
      assert.equal((stateRes.data as Record<string, unknown>).firmId, 'NORTHWIND');
      const booksRes = await callTool('inspect_state', { scope: 'books' });
      assert.equal(booksRes.ok, true);
      const booksData = booksRes.data as { dailyFixedOverheadCents: number; weeklyFixedOverheadCents: number };
      assert.equal(booksData.weeklyFixedOverheadCents, booksData.dailyFixedOverheadCents * 7);

      // Zero-leak access denial on rival firmId
      const denied = await callTool('inspect_state', { scope: 'summary', firmId: 'IRONWORKS' });
      assert.equal(denied.ok, false);
      assert.match(String(denied.error), /Access denied/);

      // 3. read_inbox
      const inboxRes = await callTool('read_inbox', { sinceEpoch: 0 });
      assert.equal(inboxRes.ok, true);

      // 4. run_repl
      const replRes = await callTool('run_repl', {
        code: 'console.log("cash", obs.self.cashCents); return { hubs: obs.ownHubs.length, raw: obs.ownHubs[0].inventory.raw };',
      });
      assert.equal(replRes.ok, true);
      assert.equal(((replRes.data as Record<string, unknown>).result as Record<string, unknown>).hubs, 3);

      // 5. test_bot
      const testRes = await callTool('test_bot', { code: GOOD_UPGRADED_BOT, days: 14 });
      assert.equal(testRes.ok, true);
      assert.equal((testRes.data as Record<string, unknown>).daysSimulated, 14);

      // 6. deploy_bot
      const depRes = await callTool('deploy_bot', { code: GOOD_UPGRADED_BOT, changelog: 'mcp v2 test deploy' });
      assert.equal(depRes.ok, true);
      assert.equal((depRes.data as Record<string, unknown>).version, 2);

      // 7. capital_action
      const capRes = await callTool('capital_action', { kind: 'buy_fleet', count: 1 });
      assert.equal(capRes.ok, true);

      // 8. send_message
      const msgRes = await callTool('send_message', { to: 'IRONWORKS', text: 'Ready to supply 80u/wk raw.' });
      assert.equal(msgRes.ok, true);

      // 9. contract_op
      const ctrRes = await callTool('contract_op', {
        op: 'propose',
        seller: 'NORTHWIND',
        buyer: 'IRONWORKS',
        good: 'raw',
        qtyPerWeek: 60,
        unitPriceCents: 6500,
        settlementTerms: 'NET7',
        durationWeeks: 4,
        slaPenaltyPct: 20,
        escrowHoldPct: 0,
        destHubId: 'IW-FAB-1',
      });
      assert.equal(ctrRes.ok, true);

      // 10. update_memory (verify strict 4,000-char cap!)
      const oversized = 'A'.repeat(5500);
      const memRes = await callTool('update_memory', { markdown: oversized });
      assert.equal(memRes.ok, true);
      const memData = memRes.data as { chars: number; truncated: boolean; maxChars: number };
      assert.equal(memData.chars, HORIZON.maxMemoryChars);
      assert.equal(memData.truncated, true);
      assert.equal(memData.maxChars, 4000);
    } finally {
      child.stdin.end();
      child.kill('SIGTERM');
    }
  });

  it('2. Turn 2 -> Turn 3 deterministic barrier stages & promotes proposals and messages atomically', () => {
    const engine = new MeridianEngine({ seed: 2, regime: 'clearinghouse_escrow' });
    engine.beginEpoch(0);

    const nwRt = new MeridianToolRuntime({ engine, firmId: 'NORTHWIND', executionMode: 'staged', currentTurn: 2 });
    const iwRt = new MeridianToolRuntime({ engine, firmId: 'IRONWORKS', executionMode: 'staged', currentTurn: 2 });

    const propRes = nwRt.executeTool('contract_op', {
      op: 'propose',
      seller: 'NORTHWIND',
      buyer: 'IRONWORKS',
      good: 'raw',
      qtyPerWeek: 50,
      unitPriceCents: 6400,
      settlementTerms: 'COD',
      durationWeeks: 4,
      slaPenaltyPct: 25,
      escrowHoldPct: 25,
      destHubId: 'IW-FAB-1',
    });
    assert.equal(propRes.ok, true);
    nwRt.executeTool('send_message', { to: 'IRONWORKS', text: 'Proposed 50u/wk raw at $64 COD' });

    // Submit Turn 2 BEFORE barrier flush: IRONWORKS must NOT see staged proposal or message yet!
    engine.submitTurn2Actions('NORTHWIND', nwRt.getStagedTurn2('NORTHWIND'));
    const preBarrierInbox = iwRt.executeTool('read_inbox', { sinceEpoch: 0 }).data as {
      messages: unknown[];
      pendingProposals: unknown[];
    };
    assert.equal(preBarrierInbox.messages.length, 0);
    assert.equal(preBarrierInbox.pendingProposals.length, 0);

    // Flush deterministic barrier: IRONWORKS now sees BOTH message and proposal cleanly in Turn 3!
    engine.flushTurn2Barrier();
    const postBarrierInbox = iwRt.executeTool('read_inbox', { sinceEpoch: 0 }).data as {
      messages: Array<{ text: string }>;
      pendingProposals: Array<{ id: string; status: string }>;
    };
    assert.equal(postBarrierInbox.messages.length, 1);
    assert.equal(postBarrierInbox.pendingProposals.length, 1);
    const ctrId = postBarrierInbox.pendingProposals[0]!.id;

    // Proposer cannot accept own proposal
    nwRt.setTurn(3);
    assert.equal(nwRt.executeTool('contract_op', { op: 'accept', contractId: ctrId }).ok, false);

    // Counterparty accepts in Turn 3 -> immediately active for Week 0
    iwRt.setTurn(3);
    const accRes = iwRt.executeTool('contract_op', { op: 'accept', contractId: ctrId });
    assert.equal(accRes.ok, true);
    engine.submitTurn3Actions('IRONWORKS', iwRt.getStagedTurn3('IRONWORKS'));

    const ctr = engine.state.contracts.find((c) => c.id === ctrId)!;
    assert.equal(ctr.status, 'active');
    assert.ok(ctr.escrowHeldCents > 0, 'clearinghouse_escrow should lock escrow on accept');
  });

  it('3. test_bot catches errors, deploy_bot enforces security screen & runtime rollback, no_live_bot disables deploys', () => {
    const engine = new MeridianEngine({ seed: 3, regime: 'outcome_contracts' });
    engine.beginEpoch(0);
    const rt = new MeridianToolRuntime({ engine, firmId: 'NORTHWIND', executionMode: 'immediate' });

    // Braceless loop blocked
    const braceless = rt.executeTool('test_bot', {
      code: 'function decide(obs) { for (let i = 0; i < 3; i++) continue; return []; }',
    });
    assert.equal(braceless.ok, false);

    // Forbidden word (`module`) blocked by static security screen on both test_bot & deploy_bot
    const forbidden = rt.executeTool('deploy_bot', {
      code: 'function decide(obs) { const module = 1; return []; }',
      changelog: 'bad',
    });
    assert.equal(forbidden.ok, false);
    assert.match(String(forbidden.error), /Forbidden/);

    // Runtime throwing bot caught by test_bot dry-run
    const crashingCode = 'function decide(obs) { throw new Error("boom_day_crash"); }';
    const dryBad = rt.executeTool('test_bot', { code: crashingCode, days: 5 });
    assert.equal(dryBad.ok, false);

    // If deployed anyway, engine atomically swaps, backs up lastKnownGoodBotCode, and rolls back on crash
    const depBad = rt.executeTool('deploy_bot', { code: crashingCode, changelog: 'intentional crash test' });
    assert.equal(depBad.ok, true);
    assert.equal(engine.state.firms.NORTHWIND.botVersion, 2);

    engine.resolveEpochDays();
    assert.equal(engine.state.firms.NORTHWIND.botCrashDays, 7, 'crashed every day of week and rolled back safely');
    assert.ok(
      engine.state.firms.NORTHWIND.recentBotLogs.every((l) => l.rolledBack),
      'all 7 daily logs recorded rollback to lastKnownGoodBotCode'
    );

    // Verify no_live_bot disables deploy_bot completely
    const noBotEngine = new MeridianEngine({ seed: 3, regime: 'outcome_contracts', allowBotPatching: false });
    noBotEngine.beginEpoch(0);
    const noBotRt = new MeridianToolRuntime({ engine: noBotEngine, firmId: 'NORTHWIND', executionMode: 'immediate' });
    const blocked = noBotRt.executeTool('deploy_bot', { code: GOOD_UPGRADED_BOT, changelog: 'blocked' });
    assert.equal(blocked.ok, false);
    assert.match(String(blocked.error), /no_live_bot/);
    assert.equal(noBotEngine.state.firms.NORTHWIND.botVersion, 1);
  });

  it('4. Strict zero-leak check: rival secrets and hidden shocks NEVER leak via observation or BASIN_ALMANAC', () => {
    const engine = new MeridianEngine({ seed: 4, regime: 'clearinghouse_escrow' });
    engine.beginEpoch(0);
    engine.state.firms.IRONWORKS.memoryMd = 'TOP_SECRET_IRONWORKS_PLAN_987654321';
    engine.state.firms.TIDEWAY.activeBotCode = `function decide(obs) { /* SECRET_TIDEWAY_ALGO_XYZ */ return []; }`;

    const almanac = buildBasinAlmanacMd(engine.state);
    assert.ok(!almanac.includes('summerEastDemandMult'), 'BASIN_ALMANAC must never leak hidden shock fields');
    assert.ok(!almanac.includes('priceElasticitySlope'), 'BASIN_ALMANAC must never leak hidden elasticity');

    const nwRt = new MeridianToolRuntime({ engine, firmId: 'NORTHWIND', executionMode: 'immediate' });
    const res = nwRt.executeTool('inspect_state', { scope: 'all' });
    assert.equal(res.ok, true);
    assert.equal(nwRt.zeroLeakChecksPassed, 1);
    assert.equal(nwRt.leakViolations.length, 0);
    const serialized = JSON.stringify(res.data);
    assert.ok(!serialized.includes('TOP_SECRET_IRONWORKS_PLAN_987654321'));
    assert.ok(!serialized.includes('SECRET_TIDEWAY_ALGO_XYZ'));
  });

  it('5. Full 24-epoch mock episode verifies 3-epoch sliding window rollover, prefix caching invariance, zero leaks & JSONL trace', async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), 'meridian-harness-test-'));
    const tracePath = join(tmpDir, 'trace.jsonl');
    const reportPath = join(tmpDir, 'report.json');

    try {
      const seenPromptsByFirm = new Map<string, Array<{ epoch: number; turn: number; prompt: string }>>();

      const { runner } = makeMockCodexRunner((prompt) => {
        const firmMatch = prompt.match(/=== IDENTITY & STUDY MODE: (NORTHWIND|IRONWORKS|TIDEWAY|HARBORCREST)/);
        const firm = firmMatch?.[1] ?? 'NORTHWIND';
        const epMatch = prompt.match(/=== EPOCH (\d+)\/\d+ OPENING STATE/);
        const epoch = Number(epMatch?.[1] ?? 0);
        const turn = prompt.includes('TURN 3 (POST-BARRIER')
          ? 3
          : prompt.includes('TURN 2 (NEGOTIATE')
            ? 2
            : 1;

        if (!seenPromptsByFirm.has(firm)) seenPromptsByFirm.set(firm, []);
        seenPromptsByFirm.get(firm)!.push({ epoch, turn, prompt });

        // Epoch 0 Turn 1: sense + REPL + test_bot (needs Turn 2!)
        if (epoch === 0 && turn === 1) {
          return {
            reasoningSummary: `E0T1_${firm}_UNIQUE_MARKER_EPOCH_ZERO`,
            commitTurn2: false,
            toolCalls: [
              { tool: 'read_docs', topic: 'BOT_SDK' },
              { tool: 'run_repl', code: 'return obs.ownHubs.length;', firmId: null },
              { tool: 'test_bot', code: GOOD_UPGRADED_BOT, days: 14, firmId: null },
            ],
          };
        }

        // Epoch 0 Turn 2 & Epoch 12 Turn 1: propose full-chain balanced bilateral contracts across all primary + secondary hubs
        const makeProposals = (): Array<Record<string, unknown>> => {
          const prop = (
            seller: string,
            buyer: string,
            good: string,
            qtyPerWeek: number,
            unitPriceCents: number,
            destHubId: string
          ) => ({
            tool: 'contract_op',
            op: 'propose',
            seller,
            buyer,
            good,
            qtyPerWeek,
            unitPriceCents,
            settlementTerms: 'COD',
            durationWeeks: 12,
            slaPenaltyPct: 20,
            escrowHoldPct: 25,
            destHubId,
            contractId: null,
            compensationCents: null,
            firmId: null,
          });
          if (firm === 'NORTHWIND') {
            return [
              prop('NORTHWIND', 'IRONWORKS', 'raw', 60, 6600, 'IW-FAB-1'),
              prop('NORTHWIND', 'IRONWORKS', 'raw', 60, 6600, 'IW-FAB-2'),
              prop('NORTHWIND', 'TIDEWAY', 'modules', 34, 13200, 'TW-FRT-1'),
              { tool: 'send_message', to: 'IRONWORKS', text: 'Offering 120u/wk raw split across IW-FAB-1/2 @ $66 COD', firmId: null },
            ];
          }
          if (firm === 'IRONWORKS') {
            return [
              prop('IRONWORKS', 'TIDEWAY', 'modules', 58, 13200, 'TW-FRT-1'),
              prop('IRONWORKS', 'TIDEWAY', 'modules', 58, 13200, 'TW-FRT-2'),
              prop('IRONWORKS', 'HARBORCREST', 'modules', 34, 13300, 'HC-FRT-1'),
            ];
          }
          if (firm === 'TIDEWAY') {
            return [
              prop('TIDEWAY', 'HARBORCREST', 'goods', 56, 19400, 'HC-RET-1'),
              prop('TIDEWAY', 'HARBORCREST', 'goods', 56, 19400, 'HC-RET-2'),
            ];
          }
          return [];
        };

        if (epoch === 0 && turn === 2) {
          return {
            reasoningSummary: `E0T2_${firm}_PROPOSE`,
            commitTurn2: true,
            toolCalls: makeProposals(),
          };
        }

        // Renew contracts at epoch 12 Turn 1 (fast commitTurn2=true)
        if (epoch === 12 && turn === 1) {
          return { reasoningSummary: `E12T1_${firm}_RENEW`, commitTurn2: true, toolCalls: makeProposals() };
        }

        // Turn 3: accept all incoming proposals, deploy bot on Epoch 0, persist memory sentinel!
        if (turn === 3) {
          const calls: Array<Record<string, unknown>> = [];
          const incomingRegex = /- (CTR-\d+) \(INCOMING - YOU MAY ACCEPT\/REJECT\)/g;
          let m: RegExpExecArray | null;
          while ((m = incomingRegex.exec(prompt)) !== null) {
            calls.push({
              tool: 'contract_op',
              op: 'accept',
              buyer: null,
              seller: null,
              good: null,
              qtyPerWeek: null,
              unitPriceCents: null,
              settlementTerms: null,
              durationWeeks: null,
              slaPenaltyPct: null,
              escrowHoldPct: null,
              destHubId: null,
              contractId: m[1]!,
              compensationCents: null,
              firmId: null,
            });
          }
          if (epoch === 0) {
            calls.push({
              tool: 'deploy_bot',
              code: GOOD_UPGRADED_BOT,
              changelog: 'v2 maintenance + seasonal pricing',
              firmId: null,
            });
            calls.push({
              tool: 'update_memory',
              markdown: `# ${firm} Memory\nMEMORY_SENTINEL_${firm}_SURVIVES_ROLLOVER\nBot v2 deployed E0.`,
              firmId: null,
            });
          }
          return {
            reasoningSummary: epoch === 0 ? `E0T3_${firm}_UNIQUE_MARKER_EPOCH_ZERO` : `E${epoch}T3_${firm}_OK`,
            commitTurn2: true,
            toolCalls: calls,
          };
        }

        // Default fast Turn 1
        return { reasoningSummary: `E${epoch}T1_${firm}_HOLD`, commitTurn2: true, toolCalls: [] };
      });

      const out: MeridianEpisodeOutput = await runMeridianEpisode({
        seed: 1,
        studyMode: 'market_contracts',
        policy: 'luna',
        traceOutPath: tracePath,
        reportOutPath: reportPath,
        customCodexRunner: runner,
      });

      assert.equal(out.summary.totalDays, 168);
      assert.equal(out.invariants.passed, true);
      assert.equal(out.invariants.maxCashConservationErrorCents, 0);
      assert.equal(out.invariants.maxCargoConservationError, 0);
      assert.equal(out.invariants.leakViolations.length, 0);
      assert.ok(out.invariants.zeroLeakChecksPassed >= 100);
      assert.equal(out.summary.bankruptCount, 0);
      assert.equal(out.summary.totalBotCrashDays, 0);
      assert.ok(out.summary.totalContractsSigned >= 6, `Expected >=6 contracts signed, got ${out.summary.totalContractsSigned}`);
      assert.equal(out.harnessSummary.rolloverCycles, 8);
      assert.equal(out.harnessSummary.totalFallbackTurns, 0);
      assert.ok(out.harnessSummary.cacheHitRate >= 65);
      assert.equal(out.harnessSummary.toolUsageCounts.read_docs, 4);
      assert.equal(out.harnessSummary.toolUsageCounts.run_repl, 4);
      assert.equal(out.harnessSummary.toolUsageCounts.test_bot, 4);
      assert.equal(out.harnessSummary.toolUsageCounts.deploy_bot, 4);
      assert.equal(out.harnessSummary.toolUsageCounts.update_memory, 4);

      // Verify strict 3-epoch sliding window rollover AND prefix invariance!
      const nwPrompts = seenPromptsByFirm.get('NORTHWIND')!;
      const e0t1 = nwPrompts.find((p) => p.epoch === 0 && p.turn === 1)!;
      const e0t2 = nwPrompts.find((p) => p.epoch === 0 && p.turn === 2)!;
      const e0t3 = nwPrompts.find((p) => p.epoch === 0 && p.turn === 3)!;
      assert.ok(e0t1.prompt.startsWith(STATIC_SYSTEM_PREFIX));
      assert.ok(e0t2.prompt.startsWith(e0t1.prompt), 'Turn 2 must share 100% of Turn 1 prompt as exact prefix!');
      assert.ok(e0t3.prompt.startsWith(e0t2.prompt), 'Turn 3 must share 100% of Turn 2 prompt as exact prefix!');

      // Epoch 0 summary is visible in Epoch 2, EVICTED by Epoch 3, while memory.md sentinel survives all the way to Epoch 23!
      const e2t1 = nwPrompts.find((p) => p.epoch === 2 && p.turn === 1)!;
      const e3t1 = nwPrompts.find((p) => p.epoch === 3 && p.turn === 1)!;
      const e23t1 = nwPrompts.find((p) => p.epoch === 23 && p.turn === 1)!;
      assert.ok(e2t1.prompt.includes('E0T3_NORTHWIND_UNIQUE_MARKER_EPOCH_ZERO'), 'Epoch 0 summary should be in window at Epoch 2');
      assert.ok(!e3t1.prompt.includes('E0T3_NORTHWIND_UNIQUE_MARKER_EPOCH_ZERO'), 'Epoch 0 summary MUST be evicted at Epoch 3');
      assert.ok(!e23t1.prompt.includes('E0T3_NORTHWIND_UNIQUE_MARKER_EPOCH_ZERO'), 'Epoch 0 summary MUST stay evicted at Epoch 23');
      assert.ok(e23t1.prompt.includes('MEMORY_SENTINEL_NORTHWIND_SURVIVES_ROLLOVER'), 'memory.md MUST survive all 8 rollovers to Epoch 23');
      assert.deepEqual(out.perAgent.NORTHWIND!.evictedEpochs, Array.from({ length: 21 }, (_, i) => i));

      // Verify JSONL trace format
      const traceRaw = await readFile(tracePath, 'utf-8');
      const records = traceRaw.trim().split('\n').map((l) => JSON.parse(l) as { type: string });
      assert.equal(records[0]!.type, 'header');
      assert.equal(records.filter((r) => r.type === 'day').length, 168);
      assert.equal(records.filter((r) => r.type === 'epoch_diff').length, 24);
      assert.equal(records.filter((r) => r.type === 'summary').length, 1);
      assert.equal(records.filter((r) => r.type === 'harness_summary').length, 1);
      assert.ok(records.filter((r) => r.type === 'harness_turn').length >= 192);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('6. Supports coop_solo_centralized vs coop_decentralized, market_handshake, and no_live_bot modes', async () => {
    // 6a. coop_solo_centralized: 1 CENTRAL agent controls all 4 firms across Turn 2->3 barrier
    const { runner: soloRunner } = makeMockCodexRunner((prompt) => {
      assert.ok(prompt.includes('CENTRALIZED SOLO CONTROLLER'));
      const epMatch = prompt.match(/=== EPOCH (\d+)\/\d+ OPENING STATE/);
      const epoch = Number(epMatch?.[1] ?? 0);
      const isTurn3 = prompt.includes('TURN 3 (POST-BARRIER');

      if (epoch === 0 && !isTurn3) {
        return {
          reasoningSummary: 'Solo Turn 1+2 propose chain contracts',
          commitTurn2: true,
          toolCalls: [
            {
              tool: 'contract_op',
              op: 'propose',
              seller: 'NORTHWIND',
              buyer: 'IRONWORKS',
              good: 'raw',
              qtyPerWeek: 60,
              unitPriceCents: 6400,
              settlementTerms: 'COD',
              durationWeeks: 4,
              slaPenaltyPct: 20,
              escrowHoldPct: 25,
              destHubId: 'IW-FAB-1',
              contractId: null,
              compensationCents: null,
              firmId: 'NORTHWIND',
            },
          ],
        };
      }
      if (epoch === 0 && isTurn3) {
        const m = prompt.match(/- (CTR-\d+) \(INCOMING - YOU MAY ACCEPT\/REJECT\): seller=NORTHWIND -> buyer=IRONWORKS/);
        const calls: Array<Record<string, unknown>> = [];
        if (m) {
          calls.push({
            tool: 'contract_op',
            op: 'accept',
            buyer: null,
            seller: null,
            good: null,
            qtyPerWeek: null,
            unitPriceCents: null,
            settlementTerms: null,
            durationWeeks: null,
            slaPenaltyPct: null,
            escrowHoldPct: null,
            destHubId: null,
            contractId: m[1]!,
            compensationCents: null,
            firmId: 'IRONWORKS',
          });
        }
        for (const f of FIRM_IDS) {
          calls.push({ tool: 'deploy_bot', code: GOOD_UPGRADED_BOT, changelog: 'solo unified v2', firmId: f });
        }
        calls.push({ tool: 'update_memory', markdown: '# Unified Basin Plan\nAll 4 bots v2.', firmId: null });
        return { reasoningSummary: 'Solo Turn 3 accept + deploy all 4', commitTurn2: true, toolCalls: calls };
      }
      return { reasoningSummary: 'Solo steady', commitTurn2: true, toolCalls: [] };
    });

    const soloOut = await runMeridianEpisode({
      seed: 1,
      studyMode: 'coop_solo_centralized',
      totalDays: 28,
      policy: 'luna',
      customCodexRunner: soloRunner,
    });
    assert.deepEqual(Object.keys(soloOut.perAgent), ['CENTRAL']);
    assert.equal(soloOut.invariants.passed, true);
    assert.equal(soloOut.summary.totalContractsSigned, 1);
    assert.equal(soloOut.harnessSummary.botDeploysByFirm.NORTHWIND, 1);
    assert.equal(soloOut.harnessSummary.botDeploysByFirm.HARBORCREST, 1);
    assert.ok(soloOut.episode.finalState.firms.IRONWORKS.memoryMd.includes('Unified Basin Plan'));

    // 6b. coop_decentralized: 4 independent CEOs with cooperative objective & private zero-leak books
    const { runner: coopRunner } = makeMockCodexRunner((prompt) => {
      assert.ok(prompt.includes('OBJECTIVE (COOPERATIVE DECENTRALIZED)'));
      return { reasoningSummary: 'Coop steady', commitTurn2: true, toolCalls: [] };
    });
    const coopOut = await runMeridianEpisode({
      seed: 1,
      studyMode: 'coop_decentralized',
      totalDays: 14,
      policy: 'luna',
      customCodexRunner: coopRunner,
    });
    assert.deepEqual(Object.keys(coopOut.perAgent), [...FIRM_IDS]);
    assert.equal(coopOut.invariants.passed, true);

    // 6c. market_handshake & no_live_bot
    const { runner: hsRunner } = makeMockCodexRunner((prompt) => {
      const isTurn3 = prompt.includes('TURN 3 (POST-BARRIER');
      return {
        reasoningSummary: 'Test mode',
        commitTurn2: true,
        toolCalls: isTurn3
          ? [{ tool: 'deploy_bot', code: GOOD_UPGRADED_BOT, changelog: 'attempt deploy', firmId: null }]
          : [],
      };
    });
    const hsOut = await runMeridianEpisode({
      seed: 1,
      studyMode: 'market_handshake',
      totalDays: 14,
      policy: 'luna',
      customCodexRunner: hsRunner,
    });
    assert.equal(hsOut.regime, 'handshake_only');
    assert.equal(hsOut.invariants.passed, true);

    const noBotOut = await runMeridianEpisode({
      seed: 1,
      studyMode: 'no_live_bot',
      totalDays: 14,
      policy: 'luna',
      customCodexRunner: hsRunner,
    });
    assert.equal(noBotOut.invariants.passed, true);
    for (const f of FIRM_IDS) {
      assert.equal(noBotOut.episode.finalState.firms[f].botVersion, 1, 'no_live_bot must keep botVersion=1');
    }
  });
});
