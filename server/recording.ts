import { validateSnapshot } from './office-api.ts';
import type { HistoryArchive } from './history.ts';
import { fallbackActivityFor, isActiveActivity, type ActivityKind, type OfficeParticipant } from '../src/domain/types.ts';
import { TRACE_CADENCE_MS, TRACE_HOLD_MS, type TraceActor, type TraceFrame } from '../src/domain/trace.ts';

interface Options {
  archive: HistoryArchive;
  collect: (signal: AbortSignal) => Promise<unknown>;
  now?: () => number;
  onRecord?: (frame: TraceFrame) => void;
}

export function hasRecordedActivity(frame: TraceFrame): boolean {
  return frame.coverage !== 'unknown' && frame.actors.some(
    actor => actor.state === 'working' || actor.state === 'waiting' || actor.state === 'blocked',
  );
}
type FacetMode = 'compact' | 'cron' | 'kanban';
interface ParticipantFacets {
  reasoning?: number;
  output?: number;
  input?: number;
  messages?: number;
  api?: number;
  mode?: FacetMode;
}
type Reading = {
  frame: TraceFrame;
  meters: Map<string, number>;
  facets: Map<string, ParticipantFacets>;
};

const FACET_COUNTERS = ['reasoning', 'output', 'input', 'messages', 'api'] as const;
const FACET_COUNTER_SET = new Set<string>(FACET_COUNTERS);
const FACET_MODES = new Set<string>(['compact', 'cron', 'kanban']);

const unknownAt = (atMs: number): Reading => ({
  frame: { atMs, coverage: 'unknown', actors: [] },
  meters: new Map(),
  facets: new Map(),
});

