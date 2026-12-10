import { AGENT_HUES } from './palette.ts';
import {
  fallbackActivityFor,
  isActivityKind,
  isRestActivity,
  type ActivityKind,
  type AgentState,
  type Team,
} from '../domain/types.ts';

export interface Point {
  x: number;
  z: number;
}

export type StationKind =
  | 'desk'
  | 'rack'
  | 'prism'
  | 'archive'
  | 'holotable'
  | 'ops'
  | 'couch'
  | 'dock'
  | 'lookout';

export interface Seat extends Point {
  rotation: number;
  kind: StationKind;
  activity: ActivityKind;
  index: number;
  capacity: number;
  id?: string;
  zone?: Team;
  aisleZ?: number;
  screenIndex?: number;
}

export interface ZoneFootprint {
  id: string;
  team: Team;
  x: number;
  z: number;
  width: number;
  depth: number;
}

/** Local zone station blueprint; world coordinates derive from `ZoneFootprint + lx/lz`. */
export interface StationSpec {
  id: string;
  zone: Team;
  lx: number;
  lz: number;
  rotation: number;
  aisleLz: number;
  kind: StationKind;
  activity: ActivityKind;
  hasScreen: boolean;
  holotableCenter?: readonly [number, number];
}

export const STATION_FOR_ACTIVITY: Record<ActivityKind, StationKind> = {
  synthesis: 'desk',
  tool: 'rack',
  reasoning: 'prism',
  research: 'archive',
  collab: 'holotable',
  ops: 'ops',
  lounge: 'couch',
  recharge: 'dock',
  lookout: 'lookout',
};

export function isRestStation(kind: StationKind): boolean {
  return kind === 'couch' || kind === 'dock' || kind === 'lookout';
}

export const ROOM = { width: 14.6, depth: 11.6, capacity: 10 } as const;
export const MAX_CAMPUS_AGENTS = 128;

/** Five permanent, non-overlapping open-plan zones forming one continuous cyber-hall. */
export const PERMANENT_ZONES: readonly ZoneFootprint[] = [
  { id: 'studio-0', team: 'studio', x: -9.0, z: 5.8, width: 14.4, depth: 10.4 },
  { id: 'development-0', team: 'development', x: -9.0, z: -6.8, width: 14.4, depth: 10.8 },
  { id: 'science-0', team: 'science', x: 9.0, z: -6.8, width: 14.4, depth: 10.8 },
  { id: 'game-0', team: 'game', x: 9.0, z: 5.8, width: 14.4, depth: 10.4 },
  { id: 'general-0', team: 'general', x: 0.0, z: 16.4, width: 16.0, depth: 8.8 },
] as const;

const ZONE_BY_TEAM = new Map<Team, ZoneFootprint>(PERMANENT_ZONES.map(z => [z.team, z]));

export function zoneFootprint(team: Team): ZoneFootprint {
  return ZONE_BY_TEAM.get(team)!;
}

const SCREEN_KINDS = new Set<StationKind>(['desk', 'rack', 'prism', 'archive', 'holotable', 'ops']);

function st(
  zone: Team,
  key: string,
  lx: number,
  lz: number,
  rotation: number,
  aisleLz: number,
  activity: ActivityKind,
  holotableCenter?: readonly [number, number],
): StationSpec {
  const kind = STATION_FOR_ACTIVITY[activity];
  return {
    id: `${zone}-${key}`,
    zone,
    lx,
    lz,
    rotation,
    aisleLz,
    kind,
    activity,
    hasScreen: SCREEN_KINDS.has(kind),
    ...(holotableCenter ? { holotableCenter } : {}),
  };
}

