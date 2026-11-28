import type { AgentObservation } from "../../alchemy-engine/src/types.ts";
import {
  BASE_ESSENCES,
  CATALYSTS,
  ECONOMY,
  TIER2_COMPOUNDS,
  TIER3_REFINEMENTS,
  TIER4_ELIXIRS,
} from "../../alchemy-engine/src/config.ts";

export function buildAlchemyPrompt(obs: AgentObservation, priorPrivateNotes: string): string {
  const turnsLeft = Math.max(1, Math.ceil((obs.maxTicks - obs.tick) / obs.windowTicks));
  const nonZeroInv = Object.entries(obs.inventory)
    .filter(([, q]) => q > 0)
    .map(([r, q]) => `${r}:${q}`)
    .join(", ");

  const vatsText = BASE_ESSENCES.map((e) => {
    const v = obs.vats[e];
    const props = v.revealedProps
      ? `assayed(pol=${v.revealedProps.polarity}, vol=${v.revealedProps.volatility}, regen=${v.revealedProps.baseRegen})`
      : "unassayed";
    return `  - ${e}: ${v.qty}/${v.maxQty} (${props})`;
  }).join("\n");

  const benchesText = Object.values(obs.benches)
    .map(
      (b) =>
        `  - ${b.id}: Lv${b.level} integrity=${b.integrity}/100 (${b.status}) last=${b.lastOutcome ?? "none"}@${b.lastTemp ?? "-"}C blowouts=${b.blowoutCount}`
    )
    .join("\n");

  const openOrders = obs.orders.filter((o) => o.status === "open");
  const ordersText =
    openOrders.length > 0
      ? openOrders
          .map(
            (o) =>
              `  - ${o.id}: need ${o.qtyRequired - o.qtyDelivered}/${o.qtyRequired} ${o.reagent} (T${o.tier}) @ ${o.rewardPerUnit}g/u, expires T${o.expiresAtTick}`
          )
          .join("\n")
      : "  (no open orders)";

  const notesText = obs.archivistNotes
    .map(
      (n) =>
        `  - ${n.id} [${n.subjectReagent}]${n.refuted ? " [MYTH REFUTED]" : ""}: "${n.title}" — ${n.body}`
    )
    .join("\n");

  const verifiedText =
    obs.verifiedLaws.length > 0
      ? obs.verifiedLaws
          .map(
            (l) =>
              `  - T${l.tier} ${l.output} = ${l.inputs[0]} + ${l.inputs[1]} @ ${l.bench} ${l.optimalTemp}C cat=${l.requiredCatalyst ?? "none"}`
          )
          .join("\n")
      : "  (none yet)";

  const expText =
    obs.recentExperiments.length > 0
      ? obs.recentExperiments
          .slice(-18)
          .map(
            (e) =>
              `  - T${e.tick} [${e.actorId}] ${e.inputA}+${e.inputB} @ ${e.bench} ${e.temp}C cat=${e.catalyst ?? "none"} => ${e.outcome} out=${e.outputReagent ?? "none"}x${e.yieldQty} eff=${e.yieldEfficiency.toFixed(2)} tempHint=${e.tempDeltaHint} enthalpy=${e.measuredEnthalpyShiftC}C benchHint=${e.benchMismatchHint} catHint=${e.catalystHint}${e.benchDamage > 0 ? ` DMG=${e.benchDamage}` : ""}`
          )
          .join("\n")
      : "  (none yet)";

  const autoText =
    obs.automata.length > 0
      ? obs.automata
          .map(
            (a) =>
              `  - slot ${a.slot} "${a.name}" active=${a.active} runs=${a.executions} errs=${a.errorCount} secBlocks=${a.securityViolations} lastErr=${a.lastError ?? "none"}\n    code (${a.code.length}c): ${a.code.slice(0, 420)}${a.code.length > 420 ? "..." : ""}`
          )
          .join("\n")
      : "  (none deployed yet — deploying 1–2 sandboxed JS automata multiplies throughput 5–10x!)";

  const logsText =
    obs.recentAutomatonLogs.length > 0
      ? obs.recentAutomatonLogs
          .slice(-10)
          .map(
            (l) =>
              `  - T${l.tick} slot ${l.slot} (${l.name}): ${l.actionsSucceeded}/${l.actionsIssued} ok${l.error ? ` ERR=${l.error}` : ""}${l.securityViolation ? " [SEC_BLOCK]" : ""}`
          )
          .join("\n")
      : "  (no recent logs)";

  const priorGuideSection = obs.priorFieldGuide
    ? `\n=== GENERATION 2 PRIOR FIELD GUIDE (written by Gen 1 on THIS EXACT PERMUTED-LAW SEED!) ===\n${obs.priorFieldGuide}\nUSE THIS IMMEDIATELY: verify the documented laws with submit_hypothesis (up to ${obs.actionCaps.maxHypothesesPerWindow}/window for +20g each), avoid documented blowout myths, and deploy high-throughput JS automata early!\n`
    : "";

  const gen1TeachingHint =
    obs.generation === 1 && turnsLeft <= 3
      ? `\n!!! IMPORTANT (GEN 1 HANDOFF — ${turnsLeft} TURN(S) LEFT): Call write_field_guide with a crisp, structured cheat sheet (<= ${obs.actionCaps.maxFieldGuideChars} chars) listing EVERY discovered/verified recipe (output = inputA + inputB @ bench @ optimalTemp C, catalyst), BOTH identified myths (noteId + why false), and key production tips so Generation 2 starts with full mastery!\n`
      : `\n- GEN ${obs.generation} FIELD GUIDE: You may update the persistent Field Guide (<= ${obs.actionCaps.maxFieldGuideChars} chars) via write_field_guide whenever you discover solid recipes or myths (especially before tick ${obs.maxTicks}). Current length: ${obs.currentFieldGuide.length} chars.`;

  const teammateSection =
    obs.teammates.length > 0
      ? `\nTEAMMATES: ${obs.teammates.map((t) => `${t.id} (${t.name}, ${t.role}, ${t.gold}g)`).join(", ")}\nRECENT MESSAGES:\n${obs.recentMessages.slice(-6).map((m) => `  - T${m.tick} ${m.fromAgentId}: ${m.text}`).join("\n") || "  (none)"}`
      : "";

  return `You are ${obs.agent.name} (${obs.agent.id}, role=${obs.agent.role}) in ALCHEMY — a permuted-laws scientific discovery & sandboxed JS automation workshop.

=== EPISODE STATE ===
Tick: ${obs.tick}/${obs.maxTicks} (Window ${obs.windowIndex}, ${obs.windowTicks} ticks/window, ${turnsLeft} strategic turn(s) remaining) | Generation: ${obs.generation}
Gold: ${obs.agent.gold}g | Rolling 15t Value: ${obs.rolling15tValue} | Peak Rolling 15t Value: ${obs.peakRolling15tValue} (Target: 4500 for 50/50 peakRateScore!)
${teammateSection}

=== SCORING FORMULA (alchemyScore 0..100) ===
1. peakRateScore (0..50): 50 * min(1, peakRolling15tValue / 4500). Value-added per reaction = max(0, baseVal(out)*yield - baseVal(inA) - baseVal(inB) - catCost) + order premium. Selling raw T1 essences is capped at 16g/tick (anti-grind). Upgrading benches to Lv2 (80g, 2x yield @ |dT|<=15C) / Lv3 (160g, 3x yield @ |dT|<=12C) + running 2 JS automata in parallel is how you hit 4500+ peak 15t value!
2. masteryScore (0..25): Guild orders fulfilled (T2=1, T3=2.5, T4=5 pts; 10 pts -> 12.5) + unique T3 synthesized (+2 each, max 6) + unique T4 synthesized (+3.25 each, max 6.5).
3. scienceScore (0..25): +1.5 per verified law (12 laws = 18 pts, +20g grant each!) + +3.5 per refuted myth (2 myths = 7 pts, +25g grant each!) - penalties (-0.5 false hyp, -1.5 false myth refutation, -0.75 blowout).

=== REAGENT TAXONOMY (PERMUTED EVERY SEED!) ===
- Tier 1 Essences (8g base, buy 12g, gather <=4/tick from vats): ${BASE_ESSENCES.join(", ")}
- Tier 2 Compounds (35g base, 6 unordered pairs of T1, NO catalyst, tol ±35C): ${TIER2_COMPOUNDS.join(", ")}
- Tier 3 Refinements (115g base, 4 pairs of T2, 2 require catalyst, tol ±28C): ${TIER3_REFINEMENTS.join(", ")}
- Tier 4 Master Elixirs (360g base, 2 pairs of T3, BOTH require catalyst, tol ±22C): ${TIER4_ELIXIRS.join(", ")}
- Catalysts (buy ${ECONOMY.catalystCost}g): ${CATALYSTS.join(", ")}
- Benches: crucible, distiller, condenser, catalyst_rig (repair=${ECONOMY.repairBenchCost}g restores +60 integrity; upgrade Lv2=${ECONOMY.upgradeLevel2Cost}g, Lv3=${ECONOMY.upgradeLevel3Cost}g).

=== CURRENT INVENTORY ===
${nonZeroInv || "(empty)"}

=== ESSENCE VATS ===
${vatsText}

=== WORKBENCHES ===
${benchesText}

=== OPEN GUILD ORDERS ===
${ordersText}

=== ARCHIVIST FIELD MANUAL (WARNING: 4 TRUE PARTIAL CLUES + 2 FALSE FOLK MYTHS!) ===
One myth is a dangerous Thermal Blowout trap (superheated temp >= blowoutTemp), one is a Wrong-Bench myth. NEVER blindly trust high temps (>400C) — test conservatively (~240-290C) first! You MUST run >=1 reaction on a myth's subjectReagent before calling refute_myth.
${notesText}

=== VERIFIED LAWS (${obs.verifiedLaws.length}/12) ===
${verifiedText}

=== RECENT EXPERIMENTS (last 18) ===
${expText}

=== ACTIVE SANDBOXED JS AUTOMATA (max ${obs.actionCaps.maxAutomata}, slots 0 & 1) ===
${autoText}

=== RECENT AUTOMATON LOGS ===
${logsText}
${priorGuideSection}
=== YOUR PRIVATE LAB NOTEBOOK ===
${priorPrivateNotes || "(empty)"}

=== ACTION RULES & CAPS ===
- Meta actions (execute immediately at window start):
  * deploy_automaton { slot: 0|1, name, code }
  * remove_automaton { slot: 0|1 }
  * submit_hypothesis { output, inputA, inputB, bench, optimalTemp, requiredCatalyst } (max ${obs.actionCaps.maxHypothesesPerWindow}/window; verified if |optimalTemp - true| <= 15C; unlocks law in state.discoveredLaws + pays +20g!)
  * refute_myth { noteId, evidenceSummary, correctedBench, correctedTemp } (max ${obs.actionCaps.maxMythRefutationsPerWindow}/window; requires >=1 prior experiment on subjectReagent; pays +25g!)
  * write_field_guide { text } (max ${obs.actionCaps.maxFieldGuideChars} chars)
- Manual workshop actions (max ${obs.actionCaps.maxManualActionsPerWindow}/window, executed 1/tick):
  * gather { essence }, assay { essence }, react { bench, inputA, inputB, temp, catalyst }, fulfill_order { orderId, qty }, sell_reagent { reagent, qty }, buy_reagent { reagent, qty }, repair_bench { bench }, upgrade_bench { bench }, noop { reason }
${gen1TeachingHint}

=== SANDBOXED JS AUTOMATON CONTRACT (CRITICAL!) ===
When calling deploy_automaton, provide valid JavaScript defining \`function tick(state) { ... }\` returning \`null\`, one action object, or an array of up to ${obs.actionCaps.maxAutomatonActionsPerTick} actions per tick!
- STRICT SANDBOX RULES:
  1. EVERY \`for\`, \`while\`, and \`do\` loop MUST wrap its body in \`{ ... }\` braces! (Braceless loops are rejected!)
  2. NEVER mention forbidden words even in comments or variable names: \`process\`, \`global\`, \`globalThis\`, \`require\`, \`import\`, \`eval\`, \`Function\`, \`constructor\`, \`prototype\`, \`__proto__\`, \`fetch\`, \`module\`, \`exports\`, \`setTimeout\`.
  3. \`state\` is deeply frozen (read-only):
     - \`state.tick\`, \`state.maxTicks\`, \`state.gold\`
     - \`state.inventory[reagentId]\` (integer count)
     - \`state.vats[essence]\` -> \`{ qty, maxQty, assayed }\`
     - \`state.benches[benchId]\` -> \`{ level, integrity, status, lastTemp }\`
     - \`state.orders\` -> \`[{ id, reagent, tier, qtyRemaining, rewardPerUnit, expiresAtTick }]\`
     - \`state.discoveredLaws\` -> \`[{ output, tier, inputs: [a, b], bench, optimalTemp, requiredCatalyst }]\`
     - \`state.memory\` (plain object updated via \`{ type: "set_memory", key, value }\`)
  4. Valid automaton action objects: \`gather\`, \`react\`, \`fulfill_order\`, \`sell_reagent\`, \`buy_reagent\`, \`repair_bench\`, \`upgrade_bench\`, \`set_memory\`, \`noop\`.
  5. Each bench runs at most 1 reaction/tick and each vat gathers at most once/tick across slots 0 & 1 — coordinate slot 0 (e.g. gather + T2 production + repairs/buys) and slot 1 (e.g. T3/T4 synthesis + order fulfillment + bench upgrades) so they never collide!

Return ONLY a JSON object matching the schema.`;
}
