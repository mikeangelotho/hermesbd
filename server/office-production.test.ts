import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import type { OfficeSnapshot } from '../src/domain/types.ts';
import { createDisplayWaker } from './display-wake.ts';
import { validateSnapshot } from './office-api.ts';
import { createOfficeHttpServer, loadDistAssets, startOfficeProduction } from './office-production.ts';
import { mergePeerSnapshots, parsePeerList, parsePeerTarget } from './peer-office.ts';
import { hasRecordedActivity } from './recording.ts';

function makeDist(t: test.TestContext): string {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'office-prod-dist-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Office Hours</title><script type="module" src="/assets/index-abc.js"></script>');
  writeFileSync(join(dir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  writeFileSync(join(dir, 'assets', 'index-abc.js'), 'console.log("ok");');
  writeFileSync(join(dir, 'assets', 'index-abc.css'), 'body{}');
  return dir;
}

function fakeSnapshot(): OfficeSnapshot {
  return {
    schemaVersion: 1, mode: 'live', source: 'Local Hermes status bridge',
    observedAt: '2026-11-26T12:00:00.000Z', pollIntervalMs: 30_000,
    sourceHealth: 'connected', agents: [], warnings: [],
  };
}

function invoke(server: http.Server, opts: {
  method?: string; url: string; headers?: Record<string, string | string[]>;
  localAddress: string; localPort: number; remoteAddress: string;
}) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const rawHeaders: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(opts.headers ?? {})) rawHeaders[k.toLowerCase()] = Array.isArray(v) ? v : [v];
    const req = Object.assign(new EventEmitter(), {
      method: opts.method ?? 'GET',
      url: opts.url,
      headers: Object.fromEntries(Object.entries(rawHeaders).map(([k, v]) => [k, v[0]])),
      headersDistinct: rawHeaders,
      socket: { localAddress: opts.localAddress, localPort: opts.localPort, remoteAddress: opts.remoteAddress },
    }) as unknown as http.IncomingMessage;
    const headers: Record<string, unknown> = {};
    let body = '';
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      destroyed: false,
      setHeader(name: string, value: unknown) { headers[name.toLowerCase()] = value; },
      end(chunk?: Buffer | string) {
        if (chunk !== undefined) body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk;
        resolve({ status: res.statusCode, headers, body });
      },
    }) as unknown as http.ServerResponse;
    try { server.emit('request', req, res); } catch (e) { reject(e); }
  });
}

test('loadDistAssets loads only allowlisted compiled files and rejects unexpected files', async t => {
  const dir = makeDist(t);
  const assets = await loadDistAssets(dir);
  assert.deepEqual([...assets.keys()].sort(), ['/', '/assets/index-abc.css', '/assets/index-abc.js', '/favicon.svg']);
  writeFileSync(join(dir, 'assets', 'secret.env'), 'SECRET=1');
  await assert.rejects(loadDistAssets(dir), /Unexpected asset file/);
});