/** 66 permanent physical multi-activity stations across the 5 interconnected zones. */
export const ZONE_STATION_SPECS: Readonly<Record<Team, readonly StationSpec[]>> = {
  development: [
    st('development', 'desk-0', 2.2, -2.35, Math.PI, -1.35, 'synthesis'),
    st('development', 'desk-1', 4.9, -2.35, Math.PI, -1.35, 'synthesis'),
    st('development', 'desk-2', -4.9, 0.85, Math.PI, 2.05, 'synthesis'),
    st('development', 'desk-3', -2.2, 0.85, Math.PI, 2.05, 'synthesis'),
    st('development', 'rack-0', -5.4, -2.35, Math.PI, -1.35, 'tool'),
    st('development', 'rack-1', -3.0, -2.35, Math.PI, -1.35, 'tool'),
    st('development', 'rack-2', -0.6, -2.35, Math.PI, -1.35, 'tool'),
    st('development', 'prism-0', 0.8, 0.85, Math.PI, 2.05, 'reasoning'),
    st('development', 'ops-0', 3.6, 0.85, Math.PI, 2.05, 'ops'),
    st('development', 'dock-0', -2.2, 3.55, 0, 4.65, 'recharge'),
    st('development', 'dock-1', 0.4, 3.55, 0, 4.65, 'recharge'),
    st('development', 'couch-0', 3.4, 3.55, 0, 4.65, 'lounge'),
    st('development', 'lookout-0', -4.8, 3.55, -Math.PI / 2, 2.05, 'lookout'),
  ],
  science: [
    st('science', 'desk-0', 2.6, -2.35, Math.PI, -1.35, 'synthesis'),
    st('science', 'desk-1', 5.2, -2.35, Math.PI, -1.35, 'synthesis'),
    st('science', 'archive-0', -5.0, -2.35, Math.PI, -1.35, 'research'),
    st('science', 'archive-1', -2.5, -2.35, Math.PI, -1.35, 'research'),
    st('science', 'archive-2', 0.0, -2.35, Math.PI, -1.35, 'research'),
    st('science', 'prism-0', -4.2, 0.85, Math.PI, 2.05, 'reasoning'),
    st('science', 'prism-1', -1.2, 0.85, Math.PI, 2.05, 'reasoning'),
    st('science', 'rack-0', 1.8, 0.85, Math.PI, 2.05, 'tool'),
    st('science', 'ops-0', 4.5, 0.85, Math.PI, 2.05, 'ops'),
    st('science', 'dock-0', -3.6, 3.55, 0, 4.65, 'recharge'),
    st('science', 'dock-1', -0.8, 3.55, 0, 4.65, 'recharge'),
    st('science', 'couch-0', 2.2, 3.55, 0, 4.65, 'lounge'),
    st('science', 'lookout-0', 5.0, 3.55, Math.PI / 2, 2.05, 'lookout'),
  ],
  studio: [
    st('studio', 'desk-0', -5.2, -2.35, Math.PI, -1.35, 'synthesis'),
    st('studio', 'desk-1', -2.5, -2.35, Math.PI, -1.35, 'synthesis'),
    st('studio', 'desk-2', 0.2, -2.35, Math.PI, -1.35, 'synthesis'),
    st('studio', 'desk-3', 2.9, -2.35, Math.PI, -1.35, 'synthesis'),
    st('studio', 'archive-0', 5.3, -2.35, Math.PI, -1.35, 'research'),
    st('studio', 'rack-0', -4.8, 0.85, Math.PI, 2.05, 'tool'),
    st('studio', 'ops-0', -2.2, 0.85, Math.PI, 2.05, 'ops'),
    st('studio', 'holo-0', 1.35, 0.35, Math.PI / 2, 2.05, 'collab', [2.6, 0.35]),
    st('studio', 'holo-1', 3.85, 0.35, -Math.PI / 2, 2.05, 'collab', [2.6, 0.35]),
    st('studio', 'couch-0', -2.4, 3.45, 0, 4.55, 'lounge'),
    st('studio', 'couch-1', 0.4, 3.45, 0, 4.55, 'lounge'),
    st('studio', 'dock-0', 3.2, 3.45, 0, 4.55, 'recharge'),
    st('studio', 'lookout-0', -5.0, 3.45, -Math.PI / 2, 2.05, 'lookout'),
  ],
  game: [
    st('game', 'desk-0', -5.2, -2.35, Math.PI, -1.35, 'synthesis'),
    st('game', 'desk-1', -2.5, -2.35, Math.PI, -1.35, 'synthesis'),
    st('game', 'desk-2', 0.2, -2.35, Math.PI, -1.35, 'synthesis'),
    st('game', 'desk-3', 2.9, -2.35, Math.PI, -1.35, 'synthesis'),
    st('game', 'rack-0', 5.3, -2.35, Math.PI, -1.35, 'tool'),
    st('game', 'holo-0', -3.85, 0.35, Math.PI / 2, 2.05, 'collab', [-2.6, 0.35]),
    st('game', 'holo-1', -1.35, 0.35, -Math.PI / 2, 2.05, 'collab', [-2.6, 0.35]),
    st('game', 'rack-1', 1.8, 0.85, Math.PI, 2.05, 'tool'),
    st('game', 'ops-0', 4.5, 0.85, Math.PI, 2.05, 'ops'),
    st('game', 'dock-0', -3.2, 3.45, 0, 4.55, 'recharge'),
    st('game', 'couch-0', -0.4, 3.45, 0, 4.55, 'lounge'),
    st('game', 'couch-1', 2.4, 3.45, 0, 4.55, 'lounge'),
    st('game', 'lookout-0', 5.0, 3.45, Math.PI / 2, 2.05, 'lookout'),
  ],
  general: [
    st('general', 'desk-0', -2.1, -1.95, Math.PI, -0.95, 'synthesis'),
    st('general', 'desk-1', 2.1, -1.95, Math.PI, -0.95, 'synthesis'),
    st('general', 'desk-2', -4.8, -1.95, Math.PI, -0.95, 'synthesis'),
    st('general', 'desk-3', 4.8, -1.95, Math.PI, -0.95, 'synthesis'),
    st('general', 'holo-0', -4.85, 0.55, Math.PI / 2, 2.05, 'collab', [-3.5, 0.55]),
    st('general', 'holo-1', -2.15, 0.55, -Math.PI / 2, 2.05, 'collab', [-3.5, 0.55]),
    st('general', 'holo-2', -3.5, 1.7, Math.PI, 2.05, 'collab', [-3.5, 0.55]),
    st('general', 'holo-3', -3.5, -0.6, 0, -0.95, 'collab', [-3.5, 0.55]),
    st('general', 'prism-0', 2.3, 0.85, Math.PI, 2.05, 'reasoning'),
    st('general', 'ops-0', 4.6, 0.85, Math.PI, 2.05, 'ops'),
    st('general', 'rack-0', 6.6, 0.85, Math.PI, 2.05, 'tool'),
    st('general', 'couch-0', -5.4, 2.95, 0, 3.85, 'lounge'),
    st('general', 'dock-0', 2.4, 2.95, 0, 3.85, 'recharge'),
    st('general', 'lookout-0', 6.4, 2.95, Math.PI / 2, 2.05, 'lookout'),
  ],
};

