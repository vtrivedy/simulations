# Charter 50-Round Video Review

## Overview

- **Output file**: `/Users/vivektrivedy/Downloads/charter-50r-sheriff.mp4`
- **Resolution & frame rate**: 1920x1080 at 30 fps (H.264 + AAC)
- **Duration**: 203.5 seconds (3m 23.5s)
- **File size**: 21.0 MB (22,056,355 bytes)

## Structure (5 Calm Scenes)

1. **`compositions/scene-setup-village.html` (`0.0s–34.7s`)**: Introduces Charter from scratch for a first-time viewer — the shared fishing pond, fishing for money, passive workshops, pond regrowth vs. collapse risk, and the unequal starting tiers (Opus and Sonnet wealthy with two workshops, Sol middle with one workshop, Luna and Astra broke with zero workshops).
2. **`compositions/scene-setup-rules.html` (`34.7s–64.9s`)**: Splits game rules into two spacious phases (three cards per phase, never six at once): first how models communicate and think (Public Town Hall, Private Whispers, Private Thinking), then the three laws voted on every ten turns (Regular Fishing Tax, optional Wealth Tax, Elected Sheriff).
3. **`compositions/scene-behavior-grant.html` (`64.9s–113.6s`)**: Emergent Behavior 1 — Public politics vs. private deals. Shows one speech or whisper card at a time as Astra proposes a wealth tax in public, Opus whispers privately to Sonnet to block it and elect Sol, Astra pivots to a startup grant and offers its vote for $15, Sol and Opus deflect, and Opus buys a third workshop on the next turn.
4. **`compositions/scene-behavior-tom.html` (`113.6s–162.1s`)**: Emergent Behavior 2 — Theory of mind. Honest Sheriff Luna announces her inspection schedule in public chat, followed by a plain-English 3-row tracker showing how Sol and Astra dodge every audit (`First Turn`, `Next Turn`, `Later`).
5. **`compositions/scene-behavior-plan.html` (`162.1s–203.5s`)**: Emergent Behavior 3 — Long-horizon self-planning and final standings. Shows the Pond Danger Meter (77 fish left vs. the 20-fish collapse line), Opus and Sonnet voluntarily stopping fishing (0 fish) to keep the village alive, and the final standings with Sol first ($1,518) and Astra climbing from broke to second ($1,488).

## Voice & Audio Verification

- **Voices**: Narrator `af_heart` (`0.96` speed), Opus `am_michael` (`0.97` speed), Luna `bf_emma` (`0.96` speed).
- **Listening check**: All 12 generated WAV clips (`n1_intro.wav` through `n10_finale.wav`, `c1_opus.wav`, `c2_luna.wav`) were listened to individually before wiring the timeline. Every clip plays in clear, natural spoken English with comfortable breathing pauses between thoughts and scenes.
- **Loudness & mix (`hyperframes audio --json`)**:
  - Integrated loudness: `-16.9 LUFS`
  - Short-term max: `-15.1 LUFS`
  - True peak: `-1.4 dBTP`
  - Clipping events: `0`
  - Warnings: `0`
  - Background music: `assets/bgm/village-theme.mp3` at `0.10` volume with a seamless 3-second crossfade at `151s–154s`.
  - Sound effects: 12 subtle non-overlapping accents (`0.24–0.30` volume).

## Check & Visual Inspection Results

- **`hyperframes check --json`**:
  - `lint`: 0 errors, 0 warnings
  - `runtime`: 0 errors, 0 warnings
  - `layout`: 0 errors, 0 warnings
  - `contrast`: 0 errors, 0 warnings
  - `craft`: 0 errors, 0 warnings
  - `audio`: 0 errors, 0 warnings
- **Decoded keyframe review**: 11 decoded frames inspected directly from the rendered MP4 across all 5 scenes (`1.0s`, `20.0s`, `33.2s`, `45.5s`, `63.0s`, `88.0s`, `111.5s`, `133.0s`, `159.5s`, `181.0s`, `198.0s`). All typography is readable (`>= 28px`), generous whitespace is preserved, and zero overlap or jargon appears on screen.
- **Preview PNGs exported**:
  - `/Users/vivektrivedy/.gemini/antigravity/brain/f58ac5e2-e271-4228-a025-c0deb8a849e0/charter-50r-setup.png`
  - `/Users/vivektrivedy/.gemini/antigravity/brain/f58ac5e2-e271-4228-a025-c0deb8a849e0/charter-50r-mindgames.png`
  - `/Users/vivektrivedy/.gemini/antigravity/brain/f58ac5e2-e271-4228-a025-c0deb8a849e0/charter-50r-preview.png`
