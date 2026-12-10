import { createHash } from 'node:crypto';
import { isIPv4 } from 'node:net';
import type { OfficeAgent, OfficeParticipant, OfficeSnapshot } from '../src/domain/types.ts';
import { isMeshIPv4 } from './mesh-address.ts';
import { validateSnapshot } from './office-api.ts';

const PEER_TIMEOUT_MS = 4_000;
const PARTIAL_WARNING = 'Some status stores could not be read; results are partial.';
const OFFLINE_WARNING = 'Some profiles have no fresh runtime evidence; offline means uncertain.';

function allowedPeerHost(host: string): boolean {
  return isMeshIPv4(host) || host === '127.0.0.1';
}

export function parsePeerTarget(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Peer address cannot be empty.');
  const withScheme = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`Invalid peer address: ${raw}`);
  }
  if (url.protocol !== 'http:' || url.username || url.password || !url.hostname) {
    throw new Error(`Peer address must use http://<ip>:<port>: ${raw}`);
  }
  if (!isIPv4(url.hostname) || !allowedPeerHost(url.hostname)) {
    throw new Error(`Peer host must be a Cloudflare Mesh IPv4 address (100.64.0.0/10): ${raw}`);
  }
  const port = url.port ? Number(url.port) : 3002;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid peer port: ${raw}`);
  }
  return `http://${url.hostname}:${port}`;
}

export function parsePeerList(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed || trimmed.toLowerCase() === 'none') continue;
      const origin = parsePeerTarget(trimmed);
      if (!seen.has(origin)) {
        seen.add(origin);
        out.push(origin);
      }
    }
  }
  return out;
}

export async function fetchPeerSnapshot(
  origin: string,
  signal?: AbortSignal,
): Promise<OfficeSnapshot | null> {
  const timeout = AbortSignal.timeout(PEER_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetch(`${origin}/api/office`, {
      method: 'GET',
      headers: { Accept: 'application/json', 'X-Office-Read': '1' },
      redirect: 'error',
      signal: combined,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const payload = await response.json();
    return validateSnapshot(payload);
  } catch {
    return null;
  }
}

function hashedParticipantId(origin: string, id: string): string {
  const digest = createHash('sha256').update(`${origin}\0${id}`).digest('hex').slice(0, 32);
  return `p-${digest}`;
}

function summarizeRemoteState(snapshot: OfficeSnapshot): OfficeAgent['state'] {
  const states = new Set<OfficeAgent['state']>();
  for (const agent of snapshot.agents) states.add(agent.state);
  for (const person of snapshot.participants ?? []) states.add(person.state);
  if (states.has('working')) return 'working';
  if (states.has('waiting')) return 'waiting';
  if (states.has('blocked')) return 'blocked';
  if (states.has('idle')) return 'idle';
  if (states.has('paused')) return 'paused';
  return 'offline';
}

export interface PeerObservation {
  origin: string;
  snapshot: OfficeSnapshot | null;
}

export function mergePeerSnapshots(
  local: OfficeSnapshot,
  peers: readonly PeerObservation[],
): OfficeSnapshot {
  if (!peers.length) return local;

  const agents: OfficeAgent[] = [...local.agents];
  const participants: OfficeParticipant[] = [...(local.participants ?? [])];
  const warnings = [...local.warnings];
  const pushWarning = (w: string) => {
    if (!warnings.includes(w) && warnings.length < 12) warnings.push(w);
  };

  let degraded = local.sourceHealth === 'degraded';
  let anyAvailable = local.sourceHealth !== 'unavailable';

  peers.forEach(({ origin, snapshot }, idx) => {
    if (agents.length >= 128) return;
    const profileId = idx === 0 ? 'dev-laptop' : `dev-mesh-${idx + 1}`;
    const name = idx === 0 ? 'Laptop' : `Mesh ${idx + 1}`;

    if (!snapshot || snapshot.sourceHealth === 'unavailable') {
      degraded = true;
      agents.push({
        id: profileId,
        name,
        role: 'Mesh gateway',
        team: 'development',
        state: 'offline',
        observedAt: local.observedAt,
        activity: 'Runtime status unavailable; activity unverified.',
      });
      pushWarning(PARTIAL_WARNING);
      pushWarning(OFFLINE_WARNING);
      return;
    }

    anyAvailable = true;
    if (snapshot.sourceHealth === 'degraded') degraded = true;

    const remoteState = summarizeRemoteState(snapshot);
    const activeSessions = snapshot.agents.reduce(
      (sum, agent) => sum + (agent.activeSessions ?? 0),
      0,
    );
    const activity =
      remoteState === 'working'
        ? 'Current turn lease or fresh running worker observed.'
        : remoteState === 'paused'
          ? 'New work paused by ESTOP.'
          : remoteState === 'offline'
            ? 'Stale or unverified runtime claims; activity uncertain.'
            : 'Fresh profile backend; no observed active turn.';

    if (remoteState === 'offline') {
      degraded = true;
      pushWarning(OFFLINE_WARNING);
    }

    agents.push({
      id: profileId,
      name,
      role: 'Mesh gateway',
      team: 'development',
      state: remoteState,
      observedAt: local.observedAt,
      activity,
      ...(activeSessions > 0 && remoteState === 'working'
        ? {}
        : {}),
    });

    const remoteParticipants = snapshot.participants ?? [];
    const idMap = new Map<string, string>();
    for (const person of remoteParticipants) {
      idMap.set(person.id, hashedParticipantId(origin, person.id));
    }

    for (const person of remoteParticipants) {
      if (participants.length >= 128) break;
      const mappedId = idMap.get(person.id)!;
      const mappedParent = person.parentId ? idMap.get(person.parentId) : undefined;
      const title = person.kind === 'session' ? 'Session' : 'Subagent';
      participants.push({
        id: mappedId,
        kind: person.kind,
        profileId,
        name: `${title} ${mappedId.slice(2, 8).toUpperCase()}`,
        role: person.kind === 'session' ? 'Active session' : 'Delegated subagent',
        team: 'development',
        state: person.state,
        observedAt: local.observedAt,
        activity: 'Verified in-flight work.',
        ...(person.lastActiveAt !== undefined ? { lastActiveAt: person.lastActiveAt } : {}),
        ...(person.activityKind ? { activityKind: person.activityKind } : {}),
        ...(mappedParent && mappedParent !== mappedId ? { parentId: mappedParent } : {}),
      });
    }
  });

  const sourceHealth: OfficeSnapshot['sourceHealth'] = !anyAvailable
    ? 'unavailable'
    : degraded
      ? 'degraded'
      : 'connected';

  return {
    ...local,
    sourceHealth,
    agents: agents.slice(0, 128),
    ...(participants.length ? { participants: participants.slice(0, 128) } : {}),
    warnings: warnings.slice(0, 12),
  };
}
