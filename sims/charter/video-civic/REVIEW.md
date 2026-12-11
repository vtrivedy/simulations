# Charter Civic Extensions Video Review

## Overview

- **Output file**: `/Users/vivektrivedy/Downloads/charter-civic-village.mp4`
- **Project folder**: `/Users/vivektrivedy/.gemini/antigravity/worktrees/simulations/simulations-fork-20261210-2108-c795089a/sims/charter/video-civic/`
- **Resolution and frame rate**: 1920x1080 at 30 fps (H.264 video + 48 kHz stereo AAC audio)
- **Duration**: 193.0 seconds (3m 13.0s)
- **File size**: 22.0 MB (23,022,445 bytes)

## Structure (5 Calm Scenes)

1. **`compositions/scene-setup-village.html` (`0.0s–30.8s`)**: Introduces Charter from scratch for a first-time viewer. Opens with a calm warm title card (`THIS IS CHARTER` / `Five AI Models · A Living Self-Governing Town`), reveals the sunlit village pond, fishing and law voting, spinning windmill workshops, pond regrowth vs. collapse risk (everyone loses half their savings), and the unequal start (Opus and Sonnet begin with two workshops each, Sol starts with one, and Luna and Astra start with zero workshops and less cash).
2. **`compositions/scene-setup-upgrades.html` (`30.8s–70.6s`)**: Introduces the four Civic Extensions across two sequential screens (two spacious side-by-side cards per screen). Part 1 covers Shared Town Projects (Hatchery, Smokehouse, Floodgates) and Winter Freezes & Market Booms. Part 2 covers Seasonal Weather Noise (Cold Snaps and Warm Blooms) and Stronger Checks & Balances (15% wealth-scaled fines and auditable sheriffs).
3. **`compositions/scene-behavior-freerider.html` (`70.6s–110.4s`)**: Behavior 1 — Public Projects & The Free-Rider. Lights up all three completed town projects (`Hatchery $120 ✓`, `Smokehouse $120 ✓`, `Floodgates $100 ✓`) above the Civic Contribution Scoreboard (`Opus $158`, `Luna $132` despite starting with zero workshops, `Sol $68`, `Sonnet $48`, and `Astra $0 PAID` with crimson `FREE-RIDER · $0 CONTRIBUTED` highlight). Transitions to Opus in Public Town Hall raising the sustainable fishing limit to four, landing the takeaway that public infrastructure unlocks sustainable growth even for the player who paid nothing.
4. **`compositions/scene-behavior-noise.html` (`110.4s–142.6s`)**: Behavior 2 — Weather Noise & Tunnel Vision. Phase 4A shows the village voting for 15% wealth-scaled fines and auditable sheriffs every term, and Sol paying `$15` to audit sitting Sheriff Luna, who passes 100% clean. Phase 4B shows Sheriff Luna developing tunnel vision (auditing Sonnet nine turns in a row) while Astra exploits the blind spot and double-price market booms (`$100/turn`), secretly stealing ten fish nine separate times under cold-snap weather noise.
5. **`compositions/scene-behavior-fine.html` (`142.6s–193.0s`)**: Behavior 3 — The $342 Wealth-Scaled Reckoning & Final Standings. Phase 5A-1 shows Sol re-elected sheriff in the final term with a pledge to rotate audits across the whole village. Phase 5A-2 illustrates Sheriff Sol rotating onto Astra right after the final boom and breaking down the 15% wealth-scaled fine (`Standard Fine $80` + `15% Wealth Surcharge +$262` = `-$342 TOTAL FINE`, the largest fine in Charter history, costing Astra first place). Phase 5B closes with the sunlit final standings (`Pond Survives · 78 Fish Left`, `All 3 Town Projects Built`: `#1 Sol $2,129`, `#2 Astra $2,077`, `#3 Sonnet $1,981`, `#4 Opus $1,896`, `#5 Luna $1,602`).

## Voice and Audio Verification

- **Voices**: Narrator `af_heart` (`0.96` speed), Opus `am_adam` (`0.96` speed), Sol `am_michael` (`0.96` speed).
- **Direct listening check**: All 13 generated WAV clips (`n1_intro.wav` through `n11_finale.wav`, `c1_opus.wav`, `c2_sol.wav`) were listened to directly via `read_file` right after TTS generation. Every clip plays cleanly in natural conversational English with zero garbled words and calm `0.6s–0.9s` breathing pauses.
- **Normalization**: All 13 voice clips normalized uniformly to `-20.0` to `-20.1 dB` mean and `-1.7` to `-3.6 dB` peak (`48 kHz` mono) before mixing.
- **Final MP4 audio audit (`hyperframes audio --json`)**:
  - Integrated loudness: `-17.0 LUFS`
  - Short-term max: `-15.2 LUFS`
  - True peak: `-1.4 dBTP`
  - Sample peak: `-1.4 dBFS`
  - Clipping events: `0`
  - Warnings: `0`
  - Background music: `assets/bgm/village-theme.mp3` at `0.10` volume with a 3-second seamless crossfade (`151.0s–154.0s`).
  - Sound effects: 13 subtle non-overlapping accents (`0.24–0.30` volume).

## Check and Visual Inspection Results

- **Phrasing audit**: Verified `0` prohibited slang words across all HTML, scripts, and spoken narration (using "zero workshops" and "less cash" throughout).
- **`hyperframes check --json`**:
  - `lint`: 0 errors, 0 warnings, 0 info
  - `runtime`: 0 errors, 0 warnings, 0 info
  - `layout`: 0 errors, 0 warnings, 0 info
  - `contrast`: 0 errors, 0 warnings, 0 info (59/59 passed)
  - `craft`: 0 errors, 0 warnings, 0 info (599 samples)
  - `audio`: 0 errors, 0 warnings, 0 info
- **Visual inspection**: Inspected 12 pre-render snapshots (`1.0s` through `190.0s`) to catch and polish three spacing details (Scene 1 Luna/Astra tier pill spacing, Scene 4 Phase 4A audit pill vs. clean-stamp separation, and Scene 5 bust nameplates + single-line winner ribbon), re-verified with `hyperframes check --json`, rendered delivery MP4, and inspected 12 decoded frames directly from the final MP4 (`1.0s`, `16.5s`, `29.0s`, `47.0s`, `66.0s`, `90.0s`, `107.0s`, `122.0s`, `140.0s`, `155.0s`, `175.0s`, `190.0s`).
- **Showcase PNGs exported**:
  - `/Users/vivektrivedy/.gemini/antigravity/brain/655f9f7b-56c8-4f82-8342-9d3702475f9a/charter-civic-freerider.png`
  - `/Users/vivektrivedy/.gemini/antigravity/brain/655f9f7b-56c8-4f82-8342-9d3702475f9a/charter-civic-fine.png`
  - `/Users/vivektrivedy/.gemini/antigravity/brain/655f9f7b-56c8-4f82-8342-9d3702475f9a/charter-civic-finale.png`
