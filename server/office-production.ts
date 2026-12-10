import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { BlockList, isIP, isIPv4 } from 'node:net';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { OfficeSnapshot } from '../src/domain/types.ts';
import { isMeshIPv4, meshAddress } from './mesh-address.ts';
import { createBridgeCollector, validateSnapshot } from './office-api.ts';
import { desktopDirectory, openHistory, type HistoryArchive, type HistoryQuery, type ReadHistory } from './history.ts';
import { createDisplayWaker } from './display-wake.ts';
import { fetchPeerSnapshot, mergePeerSnapshots, parsePeerList, type PeerObservation } from './peer-office.ts';
import { createRecorder, hasRecordedActivity } from './recording.ts';

export type StaticAsset = { body: Buffer; type: string };
export type StaticAssetMap = ReadonlyMap<string, StaticAsset>;
export type ListenerMode = 'loopback' | 'mesh';

export interface OfficeHttpServerOptions {
  mode: ListenerMode;
  host: string;
  port: number;
  assets: StaticAssetMap;
  readStatus: () => Promise<{ status: number; value: OfficeSnapshot }>;
  readHistory: (query: HistoryQuery, nowMs: number) => unknown;
  interfacePresent?: () => boolean;
  now?: () => number;
}

export interface OfficeProductionOptions {
  root: string;
  distDir?: string;
  port?: number;
  env?: NodeJS.ProcessEnv;
  collect?: (signal?: AbortSignal) => Promise<unknown>;
  collectRecording?: (signal?: AbortSignal) => Promise<unknown>;
  detectMeshAddress?: () => string | null;
  meshPollMs?: number;
  enableRecording?: boolean;
  allowCanonicalArchive?: boolean;
  wakeDisplay?: boolean;
  wake?: () => Promise<void>;
  peers?: string[];
  fetchPeer?: (origin: string, signal?: AbortSignal) => Promise<OfficeSnapshot | null>;
  onLog?: (message: string) => void;
}

const ASSET_PATH = /^(?:\/|\/favicon\.svg|\/assets\/[\w-]+\.(?:js|css))$/;
const UI_FIELD = /^(?:view=(?:ambient|editor|standalone|embedded|hero)|embed=[01]|source=(?:live|demo)|team=(?:all|general|studio|development|game|science))$/;
const MIME_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
};
const JSON_TYPE = 'application/json; charset=utf-8';
const MAX_ICON_BYTES = 32 * 1024;
const MAX_ASSET_BYTES = 16 * 1024 * 1024;
const SOURCE = 'Local Hermes status bridge';

const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

function unavailableSnapshot(): OfficeSnapshot {
  return {
    schemaVersion: 1, mode: 'live', source: SOURCE, observedAt: new Date().toISOString(),
    pollIntervalMs: 30_000, sourceHealth: 'unavailable', agents: [],
    warnings: ['Hermes status storage is unavailable.'],
  };
}

function insideDir(rootReal: string, fileReal: string): boolean {
  return fileReal === rootReal || fileReal.startsWith(rootReal + sep);
}

async function readCheckedAsset(rootReal: string, filePath: string, maxBytes: number): Promise<Buffer> {
  const st = await lstat(filePath);
  if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > maxBytes) {
    throw new Error(`Invalid production asset: ${filePath}`);
  }
  const real = await realpath(filePath);
  if (!insideDir(rootReal, real)) throw new Error(`Asset escapes dist directory: ${filePath}`);
  return readFile(real);
}

/** Load only the allowlisted compiled production files into memory; never resolve HTTP paths on disk. */
export async function loadDistAssets(distDir: string): Promise<Map<string, StaticAsset>> {
  const rootReal = await realpath(resolve(distDir));
  const assets = new Map<string, StaticAsset>();

  assets.set('/', { body: await readCheckedAsset(rootReal, join(rootReal, 'index.html'), MAX_ASSET_BYTES), type: MIME_TYPES.html });
  assets.set('/favicon.svg', { body: await readCheckedAsset(rootReal, join(rootReal, 'favicon.svg'), MAX_ICON_BYTES), type: MIME_TYPES.svg });

  const assetsDir = join(rootReal, 'assets');
  const assetsStat = await lstat(assetsDir);
  if (!assetsStat.isDirectory() || assetsStat.isSymbolicLink()) throw new Error('Invalid dist/assets directory');
  const entries = await readdir(assetsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) throw new Error(`Unexpected entry in dist/assets: ${entry.name}`);
    const match = /^[\w-]+\.(js|css)$/.exec(entry.name);
    if (!match) throw new Error(`Unexpected asset file in dist/assets: ${entry.name}`);
    const key = `/assets/${entry.name}`;
    const body = await readCheckedAsset(rootReal, join(assetsDir, entry.name), MAX_ASSET_BYTES);
    assets.set(key, { body, type: MIME_TYPES[match[1]] });
  }

  if (!assets.has('/') || ![...assets.keys()].some(key => key.endsWith('.js'))) {
    throw new Error('Incomplete production build in dist/');
  }
  return assets;
}