export interface CampusStation {
  spec: StationSpec;
  roomId: string;
  slot: number;
  seat: Seat;
}

function buildWorldStations(): CampusStation[] {
  const out: CampusStation[] = [];
  for (const zone of PERMANENT_ZONES) {
    const specs = ZONE_STATION_SPECS[zone.team];
    let screenCounter = 0;
    specs.forEach((spec, slot) => {
      const screenIndex = spec.hasScreen ? screenCounter++ : undefined;
      out.push({
        spec,
        roomId: zone.id,
        slot,
        seat: {
          id: spec.id,
          zone: zone.team,
          x: Number((zone.x + spec.lx).toFixed(4)),
          z: Number((zone.z + spec.lz).toFixed(4)),
          rotation: spec.rotation,
          kind: spec.kind,
          activity: spec.activity,
          index: slot,
          capacity: specs.length,
          aisleZ: Number((zone.z + spec.aisleLz).toFixed(4)),
          ...(screenIndex !== undefined ? { screenIndex } : {}),
        },
      });
    });
  }
  return out;
}

export const CAMPUS_STATIONS: readonly CampusStation[] = buildWorldStations();

/** Deterministic gallery/promenade perches inside the continuous floor for 67..128 stress rosters. */
function buildOverflowPerches(count: number): CampusStation[] {
  const perches: CampusStation[] = [];
  const zones = PERMANENT_ZONES;
  const slotsPerZone = [
    // Clear gallery bays along the outer/promenade walkways of each zone
    [-6.3, -0.45, 0, -1.35], [-6.3, 1.45, 0, 2.05], [6.1, -0.45, 0, -1.35], [6.1, 1.45, 0, 2.05],
    [-5.8, 4.55, 0, 4.55], [-4.4, 4.55, 0, 4.55], [-3.0, 4.55, 0, 4.55], [-1.6, 4.55, 0, 4.55],
    [-0.2, 4.55, 0, 4.55], [1.2, 4.55, 0, 4.55], [2.6, 4.55, 0, 4.55], [4.0, 4.55, 0, 4.55], [5.4, 4.55, 0, 4.55],
  ] as const;
  let n = 0;
  for (let round = 0; round < slotsPerZone.length && n < count; round++) {
    for (const zone of zones) {
      if (n >= count) break;
      const [lx, rawLz, rot, rawAisle] = slotsPerZone[round];
      const lz = zone.team === 'general' ? Math.min(rawLz, 3.85) : rawLz;
      const aisleLz = zone.team === 'general' ? (rawAisle > 3 ? 3.85 : rawAisle < 0 ? -0.95 : 2.05) : rawAisle;
      const baseCount = ZONE_STATION_SPECS[zone.team].length;
      const slot = baseCount + round;
      const spec: StationSpec = {
        id: `${zone.team}-perch-${round}`,
        zone: zone.team,
        lx,
        lz,
        rotation: rot,
        aisleLz,
        kind: 'lookout',
        activity: 'lookout',
        hasScreen: false,
      };
      perches.push({
        spec,
        roomId: zone.id,
        slot,
        seat: {
          id: spec.id,
          zone: zone.team,
          x: Number((zone.x + lx).toFixed(4)),
          z: Number((zone.z + lz).toFixed(4)),
          rotation: rot,
          kind: 'lookout',
          activity: 'lookout',
          index: slot,
          capacity: baseCount + slotsPerZone.length,
          aisleZ: Number((zone.z + aisleLz).toFixed(4)),
        },
      });
      n++;
    }
  }
  return perches;
}

