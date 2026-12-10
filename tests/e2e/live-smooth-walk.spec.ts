import { expect, test } from '@playwright/test';
import type { OfficeAgent, Team } from '../../src/domain/types.ts';

function makeAgent(
  id: string,
  state: OfficeAgent['state'],
  team: Team = 'general',
  activityKind?: OfficeAgent['activityKind'],
): OfficeAgent {
  return {
    id,
    name: id,
    role: 'Worker',
    team,
    state,
    observedAt: '2026-12-10T04:00:00Z',
    activity: 'Fixture',
    ...(activityKind ? { activityKind } : {}),
  };
}

test('live agents walk in when spawned, walk between tools even with live tape, and show animated Zzz... when inactive', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route('**/favicon.ico', route => route.fulfill({ status: 204, body: '' }));

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/tests/fixtures/engine-camera.html');
  await page.waitForFunction(() => Boolean(window.cameraTest));

  const first = makeAgent('default', 'idle', 'general', 'lounge');
  const spawnedId = `p-${'1'.repeat(32)}`;
  const spawned = makeAgent(spawnedId, 'working', 'general', 'synthesis');

  // 1) Initial idle agent sits at lounge and displays animated Zzz... cue
  await page.evaluate(a => {
    window.cameraTest.office.setMotion(true);
    window.cameraTest.office.update([a], 'office');
  }, first);

  const canvas = page.locator('canvas');
  await expect(canvas).toHaveAttribute('data-sleep-cues', '1');

  const frame1 = await canvas.screenshot();
  await page.waitForTimeout(300);
  const frame2 = await canvas.screenshot();
  expect(frame2.equals(frame1)).toBe(false);

  // 2) Spawning a new agent in live office mode starts near entrance (z ~ 20.2) and walks smoothly to seat
  await page.evaluate(([a, b]) => {
    window.cameraTest.office.update([a, b], 'office');
  }, [first, spawned]);

  const spawnPos = await page.evaluate(id => {
    const list = JSON.parse(window.cameraTest.canvas.dataset.assignments ?? '[]');
    return list.find((item: { id: string }) => item.id === id);
  }, spawnedId);
  expect(spawnPos.z).toBeGreaterThan(17.5);
  expect(spawnPos.pose).toBeNull();

  // Wait until spawned agent reaches its active workstation (all active stations have z <= 18.1 vs entrance z ~ 20.2)
  await expect.poll(async () => page.evaluate(id => {
    const list = JSON.parse(window.cameraTest.canvas.dataset.assignments ?? '[]');
    return list.find((item: { id: string }) => item.id === id)?.z ?? 99;
  }, spawnedId), { timeout: 10_000 }).toBeLessThan(18.5);

  // 3) Switching tool/activity EVEN WITH live tape (rate = 1) walks instead of teleporting
  const deskPos = await page.evaluate(id => {
    const list = JSON.parse(window.cameraTest.canvas.dataset.assignments ?? '[]');
    return list.find((item: { id: string }) => item.id === id);
  }, spawnedId);

  await page.evaluate(([a, b]) => {
    const now = Date.now();
    window.cameraTest.office.setTape({
      atMs: now,
      sampleAtMs: now,
      rate: 1,
      actors: [{ id: b.id, kind: 'session', team: 'general', state: 'working', signal: 'tool', activity: 'tool' }],
    });
    window.cameraTest.office.update([a, { ...b, activityKind: 'tool' }], 'office');
  }, [first, spawned]);

  const immediatelyAfter = await page.evaluate(id => {
    const list = JSON.parse(window.cameraTest.canvas.dataset.assignments ?? '[]');
    return list.find((item: { id: string }) => item.id === id);
  }, spawnedId);
  expect(Math.hypot(immediatelyAfter.x - deskPos.x, immediatelyAfter.z - deskPos.z)).toBeLessThan(0.5);

  await expect.poll(async () => page.evaluate(([id, dx, dz]) => {
    const list = JSON.parse(window.cameraTest.canvas.dataset.assignments ?? '[]');
    const item = list.find((x: { id: string }) => x.id === id);
    return item ? Math.hypot(item.x - dx, item.z - dz) : 0;
  }, [spawnedId, deskPos.x, deskPos.z] as const), { timeout: 10_000 }).toBeGreaterThan(1.0);

  // When all agents are working, sleep cues disappear
  await page.evaluate(([a, b]) => {
    window.cameraTest.office.update([{ ...a, state: 'working', activityKind: 'synthesis' }, { ...b, activityKind: 'tool' }], 'office');
  }, [first, spawned]);
  await expect(canvas).toHaveAttribute('data-sleep-cues', '0');

  expect(errors).toEqual([]);
});