// Unlike req.headers.host, headersDistinct never silently discards duplicate Host/Origin headers.
function singleHeader(req: IncomingMessage, name: string): string | undefined | null {
  const values = req.headersDistinct[name];
  return values === undefined ? undefined : values.length === 1 ? values[0] : null;
}

function parseHistoryQuery(query: string | undefined): HistoryQuery | null {
  if (query === undefined) return {};
  if (query.length > 22) return null;
  const match = /^(end|after)=(0|[1-9]\d{0,15})$/.exec(query);
  if (!match || Number(match[2]) > 8_640_000_000_000_000) return null;
  return match[1] === 'end' ? { end: Number(match[2]) } : { after: Number(match[2]) };
}

function fail(res: ServerResponse, status: number, allow?: string) {
  res.statusCode = status;
  if (allow) res.setHeader('Allow', allow);
  res.setHeader('Content-Type', JSON_TYPE);
  res.end(JSON.stringify({ error: http.STATUS_CODES[status] }));
}

export function createStatusReader(collect: () => Promise<unknown>, now = Date.now) {
  type Entry = { status: number; value: OfficeSnapshot; expiresAt: number };
  let cached: Entry | undefined;
  let inflight: Promise<Entry> | undefined;
  return (): Promise<{ status: number; value: OfficeSnapshot }> => {
    if (cached && now() < cached.expiresAt) return Promise.resolve({ status: cached.status, value: cached.value });
    if (inflight) return inflight;
    inflight = Promise.resolve().then(collect).then(validateSnapshot)
      .then(value => ({ status: 200, value, expiresAt: now() + 5000 }))
      .catch(() => ({ status: 503, value: unavailableSnapshot(), expiresAt: now() + 5000 }))
      .then(entry => { cached = entry; return entry; })
      .finally(() => { inflight = undefined; });
    return inflight;
  };
}

/** Shared production HTTP server used for either the loopback binding or the CloudflareWARP Mesh binding. */
export function createOfficeHttpServer(options: OfficeHttpServerOptions): http.Server {
  const { mode, host, port, assets, readStatus, readHistory, interfacePresent, now = Date.now } = options;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError('Invalid port');
  if (mode === 'loopback' && host !== '127.0.0.1') throw new Error('Loopback server must bind strictly to 127.0.0.1.');
  if (mode === 'mesh' && !isMeshIPv4(host)) throw new Error('Mesh server requires a unicast CloudflareWARP IPv4 address.');

  const files = new Map<string, StaticAsset>();
  for (const [path, { body, type }] of assets) {
    if (!ASSET_PATH.test(path) || !Buffer.isBuffer(body)) throw new Error('Invalid static UI asset.');
    files.set(path, { body: Buffer.from(body), type });
  }

  const authority = `${host}:${port}`;
  const allowedHosts = mode === 'loopback'
    ? new Set([`127.0.0.1:${port}`, `localhost:${port}`])
    : new Set([authority]);
  const signatureHeader = mode === 'loopback' ? 'X-Hermes-Office-Desktop' : 'X-Hermes-Office-Mesh';
  const signatureValue = mode === 'loopback' ? 'office-hours-desktop-v1' : 'office-mesh-v1';

  function admitted(req: IncomingMessage): string | null {
    const { localAddress, localPort, remoteAddress } = req.socket;
    if (localAddress !== host || localPort !== port) return null;
    const hostHeader = singleHeader(req, 'host');
    if (!hostHeader || !allowedHosts.has(hostHeader.toLowerCase())) return null;
    if (mode === 'loopback') {
      const family = remoteAddress ? isIP(remoteAddress) : 0;
      if (!remoteAddress || !family || !loopback.check(remoteAddress, family === 4 ? 'ipv4' : 'ipv6')) return null;
      return hostHeader.toLowerCase();
    }
    if (!isMeshIPv4(remoteAddress)) return null;
    if (interfacePresent) {
      try { if (interfacePresent() !== true) return null; } catch { return null; }
    }
    return authority;
  }

  function privateContext(req: IncomingMessage, matchedHost: string): boolean {
    const origin = singleHeader(req, 'origin');
    const site = singleHeader(req, 'sec-fetch-site');
    const modeHeader = singleHeader(req, 'sec-fetch-mode');
    const dest = singleHeader(req, 'sec-fetch-dest');
    const expectedOrigin = `http://${matchedHost}`;
    if (origin !== undefined && origin !== expectedOrigin) return false;
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
    if (mode === 'mesh') {
      if (singleHeader(req, 'x-office-read') !== '1') return false;
      if (modeHeader !== undefined && modeHeader !== 'same-origin' && modeHeader !== 'cors') return false;
      if (dest !== undefined && dest !== 'empty') return false;
    }
    return true;
  }

  const server = http.createServer({ maxHeaderSize: 16 * 1024, headersTimeout: 10_000, requestTimeout: 15_000 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const matchedHost = admitted(req);
    if (!matchedHost) return fail(res, 403);

    const url = req.url ?? '';
    const qIndex = url.indexOf('?');
    const path = qIndex < 0 ? url : url.slice(0, qIndex);
    const query = qIndex < 0 ? undefined : url.slice(qIndex + 1);

    if (path === '/api/office') {
      if (req.method !== 'GET') return fail(res, 405, 'GET');
      if (!privateContext(req, matchedHost)) return fail(res, 403);
      if (query !== undefined) return fail(res, 400);
      void readStatus().then(entry => {
        if (res.destroyed) return;
        if (!admitted(req)) return fail(res, 403);
        res.statusCode = entry.status;
        res.setHeader('Content-Type', JSON_TYPE);
        res.end(JSON.stringify(entry.value));
      }).catch(() => { if (!res.destroyed) fail(res, 503); });
      return;
    }

    if (path === '/api/office/history') {
      if (req.method !== 'GET') return fail(res, 405, 'GET');
      if (!privateContext(req, matchedHost)) return fail(res, 403);
      const parsed = parseHistoryQuery(query);
      if (!parsed) return fail(res, 400);
      try {
        const payload = readHistory(parsed, now());
        res.statusCode = 200;
        res.setHeader('Content-Type', JSON_TYPE);
        res.end(JSON.stringify(payload));
      } catch {
        fail(res, 503);
      }
      return;
    }

    const asset = files.get(path);
    if (!asset || (query !== undefined && path !== '/')) return fail(res, 404);
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'GET, HEAD');
    if (query && (query.length > 256 || !query.split('&').every(field => UI_FIELD.test(field)))) return fail(res, 400);
    if (path === '/') res.setHeader(signatureHeader, signatureValue);
    res.setHeader('Content-Type', asset.type);
    res.setHeader('Content-Length', asset.body.length);
    res.end(req.method === 'HEAD' ? undefined : asset.body);
  });

  server.maxHeadersCount = 0;
  return server;
}