export const OVERFLOW_STATIONS: readonly CampusStation[] = buildOverflowPerches(
  MAX_CAMPUS_AGENTS - CAMPUS_STATIONS.length,
);

const ALL_WORLD_AISLE_Z: readonly number[] = [
  ...new Set([...CAMPUS_STATIONS, ...OVERFLOW_STATIONS].map(s => s.seat.aisleZ!)),
].sort((a, b) => a - b);

function simplifyOrthogonalPath(raw: Point[]): Point[] {
  const deduped: Point[] = [];
  for (const p of raw) {
    const prev = deduped.at(-1);
    if (!prev || Math.hypot(p.x - prev.x, p.z - prev.z) > 0.001) {
      deduped.push({ x: p.x, z: p.z });
    }
  }
  const clean: Point[] = [];
  for (const p of deduped) {
    while (clean.length >= 2) {
      const a = clean[clean.length - 2];
      const b = clean[clean.length - 1];
      const sameX = Math.abs(a.x - b.x) < 0.001 && Math.abs(b.x - p.x) < 0.001;
      const sameZ = Math.abs(a.z - b.z) < 0.001 && Math.abs(b.z - p.z) < 0.001;
      if (sameX || sameZ) clean.pop();
      else break;
    }
    clean.push(p);
  }
  return clean.length >= 2 ? clean : [raw[0] ? { x: raw[0].x, z: raw[0].z } : { x: 0, z: 0 }, raw.at(-1) ? { x: raw.at(-1)!.x, z: raw.at(-1)!.z } : { x: 0, z: 0 }];
}

