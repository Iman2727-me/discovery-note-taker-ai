// Talks to /api/analyze when it exists. If it doesn't (no key, offline, a static
// demo page), the app keeps working on the built-in rules.
import type { AnalyzeOutput, AnswersOutput, PlanOutput, ProjectOutput, QuestionsOutput } from '../../server/analyze';
import { isPricing, isPromise, numbersAreGrounded, peopleOf, uid } from './engine';
import { importanceOf, toImportance } from './questions';
import type { AiPlan, Client, Measure, MeasureField, Metric, PrepQuestion, Project, Session } from './types';

export type SmartState = 'checking' | 'on' | 'off' | 'error';

export async function checkSmart(): Promise<SmartState> {
  try {
    const r = await fetch('/api/analyze', { method: 'GET' });
    if (!r.ok) return 'off';
    const j = await r.json();
    return j?.smart ? 'on' : 'off';
  } catch {
    return 'off';
  }
}

export async function requestAnalysis(s: Session, current?: string): Promise<AnalyzeOutput | null> {
  const body = {
    client: { org: s.client.org, people: peopleOf(s.client), background: s.client.background || undefined },
    entries: s.entries.slice(-80).map((e) => ({ id: e.id, kind: e.kind, text: e.text, about: e.about })),
    measures: s.measures.map((m) => ({ id: m.id, name: m.name, today: m.today, aim: m.aim, how: m.how, owner: m.owner, unknown: m.unknown, activity: m.activity })),
    current,
  };
  return post<AnalyzeOutput>(body);
}

const post = async <T,>(body: unknown): Promise<T> => {
  const r = await fetch('/api/analyze', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`analyze ${r.status}`);
  return (await r.json()) as T;
};

/** Live: Claude reads the transcript so far and answers the prep questions. */
export function requestAnswers(s: Session): Promise<AnswersOutput> {
  return post<AnswersOutput>({
    mode: 'answers',
    client: { org: s.client.org, people: peopleOf(s.client) },
    questions: (s.questions ?? []).map((q) => ({
      id: q.id,
      q: q.q,
      answer: q.answer,
      importance: importanceOf(q),
      state: q.setAside ? ('set aside' as const) : q.partial ? ('partly answered' as const) : q.status,
      ...(q.partial && q.missing ? { missing: q.missing } : {}),
      ...(q.kept ? { kept: true } : {}),
    })),
    transcript: s.transcript.slice(-3000),
    ...(s.quick?.on ? { minutes: s.quick.minutes } : {}),
  });
}

/** Anything a person could read as a time estimate. The plan stays free of those. */
const TIMING = /\b(\d+\s*(day|week|month|quarter|year)s?|this week|next week|tomorrow|by (monday|tuesday|wednesday|thursday|friday)|q[1-4]|within \d+)\b/i;

const said = (s: Session) => [...s.transcript, ...s.entries.map((e) => e.text)].join('\n');
const ok = (t: string, heard: string) => !!t.trim() && numbersAreGrounded(t, heard) && !isPricing(t) && !isPromise(t);
const keepAll = (xs: string[], heard: string) => xs.map((x) => x.trim()).filter((x) => ok(x, heard));
/** Baselines and targets only when they were said; otherwise left blank for the dashboard to show as "to agree". */
const checkMetrics = (ms: Metric[], heard: string): Metric[] =>
  ms
    .filter((m) => ok(m.name, heard))
    .map((m) => ({ name: m.name.trim(), baseline: ok(m.baseline, heard) ? m.baseline.trim() : '', target: ok(m.target, heard) ? m.target.trim() : '', how: ok(m.how, heard) ? m.how.trim() : '' }));

/** Drops anything with a figure nobody said, pricing, promise wording, or (in decisions) timing. */
export function checkPlan(p: PlanOutput, heard: string): AiPlan {
  return {
    headline: ok(p.headline, heard) ? p.headline.trim() : '',
    summary: ok(p.summary, heard) ? p.summary.trim() : '',
    today: keepAll(p.today, heard),
    goals: keepAll(p.goals, heard),
    who: keepAll(p.who, heard),
    findOut: keepAll(p.findOut, heard),
    opportunities: p.opportunities
      .filter((o) => ok(o.title, heard) && ok(o.detail, heard))
      .map((o) => ({ area: o.area, title: o.title.trim(), detail: o.detail.trim(), impact: Math.min(3, Math.max(1, Math.round(o.impact) || 2)) })),
    constraints: keepAll(p.constraints, heard),
    metrics: checkMetrics(p.metrics, heard),
    decisions: p.decisions
      .map((d, i) => ({
        id: d.id.trim() || `d${i + 1}`,
        question: d.question.trim(),
        why: ok(d.why, heard) ? d.why.trim() : '',
        options: d.options
          .filter((o) => ok(o.label, heard) && !TIMING.test(`${o.label} ${o.detail}`))
          .map((o, j) => ({ id: o.id.trim() || `o${j + 1}`, label: o.label.trim(), detail: ok(o.detail, heard) ? o.detail.trim() : '' })),
      }))
      .filter((d) => ok(d.question, heard) && d.options.length >= 2),
  };
}

