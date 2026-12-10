import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createDataTrails } from '../src/scene/data-trails.ts';
import { Character } from '../src/scene/character.ts';
import { Assets } from '../src/scene/room.ts';
import { boundsFor, planCampus } from '../src/scene/campus.ts';
import { campusCamera } from '../src/scene/campus-camera.ts';
import { createTapeCues, inCueWindow } from '../src/scene/tape-cues.ts';
import { traceAgents, type TraceActor, type TraceFrame } from '../src/domain/trace.ts';

test('rewinding a trail buffer erases future particles rather than resurrecting them when time catches up', () => {
  const effect = createDataTrails(2),
    head = new THREE.Group(),
    subjects = [{ head, hands: [] }];
  try {
    effect.update(25, subjects, false);
    head.position.x = 2;
    effect.update(25.2, subjects, false);
    assert.ok(effect.active > 0, 'positive control: a moving head writes a real trail');
    effect.update(10, subjects, false);
    effect.update(25.22, subjects, false);
    assert.equal(effect.active, 0, 'an erased future cannot reappear');
    head.position.x = 3;
    effect.update(25.4, subjects, false);
    assert.ok(effect.active > 0, 'real movement can emit on the new clock');
    effect.update(25.5, subjects, true);
    assert.equal(effect.points.geometry.drawRange.count, 2, 'a held picture submits only the head and chest halos');
  } finally {
    effect.dispose();
  }
});

test('removing a future subject also invalidates its unconditional halo draws on return to live', () => {
  const effect = createDataTrails(2),
    a = new THREE.Group(),
    b = new THREE.Group();
  try {
    const lone = [{ head: a, hands: [] }];
    effect.update(10, [...lone, { head: b, hands: [] }], false);
    const kind = effect.points.geometry.attributes.aKind;
    assert.ok(kind.getX(2) > 0.5 && kind.getX(3) > 0.5, 'both halo slots for the second actor were real');
    effect.update(2, lone, true);
    effect.update(2.1, lone, false);
    assert.ok(kind.getX(2) < 0.5 && kind.getX(3) < 0.5, 'removed actors must not leave immortal additive halos');
  } finally {
    effect.dispose();
  }
});

test('the sampled working motion follows a stable participant, not its seat index', () => {
  const assets = new Assets(),
    tex = new THREE.Texture();
  const make = (id: string, seat: number) =>
    new Character(
      assets,
      { id, team: 'general', state: 'working', name: 'Fixture', role: 'Fixture', activity: '', observedAt: '' },
      seat,
      tex,
    );
  const a = make('p-' + '1'.repeat(32), 0),
    moved = make('p-' + '1'.repeat(32), 3),
    b = make('p-' + '2'.repeat(32), 0);
  const hands = (c: Character) => c.hands.map(h => h.position.toArray());
  try {
    for (const c of [a, moved, b]) c.poseAt(1_800_000_012_345, false);
    assert.deepEqual(hands(a), hands(moved));
    assert.notDeepEqual(hands(a), hands(b));
    a.poseAt(1_800_000_012_345, true);
    const still = hands(a);
    a.poseAt(1_800_000_019_123, true);
    assert.deepEqual(hands(a), still);
  } finally {
    for (const c of [a, moved, b]) c.dispose();
    assets.dispose();
    tex.dispose();
  }
});