function nearestWorldAisleZ(z: number, fallback?: number): number {
  if (fallback !== undefined) {
    for (const az of ALL_WORLD_AISLE_Z) {
      if (Math.abs(z - az) < 0.03) return az;
    }
    return fallback;
  }
  let best = ALL_WORLD_AISLE_Z[0];
  let bestDist = Math.abs(z - best);
  for (const az of ALL_WORLD_AISLE_Z) {
    const d = Math.abs(z - az);
    if (d < bestDist) {
      best = az;
      bestDist = d;
    }
  }
  return best;
}

/** Orthogonal corridor route across the continuous 5-zone hall or within a standalone room. */
export function routeFor(start: Seat, end: Seat): Point[] {
  const point = (p: Point): Point => ({ x: p.x, z: p.z });
  if (Math.hypot(start.x - end.x, start.z - end.z) < 0.001) {
    return [point(start), point(end)];
  }
  if (start.zone !== undefined || end.zone !== undefined) {
    return worldCorridorRoute(start, start.aisleZ, end);
  }
  return localRoomRoute(start, end);
}

/** Axis-aligned route from an arbitrary current world/local position (including mid-walk reversals). */
export function routeFromCurrent(
  current: Point,
  activeTarget: Point | undefined,
  lastSeat: Seat,
  end: Seat,
): Point[] {
  if (lastSeat.zone !== undefined || end.zone !== undefined) {
    const movingHorizontally = activeTarget && Math.abs(activeTarget.z - current.z) < 0.005 && Math.abs(activeTarget.x - current.x) > 0.005;
    const aisleHint = movingHorizontally ? current.z : lastSeat.aisleZ;
    return worldCorridorRoute(current, aisleHint, end).slice(1);
  }
  // Standalone local-room mid-walk reversal: preserve axis-alignment with current segment
  const full = localRoomRouteFromPoint(current, activeTarget, lastSeat, end);
  return full.slice(1);
}

function worldCorridorRoute(start: Point, startAisleHint: number | undefined, end: Seat): Point[] {
  const endAisleZ = end.aisleZ ?? nearestWorldAisleZ(end.z);
  if (Math.abs(start.x) < 0.03) {
    // Already on the Grand Central North-South Spine (x = 0)
    return simplifyOrthogonalPath([
      { x: start.x, z: start.z },
      { x: start.x, z: endAisleZ },
      { x: end.x, z: endAisleZ },
      { x: end.x, z: end.z },
    ]);
  }
  const startAisleZ = nearestWorldAisleZ(start.z, startAisleHint);
  const sameSpan =
    Math.abs(startAisleZ - endAisleZ) < 0.03 &&
    (Math.sign(start.x) === Math.sign(end.x) || startAisleZ >= 15.0);
  if (sameSpan) {
    return simplifyOrthogonalPath([
      { x: start.x, z: start.z },
      { x: start.x, z: startAisleZ },
      { x: end.x, z: startAisleZ },
      { x: end.x, z: end.z },
    ]);
  }
  return simplifyOrthogonalPath([
    { x: start.x, z: start.z },
    { x: start.x, z: startAisleZ },
    { x: 0, z: startAisleZ },
    { x: 0, z: endAisleZ },
    { x: end.x, z: endAisleZ },
    { x: end.x, z: end.z },
  ]);
}

function localAisleX(capacity: number): number {
  return capacity <= 5 ? Math.max(2.5, ((capacity - 1) * 2.55) / 2 + 1.6) : 6.7;
}

function localStationAisleZ(seat: Seat): number {
  if (seat.aisleZ !== undefined) return seat.aisleZ;
  if (isRestStation(seat.kind)) return 4.5;
  return seat.z < -0.5 ? 1.85 : 1.85;
}

