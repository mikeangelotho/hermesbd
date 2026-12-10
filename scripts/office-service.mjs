// Unified production daemon for Hermes Office: pre-built dist/, loopback + auto-attaching CloudflareWARP Mesh, single SQLite recorder.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopDirectory } from '../server/history.ts';
import { parsePeerList } from '../server/peer-office.ts';
import { resolveOfficePython } from '../server/python-runtime.ts';
import { startOfficeProduction } from '../server/office-production.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const MAX_LOG_BYTES = 512 * 1024;
const direct = new Agent({ keepAlive: false });

export function parsePort(value, source = '--port') {
  if (typeof value !== 'string' || !/^[1-9]\d{0,4}$/.test(value)) {
    throw new Error(`Invalid port for ${source}: ${value ?? ''}. Expected an integer from 1 to 65535.`);
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port for ${source}: ${value}. Expected an integer from 1 to 65535.`);
  }
  return port;
}

export function parseServiceArgs(argv = process.argv.slice(2), env = process.env) {
  let port = env.OFFICE_PORT ? parsePort(env.OFFICE_PORT.trim(), 'OFFICE_PORT')
    : env.PORT ? parsePort(env.PORT.trim(), 'PORT')
      : 3002;
  let useLogFile = false;
  let open = false;
  let wakeDisplay = env.OFFICE_WAKE_DISPLAY !== '0';
  const rawPeers = env.OFFICE_PEERS ? [env.OFFICE_PEERS] : [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--log') { useLogFile = true; continue; }
    if (arg === '--open') { open = true; continue; }
    if (arg === '--wake-display') { wakeDisplay = true; continue; }
    if (arg === '--no-wake-display') { wakeDisplay = false; continue; }
    if (arg === '--peer') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --peer');
      rawPeers.push(value);
      continue;
    }
    if (arg.startsWith('--peer=')) {
      rawPeers.push(arg.slice('--peer='.length));
      continue;
    }
    if (arg === '--port') {
      port = parsePort(argv[++i], '--port');
      continue;
    }
    if (arg.startsWith('--port=')) {
      port = parsePort(arg.slice('--port='.length), '--port');
      continue;
    }
    throw new Error('Usage: node scripts/office-service.mjs [--log] [--open] [--port 1..65535] [--peer ip:port] [--no-wake-display]');
  }
  const peers = parsePeerList(rawPeers);
  return { port, useLogFile, open, wakeDisplay, peers };
}

function openBrowser(url) {
  const [program, args] = process.platform === 'win32'
    ? [join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin'
      ? ['open', [url]]
      : ['xdg-open', [url]];
  const child = spawn(program, args, { stdio: 'ignore', detached: true, windowsHide: true });
  child.on('error', () => console.warn(`Open this address in your browser: ${url}`));
  child.unref();
}

function createLogger(logFile) {
  if (logFile) {
    try { mkdirSync(dirname(logFile), { recursive: true }); } catch {}
  }
  return message => {
    const line = `[${new Date().toISOString()}] ${message}`;
    console.log(line);
    if (!logFile) return;
    try {
      if (existsSync(logFile) && statSync(logFile).size > MAX_LOG_BYTES) {
        try { renameSync(logFile, `${logFile}.1`); } catch {}
      }
      appendFileSync(logFile, `${line}\n`, 'utf8');
    } catch {}
  };
}

function probeDesktop(host, port) {
  return new Promise(resolveProbe => {
    const req = request({
      host, port, path: '/', method: 'HEAD', family: 4, agent: direct,
      headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(2000),
    }, res => {
      res.resume();
      resolveProbe(res.statusCode === 200 && res.headers['x-hermes-office-desktop'] === 'office-hours-desktop-v1' ? 'office' : 'other');
    });
    req.on('error', () => resolveProbe('none'));
    req.end();
  });
}

async function main() {
  const { port, useLogFile, open, wakeDisplay, peers } = parseServiceArgs();
  const dataDir = desktopDirectory(process.env.OFFICE_HISTORY_DIR === undefined ? 3002 : port, process.env);
  const log = createLogger(useLogFile && dataDir ? join(dataDir, 'office.log') : null);

  const distIndex = join(root, 'dist', 'index.html');
  if (!existsSync(distIndex)) {
    throw new Error('Production build missing (dist/index.html). Run `npm run build` first.');
  }

  const loopbackUrl = `http://127.0.0.1:${port}/?view=ambient`;
  const existing = await probeDesktop('127.0.0.1', port);
  if (existing === 'office') {
    log(`Hermes Office is already running on ${loopbackUrl}`);
    if (open) openBrowser(loopbackUrl);
    direct.destroy();
    return;
  }
  if (existing === 'other') {
    throw new Error(`Port ${port} on 127.0.0.1 is in use by another service. No process was stopped.`);
  }

  try {
    process.env.PYTHON_BIN = await resolveOfficePython();
  } catch (error) {
    log(`Office bridge warning: ${error instanceof Error ? error.message : String(error)}`);
  }

  const service = await startOfficeProduction({ root, port, allowCanonicalArchive: true, wakeDisplay, peers, onLog: log });
  log(`Hermes Office loopback active: http://127.0.0.1:${service.port}/?view=ambient`);
  if (peers.length) log(`Mesh peer Office sources: ${peers.join(', ')}`);
  if (!service.meshHost) {
    log('CloudflareWARP not active yet; watching for Mesh interface every 5s.');
  }
  if (open) openBrowser(`http://127.0.0.1:${service.port}/?view=ambient`);

  let stopping = false;
  const shutdown = signal => {
    if (stopping) return;
    stopping = true;
    log(`Received ${signal}; shutting down.`);
    void service.close().finally(() => {
      direct.destroy();
      process.exit(0);
    });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGBREAK', () => shutdown('SIGBREAK'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    direct.destroy();
    console.error(`Office service error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
