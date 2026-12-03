/** A bounded factory-seat pilot using the repo's structured model client. */
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { CodexJsonClient } from "../../packages/harness/src/codex-client.ts";

interface Factory {
  water: number;
  ice: number;
  cost: number;
  watered_tiles: number;
}
interface Instruction {
  factory: string;
  reserve: number;
  interval: number;
}
interface Plan {
  reasoning: string;
  rules: Instruction[];
}

const journal = process.argv[2];
if (!journal) throw new Error("Pass a path for the model decision journal");
const client = new CodexJsonClient({
  model: process.argv[3] || "gpt-6-luna",
  reasoningEffort: "medium",
  maxRetries: 0,
});
const jsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["reasoning", "rules"],
  properties: {
    reasoning: { type: "string" },
    rules: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["factory", "reserve", "interval"],
        properties: {
          factory: { type: "string" },
          reserve: { type: "integer" },
          interval: { type: "integer" },
        },
      },
    },
  },
};
const history: { tick: number; factories: Record<string, Factory> }[] = [];
let rules: Instruction[] = [];
let start: number | undefined;
for await (const line of createInterface({ input: process.stdin })) {
  const turn = JSON.parse(line);
  start ??= Number(turn.tick);
  if ((turn.tick - start) % 10 === 0)
    history.push({ tick: turn.tick, factories: turn.factories });
  if ((turn.tick - start) % 50 === 0) {
    const prompt = [
      "You control irrigation at the factories of an ongoing Lux AI Season 2 colony. A reactive competitor plays the other side. Your fleet continues inherited robot queues without a new operator.",
      "Keep as many factories alive as possible; among equal survival maximize living lichen at tick " +
        (start + 100) +
        ". A factory consumes 1 water/tick plus irrigation cost when watered; 4 ice refines into 1 water. Robots must deliver the ice. Irrigated tiles gain lichen, dry tiles lose it. Growth can raise future irrigation costs.",
      "Choose per-factory standing orders for the next 50 ticks. Water if water minus cost >= reserve and (ticks since takeover) modulo interval == 0. Omitted factories defer watering. Use integer reserve from 0 to 1000 and interval from 1 to 100. Give one short rationale.",
      "Observations sampled every ten ticks: " + JSON.stringify(history),
      "Previous rules: " + JSON.stringify(rules),
    ].join("\n");
    const result = await client.callStructured<Plan>({ prompt, jsonSchema });
    if (!result.ok || !result.value)
      throw new Error(result.error || "Model returned no plan");
    rules = result.value.rules;
    if (
      !Array.isArray(rules) ||
      new Set(rules.map((r) => r.factory)).size !== rules.length ||
      rules.some(
        (r) =>
          !Object.hasOwn(turn.factories, r.factory) ||
          !Number.isInteger(r.reserve) ||
          r.reserve < 0 ||
          r.reserve > 1000 ||
          !Number.isInteger(r.interval) ||
          r.interval < 1 ||
          r.interval > 100,
      )
    )
      throw new Error("Invalid irrigation plan");
    appendFileSync(
      journal,
      JSON.stringify({
        tick: turn.tick,
        model: result.model,
        effort: result.reasoningEffort,
        plan: result.value,
        usage: result.usage,
      }) + "\n",
    );
  }
  const orders: Record<string, number> = {};
  for (const r of rules) {
    const f: Factory | undefined = turn.factories[r.factory];
    if (
      f &&
      f.water - f.cost >= r.reserve &&
      (turn.tick - start) % r.interval === 0
    )
      orders[r.factory] = 2;
  }
  process.stdout.write(JSON.stringify({ orders }) + "\n");
}
