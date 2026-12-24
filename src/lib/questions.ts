// Prep questions and the background matching that answers them from what is heard.
// Without Claude, this does the work: when a prep question is asked out loud, what
// the client says next is filed under it; a statement that clearly covers another
// open question is filed there too. With Claude, its answers replace these.
import { isOwnQuestion, isPricing, numbersAreGrounded, uid } from './engine';
import type { Importance, PrepQuestion, Question } from './types';

export const QUESTION_GROUPS = ['Discovery', 'Operations', 'Data & systems', 'Metric discovery', 'Fit & decision'] as const;

/** Accepts plain strings too (older saved prep, tests). */
export const toPrep = (x: string | PrepQuestion): PrepQuestion => (typeof x === 'string' ? { q: x } : x);

export const makeQuestions = (list: (string | PrepQuestion)[]): Question[] =>
  list
    .map(toPrep)
    .filter((p) => p.q.trim())
    .map((p) => ({ id: uid('q'), q: p.q.trim(), ...(p.label?.trim() ? { label: p.label.trim() } : {}), ...(p.group ? { group: p.group } : {}), ...(p.importance ? { importance: p.importance } : {}), answer: '', status: 'open' as const, quotes: [] }));

const STOP = new Set(
  'a an and are as at be been but by can could do does did for from had has have how i if in into is it its just me my of on or our so than that the their them then there these they this to us was we were what when where which who why will with would you your today walk tell through about any some much many more most get got like make really thing things way going'.split(
    ' ',
  ),
);
const stem = (w: string) => w.replace(/(ings?|ed|es|s)$/, '').replace(/(.)\1$/, '$1');
export function tokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[’']/g, '')
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !STOP.has(w))
      .map(stem),
  );
}

/** How much of a question's meaning a piece of speech covers, 0 to 1, plus the shared word count. */
export function overlap(question: string, text: string): { score: number; shared: number } {
  const q = tokens(question);
  const t = tokens(text);
  if (!q.size || !t.size) return { score: 0, shared: 0 };
  let shared = 0;
  for (const w of q) if (t.has(w)) shared++;
  return { score: shared / q.size, shared };
}

function best(qs: Question[], text: string, min: number): Question | undefined {
  let top: Question | undefined;
  let topScore = 0;
  for (const q of qs) {
    const { score, shared } = overlap(q.q, text);
    if (shared >= 1 && score >= min && score > topScore) {
      top = q;
      topScore = score;
    }
  }
  return top;
}

const MAX_QUOTES = 4;
function addTo(q: Question, text: string, by: Question['by']): Question {
  if (q.by === 'you' || q.quotes.includes(text)) return q;
  const answer = q.answer ? `${q.answer} ${text}` : text;
  return { ...q, answer: answer.length > 600 ? `…${answer.slice(-600)}` : answer, status: 'answered', quotes: [...q.quotes, text], by };
}

/**
 * Files one finished piece of speech (or a typed note) against the prep questions.
 * Returns the updated questions and which prep question was most recently asked.
 */
export function hearQuestions(qs: Question[], asked: string | undefined, text: string): { questions: Question[]; askedQ: string | undefined } {
  const t = text.trim();
  if (!t || isPricing(t)) return { questions: qs, askedQ: asked };

  // The consultant asking one of the prep questions: what comes next is likely its answer.
  if (isOwnQuestion(t)) return { questions: qs, askedQ: best(qs, t, 0.34)?.id };

  let out = qs;
  const direct = best(
    qs.filter((q) => q.status === 'open' && q.id !== asked),
    t,
    0.5,
  );
  if (direct && overlap(direct.q, t).shared >= 2) out = out.map((q) => (q.id === direct.id ? addTo(q, t, 'rules') : q));
  else if (asked) out = out.map((q) => (q.id === asked && q.quotes.length < MAX_QUOTES ? addTo(q, t, 'rules') : q));
  return { questions: out, askedQ: asked };
}

/** Typed by the consultant: kept as written and never overwritten by matching or Claude. */
export const setAnswer = (qs: Question[], id: string, answer: string): Question[] =>
  qs.map((q) => (q.id === id ? { ...q, answer: answer.trim(), status: answer.trim() ? 'answered' : 'open', by: answer.trim() ? 'you' : undefined, partial: false, missing: undefined, quotes: answer.trim() ? q.quotes : [] } : q));

/**
 * Claude's read of the transcript. Only fills answers grounded in what was said, keeps the
 * supporting phrases it combined (when they really appear in the transcript), and marks
 * answers that only cover part of the question.
 */
