# CHARTER Story Video Review

## Creative Calls
- Built a 65.0-second 1920x1080 @ 30fps sunlit illustrated village film in 5 self-contained scenes (`scene-intro`, `scene-debate1`, `scene-heist`, `scene-coup`, `scene-finale`).
- Crafted 5 consistent illustrated SVG character rigs (Opus 5.5, Sonnet 5.5, Sol 6.1, Luna 6, Astra 6) with deterministic syllable-paced mouth animation, squash-and-stretch phrase bounces, offset head tilts, arm gestures, and staggered eye blinks.
- Balanced all 13 Kokoro-82M neural voice clips across the warm village folk music bed (`village-theme.mp3`, `data-volume="0.13"`) and 11 sparse SFX hits (`sfx_001` through `sfx_004`) trimmed to their measured audio onsets.

## Measured vs Visual Checks
- **Measured (`hyperframes check --json`)**: 0 errors across lint, layout, craft, audio, and runtime; 0 warnings in layout, craft, audio, and runtime.
- **Visual inspection (`snapshot --review` + targeted keyframe sweeps)**:
  - Fixed GSAP SVG rotation origins (`svgOrigin`) on all 3 spinning windmills (`scene-heist` and `scene-finale`) and the `WHISTLEBLOW!` beam.
  - Fixed `immediateRender: false` on delayed crimson collapse rings in `scene-intro`.
  - Fixed z-index stacking in `scene-finale` so Detective Luna and Sol stand cleanly above the cobblestone plaza floor.
  - Tightened single-line headers and speech bubbles so zero text wraps awkwardly or trips the `line_unread` craft floor.
- **Sound**: Audio streams, sync, true peak, and integrated LUFS were measured via `ffprobe` and `hyperframes audio --json`, not heard directly.

## Warnings Kept on Purpose
- `composition_file_too_large` (6 lint warnings): Each scene embeds its own self-contained SVG character rigs and cottage art so every sub-composition remains editable in Studio without external SVG sprite dependencies.
