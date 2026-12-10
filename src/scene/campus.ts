import {
  isActiveActivity,
  type ActivityKind,
  type OfficeAgent,
  type Team,
} from '../domain/types.ts';
import {
  CAMPUS_STATIONS,
  OVERFLOW_STATIONS,
  PERMANENT_ZONES,
  ZONE_STATION_SPECS,
  resolveAgentActivity,
  zoneFootprint,
  type CampusStation,
  type Seat,
} from './layout.ts';

export type CampusView = Team | 'all';
export interface WorldBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}
export interface CampusRoom {
  id: string;
  team: Team;
  x: number;
  z: number;
  width: number;
  depth: number;
  capacity: number;
  agents: OfficeAgent[];
}
export interface Assignment {
  agent: OfficeAgent;
  homeRoomId: string;
  roomId: string;
  slot: number;
  activity: ActivityKind;
  seat: Seat;
}

export const SWARM_ORDER: Team[] = ['studio', 'development', 'science', 'game', 'general'];
export const ROOM_TITLES: Record<Team, string> = {
  studio: 'Atelier',
  development: 'Systems bay',
  game: 'Play lab',
  science: 'Observatory',
  general: 'Quiet core',
};
export const ROOM_REST: Record<Team, string> = {
  studio: 'Lounge',
  development: 'Recharge',
  game: 'Unwind',
  science: 'Levitate',
  general: 'Rest',
};

const TEAM_RANK = new Map<Team, number>(SWARM_ORDER.map((team, idx) => [team, idx]));

export function roomDimensions(teamOrCapacity: Team | number = 'studio'): { width: number; depth: number } {
  if (typeof teamOrCapacity === 'string') {
    const zone = zoneFootprint(teamOrCapacity);
    return { width: zone.width, depth: zone.depth };
  }
  return { width: 14.4, depth: 10.8 };
}

function compareAgents(a: OfficeAgent, b: OfficeAgent): number {
  const teamDiff = (TEAM_RANK.get(a.team) ?? 99) - (TEAM_RANK.get(b.team) ?? 99);
  return teamDiff !== 0 ? teamDiff : a.id.localeCompare(b.id);
}

function stationDistanceSq(team: Team, station: CampusStation): number {
  const home = zoneFootprint(team);
  const dx = station.seat.x - home.x;
  const dz = station.seat.z - home.z;
  return dx * dx + dz * dz;
}

function fallbackPerch(agent: OfficeAgent, extraIndex: number, activity: ActivityKind): CampusStation {
  const zone = zoneFootprint(agent.team);
  const col = extraIndex % 11;
  const row = Math.floor(extraIndex / 11);
  const lx = -5.5 + col * 1.1;
  const lz = Math.min(zone.depth / 2 - 0.55, 3.8 + row * 0.45);
  return {
    spec: {
      id: `${agent.team}-extra-${extraIndex}`,
      zone: agent.team,
      lx,
      lz,
      rotation: 0,
      aisleLz: zone.team === 'general' ? 3.85 : 4.55,
      kind: 'lookout',
      activity: 'lookout',
      hasScreen: false,
    },
    roomId: zone.id,
    slot: ZONE_STATION_SPECS[agent.team].length + 20 + extraIndex,
    seat: {
      id: `${agent.team}-extra-${extraIndex}`,
      zone: agent.team,
      x: Number((zone.x + lx).toFixed(4)),
      z: Number((zone.z + lz).toFixed(4)),
      rotation: 0,
      kind: 'lookout',
      activity,
      index: extraIndex,
      capacity: 128,
      aisleZ: Number((zone.z + (zone.team === 'general' ? 3.85 : 4.55)).toFixed(4)),
    },
  };
}

