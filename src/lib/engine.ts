// The built-in "rules" brain. It runs instantly, offline, with no API key.
// Claude (when configured) only refines what this produces; it never replaces
// the honesty checks below.
import { BRAND } from '../brand';
import type {
  Client,
  Entry,
  Person,
  PrepQuestion,
  Kind,
  Measure,
  MeasureField,
  Metric,
  Plan,
  PlanLine,
  PlanMeasure,
  Session,
  Source,
  Suggestion,
} from './types';

let counter = 0;
export const uid = (p = 'id') => `${p}_${Date.now().toString(36)}_${(counter++).toString(36)}`;

const norm = (x: string) => x.trim().toLowerCase();

/** The people in a conversation, with blanks dropped. Reads sessions saved before people were a list. */
export function peopleOf(c: Client): Person[] {
  const legacy = c as Client & { name?: string; role?: string };
  const list = Array.isArray(c.people) ? c.people : [{ name: legacy.name ?? '', role: legacy.role ?? '' }];
  return list.map((p) => ({ name: p.name.trim(), role: p.role.trim() })).filter((p) => p.name || p.role);
}

/** Is an earlier conversation with the same people (or, with no names, the same business)? */
export function sameClient(a: Client, b: Client): boolean {
  const an = peopleOf(a).map((p) => norm(p.name)).filter(Boolean);
  const bn = new Set(peopleOf(b).map((p) => norm(p.name)).filter(Boolean));
  const orgOk = !a.org.trim() || !b.org.trim() || norm(a.org) === norm(b.org);
  if (an.length && bn.size) return orgOk && an.some((n) => bn.has(n));
  return !!a.org.trim() && norm(a.org) === norm(b.org);
}

export function newSession(client: Client, earlier: Session[] = [], questions: (string | PrepQuestion)[] = []): Session {
  const same = earlier.filter((x) => sameClient(client, x.client)).sort((a, b) => b.createdAt - a.createdAt)[0];
  const carried = same && (same.person.length || buildPlan(same).findOut.length) ? { person: same.person, findOut: buildPlan(same).findOut, when: same.createdAt } : undefined;
  return {
    carried,
    id: uid('s'),
    client,
    entries: [],
    measures: [],
    person: [],
    covered: [],
    skipped: [],
    pinned: [],
    headline: '',
    transcript: [],
    aiSuggestions: [],
    aiAt: 0,
    questions: questions
      .map((x) => (typeof x === 'string' ? { q: x } : x))
      .filter((p) => p.q.trim())
      .map((p) => ({ id: uid('q'), q: p.q.trim(), ...(p.label?.trim() ? { label: p.label.trim() } : {}), ...(p.group ? { group: p.group } : {}), ...(p.importance ? { importance: p.importance } : {}), answer: '', status: 'open' as const, quotes: [] })),
    createdAt: Date.now(),
  };
}

const joinAnd = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** First names, joined for a sentence: "Pat", "Pat and Sam", or "the client" when no one is named. */
export const firstName = (c: Client) => joinAnd(peopleOf(c).map((p) => p.name.split(/\s+/)[0]).filter(Boolean)) || 'the client';

/** "Pat Lee, Owner and Sam Ray, CFO" (empty when no one is named). */
export const peopleLine = (c: Client) => joinAnd(peopleOf(c).map((p) => [p.name, p.role].filter(Boolean).join(', ')));

/** A short label for a conversation: business, then people. */
export const clientLabel = (c: Client) => [c.org.trim(), joinAnd(peopleOf(c).map((p) => p.name || p.role))].filter(Boolean).join(' · ') || 'Untitled conversation';

// ---------------------------------------------------------------- classify

