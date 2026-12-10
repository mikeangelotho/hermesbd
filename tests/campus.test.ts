import test from 'node:test';
import assert from 'node:assert/strict';
import type { ActivityKind, OfficeAgent, Team } from '../src/domain/types.ts';
import { boundsFor, pickRandomCampusStation, planCampus, SWARM_ORDER } from '../src/scene/campus.ts';
import { CAMPUS_STATIONS, STATION_FOR_ACTIVITY } from '../src/scene/layout.ts';

const teams: Team[] = ['general', 'studio', 'development', 'game', 'science'];

const makeAgent = (
  id: string,
  team: Team,
  state: OfficeAgent['state'] = 'idle',
  activityKind?: ActivityKind,
): OfficeAgent => ({
  id,
  name: `Agent ${id}`,
  role: 'Fixture',
  team,
  state,
  observedAt: '2026-11-26T12:00:00Z',
  activity: 'Test fixture',
  ...(activityKind ? { activityKind } : {}),
});

const fixture = (counts = [1, 8, 10, 10, 4]): OfficeAgent[] =>
  teams.flatMap((team, t) =>
    Array.from({ length: counts[t] }, (_, i) => makeAgent(`${team}-${i}`, team, i % 2 ? 'working' : 'idle')),
  );

test('continuous campus keeps 5 permanent non-overlapping zones and constant bounds from 0 to 128 agents', () => {
  const baseline = planCampus([]);
  assert.equal(baseline.rooms.length, 5);
  assert.deepEqual(
    baseline.rooms.map(r => r.id),
    SWARM_ORDER.map(t => `${t}-0`),
  );

  for (let i = 0; i < baseline.rooms.length; i++) {
    for (let j = i + 1; j < baseline.rooms.length; j++) {
      const a = baseline.rooms[i];
      const b = baseline.rooms[j];
      assert.ok(
        Math.abs(a.x - b.x) >= (a.width + b.width) / 2 ||
          Math.abs(a.z - b.z) >= (a.depth + b.depth) / 2,
        `${a.id} overlaps ${b.id}`,
      );
    }
  }

  const single = [makeAgent('solo', 'general', 'working')];
  const demoLike = fixture();
  const heavyDev = Array.from({ length: 35 }, (_, i) =>
    makeAgent(`dev-${i}`, 'development', i % 3 === 0 ? 'idle' : 'working'),
  );
  const full128 = Array.from({ length: 128 }, (_, i) =>
    makeAgent(`agent-${String(i).padStart(3, '0')}`, teams[i % teams.length], i % 4 === 0 ? 'idle' : 'working'),
  );

  for (const roster of [single, demoLike, heavyDev, full128]) {
    const plan = planCampus(roster);
    assert.equal(plan.rooms.length, 5, 'never spawns annex rooms');
    assert.deepEqual(plan.bounds, baseline.bounds, 'campus bounds remain 100% invariant');
    assert.deepEqual(plan.bounds, boundsFor(plan.rooms));
    assert.deepEqual(
      plan.rooms.map(({ id, team, x, z, width, depth, capacity }) => ({
        id,
        team,
        x,
        z,
        width,
        depth,
        capacity,
      })),
      baseline.rooms.map(({ id, team, x, z, width, depth, capacity }) => ({
        id,
        team,
        x,
        z,
        width,
        depth,
        capacity,
      })),
      'zone footprints and capacities never expand or shrink',
    );
    assert.equal(plan.assignments.length, roster.length);
    assert.equal(new Set(plan.assignments.map(a => a.agent.id)).size, roster.length);
    const coords = new Set(plan.assignments.map(a => `${a.seat.x},${a.seat.z}`));
    assert.equal(coords.size, roster.length, 'every assigned agent occupies a unique coordinate');
  }
});

test('multi-activity planner matches home stations, routes cross-hall specialists, and stays permutation-invariant', () => {
  const roster: OfficeAgent[] = [
    makeAgent('dev-tool', 'development', 'working', 'tool'),
    makeAgent('dev-research', 'development', 'working', 'research'),
    makeAgent('sci-prism', 'science', 'working', 'reasoning'),
    makeAgent('sci-collab', 'science', 'working', 'collab'),
    makeAgent('stu-lounge', 'studio', 'idle', 'lounge'),
    makeAgent('gen-ops', 'general', 'waiting', 'ops'),
    makeAgent('game-lookout', 'game', 'idle', 'lookout'),
  ];

  const forward = planCampus(roster);
  const reversed = planCampus([...roster].reverse());
  assert.deepEqual(forward.assignments, reversed.assignments, 'station assignment is deterministic');

  const byId = new Map(forward.assignments.map(a => [a.agent.id, a]));
  assert.equal(byId.get('dev-tool')!.roomId, 'development-0');
  assert.equal(byId.get('dev-tool')!.seat.kind, STATION_FOR_ACTIVITY.tool);

  // Development has no local archive stack, so research visits a dedicated archive zone (science/studio)
  assert.equal(byId.get('dev-research')!.homeRoomId, 'development-0');
  assert.equal(byId.get('dev-research')!.seat.kind, 'archive');
  assert.ok(['science-0', 'studio-0'].includes(byId.get('dev-research')!.roomId));

  // Science has no local holotable, so collab visits a Briefing Holotable zone
  assert.equal(byId.get('sci-collab')!.homeRoomId, 'science-0');
  assert.equal(byId.get('sci-collab')!.seat.kind, 'holotable');
  assert.ok(['game-0', 'general-0', 'studio-0'].includes(byId.get('sci-collab')!.roomId));

  assert.equal(byId.get('sci-prism')!.roomId, 'science-0');
  assert.equal(byId.get('sci-prism')!.seat.kind, 'prism');
  assert.equal(byId.get('stu-lounge')!.roomId, 'studio-0');
  assert.equal(byId.get('stu-lounge')!.seat.kind, 'couch');
  assert.equal(byId.get('gen-ops')!.roomId, 'general-0');
  assert.equal(byId.get('gen-ops')!.seat.kind, 'ops');
  assert.equal(byId.get('game-lookout')!.roomId, 'game-0');
  assert.equal(byId.get('game-lookout')!.seat.kind, 'lookout');
});

test('pickRandomCampusStation spreads agents across all 5 zones and avoids used or current stations', () => {
  const used = new Set<string>();
  const roomsSeen = new Set<string>();
  const activeCount = CAMPUS_STATIONS.filter(s => ['desk', 'rack', 'prism', 'archive', 'holotable', 'ops'].includes(s.spec.kind)).length;
  for (let i = 0; i < activeCount; i++) {
    const picked = pickRandomCampusStation(true, used, { rng: () => (i * 0.37) % 1 });
    assert.ok(picked);
    assert.equal(used.has(picked.spec.id), false);
    used.add(picked.spec.id);
    roomsSeen.add(picked.roomId);
  }
  assert.equal(used.size, activeCount);
  assert.equal(roomsSeen.size, 5, 'random workstation selection utilizes all 5 campus zones');

  const first = pickRandomCampusStation(true, new Set(), { preferredActivity: 'tool', rng: () => 0 })!;
  const second = pickRandomCampusStation(true, new Set(), { preferredActivity: 'tool', excludeId: first.spec.id, rng: () => 0 })!;
  assert.equal(first.spec.kind, 'rack');
  assert.equal(second.spec.kind, 'rack');
  assert.notEqual(second.spec.id, first.spec.id);
});