function dictionary(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeCounter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function delta(adjacent: boolean, before: number | undefined, after: number | undefined): number {
  return adjacent && before !== undefined && after !== undefined && after >= before ? after - before : 0;
}

function sameFacets(a: ParticipantFacets, b: ParticipantFacets): boolean {
  return a.mode === b.mode && FACET_COUNTERS.every(k => a[k] === b[k]);
}

function parseFacets(raw: unknown, ids: Set<string>): Map<string, ParticipantFacets> {
  if (!dictionary(raw)) throw new Error('Invalid recording facets');
  const facets = new Map<string, ParticipantFacets>();
  for (const [id, entry] of Object.entries(raw)) {
    if (!ids.has(id) || !dictionary(entry)) throw new Error('Invalid recording facet');
    const clean: ParticipantFacets = {};
    for (const key of Object.keys(entry)) {
      if (key === 'mode') {
        const mode = entry.mode;
        if (typeof mode !== 'string' || !FACET_MODES.has(mode)) throw new Error('Invalid recording facet');
        clean.mode = mode as FacetMode;
      } else if (FACET_COUNTER_SET.has(key)) {
        const value = entry[key];
        if (!safeCounter(value)) throw new Error('Invalid recording facet');
        clean[key as (typeof FACET_COUNTERS)[number]] = value;
      } else {
        throw new Error('Invalid recording facet');
      }
    }
    facets.set(id, clean);
  }
  return facets;
}

function classifyParticipantActivity(
  p: OfficeParticipant,
  toolPulse: boolean,
  adjacent: boolean,
  hasLinkedPeer: boolean,
  beforeTool: number | undefined,
  afterTool: number | undefined,
  beforeFacet: ParticipantFacets | undefined,
  afterFacet: ParticipantFacets | undefined,
  previousActor: TraceActor | undefined,
): ActivityKind {
  if (toolPulse) return 'tool';
  const dReason = delta(adjacent, beforeFacet?.reasoning, afterFacet?.reasoning);
  const dOut = delta(adjacent, beforeFacet?.output, afterFacet?.output);
  const dIn = delta(adjacent, beforeFacet?.input, afterFacet?.input);
  const dMsg = delta(adjacent, beforeFacet?.messages, afterFacet?.messages);
  const dApi = delta(adjacent, beforeFacet?.api, afterFacet?.api);
  const facetMode = afterFacet?.mode;

  if (facetMode === 'compact' || (dIn >= 2000 && dOut === 0 && dReason === 0)) return 'research';
  if (dReason > 0 && dReason >= dOut) return 'reasoning';
  if (dOut > 0 || dMsg > 0) return 'synthesis';
  if (dIn > 0 || dApi > 0) return 'research';
  if (hasLinkedPeer || p.activityKind === 'collab') return 'collab';
  if (facetMode === 'cron' || facetMode === 'kanban' || p.activityKind === 'ops') return 'ops';

  if (adjacent && previousActor && previousActor.kind !== 'profile' && previousActor.state === 'working') {
    const toolDrop = beforeTool !== undefined && (afterTool === undefined || afterTool < beforeTool);
    const facetDrop = beforeFacet !== undefined && FACET_COUNTERS.some(
      k => beforeFacet[k] !== undefined && (afterFacet?.[k] === undefined || afterFacet[k]! < beforeFacet[k]!),
    );
    const prevActivity = previousActor.activity;
    const endedCompaction = beforeFacet?.mode === 'compact' && facetMode !== 'compact' && prevActivity === 'research';
    if (!toolDrop && !facetDrop && !endedCompaction && prevActivity && isActiveActivity(prevActivity) && prevActivity !== 'collab') {
      return prevActivity;
    }
  }
  return p.activityKind ?? 'synthesis';
}

/** Only the frame goes to storage; native counters live in memory for one adjacent observation. */
function project(raw: unknown, now: number, previous: Reading | undefined, profileId: HistoryArchive['profileId']): Reading {
  if (!dictionary(raw) || !Object.hasOwn(raw, 'snapshot') || !Object.hasOwn(raw, 'meters') || !dictionary(raw.meters)) {
    throw new Error('Invalid recording bundle');
  }
  if (!Object.keys(raw).every(k => k === 'snapshot' || k === 'meters' || k === 'facets')) {
    throw new Error('Invalid recording bundle');
  }
  const hasFacets = Object.hasOwn(raw, 'facets');
  if (hasFacets && !dictionary(raw.facets)) throw new Error('Invalid recording bundle');

  const s = validateSnapshot(raw.snapshot), atMs = Date.parse(s.observedAt);
  const people = s.participants ?? [], ids = new Set(people.map(p => p.id)), meters = new Map<string, number>();
  for (const [id, n] of Object.entries(raw.meters)) {
    if (!ids.has(id) || !safeCounter(n)) throw new Error('Invalid recording meter');
    meters.set(id, n);
  }
  const facets = hasFacets ? parseFacets(raw.facets, ids) : new Map<string, ParticipantFacets>();
  if (atMs < 0 || atMs > now || now - atMs >= TRACE_HOLD_MS) return unknownAt(now);
  if (s.sourceHealth === 'unavailable') return unknownAt(atMs);

  const detailed = new Set(people.map(p => p.profileId));
  const aggregates = s.agents.filter(a => !detailed.has(a.id));
  const partial = s.sourceHealth === 'degraded' || aggregates.some(a => a.state === 'offline');
  const actors: TraceActor[] = aggregates.filter(a => a.state !== 'offline').map(a => {
    const id = profileId(a.id);
    return {
      id,
      kind: 'profile',
      team: a.team,
      state: a.state,
      signal: 'presence',
      activity: fallbackActivityFor(id, a.team, a.state),
    };
  });

  const adjacent = !partial && previous?.frame.coverage === 'verified' && atMs > previous.frame.atMs && atMs - previous.frame.atMs < TRACE_HOLD_MS;
  const previousActors = adjacent ? new Map(previous!.frame.actors.map(a => [a.id, a])) : undefined;
  const parentIdsWithChildren = new Set<string>();
  for (const p of people) {
    if (p.parentId && ids.has(p.parentId)) parentIdsWithChildren.add(p.parentId);
  }

  for (const p of people) {
    const beforeTool = adjacent ? previous!.meters.get(p.id) : undefined;
    const afterTool = meters.get(p.id);
    const toolPulse = adjacent && beforeTool !== undefined && afterTool !== undefined && afterTool > beforeTool;
    const hasLinkedPeer = Boolean((p.parentId && ids.has(p.parentId)) || parentIdsWithChildren.has(p.id));
    const activity = classifyParticipantActivity(
      p,
      toolPulse,
      adjacent,
      hasLinkedPeer,
      beforeTool,
      afterTool,
      adjacent ? previous!.facets.get(p.id) : undefined,
      facets.get(p.id),
      previousActors?.get(p.id),
    );
    actors.push({
      id: p.id,
      kind: p.kind,
      team: p.team,
      state: p.state,
      signal: toolPulse ? 'tool' : 'presence',
      activity,
      ...(p.parentId ? { parentId: p.parentId } : {}),
    });
  }
  if (partial && actors.length === 0) return unknownAt(atMs);
  actors.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { frame: { atMs, coverage: partial ? 'partial' : 'verified', actors }, meters, facets };
}

/** Driven by the desktop listener, not by reads. Missed timer ticks are never replayed. */
export function createRecorder({ archive, collect, now = Date.now, onRecord }: Options) {
  let previous: Reading | undefined, inflight: Promise<void> | undefined, timer: NodeJS.Timeout | undefined;
  const lifetime = new AbortController();
  function sample(): Promise<void> {
    if (lifetime.signal.aborted) return Promise.resolve();
    if (inflight) return inflight;
    inflight = (async () => {
      let reading: Reading;
      try { const raw = await collect(lifetime.signal); reading = project(raw, now(), previous, archive.profileId); }
      catch { reading = unknownAt(now()); }
      if (lifetime.signal.aborted) return;
      try {
        if (archive.append(reading.frame)) {
          previous = reading;
          try { onRecord?.(reading.frame); } catch {}
        }
        else if (previous) {
          // A repeated source clock is not a new frame or counter baseline. Contradictions break continuity.
          if (reading.frame.coverage !== 'verified' || reading.frame.atMs !== previous.frame.atMs) previous = undefined;
          else {
            for (const [id, n] of previous.meters) if (reading.meters.get(id) !== n) previous.meters.delete(id);
            for (const [id, f] of previous.facets) {
              const curr = reading.facets.get(id);
              if (!curr || !sameFacets(f, curr)) previous.facets.delete(id);
            }
          }
        }
      } catch { previous = undefined; } // A full or temporarily unavailable disk cannot take down the live bridge.
    })().finally(() => { inflight = undefined; });
    return inflight;
  }
  function start() {
    if (timer || lifetime.signal.aborted) return;
    timer = setInterval(() => void sample(), TRACE_CADENCE_MS); timer.unref(); void sample();
  }
  function stop() { clearInterval(timer); lifetime.abort(); previous = undefined; }
  return { sample, start, stop };
}
