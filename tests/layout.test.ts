import test from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVITY_KINDS, type ActivityKind } from '../src/domain/types.ts';
import {
  CAMPUS_STATIONS,
  MAX_CAMPUS_AGENTS,
  OVERFLOW_STATIONS,
  PERMANENT_ZONES,
  STATION_FOR_ACTIVITY,
  routeFor,
  routeFromCurrent,
  seatFor,
} from '../src/scene/layout.ts';

test('every room seat has a unique stable position and supports all 9 activity kinds', () => {
  const desks = Array.from({ length: 10 }, (_, i) => seatFor(i, 'working'));
  const couches = Array.from({ length: 10 }, (_, i) => seatFor(i, 'idle'));
  assert.equal(new Set(desks.map(p => `${p.x},${p.z}`)).size, 10);
  assert.equal(new Set(couches.map(p => `${p.x},${p.z}`)).size, 10);
  for (const p of [...desks, ...couches]) {
    assert.ok(Math.abs(p.x) < 7.3);
    assert.ok(Math.abs(p.z) < 5.6);
  }
  assert.equal(seatFor(0, 'working').kind, 'desk');
  assert.equal(seatFor(0, 'waiting').kind, 'ops');
  assert.equal(seatFor(0, 'blocked').kind, 'ops');
  assert.deepEqual(seatFor(0, 'waiting'), seatFor(0, 'blocked'));
  assert.deepEqual(seatFor(0, 'paused'), seatFor(0, 'idle'));

  for (const kind of ACTIVITY_KINDS) {
    const s = seatFor(0, kind, 4);
    assert.equal(s.activity, kind);
    assert.equal(s.kind, STATION_FOR_ACTIVITY[kind]);
    assert.ok(Math.abs(s.x) < 7.3 && Math.abs(s.z) < 5.6);
  }
});

test('small rooms center their stations and idle places instead of leaving everyone on one edge', () => {
  for (const count of [1, 2, 3, 4]) {
    const desks = Array.from({ length: count }, (_, i) => seatFor(i, 'working', count));
    const seats = Array.from({ length: count }, (_, i) => seatFor(i, 'idle', count));
    assert.ok(Math.abs(desks.reduce((sum, p) => sum + p.x, 0)) < 0.00001);
    assert.ok(Math.abs(seats.reduce((sum, p) => sum + p.x, 0)) < 0.00001);
  }
});

test('permanent continuous hall pre-builds 66 multi-activity stations and 128 total unique slots', () => {
  assert.equal(PERMANENT_ZONES.length, 5);
  assert.equal(CAMPUS_STATIONS.length, 66);
  assert.equal(CAMPUS_STATIONS.length + OVERFLOW_STATIONS.length, MAX_CAMPUS_AGENTS);

  const activitiesPresent = new Set<ActivityKind>(CAMPUS_STATIONS.map(s => s.spec.activity));
  assert.deepEqual([...activitiesPresent].sort(), [...ACTIVITY_KINDS].sort());

  const coords = new Set<string>();
  for (const s of [...CAMPUS_STATIONS, ...OVERFLOW_STATIONS]) {
    const zone = PERMANENT_ZONES.find(z => z.team === s.spec.zone)!;
    assert.ok(
      Math.abs(s.seat.x - zone.x) <= zone.width / 2 - 0.3,
      `${s.spec.id} x outside ${zone.id}`,
    );
    assert.ok(
      Math.abs(s.seat.z - zone.z) <= zone.depth / 2 - 0.3,
      `${s.spec.id} z outside ${zone.id}`,
    );
    const key = `${s.seat.x.toFixed(3)},${s.seat.z.toFixed(3)}`;
    assert.ok(!coords.has(key), `duplicate station coordinate ${key} at ${s.spec.id}`);
    coords.add(key);
  }

  for (let i = 0; i < CAMPUS_STATIONS.length; i++) {
    for (let j = i + 1; j < CAMPUS_STATIONS.length; j++) {
      const a = CAMPUS_STATIONS[i].seat;
      const b = CAMPUS_STATIONS[j].seat;
      assert.ok(
        Math.hypot(a.x - b.x, a.z - b.z) >= 1.15,
        `physical stations ${CAMPUS_STATIONS[i].spec.id} and ${CAMPUS_STATIONS[j].spec.id} crowd each other`,
      );
    }
  }
});

test('intra-zone and cross-zone travel uses orthogonal corridor spines without cutting diagonally', () => {
  const start = seatFor(2, 'idle');
  const end = seatFor(2, 'working');
  const localPath = routeFor(start, end);
  assert.deepEqual(localPath[0], { x: start.x, z: start.z });
  assert.deepEqual(localPath.at(-1), { x: end.x, z: end.z });
  assert.ok(localPath.some(p => p.z >= 4.5));
  assert.ok(localPath.some(p => p.x >= 6.5));
  assert.throws(() => seatFor(10, 'idle'), RangeError);

  const sampleZones = PERMANENT_ZONES.map(
    z => CAMPUS_STATIONS.find(s => s.spec.zone === z.team)!.seat,
  );
  for (const from of sampleZones) {
    for (const to of CAMPUS_STATIONS.map(s => s.seat)) {
      const path = routeFor(from, to);
      assert.deepEqual(path[0], { x: from.x, z: from.z });
      assert.deepEqual(path.at(-1), { x: to.x, z: to.z });
      assert.ok(path.length <= 6, `bounded corridor waypoints (${path.length})`);
      for (let k = 1; k < path.length; k++) {
        const dx = Math.abs(path[k].x - path[k - 1].x);
        const dz = Math.abs(path[k].z - path[k - 1].z);
        assert.ok(dx < 0.001 || dz < 0.001, `diagonal cut from ${JSON.stringify(path[k - 1])} to ${JSON.stringify(path[k])}`);
      }
      if (from.zone !== to.zone && Math.sign(from.x) !== Math.sign(to.x) && from.aisleZ! < 15 && to.aisleZ! < 15) {
        const crossesCentralSpine = path.some(
          (p, k) =>
            Math.abs(p.x) < 0.001 ||
            (k > 0 && Math.abs(p.z - path[k - 1].z) < 0.001 && Math.sign(p.x) !== Math.sign(path[k - 1].x)),
        );
        assert.ok(crossesCentralSpine, 'cross-wing route traverses the Grand Central Spine x=0');
      }
      if (path.length >= 3) {
        const mid = {
          x: (path[1].x + path[2].x) / 2,
          z: (path[1].z + path[2].z) / 2,
        };
        const reversed = routeFromCurrent(mid, path[2], to, from);
        assert.ok(reversed.length > 0 && reversed.length <= 5);
        assert.ok(
          Math.abs(reversed[0].x - mid.x) < 0.001 || Math.abs(reversed[0].z - mid.z) < 0.001,
          'mid-corridor reversal stays strictly axis-aligned',
        );
      }
    }
  }
});
