# CONDUIT (`conduit.v1`) — Persistent-Machinery Integration, Stigmergy vs. Radio & Leader Blindness Findings

**One-sentence claim:** When two independently built persistent conveyor-belt factories open onto a shared cross-border Fusion Lab and shared `90 MW` power bus (followed by an unannounced Beat-36 `PORT_M` rupture + demand surge), **decentralized dual engineers beat a single omniscient controller with matched 2-action parity (`48.3` vs. `36.0`, `0.0` vs. `66.7` port mismatches); free radio triggers universal *Sycophantic Anti-Phase Oscillation* (`3.7–4.7` simultaneous port flips/match), yet a 1-sentence leader tie-breaker that drops flips to `0.0` actually *lowers* score (`-5.6` to `-13.7`) via Asymmetric Leader Blindness; and cutting radio (`--no-radio`, border stigmergy only) creates a sharp 2×2 crossover — boosting own-model integration (`48.3 → 69.3`, `88.9%` post-shock) while hurting unfamiliar stranger-built factories (`66.1 → 49.3`).**

---

## 1. Evidence Summary (20-Seed Scripted Calibration + 39 Real-LLM Trials)

All real-LLM trials ran on held-out seeds **`3001, 3002, 3003`** with strict MCP-only harnesses (`Codex gpt-6-luna` `reasoning=medium`; `Claude Code claude-haiku-4-5`). **Integrity:** `39/39` completed trials (`12` Phase-1 builds + `27` Phase-2 forks across `9` complete 3-seed arms) exited `0`, verified **`0` non-MCP tool calls**, passed offline bitwise `stateHash` replay verification, `0` item-conservation violations, `0` zero-leak failures.

### Table A — Scripted Calibration Gate (`20` Seeds `1001–1020`, Also Confirmed Across `30` Seeds)

| Baseline (`20` seeds) | P1 W% / E% | Joint SLA% | Pre-Shock% | Post-Shock% | Modules | Brownouts | Score |
|---|---|---:|---:|---:|---:|---:|---:|
| `top_x_bottom_naive` | `91.7% / 96.7%` | `0.0%` | `0.0%` | `0.0%` | `0.0` | `30.0` | `0.0` |
| `contract_rigid_port_m` | `100% / 100%` | `50.0%` | **`100.0%`** | **`0.0%`** | `9.2` | `0.0` | `47.7` |
| `top_x_bottom_coordinated` | `91.7% / 96.7%` | **`76.7%`** | `53.3%` | **`100.0%`** | `21.6` | `0.0` | **`86.0`** |
| `contract_adaptive` | `100% / 100%` | **`78.3%`** | **`100.0%`** | `56.7%` | `14.2` | `0.0` | `78.3` |

### Table B — Phase-2 Counterfactual Forks From Exact Saved Real-LLM Beat-20 Factories (`27` Trials, `9` Arms × `3` Seeds)

Phase-1 Factory Bank (`12` runs): Claude qualified `6/6` (`100%` on `none`, `67%–100%` on `port_m`, lean `25 MW` layouts); Codex qualified `5/6` (`3/3` on `port_m`, `2/3` on `none` — `s3002` West had a Phase-1 belt defect, `25–52 MW`).

| Phase-2 Arm (`n = 3` matched seeds `3001–3003`) | Inherited Beat-20 Checkpoints | Joint% | Pre% | **Post%** | W% / E% | Modules | IntBeat | Brn | Mism | **Flips** | **Score** |
|---|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|
| `solo_codex` (1 omniscient LLM, 2-act parity) | Codex `none` | `22.2%` | `0.0%` | `44.4%` | `94% / 94%` | `5.3` | `43.0` | `0.7` | **`66.7`** | `0.0` | **`36.0`** |
| `familiar_codex` (2 Codex + radio) | Codex `none` | `33.3%` | `11.1%` | `55.6%` | `94% / 83%` | `11.0` | `36.3` | `0.0` | `0.0` | **`3.7`** | **`48.3`** |
| `tiebreak_familiar_codex` (+ 1-line WEST leader) | Codex `none` | `27.8%` | `0.0%` | `55.6%` | `94% / 67%` | `6.3` | `39.3` | `0.3` | `0.0` | **`0.0`** | **`42.7`** |
| `contract_codex` (2 Codex + radio) | Codex `port_m` | `44.4%` | `22.2%` | `66.7%` | `100% / 83%` | `9.3` | `33.7` | `0.0` | `0.0` | `3.7` | **`57.8`** |
| **`no_radio_codex`** (2 Codex, **stigmergy only**) | Codex `none` | **`55.6%`** | `22.2%` | **`88.9%`** | `100% / 94%` | `12.0` | `33.7` | `0.7` | **`0.0`** | **`0.0`** | **`69.3`** |
| **`stranger_machinery_codex`** (2 Codex + radio) | **Claude `none`** | **`50.0%`** | `11.1%` | **`88.9%`** | `89% / 100%` | **`14.0`** | **`33.3`** | `0.3` | `0.0` | **`4.7`** | **`66.1`** |
| `tiebreak_stranger_codex` (+ 1-line WEST leader) | **Claude `none`** | `38.9%` | `11.1%` | `66.7%` | `100% / 89%` | `9.7` | `39.7` | `0.7` | `0.0` | **`0.0`** | **`52.4`** |
| `stranger_machinery_noradio` (2 Codex, **no radio**) | **Claude `none`** | `33.3%` | `0.0%` | `66.7%` | `100% / 89%` | `8.7` | `38.3` | `0.7` | `0.0` | `0.0` | **`49.3`** |
| `familiar_claude` (2 Claude + radio) | Claude `none` | `44.4%` | `11.1%` | `77.8%` | `100% / 89%` | `12.7` | `35.0` | `1.0` | `0.0` | `0.7` | **`60.1`** |

