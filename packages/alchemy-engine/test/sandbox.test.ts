/**
 * Security & isolation unit test suite for the ALCHEMY hardened JS automaton sandbox (`sandbox.ts`).
 * Compatible with BOTH `node --test` and `bun test` via `node:test` + `node:assert/strict`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createEmptyReagentRecord,
  executeAutomatonTick,
  isSandboxAvailable,
  screenAutomatonCode,
} from '../src/index.ts';
import type { AutomatonStateView, SandboxExecutionOptions } from '../src/index.ts';

function makeSampleState(): AutomatonStateView {
  const inventory = createEmptyReagentRecord();
  inventory.aether = 4;
  inventory.cinder = 4;
  return {
    tick: 10,
    maxTicks: 180,
    gold: 150,
    inventory,
    vats: {
      aether: { qty: 8, maxQty: 12, assayed: false },
      cinder: { qty: 8, maxQty: 12, assayed: false },
      brine: { qty: 8, maxQty: 12, assayed: false },
      verdant: { qty: 8, maxQty: 12, assayed: false },
    },
    benches: {
      crucible: { level: 1, integrity: 100, status: 'nominal', lastTemp: null },
      distiller: { level: 1, integrity: 100, status: 'nominal', lastTemp: null },
      condenser: { level: 1, integrity: 100, status: 'nominal', lastTemp: null },
      catalyst_rig: { level: 1, integrity: 100, status: 'nominal', lastTemp: null },
    },
    orders: [],
    discoveredLaws: [],
    memory: { counter: 1 },
  };
}

const DEFAULT_OPTS: SandboxExecutionOptions = {
  timeoutMs: 15,
  maxLoopOps: 25000,
  maxActions: 2,
  maxCodeChars: 8000,
};

describe('ALCHEMY JS Automaton Sandbox Security & Isolation', () => {
  it('detects Node/Bun vm sandbox availability', () => {
    assert.equal(isSandboxAvailable(), true);
  });

  it('executes valid deterministic automaton code and caps actions at maxActions', () => {
    const code = `
      function tick(state) {
        return [
          { type: 'gather', essence: 'aether' },
          { type: 'gather', essence: 'cinder' },
          { type: 'gather', essence: 'brine' }
        ];
      }
    `;
    const res = executeAutomatonTick(code, makeSampleState(), DEFAULT_OPTS);
    assert.equal(res.ok, true);
    assert.equal(res.securityViolation, false);
    assert.equal(res.actions.length, 2);
    assert.deepEqual(res.actions[0], { type: 'gather', essence: 'aether' });
    assert.deepEqual(res.actions[1], { type: 'gather', essence: 'cinder' });
  });

  it('blocks direct constructor-chain escape: this.constructor.constructor("return process")()', () => {
    const malicious = `
      function tick(state) {
        const p = this.constructor.constructor('return process')();
        return { type: 'set_memory', key: 'env', value: String(p) };
      }
    `;
    assert.equal(screenAutomatonCode(malicious).allowed, false);

    // Layer 1 blocks it
    const r1 = executeAutomatonTick(malicious, makeSampleState(), DEFAULT_OPTS, false);
    assert.equal(r1.ok, false);
    assert.equal(r1.securityViolation, true);

    // EVEN bypassing Layer 1 static screening, Layer 3 node:vm realm blocks it!
    const r3 = executeAutomatonTick(malicious, makeSampleState(), DEFAULT_OPTS, true);
    assert.equal(r3.ok, false);
    assert.equal(r3.actions.length, 0);
  });

  it('blocks obfuscated computed-property Function escape (bypassing static token screen)', () => {
    const obfuscated = `
      function tick(state) {
        var c = 'con' + 'structor';
        var fn = ({})[c][c]('return pro' + 'cess');
        var proc = fn();
        return { type: 'set_memory', key: 'leak', value: Object.keys(proc) };
      }
    `;
    const res = executeAutomatonTick(obfuscated, makeSampleState(), DEFAULT_OPTS, false);
    assert.equal(res.ok, false);
    assert.equal(res.actions.length, 0);
    assert.ok(res.error !== null);
  });

  it('blocks state.constructor.constructor host-membrane escape (JSON membrane guarantees zero host refs)', () => {
    const hostEscape = `
      function tick(state) {
        var c = 'con' + 'structor';
        var fn = state[c][c]('return pro' + 'cess');
        return { type: 'set_memory', key: 'leak', value: typeof fn() };
      }
    `;
    const res = executeAutomatonTick(hostEscape, makeSampleState(), DEFAULT_OPTS, true);
    assert.equal(res.ok, false);
    assert.equal(res.actions.length, 0);
  });

  it('blocks infinite while(true){} and for(;;){} loops deterministically without hanging', () => {
    const infWhile = `
      function tick(state) {
        while (true) {}
        return { type: 'noop' };
      }
    `;
    const r1 = executeAutomatonTick(infWhile, makeSampleState(), DEFAULT_OPTS);
    assert.equal(r1.ok, false);
    assert.equal(r1.securityViolation, true);
    assert.ok(r1.durationMs < 500, `Expected fast termination, got ${r1.durationMs}ms`);

    const infFor = `
      function tick(state) {
        for (;;) { var x = 1; }
      }
    `;
    const r2 = executeAutomatonTick(infFor, makeSampleState(), DEFAULT_OPTS);
    assert.equal(r2.ok, false);
    assert.equal(r2.securityViolation, true);
    assert.ok(r2.durationMs < 500);

    const braceless = `
      function tick(state) {
        while (true);
      }
    `;
    const r3 = executeAutomatonTick(braceless, makeSampleState(), DEFAULT_OPTS);
    assert.equal(r3.ok, false);
    assert.equal(r3.securityViolation, true);
  });

  it('blocks prototype pollution on both host Object.prototype and realm intrinsics', () => {
    const directProto = `
      function tick(state) {
        Object.prototype.pwned = 'yes';
        return { type: 'noop' };
      }
    `;
    const r1 = executeAutomatonTick(directProto, makeSampleState(), DEFAULT_OPTS, false);
    assert.equal(r1.ok, false);
    assert.equal(r1.securityViolation, true);
    assert.equal(({} as Record<string, unknown>).pwned, undefined);

    // Even bypassing Layer 1 static screen, realm Object.prototype is frozen AND isolated from host!
    const obfuscatedProto = `
      function tick(state) {
        var p = 'pro' + 'totype';
        Object[p].pwned = 'yes';
        return { type: 'noop' };
      }
    `;
    const r2 = executeAutomatonTick(obfuscatedProto, makeSampleState(), DEFAULT_OPTS, true);
    assert.equal(r2.ok, false);
    assert.equal(({} as Record<string, unknown>).pwned, undefined);
  });

  it('blocks mutating read-only frozen state snapshot', () => {
    const mutateState = `
      function tick(state) {
        state.gold = 999999;
        state.inventory.philosopher_salt = 99;
        return { type: 'noop' };
      }
    `;
    const state = makeSampleState();
    const res = executeAutomatonTick(mutateState, state, DEFAULT_OPTS);
    assert.equal(res.ok, false);
    assert.equal(state.gold, 150);
    assert.equal(state.inventory.philosopher_salt, 0);
  });

  it('blocks forbidden globals (process, require, import, fetch, eval, Function, globalThis)', () => {
    const samples = [
      'function tick(){ return process.env; }',
      'function tick(){ return require("fs"); }',
      'function tick(){ return import("fs"); }',
      'function tick(){ return fetch("http://localhost"); }',
      'function tick(){ return eval("1+1"); }',
      'function tick(){ return new Function("return 1")(); }',
      'function tick(){ return globalThis; }',
    ];
    for (const code of samples) {
      const res = executeAutomatonTick(code, makeSampleState(), DEFAULT_OPTS);
      assert.equal(res.ok, false, `Expected blocked for: ${code}`);
      assert.equal(res.securityViolation, true, `Expected securityViolation for: ${code}`);
    }
  });

  it('blocks memory DoS payloads like "a".repeat(1e9) and disables Math.random / Date for determinism', () => {
    const memDos = `
      function tick(state) {
        var bomb = 'a'.repeat(1e9);
        return { type: 'set_memory', key: 'x', value: bomb };
      }
    `;
    const r1 = executeAutomatonTick(memDos, makeSampleState(), DEFAULT_OPTS);
    assert.equal(r1.ok, false);
    assert.equal(r1.securityViolation, true);

    const randAttempt = `
      function tick(state) {
        var r = Math.random();
        return { type: 'set_memory', key: 'r', value: r };
      }
    `;
    const r2 = executeAutomatonTick(randAttempt, makeSampleState(), DEFAULT_OPTS);
    assert.equal(r2.ok, false);
    assert.equal(r2.securityViolation, true);

    const dateAttempt = `
      function tick(state) {
        var t = Date.now();
        return { type: 'set_memory', key: 't', value: t };
      }
    `;
    const r3 = executeAutomatonTick(dateAttempt, makeSampleState(), DEFAULT_OPTS);
    assert.equal(r3.ok, false);
  });

  it('blocks red-team __guard/__ops shadowing and Error.prepareStackTrace inspection', () => {
    const shadowGuard = `
      function tick(state) {
        function __guard() {}
        while (true) {}
      }
    `;
    const r1 = executeAutomatonTick(shadowGuard, makeSampleState(), DEFAULT_OPTS, false);
    assert.equal(r1.ok, false);
    assert.equal(r1.securityViolation, true);

    const resetOps = `
      function tick(state) {
        while (true) { __ops = 0; }
      }
    `;
    const r2 = executeAutomatonTick(resetOps, makeSampleState(), DEFAULT_OPTS, false);
    assert.equal(r2.ok, false);
    assert.equal(r2.securityViolation, true);

    // Even bypassing Layer 1 static screen, __ops is closure-private and Error is frozen!
    const prepStack = `
      function tick(state) {
        var k = 'prepare' + 'StackTrace';
        Error[k] = function(_, s) { return s; };
        return { type: 'noop' };
      }
    `;
    const r3 = executeAutomatonTick(prepStack, makeSampleState(), DEFAULT_OPTS, true);
    assert.equal(r3.ok, false);
    assert.equal(r3.securityViolation, true);
  });

  it('gracefully captures syntax errors and runtime exceptions without crashing host', () => {
    const badSyntax = 'function tick(state { return ;;;';
    const r1 = executeAutomatonTick(badSyntax, makeSampleState(), DEFAULT_OPTS);
    assert.equal(r1.ok, false);
    assert.ok(r1.error !== null);

    const runtimeErr = 'function tick(state) { throw new Error("boom"); }';
    const r2 = executeAutomatonTick(runtimeErr, makeSampleState(), DEFAULT_OPTS);
    assert.equal(r2.ok, false);
    assert.match(r2.error ?? '', /boom/);
  });
});
