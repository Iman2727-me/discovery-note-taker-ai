export type Kind =
  | 'problem'
  | 'goal'
  | 'metric'
  | 'constraint'
  | 'scope'
  | 'later'
  | 'timeline'
  | 'who'
  | 'person'
  | 'unknown'
  | 'note';

export type Source = 'typed' | 'speech' | 'answer';

export interface Entry {
  id: string;
  kind: Kind;
  text: string;
  /** Short plan-ready wording (from Claude or edited by hand). Falls back to text. */
  short?: string;
  source: Source;
  at: number;
  /** The question this entry answered, if any. */
  about?: string;
  /** True once a person changed the kind by hand, so smart sorting leaves it alone. */
  locked?: boolean;
}

export type MeasureField = 'today' | 'aim' | 'how' | 'owner';

export interface Measure {
  id: string;
  name: string;
  today: string;
  aim: string;
  how: string;
  owner: string;
  /** The client said these out loud and agreed when read back. */
  confirmed: boolean;
  /** Fields the client said they don't know yet. */
  unknown: MeasureField[];
  /** Today's number is a rough estimate the client offered. */
  estimate: boolean;
  /** Looks like an activity count (logins, usage) rather than an outcome. */
  activity: boolean;
  /** Fields a person typed by hand; smart sorting never overwrites them. */
  edited: MeasureField[];
  fromEntry?: string;
}

export interface Person {
  name: string;
  role: string;
}

/** The business and the people in the conversation. Every part is optional. */
export interface Client {
  org: string;
  people: Person[];
  website?: string;
  /** The consultant's own prep research. Context only: never treated as something the client said. */
  background?: string;
}

/** A company prepped before the conversation. Kept for this visit only. */
export interface Company extends Client {
  id: string;
  /** Questions to get answered in the conversation. */
  questions: PrepQuestion[];
  /** Short on time: show only the most important questions. */
  quick?: QuickMeeting;
}

/** A short meeting: only the questions that fit in the minutes available are shown. */
export interface QuickMeeting {
  on: boolean;
  minutes: number;
}

/** 3 must ask, 2 good to ask, 1 if there's time. */
export type Importance = 1 | 2 | 3;

/** A question written during prep, with a short name to show at a glance. */
export interface PrepQuestion {
  q: string;
  label?: string;
  /** Category, like "Discovery" or "Metric discovery". */
  group?: string;
  /** How much it matters to get answered. Missing means 2. */
  importance?: Importance;
}

/** A prep question, answered in the background from what is heard. */
export interface Question {
  id: string;
  q: string;
  /** A few words to show at a glance; the full question is one click away. */
  label?: string;
  group?: string;
  answer: string;
  status: 'open' | 'answered';
  /** What was said that the answer came from. */
  quotes: string[];
  /** Only part of the question has been answered so far. */
  partial?: boolean;
  /** For a partial answer: the follow-up to ask to get the rest. */
  missing?: string;
  /** Who filled the answer: built-in matching, Claude, or the consultant by hand. */
  by?: 'rules' | 'claude' | 'you';
  /** How much it matters to get answered. Claude can change it as the conversation goes. Missing means 2. */
  importance?: Importance;
  /** Which way Claude last moved its importance, shown on the card. */
  moved?: 'up' | 'down';
  /** Claude added it during the conversation, and why. */
  added?: string;
  /** Taken off the list during the conversation (by Claude or by hand), and why. Can be restored. */
  setAside?: string;
  /** The consultant restored or pinned it, so Claude won't set it aside again. */
  kept?: boolean;
}

