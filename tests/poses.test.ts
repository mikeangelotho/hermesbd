import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Assets } from '../src/scene/room.ts';
import { Character } from '../src/scene/character.ts';
import { CAMPUS_STATIONS, ROOM } from '../src/scene/layout.ts';
import { ACTIVE_ACTIVITY_KINDS, type ActivityKind, type AgentState, type OfficeAgent, type Team } from '../src/domain/types.ts';

const teams: Team[] = ['studio', 'development', 'game', 'science', 'general'];
const agent = (state: AgentState, team: Team = 'studio', activityKind?: ActivityKind): OfficeAgent => ({
  id: `${team}-fixture`,
  name: 'Signal',
  role: 'Fixture',
  team,
  state,
  observedAt: '2026-11-04T12:00:00Z',
  activity: 'Fixture only',
  ...(activityKind ? { activityKind } : {}),
});
const bounds = (o: THREE.Object3D) => new THREE.Box3().setFromObject(o);
const position = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());

test('inactive teams have real lounge, dock, controller, meditation and resting transforms', () => {
  const assets = new Assets(),
    texture = new THREE.Texture();
  const figures = teams.map(team => new Character(assets, agent('idle', team), 2, texture));
  try {
    const [studio, development, game, science, general] = figures;
    figures.forEach(c => {
      c.tick(0, 0, true);
      c.root.updateMatrixWorld(true);
    });
    assert.ok(studio.body.rotation.x < -0.3, 'studio visibly reclines, not just a different diagnostic label');
    assert.ok(Math.abs(development.body.rotation.x) < 0.06, 'development docks upright');
    assert.ok(game.body.rotation.x > 0.18, 'game leans into the controller gesture');
    const span = (c: Character) => position(c.hands[0]).distanceTo(position(c.hands[1]));
    assert.ok(span(game) < 0.23, 'game manipulators meet around an implied controller');
    assert.ok(span(development) < span(general) * 0.6, 'development manipulators fold toward the dock');
    assert.ok(span(science) > 0.6, 'science has an open meditative gesture');
    assert.ok(science.body.position.y > general.body.position.y + 0.3, 'science visibly levitates');
    assert.ok(Math.abs(general.body.rotation.x) < 0.1 && span(general) > 0.5, 'general quietly rests');
    const dockFin = development.body.getObjectByName('signal-fin-left')!;
    const restFin = general.body.getObjectByName('signal-fin-left')!;
    assert.ok(Math.abs(dockFin.position.x) < Math.abs(restFin.position.x) - 0.07, 'docked fins actually fold in');
    const matrices = figures.map(c =>
      JSON.stringify([c.body.matrix.elements, ...c.hands.map(h => h.matrix.elements)]),
    );
    assert.equal(new Set(matrices).size, teams.length, 'every team has a distinct rendered pose');
    assert.deepEqual(
      figures.map(c => c.root.userData.inactivePose),
      ['lounge', 'docked', 'controller', 'meditative', 'resting'],
    );
    studio.update(agent('idle', 'science'), 2, true);
    studio.tick(0, 0, true);
    assert.equal(studio.root.userData.inactivePose, 'meditative');
    assert.equal(studio.body.position.y, science.body.position.y, 'team updates must change the actual pose without changing seats');
    studio.update(agent('working', 'science'), 2, false);
    studio.tick(1, 0.02, false);
    assert.equal(studio.root.userData.inactivePose, null, 'a travelling agent must not claim an inactive pose');
  } finally {
    figures.forEach(c => c.dispose());
    assets.dispose();
    texture.dispose();
  }
});

test('every inactive team, state and slot floats clear of support surfaces and the floor', () => {
  const assets = new Assets(),
    texture = new THREE.Texture();
  const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number) =>
    new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(x, y, z), new THREE.Vector3(sx, sy, sz));
  const supports: THREE.Box3[] = [];
  for (const side of [-1, 1]) {
    const x = side * 3.7;
    supports.push(box(x, 0.25, 3.56, 5.1, 0.13, 1.05), box(x, 0.75, 3.12, 5.35, 0.61, 0.19));
    for (const dx of [-2.6, 2.6]) supports.push(box(x + dx, 0.63, 3.58, 0.15, 0.53, 1.1));
    for (let i = 0; i < 5; i++) supports.push(box(x - 2 + i, 0.49, 3.66, 0.96, 0.25, 0.88));
  }
  try {
    for (const team of teams)
      for (const state of ['idle', 'paused', 'offline'] as const)
        for (let i = 0; i < ROOM.capacity; i++) {
          const c = new Character(assets, agent(state, team), i, texture);
          try {
            for (const reduced of [true, false])
              for (const time of [0, 0.4, 2, 9]) {
                c.tick(time, 1 / 30, reduced);
                c.root.updateMatrixWorld(true);
                const whole = bounds(c.body),
                  label = `${team}/${state}/${i}/${time}`;
                assert.ok(whole.min.y >= 0.8, `${label}: fragment clips supporting surface (${whole.min.y})`);
                assert.ok(
                  whole.min.x >= c.seat.x - 0.5 && whole.max.x <= c.seat.x + 0.5,
                  `${label}: silhouette leaves its local seat slot`,
                );
                c.body.traverse(o => {
                  if (!(o instanceof THREE.Mesh) || !o.visible) return;
                  assert.ok(bounds(o).min.y > 0.035, `${label}: ${o.name} clips floor`);
                  assert.ok(
                    supports.every(surface => !bounds(o).intersectsBox(surface)),
                    `${label}: ${o.name} clips furniture`,
                  );
                });
                assert.equal(c.root.position.x, c.seat.x);
                assert.equal(c.root.position.z, c.seat.z);
              }
          } finally {
            c.dispose();
          }
        }
  } finally {
    assets.dispose();
    texture.dispose();
  }
});