function localRoomRoute(start: Seat, end: Seat): Point[] {
  const point = (p: Point): Point => ({ x: p.x, z: p.z });
  if (start.kind === end.kind && Math.abs(start.z - end.z) < 0.05) {
    const zAisle = isRestStation(start.kind) ? 4.5 : 1.85;
    return simplifyOrthogonalPath([
      point(start),
      { x: start.x, z: zAisle },
      { x: end.x, z: zAisle },
      point(end),
    ]);
  }
  const startRest = isRestStation(start.kind);
  const endRest = isRestStation(end.kind);
  const aisle = localAisleX(Math.max(start.capacity, end.capacity));
  const startGap = startRest ? start.x : Math.min(aisle, start.x + 1.27);
  const endGap = endRest ? end.x : Math.min(aisle, end.x + 1.27);
  const startZ = startRest ? 4.5 : 1.85;
  const endZ = endRest ? 4.5 : 1.85;

  const raw: Point[] = [point(start)];
  if (!startRest) {
    if (Math.abs(startGap - start.x) > 0.001 && Math.abs(start.z - startZ) > 0.001) {
      raw.push({ x: startGap, z: start.z });
    }
    raw.push({ x: startGap, z: startZ });
  } else {
    raw.push({ x: start.x, z: startZ });
  }
  if (Math.abs(startZ - endZ) > 0.01) {
    raw.push({ x: aisle, z: startZ }, { x: aisle, z: endZ });
  }
  if (!endRest) {
    raw.push({ x: endGap, z: endZ });
    if (Math.abs(endGap - end.x) > 0.001 && Math.abs(end.z - endZ) > 0.001) {
      raw.push({ x: endGap, z: end.z });
    }
  } else {
    raw.push({ x: end.x, z: endZ });
  }
  raw.push(point(end));
  return simplifyOrthogonalPath(raw);
}

function localRoomRouteFromPoint(
  current: Point,
  activeTarget: Point | undefined,
  lastSeat: Seat,
  end: Seat,
): Point[] {
  const aisle = localAisleX(Math.max(lastSeat.capacity, end.capacity));
  const endRest = isRestStation(end.kind);
  const endZ = localStationAisleZ(end);
  const endGap = endRest ? end.x : Math.min(aisle, end.x + 1.27);
  const raw: Point[] = [{ x: current.x, z: current.z }];

  const movingHorizontally =
    activeTarget &&
    Math.abs(activeTarget.z - current.z) < 0.005 &&
    Math.abs(activeTarget.x - current.x) > 0.005;

  if (movingHorizontally) {
    // Finish on the current horizontal z-line to the side aisle, then route to end
    if (Math.abs(current.z - endZ) < 0.02) {
      raw.push({ x: endGap, z: current.z });
    } else {
      raw.push({ x: aisle, z: current.z }, { x: aisle, z: endZ }, { x: endGap, z: endZ });
    }
  } else {
    // Moving vertically along constant x = current.x
    const safeZ = Math.abs(current.x - aisle) < 0.03 ? endZ : Math.abs(current.z - 4.5) < Math.abs(current.z - 1.85) ? 4.5 : 1.85;
    raw.push({ x: current.x, z: safeZ });
    if (Math.abs(safeZ - endZ) > 0.02) {
      raw.push({ x: aisle, z: safeZ }, { x: aisle, z: endZ });
    }
    raw.push({ x: endGap, z: endZ });
  }

  if (!endRest && Math.abs(endGap - end.x) > 0.001) {
    raw.push({ x: endGap, z: end.z });
  }
  raw.push({ x: end.x, z: end.z });
  return simplifyOrthogonalPath(raw);
}

export const AGENT_COLORS = AGENT_HUES;

export function agentColor(id: string): string {
  let hash = 0;
  for (const character of id) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return AGENT_COLORS[hash % AGENT_COLORS.length];
}

function resolveSeatActivity(stateOrActivity: AgentState | ActivityKind): ActivityKind {
  if (isActivityKind(stateOrActivity)) return stateOrActivity;
  if (stateOrActivity === 'working') return 'synthesis';
  if (stateOrActivity === 'waiting' || stateOrActivity === 'blocked') return 'ops';
  return 'lounge';
}

