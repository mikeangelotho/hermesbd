import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Assets } from '../src/scene/room.ts';
import { Character } from '../src/scene/character.ts';
import { CAMPUS_STATIONS } from '../src/scene/layout.ts';
import type { ActivityKind, OfficeAgent, Team } from '../src/domain/types.ts';

const agent = (
  state: OfficeAgent['state'],
  team: Team = 'studio',
  activityKind?: ActivityKind,
): OfficeAgent => ({
  id: 'studio-engineer',
  name: 'Engineer',
  role: 'Engineer',
  team,
  state,
  observedAt: new Date().toISOString(),
  activity: 'Fixture only',
  ...(activityKind ? { activityKind } : {}),
});

test('a character reaches its real destination without teleporting on status updates', () => {
  const assets = new Assets();
  const texture = new THREE.Texture();
  const c = new Character(assets, agent('idle'), 2, texture);
  try {
    c.update(agent('working'), 2, false);
    for (let i = 0; i < 1000 && c.path.length; i++) c.tick(i / 30, 1 / 30, false);
    assert.equal(c.path.length, 0);
    assert.equal(c.root.position.x, c.seat.x);
    assert.equal(c.root.position.z, c.seat.z);
    assert.equal(c.seat.kind, 'desk');
  } finally {
    c.dispose();
    assets.dispose();
    texture.dispose();
  }
});

test('cross-hall activity transitions walk smoothly along orthogonal corridors across zones', () => {
  const assets = new Assets();
  const texture = new THREE.Texture();
  const studioLounge = CAMPUS_STATIONS.find(s => s.spec.id === 'studio-couch-0')!.seat;
  const scienceArchive = CAMPUS_STATIONS.find(s => s.spec.id === 'science-archive-0')!.seat;
  const generalHolo = CAMPUS_STATIONS.find(s => s.spec.id === 'general-holo-0')!.seat;
  const devRack = CAMPUS_STATIONS.find(s => s.spec.id === 'development-rack-0')!.seat;

  const c = new Character(assets, agent('idle', 'studio', 'lounge'), 0, texture, 13, studioLounge);
  try {
    for (const [nextSeat, nextState, nextAct] of [
      [scienceArchive, 'working', 'research'],
      [generalHolo, 'working', 'collab'],
      [devRack, 'working', 'tool'],
      [studioLounge, 'idle', 'lounge'],
    ] as const) {
      const startX = c.root.position.x;
      const startZ = c.root.position.z;
      c.updateSeat(agent(nextState, 'studio', nextAct), nextSeat, false);
      assert.equal(c.root.position.x, startX, 'cross-zone update must not teleport');
      assert.equal(c.root.position.z, startZ);
      assert.ok(c.path.length > 0 && c.path.length <= 5);

      let prev = { x: startX, z: startZ };
      for (const wp of c.path) {
        assert.ok(
          Math.abs(wp.x - prev.x) < 0.001 || Math.abs(wp.z - prev.z) < 0.001,
          'every cross-zone corridor segment is strictly orthogonal',
        );
        prev = wp;
      }

      for (let step = 0; step < 2000 && c.path.length > 0; step++) {
        c.tick(step / 30, 1 / 30, false);
        c.root.updateMatrixWorld(true);
        assert.ok(new THREE.Box3().setFromObject(c.body).min.y > 0.035, 'never clips floor while walking');
      }
      assert.equal(c.path.length, 0);
      assert.ok(Math.abs(c.root.position.x - nextSeat.x) < 0.001);
      assert.ok(Math.abs(c.root.position.z - nextSeat.z) < 0.001);
      assert.equal(c.activity, nextAct);
    }
  } finally {
    c.dispose();
    assets.dispose();
    texture.dispose();
  }
});

test('rapid state and multi-station reversals preserve axis-aligned routes with bounded waypoints', () => {
  const assets = new Assets();
  const texture = new THREE.Texture();
  const c = new Character(assets, agent('idle'), 2, texture);
  try {
    c.update(agent('working'), 2, false);
    for (let i = 0; i < 20; i++) c.tick(i / 10, 0.1, false);
    c.update(agent('idle'), 2, false);
    const next = c.path[0];
    assert.ok(
      Math.abs(next.x - c.root.position.x) < 0.001 || Math.abs(next.z - c.root.position.z) < 0.001,
      'a reversal must not cut diagonally through furniture',
    );
    for (let i = 0; i < 100; i++) c.update(agent(i % 2 ? 'working' : 'idle'), 2, false);
    assert.ok(c.path.length <= 14, 'rapid toggles must not accumulate unbounded travel');

    // Also verify rapid world-space multi-zone reversals mid-flight
    const worldStations = [
      CAMPUS_STATIONS.find(s => s.spec.id === 'studio-couch-0')!.seat,
      CAMPUS_STATIONS.find(s => s.spec.id === 'science-archive-1')!.seat,
      CAMPUS_STATIONS.find(s => s.spec.id === 'general-holo-2')!.seat,
      CAMPUS_STATIONS.find(s => s.spec.id === 'development-rack-1')!.seat,
      CAMPUS_STATIONS.find(s => s.spec.id === 'game-lookout-0')!.seat,
    ];
    c.updateSeat(agent('idle', 'studio', 'lounge'), worldStations[0], true);
    for (let i = 0; i < 60; i++) {
      const target = worldStations[(i + 1) % worldStations.length];
      c.updateSeat(agent('working', 'studio', target.activity), target, false);
      c.tick(i * 0.05, 0.05, false);
      if (c.path.length > 0) {
        assert.ok(
          Math.abs(c.path[0].x - c.root.position.x) < 0.002 ||
            Math.abs(c.path[0].z - c.root.position.z) < 0.002,
          'mid-corridor world reversal stays axis-aligned',
        );
      }
      assert.ok(c.path.length <= 6, `world corridor waypoints remain bounded (${c.path.length})`);
    }
  } finally {
    c.dispose();
    assets.dispose();
    texture.dispose();
  }
});
