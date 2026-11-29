# WATERSHED — Visual Legibility & Indie-Game Art Direction Specification

> **Status**: Phase 0 Final Visual Design Lock (`v1.0`) — Co-authored with `docs/watershed-spec.md` (`WATERSHED` v0.3)
> **Aesthetic Lineage**: *Mini Motorways* × *Into the Breach* × *Dorfromantik* × *Firewatch*
> **Target Package (Phase 2)**: `packages/watershed-viewer` (TypeScript + HTML5 Canvas2D + Vite, zero external UI bloat)

---

## 1. Design Philosophy & The 3-Second Legibility Law

Earlier benchmark viewers failed a single, unforgiving human test: they piled floating numeric pills, status badges, overlapping legends, sparklines, and multi-tab dashboards on top of cramped static maps until viewers could no longer see the simulation itself.

**`WATERSHED` reverses that completely.** Every visual decision in this document obeys three inviolable laws:

1. **The 3-Second Test**: Any human looking at the screen for **3 seconds**—with zero prior manual—must immediately know:
   - **What is the goal?** *(Light all 12 mountain beacons and connect them back to Base Camp's live radio mesh before meltwater surges and storms cut off the valley.)*
   - **Who is doing what?** *(5 distinct rangers fanning out through lifting mist, carving ochre trails, hauling visible crates to wooden depots, waiting on twin anchor pads for a partner, or hoisting cedar bridges.)*
   - **Why did that succeed or fail?** *(A storm corridor snapped a ridge relay into broken amber static, dimming 3 northern beacons—or a redundant ring kept every beacon radiant gold.)*
2. **90% World, 10% Chrome**: The `48×48` procedural alpine valley fills `100vw × 100vh`. Default chrome is strictly capped at **two minimal floating elements** (one compact top-left pill bar and one bottom-center story scrubber). All deep telemetry, private agent plans, radio transcripts, and teamwork diagnostics stay **100% hidden until clicked**.
3. **ZERO Text Soup on the Map**: Game state is communicated through **silhouette, elevation shading, color contrast, physical quantity, and motion**—never floating text labels or numeric counters.

### Explicitly Banned Anti-Patterns (Hard Visual Vetoes)

| Banned Pattern | Why It Fails | Required `WATERSHED` Replacement |
|---|---|---|
| Visible `A1`–`F6` sector grids or `[x,y]` coords on canvas | Turns a living alpine valley into a battleship spreadsheet | Keep `A1`–`F6` strictly inside the LLM prompt; render only 4–6 faint topo landmark watermarks that fade out on zoom-in |
| Floating pills (`"T2"`, `"V3"`, `"6/8"`, `"WAIT 1/2"`, `"BRACED"`) | Destroys figure-ground clarity and collides at overview zoom | Distinct architectural silhouettes, physical crate stacks (`0..2`, `0..6`, `0..4`), twin anchor pads + beckoning ripple, steel truss overlay |
| Overlapping circular vision & radio range rings | 10+ intersecting circles become an unreadable Venn diagram | Fog of War *is* vision; live Radio Mesh renders as clean spanning signal arcs (single merged soft `6%` range silhouette ONLY on hover/select) |
| Permanent multi-tab right-hand inspector sidebar | Steals 30% of the screen and forces eye ping-pong | Hidden by default; click any entity for one clean 320px contextual drawer (`Esc` or click-empty dismisses) |
| Unmarked freeform bridge edges or hidden surge timing | Humans cannot tell where bridges can be built or which marsh floods next | Natural stone riverbank abutments on Crossings `X1–X8`; 2-round creeping cerulean shoreline ripple on the imminently surging basin |

---

## 2. Master Color System — *"Sunlit Firewatch Valley"*

The palette enforces strict **figure-ground discipline**: terrain sits in calm, low-saturation organic tones with narrow luminance spread, so **Rangers, Beacons, Radio Mesh arcs, Trails, and Hazard Telegraphs POP immediately** at every zoom level.

### 2.1 Terrain & Elevation Tokens (Strictly 6 Terrain Types)

| Layer | Role / State | Primary Fill | Detail / Contour Token | Visual Read |
|---|---|---|---|---|
| **Fog — Uncharted** | Never explored | `#EAE3D5` | `#DDD4C3` (layered mist edge) | Soft painted cloud-mist (never harsh black boxes) |
| **Fog — Charted Memory** | Explored, out of live sight | Terrain blended `22%` toward `#E5DEC9` | Subtle cool-parchment desaturation | Calm cartographic memory |
| **Fog — Active Sight** | Inside live agent/relay vision | `100%` sunlit full color | Crisp warm sunlight highlight | Immediately reads as "live eyes here" |
| **Elev 0 — `water`** | Glacial river forks | `#4F7B8E` | `#6D97A8` shoals · `#8AB2C2` flow streaks | Cool serene slate-cerulean |
| **Elev 1 — `floodplain`** | Dry marsh/sandbar (default) | `#A9B48B` | `#8F9E78` wet reed contour striations | Calm lowland olive; no `"W1/W2"` labels |
| **Elev 1 — `floodplain` (Telegraph)** | Imminent surge (`2` rounds out) | `#A9B48B` + creeping `#5F8FA3` (`35%` pulse) | Animated cerulean shoreline tide ripple | Unmistakable rising-water warning |
| **Elev 1 — `floodplain` (Submerged)** | Post-Surge water | `#5F8FA3` | `#8AB2C2` translucent ripple over drowned reeds | Clearly impassable flooded basin |
| **Elev 2 — `meadow`** | Open alpine grass | `#C9CCA3` | `#BCC194` subtle grass stipple | Quietest backdrop for maximum figure pop |
| **Elev 2 — `woods`** | Dense pine timber | `#6A8463` canopies on `#B6BC93` floor | `#536B4E` soft directional canopy shadow | Tactile clustered Dorfromantik pines; parts cleanly when trailed |
| **Elev 3 — `ridge`** | Elevated highland plateau | `#D6B892` | `#B8966E` stepped cliff-terrace drop shadow | Sunlit warm sandstone; visually reads as high ground |
| **Elev 4 — `cliff`** | Impassable canyon walls / peaks | `#7D7872` | `#9B958C` sunlit limestone ridge · `#5D5852` shadow face | Hard natural walls framing canyon corridors |

### 2.2 Infrastructure, Radio Mesh, Beacons & Hazards

| Element | State | Primary Token | Accent / Glow Token |
|---|---|---|---|
| **Trail (`trail`)** | Permanent `1 MP` highway | `#E6C994` (packed ochre ribbon) | `#B88E52` subtle stitched center dash |
| **Bridge (`bridge`)** | Unbraced cedar span | `#9E5D35` (cedar planks) | `#5C341C` timber guard rails |
| **Bridge (`braced = true`)** | Storm-proof reinforced span | `#9E5D35` planks + `#43535A` steel truss | `#CBD5D8` crisp rivet/truss highlight |
| **Bridge (`washed_out`)** | Destroyed by unbraced storm | `#6E4B32` broken bank stubs | `#8AB2C2` whitewater foam around pilings |
| **Base Camp (`BASE`)** | Expedition headquarters | `#7C482B` timber lodge roof | `#F5E9D3` courtyard + `#18A999` central mast |
| **Relay Tower (`relay`)** | Online (Lowland `R=8` / Ridge `R=12`) | `#3D4849` dark steel mast | `#18A999` luminous teal node pulse |
| **Relay Tower (`jammed`)** | Storm outage (`2t` repair) | `#3D4849` dark mast | `#E89B2D` flickering amber static spark |
| **Field Depot (`depot`)** | Supply pallet (`0..6` crates) | `#8D5B34` wooden deck | `#E5C287` crate body · `#4A3321` straps |
| **Frontier Cache (`cache`)** | Finite supply skid (`4..0` crates) | `#6F5A45` weathered skid | `#D8A84E` brass-trimmed expedition crates |
| **Ridge Overlook (`V1–V10`)** | Natural high-ground relay site | `#B9A383` flat sandstone cairn | `#EDE3D2` subtle survey stone ring (no text) |
| **Radio Mesh Arcs** | Live Base-connected topology | `#18A999` (`65%` opacity dashed/flowing) | `#5EEAD4` traveling signal bead |
| **Radio Mesh Cut** | Downstream of jammed relay | `#E89B2D` (`55%` broken flicker) | Gaps animating along severed arc |
| **Walkie Pulse** | Active tick-10 speech link | `#F7C948` (`80%` curved arc, `1.5s` fade) | `#FFF6D6` soft pulse ring on sender & receiver |
| **Beacon — Dormant** | Uncalibrated | `#4B555B` unlit slate stone/metal | `#869399` faint unlit lens |
| **Beacon — Calibrated Offline** | Extended pylon, outside mesh | `#F0A53A` warm amber core | `#F0A53A` slow hollow pulsing halo |
| **Beacon — Online** | Calibrated + linked to Base Mesh | **`#FFB830`** radiant sun-gold | `#FFE799` luminous halo + teal link to Relay/Base |
| **Beacon — Submerged** | Lost to Meltwater Surge | `#3E5663` half-drowned silhouette | `#7CA8BC` quiet surface water ring |
| **Hazard Telegraph** | 2-round warning (Storm / Surge / Washout) | `#E88D2A` pulsing amber diamond | **`#D94E3B`** coral-red imminent ring (danger-only!) |

### 2.3 Five Peer Rangers (Colorblind-Safe High-Contrast Pins)

All 5 Rangers are mechanically identical peers. Each wears a distinct **colorblind-safe hue** + **unique geometric emblem** + crisp **`#FFFFFF` `2.5px` rim outline** + soft **`#232624` (`35%`) drop shadow** so every Ranger pops cleanly at both `0.65×` overview and `2.8×` close-up:

| Ranger | Primary Color | Hex Token | Geometric Hat / Pin Emblem |
|---|---|---|---|
| **Alder** | Firewatch Coral | `#D94B38` | Upward Triangle (`▲`) |
| **Birch** | Alpine Cobalt | `#2B6CB0` | Solid Circle (`●`) |
| **Cedar** | Sunburst Ochre | `#D99B1E` | Diamond (`◆`) |
| **Delta** | Deep Pine-Teal | `#1A8A7D` | Horizontal Bar / Chevron (`▬`) |
| **Ember** | Highland Plum | `#8A4B8E` | Four-Point Star (`✦`) |

### 2.4 Ambient Daylight-to-Dusk Grading (*Firewatch* Arc)

Across the 20 rounds (`T000 → T200`), a subtle full-canvas multiply/screen atmosphere glaze shifts the valley's time of day without ever lowering contrast (capped at **`≤10%` opacity**):
- **R01–R07 (Morning Expedition)**: Crisp cool-gold dawn highlight (`#FFF6E0` @ `5%`).
- **R08–R14 (High Alpine Noon)**: Clean neutral sunlit daylight (`0%` tint — peak clarity during Surges #1 & #2).
- **R15–R20 (Firewatch Golden-Hour Dusk)**: Warm amber-violet twilight glaze (`#D97843` @ `7%` + soft `#2D2B4E` vignette @ `6%` at outer screen edges) so lit **Sun-Gold Beacons (`#FFB830`)** and **Teal Radio Mesh Arcs (`#18A999`)** glow dramatically during the Summit finale.

---

## 3. World Rendering, Organic Geometry & Fog-of-War Magic

### 3.1 `48×48` Terrain & Elevation Pipeline (60 FPS Canvas2D)
- **Offscreen Static Terrain Cache**: On trace load, pre-render the base `48×48` terrain, stepped elevation cliff shadows (`Elev 0→1→2→3→4`), river channel curves, riverbank stone shoals on Crossings `X1–X8`, and Overlook sandstone cairns onto an offscreen HiDPI canvas. Each frame blits the static valley in `< 0.5 ms`, reserving the frame budget for dynamic trails, fog mist, flowing water, bridges, beacons, radio arcs, and smooth interpolated ranger motion.
- **Stepped Topographic Shading**: Where `ridge` (`Elev 3`) borders `meadow`/`woods` (`Elev 2`), or `cliff` (`Elev 4`) drops to lower ground, draw a clean `3–5px` terraced sandstone/slate lip shadow on the southern/eastern edge (*Dorfromantik* tactile relief). A viewer reads elevation intuitively with zero contour numbers.
- **Organic *Mini Motorways* Trail Splines**: Adjacent `trail` tiles (plus touching `BASE`, `bridge`, `depot`, `beacon`, and `crossing` abutments) connect via **smooth quadratic Bezier ribbons** (`width = 36%` of tile) with rounded end-caps and a subtle stitched footpath center line. When a Trailblazer carves through `woods`, pine clusters on that tile cleanly clear away, leaving a crisp wooded corridor flanked by standing pines.
- **Natural Crossing Affordances (`X1–X8`)**:
  - `width = 1` **Ford**: Subtle weathered shallow gravel shoal + single stone piling pair on each bank (`abutments[0]`, `abutments[1]`).
  - `width = 2` **Main Crossing**: Wider twin stone-masonry bank abutments with **two visible circular anchor pads** signaling a 2-Ranger synchronized span.
- **Cartographic Watermarks**: Only the `4–6` major map landmarks (`landmarks[]`, e.g., *Mist Gorge*, *West Fork*, *Redstone Ridge*) render in understated uppercase tracked serif (`#4A463E` @ `28%` opacity, zero box/pill) ONLY when zoomed out (`zoom < 1.35×`), fading smoothly to `0%` as the user zooms into tactical action.

### 3.2 Three-State Painterly Fog of War & Off-Grid "Lantern Bubble"
- **Default Mode — Expedition View**:
  1. **Uncharted (`#EAE3D5`)**: Soft organic billowing mist edges (feathered radial/noise contour, never jagged pixel squares).
  2. **Base-Synced Team Charted (`fog_mesh`)**: Warm, slightly muted cartographic terrain — everything the connected team has mapped.
  3. **Active Sight (`R=5` lowland / `R=8` ridge / `R=5` Relay)**: Crisp full-saturation sunlit terrain around every active Ranger and unjammed Relay.
  4. **Off-Grid Scout Lantern Bubble**: When a Scout pushes outside the Base Radio Mesh (`in_mesh === false`), their personal freshly explored frontier renders as a **brightly lit warm-rimmed lantern island** visibly separated from the shared team map—making off-grid risk palpable at a glance! The instant they drop a Relay or walk back into mesh range on **Tick 10 (`mesh_merged_agents[]`)**, a soft golden-teal cartography ripple sweeps across their discoveries as the two maps visibly **merge into one**!
- **Optional 1-Click Peek Mode (`V` key or Top-Left Eye Icon)**: Switches uncharted mist to `15%` translucent veil so researchers can audit how close scouts came to hidden Beacons or Frontier Caches.

---

## 4. Silhouette & Motion Grammar (Every State Readable Without Text)

Every dynamic entity in `WATERSHED` v0.3 maps **1-to-1** to an unmistakable silhouette and motion cue:

| Entity / State | Visual Representation (Zero Text) |
|---|---|
| **Ranger — Supply Carried (`0..2`)** | `0`, `1`, or `2` crisp light-oak crate pips visibly docked on the Ranger's pack rim. Subitizable in `0.2s`. |
| **Ranger — Moving / Trailing** | Smooth tick-to-tick cubic interpolation (`60 FPS`). `trail` emits tiny sunlit dust/wood-chip puffs behind their boots and progressively draws the ochre spline. |
| **Ranger — `READY / HOLD` at 2-Agent Site** | Steps onto exact anchor pad (`slot: 0 \| 1`); pad ring lights up in their Ranger color and emits a gentle **2-second beckoning ripple** signaling *"waiting for partner!"* |
| **Ranger — Calibrating / Building** | Crisp **4-segment radial progress ring** (`0..4` filled wedges) around the site; 2-agent work connects both Rangers with subtle golden alignment lines to the pylon/bridge center. |
| **Ranger — Repairing / Bracing** | Subtle rotating mechanical arc + warm sparks at the Relay or Bridge corner piling. |
| **Ranger — Off-Grid (`in_mesh = false`)** | Faint hollow dashed signal-drop crescent above shoulder (only when `offgrid_queue_count === 1`, showing a queued message waiting to sync). |
| **Ranger — Surge Push-Out (`2t` stagger)** | Brief translucent cerulean water-splash ring + gentle push slide to the dry landing tile. |
| **Beacon — Tier Silhouettes** | **T1 Foothill**: Single-ring stone Cairn (`1` pad). **T2 Valley**: Twin-pylon Frame (`2` opposite pads). **T3 Summit**: Tall 3-ring Brass Observatory Spire (`2` opposite pads + taller light plume when online). |
| **Beacon — Waterproof Calibration** | On calibration completion, the central mast **visibly telescopes upward** onto elevated pilings (explaining intuitively why calibrated Floodplain Beacons stand dry above Meltwater Surges!). |
| **Bridge — Construction & Bracing** | Progress `1/4 → 4/4` physically lays timber stringers & cedar planks across `waterTiles[]`. `braced = true` bolts crisp dark steel/stone cross-trusses onto both sides of the span. |
| **Relay Tower — Lowland vs Ridge** | Lowland (`R=8`): compact tripod mast. Ridge (`R=12`): taller guy-wired alpine tower with parabolic dish. Online = gentle teal beacon pulse; `JAMMED` = sputtering amber static spark. |
| **Field Depot (`0..6`) & Cache (`4..0`)** | Physical `2×3` wooden deck (`Depot`) and `2×2` brass-trimmed skid (`Cache`). Every single kit is drawn as a distinct crate that physically appears/disappears `1`-for-`1`. |
| **Radio Mesh (`radio_edges[]`)** | Clean luminous teal dotted arcs (`#18A999`) with subtle flowing signal beads from `BASE → Relay → Relay → Online Beacon`. Severed links below a `JAMMED` Relay turn broken flickering amber (`#E89B2D`). **Never** draw overlapping range circles; hovering/clicking a Relay reveals its single soft `6%` coverage ring (and clicking `BASE` shows one unified outer mesh contour). |
| **Radio Pulses (`radio_pulses[]`)** | On ticks where Rangers communicate, a crisp warm curved pulse arc (`#F7C948`) glides from sender to each recipient (`1.5s` decay) so team chatter reads as living spatial choreography! |
| **Telegraphed Hazards (*Into the Breach*)** | **2 rounds before Surge**: creeping cerulean shoreline shimmer over active `basinWave` tiles + pulsing amber wave-diamond on uncalibrated Beacons inside it.<br>**2 rounds before Storm**: sweeping diagonal slate-indigo wind corridor (`10` tiles wide) with soft directional wind streaks + pulsing amber hazard diamond ONLY on threatened unbraced Bridges and Relays inside the corridor. |

---

## 5. Camera, Zoom Levels & Interaction Grammar

The `48×48` valley is designed to be **explored like a miniature tabletop diorama**:

- **Smooth Damped Camera**: Exponentially damped pan & zoom (`lerp` smoothing `0.18`) supporting trackpad pinch/scroll zoom anchored to cursor position, click-drag pan, double-click tile to zoom in smoothly, and keyboard shortcuts:
  - `Space` — Play / Pause
  - `←` / `→` — Step 1 tick (`Shift + ←/→` jumps 1 full round / 10 ticks)
  - `1` / `2` / `3` — Playback speed (`1×`, `2×`, `4×`)
  - `R` — Reset camera to full-valley fit
  - `F` — Soft-follow currently inspected Ranger
  - `V` — Toggle **Expedition Fog** vs **Full Valley Peek**
  - `Esc` — Dismiss Inspector / Details drawer back to 100% pure world

### Zoom Level-of-Detail (LOD) Scaling

| Zoom Tier | Scale Range | What the Viewer Sees |
|---|---|---|
| **Valley Overview** | `0.60× – 0.95×` | Entire `48×48` watershed fits comfortably. Rangers scale gently as crisp rimmed pins so they never shrink to sub-pixel dots; trails read as clean *Mini Motorways* arteries; Radio Mesh glows as a valley-wide teal constellation; 4–6 topo landmark watermarks visible. |
| **Regional Tactical** *(Default Start: `~1.05×` centered on active expedition)* | `0.95× – 1.75×` | Full pine clusters, stepped sandstone ridges, visible `2×3` Depot crates, `0..2` pack crates on Rangers, twin anchor pads, and storm wind streaks. Topo watermarks fade smoothly out above `1.35×`. |
| **Intimate Close-Up** | `1.75× – 2.80×` | Crisp close-up craft: watch 2 Rangers standing on opposite river abutments hoisting cedar bridge planks, see steel truss rivets lock in on `brace`, watch radio pulse rings ripple off a Ridge Relay dish. |

---

## 6. Minimal HUD Specification (Strict 10% Chrome Budget)

Warm translucent parchment-glass surfaces (`rgba(249, 245, 236, 0.88)` with `backdrop-filter: blur(10px)` and subtle `1px solid rgba(74, 70, 62, 0.14)` border; crisp espresso ink `#2C2A26` typography using `Plus Jakarta Sans` / `Inter` + `JetBrains Mono` strictly for tiny aligned counters).

### 6.1 Default Screen — Exactly 2 Floating Elements

1. **Top-Left Single Pill Bar (`height: 44px`, top `16px`, left `16px`)**:
   ```
   [ WATERSHED ] · R08 · T074/200 · [ ████████░░ 7/12 · 64% ] · [ ⏯ ] [ 1× 2× 4× ] · [ 👁 ] [ Details ▸ ]
   ```
   - **Single Primary Goal Bar**: Shows active **Online Beacons (`7/12`)** + normalized **ORS (`64%`)** in one sleek warm-gold progress track. Zero secondary gauges!
   - **Fog Eye (`👁`)**: One-click toggle between Expedition Fog (default) and Full Valley Peek.
   - **`Details ▸`**: Collapsed by default.

2. **Bottom-Center Story Scrubber (`max-width: 660px`, bottom `18px`, centered)**:
   - **Top Line — 1-Line Plain-English Story Caption** *(clickable to pan camera to event site!)*:
     - Displays the highest-salience human-readable caption from `events[]` (e.g., *"Birch & Cedar synced at Mist Gorge Beacon — signal snapped live via Ridge Relay #2"* or *"Storm #2 telegraphed across East Fork — Cedar Bridge unbraced"*).
     - Quietly shows the most recent significant event rather than flickering frantically every tick.
   - **Bottom Line — Clean Timeline Scrubber (`T000 → T200`)**:
     - Smooth draggable track with subtle `R1–R20` round ticks and tiny color-coded milestone dots directly on the rail:
       - Gold dot `#FFB830`: Beacon went Online
       - Cedar dot `#9E5D35`: Bridge completed
       - Teal dot `#18A999`: Relay built / repaired
       - Blue/Coral diamond `#4F7B8E` / `#D94E3B`: Meltwater Surge / Storm Squall

### 6.2 Click-to-Inspect Contextual Drawer (Hidden by Default)

Clicking **any Ranger, Beacon, Bridge, Relay, Depot, Cache, or Overlook** slides in **one clean `320px` right-hand parchment card** (NO multi-tab clutter; `Esc` or clicking empty terrain dismisses immediately):
- **Clicking a Ranger**:
  - Header: Color emblem + Name (`Birch`) + live `radio_status` pill (`BASE_MESH` / `LOCAL_WALKIE` / `OFF_GRID`) + `Follow (F)` button + `Show Personal Map` toggle.
  - Current 2-Step Plan: visual arrow chips (`1. trail → X4` → `2. calibrate → B4`) + physical Supply dots (`● ●`).
  - Plain-English Thought Summary: concise 2–3 line excerpt from `agent_decisions[].reasoning_summary`.
  - Recent Radio Exchanges: last 3–5 messages sent/heard by this Ranger (clean chat bubbles, zero JSON dumps).
- **Clicking a Structure / Beacon / Crossing**:
  - Architectural status (e.g., `Tier-2 Valley Beacon · ONLINE (+2/t)`, `Main River Crossing · Braced Steel Truss`, `Field Depot · 4/6 Kits`), mesh link path back to Base, and relevant timeline events.

### 6.3 `Details ▸` Mission & Replay Sheet (Hidden by Default)

Opens only when the user clicks `Details ▸` in the top-left pill:
- **Replay Switcher & Loader**: Bundled default real `gpt-6-luna` replay + baseline comparison traces (`solo_1`, `blob_5`, `strong_coord_5`, `omniscient_ref`) + **Load `.jsonl` / Drag-and-Drop / `?trace=` URL param**.
- **6 Teamwork Diagnostics Summary** (clean horizontal stat bars, zero sparkline soup):
  1. Cartography Efficiency
  2. Role Emergence Entropy
  3. Sync-Action Wait Efficiency
  4. Radio Mesh Uptime & Relay Leverage
  5. Cross-Agent Infrastructure ROI
  6. Dynamic Recovery Rate

---

## 7. Engine → Viewer Trace Contract (`WATERSHED` v0.3 Lock)

To guarantee zero heuristic guesswork in the viewer, the Phase 1 engine emits this first-class deterministic JSONL trace (`header` line + `200` tick frames + `20` round decision snapshots + `summary` line):

```ts
export interface Coord { x: number; y: number; }
export type TerrainType = 'water' | 'floodplain' | 'meadow' | 'woods' | 'ridge' | 'cliff';
export type RadioStatus = 'BASE_MESH' | 'LOCAL_WALKIE' | 'OFF_GRID';

export interface TraceHeader {
  type: 'header';
  version: 'watershed-1.0';
  seed: number;
  width: 48;
  height: 48;
  meta: {
    label: string;
    condition: string;          // e.g. 'standard' | 'no_radio' | 'blob_5' | 'gpt-6-luna'
    model?: string;
    orsReferenceScore: number;  // Omniscient Reference Score (100% ORS denominator)
  };
  terrain: TerrainType[][];     // 48x48
  basinWave: (0 | 1 | 2)[][];   // 0 = non-floodplain, 1 = Surge #1 (R8), 2 = Surge #2 (R14)
  base: Coord;
  landmarks: { id: string; name: string; x: number; y: number }[];
  crossings: {
    id: string;                 // X1..X8
    width: 1 | 2;               // 1 = Ford, 2 = Main Crossing
    waterTiles: Coord[];
    abutments: [Coord, Coord];  // exact bank stance coordinates
  }[];
  overlooks: { id: string; x: number; y: number }[]; // V1..V10
  beacons: { id: string; tier: 1 | 2 | 3; x: number; y: number; basinWave: 0 | 1 | 2 }[];
  caches: { id: string; x: number; y: number; initialStock: 4 }[];
}

export interface TickFrame {
  type: 'tick';
  tick: number;                 // 0..200
  round: number;                // 1..20
  score: number;
  orsPct: number;               // uncapped percentage of orsReferenceScore
  onlineBeacons: number;        // 0..12
  agents: {
    id: 'alder' | 'birch' | 'cedar' | 'delta' | 'ember';
    x: number;
    y: number;
    supply: 0 | 1 | 2;
    intentVerb: string;
    actionState: 'moving' | 'trailing' | 'building' | 'calibrating' | 'ready_hold' | 'repairing' | 'staggered' | 'idle';
    inMesh: boolean;
    radioStatus: RadioStatus;
    offgridQueueCount: 0 | 1;
    targetCoord?: Coord;
  }[];
  trailsAdded: Coord[];         // incremental trail tiles paved this tick
  bridges: {
    crossingId: string;
    progress: number;           // 0..3 (Ford) or 0..4 (Main)
    maxProgress: 3 | 4;
    built: boolean;
    braced: boolean;
    washedOut: boolean;
  }[];
  relays: { id: string; x: number; y: number; onRidge: boolean; built: boolean; progress: number; jammed: boolean }[];
  depots: { id: string; x: number; y: number; stock: number; built: boolean; progress: number }[]; // stock 0..6
  caches: { id: string; stock: number }[]; // stock 0..4
  beacons: {
    id: string;
    state: 'dormant' | 'calibrated_offline' | 'online' | 'submerged';
    progress: number;           // 0..3 (T1) or 0..4 (T2/T3)
    maxProgress: 3 | 4;
  }[];
  radioEdges: { from: Coord; to: Coord; kind: 'mesh' | 'beacon_link' | 'jammed_cut' }[];
  radioPulses: { fromAgent: string; toAgents: string[]; text: string }[];
  syncHolds: {
    siteId: string;
    siteKind: 'beacon' | 'bridge';
    x: number;
    y: number;
    slots: { slot: 0 | 1; agentId: string }[];
    progress: number;
    maxProgress: 3 | 4;
  }[];
  telegraphs: {
    kind: 'surge' | 'storm';
    waveOrIndex: number;
    roundsLeft: 0 | 1 | 2;
    corridor?: { axis: 'x' | 'y'; min: number; max: number };
    affectedIds: string[];      // uncalibrated beacons (surge) or unbraced bridges & relays (storm)
  }[];
  fogDelta: {
    perAgentRevealed: Record<string, number[]>; // flat tile indices (y*48 + x) newly revealed this tick
    meshMergedAgents: string[];                 // non-empty on tick 10 when off-grid scouts merge into fog_mesh
    meshRevealed: number[];                     // flat tile indices newly added to Base-connected fog_mesh
  };
  events: {
    salience: 1 | 2 | 3;        // 3 = major milestone/hazard, 2 = notable build/sync, 1 = minor
    kind: string;               // e.g. 'beacon_online' | 'bridge_completed' | 'storm_jammed_relay' | 'surge_hit' | 'sync_started'
    caption: string;            // 1-line plain-English story caption
    coord?: Coord;              // enables click-to-pan from bottom Story Ticker
  }[];
}

export interface RoundDecisionSnapshot {
  type: 'round_decisions';
  round: number;
  decisions: {
    agentId: string;
    plan: { verb: string; target?: string }[];
    radio?: string;
    reasoningSummary: string;   // concise plain-English summary for Click-to-Inspect drawer
    invalidReason?: string;
  }[];
}
```

---

## 8. Phase 2 Viewer Implementation & Visual Verification Checklist

When implementing `packages/watershed-viewer` (port `5178`), Playwright (`scripts/verify.mjs`) and visual screenshot review MUST verify all 8 acceptance gates before merge:

1. **90/10 Chrome Audit**: Default `1440×900` viewport has `≥90%` unobstructed live valley canvas, strictly 2 floating HUD elements (Top-Left Pill + Bottom-Center Story Scrubber), and **0** floating map text pills or numeric badges.
2. **Zero Console / Page Errors**: Clean `tsc --noEmit && vite build` and `0` runtime errors across bundled default trace + drag-drop `.jsonl` + `?trace=`.
3. **3-Zoom Clarity Check**: Visual PNG inspection at **Overview (`0.70×`)**, **Regional (`1.15×`)**, and **Intimate Close-Up (`2.40×`)** proving crisp figure-ground contrast, smooth spline trails, readable `2×3` Depot / `2×2` Cache / `0..2` pack crates, and zero label collisions.
4. **Fog-of-War & Tick-10 Merge Check**: Expedition Fog lifts softly around Rangers, off-grid Scouts carry an unmistakable lantern island, and toggling `V` cleanly reveals Full Valley Peek.
5. **Telegraph & Causal Chain Check**: 2-round pre-Surge shoreline shimmer and pre-Storm wind corridor + amber hazard diamonds clearly explain impending threats; jammed Relay arcs snap to broken amber and dim downstream Beacons cleanly.
6. **2-Agent Sync Choreography Check**: Twin anchor pads (`slot: 0 | 1`), beckoning `READY / HOLD` ripple, 4-segment radial ring, and progressive plank/truss bridge visuals read effortlessly at a glance.
7. **Click-to-Inspect & Dismissal Check**: Clicking a Ranger opens the single clean `320px` drawer with their 2-step plan, reasoning summary, and radio log; clicking empty terrain or pressing `Esc` returns cleanly to pure world.
8. **Live Playback & Timeline Scrubbing**: Play/Pause, `1×/2×/4×` speed, milestone dot scrubbing, and Story Caption click-to-pan all advance deterministically with smooth `60 FPS` interpolation.