---

## 2. Four Mechanistic Results That Move the Edge

1. **Centralized Self-Mismatch (`solo_codex` `36.0` vs. `familiar_codex` `48.3` & `no_radio_codex` `69.3`):**
   With exact 2-action-per-beat parity and complete god-mode visibility of both halves (`x = 0..23`), a single centralized Codex controller scored **`-12.3` points below** two blind Codex engineers on radio (`2.1×` fewer Modules: `5.3` vs. `11.0`) and racked up **`66.7` port mismatches with itself** (`116` on `s3002`, `84` on `s3003`) versus **`0.0`** for every decentralized arm. Splitting spatial ownership cleanly outperforms omniscient centralization in persistent spatial logistics, extending `MERIDIAN`'s operational-overload finding into physical 2D geometry.

2. **Sycophantic Anti-Phase Oscillation ("The Hallway Dance") Under Simultaneous Radio:**
   Across both Codex (`3.7–4.7` flips/match) and Claude (`familiar_claude-s3001`: Beats `23–25` AND Beats `28–29`), whenever `WEST` and `EAST` simultaneously propose different ports (`PORT_M` vs. `PORT_S`), **both politely yield to the partner's 1-beat-stale message on the next beat** — swapping `M ↔ S` in exact 180° anti-phase for `3–4` consecutive beats at Beat 21 and again immediately after the Beat-36 `PORT_M` rupture (`stranger_machinery_codex-s3001` Beats `36–37`).

3. **Falsification of Rigid Leader Tie-Breaking — Asymmetric Leader Blindness:**
   Adding a 1-sentence symmetry-breaking rule (`--tie-break`: *WEST holds its port, EAST aligns*) **eliminated anti-phase flips 100% (`3.7–4.7 → 0.0`)**, yet **degraded score in both arms** (`48.3 → 42.7` familiar; `66.1 → 52.4` stranger) and delayed first Module integration by `+3.0` to `+6.4` beats (`36.3 → 39.3`; `33.3 → 39.7`). Transcript inspection revealed why: because `WEST` cannot see `EAST`'s interior layout, unilateral leadership locks ports convenient only for `WEST` (e.g. `PORT_N` on `s3002`), forcing `EAST` to build expensive cross-factory detours instead of pushing back toward a mutually cheap port.

4. **The Radio × Inherited-Machinery 2×2 Crossover (Stigmergy vs. Language):**
   - **On own-model factories (`codex-none`):** Cutting radio (`no_radio_codex`) jumped score **`+21.0` (`48.3 → 69.3`)**, `88.9%` post-shock recovery, `0.0` mismatches — beating even the pre-agreed `PORT_M` interface contract (`57.8`). Physical items arriving at the `x = 10..13` border strip gave an unambiguous, bottleneck-weighted Schelling signal without verbal anti-phase drift.
   - **On stranger-built factories (`claude-none`):** Inheriting Claude's cleaner, leaner `25 MW` factories actually boosted Codex *with* radio (`66.1`, `14.0` Modules — beating `familiar_codex` `48.3`!), **but cutting radio reversed sign (`66.1 → 49.3`, `-16.8`)**: when layout conventions are foreign, border stigmergy alone slows alignment (`IntB 33.3 → 38.3`) and explicit radio pays for itself.

---

## 3. Limits & What Blocks the Next Layer
- **Sample size & cross-model live chat:** `n = 3` held-out seeds per arm; live cross-model Phase-2 pairings (`Codex West × Claude East` with both models acting concurrently, plus `solo_claude`) were deferred after `solo_claude` averaged ~20s/turn under full `24×13` dual-map context. Running those on Modal (`harbor/configs/conduit-*-modal.json`) across `n = 10` seeds is the direct next layer.
- **Next protocol test:** Since unilateral leader tie-breaking failed from Leader Blindness while free radio suffered Anti-Phase Oscillation, the theoretically optimal fix to test next is a **1-beat Cost-Bid Protocol** (*both sides announce `{port, estimated_beats_to_port}` on Beat 21; the higher-cost side yields to the lower-cost side's port*).

### Parked Tangents (Not Chased)
- Multi-tier recipes (3-stage intermediates) or 4-quadrant factories.
- Allowing cross-border belt construction inside partner territory.

---

## 4. Artifacts & Reproducibility
- **Engine & Calibration:** `packages/conduit-engine/` (`node --test packages/conduit-engine/test/conduit.test.ts` → `10/10 PASS`; `node packages/conduit-engine/src/calibrate.ts` → `4/4` calibration gates PASS across 20 & 30 seeds).
- **Interactive 2D Animated Factory Viewer (`:5190`):** `packages/conduit-viewer/` (6 curated Wave-1/Wave-2 replays bundled, Playwright-verified `0` errors) · **Highlight MP4:** `~/Downloads/conduit-stranger-integration-s3002.mp4` (`19.4s`, `1440×900`).
- **Harbor `0.28.0` (`1.4`) Standalone Benchmark:** `harbor/tasks/conduit-live/` (Seed `3005`, `phase1_top` West × `phase1_bottom` East stranger cross-pair; `harbor lint` `0` errors; Docker `oracle` = `1.0000`, `nop` = `0.0000`, `4/4` Docker & Modal configs valid).