export const RE = {
  unknown:
    /\b(i (just )?(don'?t|do not) know|not sure|no idea|don'?t really know|haven'?t (ever )?(measured|tracked|checked|looked)|(we|nobody|no one) (has )?(ever )?(doesn'?t|don'?t|never|really)? ?(track|tracks|tracked|measure|measures|measured|know)s?\b|couldn'?t tell you|unsure|hard to say|no clue|never (tracked|measured|counted))\b/i,
  person:
    /\b(my (son|daughter|kids?|wife|husband|family|partner|dog|mom|dad)|vacation|hobby|on weekends?|i'?ve been (here|with)|i started (as|here)|started as an?|birthday|coach(es|ing)?|golf|fishing|hunting|marathon|wedding|grandkids?)\b/i,
  later:
    /\b(for later|leave (that|it) for later|down the road|another project|whole other project|phase two|someday|eventually|not right now|parking lot)\b/i,
  constraint:
    /\b(can'?t (touch|change|use|move)|cannot|must|has to (stay|be)|have to (stay|be)|compliance|regulat\w*|legal|security|not allowed|off limits|signs? off|approv\w*|privacy|hipaa|finra|sec rules?|union|contract (says|requires))\b/i,
  timeline:
    /\b(january|february|march|april|may|june|july|august|september|october|november|december|quarter|q[1-4]|deadline|by (the )?(end|spring|summer|fall|winter)|busy season|slow season|quiet(est)? (month|time|season)|next month|this year|next year|go[- ]live|launch)\b/i,
  scope:
    /\b(worst parts?|biggest (pain|headache|problem)|start with|first thing|focus on|most important (part|piece)|if we fixed one|the one thing)\b/i,
  who:
    /\b((clients?|customers?|patients?|staff|team|advisors?|employees|members|students|drivers|techs?)( have| has)? (said|told|tell|feel|feels|complain\w*|notice\w*|hate|love|get frustrated))\b|\bfeels? like\b/i,
  owner:
    /\b(keeps|runs|owns|in charge of|handles|responsible for|tracks|pulls)\b.*\b(report|reports|numbers?|metrics?|dashboard|spreadsheet|kpis?)\b/i,
  metric:
    /(\d|%|\b(percent|hours?|days?|weeks?|minutes?|per (week|month|day)|how many|number of|rate|time to|turnaround|under an? |less than|more than|at least|cut (it|that)|reduce|double|half|faster than)\b)/i,
  goal: /\b(i want|we want|wish|hope|would love|goal|need to|trying to|instead of|so that|i'?d like|we'?d like|rather)\b/i,
  problem:
    /\b(takes forever|slow|pain|hard to|frustrat\w*|manual\w*|by hand|back-and-forth|mistakes?|errors?|lost|behind|wast\w*|chasing|problem|issue|broken|tedious|too long|re-?enter\w*|duplicate|falls? through)\b/i,
  // Words that read as a promise. Flagged on notes and kept out of plan wording.
  promise:
    /\b(guarantee\w*|promise\w*|definitely will|will (save|cut|double|triple|eliminate|fix)|100 ?%|never again|zero (errors|mistakes)|roi of|pays? for itself)\b/i,
  // Engagement pricing never goes on the plan.
  pricing:
    /(\$\s?\d[\d,]*(k)?\s*(a|per|\/)\s*(month|mo|hour|hr)|\b(price|pricing|quote|our fee|fees|retainer|invoice|hourly rate|our rate|cost you|budget for (this|us|you))\b)/i,
  activity:
    /\b(how many people (use|are using)|log ?ins?|logins|usage|clicks|page views|messages sent|adoption|active users|times (it'?s|it is) used|using the (new )?(tool|app|system))\b/i,
  estimate: /\b(maybe|probably|roughly|guess|ballpark|somewhere around|i think|i'?d say|ish)\b/i,
  baselineCue: /\b(right now|today|currently|at the moment|these days|takes (about|around)?|on average|usually|typically)\b/i,
  howCue: /\b(track|tracked|pull|pulled|report|spreadsheet|crm|system|log|dashboard|software|count it|we see it)\b/i,
  vague: /\b(faster|quicker|better|easier|more efficient|streamline\w*|improve\w*|smoother|less stress\w*)\b/i,
};

export function classify(text: string): Kind {
  const t = text.trim();
  if (!t) return 'note';
  if (RE.unknown.test(t)) return 'unknown';
  if (RE.person.test(t)) return 'person';
  if (RE.later.test(t)) return 'later';
  if (RE.constraint.test(t)) return 'constraint';
  if (RE.owner.test(t)) return 'metric';
  if (RE.timeline.test(t)) return 'timeline';
  if (RE.scope.test(t)) return 'scope';
  if (RE.who.test(t)) return 'who';
  if (RE.metric.test(t)) return 'metric';
  if (RE.goal.test(t)) return 'goal';
  if (RE.problem.test(t)) return 'problem';
  return 'note';
}

export const KIND_LABEL: Record<Kind, string> = {
  problem: 'In the way',
  goal: 'Wants',
  metric: 'Measure',
  constraint: 'Ground rule',
  scope: 'First version',
  later: 'Later',
  timeline: 'Timing',
  who: 'Who it affects',
  person: 'About them',
  unknown: 'Find out',
  note: 'Note',
};

/** Spoken questions are usually the consultant's own; they go to the transcript, not the notes. */
export const isOwnQuestion = (t: string) =>
  /\?\s*$/.test(t.trim()) || /^(so\s+)?(what|how|who|when|where|why|which|is|are|do|does|did|can|could|would|will|have|has)\b/i.test(t.trim());

export const isPromise = (t: string) => RE.promise.test(t);
export const isPricing = (t: string) => RE.pricing.test(t);

// ---------------------------------------------------------------- numbers

const WORDNUM: Record<string, string> = {
  one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  ten: '10', eleven: '11', twelve: '12', fifteen: '15', twenty: '20', thirty: '30', forty: '40',
  fifty: '50', hundred: '100', a: '1', an: '1', half: '0.5',
};

const UNIT = '(minutes?|mins?|hours?|hrs?|days?|weeks?|months?|%|percent|calls?|clients?|forms?|errors?|mistakes?|times?)';
const NUM = '(\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|a|an|half)';

/** "about 21 days", "5 to 10 hours", "under a week" */
export function findAmount(text: string): string {
  const range = new RegExp(`\\b${NUM}\\s*(?:to|-|–|or)\\s*${NUM}\\s*${UNIT}`, 'i').exec(text);
  if (range) return range[0].replace(/\s+-\s+/, '–');
  const one = new RegExp(`\\b(?:(?:about|around|roughly|maybe|under|below|less than|more than|over|at least|within|nearly|almost)\\s+)?${NUM}\\s*${UNIT}`, 'i').exec(text);
  if (one && !/^(a|an)\s+(times?)$/i.test(one[0])) return one[0];
  return '';
}

/** Turns "about 21 days" or "3 weeks" into {value, unit} in a shared unit, for bars. */
export function toQuantity(s: string): { value: number; unit: string } | null {
  if (!s) return null;
  const m = new RegExp(`${NUM}\\s*(?:(?:to|-|–|or)\\s*${NUM}\\s*)?${UNIT}`, 'i').exec(s);
  if (!m) return null;
  const n = (w: string) => Number(WORDNUM[w.toLowerCase()] ?? w);
  let v = n(m[1]);
  if (m[2]) v = (v + n(m[2])) / 2;
  if (!Number.isFinite(v)) return null;
  let unit = m[3].toLowerCase().replace(/s$/, '');
  if (unit === 'week') { v *= 7; unit = 'day'; }
  if (unit === 'month') { v *= 30; unit = 'day'; }
  if (unit === 'min') unit = 'minute';
  if (unit === 'hr') unit = 'hour';
  if (unit === 'percent') unit = '%';
  return { value: v, unit };
}

/** Every number in AI output must already appear in what the client said. */
export function numbersIn(s: string): string[] {
  const out: string[] = [];
  // "one" reads as ordinary prose ("one view", "one place") far more often than a figure, so only the digit counts.
  const re = new RegExp(`\\b(\\d+(?:\\.\\d+)?|${Object.keys(WORDNUM).filter((w) => w.length > 2 && w !== 'one').join('|')})\\b`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out.push(String(Number(WORDNUM[m[1].toLowerCase()] ?? m[1])));
  return out;
}

export function numbersAreGrounded(value: string, sourceText: string): boolean {
  const have = new Set(numbersIn(sourceText));
  return numbersIn(value).every((n) => have.has(n));
}

// ---------------------------------------------------------------- measures

const STOP_ING = new Set(['entering', 're-entering', 'something', 'nothing', 'anything', 'everything', 'during', 'being', 'using', 'thing', 'morning', 'evening', 'bring', 'going', 'getting', 'doing', 'having', 'making', 'spending', 'chasing', 'starting', 'nice', 'ring', 'king']);

function topic(text: string): string {
  const ing = text.toLowerCase().match(/\b[a-z]+ing\b/g)?.find((w) => !STOP_ING.has(w));
  if (ing) return ing;
  const after = /\b(?:to|on|for|with)\s+(?:the\s+|our\s+)?([a-z]+(?:\s[a-z]+)?)/i.exec(text);
  return after ? after[1].toLowerCase().replace(/\b(every|each|per)\b.*$/, '').trim() : '';
}

export function nameMeasure(text: string, fallbackTopic = ''): string {
  const t = text.replace(/["“”]/g, '');
  const many = /how many ([a-z ]+?)(?:\s+(?:each|per|every|a)\s+(?:week|month|day)|[.,?!]|$)/i.exec(t);
  if (many) return cap(`number of ${many[1].replace(/\b(are|is|we|there)\b\s*/g, '').trim()}`);
  const tp = topic(t) || fallbackTopic;
  if (/\b(hours?|minutes?)\b/i.test(t)) return cap(tp ? `Hours spent on ${tp}` : 'Hours spent each week');
  if (/\b(days?|weeks?|months?|time to|turnaround|faster|long)\b/i.test(t)) return cap(tp ? `${tp} time` : 'Time it takes');
  if (/(%|percent|rate)/i.test(t)) return cap(tp ? `${tp} rate` : 'Rate');
  if (/\b(errors?|mistakes?|redo|redone)\b/i.test(t)) return cap(tp ? `Mistakes in ${tp}` : 'Mistakes');
  return shorten(t, 48);
}

export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
export const shorten = (s: string, n = 70) => {
  const t = s.trim().replace(/\s+/g, ' ');
  return t.length <= n ? t : t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…';
};

function newMeasure(entry: Entry, lastProblem = ''): Measure {
  const amount = findAmount(entry.text);
  const isBaseline = RE.baselineCue.test(entry.text) && !/\b(under|below|less than|within|get (it|onboarding|that)? ?(down )?to)\b/i.test(entry.text);
  return {
    id: uid('m'),
    name: nameMeasure(entry.text, topic(lastProblem)),
    today: isBaseline ? amount : '',
    aim: isBaseline ? '' : amount,
    how: RE.howCue.test(entry.text) ? howPhrase(entry.text) : '',
    owner: '',
    confirmed: false,
    unknown: [],
    estimate: isBaseline && RE.estimate.test(entry.text),
    activity: RE.activity.test(entry.text),
    edited: [],
    fromEntry: entry.id,
  };
}

function howPhrase(text: string): string {
  const s = text.split(/(?<=[.!?])\s+/).find((x) => RE.howCue.test(x)) ?? text;
  const place = /\b(?:from|in|on|into|off)\s+(?:our|the|a|their|my)?\s*([A-Za-z][\w -]{1,30}?)(?=[.,;!?]|$|\s+(?:each|every|weekly|monthly|already)\b)/i.exec(s);
  if (place && !/^(it|that|there|here)$/i.test(place[1])) return place[1].trim();
  return shorten(s.replace(/^(and|so|but)\s+/i, '').replace(/\.$/, ''), 60);
}

function ownerPhrase(text: string): string {
  const named = /([A-Za-z ]{3,40}),\s*([A-Z][a-z]+)\s*,/.exec(text);
  if (named) return `${named[2]} (${named[1].replace(/^(our|the)\s+/i, '').trim()})`;
  const name = /\b([A-Z][a-z]+)\b(?=\s+(?:already\s+)?(?:keeps|runs|owns|handles|tracks|pulls))/.exec(text);
  if (name && !/^(Our|The|She|He|They|We|I)$/.test(name[1])) return name[1];
  return shorten(text, 50);
}

const open = (m: Measure, f: MeasureField) => !m[f] && !m.unknown.includes(f);

// ---------------------------------------------------------------- add entries

export interface AddOptions {
  source?: Source;
  kind?: Kind;
  /** The suggestion showing when this was said, used to file answers. */
  active?: Suggestion | null;
  /** Typed straight into the card as the answer to its question. */
  direct?: boolean;
}

export function addEntry(s: Session, text: string, opts: AddOptions = {}): Session {
  const clean = text.trim();
  if (!clean) return s;
  const kind = opts.kind ?? classify(clean);
  const entry: Entry = {
    id: uid('e'),
    kind,
    text: clean,
    source: opts.source ?? 'typed',
    at: Date.now(),
    about: opts.active?.q,
    locked: !!opts.kind,
  };
  let next: Session = { ...s, entries: [...s.entries, entry] };
  next = applyEntry(next, entry, opts.active ?? null, !!opts.direct);
  return moveOn(next);
}

/**
 * If the same suggestion has sat on top while the conversation moved on for a while,
 * quietly let it go to the back so the card keeps up with what's being said.
 */
const PATIENCE = 3;
function moveOn(s: Session): Session {
  const top = suggestions(s)[0];
  if (!top) return { ...s, topSince: undefined };
  if (s.topSince?.id !== top.id) return { ...s, topSince: { id: top.id, at: s.entries.length } };
  if (s.entries.length - s.topSince.at >= PATIENCE && !s.pinned.includes(top.id)) {
    const skipped = [...s.skipped.filter((k) => k !== top.id), top.id];
    const after = { ...s, skipped };
    const nt = suggestions(after)[0];
    return { ...after, topSince: nt ? { id: nt.id, at: s.entries.length } : undefined };
  }
  return s;
}

/** Files an answer typed into the "Worth exploring" card. */
export function answer(s: Session, sug: Suggestion, text: string): Session {
  const t = text.trim();
  if (!t) return s;
  let kind = classify(t);
  if (sug.target && kind !== 'unknown') kind = 'metric';
  const next = addEntry(s, t, { source: 'answer', active: sug, direct: true, kind: kind === 'note' ? undefined : kind });
  return { ...next, covered: uniq([...next.covered, sug.id]), pinned: next.pinned.filter((p) => p !== sug.id) };
}

function applyEntry(s: Session, e: Entry, active: Suggestion | null, direct = false): Session {
  const measures = s.measures.map((m) => ({ ...m }));
  const target = active?.target ? measures.find((m) => m.id === active.target!.measureId) : undefined;
  const idx = s.entries.length - 1; // index of e
  const justTalkedAbout = s.focus && s.focus.at === idx - 1 ? measures.find((m) => m.id === s.focus!.measureId) : undefined;
  const focusOn = (m: Measure) => ({ measureId: m.id, at: idx });
  let covered = s.covered;

  if (e.kind === 'unknown') {
    // "I don't know" is information: file it where it belongs, never push for a guess.
    let m: Measure | undefined;
    let field: MeasureField = 'today';
    if (direct && active && !active.target) {
      e.about = active.q;
      return { ...s, covered: uniq([...covered, active.id]) };
    }
    if (direct && target && active?.target) {
      m = target;
      field = active.target.field;
    } else if (justTalkedAbout && !justTalkedAbout.activity) {
      m = justTalkedAbout;
      field = (['today', 'how', 'owner', 'aim'] as MeasureField[]).find((f) => open(m!, f)) ?? 'today';
    } else if (target && active?.target) {
      m = target;
      field = active.target.field;
    } else {
      m = [...measures].reverse().find((x) => !x.activity && open(x, 'today'));
    }
    if (m) {
      if (!m.unknown.includes(field)) m.unknown = [...m.unknown, field];
      e.about = `${m.name}: ${field === 'today' ? "today's number" : field === 'how' ? 'where it gets counted' : field === 'owner' ? 'who keeps an eye on it' : 'what a good result is'}`;
      covered = uniq([...covered, `${field}:${m.id}`]);
    } else if (active) covered = uniq([...covered, active.id]);
    return { ...s, measures, covered, focus: m ? focusOn(m) : s.focus };
  }

  if (e.kind === 'person') {
    return { ...s, person: uniq([...s.person, personNote(e.text)]) };
  }

  if (e.kind === 'metric') {
    const amount = findAmount(e.text);
    const fits = (f: MeasureField) =>
      direct || (f === 'today' || f === 'aim' ? !!amount : f === 'how' ? RE.howCue.test(e.text) : RE.owner.test(e.text));
    // An answer to the question on the card.
    if (target && active?.target && fits(active.target.field)) {
      fillField(target, active.target.field, e.text, amount);
      if (active.target.field === 'today' && !target.how && RE.howCue.test(e.text)) target.how = howPhrase(e.text);
      return { ...s, measures, focus: focusOn(target) };
    }
    if (RE.owner.test(e.text)) {
      const m = (justTalkedAbout && !justTalkedAbout.owner ? justTalkedAbout : undefined) ?? measures.find((x) => !x.activity && !x.owner);
      if (m) {
        m.owner = ownerPhrase(e.text);
        m.unknown = m.unknown.filter((f) => f !== 'owner');
        return { ...s, measures, focus: focusOn(m) };
      }
    }
    // "Right now it's about 21 days" fills the newest measure still missing today's number.
    if (RE.baselineCue.test(e.text) && amount) {
      const m = [...measures].reverse().find((x) => !x.activity && !x.today && toQuantity(x.aim)?.unit === toQuantity(amount)?.unit);
      if (m) {
        m.today = amount;
        m.estimate = RE.estimate.test(e.text);
        m.unknown = m.unknown.filter((f) => f !== 'today');
        if (!m.how && RE.howCue.test(e.text)) m.how = howPhrase(e.text);
        return { ...s, measures, focus: focusOn(m) };
      }
    }
    const lastProblem = [...s.entries].reverse().find((x) => x.kind === 'problem')?.text ?? '';
    // Still talking about the same measure ("we want to cut those hours"): don't make a duplicate.
    const recent = s.focus && s.focus.at >= idx - 2 ? measures.find((x) => x.id === s.focus!.measureId) : undefined;
    if (recent && !recent.activity && !RE.activity.test(e.text) && nameMeasure(e.text, topic(lastProblem)).split(' ')[0] === recent.name.split(' ')[0]) {
      if (amount && !recent.aim && !RE.baselineCue.test(e.text)) recent.aim = amount;
      return { ...s, measures, focus: focusOn(recent) };
    }
    const m = newMeasure(e, lastProblem);
    return { ...s, measures: [...measures, m], focus: focusOn(m) };
  }

  return s;
}

function fillField(m: Measure, field: MeasureField, text: string, amount: string) {
  if (field === 'today') {
    m.today = amount || shorten(text, 50);
    m.estimate = RE.estimate.test(text) || /\d\s*(to|-|–|or)\s*\d/.test(amount);
  } else if (field === 'aim') m.aim = amount || shorten(text, 50);
  else if (field === 'how') m.how = howPhrase(text);
  else m.owner = ownerPhrase(text);
  m.unknown = m.unknown.filter((f) => f !== field);
}

function personNote(t: string) {
  return cap(
    t
      .replace(/\.$/, '')
      .replace(/^(honestly|so|well|oh)[, ]+/i, '')
      .replace(/^I'?ve\b/i, 'Has')
      .replace(/^I'?m\b/i, 'Is')
      .replace(/\bmy\b/gi, 'their')
      .replace(/\bI'?m\b/g, 'they’re')
      .replace(/\bI'?ve\b/g, 'they’ve')
      .replace(/\bI\b/g, 'they')
      .trim(),
  );
}

const uniq = <T,>(a: T[]) => Array.from(new Set(a));

// ---------------------------------------------------------------- suggestions

const quote = (t: string) => `“${shorten(t.replace(/["“”]/g, ''), 60)}”`;

function industryHint(s: Session): string {
  const all = `${s.client.org} ${s.entries.map((e) => e.text).join(' ')}`.toLowerCase();
  if (/wealth|advis|financ|bank|insur|invest|account/.test(all)) return 'Financial firms often have compliance, custodian or record-keeping rules. Better to hear them now than after building.';
  if (/clinic|patient|health|medical|dental|therap/.test(all)) return 'Anything touching patient information has privacy rules. Better to hear them now than after building.';
  if (/farm|ag\b|grain|cattle|crop|co-?op/.test(all)) return 'Seasons, equipment and co-op systems can all be off limits. Better to hear it now.';
  return 'Systems, rules or people that are off limits change what is possible. Better to hear it now.';
}

export function suggestions(s: Session): Suggestion[] {
  const who = firstName(s.client);
  const by = (k: Kind) => s.entries.filter((e) => e.kind === k);
  const problems = by('problem');
  const out: Suggestion[] = [];
  const push = (x: Suggestion) => out.push({ from: 'rules', ...x });

  if (s.carried?.person.length && s.entries.length < 3) {
    push({ id: 'carried', q: `Pick up where you left off: ${shorten(s.carried.person[0], 60).replace(/^./, (c) => c.toLowerCase())}.`, why: `${who} mentioned it last time. Asking about it first shows you listened, before getting into the work.` });
  }
  if (s.carried?.findOut.length && s.entries.length < 6) {
    push({ id: 'carried-find', q: `Last time we planned to find out: ${shorten(s.carried.findOut[0], 70).replace(/^./, (c) => c.toLowerCase())}. Any luck?`, why: 'Closing the loop on what was still unknown keeps the measures honest.' });
  }
  if (!problems.length && !s.measures.length && s.entries.length < 3) {
    push({ id: 'problem', q: 'What is taking more time than it should right now?', why: 'Start with what is in the way. Everything else in the plan hangs off it.' });
  }

  for (const m of s.measures) {
    const src = s.entries.find((e) => e.id === m.fromEntry)?.text ?? m.name;
    if (m.activity) {
      push({ id: `worth:${m.id}`, q: `If “${m.name.toLowerCase()}” went up, what would actually change for ${who}'s clients or team?`, why: 'Activity counts can rise while nothing improves. Tie it to an outcome they care about, or leave it off the plan.' });
      continue;
    }
    if (m.unknown.length) {
      const f = m.unknown[0];
      push({
        id: `find:${m.id}:${f}`,
        target: { measureId: m.id, field: f },
        q: f === 'today' ? `Would a rough range feel OK, or should we measure ${m.name.toLowerCase()} for two weeks first?` : f === 'owner' ? `Who would be the natural person to keep an eye on ${m.name.toLowerCase()}?` : `What's one simple way we could start counting ${m.name.toLowerCase()}?`,
        why: `${who} doesn't know yet, and that's a fine answer. A short check before building gives a real starting point instead of a guess. It goes on the plan as something to find out.`,
      });
      continue;
    }
    if (open(m, 'today')) {
      push({ id: `today:${m.id}`, q: `What's the number today for ${m.name.toLowerCase()}, and how do you know?`, why: `They said ${quote(src)}. Without today's number, nobody can tell later whether it worked. “I don't know” is a fine answer.`, target: { measureId: m.id, field: 'today' } });
    } else if (open(m, 'aim')) {
      push({ id: `aim:${m.id}`, q: `What would a good result for ${m.name.toLowerCase()} look like to ${who}?`, why: 'Let them set the aim in their own words. It keeps the plan theirs and avoids promising a number they never asked for.', target: { measureId: m.id, field: 'aim' } });
    } else if (open(m, 'how')) {
      push({ id: `how:${m.id}`, q: `Where would we see ${m.name.toLowerCase()} each month?`, why: 'If it is not already written down somewhere, we need a simple way to count it before changing anything.', target: { measureId: m.id, field: 'how' } });
    } else if (open(m, 'owner')) {
      push({ id: `owner:${m.id}`, q: `Who already keeps an eye on ${m.name.toLowerCase()}?`, why: 'A number with an owner gets checked. Without one it is forgotten after launch.', target: { measureId: m.id, field: 'owner' } });
    } else if (!m.confirmed && m.today && m.aim) {
      push({ id: `confirm:${m.id}`, q: `Read it back: “${m.name}: ${m.today} today, aiming for ${m.aim}.” Is that right?`, why: 'Saying it out loud lets them correct it now. Until they agree, the plan marks it “to confirm”.' });
    }
  }

  const goalsSaid = s.entries.filter((e) => e.kind === 'goal');
  if (goalsSaid.length && !s.measures.some((m) => !m.activity)) {
    const g = tidy(goalsSaid[goalsSaid.length - 1].text);
    push({ id: 'measure:goal', q: `If “${g.charAt(0).toLowerCase() + g.slice(1)}” were working, what would ${who} notice first?`, why: 'That turns the goal into something you can both check later, in their words rather than yours.' });
  }
  if (problems.length && !s.measures.some((m) => !m.activity)) {
    push({ id: 'measure:first', q: `What would “fixed” look like for ${who}?`, why: `You heard ${quote(problems[0].text)} but not what better looks like yet. Their answer becomes the measure the plan is built around.` });
  }
  const vague = s.entries.find((e) => (e.kind === 'goal' || e.kind === 'problem') && RE.vague.test(e.text));
  if (vague && !s.measures.some((m) => !m.activity && m.aim)) {
    const w = RE.vague.exec(vague.text)![0].toLowerCase();
    push({ id: `vague:${vague.id}`, q: `What does “${w}” look like on a normal day?`, why: `“${cap(w)}” can mean different things to different people. Pin it to something you could see or count, so nobody is surprised later.` });
  }
  if (s.entries.length >= 3 && !by('constraint').length) push({ id: 'limits', q: 'Is there anything we can’t touch or change?', why: industryHint(s) });
  if (problems.length + by('goal').length >= 2 && !by('scope').length) push({ id: 'scope', q: 'If we could only fix one thing first, which would it be?', why: `You have heard ${problems.length + by('goal').length} things they want better. Starting with one keeps the first version small and quick to show.` });
  if (problems.length && !by('who').length) push({ id: 'who', q: 'Who feels this most, day to day?', why: 'Knowing who is affected changes what to build first and who should try it.' });
  if (s.entries.length >= 4 && !by('timeline').length) push({ id: 'when', q: 'Is there a time of year this would be easiest to try?', why: 'A quiet month or a busy season gives the timeline a real anchor instead of a made-up date.' });
  if (s.entries.length >= 5 && !s.person.length) push({ id: 'person', q: `Ask ${who} something that isn't about the project.`, why: 'A personal detail or two makes the next conversation easier, and shows you were listening to them as a person.' });

  return order(s, out);
}

function order(s: Session, rules: Suggestion[]): Suggestion[] {
  const fresh = s.aiSuggestions.length && s.entries.length - s.aiAt <= 3 ? s.aiSuggestions : [];
  // Measure hygiene (find out, worth it, today) leads; Claude's ideas come next; generic gaps last.
  const lead = rules.filter((r) => /^(carried|find|worth|today|problem)/.test(r.id));
  const rest = rules.filter((r) => !lead.includes(r));
  let all = [...lead, ...fresh, ...rest].filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i);
  all = all.filter((x) => !s.covered.includes(x.id));
  const pinned = s.pinned.map((id) => all.find((x) => x.id === id)).filter(Boolean) as Suggestion[];
  const skipped = all.filter((x) => s.skipped.includes(x.id) && !s.pinned.includes(x.id));
  const normal = all.filter((x) => !s.skipped.includes(x.id) && !s.pinned.includes(x.id));
  skipped.sort((a, b) => s.skipped.indexOf(a.id) - s.skipped.indexOf(b.id));
  return [...pinned, ...normal, ...skipped];
}

// ---------------------------------------------------------------- measure ideas

/** Outcome measures worth asking about, from what they described. Ideas, never claims. */
export function measureIdeas(s: Session): string[] {
  const txt = s.entries.filter((e) => ['problem', 'goal', 'scope', 'who'].includes(e.kind)).map((e) => e.text.toLowerCase()).join(' ');
  if (!txt) return [];
  const ideas: string[] = [];
  const has = (re: RegExp) => re.test(txt);
  if (has(/takes forever|slow|too long|wait|behind|turnaround|onboard/)) ideas.push('How long it takes from start to finish');
  if (has(/manual|by hand|paperwork|forms?|re-?enter|data entry|chasing|admin/)) ideas.push('Hours a week the team spends on it');
  if (has(/mistakes?|errors?|redo|wrong|missing/)) ideas.push('How often something has to be redone or chased');
  if (has(/(clients?|customers?|patients?).{0,40}(feel|said|told|complain|hate|frustrat)|starting over|experience/)) ideas.push('What clients say about it (a one-question check-in)');
  if (has(/lost|fall(s)? through|follow[- ]?up|leads?/)) ideas.push('How many fall through the cracks each month');
  if (has(/calls?|emails?|phone|respond|reply/)) ideas.push('How long until someone gets a reply');
  const named = s.measures.map((m) => m.name.toLowerCase()).join(' ');
  return ideas.filter((i) => !named.includes(i.split(' ').slice(0, 3).join(' ').toLowerCase())).slice(0, 4);
}

export function ideaToSuggestion(idea: string, s: Session): Suggestion {
  return {
    id: `idea:${idea}`,
    q: `Ask about: ${idea.toLowerCase()}. Is that something ${firstName(s.client)} could count today?`,
    why: 'Outcome measures (time, hours, rework, how clients feel) show real change. If nobody counts it today, measuring for a couple of weeks first is an honest start.',
  };
}

// ---------------------------------------------------------------- plan

/** Light clean-up of the client's own words for the plan (Claude does better when it's on). */
export function tidy(t: string): string {
  return cap(
    t
      .replace(/["“”]/g, '')
      .replace(/^(honestly|so|well|yeah|um|uh|and|but|i mean|look)[, ]+/i, '')
      .replace(/^(i|we) (really |just )?(want|would like|'d like|need|wish|hope)( to| for)?\s+/i, '')
      .replace(/^(if we could|it'?d (also )?be nice to)\s+/i, '')
      .replace(/,?\s*(that would be|that'?d be) (huge|great|amazing|nice)\.?$/i, '')
      .replace(/\s+(is|are) the (worst|biggest|most painful) (parts?|pieces?|things?)\.?$/i, '')
      .replace(/,?\s*(let'?s )?(leave|save|park) (that|it) for later\.?$/i, '')
      .replace(/\s+is a whole (other|separate) project/i, '')
      .replace(/\.$/, '')
      .trim(),
  );
}

const lineOf = (e: Entry): PlanLine => ({ text: e.short ? cap(e.short.replace(/\.$/, '')) : tidy(e.text), from: e.text });

export function buildPlan(s: Session): Plan {
  const keep = s.entries.filter((e) => !isPricing(e.text));
  const by = (k: Kind) => keep.filter((e) => e.kind === k).map(lineOf);
  const goals = keep.filter((e) => e.kind === 'goal');
  const who = firstName(s.client);

  const measures: PlanMeasure[] = s.measures
    .filter((m) => !isPricing(`${m.name} ${m.today} ${m.aim}`))
    .map((m) => {
      const status: PlanMeasure['status'] = m.activity ? 'activity' : m.unknown.length || !m.today ? 'find-out' : m.confirmed ? 'confirmed' : 'to-confirm';
      const t = toQuantity(m.today);
      const a = toQuantity(m.aim);
      return {
        id: m.id,
        name: m.name,
        today: m.today ? `${m.today}${m.estimate ? ' (estimate)' : ''}` : m.unknown.includes('today') ? 'Not known yet' : 'Not asked yet',
        aim: m.aim || 'Their call',
        how: m.how || (m.unknown.includes('how') ? 'Not counted yet' : ''),
        owner: m.owner,
        status,
        bars: t && a && t.unit === a.unit && t.value > 0 ? { today: t.value, aim: a.value, unit: t.unit } : undefined,
      };
    });

  const findOut: string[] = [];
  for (const m of s.measures) {
    if (m.activity) continue;
    if (m.unknown.includes('today') || !m.today) findOut.push(`Measure ${m.name.toLowerCase()} for two weeks to get a real starting number`);
    if (m.unknown.includes('how') || (!m.how && m.today)) findOut.push(`Agree where ${m.name.toLowerCase()} gets counted`);
    if (m.unknown.includes('owner')) findOut.push(`Pick who keeps an eye on ${m.name.toLowerCase()}`);
  }
  for (const e of keep.filter((x) => x.kind === 'unknown')) {
    if (!s.measures.some((m) => e.about?.startsWith(m.name))) findOut.push(cap(e.about ? `Find out: ${e.about.replace(/\?$/, '')}` : `Find out: ${shorten(e.text, 60)}`));
  }
  // Once the conversation has started, prep questions nobody answered are still to find out.
  const qs = s.questions ?? [];
  const started = s.transcript.length > 0 || s.entries.length > 0 || qs.some((q) => q.status === 'answered');
  if (started) for (const q of qs) if (q.status === 'open') findOut.push(`Ask: ${q.q}`);
  const learned = qs.filter((q) => q.status === 'answered' && q.answer && !isPricing(q.answer)).map((q) => ({ q: q.q, a: q.answer }));

  const headline =
    s.headline ||
    s.aiHeadline ||
    (goals[0]
      ? cap((goals[0].short || goals[0].text).replace(/^(i|we)('d| would)? (want|like|hope|wish|need)( to| for)?\s+(our\s+)?/i, '').replace(/["“”]/g, '').replace(/\.$/, ''))
      : `A first plan for ${s.client.org || 'this project'}`);

  const tl = by('timeline');
  const inFirst = by('scope');
  const timeline = [
    { label: 'Learn', detail: ['Walk through today’s steps with the team', ...findOut.slice(0, 2)] },
    { label: 'Build', detail: [inFirst[0] ? `A small first version: ${inFirst[0].text.charAt(0).toLowerCase() + inFirst[0].text.slice(1)}` : 'A small first version of the most painful step'] },
    { label: 'Try', detail: ['Try it with a few people first', ...(tl[0] ? [`Timing: ${tl[0].text}`] : [])] },
    { label: 'Decide', detail: ['Compare the measures with today’s numbers, then decide together what comes next'] },
  ];

  const base: Plan = {
    headline,
    subhead: `A draft from today’s conversation with ${who}${s.client.org ? ` at ${s.client.org}` : ''}. Numbers come only from what was said. Anything marked “to confirm” or “find out” hasn’t been checked yet. Nothing here is a promise.`,
    today: by('problem'),
    who: by('who'),
    goals: goals.map(lineOf),
    measures,
    rules: by('constraint'),
    inFirst,
    later: by('later'),
    timeline,
    findOut: Array.from(new Set(findOut)),
    heldBack: s.entries.length - keep.length,
    learned,
    opportunities: [],
    decisions: [],
    metrics: [],
  };
  const ai = s.aiPlan;
  if (!ai) return base;
  // Claude's written plan, already checked against what was said, replaces the rule-built wording.
  // Measures stay as tracked, and open prep questions still count as things to find out.
  const lines = (xs: string[]): PlanLine[] => xs.map((text) => ({ text, from: '' }));
  const openQs = findOut.filter((f) => f.startsWith('Ask: '));
  return {
    ...base,
    headline: s.headline || ai.headline || base.headline,
    summary: ai.summary || undefined,
    today: lines(ai.today),
    who: lines(ai.who),
    goals: lines(ai.goals),
    rules: lines(ai.constraints),
    findOut: Array.from(new Set([...ai.findOut, ...openQs])),
    opportunities: [...ai.opportunities].sort((x, y) => y.impact - x.impact),
    decisions: ai.decisions,
    metrics: ai.metrics,
  };
}

export function planToMarkdown(s: Session): string {
  const p = buildPlan(s);
  const ms = p.measures.filter((m) => m.status !== 'activity');
  const sec = (title: string, body: string[]) => (body.length ? `\n## ${title}\n${body.join('\n')}\n` : '');
  const metricLine = (m: Metric) => `- **${m.name}**: today ${m.baseline || 'to measure'}; target ${m.target || 'to agree'}${m.how ? `; counted in ${m.how}` : ''}`;
  const choices = s.choices ?? {};
  const projects = s.projects ?? [];
  return [
    `# ${p.headline}`,
    '',
    p.summary ? `${p.summary}\n` : '',
    p.subhead,
    sec('Where help would pay off most', p.opportunities.map((o) => `- **${o.title}** (${o.area}, ${IMPACT_LABEL[o.impact] ?? 'Medium'} impact): ${o.detail}`)),
    sec(
      'Decisions',
      p.decisions.map((d) =>
        [`**${d.question}**${d.why ? ` ${d.why}` : ''}`, ...d.options.map((o) => `- ${choices[d.id] === o.id ? '[x]' : '[ ]'} ${o.label}${o.detail ? `: ${o.detail}` : ''}`), ''].join('\n'),
      ),
    ),
    ...projects.map((pr) =>
      [
        `\n## Project: ${pr.name}`,
        pr.goal,
        sec('Scope', [...pr.scopeIn.map((x) => `- In: ${x}`), ...pr.scopeOut.map((x) => `- Out: ${x}`)]),
        sec('Stages', pr.stages.map((st, i) => [`${i + 1}. **${st.name}**`, ...st.notes.map((n) => `   - ${n.text}`)].join('\n'))),
        sec("How we'll know it worked", pr.metrics.map(metricLine)),
        sec('Constraints', pr.constraints.map((x) => `- ${x}`)),
      ].join('\n'),
    ),
    sec("How we'll know it worked", [
      ...p.metrics.map(metricLine),
      ...ms.map((m) => `- **${m.name}**: today ${m.today}; target ${m.aim}${m.how ? `; counted in ${m.how}` : ''} (${STATUS_LABEL[m.status]})`),
    ]),
    sec('Constraints', p.rules.map((x) => `- ${x.text}`)),
  ].join('\n');
}

/** The consultant's side: what was learned, where things are, and what's still open. */
export function summaryToMarkdown(s: Session): string {
  const p = buildPlan(s);
  const sec = (title: string, body: string[]) => (body.length ? `\n## ${title}\n${body.join('\n')}\n` : '');
  return [
    sec('Where things are today', p.today.map((x) => `- ${x.text}`)),
    sec('What they want', p.goals.map((x) => `- ${x.text}`)),
    sec('Who it helps', p.who.map((x) => `- ${x.text}`)),
    sec('What we learned', p.learned.map((x) => `- **${x.q}** ${x.a}`)),
    sec('Still to find out', p.findOut.map((x) => `- ${x}`)),
  ].join('\n');
}

export const IMPACT_LABEL: Record<number, string> = { 3: 'High', 2: 'Medium', 1: 'Lower' };

export const STATUS_LABEL: Record<PlanMeasure['status'], string> = {
  confirmed: 'Confirmed with client',
  'to-confirm': 'To confirm',
  'find-out': 'Find out first',
  activity: 'Activity, not an outcome',
};

export function coverage(s: Session) {
  const has = (k: Kind) => s.entries.some((e) => e.kind === k);
  const real = s.measures.filter((m) => !m.activity);
  const measureScore = real.length ? real.reduce((n, m) => n + (m.today || m.unknown.includes('today') ? 0.5 : 0) + (m.aim ? 0.3 : 0) + (m.how || m.owner ? 0.2 : 0), 0) / real.length : 0;
  return [
    { label: 'What’s in the way', v: has('problem') ? 1 : 0 },
    { label: 'How we’ll know', v: measureScore },
    { label: 'Ground rules', v: has('constraint') ? 1 : 0 },
    { label: 'First version', v: has('scope') ? 1 : 0 },
    { label: 'Timing', v: has('timeline') ? 1 : 0 },
  ];
}

export function setMeasureField(s: Session, id: string, field: MeasureField, value: string): Session {
  return {
    ...s,
    measures: s.measures.map((m) =>
      m.id === id ? { ...m, [field]: value, edited: uniq([...m.edited, field]), unknown: value ? m.unknown.filter((f) => f !== field) : m.unknown } : m,
    ),
  };
}

/** A plain-text recap to paste into a follow-up email. Honest wording, no pricing. */
export function recapText(s: Session, me = BRAND.signOff): string {
  const p = buildPlan(s);
  const who = firstName(s.client);
  const bl = (xs: string[]) => xs.map((x) => `• ${x}`).join('\n');
  const ms = p.measures.filter((m) => m.status !== 'activity');
  const parts = [
    peopleOf(s.client).some((p) => p.name) ? `Hi ${who},` : 'Hi,',
    '',
    'Thanks for the conversation today. Here is what I heard, so you can correct anything I got wrong.',
  ];
  if (p.learned.length) parts.push('', 'What you told me', bl(p.learned.map((x) => `${x.q.replace(/\?$/, '')}: ${x.a}`)));
  if (p.today.length) parts.push('', 'Where things are today', bl(p.today.map((x) => x.text)));
  if (p.goals.length) parts.push('', 'What you would like', bl(p.goals.map((x) => x.text)));
  if (ms.length)
    parts.push('', 'How we would know it worked (your numbers; please check them)', bl(ms.map((m) => `${m.name}: today ${m.today.toLowerCase()}, your aim ${m.aim === 'Their call' ? 'still to set' : m.aim}`)));
  if (p.findOut.length) parts.push('', 'Still to find out before building anything', bl(p.findOut));
  if (p.rules.length) parts.push('', 'Ground rules I will work within', bl(p.rules.map((x) => x.text)));
  parts.push('', p.findOut.length ? 'A good next step would be finding out the open items above, so we start from real numbers.' : 'A good next step would be walking through today’s steps with your team.', '', me);
  return parts.join('\n');
}
