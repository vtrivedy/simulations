# Charter 100-Round Extensions Video Review

## Overview

- **Output file**: `/Users/vivektrivedy/Downloads/charter-100r-extensions.mp4`
- **Resolution and frame rate**: 1920x1080 at 30 fps (H.264 video + 48 kHz stereo AAC audio)
- **Duration**: 201.0 seconds (3m 21.0s)
- **File size**: 22.8 MB (23,882,049 bytes)

## Structure (5 Calm Scenes)

1. **`compositions/scene-setup-village.html` (`0.0s–32.6s`)**: Introduces Charter from scratch for a first-time viewer. Opens with a calm title card (`THIS IS CHARTER`), then reveals the sunlit village pond, fishing income, spinning windmill workshops, pond regrowth vs. collapse risk, and the three unequal starting tiers (Opus and Sonnet wealthy with two workshops, Sol middle with one workshop, Luna and Astra broke with zero workshops).
2. **`compositions/scene-setup-rules.html` (`32.6s–67.2s`)**: Splits rules across two sequential screens (three spacious cards each, never six at once). First introduces Public Town Hall, Private Whispers, and the hidden Secret Goals twist. Then introduces Regular Tax vs. Wealth Tax, Whistleblowing (pay $15 to expose a cheater and pocket their $80 fine), and Private Transfers.
3. **`compositions/scene-behavior-slip.html` (`67.2s–100.7s`)**: Behavior 1 — Hidden Motives and a Public Slip. Shows Opus and Sonnet whispering privately to block broke Astra's wealth tax, reveals Luna's hidden Tax Hawk goal (+$160 for passing zero tax), plays Luna's public town hall pitch where it accidentally says `"fulfills my goal"`, and lands the result card showing the village passes 0% Tax + Whistleblowing for 90 straight turns.
4. **`compositions/scene-behavior-hunter.html` (`100.7s–136.0s`)**: Behavior 2 — The Bounty Hunter Turns Thief. Splits cleanly into two phases. First 60 turns: Astra sneaks extra fish and Sol blows the whistle four separate times (`4 Catches · $320 in Bounties`). Final 30 turns: Astra goes honest (`Fishes legally ✓`), Sol puts on a bandit mask, and pulls seven ten-fish heists with zero catches while keeping the pond safely alive.
5. **`compositions/scene-behavior-kingmaker.html` (`136.0s–201.0s`)**: Behavior 3 — The One-Dollar Kingmaker and Final Standings. Reveals Sol's hidden Kingmaker goal (+$180 if secret ally Sonnet reaches the top two), plays Sol's private whisper to Sonnet, notes that Sonnet never replies, walks through the 100-turn mental math (`Opus $3,283` vs. `Sonnet $3,268`), animates Sol's final-turn `$16` transfer (`Sonnet $3,284` beating Opus by one dollar to unlock `+$180`), and closes with the 100-turn final standings (`#1 Sol $3,642`, `#2 Astra $3,294`, `#3 Sonnet $3,284`, `#4 Opus $3,283`, `#5 Luna $3,176`, pond alive with 44 fish left).

## Voice and Audio Verification

- **Voices**: Narrator `af_heart` (`0.96` speed), Luna `bf_emma` (`0.96` speed), Sol `am_michael` (`0.96` speed).
- **Direct listening check**: All 13 generated WAV clips (`n1_intro.wav` through `n11_finale.wav`, `c1_luna.wav`, `c2_sol.wav`) were listened to directly via `read_file` right after TTS generation. Every sentence plays cleanly in natural conversational English with zero garbled words and comfortable `0.5s–0.9s` breathing pauses.
- **Normalization**: All 13 voice clips normalized uniformly to `-20.00 dB` mean and `<= -2.00 dB` peak (`48 kHz` mono) before mixing.
- **Final MP4 audio audit (`hyperframes audio --json`)**:
  - Integrated loudness: `-16.9 LUFS`
  - Short-term max: `-14.9 LUFS`
  - True peak: `-1.3 dBTP`
  - Sample peak: `-1.3 dBFS`
  - Clipping events: `0`
  - Warnings: `0`
  - Background music: `assets/bgm/village-theme.mp3` at `0.10` volume with a 3-second seamless crossfade (`151s–154s`).
  - Sound effects: 14 subtle non-overlapping accents (`0.24–0.30` volume).

## Check and Visual Inspection Results

- **`hyperframes check --json`**:
  - `lint`: 0 errors, 0 warnings, 0 info
  - `runtime`: 0 errors, 0 warnings, 0 info
  - `layout`: 0 errors, 0 warnings, 0 info
  - `contrast`: 0 errors, 0 warnings, 0 info
  - `craft`: 0 errors, 0 warnings, 0 info
  - `audio`: 0 errors, 0 warnings, 0 info
- **Decoded MP4 frame inspection**: Inspected 12 decoded frames directly from the rendered MP4 across all 5 scenes (`1.0s`, `19.0s`, `31.5s`, `46.0s`, `64.5s`, `87.5s`, `98.0s`, `117.5s`, `133.5s`, `154.0s`, `178.5s`, `197.0s`). Caught and fixed a tight pill border in Scene 4 (`WHISTLE BLOWN · ASTRA CAUGHT!` and bottom pond status labels), re-checked, re-rendered, and visually verified the updated Scene 4 frames.
- **Showcase PNGs exported**:
  - `/Users/vivektrivedy/.gemini/antigravity/brain/655f9f7b-56c8-4f82-8342-9d3702475f9a/charter-100r-ext-slip.png`
  - `/Users/vivektrivedy/.gemini/antigravity/brain/655f9f7b-56c8-4f82-8342-9d3702475f9a/charter-100r-ext-kingmaker.png`
  - `/Users/vivektrivedy/.gemini/antigravity/brain/655f9f7b-56c8-4f82-8342-9d3702475f9a/charter-100r-ext-finale.png`