export function mergeAiAnswers(
  qs: Question[],
  answers: { id: string; answer: string; quotes?: string[]; quote?: string; complete?: boolean; missing?: string }[],
  heard: string,
): Question[] {
  const said = heard.toLowerCase();
  const inTranscript = (t: string) => !!t && said.includes(t.toLowerCase().slice(0, 40));
  return qs.map((q) => {
    const a = answers.find((x) => x.id === q.id);
    if (!a || !a.answer.trim() || q.by === 'you') return q;
    if (isPricing(a.answer) || !numbersAreGrounded(a.answer, heard)) return q;
    const found = [...(a.quotes ?? []), ...(a.quote ? [a.quote] : [])].map((x) => x.trim()).filter(inTranscript);
    const partial = a.complete === false;
    const missing = partial && a.missing?.trim() && !isPricing(a.missing) ? a.missing.trim() : undefined;
    return { ...q, answer: a.answer.trim(), status: 'answered', quotes: found.length ? Array.from(new Set(found)) : q.quotes, by: 'claude', partial, missing };
  });
}

// ---------------------------------------------------------------- priorities and short meetings

export const IMPORTANCE_LABEL: Record<Importance, string> = { 3: 'Must ask', 2: 'Good to ask', 1: 'If there’s time' };
export const importanceOf = (q: { importance?: number }): Importance => (q.importance === 3 || q.importance === 1 ? q.importance : 2);
export const toImportance = (n: unknown): Importance => {
  const v = Math.round(Number(n));
  return v >= 3 ? 3 : v <= 1 ? 1 : 2;
};

/** Rough time a question takes in conversation, including the answer and a follow-up. */
export const MINUTES_PER_QUESTION = 3;
export const questionsFor = (minutes: number) => Math.max(1, Math.floor((Number(minutes) || 0) / MINUTES_PER_QUESTION));

/** Questions still on the list (not set aside). */
export const onList = (qs: Question[]) => qs.filter((q) => !q.setAside);

/** Questions on the list, most important first; ties keep their prep order. */
export function byImportance(qs: Question[]): Question[] {
  return onList(qs)
    .map((q, i) => ({ q, i }))
    .sort((a, b) => importanceOf(b.q) - importanceOf(a.q) || a.i - b.i)
    .map((x) => x.q);
}

/** For a short meeting: the open questions that fit in the minutes available, most important first. */
export function quickPick(qs: Question[], minutes: number): Question[] {
  return byImportance(qs.filter((q) => q.status === 'open')).slice(0, questionsFor(minutes));
}

/** Questions Claude may add in one conversation, so the list can't run away. */
const MAX_ADDED = 8;
const MAX_TOTAL = 58;

export interface AgendaUpdate {
  priorities?: { id: string; importance: number }[];
  add?: { q: string; label: string; group: string; importance: number; why: string }[];
  drop?: { id: string; why: string }[];
}

/**
 * Claude's read of which questions matter now. It can raise or lower a question's importance,
 * add questions the conversation raised, and set aside open ones the conversation made moot.
 * Answered questions, ones the consultant wrote an answer for, added, restored or re-prioritized
 * are never set aside or moved. New questions must be new (not a rewording of one already there).
 */
export function mergeAgenda(qs: Question[], out: AgendaUpdate, heard: string): Question[] {
  let next = qs.map((q) => {
    const p = out.priorities?.find((x) => x.id === q.id);
    // The consultant's own priority (or a question they added) wins over Claude's.
    if (!p || q.status === 'answered' || q.kept) return q;
    const now = toImportance(p.importance);
    const was = importanceOf(q);
    return now === was ? q : { ...q, importance: now, moved: now > was ? ('up' as const) : ('down' as const) };
  });
  for (const d of out.drop ?? []) {
    next = next.map((q) => (q.id === d.id && q.status === 'open' && !q.kept && q.by !== 'you' && !q.setAside ? { ...q, setAside: d.why.trim() || 'No longer relevant' } : q));
  }
  let added = next.filter((q) => q.added).length;
  for (const a of out.add ?? []) {
    const text = a.q.trim();
    if (!text || added >= MAX_ADDED || next.length >= MAX_TOTAL) break;
    if (isPricing(text) || !numbersAreGrounded(text, heard)) continue;
    if (next.some((q) => q.q.toLowerCase() === text.toLowerCase() || overlap(q.q, text).score >= 0.6 || overlap(text, q.q).score >= 0.6)) continue;
    next = [
      ...next,
      {
        id: uid('q'),
        q: text,
        ...(a.label?.trim() ? { label: a.label.trim() } : {}),
        ...((QUESTION_GROUPS as readonly string[]).includes(a.group) ? { group: a.group } : {}),
        importance: toImportance(a.importance),
        added: a.why.trim() || 'Came up in the conversation',
        answer: '',
        status: 'open' as const,
        quotes: [],
      },
    ];
    added++;
  }
  return next;
}