/** Deterministic continuous-hall planner: 5 permanent zones, constant bounds, 66+ multi-activity stations. */
export function planCampus(agents: OfficeAgent[]): {
  rooms: CampusRoom[];
  assignments: Assignment[];
  bounds: WorldBounds;
} {
  const sorted = [...agents].sort(compareAgents);
  const rooms: CampusRoom[] = SWARM_ORDER.map(team => {
    const zone = zoneFootprint(team);
    const members = sorted.filter(a => a.team === team);
    return {
      id: zone.id,
      team,
      x: zone.x,
      z: zone.z,
      width: zone.width,
      depth: zone.depth,
      capacity: ZONE_STATION_SPECS[team].length,
      agents: members,
    };
  });

  const used = new Set<string>();
  const chosen = new Map<string, { station: CampusStation; activity: ActivityKind }>();
  const desiredByAgent = new Map<string, ActivityKind>();

  for (const agent of sorted) {
    desiredByAgent.set(
      agent.id,
      resolveAgentActivity(agent.id, agent.team, agent.state, agent.activityKind),
    );
  }

  // Pass 1: Home-zone exact activity station match so local residents never lose home stations to overflow.
  for (const agent of sorted) {
    const desired = desiredByAgent.get(agent.id)!;
    const match = CAMPUS_STATIONS.find(
      s => !used.has(s.spec.id) && s.spec.zone === agent.team && s.spec.activity === desired,
    );
    if (match) {
      used.add(match.spec.id);
      chosen.set(agent.id, { station: match, activity: desired });
    }
  }

  // Pass 2: Cross-zone specialist station -> home active/rest fallback -> hall-wide fallback -> gallery perch.
  let extraOverflow = 0;
  for (const agent of sorted) {
    if (chosen.has(agent.id)) continue;
    const desired = desiredByAgent.get(agent.id)!;
    const wantActive = isActiveActivity(desired);

    const byDistance = (list: readonly CampusStation[]) =>
      [...list].sort((a, b) => {
        const d = stationDistanceSq(agent.team, a) - stationDistanceSq(agent.team, b);
        return Math.abs(d) > 0.001 ? d : a.spec.id.localeCompare(b.spec.id);
      });

    const exactCrossZone = byDistance(
      CAMPUS_STATIONS.filter(s => !used.has(s.spec.id) && s.spec.activity === desired),
    )[0];

    const homeCategory = CAMPUS_STATIONS.find(
      s =>
        !used.has(s.spec.id) &&
        s.spec.zone === agent.team &&
        isActiveActivity(s.spec.activity) === wantActive,
    );

    const hallCategory = byDistance(
      CAMPUS_STATIONS.filter(
        s => !used.has(s.spec.id) && isActiveActivity(s.spec.activity) === wantActive,
      ),
    )[0];

    const anyStation = byDistance(CAMPUS_STATIONS.filter(s => !used.has(s.spec.id)))[0];

    const perch =
      OVERFLOW_STATIONS.find(s => !used.has(s.spec.id) && s.spec.zone === agent.team) ??
      byDistance(OVERFLOW_STATIONS.filter(s => !used.has(s.spec.id)))[0];

    const fallbackStation = wantActive ? (anyStation ?? perch) : (perch ?? anyStation);

    const picked =
      exactCrossZone ??
      homeCategory ??
      hallCategory ??
      fallbackStation ??
      fallbackPerch(agent, extraOverflow++, desired);

    used.add(picked.spec.id);
    chosen.set(agent.id, { station: picked, activity: desired });
  }

  const assignments: Assignment[] = sorted.map(agent => {
    const { station, activity } = chosen.get(agent.id)!;
    return {
      agent,
      homeRoomId: zoneFootprint(agent.team).id,
      roomId: station.roomId,
      slot: station.slot,
      activity,
      seat: { ...station.seat, activity },
    };
  });

  return { rooms, assignments, bounds: boundsFor(rooms) };
}

export function boundsFor(rooms: CampusRoom[]): WorldBounds {
  if (!rooms.length) return { minX: -8, maxX: 8, minZ: -6, maxZ: 6 };
  return {
    minX: Math.min(...rooms.map(r => r.x - r.width / 2)),
    maxX: Math.max(...rooms.map(r => r.x + r.width / 2)),
    minZ: Math.min(...rooms.map(r => r.z - r.depth / 2)),
    maxZ: Math.max(...rooms.map(r => r.z + r.depth / 2)),
  };
}

export function pickRandomCampusStation(
  wantActive: boolean,
  usedStationIds: ReadonlySet<string>,
  options: { excludeId?: string; preferredActivity?: ActivityKind; rng?: () => number } = {},
): CampusStation | undefined {
  const rng = options.rng ?? Math.random;
  const available = CAMPUS_STATIONS.filter(
    s => !usedStationIds.has(s.spec.id) && isActiveActivity(s.spec.activity) === wantActive,
  );
  if (!available.length) return undefined;
  const preferred = options.preferredActivity
    ? available.filter(s => s.spec.activity === options.preferredActivity)
    : [];
  const basePool = preferred.length ? preferred : available;
  const distinct = options.excludeId
    ? basePool.filter(s => s.spec.id !== options.excludeId)
    : basePool;
  const pool = distinct.length ? distinct : basePool;
  return pool[Math.floor(rng() * pool.length)];
}
