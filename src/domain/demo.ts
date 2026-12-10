import {
  ACTIVE_ACTIVITY_KINDS,
  REST_ACTIVITY_KINDS,
  type ActivityKind,
  type AgentState,
  type OfficeAgent,
  type OfficeSnapshot,
  type Team,
} from './types.ts';

const teams: { team: Team; prefix: string; roles: [string, string][] }[] = [
  { team: 'studio', prefix: 'studio', roles: [['lead', 'Studio lead'], ['designer', 'Brand designer'], ['engineer', 'Interactive engineer'], ['motion', 'Motion designer'], ['indesign', 'Print designer'], ['campaign', 'Campaign strategist'], ['email', 'Email producer'], ['quality', 'Quality engineer']] },
  { team: 'development', prefix: 'dev', roles: [['lead', 'Development lead'], ['architect', 'Software architect'], ['experience', 'Product designer'], ['web', 'Frontend engineer'], ['services', 'Backend engineer'], ['native', 'Systems engineer'], ['embedded', 'Embedded engineer'], ['platform', 'Reliability engineer'], ['security', 'Security engineer'], ['quality', 'Quality engineer']] },
  { team: 'game', prefix: 'game', roles: [['lead', 'Game director'], ['design', 'Game designer'], ['experience', 'Experience designer'], ['engineer', 'Gameplay engineer'], ['art', 'Environment artist'], ['character', 'Character artist'], ['motion', 'Animator'], ['audio', 'Sound designer'], ['platform', 'Platform engineer'], ['quality', 'Game tester']] },
  { team: 'science', prefix: 'science', roles: [['producer', 'Science producer'], ['researcher', 'Researcher'], ['studio', 'Visual storyteller'], ['reviewer', 'Scientific reviewer']] },
];

const pattern: AgentState[] = ['working', 'working', 'idle', 'working', 'idle', 'waiting', 'working', 'idle', 'blocked', 'paused'];

const SIMULATED_ACTIVE_TEXT: Record<ActivityKind, string> = {
  synthesis: 'Simulated output synthesis at workstation. No live agent run.',
  tool: 'Simulated terminal & tool check. No live agent run.',
  reasoning: 'Simulated reasoning pass at logic prism. No live agent run.',
  research: 'Simulated context & memory scan. No live agent run.',
  collab: 'Simulated swarm sync at holotable. No live agent run.',
  ops: 'Simulated operations queue check. No live agent run.',
  lounge: 'Simulated lounge break. No live agent run.',
  recharge: 'Simulated recharge dock standby. No live agent run.',
  lookout: 'Simulated observation rail standby. No live agent run.',
};

function mod(n: number, m: number): number {
  const truncated = Number.isFinite(n) ? Math.trunc(n) : 0;
  return ((truncated % m) + m) % m;
}

function demoActivityFor(state: AgentState, slot: number, step: number): { activityKind: ActivityKind; activity: string } {
  if (state === 'working') {
    const activityKind = ACTIVE_ACTIVITY_KINDS[mod(slot + step, ACTIVE_ACTIVITY_KINDS.length)];
    return { activityKind, activity: SIMULATED_ACTIVE_TEXT[activityKind] };
  }
  if (state === 'waiting') {
    return { activityKind: 'ops', activity: 'Simulated input wait at operations wall. No live agent run.' };
  }
  if (state === 'blocked') {
    return { activityKind: 'ops', activity: 'Simulated blocked queue at operations wall. No live agent run.' };
  }
  const activityKind = REST_ACTIVITY_KINDS[mod(slot + step, REST_ACTIVITY_KINDS.length)];
  if (state === 'paused') {
    return { activityKind, activity: 'Simulated pause at standby station. No live agent run.' };
  }
  return { activityKind, activity: SIMULATED_ACTIVE_TEXT[activityKind] };
}

export function demoSnapshot(step = 0): OfficeSnapshot {
  const observedAt = new Date().toISOString();
  let slot = 1;
  const agents: OfficeAgent[] = teams.flatMap(t => t.roles.map(([id, role], i) => {
    const state = pattern[mod(i + step, pattern.length)];
    const { activityKind, activity } = demoActivityFor(state, slot++, step);
    return {
      id: `${t.prefix}-${id}`,
      name: role,
      role,
      team: t.team,
      state,
      observedAt,
      activityKind,
      activity,
    };
  }));
  const generalState = pattern[mod(step, pattern.length)];
  const generalDetail = demoActivityFor(generalState, 0, step);
  agents.unshift({
    id: 'default',
    name: 'Hermes',
    role: 'General assistant',
    team: 'general',
    state: generalState,
    observedAt,
    activityKind: generalDetail.activityKind,
    activity: generalDetail.activity.replace('No live agent run.', 'No model request is made.'),
    activeSessions: generalState === 'working' ? 1 : 0,
  });
  return {
    schemaVersion: 1,
    mode: 'demo',
    source: 'local-simulation',
    sourceHealth: 'connected',
    observedAt,
    pollIntervalMs: 30000,
    agents,
    warnings: ['Demo activity is simulated locally; no agents or jobs are started.'],
  };
}
