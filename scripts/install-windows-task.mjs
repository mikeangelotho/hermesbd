// Per-user Windows Scheduled Task controller for Hermes Office (no admin elevation required, zero console window).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { meshAddress } from '../server/mesh-address.ts';
import { parsePeerList } from '../server/peer-office.ts';
import { parsePort } from './office-service.mjs';

const TASK_NAME = 'Hermes Office';
const DEFAULT_PORT = 3002;
const COMMANDS = new Set(['install', 'start', 'stop', 'restart', 'status', 'uninstall']);
const root = fileURLToPath(new URL('../', import.meta.url));
const serviceScript = join(root, 'scripts', 'office-service.mjs');
const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const conhost = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'conhost.exe');
const cmdExe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');

function runPowerShell(script, envExtra = {}) {
  return execFileSync(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, ...envExtra },
  }).trim();
}

function parseTaskCli(argv = process.argv.slice(2), env = process.env) {
  let cmd;
  let explicitPort = env.OFFICE_PORT ? parsePort(env.OFFICE_PORT.trim(), 'OFFICE_PORT')
    : env.PORT ? parsePort(env.PORT.trim(), 'PORT')
      : null;
  let explicitPeers = env.OFFICE_PEERS !== undefined ? parsePeerList([env.OFFICE_PEERS]) : null;
  const rawPeers = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port') {
      explicitPort = parsePort(argv[++i], '--port');
      continue;
    }
    if (arg.startsWith('--port=')) {
      explicitPort = parsePort(arg.slice('--port='.length), '--port');
      continue;
    }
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
    if (!cmd && COMMANDS.has(arg)) {
      cmd = arg;
      continue;
    }
    throw new Error('Usage: node scripts/install-windows-task.mjs <install|start|stop|restart|status|uninstall> [--port 1..65535] [--peer ip:port]');
  }
  if (rawPeers.length) explicitPeers = parsePeerList(rawPeers);
  return { cmd: cmd || 'status', explicitPort, explicitPeers };
}

function getInstalledTaskInfo() {
  const out = runPowerShell(`
    $t = Get-ScheduledTask -TaskName $env:OFFICE_TASK_NAME -ErrorAction SilentlyContinue
    if (-not $t) { Write-Output 'NotInstalled'; exit 0 }
    $args = if ($t.Actions -and $t.Actions[0].Arguments) { $t.Actions[0].Arguments } else { '' }
    Write-Output ($t.State.ToString() + '|' + $args)
  `, { OFFICE_TASK_NAME: TASK_NAME });
  if (out === 'NotInstalled') return { exists: false, state: 'NotInstalled', port: null, peers: [] };
  const sep = out.indexOf('|');
  const state = sep >= 0 ? out.slice(0, sep) : out;
  const args = sep >= 0 ? out.slice(sep + 1) : '';
  const match = /--port(?:=|\s+)(\d+)/.exec(args);
  let port = null;
  if (match) {
    try { port = parsePort(match[1], 'scheduled task'); } catch { port = null; }
  }
  const peerMatches = [...args.matchAll(/--peer(?:=|\s+)(\S+)/g)].map(m => m[1]);
  let peers = [];
  if (peerMatches.length) {
    try { peers = parsePeerList(peerMatches); } catch { peers = []; }
  }
  return { exists: true, state, port, peers };
}

function buildProduction() {
  console.log('Building production bundle (npm run build)...');
  execFileSync(cmdExe, ['/d', '/s', '/c', 'npm run build'], { cwd: root, stdio: 'inherit', windowsHide: true });
  if (!existsSync(join(root, 'dist', 'index.html'))) throw new Error('Build completed without dist/index.html');
}

function stopRunningOfficeProcesses() {
  // Stop scheduled task first, then gracefully close any Node process running this repo's office launchers.
  runPowerShell(`
    $ErrorActionPreference = 'SilentlyContinue'
    Stop-ScheduledTask -TaskName $env:OFFICE_TASK_NAME | Out-Null
    $repo = [IO.Path]::GetFullPath($env:OFFICE_REPO).TrimEnd('\\').ToLowerInvariant()
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | ForEach-Object {
      $cmd = if ($_.CommandLine) { $_.CommandLine } else { '' }
      if ($cmd -and $cmd.ToLowerInvariant().Contains($repo) -and ($cmd -match 'scripts[\\\\/](?:office-service|desktop|mesh)\\.mjs')) {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
      }
    }
  `, { OFFICE_TASK_NAME: TASK_NAME, OFFICE_REPO: root });
}