test('Mesh HTTP server enforces exact socket, Host, X-Office-Read, Origin, and interfacePresent', async t => {
  const dir = makeDist(t);
  const assets = await loadDistAssets(dir);
  let present = true;
  const server = createOfficeHttpServer({
    mode: 'mesh', host: '100.96.0.1', port: 3002, assets,
    interfacePresent: () => present,
    readStatus: async () => ({ status: 200, value: fakeSnapshot() }),
    readHistory: () => ({ version: 1, startMs: 0, endMs: 1000, cadenceMs: 15000, firstMs: null, lastMs: null, frames: [] }),
  });

  // Authorized Mesh peer HTML HEAD includes signature
  const head = await invoke(server, {
    method: 'HEAD', url: '/?view=ambient', localAddress: '100.96.0.1', localPort: 3002, remoteAddress: '100.96.0.2',
    headers: { host: '100.96.0.1:3002', accept: 'text/html' },
  });
  assert.equal(head.status, 200);
  assert.equal(head.headers['x-hermes-office-mesh'], 'office-mesh-v1');
  assert.equal(head.headers['cache-control'], 'no-store');
  assert.equal(head.body, '');

  // LAN/Wi-Fi peer rejected (403)
  const lan = await invoke(server, {
    url: '/', localAddress: '100.96.0.1', localPort: 3002, remoteAddress: '192.168.1.50',
    headers: { host: '100.96.0.1:3002' },
  });
  assert.equal(lan.status, 403);

  // Missing X-Office-Read rejected on private API (403)
  const unmarked = await invoke(server, {
    url: '/api/office', localAddress: '100.96.0.1', localPort: 3002, remoteAddress: '100.96.0.2',
    headers: { host: '100.96.0.1:3002', origin: 'http://100.96.0.1:3002' },
  });
  assert.equal(unmarked.status, 403);

  // Authorized private API read works with X-Office-Read: 1
  const okApi = await invoke(server, {
    url: '/api/office', localAddress: '100.96.0.1', localPort: 3002, remoteAddress: '100.96.0.2',
    headers: { host: '100.96.0.1:3002', origin: 'http://100.96.0.1:3002', 'x-office-read': '1' },
  });
  assert.equal(okApi.status, 200);
  assert.equal(JSON.parse(okApi.body).sourceHealth, 'connected');
  assert.equal(okApi.headers['cross-origin-resource-policy'], 'same-origin');

  // Cross-origin rejected (403), POST rejected (405), unknown file rejected (404), bad query rejected (400)
  assert.equal((await invoke(server, {
    url: '/api/office', localAddress: '100.96.0.1', localPort: 3002, remoteAddress: '100.96.0.2',
    headers: { host: '100.96.0.1:3002', origin: 'http://evil.example', 'x-office-read': '1' },
  })).status, 403);
  assert.equal((await invoke(server, {
    method: 'POST', url: '/api/office', localAddress: '100.96.0.1', localPort: 3002, remoteAddress: '100.96.0.2',
    headers: { host: '100.96.0.1:3002', 'x-office-read': '1' },
  })).status, 405);
  assert.equal((await invoke(server, {
    url: '/package.json', localAddress: '100.96.0.1', localPort: 3002, remoteAddress: '100.96.0.2',
    headers: { host: '100.96.0.1:3002' },
  })).status, 404);
  assert.equal((await invoke(server, {
    url: '/api/office/history?end=notanumber', localAddress: '100.96.0.1', localPort: 3002, remoteAddress: '100.96.0.2',
    headers: { host: '100.96.0.1:3002', 'x-office-read': '1' },
  })).status, 400);

  // Interface disappears -> immediately 403
  present = false;
  assert.equal((await invoke(server, {
    url: '/api/office', localAddress: '100.96.0.1', localPort: 3002, remoteAddress: '100.96.0.2',
    headers: { host: '100.96.0.1:3002', 'x-office-read': '1' },
  })).status, 403);
});

