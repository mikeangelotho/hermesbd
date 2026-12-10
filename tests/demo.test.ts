import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVE_ACTIVITY_KINDS,
  ACTIVITY_KINDS,
  REST_ACTIVITY_KINDS,
  isActiveActivity,
  isActivityKind,
  isRestActivity,
} from '../src/domain/types.ts';
import { parseSnapshot } from '../src/domain/snapshot.ts';

const feature = await import('../src/domain/demo.ts').catch(() => ({})) as Record<string, (...args: any[]) => any>;

test('demo fixtures are explicit, deterministic, and distinct from live telemetry', () => {
  assert.equal(typeof feature.demoSnapshot, 'function', 'demo not implemented');
  const a = feature.demoSnapshot(0);
  const b = feature.demoSnapshot(1);
  assert.equal(a.mode, 'demo');
  assert.equal(a.agents.length, 33);
  assert.equal(new Set(a.agents.map((x: any) => x.id)).size, 33);
  assert.ok(a.agents.some((x: any) => x.state === 'working'));
  assert.ok(a.agents.some((x: any) => x.state === 'idle'));
  assert.ok(a.agents.some((x: any) => x.state === 'blocked'), 'the demo must exercise blocked states');
  assert.notDeepEqual(a.agents.map((x: any) => x.state), b.agents.map((x: any) => x.state));
  assert.notDeepEqual(a.agents.map((x: any) => x.activityKind), b.agents.map((x: any) => x.activityKind));

  for (const step of [0, 1, 2, 5, 9, -3]) {
    const snap = parseSnapshot(feature.demoSnapshot(step));
    assert.equal(snap.agents.length, 33);
    const seenKinds = new Set<string>();
    for (const agent of snap.agents) {
      assert.ok(isActivityKind(agent.activityKind), `missing valid activityKind on ${agent.id}`);
      seenKinds.add(agent.activityKind);
      assert.match(agent.activity, /^Simulated /);
      assert.match(agent.activity, /No (?:live agent run|model request is made)\.$/);
      if (agent.state === 'working') {
        assert.ok(isActiveActivity(agent.activityKind), `${agent.id} working must use active station`);
      } else if (agent.state === 'waiting' || agent.state === 'blocked') {
        assert.equal(agent.activityKind, 'ops');
      } else {
        assert.ok(isRestActivity(agent.activityKind), `${agent.id} ${agent.state} must use rest station`);
      }
    }
    for (const kind of ACTIVITY_KINDS) {
      assert.ok(seenKinds.has(kind), `step ${step} should showcase ${kind} (${ACTIVE_ACTIVITY_KINDS.length}+${REST_ACTIVITY_KINDS.length})`);
    }
  }
});