export interface Session {
  id: string;
  client: Client;
  entries: Entry[];
  measures: Measure[];
  person: string[];
  covered: string[];
  skipped: string[];
  pinned: string[];
  headline: string;
  transcript: string[];
  aiSuggestions: Suggestion[];
  aiAt: number;
  aiHeadline?: string;
  /** Which suggestion has been on top, since which entry. */
  topSince?: { id: string; at: number };
  /** Measure the client talked about most recently, and at which entry. */
  focus?: { measureId: string; at: number };
  /** Personal notes and open items carried over from an earlier conversation with the same person. */
  carried?: { person: string[]; findOut: string[]; when: number };
  /** The prepped company this conversation belongs to, so it can be resumed from there. */
  companyId?: string;
  /** Prep questions being answered as the conversation goes. */
  questions?: Question[];
  /** The prep question most recently asked out loud; what follows is likely its answer. */
  askedQ?: string;
  /** A fingerprint of the conversation when it was last downloaded, to tell if there's anything new. */
  downloadedSig?: string;
  /** The plan as Claude wrote it from the conversation, and the conversation fingerprint it was written from. */
  aiPlan?: AiPlan;
  aiPlanSig?: string;
  /** Choices made on the plan's decisions (decision id -> option id). */
  choices?: Record<string, string>;
  /** Projects built from different combinations of choices, shown as tabs. */
  projects?: Project[];
  activeProject?: string;
  /** Short on time: show only the most important questions. */
  quick?: QuickMeeting;
  /** How much had been heard (entries + transcript) at the last Claude update. */
  aiHeard?: number;
  createdAt: number;
}

export interface Suggestion {
  id: string;
  q: string;
  why: string;
  target?: { measureId: string; field: MeasureField };
  /** Where the suggestion came from, for the small label on the card. */
  from?: 'rules' | 'claude';
}

export interface PlanMeasure {
  id: string;
  name: string;
  today: string;
  aim: string;
  how: string;
  owner: string;
  status: 'confirmed' | 'to-confirm' | 'find-out' | 'activity';
  bars?: { today: number; aim: number; unit: string };
}

export interface PlanLine {
  text: string;
  from: string;
}

export interface Plan {
  headline: string;
  subhead: string;
  today: PlanLine[];
  who: PlanLine[];
  goals: PlanLine[];
  measures: PlanMeasure[];
  rules: PlanLine[];
  inFirst: PlanLine[];
  later: PlanLine[];
  timeline: { label: string; goal?: string; detail: string[] }[];
  findOut: string[];
  heldBack: number;
  /** Prep questions that were answered, with the answer. */
  learned: { q: string; a: string }[];
  /** Written by Claude, when available: a short overview and where help would pay off most. */
  summary?: string;
  opportunities: Opportunity[];
  /** Choices for the owner that shape the project. */
  decisions: Decision[];
  /** Numbers to watch, from Claude (measures tracked live are in `measures`). */
  metrics: Metric[];
}

export interface Opportunity {
  area: 'Operations' | 'Business intelligence';
  title: string;
  detail: string;
  /** How much it would matter to them, from what was said: 3 high, 2 medium, 1 lower. */
  impact: number;
}

/** A number to watch. Baseline and target only when they were said; empty otherwise. */
export interface Metric {
  name: string;
  baseline: string;
  target: string;
  how: string;
}

export interface DecisionOption {
  id: string;
  label: string;
  detail: string;
}

/** A choice the owner makes to shape the project. */
export interface Decision {
  id: string;
  question: string;
  why: string;
  options: DecisionOption[];
}

/** Claude's read of the conversation for the plan, checked before use. */
export interface AiPlan {
  headline: string;
  summary: string;
  today: string[];
  goals: string[];
  who: string[];
  findOut: string[];
  opportunities: Opportunity[];
  constraints: string[];
  metrics: Metric[];
  decisions: Decision[];
}

export interface StickyNote {
  id: string;
  text: string;
}

export interface Stage {
  id: string;
  name: string;
  notes: StickyNote[];
}

/** A project built from one combination of decisions. Several can exist side by side as tabs. */
export interface Project {
  id: string;
  name: string;
  goal: string;
  /** Decision id -> chosen option id. */
  choices: Record<string, string>;
  scopeIn: string[];
  scopeOut: string[];
  stages: Stage[];
  metrics: Metric[];
  constraints: string[];
  createdAt: number;
}