test('scrubbing A -> B -> A across multi-activity frames reproduces exact stations, matrices and bounded cues', () => {
  const assets = new Assets();
  assets.texture = () => {
    const t = new THREE.CanvasTexture({ width: 256, height: 80 } as HTMLCanvasElement);
    assets.textures.add(t);
    return t;
  };
  const shadow = new THREE.Texture();
  const cues = createTapeCues(assets);
  const scene = new THREE.Group();
  scene.add(cues.group);

  const id1 = `p-${'1'.repeat(32)}`;
  const id2 = `p-${'2'.repeat(32)}`;
  const id3 = `p-${'3'.repeat(32)}`;
  const tA = 1_800_000_000_000;
  const tB = tA + 15_000;

  const frameA: TraceFrame = {
    atMs: tA,
    coverage: 'verified',
    actors: [
      { id: id1, kind: 'session', team: 'general', state: 'working', signal: 'presence' },
      { id: id2, kind: 'session', team: 'science', state: 'working', signal: 'presence', activity: 'reasoning' },
      { id: id3, kind: 'session', team: 'development', state: 'waiting', signal: 'presence', activity: 'ops' },
    ],
  };

  const frameB: TraceFrame = {
    atMs: tB,
    coverage: 'verified',
    actors: [
      { id: id1, kind: 'session', team: 'general', state: 'working', signal: 'presence', activity: 'collab' },
      { id: id2, kind: 'subagent', team: 'general', state: 'working', signal: 'presence', parentId: id1, activity: 'collab' },
      { id: id3, kind: 'session', team: 'development', state: 'working', signal: 'tool', activity: 'tool' },
    ],
  };

  const figures = new Map<string, Character>();
  const applyFrame = (frame: TraceFrame, cursorMs: number) => {
    const plan = planCampus(traceAgents(frame));
    const activeIds = new Set(plan.assignments.map(x => x.agent.id));
    figures.forEach((c, id) => {
      if (!activeIds.has(id)) {
        c.dispose();
        figures.delete(id);
      }
    });
    for (const a of plan.assignments) {
      const existing = figures.get(a.agent.id);
      if (existing) existing.updateSeat(a.agent, a.seat, true);
      else {
        const c = new Character(assets, a.agent, a.slot, shadow, a.seat.capacity, a.seat);
        figures.set(a.agent.id, c);
        scene.add(c.root);
      }
    }
    const pose = campusCamera(plan.bounds, 1280, 720);
    const cam = new THREE.PerspectiveCamera(pose.fov, pose.aspect, 0.1, 2000);
    cam.position.fromArray(pose.position);
    cam.lookAt(new THREE.Vector3(...pose.target));
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);

    figures.forEach(c => c.poseAt(cursorMs, false));
    cues.bind(frame.actors, figures);
    const show = inCueWindow({ atMs: cursorMs, rate: 0, actors: frame.actors, sampleAtMs: frame.atMs }, cursorMs);
    cues.draw(show, cursorMs, false, cam, 1280, 720, 'all');
    scene.updateMatrixWorld(true);

    const visibleCaptions: string[] = [];
    cues.group.traverse(o => {
      if (o instanceof THREE.Sprite && cues.group.visible && o.visible) {
        visibleCaptions.push((o.material as THREE.SpriteMaterial).map?.name ?? '');
      }
    });
    const dump = [...figures.entries()].map(([id, c]) => {
      const mats: number[][] = [];
      c.root.traverse(o => mats.push([...o.matrixWorld.elements]));
      return [id, c.seat.id, mats];
    });
    return { dump, visibleCaptions, Bounds: boundsFor(plan.rooms) };
  };

  try {
    const snapA1 = applyFrame(frameA, tA + 900);
    // Baseline presence (id1) emits NO caption, while explicit reasoning & ops emit instrument tags!
    assert.ok(snapA1.visibleCaptions.includes('Reasoning'));
    assert.ok(snapA1.visibleCaptions.includes('Ops queue'));
    assert.ok(!snapA1.visibleCaptions.includes('Drafting'), 'unannotated presence must not invent Drafting caption');
    assert.ok(snapA1.visibleCaptions.length <= 3);

    const snapB = applyFrame(frameB, tB + 900);
    assert.ok(snapB.visibleCaptions.includes('Link active'));
    assert.ok(snapB.visibleCaptions.includes('Tool pulse'));
    assert.notDeepEqual(snapB.dump, snapA1.dump, 'frame B moves agents to holotable and terminal rack');
    assert.deepEqual(snapB.Bounds, snapA1.Bounds, 'campus bounds never mutate while scrubbing');

    const snapA2 = applyFrame(frameA, tA + 900);
    assert.deepEqual(snapA2.dump, snapA1.dump, 'A -> B -> A reproduces identical world matrices');
    assert.deepEqual(snapA2.visibleCaptions, snapA1.visibleCaptions);

    // Also verify baseline presence-only frame produces zero captions
    const plainActors: TraceActor[] = [{ id: id1, kind: 'session', team: 'general', state: 'working', signal: 'presence' }];
    cues.bind(plainActors, figures);
    assert.equal(inCueWindow({ atMs: tA + 5000, rate: 0, actors: plainActors, sampleAtMs: tA }, tA + 5000), false);
  } finally {
    figures.forEach(c => c.dispose());
    cues.dispose();
    assets.dispose();
    shadow.dispose();
  }
});