function listenStrict(server: http.Server, host: string, port: number): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const onError = (err: Error) => reject(err);
    server.once('error', onError);
    server.listen({ host, port, exclusive: true }, () => {
      server.off('error', onError);
      const addr = server.address();
      if (!addr || typeof addr === 'string' || addr.family !== 'IPv4' || addr.address !== host || (port !== 0 && addr.port !== port)) {
        server.close();
        reject(new Error(`Unexpected binding on ${host}:${port}`));
        return;
      }
      resolvePort(addr.port);
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise(done => {
    server.close(() => done());
    server.closeAllConnections();
  });
}

/** Single-process production service: loopback server + SQLite recorder + auto-attaching CloudflareWARP Mesh listener. */
export async function startOfficeProduction(options: OfficeProductionOptions) {
  const root = resolve(options.root);
  const distDir = resolve(options.distDir ?? join(root, 'dist'));
  const requestedPort = options.port ?? 3002;
  if (!Number.isInteger(requestedPort) || requestedPort < 1 || requestedPort > 65535) {
    throw new RangeError('Production port must be an explicit integer between 1 and 65535.');
  }
  const env = options.env ?? process.env;
  const detectMesh = options.detectMeshAddress ?? (() => meshAddress());
  const log = options.onLog ?? (() => {});

  const assets = await loadDistAssets(distDir);
  const peerOrigins = parsePeerList(options.peers ?? []);
  const fetchPeer = options.fetchPeer ?? fetchPeerSnapshot;
  let peerCacheAt = 0;
  let peerCacheValue: PeerObservation[] | null = null;
  let peerInflight: Promise<PeerObservation[]> | null = null;
  async function readPeers(signal?: AbortSignal): Promise<PeerObservation[]> {
    const nowMs = Date.now();
    if (peerCacheValue && nowMs - peerCacheAt < 5_000) return peerCacheValue;
    if (peerInflight) return peerInflight;
    peerInflight = Promise.all(
      peerOrigins.map(async origin => ({ origin, snapshot: await fetchPeer(origin, signal) })),
    ).then(results => {
      peerCacheAt = Date.now();
      peerCacheValue = results;
      return results;
    }).finally(() => {
      peerInflight = null;
    });
    return peerInflight;
  }

  const baseLiveCollect = options.collect ?? createBridgeCollector(root, false);
  const liveCollect = peerOrigins.length
    ? async (signal?: AbortSignal) => {
      const [localRaw, peerSnapshots] = await Promise.all([
        baseLiveCollect(signal),
        readPeers(signal),
      ]);
      return mergePeerSnapshots(validateSnapshot(localRaw), peerSnapshots);
    }
    : baseLiveCollect;

  const baseRecordCollect = options.collectRecording ?? options.collect ?? createBridgeCollector(root, true);
  const recordCollect = peerOrigins.length
    ? async (signal?: AbortSignal) => {
      const [raw, peerSnapshots] = await Promise.all([
        baseRecordCollect(signal),
        readPeers(signal),
      ]);
      if (raw && typeof raw === 'object' && !Array.isArray(raw) && Object.hasOwn(raw, 'snapshot')) {
        const bundle = raw as { snapshot: unknown; meters?: unknown; facets?: unknown };
        return { ...bundle, snapshot: mergePeerSnapshots(validateSnapshot(bundle.snapshot), peerSnapshots) };
      }
      return raw;
    }
    : baseRecordCollect;

  const readStatus = createStatusReader(() => liveCollect());

  let archive: HistoryArchive | undefined;
  let recorder: ReturnType<typeof createRecorder> | undefined;
  const readHistory: ReadHistory = (query, nowMs) => {
    if (!archive) throw new Error('Recording is unavailable.');
    return archive.read(query, nowMs);
  };

  const loopbackServer = createOfficeHttpServer({
    mode: 'loopback', host: '127.0.0.1', port: requestedPort,
    assets, readStatus, readHistory,
  });
  const boundPort = await listenStrict(loopbackServer, '127.0.0.1', requestedPort);

  if (options.enableRecording !== false) {
    try {
      const dir = options.allowCanonicalArchive && env.OFFICE_HISTORY_DIR === undefined
        ? desktopDirectory(3002, env)
        : desktopDirectory(boundPort, env);
      if (dir) {
        archive = openHistory(dir, [root, distDir, join(root, 'public')]);
        const waker = (options.wakeDisplay || options.wake)
          ? createDisplayWaker({
            wake: options.wake,
            onError: err => log(`Display wake-up failed: ${err instanceof Error ? err.message : String(err)}`),
          })
          : undefined;
        recorder = createRecorder({
          archive,
          collect: recordCollect,
          onRecord: waker ? frame => { if (hasRecordedActivity(frame)) waker.trigger(); } : undefined,
        });
        recorder.start();
        log(`Recording archive active for port ${boundPort}.`);
      }
    } catch {
      log('Recording archive unavailable; live status remains active.');
    }
  }

  let meshServer: http.Server | null = null;
  let meshHost: string | null = null;
  let meshSyncing = false;
  let closed = false;

  async function detachMesh(reason: string) {
    if (!meshServer) return;
    const prev = meshServer;
    const prevHost = meshHost;
    meshServer = null;
    meshHost = null;
    await closeServer(prev);
    log(`Mesh listener stopped (${prevHost}:${boundPort}: ${reason}).`);
  }

  async function syncMesh(): Promise<string | null> {
    if (closed || meshSyncing) return meshHost;
    meshSyncing = true;
    try {
      const current = detectMesh();
      if (current && !isIPv4(current)) return meshHost;
      if (current === meshHost) return meshHost;
      if (meshServer) await detachMesh(current ? 'interface address changed' : 'CloudflareWARP offline');
      if (!current || closed) return null;
      const candidate = createOfficeHttpServer({
        mode: 'mesh', host: current, port: boundPort, assets, readStatus, readHistory,
        interfacePresent: () => detectMesh() === current,
      });
      try {
        await listenStrict(candidate, current, boundPort);
        if (closed || detectMesh() !== current) {
          await closeServer(candidate);
          return null;
        }
        meshServer = candidate;
        meshHost = current;
        log(`Mesh listener active: http://${current}:${boundPort}/?view=ambient`);
        return meshHost;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        log(`Mesh listener skipped on ${current}:${boundPort} (${code || 'bind failed'}).`);
        return null;
      }
    } finally {
      meshSyncing = false;
    }
  }

  await syncMesh();
  const pollMs = options.meshPollMs ?? 5_000;
  const timer = pollMs > 0 ? setInterval(() => void syncMesh(), pollMs) : null;
  timer?.unref();

  return {
    port: boundPort,
    get meshHost() { return meshHost; },
    get recordingActive() { return Boolean(archive); },
    syncMesh,
    async close() {
      if (closed) return;
      closed = true;
      if (timer) clearInterval(timer);
      await detachMesh('shutdown');
      await closeServer(loopbackServer);
      recorder?.stop();
      archive?.close();
      archive = undefined;
      log('Hermes Office service stopped.');
    },
  };
}