test('desk shells clear chairs and separated manipulators reach above real keyboards', () => {
  const assets = new Assets(),
    texture = new THREE.Texture();
  try {
    for (const team of teams)
      for (let i = 0; i < ROOM.capacity; i++) {
        const c = new Character(assets, agent('working', team, 'synthesis'), i, texture);
        try {
          for (const reduced of [true, false])
            for (const time of [0, 0.2, 1, 8]) {
              c.tick(time, 1 / 30, reduced);
              c.root.updateMatrixWorld(true);
              assert.ok(bounds(c.body).min.y > 0.595, 'the floating shell must clear the chair seat');
              assert.equal(c.root.rotation.y, Math.PI, 'the lens and manipulators face the screen');
              assert.equal(c.root.userData.inactivePose, null);
              assert.equal(c.hands.length, 2, 'typing needs two separated manipulators');
              for (const hand of c.hands) {
                const at = position(hand),
                  extent = bounds(hand);
                assert.ok(
                  at.y >= 1.12 && at.y <= 1.25,
                  `typing manipulator is not at keyboard height (${at.y})`,
                );
                assert.ok(extent.min.y > 1.174, `typing manipulator penetrates the keyboard (${extent.min.y})`);
                assert.ok(
                  Math.abs(at.z - (c.seat.z - 0.75)) < 0.12,
                  'typing must reach the keyboard, not float over the lap',
                );
                assert.ok(Math.abs(at.x - c.seat.x) < 0.335, 'typing stays within keyboard width');
              }
            }
        } finally {
          c.dispose();
        }
      }
  } finally {
    assets.dispose();
    texture.dispose();
  }
});

test('all 6 active station archetypes render distinct expressive poses in both live and braindance modes', () => {
  const assets = new Assets(),
    texture = new THREE.Texture();
  const figures = ACTIVE_ACTIVITY_KINDS.map(kind => {
    const station = CAMPUS_STATIONS.find(s => s.spec.activity === kind)!;
    const st: AgentState = kind === 'ops' ? 'waiting' : 'working';
    return new Character(
      assets,
      { ...agent(st, station.spec.zone, kind), id: `pose-${kind}` },
      station.slot,
      texture,
      station.seat.capacity,
      station.seat,
    );
  });

  try {
    for (const mode of ['live', 'tape'] as const) {
      for (const c of figures) {
        if (mode === 'live') c.tick(1.7, 1 / 30, false);
        else c.poseAt(1_800_000_004_200, false);
        c.root.updateMatrixWorld(true);
        assert.equal(c.root.userData.inactivePose, null);
        assert.ok(bounds(c.body).min.y > 0.55, `${c.activity} (${mode}) stays well clear of floor`);
      }
      const signatures = figures.map(c =>
        JSON.stringify([
          c.body.position.toArray(),
          c.body.rotation.toArray(),
          c.head.rotation.toArray(),
          ...c.hands.map(h => h.position.toArray()),
        ]),
      );
      assert.equal(
        new Set(signatures).size,
        ACTIVE_ACTIVITY_KINDS.length,
        `every active station has a distinct ${mode} silhouette`,
      );
    }

    const byKind = new Map(figures.map(c => [c.activity, c]));
    const synthesis = byKind.get('synthesis')!;
    const reasoning = byKind.get('reasoning')!;
    const research = byKind.get('research')!;
    const tool = byKind.get('tool')!;
    const collab = byKind.get('collab')!;

    assert.ok(
      reasoning.body.position.y > synthesis.body.position.y + 0.15,
      'reasoning elevates into an analytical hover',
    );
    assert.ok(
      research.hands[1].position.y > research.hands[0].position.y + 0.15,
      'research raises an indexing manipulator to scan archive shelves',
    );
    assert.ok(
      tool.hands[1].position.y > tool.hands[0].position.y + 0.15,
      'tool station braces with an asymmetric raised manipulator',
    );
    const beforePulse = tool.hands[1].position.y;
    tool.toolPose(1_800_000_004_200, false);
    assert.ok(tool.hands[1].position.y > beforePulse + 0.1, 'toolPulse surges above baseline rack stance');

    // Holotable spots face inward toward the shared circular table center
    const holoSpec = CAMPUS_STATIONS.find(s => s.spec.id === collab.seat.id)!.spec;
    const zone = collab.seat;
    assert.ok(holoSpec.holotableCenter, 'collab station belongs to a Briefing Holotable');
    const partner = new Character(
      assets,
      { ...agent('working', 'general', 'collab'), id: 'pose-collab-mate' },
      5,
      texture,
      14,
      CAMPUS_STATIONS.find(s => s.spec.id === 'general-holo-1')!.seat,
    );
    try {
      partner.root.updateMatrixWorld(true);
      collab.acknowledge(partner);
      assert.ok(collab.hands[0].position.y > 0.35, 'acknowledged link raises left manipulator');
      assert.ok(zone.kind === 'holotable');
    } finally {
      partner.dispose();
    }
  } finally {
    figures.forEach(c => c.dispose());
    assets.dispose();
    texture.dispose();
  }
});