test('startOfficeProduction binds loopback, records to isolated SQLite archive, and stops cleanly', async t => {
  const dir = makeDist(t);
  const historyParent = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'office-prod-hist-'));
  const historyDir = join(historyParent, 'archive');

  // Reserve a free ephemeral port on 127.0.0.1
  const probe = http.createServer().listen(0, '127.0.0.1');
  await new Promise<void>(r => probe.once('listening', r));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>(r => probe.close(() => r()));

  const nowSnapshot = () => ({ ...fakeSnapshot(), observedAt: new Date().toISOString() });
  const svc = await startOfficeProduction({
    root: dir,
    distDir: dir,
    port,
    env: { ...process.env, OFFICE_HISTORY_DIR: historyDir },
    collect: async () => nowSnapshot(),
    collectRecording: async () => ({ snapshot: nowSnapshot(), meters: {} }),
    detectMeshAddress: () => null,
    meshPollMs: 0,
  });

  try {
    assert.equal(svc.recordingActive, true);
    assert.equal(svc.meshHost, null);

    const headRes = await fetch(`http://127.0.0.1:${port}/`, { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('x-hermes-office-desktop'), 'office-hours-desktop-v1');

    const statusRes = await fetch(`http://127.0.0.1:${port}/api/office`);
    assert.equal(statusRes.status, 200);
    assert.equal((await statusRes.json()).sourceHealth, 'connected');

    // Initial async sample lands shortly after start()
    let hist: { version: number; frames: Array<{ coverage: string }> } | undefined;
    for (let i = 0; i < 20; i++) {
      const histRes = await fetch(`http://127.0.0.1:${port}/api/office/history`);
      assert.equal(histRes.status, 200);
      hist = await histRes.json();
      if (hist && hist.frames.length >= 1) break;
      await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(hist?.version, 1);
    assert.equal(hist?.frames.at(-1)?.coverage, 'verified');
  } finally {
    await svc.close();
    rmSync(historyParent, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('office-service CLI parser accepts custom ports from CLI or env and rejects invalid values', () => {
  const scriptUrl = new URL('../scripts/office-service.mjs', import.meta.url).href;
  const runParse = (args: string[], env: Record<string, string>) => JSON.parse(execFileSync(
    process.execPath,
    ['--input-type=module', '-e', `import { parseServiceArgs } from ${JSON.stringify(scriptUrl)}; console.log(JSON.stringify(parseServiceArgs(${JSON.stringify(args)}, ${JSON.stringify(env)})));`],
    { encoding: 'utf8', windowsHide: true },
  ));
  assert.deepEqual(runParse([], {}), { port: 3002, useLogFile: false, open: false, wakeDisplay: true, peers: [] });
  assert.deepEqual(runParse(['--log', '--open', '--port', '4000', '--peer', '100.96.0.2:4000'], {}), {
    port: 4000, useLogFile: true, open: true, wakeDisplay: true, peers: ['http://100.96.0.2:4000'],
  });
  assert.deepEqual(runParse(['--no-wake-display'], {}), { port: 3002, useLogFile: false, open: false, wakeDisplay: false, peers: [] });
  assert.deepEqual(runParse(['--wake-display'], { OFFICE_WAKE_DISPLAY: '0' }), { port: 3002, useLogFile: false, open: false, wakeDisplay: true, peers: [] });
  assert.deepEqual(runParse(['--port=4500'], { OFFICE_PORT: '3999', OFFICE_WAKE_DISPLAY: '0', OFFICE_PEERS: '100.96.0.2:4000' }), {
    port: 4500, useLogFile: false, open: false, wakeDisplay: false, peers: ['http://100.96.0.2:4000'],
  });
  assert.deepEqual(runParse([], { OFFICE_PORT: '4100', PORT: '4200' }), { port: 4100, useLogFile: false, open: false, wakeDisplay: true, peers: [] });
  assert.deepEqual(runParse([], { PORT: '4200' }), { port: 4200, useLogFile: false, open: false, wakeDisplay: true, peers: [] });
  assert.throws(() => runParse(['--port', '0'], {}), /Invalid port/);
  assert.throws(() => runParse(['--port', '65536'], {}), /Invalid port/);
  assert.throws(() => runParse(['--port', 'abc'], {}), /Invalid port/);
  assert.throws(() => runParse(['--unknown'], {}), /Usage:/);
});

test('allowCanonicalArchive enables recording on a custom production port when OFFICE_HISTORY_DIR is unset', async t => {
  const dir = makeDist(t);
  const localAppData = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'office-prod-canon-'));
  t.after(() => rmSync(localAppData, { recursive: true, force: true, maxRetries: 3 }));

  const probe = http.createServer().listen(0, '127.0.0.1');
  await new Promise<void>(r => probe.once('listening', r));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>(r => probe.close(() => r()));

  const nowSnapshot = () => ({ ...fakeSnapshot(), observedAt: new Date().toISOString() });
  const env: NodeJS.ProcessEnv = { ...process.env, LOCALAPPDATA: localAppData, XDG_DATA_HOME: localAppData };
  delete env.OFFICE_HISTORY_DIR;

  const svc = await startOfficeProduction({
    root: dir,
    distDir: dir,
    port,
    env,
    allowCanonicalArchive: true,
    collect: async () => nowSnapshot(),
    collectRecording: async () => ({ snapshot: nowSnapshot(), meters: {} }),
    detectMeshAddress: () => null,
    meshPollMs: 0,
  });

  try {
    assert.equal(svc.recordingActive, true);
  } finally {
    await svc.close();
  }
});

test('hasRecordedActivity and createDisplayWaker trigger once per cooldown only on active frames', async () => {
  assert.equal(hasRecordedActivity({ atMs: 1, coverage: 'unknown', actors: [{ id: 'a', kind: 'profile', team: 'general', state: 'working', signal: 'presence' }] }), false);
  assert.equal(hasRecordedActivity({ atMs: 1, coverage: 'verified', actors: [{ id: 'a', kind: 'profile', team: 'general', state: 'idle', signal: 'presence' }] }), false);
  assert.equal(hasRecordedActivity({ atMs: 1, coverage: 'verified', actors: [{ id: 'a', kind: 'profile', team: 'general', state: 'working', signal: 'presence' }] }), true);
  assert.equal(hasRecordedActivity({ atMs: 1, coverage: 'partial', actors: [{ id: 'a', kind: 'profile', team: 'general', state: 'waiting', signal: 'presence' }] }), true);

  let clock = 1_000;
  let wakes = 0;
  let errors = 0;
  const waker = createDisplayWaker({
    cooldownMs: 30_000,
    now: () => clock,
    wake: async () => {
      wakes += 1;
      if (wakes === 2) throw new Error('wake failed');
    },
    onError: () => { errors += 1; },
  });

  assert.equal(waker.trigger(), true);
  assert.equal(waker.trigger(), false);
  await new Promise(r => setTimeout(r, 10));
  clock = 20_000;
  assert.equal(waker.trigger(), false);
  clock = 31_000;
  assert.equal(waker.trigger(), true);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(wakes, 2);
  assert.equal(errors, 1);
});

test('startOfficeProduction triggers wake only when agent activity is recorded', async t => {
  const dir = makeDist(t);
  const localAppData = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'office-prod-wake-'));
  t.after(() => rmSync(localAppData, { recursive: true, force: true, maxRetries: 3 }));

  const probe = http.createServer().listen(0, '127.0.0.1');
  await new Promise<void>(r => probe.once('listening', r));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>(r => probe.close(() => r()));

  const env: NodeJS.ProcessEnv = { ...process.env, LOCALAPPDATA: localAppData, XDG_DATA_HOME: localAppData };
  delete env.OFFICE_HISTORY_DIR;

  let state: 'idle' | 'working' = 'idle';
  let wakeCount = 0;
  const buildBundle = () => {
    const at = new Date().toISOString();
    const snapshot: OfficeSnapshot = {
      ...fakeSnapshot(),
      observedAt: at,
      agents: [{
        id: 'default',
        name: 'Hermes',
        role: 'General assistant',
        team: 'general',
        state,
        observedAt: at,
        activity: state === 'working'
          ? 'Current turn lease or fresh running worker observed.'
          : 'Native profile readable; no verified in-flight work.',
      }],
    };
    return { snapshot, meters: {} };
  };
  const svc = await startOfficeProduction({
    root: dir,
    distDir: dir,
    port,
    env,
    allowCanonicalArchive: true,
    wakeDisplay: true,
    wake: async () => { wakeCount += 1; },
    collect: async () => buildBundle().snapshot,
    collectRecording: async () => buildBundle(),
    detectMeshAddress: () => null,
    meshPollMs: 0,
  });

  try {
    await new Promise(r => setTimeout(r, 150));
    assert.equal(wakeCount, 0, 'idle observation must not wake the display');
  } finally {
    await svc.close();
  }

  state = 'working';
  const svc2 = await startOfficeProduction({
    root: dir,
    distDir: dir,
    port,
    env,
    allowCanonicalArchive: true,
    wakeDisplay: true,
    wake: async () => { wakeCount += 1; },
    collect: async () => buildBundle().snapshot,
    collectRecording: async () => buildBundle(),
    detectMeshAddress: () => null,
    meshPollMs: 0,
  });

  try {
    for (let i = 0; i < 20 && wakeCount === 0; i++) await new Promise(r => setTimeout(r, 25));
    assert.equal(wakeCount, 1, 'working observation triggers display wake-up');
  } finally {
    await svc2.close();
  }
});

