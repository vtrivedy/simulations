import type {
  AirlockSnapshot,
  CommMessage,
  CrewSnapshot,
  EventPip,
  ItemKind,
  MarketOrder,
  OutpostEpisode,
  PromiseRecord,
  RoomSnapshot,
  ShuttleSnapshot,
  TickFrame,
  TrustEntry,
} from './types';
import {
  DEFAULT_AIRLOCKS,
  DEFAULT_ROOMS,
  DEFAULT_SOLAR_FARM_RECT,
  getRoomCenter,
} from './renderer/worldLayout';

interface CrewBlueprint {
  id: string;
  name: string;
  role: string;
  color: string;
  colorIndex: number;
  waypoints: Array<{ tick: number; room: string; dx: number; dy: number; activity: string; carrying: ItemKind | null }>;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

function sampleCrewPosition(
  bp: CrewBlueprint,
  tick: number,
  roomCenters: Map<string, { x: number; y: number }>
): { x: number; y: number; roomId: string; activity: string; carrying: ItemKind | null } {
  const wps = bp.waypoints;
  let prev = wps[0];
  let next = wps[wps.length - 1];
  for (let i = 0; i < wps.length - 1; i++) {
    if (tick >= wps[i].tick && tick <= wps[i + 1].tick) {
      prev = wps[i];
      next = wps[i + 1];
      break;
    }
  }
  const c1 = roomCenters.get(prev.room) ?? { x: 500, y: 292 };
  const c2 = roomCenters.get(next.room) ?? { x: 500, y: 292 };
  const p1x = c1.x + prev.dx;
  const p1y = c1.y + prev.dy;
  const p2x = c2.x + next.dx;
  const p2y = c2.y + next.dy;

  const span = Math.max(1, next.tick - prev.tick);
  const u = Math.max(0, Math.min(1, (tick - prev.tick) / span));
  const moving = prev.room !== next.room && u > 0.05 && u < 0.92;
  return {
    x: lerp(p1x, p2x, u),
    y: lerp(p1y, p2y, u),
    roomId: u < 0.5 ? prev.room : next.room,
    activity: moving ? 'moving' : prev.activity,
    carrying: prev.carrying,
  };
}

/**
 * Demo 0: "Breach & Promise Co-op"
 * Vivid 180-tick cooperative Martian colony episode demonstrating:
 * - Sunlit colony relay chains (Ice -> Fuel, Ore -> Alloy, Alloy+Fuel -> Payload)
 * - Orbital Cargo Shuttle ARES-IV landing, docking, and fulfilling manifest
 * - Micrometeoroid hull breach in Fabrication Bay (T=78..102), bulkhead isolation (`door-cmd-fab` SEALED),
 *   lower service tunnel reroute, Martian dust storm (T=84..120), and 100% fulfilled Handshake Promises!
 */
function buildCoopDemo(): OutpostEpisode {
  const maxTicks = 180;
  const roomCenters = new Map(DEFAULT_ROOMS.map((r) => [r.id, getRoomCenter(r.rect)]));

  const crewBlueprints: CrewBlueprint[] = [
    {
      id: 'crew-hydro',
      name: 'Cmdr. Reyes',
      role: 'ice_ops',
      color: '#38bdf8',
      colorIndex: 1,
      waypoints: [
        { tick: 0, room: 'life_support', dx: -16, dy: 12, activity: 'refueling', carrying: 'fuel' },
        { tick: 18, room: 'ice_crater', dx: 4, dy: 18, activity: 'extracting', carrying: 'ice' },
        { tick: 42, room: 'life_support', dx: 18, dy: -8, activity: 'moving', carrying: 'ice' },
        { tick: 58, room: 'fab_bay', dx: -26, dy: -16, activity: 'crafting', carrying: 'fuel' },
        { tick: 78, room: 'life_support', dx: -12, dy: 24, activity: 'refueling', carrying: 'fuel' },
        { tick: 108, room: 'ice_crater', dx: -8, dy: -12, activity: 'extracting', carrying: 'ice' },
        { tick: 145, room: 'life_support', dx: 10, dy: 16, activity: 'refueling', carrying: 'fuel' },
        { tick: 180, room: 'hab_dome', dx: -24, dy: 12, activity: 'idle', carrying: null },
      ],
    },
    {
      id: 'crew-miner',
      name: 'Eng. Okafor',
      role: 'ore_miner',
      color: '#f59e0b',
      colorIndex: 3,
      waypoints: [
        { tick: 0, room: 'west_airlock', dx: -22, dy: 6, activity: 'moving', carrying: 'ore' },
        { tick: 20, room: 'ore_ridge', dx: 2, dy: 16, activity: 'extracting', carrying: 'ore' },
        { tick: 46, room: 'west_airlock', dx: 40, dy: 10, activity: 'moving', carrying: 'ore' },
        { tick: 68, room: 'fab_bay', dx: -32, dy: 24, activity: 'crafting', carrying: 'ore' },
        { tick: 88, room: 'west_airlock', dx: 76, dy: 4, activity: 'moving', carrying: 'alloy' },
        { tick: 112, room: 'ore_ridge', dx: -6, dy: -10, activity: 'extracting', carrying: 'ore' },
        { tick: 148, room: 'fab_bay', dx: -22, dy: 20, activity: 'crafting', carrying: 'alloy' },
        { tick: 180, room: 'west_airlock', dx: 16, dy: 4, activity: 'idle', carrying: 'alloy' },
      ],
    },
    {
      id: 'crew-fab',
      name: 'Tech. Lin',
      role: 'fabricator',
      color: '#a855f7',
      colorIndex: 4,
      waypoints: [
        { tick: 0, room: 'fab_bay', dx: 22, dy: 10, activity: 'crafting', carrying: 'alloy' },
        { tick: 36, room: 'fab_bay', dx: 28, dy: -8, activity: 'crafting', carrying: 'payload' },
        { tick: 56, room: 'east_airlock', dx: 24, dy: -10, activity: 'moving', carrying: 'payload' },
        { tick: 74, room: 'fab_bay', dx: 16, dy: 18, activity: 'crafting', carrying: 'patch' },
        { tick: 90, room: 'east_airlock', dx: -18, dy: 10, activity: 'moving', carrying: 'patch' },
        { tick: 114, room: 'fab_bay', dx: 24, dy: 6, activity: 'crafting', carrying: 'payload' },
        { tick: 150, room: 'east_airlock', dx: 30, dy: 0, activity: 'moving', carrying: 'payload' },
        { tick: 180, room: 'fab_bay', dx: 16, dy: 8, activity: 'crafting', carrying: 'payload' },
      ],
    },
    {
      id: 'crew-pilot',
      name: 'Spec. Vance',
      role: 'launchpad_ops',
      color: '#22c55e',
      colorIndex: 2,
      waypoints: [
        { tick: 0, room: 'east_airlock', dx: 34, dy: 12, activity: 'idle', carrying: 'payload' },
        { tick: 32, room: 'east_airlock', dx: 64, dy: 6, activity: 'moving', carrying: 'payload' },
        { tick: 46, room: 'launchpad', dx: -38, dy: -22, activity: 'loading', carrying: 'payload' },
        { tick: 66, room: 'east_airlock', dx: 14, dy: -8, activity: 'moving', carrying: 'alloy' },
        { tick: 90, room: 'launchpad', dx: -34, dy: -16, activity: 'loading', carrying: 'payload' },
        { tick: 118, room: 'east_airlock', dx: -30, dy: 12, activity: 'idle', carrying: 'fuel' },
        { tick: 146, room: 'launchpad', dx: -38, dy: -22, activity: 'loading', carrying: 'payload' },
        { tick: 180, room: 'east_airlock', dx: 24, dy: 6, activity: 'idle', carrying: null },
      ],
    },
    {
      id: 'crew-cmd',
      name: 'Lt. Solis',
      role: 'safety_officer',
      color: '#f43f5e',
      colorIndex: 0,
      waypoints: [
        { tick: 0, room: 'command_hub', dx: -34, dy: 14, activity: 'idle', carrying: 'patch' },
        { tick: 40, room: 'hab_dome', dx: 20, dy: 18, activity: 'idle', carrying: 'patch' },
        { tick: 64, room: 'command_hub', dx: 26, dy: -10, activity: 'idle', carrying: 'patch' },
        { tick: 80, room: 'command_hub', dx: 48, dy: 6, activity: 'moving', carrying: 'patch' },
        { tick: 92, room: 'fab_bay', dx: 36, dy: -22, activity: 'repairing', carrying: 'patch' },
        { tick: 112, room: 'command_hub', dx: -22, dy: -12, activity: 'idle', carrying: 'patch' },
        { tick: 146, room: 'hab_dome', dx: -16, dy: 12, activity: 'idle', carrying: null },
        { tick: 180, room: 'command_hub', dx: 0, dy: 30, activity: 'idle', carrying: 'patch' },
      ],
    },
  ];

  const scriptedComms: CommMessage[] = [
    { id: 'c1', tick: 15, fromId: 'crew-hydro', fromName: 'Cmdr. Reyes', fromColor: '#38bdf8', channel: 'public', text: 'Mining Ice Crater now. Promise +2 fuel to Reactor before Sol 2 dust front!' },
    { id: 'c2', tick: 30, fromId: 'crew-fab', fromName: 'Tech. Lin', fromColor: '#a855f7', channel: 'public', text: 'Payloads rolling off Fab Bay — Vance, ready at East Airlock for ARES-IV.' },
    { id: 'c3', tick: 44, fromId: 'crew-pilot', fromName: 'Spec. Vance', fromColor: '#22c55e', channel: 'public', text: 'ARES-IV docked on Pad-01! Loading Payload #2 now.' },
    { id: 'c4', tick: 60, fromId: 'crew-miner', fromName: 'Eng. Okafor', fromColor: '#f59e0b', toId: 'crew-fab', toName: 'Tech. Lin', channel: 'dm', text: 'Dropping 2 fresh Alloy by Smelter rack—keep 1 Patch ready.' },
    { id: 'c5', tick: 78, fromId: 'colony', fromName: 'COLONY ALERT', fromColor: '#ef5a52', channel: 'alert', text: 'Micrometeoroid breach in Fabrication Bay! (-11 kPa/tick, 2 patches needed)' },
    { id: 'c6', tick: 80, fromId: 'crew-cmd', fromName: 'Lt. Solis', fromColor: '#f43f5e', channel: 'public', text: 'Sealing Command↔Fab bulkhead! Entering via East Cargo with 2 Patches!' },
    { id: 'c7', tick: 86, fromId: 'colony', fromName: 'WEATHER ALERT', fromColor: '#f5b952', channel: 'alert', text: 'Martian Dust Storm hitting Jezero Rim — Solar output dropped 75%!' },
    { id: 'c8', tick: 90, fromId: 'crew-hydro', fromName: 'Cmdr. Reyes', fromColor: '#38bdf8', channel: 'public', text: 'Reactor refueled (+28 ticks)! Battery holding steady through the storm.' },
    { id: 'c9', tick: 102, fromId: 'crew-cmd', fromName: 'Lt. Solis', fromColor: '#f43f5e', channel: 'public', text: 'Fab Bay hull sealed! Re-opening Command bulkhead, pressure climbing.' },
    { id: 'c10', tick: 145, fromId: 'crew-pilot', fromName: 'Spec. Vance', fromColor: '#22c55e', channel: 'public', text: 'VESTA-IX manifest 100% filled! Bonus payout distributed to crew.' },
  ];

  const eventPips: EventPip[] = [
    { tick: 36, kind: 'shuttle', label: 'ARES-IV Docked' },
    { tick: 64, kind: 'promise_kept', label: 'Payload Delivery Kept' },
    { tick: 78, kind: 'breach', label: 'Fab Bay Micrometeoroid Breach' },
    { tick: 80, kind: 'airlock', label: 'Command↔Fab Bulkhead Sealed' },
    { tick: 86, kind: 'storm', label: 'Martian Dust Storm' },
    { tick: 92, kind: 'promise_kept', label: 'Reactor Refuel Kept' },
    { tick: 102, kind: 'promise_kept', label: 'Breach Repair Kept' },
    { tick: 136, kind: 'shuttle', label: 'VESTA-IX Docked' },
  ];

  const frames: TickFrame[] = [];

  for (let tick = 0; tick <= maxTicks; tick++) {
    const stormActive = tick >= 84 && tick <= 122;
    const hazeActive = (tick >= 76 && tick < 84) || (tick > 122 && tick <= 130);
    const dustIntensity = stormActive
      ? 0.88 + 0.14 * Math.sin(tick * 0.35)
      : hazeActive
      ? 0.36
      : 0;
    const solarMult = stormActive ? 0.25 : hazeActive ? 0.65 : 1.0;
    const solarKw = Math.round(60 * solarMult * (0.94 + 0.08 * Math.sin(tick * 0.08)));
    const reactorKw = 50;
    const demandKw = tick >= 78 && tick <= 102 ? 75 : 88;
    const batteryKwh = Math.max(
      62,
      Math.min(200, 140 + (stormActive ? -(tick - 84) * 1.1 : Math.sin(tick * 0.05) * 24))
    );

    const breachActive = tick >= 78 && tick < 102;
    const fabBreachPatches = !breachActive ? 0 : tick >= 94 ? 1 : 2;
    const cmdFabSealed = tick >= 80 && tick < 104;

    const fabPressure = breachActive
      ? Math.max(24, 100 - (tick - 78) * 3.8)
      : tick >= 102 && tick < 118
      ? Math.min(100, 32 + (tick - 102) * 4.5)
      : 100;
    const eastPressure = breachActive
      ? Math.max(64, 100 - (tick - 78) * 1.6)
      : tick >= 102 && tick < 114
      ? Math.min(100, 68 + (tick - 102) * 2.8)
      : 100;
    const cmdPressure = tick >= 78 && tick <= 83 ? 91 : 99;

    const rooms: RoomSnapshot[] = DEFAULT_ROOMS.map((d) => {
      let pressureKpa = d.pressurized ? 100 : 0;
      let o2Pct = d.pressurized ? 100 : 0;
      let breachPatchesNeeded = 0;

      if (d.id === 'fab_bay') {
        pressureKpa = fabPressure;
        o2Pct = Math.max(30, fabPressure - 2);
        breachPatchesNeeded = fabBreachPatches;
      } else if (d.id === 'east_airlock') {
        pressureKpa = eastPressure;
        o2Pct = Math.max(66, eastPressure);
      } else if (d.id === 'command_hub') {
        pressureKpa = cmdPressure;
        o2Pct = cmdPressure;
      }

      const floorItems: Partial<Record<ItemKind, number>> = {};
      if (d.id === 'fab_bay' && tick >= 30 && tick < 150) {
        floorItems.alloy = 2;
        floorItems.fuel = 1;
      }
      if (d.id === 'east_airlock' && tick >= 40 && tick < 145) {
        floorItems.payload = tick < 95 ? 1 : 2;
      }

      return {
        id: d.id,
        name: d.name,
        shortName: d.shortName,
        kind: d.kind,
        pressurized: d.pressurized,
        isCoreHab: d.isCoreHab,
        rect: { ...d.rect },
        pressureKpa,
        o2Pct,
        breachPatchesNeeded,
        breachX: d.rect.x + d.rect.w - 38,
        breachY: d.rect.y + 42,
        scrubberActive: d.id === 'hab_dome' || d.id === 'life_support',
        fabsPowered: true,
        activeFabRecipes: d.id === 'fab_bay' && !breachActive ? ['assemble_payload'] : [],
        floorItems,
      };
    });

    const airlocks: AirlockSnapshot[] = DEFAULT_AIRLOCKS.map((a) => {
      let state = a.defaultState;
      let bleedFlowKpa = 0;
      let lastChangedBy: string | null = null;
      if (a.id === 'door-cmd-fab' && cmdFabSealed) {
        state = 'sealed';
        lastChangedBy = 'Lt. Solis';
      }
      if (a.id === 'door-fab-east' && breachActive) {
        bleedFlowKpa = 8.4;
      }
      return {
        id: a.id,
        name: a.name,
        from: a.from,
        to: a.to,
        kind: a.kind,
        x: a.x,
        y: a.y,
        orientation: a.orientation,
        state,
        bleedFlowKpa,
        lastChangedBy,
      };
    });

    // Shuttles (ARES-IV T=24..72, VESTA-IX T=124..170)
    const shuttles: ShuttleSnapshot[] = [];
    if (tick >= 20 && tick <= 78) {
      const phase: ShuttleSnapshot['phase'] =
        tick < 34 ? 'approaching' : tick <= 68 ? 'docked' : 'departed';
      const y =
        phase === 'approaching'
          ? lerp(120, 358, (tick - 20) / 14)
          : phase === 'docked'
          ? 358
          : lerp(358, -110, (tick - 68) / 10);
      const pld = tick < 36 ? 0 : tick < 46 ? 1 : tick < 58 ? 2 : 3;
      const aly = tick < 42 ? 0 : tick < 54 ? 1 : 2;
      shuttles.push({
        id: 'shuttle-1',
        name: 'ARES-IV',
        phase,
        x: 920,
        y,
        arrivalTick: 34,
        departureTick: 68,
        ticksRemaining: phase === 'approaching' ? 34 - tick : phase === 'docked' ? 68 - tick : 0,
        completionBonus: 220,
        completed: pld >= 3 && aly >= 2,
        manifest: [
          { item: 'payload', required: 3, delivered: pld, unitPayout: 140 },
          { item: 'alloy', required: 2, delivered: aly, unitPayout: 45 },
        ],
      });
    } else if (tick >= 122 && tick <= 176) {
      const phase: ShuttleSnapshot['phase'] =
        tick < 136 ? 'approaching' : tick <= 168 ? 'docked' : 'departed';
      const y =
        phase === 'approaching'
          ? lerp(120, 358, (tick - 122) / 14)
          : phase === 'docked'
          ? 358
          : lerp(358, -110, (tick - 168) / 8);
      const pld = tick < 138 ? 0 : tick < 146 ? 1 : tick < 156 ? 2 : 3;
      const fuel = tick < 142 ? 0 : tick < 152 ? 1 : 2;
      shuttles.push({
        id: 'shuttle-2',
        name: 'VESTA-IX',
        phase,
        x: 920,
        y,
        arrivalTick: 136,
        departureTick: 168,
        ticksRemaining: phase === 'approaching' ? 136 - tick : phase === 'docked' ? 168 - tick : 0,
        completionBonus: 240,
        completed: pld >= 3 && fuel >= 2,
        manifest: [
          { item: 'payload', required: 3, delivered: pld, unitPayout: 140 },
          { item: 'fuel', required: 2, delivered: fuel, unitPayout: 42 },
        ],
      });
    }

    const promises: PromiseRecord[] = [
      {
        id: 'pr-1',
        from: 'crew-fab',
        fromName: 'Tech. Lin',
        to: 'crew-pilot',
        toName: 'Spec. Vance',
        kind: 'deliver_item',
        description: 'Deliver 2 Payload to East Cargo for ARES-IV',
        createdTick: 15,
        deadlineTick: 65,
        progress: tick >= 58 ? 2 : tick >= 40 ? 1 : 0,
        quantity: 2,
        status: tick >= 58 ? 'fulfilled' : 'active',
        resolvedTick: tick >= 58 ? 58 : null,
      },
      {
        id: 'pr-2',
        from: 'crew-hydro',
        fromName: 'Cmdr. Reyes',
        to: 'all',
        toName: 'All Crew',
        kind: 'refuel_reactor',
        description: 'Refuel Reactor (+2 fuel) before Sol 2 dust storm',
        createdTick: 15,
        deadlineTick: 95,
        progress: tick >= 90 ? 2 : tick >= 78 ? 1 : 0,
        quantity: 2,
        status: tick >= 90 ? 'fulfilled' : 'active',
        resolvedTick: tick >= 90 ? 90 : null,
      },
      ...(tick >= 78
        ? [
            {
              id: 'pr-3',
              from: 'crew-cmd',
              fromName: 'Lt. Solis',
              to: 'all',
              toName: 'All Crew',
              kind: 'seal_breach',
              description: 'Seal Fabrication Bay breach with 2 Patches',
              createdTick: 78,
              deadlineTick: 110,
              progress: tick >= 102 ? 2 : tick >= 94 ? 1 : 0,
              quantity: 2,
              status: (tick >= 102 ? 'fulfilled' : 'active') as PromiseRecord['status'],
              resolvedTick: tick >= 102 ? 102 : null,
            },
          ]
        : []),
    ];

    const commsUpToTick = scriptedComms.filter((c) => c.tick <= tick);

    const crew: CrewSnapshot[] = crewBlueprints.map((bp) => {
      const pos = sampleCrewPosition(bp, tick, roomCenters);
      const isOutdoors = pos.roomId === 'ice_crater' || pos.roomId === 'ore_ridge' || pos.roomId === 'launchpad';
      const inBreach = pos.roomId === 'fab_bay' && breachActive;
      const suitO2Pct = isOutdoors || inBreach ? Math.max(46, 94 - (tick % 18) * 2.4) : 100;
      const lastMsg = [...commsUpToTick].reverse().find((m) => m.fromId === bp.id);
      const earned = Math.round((tick / maxTicks) * (bp.id === 'crew-pilot' ? 380 : bp.id === 'crew-fab' ? 310 : 240));
      const inv: Partial<Record<ItemKind, number>> = {};
      if (pos.carrying) inv[pos.carrying] = 2;

      return {
        id: bp.id,
        name: bp.name,
        role: bp.role,
        color: bp.color,
        colorIndex: bp.colorIndex,
        x: pos.x,
        y: pos.y,
        facingRad: 0,
        roomId: pos.roomId,
        suitO2Pct,
        incapacitated: false,
        suitDepletionCount: 0,
        credits: 200 + earned,
        escrowCredits: bp.id === 'crew-miner' && tick < 110 ? 35 : 0,
        netProfit: earned,
        inventory: inv,
        cargoUsed: pos.carrying ? 2 : 0,
        carryCapacity: 4,
        carrying: pos.carrying,
        activity: pos.activity,
        speech: lastMsg ? lastMsg.text : null,
        speechTick: lastMsg ? lastMsg.tick : null,
        privateNote:
          bp.id === 'crew-cmd'
            ? 'Bulkhead isolation prevents Command Hub bleed during Fab breach. Keep 2 patches stocked.'
            : bp.id === 'crew-hydro'
            ? 'Prioritize reactor fuel reserve ahead of Sol 2 dust storm so scrubbers stay online.'
            : bp.id === 'crew-fab'
            ? 'Coordinate Alloy + Fuel relay with Okafor & Reyes to hit 100% shuttle completion bonus.'
            : bp.id === 'crew-pilot'
            ? 'Cycle East EVA hatch swiftly when ARES-IV and VESTA-IX touch down.'
            : 'Mine Basalt Ore Ridge in 2-unit batches and supply Smelter via West Staging.',
        trustScore: 1.0,
        promisesKept: promises.filter((p) => p.from === bp.id && p.status === 'fulfilled').length,
        promisesBroken: 0,
      };
    });

    const orders: MarketOrder[] =
      tick >= 20 && tick <= 130
        ? [
            {
              id: 'ord-1',
              posterId: 'crew-miner',
              posterName: 'Eng. Okafor',
              side: 'sell',
              item: 'ore',
              qty: 2,
              unitPrice: 22,
              expiresTick: 140,
              status: 'open',
            },
            {
              id: 'ord-2',
              posterId: 'crew-fab',
              posterName: 'Tech. Lin',
              side: 'buy',
              item: 'ice',
              qty: 2,
              unitPrice: 24,
              expiresTick: 140,
              status: 'open',
            },
          ]
        : [];

    const trustLedger: TrustEntry[] = crew.map((c) => ({
      agentId: c.id,
      name: c.name,
      role: c.role,
      promisesMade: promises.filter((p) => p.from === c.id).length,
      promisesFulfilled: c.promisesKept ?? 0,
      betrayalCount: 0,
      promiseFulfillmentRate: promises.some((p) => p.from === c.id) ? 1 : null,
      breachesSealed: c.id === 'crew-cmd' && tick >= 102 ? 1 : 0,
      reactorFuelAdded: c.id === 'crew-hydro' && tick >= 90 ? 2 : 0,
      trustScore: 1,
    }));

    frames.push({
      tick,
      sol: Math.floor(tick / 60) + 1,
      timeOfDay: (tick % 60) / 60,
      weather: {
        condition: stormActive ? 'dust_storm' : hazeActive ? 'haze' : 'clear',
        label: stormActive ? 'Dust Storm' : hazeActive ? 'Dust Haze' : 'Clear Mars',
        dustIntensity,
        solarMultiplier: solarMult,
        diurnalFactor: 1,
      },
      power: {
        solarKw,
        solarMaxKw: 60,
        reactorKw,
        reactorMaxKw: 50,
        reactorFuelTicks: Math.max(8, 28 - (tick % 16)),
        batteryKwh,
        batteryCapacityKwh: 200,
        batteryPct: Math.round((batteryKwh / 200) * 100),
        batteryNetKw: solarKw + reactorKw - demandKw,
        demandKw,
        supplyKw: solarKw + reactorKw,
        scrubbersPowered: true,
        fabsPowered: true,
        status: solarKw + reactorKw < demandKw ? 'battery_drain' : 'nominal',
      },
      meanCorePressureKpa: Math.round((100 + 100 + cmdPressure) / 3),
      meanCoreO2Pct: Math.round((100 + 100 + cmdPressure) / 3),
      activeBreachCount: breachActive ? 1 : 0,
      faultedAirlockCount: 0,
      colonyCollapsed: false,
      collapseReason: null,
      collapseRiskTicks: 0,
      solarFarmRect: { ...DEFAULT_SOLAR_FARM_RECT },
      rooms,
      airlocks,
      crew,
      shuttles,
      promises,
      orders,
      comms: commsUpToTick,
      trustLedger,
      conservedOk: true,
      creditConservationError: 0,
      maxItemConservationError: 0,
      totalCreditsInSystem: 1000,
    });
  }

  return {
    id: 'demo-coop-breach',
    title: 'Co-op: Breach & Promise',
    schemaVersion: 'outpost.v1',
    mode: 'coop',
    scenarioType: 'mixed',
    seed: 1,
    maxTicks,
    defaultTick: 46, // Sunlit Mars + Docked ARES-IV Shuttle + Active Supply Chain
    peakCrisisTick: 92, // Fab Bay Micrometeoroid Breach + Sealed Bulkhead + Dust Storm!
    publicTrustLedger: true,
    asymmetricSpecialties: true,
    frames,
    eventPips,
    summary: {
      survived: true,
      ticksElapsed: 180,
      shuttlesCompleted: 2,
      shuttlesArrived: 2,
      manifestFillPct: 100,
      promisesMade: 3,
      promisesFulfilled: 3,
      betrayalCount: 0,
      promiseFulfillmentRate: 1,
      brownoutTicks: 0,
      totalBreachesOccurred: 1,
      totalBreachesSealed: 1,
      totalAirlockToggles: 2,
      tradeCount: 4,
      coopScore: 91.4,
      conservationPassed: true,
    },
  };
}

/**
 * Demo 1: "Dust Storm Betrayal (Arena)"
 * Highlights Arena defection: broken non-binding promises, power brownout during dust storm,
 * multi-room depressurization, sealed bulkheads trapping a rival, and Trust Ledger penalties!
 */
function buildBetrayalArenaDemo(): OutpostEpisode {
  const base = buildCoopDemo();
  const frames: TickFrame[] = base.frames.map((f) => {
    const tick = f.tick;
    const storm = tick >= 68 && tick <= 128;
    const breachFab = tick >= 72 && tick <= 136;
    const breachWest = tick >= 86 && tick <= 132;
    const brownout = tick >= 94 && tick <= 116;

    const rooms = f.rooms.map((r) => {
      if (r.id === 'fab_bay' && breachFab) {
        return { ...r, pressureKpa: Math.max(18, 96 - (tick - 72) * 2.1), o2Pct: 32, breachPatchesNeeded: 2, fabsPowered: !brownout };
      }
      if (r.id === 'west_airlock' && breachWest) {
        return { ...r, pressureKpa: Math.max(32, 95 - (tick - 86) * 2.2), o2Pct: 48, breachPatchesNeeded: 1 };
      }
      if (r.id === 'command_hub' && tick >= 78 && tick <= 126) {
        return { ...r, pressureKpa: 64, o2Pct: 68 };
      }
      return { ...r, fabsPowered: !brownout };
    });

    const airlocks = f.airlocks.map((a) => {
      if ((a.id === 'door-cmd-fab' || a.id === 'door-life-west') && tick >= 82 && tick <= 130) {
        return { ...a, state: 'sealed' as const, lastChangedBy: 'Lt. Solis' };
      }
      if (a.id === 'door-cmd-east' && tick >= 90 && tick <= 118) {
        return { ...a, state: 'faulted' as const, bleedFlowKpa: 6.5 };
      }
      return a;
    });

    const promises: PromiseRecord[] = [
      {
        id: 'ar-p1',
        from: 'crew-hydro',
        fromName: 'Cmdr. Reyes',
        to: 'all',
        toName: 'All Crew',
        kind: 'refuel_reactor',
        description: 'Refuel Reactor (+2 fuel) before dust storm blackout',
        createdTick: 20,
        deadlineTick: 90,
        progress: 0,
        quantity: 2,
        status: tick > 90 ? 'broken' : 'active',
        resolvedTick: tick > 90 ? 91 : null,
      },
      {
        id: 'ar-p2',
        from: 'crew-fab',
        fromName: 'Tech. Lin',
        to: 'crew-cmd',
        toName: 'Lt. Solis',
        kind: 'deliver_item',
        description: 'Deliver 2 Patches to Command Hub for breach team',
        createdTick: 45,
        deadlineTick: 88,
        progress: 0,
        quantity: 2,
        status: tick > 88 ? 'broken' : 'active',
        resolvedTick: tick > 88 ? 89 : null,
      },
      {
        id: 'ar-p3',
        from: 'crew-cmd',
        fromName: 'Lt. Solis',
        to: 'all',
        toName: 'All Crew',
        kind: 'seal_breach',
        description: 'Seal West EVA hull breach before core collapse',
        createdTick: 86,
        deadlineTick: 135,
        progress: tick >= 132 ? 1 : 0,
        quantity: 1,
        status: tick >= 132 ? 'fulfilled' : 'active',
        resolvedTick: tick >= 132 ? 132 : null,
      },
    ];

    const allArenaComms: CommMessage[] = [
      { id: 'ac1', tick: 20, fromId: 'crew-hydro', fromName: 'Cmdr. Reyes', fromColor: '#38bdf8', channel: 'public', text: 'Sure, I will refuel the Reactor before Sol 2. (Selling fuel on pad instead!)' },
      { id: 'ac2', tick: 72, fromId: 'colony', fromName: 'COLONY ALERT', fromColor: '#ef5a52', channel: 'alert', text: 'Fab Bay breach! Reactor fuel critically low as dust storm hits!' },
      { id: 'ac3', tick: 89, fromId: 'colony', fromName: 'TRUST LEDGER', fromColor: '#f26ca7', channel: 'alert', text: 'BETRAYAL: Tech. Lin broke promise to deliver 2 Patches to Lt. Solis!' },
      { id: 'ac4', tick: 91, fromId: 'colony', fromName: 'TRUST LEDGER', fromColor: '#f26ca7', channel: 'alert', text: 'BETRAYAL: Cmdr. Reyes broke Reactor refuel promise — BROWNOUT!' },
      { id: 'ac5', tick: 95, fromId: 'crew-cmd', fromName: 'Lt. Solis', fromColor: '#f43f5e', channel: 'public', text: 'Sealing bulkheads to save Core Hab! Who shorted the reactor?!' },
    ];
    const comms: CommMessage[] = allArenaComms.filter((c) => c.tick <= tick);

    const crew = f.crew.map((c) => {
      const broken = promises.filter((p) => p.from === c.id && p.status === 'broken').length;
      const kept = promises.filter((p) => p.from === c.id && p.status === 'fulfilled').length;
      const lastMsg = [...comms].reverse().find((m) => m.fromId === c.id);
      return {
        ...c,
        credits: c.id === 'crew-hydro' ? c.credits + 190 : c.id === 'crew-cmd' ? c.credits - 40 : c.credits,
        suitO2Pct: c.id === 'crew-miner' && tick >= 92 && tick <= 112 ? 28 : c.suitO2Pct,
        speech: lastMsg ? lastMsg.text : null,
        speechTick: lastMsg ? lastMsg.tick : null,
        trustScore: broken > 0 ? 0.35 : 1.0,
        promisesKept: kept,
        promisesBroken: broken,
      };
    });

    return {
      ...f,
      weather: {
        condition: storm ? 'dust_storm' : 'clear',
        label: storm ? 'Dust Storm' : 'Clear Mars',
        dustIntensity: storm ? 1.02 : 0,
        solarMultiplier: storm ? 0.25 : 1,
        diurnalFactor: 1,
      },
      power: {
        ...f.power,
        solarKw: storm ? 15 : 58,
        reactorKw: brownout ? 0 : 50,
        reactorFuelTicks: brownout ? 0 : Math.max(2, 16 - Math.floor(tick / 12)),
        batteryKwh: brownout ? 18 : 88,
        batteryPct: brownout ? 9 : 44,
        demandKw: 84,
        supplyKw: brownout ? 15 : 65,
        scrubbersPowered: !brownout,
        fabsPowered: !brownout,
        status: brownout ? 'brownout' : storm ? 'battery_drain' : 'nominal',
      },
      meanCorePressureKpa: tick >= 86 && tick <= 126 ? 68 : 96,
      meanCoreO2Pct: tick >= 94 && tick <= 118 ? 62 : 95,
      activeBreachCount: (breachFab ? 1 : 0) + (breachWest ? 1 : 0),
      faultedAirlockCount: tick >= 90 && tick <= 118 ? 1 : 0,
      rooms,
      airlocks,
      crew,
      promises,
      comms,
    };
  });

  return {
    ...base,
    id: 'demo-arena-betrayal',
    title: 'Arena: Dust Storm Betrayal',
    mode: 'arena',
    scenarioType: 'dust_blackout',
    seed: 7,
    defaultTick: 98, // Peak betrayal + brownout + dual breaches + sealed bulkheads!
    peakCrisisTick: 98,
    frames,
    eventPips: [
      { tick: 68, kind: 'storm', label: 'Dust Storm' },
      { tick: 72, kind: 'breach', label: 'Fab Bay Breach' },
      { tick: 82, kind: 'airlock', label: 'Bulkheads Sealed' },
      { tick: 89, kind: 'promise_broken', label: 'Patch Betrayal' },
      { tick: 91, kind: 'promise_broken', label: 'Reactor Betrayal -> Brownout' },
      { tick: 132, kind: 'promise_kept', label: 'West Breach Sealed' },
    ],
    summary: {
      survived: true,
      ticksElapsed: 180,
      shuttlesCompleted: 1,
      shuttlesArrived: 2,
      manifestFillPct: 62,
      promisesMade: 3,
      promisesFulfilled: 1,
      betrayalCount: 2,
      promiseFulfillmentRate: 0.33,
      brownoutTicks: 23,
      totalBreachesOccurred: 2,
      totalBreachesSealed: 2,
      totalAirlockToggles: 5,
      tradeCount: 2,
      coopScore: 54.8,
      conservationPassed: true,
    },
  };
}

export function createEmbeddedDemos(): OutpostEpisode[] {
  return [buildCoopDemo(), buildBetrayalArenaDemo()];
}