/** Standalone zone-local seat allocator supporting all 9 ActivityKinds as well as AgentStates. */
export function seatFor(
  index: number,
  stateOrActivity: AgentState | ActivityKind,
  capacity = ROOM.capacity as number,
): Seat {
  if (
    !Number.isInteger(capacity) ||
    capacity < 1 ||
    capacity > MAX_CAMPUS_AGENTS ||
    (capacity === ROOM.capacity && index >= ROOM.capacity) ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= capacity
  ) {
    throw new RangeError('Room capacity exceeded');
  }
  const activity = resolveSeatActivity(stateOrActivity);
  const kind = STATION_FOR_ACTIVITY[activity];
  const rowCount = Math.min(5, capacity);
  const centeredX = (spacing: number) => -((rowCount - 1) * spacing) / 2 + (index % 5) * spacing;

  if (kind === 'desk') {
    return {
      x: centeredX(2.55),
      z: index < 5 ? -2.15 : 0.75,
      rotation: Math.PI,
      kind,
      activity,
      index,
      capacity,
      aisleZ: 1.85,
    };
  }
  if (kind === 'rack') {
    return {
      x: centeredX(2.35),
      z: index < 5 ? -2.45 : 0.65,
      rotation: Math.PI,
      kind,
      activity,
      index,
      capacity,
      aisleZ: 1.85,
    };
  }
  if (kind === 'prism') {
    return {
      x: centeredX(2.2),
      z: index < 5 ? -0.95 : 1.05,
      rotation: Math.PI,
      kind,
      activity,
      index,
      capacity,
      aisleZ: 1.85,
    };
  }
  if (kind === 'archive') {
    return {
      x: centeredX(2.3),
      z: index < 5 ? -2.65 : 0.55,
      rotation: Math.PI,
      kind,
      activity,
      index,
      capacity,
      aisleZ: 1.85,
    };
  }
  if (kind === 'holotable') {
    const angle = ((index % Math.max(1, Math.min(6, capacity))) / Math.max(1, Math.min(6, capacity))) * Math.PI * 2;
    const radius = capacity === 1 ? 0 : 1.25;
    return {
      x: capacity === 1 ? 0 : Number((Math.sin(angle) * radius).toFixed(4)),
      z: Number((0.35 + (capacity === 1 ? 0 : Math.cos(angle) * radius)).toFixed(4)),
      rotation: capacity === 1 ? Math.PI : Math.atan2(-Math.sin(angle), -Math.cos(angle)),
      kind,
      activity,
      index,
      capacity,
      aisleZ: 1.85,
    };
  }
  if (kind === 'ops') {
    return {
      x: centeredX(2.4),
      z: index < 5 ? -1.65 : 0.95,
      rotation: Math.PI,
      kind,
      activity,
      index,
      capacity,
      aisleZ: 1.85,
    };
  }
  if (kind === 'dock') {
    return {
      x: capacity <= 5 ? -(capacity - 1) * 0.6 + index * 1.2 : (index < 5 ? -5.5 : 1.5) + (index % 5) * 1.05,
      z: 3.62,
      rotation: 0,
      kind,
      activity,
      index,
      capacity,
      aisleZ: 4.5,
    };
  }
  if (kind === 'lookout') {
    return {
      x: capacity <= 5 ? -(capacity - 1) * 0.65 + index * 1.3 : -5.85 + (index % 10) * 1.3,
      z: 4.32,
      rotation: 0,
      kind,
      activity,
      index,
      capacity,
      aisleZ: 4.5,
    };
  }
  // 'couch' ('lounge' / default idle)
  return {
    x: capacity <= 5 ? -(capacity - 1) * 0.5 + index : (index < 5 ? -5.7 : 1.7) + (index % 5),
    z: 3.86,
    rotation: 0,
    kind: 'couch',
    activity,
    index,
    capacity,
    aisleZ: 4.5,
  };
}

export function resolveAgentActivity(
  id: string,
  team: Team,
  state: AgentState,
  explicit?: ActivityKind,
): ActivityKind {
  return explicit ?? fallbackActivityFor(id, team, state);
}