function registerTask(port, peers = []) {
  const peerArgs = peers.map(p => ` --peer ${p}`).join('');
  const args = `--headless "${process.execPath}" "${serviceScript}" --log --port ${port}${peerArgs}`;
  runPowerShell(`
    $ErrorActionPreference = 'Stop'
    $action = New-ScheduledTaskAction -Execute $env:OFFICE_CONHOST -Argument $env:OFFICE_ARGS -WorkingDirectory $env:OFFICE_REPO
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet \`
      -AllowStartIfOnBatteries \`
      -DontStopIfGoingOnBatteries \`
      -StartWhenAvailable \`
      -ExecutionTimeLimit ([TimeSpan]::Zero) \`
      -RestartCount 3 \`
      -RestartInterval (New-TimeSpan -Minutes 1) \`
      -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $env:OFFICE_TASK_NAME -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Hermes Office unified loopback + Cloudflare Mesh production server' -Force | Out-Null
  `, { OFFICE_TASK_NAME: TASK_NAME, OFFICE_CONHOST: conhost, OFFICE_ARGS: args, OFFICE_REPO: root });
}

function startTask() {
  runPowerShell(`
    $ErrorActionPreference = 'Stop'
    Start-ScheduledTask -TaskName $env:OFFICE_TASK_NAME
  `, { OFFICE_TASK_NAME: TASK_NAME });
}

function unregisterTask() {
  runPowerShell(`
    $ErrorActionPreference = 'SilentlyContinue'
    Unregister-ScheduledTask -TaskName $env:OFFICE_TASK_NAME -Confirm:$false | Out-Null
  `, { OFFICE_TASK_NAME: TASK_NAME });
}

function headSignature(host, port, header, expected) {
  const agent = new Agent({ keepAlive: false });
  return new Promise(resolveProbe => {
    const req = request({
      host, port, path: '/', method: 'HEAD', family: 4, agent,
      headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(2000),
    }, res => {
      res.resume();
      agent.destroy();
      resolveProbe(res.statusCode === 200 && res.headers[header] === expected);
    });
    req.on('error', () => { agent.destroy(); resolveProbe(false); });
    req.end();
  });
}

async function waitForReady(port) {
  const meshIp = meshAddress();
  const deadline = Date.now() + 20_000;
  let desktopOk = false;
  let meshOk = !meshIp;
  while (Date.now() < deadline) {
    desktopOk = await headSignature('127.0.0.1', port, 'x-hermes-office-desktop', 'office-hours-desktop-v1');
    meshOk = !meshIp || await headSignature(meshIp, port, 'x-hermes-office-mesh', 'office-mesh-v1');
    if (desktopOk && meshOk) return { desktopOk, meshOk, meshIp };
    await new Promise(r => setTimeout(r, 350));
  }
  return { desktopOk, meshOk, meshIp };
}

async function printStatus(port) {
  const taskInfo = getInstalledTaskInfo();
  const effectivePort = port ?? taskInfo.port ?? DEFAULT_PORT;
  const meshIp = meshAddress();
  const desktopOk = await headSignature('127.0.0.1', effectivePort, 'x-hermes-office-desktop', 'office-hours-desktop-v1');
  const meshOk = meshIp ? await headSignature(meshIp, effectivePort, 'x-hermes-office-mesh', 'office-mesh-v1') : false;
  console.log(`Task "${TASK_NAME}": ${taskInfo.state} (port ${taskInfo.port ?? DEFAULT_PORT})`);
  console.log(`Loopback: ${desktopOk ? `READY (http://127.0.0.1:${effectivePort}/?view=ambient)` : 'OFFLINE'}`);
  console.log(`Mesh:     ${meshIp ? (meshOk ? `READY (http://${meshIp}:${effectivePort}/?view=ambient)` : `OFFLINE (${meshIp}:${effectivePort})`) : 'CloudflareWARP not connected'}`);
}

async function main() {
  if (process.platform !== 'win32') throw new Error('Windows Task Scheduler commands require Windows.');
  const { cmd, explicitPort, explicitPeers } = parseTaskCli();
  const existingTask = getInstalledTaskInfo();
  const port = explicitPort ?? existingTask.port ?? DEFAULT_PORT;
  const peers = explicitPeers ?? existingTask.peers;
  const peersChanged = explicitPeers !== null && explicitPeers.join(',') !== existingTask.peers.join(',');

  if (cmd === 'install' || cmd === 'restart') {
    buildProduction();
    stopRunningOfficeProcesses();
    if (cmd === 'install' || !existingTask.exists || (explicitPort !== null && existingTask.port !== explicitPort) || peersChanged) {
      registerTask(port, peers);
    }
    startTask();
    const { desktopOk, meshOk, meshIp } = await waitForReady(port);
    await printStatus(port);
    if (!desktopOk || (meshIp && !meshOk)) {
      throw new Error('Hermes Office service did not become ready in time. Check %LOCALAPPDATA%\\Hermes Office\\office.log.');
    }
    return;
  }
  if (cmd === 'start') {
    startTask();
    const { desktopOk, meshOk, meshIp } = await waitForReady(port);
    await printStatus(port);
    if (!desktopOk || (meshIp && !meshOk)) throw new Error('Hermes Office service did not become ready in time.');
    return;
  }
  if (cmd === 'stop') {
    stopRunningOfficeProcesses();
    await printStatus(port);
    return;
  }
  if (cmd === 'uninstall') {
    stopRunningOfficeProcesses();
    unregisterTask();
    await printStatus(port);
    return;
  }
  if (cmd === 'status') {
    await printStatus(port);
    return;
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
