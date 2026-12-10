export type Team = 'general' | 'studio' | 'development' | 'game' | 'science';
export type AgentState = 'working' | 'idle' | 'waiting' | 'blocked' | 'paused' | 'offline';

/** Fixed, content-free coarse activity categories used across live, demo, and braindance views. */
export type ActivityKind =
  | 'synthesis'
  | 'tool'
  | 'reasoning'
  | 'research'
  | 'collab'
  | 'ops'
  | 'lounge'
  | 'recharge'
  | 'lookout';

export const ACTIVITY_KINDS: readonly ActivityKind[] = [
  'synthesis', 'tool', 'reasoning', 'research', 'collab', 'ops',
  'lounge', 'recharge', 'lookout',
] as const;

export const ACTIVE_ACTIVITY_KINDS: readonly ActivityKind[] = [
  'synthesis', 'tool', 'reasoning', 'research', 'collab', 'ops',
] as const;

export const REST_ACTIVITY_KINDS: readonly ActivityKind[] = [
  'lounge', 'recharge', 'lookout',
] as const;

const ACTIVITY_SET = new Set<string>(ACTIVITY_KINDS);
const ACTIVE_ACTIVITY_SET = new Set<string>(ACTIVE_ACTIVITY_KINDS);
const REST_ACTIVITY_SET = new Set<string>(REST_ACTIVITY_KINDS);

export function isActivityKind(value: unknown): value is ActivityKind {
  return typeof value === 'string' && ACTIVITY_SET.has(value);
}

export function isActiveActivity(value: ActivityKind): boolean {
  return ACTIVE_ACTIVITY_SET.has(value);
}

export function isRestActivity(value: ActivityKind): boolean {
  return REST_ACTIVITY_SET.has(value);
}

export interface OfficeAgent {
  id: string;
  name: string;
  role: string;
  team: Team;
  state: AgentState;
  observedAt: string;
  lastActiveAt?: string | null;
  activity: string;
  /** Optional coarse, non-sensitive activity archetype driving station selection and HUD summaries. */
  activityKind?: ActivityKind;
  /** Verified in-flight sessions only; no session IDs, titles or content. */
  activeSessions?: number;
}

/** One verified in-flight turn, never an additional profile aggregate. The bridge's opaque id is
 * `p-` + 32 lowercase hex digits; the neutral display name is Session/Subagent + its first six
 * uppercase digits. A parentId refers to another participant in this observation and profile. */
export interface OfficeParticipant extends OfficeAgent {
  kind: 'session' | 'subagent';
  profileId: string;
  parentId?: string;
}

export interface OfficeSnapshot {
  schemaVersion: 1;
  mode: 'live' | 'demo';
  source: string;
  observedAt: string;
  pollIntervalMs: number;
  sourceHealth: 'connected' | 'degraded' | 'unavailable';
  agents: OfficeAgent[];
  /** Detail for the corresponding aggregate profiles; not additional workers to count with them. */
  participants?: OfficeParticipant[];
  warnings: string[];
}

export const TEAM_LABELS: Record<Team, string> = {
  general: 'General sessions', studio: 'Creative studio', development: 'Development', game: 'Game studio', science: 'Science channel',
};

export const STATE_LABELS: Record<AgentState, string> = {
  working: 'Working', idle: 'On a break', waiting: 'Needs input', blocked: 'Blocked', paused: 'Paused', offline: 'Offline',
};

export const ACTIVITY_LABELS: Record<ActivityKind, string> = {
  synthesis: 'Drafting output',
  tool: 'Running tools',
  reasoning: 'Reasoning pass',
  research: 'Context scan',
  collab: 'Swarm sync',
  ops: 'Operations queue',
  lounge: 'Lounge break',
  recharge: 'Recharge dock',
  lookout: 'Observation rail',
};

export const ACTIVITY_STATIONS: Record<ActivityKind, string> = {
  synthesis: 'Workstation desk',
  tool: 'Terminal rack',
  reasoning: 'Logic prism',
  research: 'Memory stacks',
  collab: 'Briefing holotable',
  ops: 'Operations wall',
  lounge: 'Lounge alcove',
  recharge: 'Recharge dock',
  lookout: 'Observation rail',
};

function stableHash(id: string): number {
  let seed = 2166136261;
  for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 16777619);
  return seed >>> 0;
}

/** Deterministic station/activity fallback when an agent or legacy frame omits explicit activityKind. */
export function fallbackActivityFor(
  id: string,
  team: Team,
  state: AgentState,
  options?: { signal?: 'presence' | 'tool'; linked?: boolean },
): ActivityKind {
  if (state === 'working') {
    if (options?.signal === 'tool') return 'tool';
    if (options?.linked) return 'collab';
    return 'synthesis';
  }
  if (state === 'waiting' || state === 'blocked') return 'ops';
  // Distribute off-duty agents across lounge, recharge, and lookout with team affinity + ID variety.
  const h = stableHash(`${team}:${id}`) % 6;
  if (team === 'development') return h < 3 ? 'recharge' : h < 5 ? 'lookout' : 'lounge';
  if (team === 'science') return h < 3 ? 'recharge' : h < 5 ? 'lookout' : 'lounge';
  if (team === 'studio') return h < 3 ? 'lounge' : h < 5 ? 'lookout' : 'recharge';
  if (team === 'game') return h < 3 ? 'lounge' : h < 5 ? 'lookout' : 'recharge';
  return REST_ACTIVITY_KINDS[h % REST_ACTIVITY_KINDS.length];
}
