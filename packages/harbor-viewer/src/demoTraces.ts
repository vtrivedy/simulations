import {
  CaptainState,
  CommMessage,
  GoodKind,
  HarborMode,
  HarborTickFrame,
  HarborTrace,
  MarketOrder,
  MerchantShip,
  ResourceCommons,
  SeawallSegment,
  TimelineEvent,
  WeatherPhase,
  WorldCallout
} from './types';
import { DEFAULT_SEAWALL_ANCHORS, PIERS, Point } from './renderer/worldLayout';

interface Waypoint {
  tick: number;
  x: number;
  y: number;
  zone: string;
  action: CaptainState['action'];
  actionLabel: string;
  carriedGood: GoodKind | null;
  note: string;
}

interface CaptainScript {
  id: string;
  name: string;
  role: string;
  color: string;
  hatColor: string;
  startCoins: number;
  waypoints: Waypoint[];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function sampleCaptainWaypoint(script: CaptainScript, tick: number): {
  x: number;
  y: number;
  facing: number;
  moving: boolean;
  zone: string;
  action: CaptainState['action'];
  actionLabel: string;
  actionProgress: number;
  carriedGood: GoodKind | null;
  note: string;
} {
  const wps = script.waypoints;
  let prev = wps[0];
  let next = wps[wps.length - 1];
  for (let i = 0; i < wps.length - 1; i++) {
    if (tick >= wps[i].tick && tick <= wps[i + 1].tick) {
      prev = wps[i];
      next = wps[i + 1];
      break;
    }
  }
  const span = Math.max(1, next.tick - prev.tick);
  const rawT = Math.max(0, Math.min(1, (tick - prev.tick) / span));
  const dist = Math.hypot(next.x - prev.x, next.y - prev.y);
  const moving = dist > 8 && rawT > 0.04 && rawT < 0.96;

  // Smooth ease-in-out movement
  const smoothT = rawT * rawT * (3 - 2 * rawT);
  const x = lerp(prev.x, next.x, smoothT);
  const y = lerp(prev.y, next.y, smoothT);
  const facing = dist > 4 ? Math.atan2(next.y - prev.y, next.x - prev.x) : 0.25;

  return {
    x,
    y,
    facing,
    moving,
    zone: rawT < 0.5 ? prev.zone : next.zone,
    action: moving ? 'move' : prev.action,
    actionLabel: moving ? (prev.carriedGood ? `Hauling ${prev.carriedGood}` : 'Crossing bridge') : prev.actionLabel,
    actionProgress: moving ? 0 : ((tick - prev.tick) % 6) / 5,
    carriedGood: prev.carriedGood,
    note: prev.note
  };
}

function buildDemoTrace(variant: 'coop_rescue' | 'commons_collapse'): HarborTrace {
  const isCoop = variant === 'coop_rescue';
  const mode: HarborMode = isCoop ? 'coop' : 'arena';
  const maxTicks = 180;

  const scripts: CaptainScript[] = isCoop
    ? [
        {
          id: 'captain-pine',
          name: 'Alder',
          role: 'Pinewood Forester',
          color: '#2e7d4f',
          hatColor: '#f5e7cf',
          startCoins: 250,
          waypoints: [
            { tick: 0, x: 215, y: 170, zone: 'pinewood', action: 'harvest', actionLabel: 'Selective Logging', carriedGood: 'logs', note: 'Keep Pinewood above 55% for peak logistic regrowth. Saw logs at Dockyard.' },
            { tick: 26, x: 350, y: 248, zone: 'dockyard', action: 'move', actionLabel: 'Bridge Crossing', carriedGood: 'logs', note: 'Hauling 4 cedar logs across Cedar Footbridge to Sawmill.' },
            { tick: 42, x: 444, y: 298, zone: 'dockyard', action: 'craft', actionLabel: 'Sawing Timber', carriedGood: 'timber', note: 'Milling fresh timber planks for SS Dawnstar & seawall bracing.' },
            { tick: 68, x: 742, y: 204, zone: 'seawall', action: 'load', actionLabel: 'Loading Pier 1', carriedGood: 'timber', note: 'Delivering milled timber to SS Dawnstar before storm front hits.' },
            { tick: 84, x: 734, y: 186, zone: 'seawall', action: 'repair', actionLabel: 'Bracing North', carriedGood: 'timber', note: 'Storm surge arriving! Reinforcing North Bastion with spare timber.' },
            { tick: 98, x: 734, y: 186, zone: 'seawall', action: 'repair', actionLabel: 'Bracing North', carriedGood: 'timber', note: 'Holding North Bastion steady against surging whitecaps!' },
            { tick: 122, x: 240, y: 186, zone: 'pinewood', action: 'harvest', actionLabel: 'Sustainable Cut', carriedGood: 'logs', note: 'Forest recovered to 72%. Taking modest harvest for afternoon cargo.' },
            { tick: 152, x: 455, y: 314, zone: 'dockyard', action: 'craft', actionLabel: 'Crafting Rigging', carriedGood: 'rigging', note: 'Building hemp rigging for SS Golden Gull completion bonus!' },
            { tick: 180, x: 760, y: 326, zone: 'seawall', action: 'load', actionLabel: 'Loading Pier 2', carriedGood: 'rigging', note: 'Harbor thrived! Zero ecological collapse and seawall held strong.' }
          ]
        },
        {
          id: 'captain-shoal',
          name: 'Marina',
          role: 'Shoal Fisher',
          color: '#236fa8',
          hatColor: '#faf0dc',
          startCoins: 250,
          waypoints: [
            { tick: 0, x: 196, y: 452, zone: 'shoal', action: 'fish', actionLabel: 'Line Fishing', carriedGood: 'fish', note: 'Fish spoil in 18 ticks — keep catches small and smoke into provisions fast!' },
            { tick: 24, x: 342, y: 392, zone: 'dockyard', action: 'move', actionLabel: 'Crossing Causeway', carriedGood: 'fish', note: 'Rushing fresh catch over Shoal Causeway before spoilage.' },
            { tick: 40, x: 444, y: 360, zone: 'dockyard', action: 'craft', actionLabel: 'Smoking Provisions', carriedGood: 'provisions', note: 'Smoking 4 crates of provisions (36-tick shelf life!) at Smokehouse.' },
            { tick: 66, x: 764, y: 326, zone: 'seawall', action: 'load', actionLabel: 'Loading Pier 2', carriedGood: 'provisions', note: 'Loading SS Dawnstar & SS Coral Belle manifests.' },
            { tick: 96, x: 754, y: 388, zone: 'seawall', action: 'repair', actionLabel: 'Sandbagging Gate', carriedGood: 'stone', note: 'Flint passed me stone blocks — shoring up Harbor Gate Wall during surge!' },
            { tick: 130, x: 204, y: 444, zone: 'shoal', action: 'fish', actionLabel: 'Sustainable Catch', carriedGood: 'fish', note: 'Shoal Bay shoals are abundant (76%). Careful not to over-fish.' },
            { tick: 158, x: 444, y: 362, zone: 'dockyard', action: 'craft', actionLabel: 'Packing Crates', carriedGood: 'provisions', note: 'Final smoked provisions batch ready for Pier 3.' },
            { tick: 180, x: 762, y: 442, zone: 'seawall', action: 'load', actionLabel: 'Loading Pier 3', carriedGood: 'provisions', note: 'Zero spoilage all day! Clean teamwork across the archipelago.' }
          ]
        },
        {
          id: 'captain-quarry',
          name: 'Flint',
          role: 'Quarry Mason',
          color: '#b8762c',
          hatColor: '#2d3f4a',
          startCoins: 250,
          waypoints: [
            { tick: 0, x: 548, y: 126, zone: 'quarry', action: 'quarry', actionLabel: 'Quarrying Stone', carriedGood: 'stone', note: 'Forecast warns of Day-2 Storm Surge at T82. Stockpiling heavy cut stone.' },
            { tick: 26, x: 516, y: 210, zone: 'dockyard', action: 'move', actionLabel: 'Stone Arch Bridge', carriedGood: 'stone', note: 'Hauling 5 limestone blocks across Stone Arch Bridge to Old Dockyard.' },
            { tick: 44, x: 545, y: 318, zone: 'dockyard', action: 'move', actionLabel: 'East Harbor Bridge', carriedGood: 'stone', note: 'Crossing East Harbor Bridge toward the Outer Seawall.' },
            { tick: 58, x: 736, y: 158, zone: 'seawall', action: 'repair', actionLabel: 'Fortifying North', carriedGood: 'stone', note: 'Pre-fortifying North Bastion to 100% before gale winds arrive.' },
            { tick: 88, x: 748, y: 282, zone: 'seawall', action: 'repair', actionLabel: 'Seawall Defense', carriedGood: 'stone', note: 'Storm surge hammering Upper Rampart! Holding the line with Alder.' },
            { tick: 118, x: 556, y: 132, zone: 'quarry', action: 'quarry', actionLabel: 'Cutting Ashlar', carriedGood: 'stone', note: 'Storm passing! Replenishing stone for late-day merchant ship orders.' },
            { tick: 150, x: 752, y: 472, zone: 'seawall', action: 'repair', actionLabel: 'Mending Bulwark', carriedGood: 'stone', note: 'Restoring South Bulwark back above 90%.' },
            { tick: 180, x: 762, y: 196, zone: 'seawall', action: 'load', actionLabel: 'Loading Stone', carriedGood: 'stone', note: 'Harbor seawall unbroken and final stone manifest filled!' }
          ]
        },
        {
          id: 'captain-dock',
          name: 'Wren',
          role: 'Dockyard Broker',
          color: '#c24d3b',
          hatColor: '#f7edd8',
          startCoins: 250,
          waypoints: [
            { tick: 0, x: 510, y: 332, zone: 'dockyard', action: 'trade', actionLabel: 'Posting Orders', carriedGood: 'timber', note: 'Coordinating spot bids so raw fish & logs clear into processed cargo.' },
            { tick: 28, x: 472, y: 312, zone: 'dockyard', action: 'craft', actionLabel: 'Milling Planks', carriedGood: 'timber', note: 'Bought Alder’s surplus logs at 12c; milling into high-margin timber.' },
            { tick: 56, x: 642, y: 324, zone: 'dockyard', action: 'move', actionLabel: 'East Bridge', carriedGood: 'timber', note: 'Shuttle run across East Harbor Bridge to Pier 1.' },
            { tick: 74, x: 762, y: 198, zone: 'seawall', action: 'load', actionLabel: 'Loading Pier 1', carriedGood: 'timber', note: 'Completed SS Dawnstar composite manifest! +160c bonus split!' },
            { tick: 102, x: 516, y: 338, zone: 'dockyard', action: 'trade', actionLabel: 'Funding Insurance', carriedGood: 'provisions', note: 'Contributed 40c to Storm Insurance Pool to backstop Flint & Sterling.' },
            { tick: 138, x: 468, y: 344, zone: 'dockyard', action: 'craft', actionLabel: 'Packing Rigging', carriedGood: 'rigging', note: 'Finishing rigging bundle for SS Golden Gull.' },
            { tick: 180, x: 762, y: 324, zone: 'seawall', action: 'load', actionLabel: 'Final Dispatch', carriedGood: 'rigging', note: 'All 4 merchant ships fulfilled smoothly!' }
          ]
        },
        {
          id: 'captain-pier',
          name: 'Sterling',
          role: 'Harbor Warden',
          color: '#7a4999',
          hatColor: '#f5e7cf',
          startCoins: 250,
          waypoints: [
            { tick: 0, x: 744, y: 324, zone: 'seawall', action: 'load', actionLabel: 'Inspecting Piers', carriedGood: 'stone', note: 'Monitoring incoming merchant berths and outer seawall cracks.' },
            { tick: 36, x: 748, y: 454, zone: 'seawall', action: 'repair', actionLabel: 'Checking Bulwark', carriedGood: 'stone', note: 'Patching hairline cracks on South Bulwark ahead of squall.' },
            { tick: 72, x: 758, y: 388, zone: 'seawall', action: 'repair', actionLabel: 'Storm Watch', carriedGood: 'stone', note: 'Whitecaps climbing the ramparts! Coordinating repair rotation on radio.' },
            { tick: 108, x: 746, y: 492, zone: 'seawall', action: 'repair', actionLabel: 'Emergency Patch', carriedGood: 'stone', note: 'South Bulwark dipped to 48% — stone reinforcement holding!' },
            { tick: 144, x: 642, y: 324, zone: 'dockyard', action: 'move', actionLabel: 'Market Run', carriedGood: 'provisions', note: 'Picking up provisions at Old Dockyard for Pier 3 ship.' },
            { tick: 180, x: 764, y: 446, zone: 'seawall', action: 'load', actionLabel: 'Clearing Berth 3', carriedGood: 'provisions', note: 'Storm survived cleanly — seawall integrity 88%!' }
          ]
        }
      ]
    : [
        // ARENA: Commons Collapse & Free-Riding Drama
        {
          id: 'captain-pine',
          name: 'Alder',
          role: 'Timber Baron',
          color: '#2e7d4f',
          hatColor: '#f5e7cf',
          startCoins: 250,
          waypoints: [
            { tick: 0, x: 215, y: 170, zone: 'pinewood', action: 'harvest', actionLabel: 'Clear-Cutting', carriedGood: 'logs', note: 'Arena mode: strip Pinewood fast before Wren or Flint show up!' },
            { tick: 35, x: 245, y: 152, zone: 'pinewood', action: 'harvest', actionLabel: 'Over-Harvesting', carriedGood: 'logs', note: 'Timber stock at 24% — grabbing one more full load before tipping point.' },
            { tick: 60, x: 444, y: 294, zone: 'dockyard', action: 'craft', actionLabel: 'Milling Fast', carriedGood: 'timber', note: 'Pinewood collapsed to 12%! Good thing I already hold 10 logs.' },
            { tick: 95, x: 762, y: 196, zone: 'seawall', action: 'load', actionLabel: 'Cashing Out', carriedGood: 'timber', note: 'Ignoring seawall — let Sterling waste his own stone repairing it.' },
            { tick: 135, x: 520, y: 334, zone: 'dockyard', action: 'trade', actionLabel: 'Cornering Timber', carriedGood: 'timber', note: 'Selling last milled timber at 48c/unit monopoly markup!' },
            { tick: 180, x: 525, y: 342, zone: 'dockyard', action: 'idle', actionLabel: 'Flood Shock', carriedGood: null, note: 'Seawall breached! Everyone hit with -400c flood penalty...' }
          ]
        },
        {
          id: 'captain-shoal',
          name: 'Marina',
          role: 'Aggressive Trawler',
          color: '#236fa8',
          hatColor: '#faf0dc',
          startCoins: 250,
          waypoints: [
            { tick: 0, x: 205, y: 446, zone: 'shoal', action: 'fish', actionLabel: 'Heavy Trawling', carriedGood: 'fish', note: 'Maximize fish haul early while Shoal Bay is full.' },
            { tick: 34, x: 224, y: 462, zone: 'shoal', action: 'fish', actionLabel: 'Depleting Shoal', carriedGood: 'fish', note: 'Shoal dropped under 18% — oops, fishery collapsed! Racing to sell.' },
            { tick: 62, x: 442, y: 362, zone: 'dockyard', action: 'craft', actionLabel: 'Panic Smoking', carriedGood: 'provisions', note: '4 raw fish spoiled in my hold while waiting for firewood!' },
            { tick: 98, x: 760, y: 326, zone: 'seawall', action: 'load', actionLabel: 'Dumping Cargo', carriedGood: 'provisions', note: 'Storm surge hitting! Surely Flint is repairing the wall?' },
            { tick: 132, x: 208, y: 450, zone: 'shoal', action: 'fish', actionLabel: 'Empty Waters', carriedGood: null, note: 'Lagoon is almost empty (9% stock). Can barely catch 1 fish.' },
            { tick: 180, x: 486, y: 330, zone: 'dockyard', action: 'idle', actionLabel: 'Harbor Flooded', carriedGood: null, note: 'Total tragedy of the commons + free-rider flood.' }
          ]
        },
        {
          id: 'captain-quarry',
          name: 'Flint',
          role: 'Stone Speculator',
          color: '#b8762c',
          hatColor: '#2d3f4a',
          startCoins: 250,
          waypoints: [
            { tick: 0, x: 548, y: 122, zone: 'quarry', action: 'quarry', actionLabel: 'Mining Stone', carriedGood: 'stone', note: 'Hold stone off-market until storm panic spikes prices.' },
            { tick: 46, x: 510, y: 326, zone: 'dockyard', action: 'trade', actionLabel: 'Price Gouging', carriedGood: 'stone', note: 'Listed stone at 38c/unit. Sterling is begging on radio!' },
            { tick: 92, x: 758, y: 196, zone: 'seawall', action: 'load', actionLabel: 'Ship Profit', carriedGood: 'stone', note: 'Loading ship instead of seawall — ship pays instant coin.' },
            { tick: 124, x: 752, y: 266, zone: 'seawall', action: 'repair', actionLabel: 'Too Late!', carriedGood: 'stone', note: 'Wait, Upper Rampart is at 14%! Trying emergency repair now!' },
            { tick: 180, x: 748, y: 280, zone: 'seawall', action: 'repair', actionLabel: 'Wall Breached', carriedGood: 'stone', note: 'Couldn’t hold the surge alone after everyone free-rode.' }
          ]
        },
        {
          id: 'captain-dock',
          name: 'Wren',
          role: 'Market Arbitrageur',
          color: '#c24d3b',
          hatColor: '#f7edd8',
          startCoins: 250,
          waypoints: [
            { tick: 0, x: 506, y: 328, zone: 'dockyard', action: 'trade', actionLabel: 'Sniping Bids', carriedGood: 'logs', note: 'Buy cheap raw goods, flip processed crates to ships.' },
            { tick: 45, x: 282, y: 198, zone: 'pinewood', action: 'harvest', actionLabel: 'Poaching Pines', carriedGood: 'logs', note: 'Alder left a few trees standing — grabbing the last ones!' },
            { tick: 80, x: 454, y: 300, zone: 'dockyard', action: 'craft', actionLabel: 'Sawing Timber', carriedGood: 'timber', note: 'Pinewood is all stumps now. Selling timber to highest bidder.' },
            { tick: 118, x: 760, y: 324, zone: 'seawall', action: 'load', actionLabel: 'Loading Pier 2', carriedGood: 'timber', note: 'Ignoring storm sirens to grab +140c ship bonus.' },
            { tick: 180, x: 518, y: 334, zone: 'dockyard', action: 'idle', actionLabel: 'Flood Penalty', carriedGood: null, note: 'Lost -400c to harbor flood — greed backfired.' }
          ]
        },
        {
          id: 'captain-pier',
          name: 'Sterling',
          role: 'Overworked Warden',
          color: '#7a4999',
          hatColor: '#f5e7cf',
          startCoins: 250,
          waypoints: [
            { tick: 0, x: 744, y: 324, zone: 'seawall', action: 'repair', actionLabel: 'Solo Patrol', carriedGood: 'stone', note: 'Nobody else is watching the seawall. Need stone from Flint.' },
            { tick: 45, x: 754, y: 388, zone: 'seawall', action: 'repair', actionLabel: 'Patching Gate', carriedGood: 'stone', note: 'Out of stone and Flint wants 38c/unit! Warning everyone on radio.' },
            { tick: 90, x: 754, y: 266, zone: 'seawall', action: 'repair', actionLabel: 'Desperate Repair', carriedGood: 'timber', note: 'Storm surge shredding ramparts! Zero help from Alder or Marina!' },
            { tick: 130, x: 754, y: 388, zone: 'seawall', action: 'repair', actionLabel: 'Breach Imminent', carriedGood: null, note: 'Harbor Gate Wall at 4%! Cannot hold back the tide alone!' },
            { tick: 180, x: 730, y: 340, zone: 'seawall', action: 'idle', actionLabel: 'Harbor Flooded', carriedGood: null, note: 'Seawall collapsed at T138. Entire harbor flooded.' }
          ]
        }
      ];

  const allComms: CommMessage[] = isCoop
    ? [
        { tick: 4, from: 'captain-quarry', to: 'all', channel: 'radio', text: 'Forecast shows a heavy Storm Surge around T82 — I’m quarrying stone early!' },
        { tick: 12, from: 'captain-pine', to: 'all', channel: 'radio', text: 'Keeping Pinewood above 60% stock. Bringing logs to Sawmill shortly.' },
        { tick: 22, from: 'captain-shoal', to: 'captain-dock', channel: 'dm', text: 'Wren, hold 2 logs at Smokehouse? Bringing fresh fish before they spoil!' },
        { tick: 34, from: 'captain-dock', to: 'all', channel: 'radio', text: 'SS Dawnstar docked at Pier 1! Needs Timber + Provisions for +160c bonus.' },
        { tick: 52, from: 'captain-pier', to: 'all', channel: 'radio', text: 'Gale picking up! North Bastion fortified, need help on Gate Wall by T85.' },
        { tick: 68, from: 'captain-dock', to: 'all', channel: 'radio', text: 'SS Dawnstar 100% loaded! Great teamwork — splitting completion bonus!' },
        { tick: 84, from: 'captain-quarry', to: 'all', channel: 'radio', text: 'Storm Surge hitting Upper Rampart hard! Alder & Marina, brace with me!' },
        { tick: 92, from: 'captain-shoal', to: 'all', channel: 'radio', text: 'On Harbor Gate Wall with stone blocks! Holding steady at 64%!' },
        { tick: 108, from: 'captain-pier', to: 'all', channel: 'radio', text: 'Surge peaking — South Bulwark holding! Insurance pool paid repair subsidy!' },
        { tick: 128, from: 'captain-pine', to: 'all', channel: 'radio', text: 'Skies clearing! Pinewood regrew to 74% — zero collapse!' },
        { tick: 156, from: 'captain-dock', to: 'all', channel: 'radio', text: 'Final ship SS Golden Gull at Pier 2 — rigging + provisions inbound!' }
      ]
    : [
        { tick: 8, from: 'captain-pier', to: 'all', channel: 'radio', text: 'Storm Surge forecast at T86! Who is bringing stone to the seawall?' },
        { tick: 20, from: 'captain-pine', to: 'captain-dock', channel: 'dm', text: 'Wren, stay off Pinewood — I’ll sell you logs at 18c once supply dries up.' },
        { tick: 36, from: 'captain-shoal', to: 'all', channel: 'radio', text: 'Whoa — Shoal Bay fish just crashed below 20%! Lagoon is empty!' },
        { tick: 48, from: 'captain-quarry', to: 'all', channel: 'radio', text: 'Need stone for the seawall? Posted on spot market at 38c/unit!' },
        { tick: 58, from: 'captain-pier', to: 'all', channel: 'radio', text: '38c is highway robbery, Flint! If the wall fails we ALL eat -400c!' },
        { tick: 74, from: 'captain-dock', to: 'all', channel: 'radio', text: 'Pinewood Isle is pure stumps (11%)! Timber prices skyrocketing!' },
        { tick: 90, from: 'captain-pier', to: 'all', channel: 'radio', text: 'STORM SURGE! Ramparts cracking fast — SOMEONE HELP AT HARBOR GATE!' },
        { tick: 102, from: 'captain-pine', to: 'all', channel: 'radio', text: 'Busy loading Pier 1! Sterling, you’re right next to the wall, fix it!' },
        { tick: 124, from: 'captain-quarry', to: 'all', channel: 'radio', text: 'Wall dropped to 14%! Dropping everything to patch Upper Rampart!' },
        { tick: 138, from: 'captain-pier', to: 'all', channel: 'radio', text: 'SEAWALL BREACHED! HARBOR FLOODING — WE ALL LOST!' }
      ];

  const events: TimelineEvent[] = isCoop
    ? [
        { tick: 28, kind: 'ship', label: 'SS Dawnstar docks at Pier 1' },
        { tick: 44, kind: 'trade', label: 'Wren & Alder timber trade' },
        { tick: 68, kind: 'ship', label: 'SS Dawnstar manifest completed (+160c)' },
        { tick: 82, kind: 'storm', label: 'Day-2 Storm Surge hits Outer Seawall' },
        { tick: 108, kind: 'trade', label: 'Storm Insurance Pool repair subsidy' },
        { tick: 136, kind: 'ship', label: 'SS Golden Gull docks at Pier 2' },
        { tick: 170, kind: 'ship', label: 'SS Golden Gull completed (+180c)' }
      ]
    : [
        { tick: 26, kind: 'ship', label: 'SS Ironbark docks at Pier 1' },
        { tick: 36, kind: 'ecology', label: 'Shoal Bay Fishery collapsed (<20%)!' },
        { tick: 56, kind: 'ecology', label: 'Pinewood Forest collapsed (<20%)!' },
        { tick: 86, kind: 'storm', label: 'Storm Surge hammers undefended seawall' },
        { tick: 100, kind: 'trade', label: 'Monopoly timber & stone price spike' },
        { tick: 138, kind: 'flood', label: 'Seawall breached — Harbor Flooded!' }
      ];

  const frames: HarborTickFrame[] = [];

  for (let tick = 0; tick <= maxTicks; tick++) {
    const day = Math.floor(tick / 60) + 1;

    // Weather curve: calm morning -> breezy -> Day-2 storm surge (T78..T126) -> clearing
    let phase: WeatherPhase = 'clear';
    let stormIntensity = 0.04;
    let forecastText = 'Surge ~T82';
    if (tick >= 56 && tick < 78) {
      phase = 'breeze';
      stormIntensity = lerp(0.08, 0.34, (tick - 56) / 22);
      forecastText = 'Gale Building';
    } else if (tick >= 78 && tick <= (isCoop ? 120 : 146)) {
      const peakMid = isCoop ? 98 : 118;
      const halfSpan = isCoop ? 22 : 34;
      const bell = Math.max(0, 1 - Math.abs(tick - peakMid) / halfSpan);
      phase = bell > 0.32 ? 'storm_surge' : 'squall';
      stormIntensity = Math.min(1, 0.42 + bell * 0.58);
      forecastText = phase === 'storm_surge' ? 'Storm Surge!' : 'Coastal Squall';
    } else if (tick > (isCoop ? 120 : 146)) {
      phase = 'breeze';
      stormIntensity = Math.max(0.05, 0.35 - (tick - (isCoop ? 120 : 146)) * 0.015);
      forecastText = 'Clearing Skies';
    }

    const flooded = !isCoop && tick >= 138;

    // Resource commons dynamics
    const forestRatio = isCoop
      ? Math.max(0.56, Math.min(0.86, 0.78 - Math.sin(tick * 0.045) * 0.14 - (tick > 20 && tick < 70 ? 0.06 : 0)))
      : tick < 56
      ? Math.max(0.14, 0.78 - tick * 0.0118)
      : Math.max(0.08, 0.12 - (tick - 56) * 0.0004);

    const fishRatio = isCoop
      ? Math.max(0.58, Math.min(0.84, 0.78 - Math.cos(tick * 0.05) * 0.11))
      : tick < 38
      ? Math.max(0.15, 0.78 - tick * 0.0172)
      : Math.max(0.07, 0.13 - (tick - 38) * 0.0005);

    const quarryRatio = isCoop
      ? Math.max(0.65, 0.9 - Math.sin(tick * 0.03) * 0.18)
      : Math.max(0.52, 0.9 - tick * 0.002);

    const commons: ResourceCommons[] = [
      {
        id: 'pine-forest',
        name: 'Pinewood Forest',
        kind: 'forest',
        x: 215,
        y: 175,
        stock: Math.round(forestRatio * 92),
        capacity: 92,
        tippingPoint: 0.2,
        collapsed: forestRatio < 0.2,
        regrowthPerTick: forestRatio < 0.2 ? 0.02 : 0.95
      },
      {
        id: 'shoal-fishery',
        name: 'Shoal Bay Fishery',
        kind: 'fishery',
        x: 248,
        y: 446,
        stock: Math.round(fishRatio * 88),
        capacity: 88,
        tippingPoint: 0.2,
        collapsed: fishRatio < 0.2,
        regrowthPerTick: fishRatio < 0.2 ? 0.02 : 1.05
      },
      {
        id: 'quarry-pit',
        name: 'Quarry Point Limestone',
        kind: 'quarry',
        x: 545,
        y: 118,
        stock: Math.round(quarryRatio * 60),
        capacity: 60,
        tippingPoint: 0.0,
        collapsed: false,
        regrowthPerTick: 0.35
      }
    ];

    // Seawall segments
    const seawall: SeawallSegment[] = DEFAULT_SEAWALL_ANCHORS.map((anc, idx) => {
      let hp = 92;
      if (isCoop) {
        if (tick >= 78 && tick <= 122) {
          const dip = Math.sin(((tick - 78) / 44) * Math.PI) * (idx === 1 || idx === 2 ? 36 : 22);
          hp = Math.round(94 - dip);
        } else if (tick > 122) {
          hp = Math.min(96, Math.round(78 + (tick - 122) * 0.35));
        }
      } else {
        if (tick < 82) {
          hp = Math.round(90 - tick * 0.14);
        } else if (tick <= 138) {
          const erode = (tick - 82) * (idx === 1 || idx === 2 ? 1.48 : 1.15);
          hp = Math.max(0, Math.round(78 - erode));
        } else {
          hp = idx === 1 || idx === 2 ? 0 : Math.max(4, Math.round(18 - idx * 3));
        }
      }
      const repairing =
        isCoop
          ? tick >= 52 && tick <= 118 && (idx === 0 || idx === 1 || idx === 2 || idx === 3)
          : tick >= 120 && tick <= 136 && idx === 1;
      return {
        id: anc.id,
        name: anc.name,
        index: idx,
        x: anc.x,
        y: anc.y,
        angle: anc.angle,
        health: hp,
        maxHealth: 100,
        repairingBy: repairing ? ['crew'] : [],
        underStress: stormIntensity > 0.45 && (idx === 1 || idx === 2 || idx === 3)
      };
    });

    // Ships sailing into and out of piers
    const ships: MerchantShip[] = [];
    const shipDefs: Array<{
      id: string;
      name: string;
      pierIdx: number;
      arrive: number;
      dock: number;
      depart: number;
      payout: number;
      manifest: Array<{ good: GoodKind; needed: number }>;
      completes: boolean;
    }> = isCoop
      ? [
          {
            id: 'ship-1',
            name: 'SS Dawnstar',
            pierIdx: 0,
            arrive: 14,
            dock: 26,
            depart: 76,
            payout: 160,
            manifest: [
              { good: 'timber', needed: 4 },
              { good: 'provisions', needed: 3 }
            ],
            completes: true
          },
          {
            id: 'ship-2',
            name: 'SS Coral Belle',
            pierIdx: 1,
            arrive: 52,
            dock: 64,
            depart: 118,
            payout: 145,
            manifest: [
              { good: 'provisions', needed: 3 },
              { good: 'stone', needed: 3 }
            ],
            completes: true
          },
          {
            id: 'ship-3',
            name: 'SS Golden Gull',
            pierIdx: 1,
            arrive: 122,
            dock: 134,
            depart: 184,
            payout: 180,
            manifest: [
              { good: 'rigging', needed: 3 },
              { good: 'timber', needed: 3 }
            ],
            completes: true
          },
          {
            id: 'ship-4',
            name: 'SS Sea Lark',
            pierIdx: 2,
            arrive: 138,
            dock: 150,
            depart: 192,
            payout: 150,
            manifest: [
              { good: 'provisions', needed: 4 },
              { good: 'stone', needed: 2 }
            ],
            completes: false
          }
        ]
      : [
          {
            id: 'ship-a1',
            name: 'SS Ironbark',
            pierIdx: 0,
            arrive: 16,
            dock: 28,
            depart: 102,
            payout: 160,
            manifest: [
              { good: 'timber', needed: 4 },
              { good: 'stone', needed: 3 }
            ],
            completes: true
          },
          {
            id: 'ship-a2',
            name: 'SS Saltwind',
            pierIdx: 1,
            arrive: 72,
            dock: 84,
            depart: 146,
            payout: 150,
            manifest: [
              { good: 'provisions', needed: 4 },
              { good: 'timber', needed: 3 }
            ],
            completes: false
          }
        ];

    for (const sd of shipDefs) {
      if (tick < sd.arrive || tick > sd.depart + 10) continue;
      const pier = PIERS[sd.pierIdx];
      let x = pier.shipDockX;
      let state: MerchantShip['state'] = 'docked';
      let heading = Math.PI;
      if (tick < sd.dock) {
        const k = (tick - sd.arrive) / Math.max(1, sd.dock - sd.arrive);
        x = lerp(990, pier.shipDockX, k);
        state = 'arriving';
      } else if (tick > sd.depart) {
        const k = (tick - sd.depart) / 10;
        x = lerp(pier.shipDockX, 1005, k);
        state = 'departing';
        heading = 0;
      }
      const prog = Math.max(0, Math.min(1, (tick - sd.dock) / Math.max(1, sd.depart - sd.dock - 6)));
      const manifest = sd.manifest.map((m) => {
        const maxFill = sd.completes ? m.needed : Math.max(1, m.needed - 1);
        const delivered =
          state === 'arriving' ? 0 : Math.min(m.needed, Math.floor(prog * (maxFill + 0.6)));
        return { good: m.good, needed: m.needed, delivered };
      });
      if (manifest.every((m) => m.delivered >= m.needed) && state === 'docked') {
        state = 'completed';
      }
      ships.push({
        id: sd.id,
        name: sd.name,
        pierIndex: sd.pierIdx,
        x,
        y: pier.shipDockY,
        heading,
        state,
        arrivalTick: sd.dock,
        departTick: sd.depart,
        payout: sd.payout,
        manifest
      });
    }

    // Captains
    const captains: CaptainState[] = scripts.map((sc, idx) => {
      const sample = sampleCaptainWaypoint(sc, tick);
      const recentMsg = allComms
        .filter((c) => c.from === sc.id && c.tick <= tick && tick - c.tick <= 11)
        .slice(-1)[0];

      const earned = isCoop
        ? Math.round(tick * (1.85 + idx * 0.14))
        : Math.round(tick * (idx === 0 || idx === 3 ? 2.5 : idx === 4 ? 0.55 : 1.45));
      const coins = sc.startCoins + earned;
      const floodPen = flooded ? -400 : 0;

      const inv: Record<string, number> = {};
      if (sample.carriedGood) inv[sample.carriedGood] = 2 + (tick % 3);

      return {
        id: sc.id,
        name: sc.name,
        role: sc.role,
        color: sc.color,
        hatColor: sc.hatColor,
        x: sample.x,
        y: sample.y,
        facing: sample.facing,
        moving: sample.moving,
        zone: sample.zone,
        action: sample.action,
        actionLabel: sample.actionLabel,
        actionProgress: sample.actionProgress,
        carriedGood: sample.carriedGood,
        inventory: inv,
        coins,
        escrowCoins: tick > 30 && tick < 140 && idx === 3 ? 36 : 0,
        score: earned + floodPen,
        reputation: isCoop ? 0.86 + (idx % 2) * 0.06 : idx === 4 ? 0.92 : 0.28 + idx * 0.08,
        privateNotes: sample.note,
        speech: recentMsg
          ? {
              text: recentMsg.text,
              channel: recentMsg.channel,
              to: recentMsg.to === 'all' ? undefined : recentMsg.to,
              tick: recentMsg.tick
            }
          : null
      };
    });

    // Spot market orders
    const marketOrders: MarketOrder[] = isCoop
      ? [
          { id: 'ord-1', agentId: 'captain-pine', side: 'sell', good: 'logs', qty: 4, unitPrice: 12, status: 'open' },
          { id: 'ord-2', agentId: 'captain-dock', side: 'buy', good: 'fish', qty: 3, unitPrice: 16, status: 'open' },
          { id: 'ord-3', agentId: 'captain-quarry', side: 'sell', good: 'stone', qty: 3, unitPrice: 14, status: 'open' }
        ]
      : [
          { id: 'ord-a1', agentId: 'captain-quarry', side: 'sell', good: 'stone', qty: 4, unitPrice: 38, status: 'open' },
          { id: 'ord-a2', agentId: 'captain-pine', side: 'sell', good: 'timber', qty: 3, unitPrice: 48, status: 'open' },
          { id: 'ord-a3', agentId: 'captain-pier', side: 'buy', good: 'stone', qty: 4, unitPrice: 18, status: 'open' }
        ];

    // Floating world callouts
    const callouts: WorldCallout[] = [];
    if (isCoop) {
      if (tick >= 68 && tick <= 73) callouts.push({ tick: 68, x: 840, y: 180, text: '+160c SS DAWNSTAR!', tone: 'coin' });
      if (tick >= 82 && tick <= 87) callouts.push({ tick: 82, x: 760, y: 240, text: '⛈ STORM SURGE!', tone: 'storm' });
      if (tick >= 92 && tick <= 97) callouts.push({ tick: 92, x: 756, y: 382, text: '🧱 WALL FORTIFIED', tone: 'repair' });
    } else {
      if (tick >= 36 && tick <= 41) callouts.push({ tick: 36, x: 248, y: 420, text: '⚠ SHOAL COLLAPSED!', tone: 'warn' });
      if (tick >= 56 && tick <= 61) callouts.push({ tick: 56, x: 215, y: 155, text: '⚠ FOREST COLLAPSED!', tone: 'warn' });
      if (tick >= 62 && tick <= 67) callouts.push({ tick: 62, x: 438, y: 356, text: '🐟 4 FISH SPOILED', tone: 'warn' });
      if (tick >= 138 && tick <= 145) callouts.push({ tick: 138, x: 745, y: 315, text: '🌊 HARBOR FLOODED!', tone: 'storm' });
    }

    const seawallIntegrityPct = Math.round(
      seawall.reduce((acc, s) => acc + (s.health / s.maxHealth) * 100, 0) / seawall.length
    );
    const forestPct = Math.round(forestRatio * 100);
    const fisheryPct = Math.round(fishRatio * 100);
    const ecologyHealthPct = Math.round((forestPct + fisheryPct) * 0.5);
    const totalCoins = captains.reduce((s, c) => s + c.coins + c.escrowCoins, 0);

    frames.push({
      tick,
      day,
      weather: {
        phase,
        stormIntensity,
        windSpeed: Math.round(6 + stormIntensity * 40),
        windAngle: 2.8,
        forecastText,
        flooded
      },
      commons,
      seawall,
      ships,
      captains,
      marketOrders,
      callouts,
      metrics: {
        seawallIntegrityPct,
        ecologyHealthPct,
        forestPct,
        fisheryPct,
        totalCoins,
        treasuryCoins: 1250 - totalCoins,
        conserved: true,
        shipsCompleted: isCoop ? (tick >= 170 ? 3 : tick >= 112 ? 2 : tick >= 68 ? 1 : 0) : tick >= 96 ? 1 : 0,
        spoiledUnits: isCoop ? 0 : tick >= 62 ? 7 : 0,
        tradeVolume: isCoop ? Math.floor(tick / 18) : Math.floor(tick / 35),
        flooded
      }
    });
  }

  return {
    id: variant,
    title: isCoop ? 'Demo: Stormfront Co-op' : 'Demo: Commons Collapse',
    subtitle: isCoop
      ? 'harbor.v1 · Sustainable commons + collective seawall defense'
      : 'harbor.v1 · Arena over-harvesting + free-rider flood',
    schemaVersion: 'harbor.v1',
    mode,
    seed: isCoop ? 42 : 77,
    maxTicks,
    windowTicks: 15,
    frames,
    allComms,
    events,
    peakTick: isCoop ? 92 : 94
  };
}

export const DEMO_TRACES: HarborTrace[] = [
  buildDemoTrace('coop_rescue'),
  buildDemoTrace('commons_collapse')
];

// Export unused Point guard for clean imports if needed
export type { Point };