test('peer-office merges remote Mesh snapshots under dev-laptop and records/wakes on peer work', async t => {
  assert.equal(parsePeerTarget('100.96.0.2:4000'), 'http://100.96.0.2:4000');
  assert.equal(parsePeerTarget('http://100.96.0.2:3002/?view=ambient'), 'http://100.96.0.2:3002');
  assert.deepEqual(parsePeerList(['none', '100.96.0.2:4000, http://100.96.0.2:4000']), ['http://100.96.0.2:4000']);
  assert.throws(() => parsePeerTarget('192.168.1.10:4000'), /Mesh IPv4/);

  const at = new Date().toISOString();
  const local: OfficeSnapshot = {
    ...fakeSnapshot(),
    observedAt: at,
    agents: [{
      id: 'default', name: 'Hermes', role: 'General assistant', team: 'general',
      state: 'idle', observedAt: at, activity: 'Native profile readable; no verified in-flight work.',
    }],
  };
  const remotePid = `p-${'a'.repeat(32)}`;
  const remote: OfficeSnapshot = {
    ...fakeSnapshot(),
    observedAt: at,
    agents: [{
      id: 'default', name: 'Hermes', role: 'General assistant', team: 'general',
      state: 'working', observedAt: at, activity: 'Current turn lease or fresh running worker observed.', activeSessions: 1,
    }],
    participants: [{
      id: remotePid, kind: 'session', profileId: 'default', name: 'Session AAAAAA',
      role: 'Active session', activity: 'Verified in-flight work.', state: 'working', team: 'general',
      observedAt: at, activityKind: 'tool',
    }],
  };

  const merged = validateSnapshot(mergePeerSnapshots(local, [{ origin: 'http://100.96.0.2:4000', snapshot: remote }]));
  assert.equal(merged.sourceHealth, 'connected');
  assert.deepEqual(merged.agents.map(a => [a.id, a.team, a.state]), [
    ['default', 'general', 'idle'],
    ['dev-laptop', 'development', 'working'],
  ]);
  assert.equal(merged.participants?.length, 1);
  assert.equal(merged.participants![0].profileId, 'dev-laptop');
  assert.equal(merged.participants![0].team, 'development');
  assert.equal(merged.participants![0].activityKind, 'tool');
  assert.notEqual(merged.participants![0].id, remotePid);

  const degraded = validateSnapshot(mergePeerSnapshots(local, [{ origin: 'http://100.96.0.2:4000', snapshot: null }]));
  assert.equal(degraded.sourceHealth, 'degraded');
  assert.equal(degraded.agents[1].id, 'dev-laptop');
  assert.equal(degraded.agents[1].state, 'offline');

  const dir = makeDist(t);
  const localAppData = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'office-prod-peer-'));
  t.after(() => rmSync(localAppData, { recursive: true, force: true, maxRetries: 3 }));
  const probe = http.createServer().listen(0, '127.0.0.1');
  await new Promise<void>(r => probe.once('listening', r));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>(r => probe.close(() => r()));

  let wakes = 0;
  const env: NodeJS.ProcessEnv = { ...process.env, LOCALAPPDATA: localAppData, XDG_DATA_HOME: localAppData };
  delete env.OFFICE_HISTORY_DIR;

  const svc = await startOfficeProduction({
    root: dir,
    distDir: dir,
    port,
    env,
    allowCanonicalArchive: true,
    wakeDisplay: true,
    wake: async () => { wakes += 1; },
    peers: ['http://100.96.0.2:4000'],
    fetchPeer: async () => remote,
    collect: async () => local,
    collectRecording: async () => ({ snapshot: local, meters: {} }),
    detectMeshAddress: () => null,
    meshPollMs: 0,
  });

  try {
    for (let i = 0; i < 20 && wakes === 0; i++) await new Promise(r => setTimeout(r, 25));
    assert.equal(wakes, 1, 'remote Mesh peer working activity triggers wake');
    const res = await fetch(`http://127.0.0.1:${port}/api/office`);
    const body = validateSnapshot(await res.json());
    assert.equal(body.agents.length, 2);
    assert.equal(body.participants?.[0].profileId, 'dev-laptop');
  } finally {
    await svc.close();
  }
});