export async function requestPlan(s: Session): Promise<AiPlan> {
  const out = await post<PlanOutput>({
    mode: 'plan',
    client: { org: s.client.org, people: peopleOf(s.client) },
    questions: (s.questions ?? []).filter((q) => q.status === 'answered').map((q) => ({ q: q.q, answer: q.answer })),
    measures: s.measures.filter((m) => !m.activity).map((m) => ({ name: m.name, today: m.today, aim: m.aim })),
    transcript: s.transcript.slice(-6000),
  });
  return checkPlan(out, said(s));
}

/** Builds a project from the owner's choices. Checked like the plan; stages carry no timing. */
export async function requestProject(s: Session, plan: AiPlan, choices: Record<string, string>): Promise<Project> {
  const picked = plan.decisions
    .filter((d) => choices[d.id])
    .map((d) => {
      const o = d.options.find((x) => x.id === choices[d.id])!;
      return { question: d.question, chosen: o.label, detail: o.detail };
    });
  const out = await post<ProjectOutput>({
    mode: 'project',
    client: { org: s.client.org, people: peopleOf(s.client) },
    questions: (s.questions ?? []).filter((q) => q.status === 'answered').map((q) => ({ q: q.q, answer: q.answer })),
    transcript: s.transcript.slice(-6000),
    opportunities: plan.opportunities.map(({ area, title, detail }) => ({ area, title, detail })),
    choices: picked,
  });
  return checkProject(out, said(s), choices);
}

export function checkProject(p: ProjectOutput, heard: string, choices: Record<string, string>): Project {
  const noTiming = (t: string) => ok(t, heard) && !TIMING.test(t);
  return {
    id: uid('p'),
    name: p.name.trim() || 'Project',
    goal: ok(p.goal, heard) ? p.goal.trim() : '',
    choices: { ...choices },
    scopeIn: keepAll(p.scopeIn, heard),
    scopeOut: keepAll(p.scopeOut, heard),
    stages: p.stages
      .map((st) => ({ id: uid('st'), name: st.name.trim(), notes: st.notes.map((n) => n.trim()).filter(noTiming).map((text) => ({ id: uid('n'), text })) }))
      .filter((st) => st.name),
    metrics: checkMetrics(p.metrics, heard),
    constraints: keepAll(p.constraints, heard),
    createdAt: Date.now(),
  };
}

/** Prep: questions tailored to a company from the consultant's research. */
export async function requestQuestions(c: Client, existing: string[]): Promise<PrepQuestion[]> {
  const out = await post<QuestionsOutput>({ mode: 'questions', client: { org: c.org, people: peopleOf(c), background: c.background || undefined }, existing });
  return out.questions.map((x) => ({ q: x.q.trim(), label: x.label.trim(), group: x.group, importance: toImportance(x.importance) })).filter((x) => x.q && !isPricing(x.q));
}

/**
 * Folds Claude's answer into the session without trusting it blindly:
 * - kinds people set by hand stay as they are
 * - measure fields are only filled when empty, never over a person's edit
 * - any number Claude writes must already appear in what the client said
 * - pricing and promise wording is dropped
 */
export function mergeAnalysis(s: Session, out: AnalyzeOutput, entryCount: number): Session {
  const said = s.entries.map((e) => e.text).join('\n');
  const ok = (v: string) => !!v && numbersAreGrounded(v, said) && !isPricing(v) && !isPromise(v);

  const entries = s.entries.map((e) => {
    const a = out.entries.find((x) => x.id === e.id);
    if (!a) return e;
    const clean = (v: string) => !!v && !isPricing(v) && !isPromise(v) && numbersAreGrounded(v, said);
    const short = clean(a.short) ? a.short.trim() : e.short;
    // Keep "I don't know" and personal notes as the rules filed them; those drive other logic.
    const keepKind = e.locked || e.kind === 'unknown' || e.kind === 'person';
    return { ...e, kind: keepKind ? e.kind : a.kind, short };
  });

  const measures: Measure[] = s.measures.map((m) => {
    const a = out.measures.find((x) => x.id === m.id);
    if (!a) return m;
    const next = { ...m };
    if (a.name && !isPricing(a.name) && !/\d/.test(a.name) && !m.edited.includes('today')) next.name = a.name.trim();
    for (const f of ['today', 'aim', 'how', 'owner'] as MeasureField[]) {
      if (!next[f] && !m.edited.includes(f) && !m.unknown.includes(f) && ok(a[f])) next[f] = a[f].trim();
    }
    next.activity = m.activity || a.activity;
    return next;
  });

  const suggestions = out.suggestions
    .filter((x) => x.q && !isPricing(`${x.q} ${x.why}`) && !isPromise(`${x.q} ${x.why}`) && numbersAreGrounded(`${x.q} ${x.why}`, said))
    .slice(0, 3)
    .map((x, i) => ({ id: `ai:${entryCount}:${i}`, q: x.q.trim(), why: x.why.trim(), from: 'claude' as const }));

  const headline = out.headline && !isPricing(out.headline) && !isPromise(out.headline) && numbersAreGrounded(out.headline, said) ? out.headline.trim() : s.aiHeadline;

  return { ...s, entries, measures, aiSuggestions: suggestions, aiAt: entryCount, aiHeadline: headline };
}
