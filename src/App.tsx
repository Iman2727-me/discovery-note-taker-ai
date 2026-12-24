import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  KIND_LABEL,
  STATUS_LABEL,
  addEntry,
  answer,
  buildPlan,
  coverage,
  clientLabel,
  firstName,
  ideaToSuggestion,
  peopleLine,
  peopleOf,
  isPricing,
  isOwnQuestion,
  isPromise,
  measureIdeas,
  recapText,
  newSession,
  planToMarkdown,
  summaryToMarkdown,
  sameClient,
  setMeasureField,
  suggestions,
  uid,
} from './lib/engine';
import { checkSmart, mergeAnalysis, requestAnalysis, requestAnswers, requestPlan, requestProject, requestQuestions, type SmartState } from './lib/ai';
import { IMPORTANCE_LABEL, MINUTES_PER_QUESTION, QUESTION_GROUPS, byImportance, hearQuestions, importanceOf, mergeAgenda, mergeAiAnswers, questionsFor, quickPick, setAnswer } from './lib/questions';
import type { Client, Company, Importance, Kind, Measure, MeasureField, Person, Plan, PrepQuestion, Question, QuickMeeting, Session, Suggestion } from './lib/types';
import { BRAND } from './brand';
import { AiSettings, fetchAiStatus } from './AiSettings';
import { speechSupported, useSpeech } from './useSpeech';
import { PlanView, SummaryView } from './PlanView';

/** Phrases kept per conversation: several hours of talk, still small enough for browser storage. */
const MAX_TRANSCRIPT = 6000;
const CUR = 'dnt-current-session';
const KINDS = Object.keys(KIND_LABEL) as Kind[];

// Every conversation is kept in this browser, each under its own key, so saving one phrase
// doesn't rewrite every conversation and personal notes carry into the next meeting.
const IDS = 'dnt-session-ids';
const COMPANIES = 'dnt-companies';
const SELECTED_CO = 'dnt-selected-company';
/** The conversation that was listening (and had the client's OK) when the page was left, to pick up after a refresh. */
const LISTENING = 'dnt-listening';
const CONSENTED = 'dnt-consented';
function readLocal(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function writeLocal(k: string, v: string | null) {
  try {
    if (v) localStorage.setItem(k, v);
    else localStorage.removeItem(k);
  } catch {
    /* not saved; fine */
  }
}
const sKey = (id: string) => `dnt-session-${id}`;
/** Set when the browser refuses to save (storage full or blocked), so the page can say so. */
let storageProblem = false;
const storageListeners = new Set<(bad: boolean) => void>();
function setStorageProblem(bad: boolean) {
  if (bad === storageProblem) return;
  storageProblem = bad;
  storageListeners.forEach((f) => f(bad));
}

function sessionIds(): string[] {
  try {
    return JSON.parse(localStorage.getItem(IDS) || '[]') as string[];
  } catch {
    return [];
  }
}
function loadAll(): Session[] {
  const out: Session[] = [];
  for (const id of sessionIds()) {
    try {
      const raw = localStorage.getItem(sKey(id));
      if (raw) out.push(JSON.parse(raw) as Session);
    } catch {
      /* skip one unreadable conversation, keep the rest */
    }
  }
  return out;
}
function loadOne(id: string | null): Session | null {
  if (!id) return null;
  try {
    const raw = localStorage.getItem(sKey(id));
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}
function writeSession(s: Session) {
  try {
    localStorage.setItem(sKey(s.id), JSON.stringify(s));
    const ids = sessionIds();
    if (!ids.includes(s.id)) localStorage.setItem(IDS, JSON.stringify([...ids, s.id]));
    setStorageProblem(false);
  } catch {
    setStorageProblem(true);
  }
}
function deleteSession(id: string) {
  try {
    localStorage.removeItem(sKey(id));
    localStorage.setItem(IDS, JSON.stringify(sessionIds().filter((x) => x !== id)));
    setStorageProblem(false);
  } catch {
    /* nothing more to do */
  }
}
function load(): Session | null {
  try {
    return loadOne(routeFromHash()?.id ?? localStorage.getItem(CUR));
  } catch {
    return null;
  }
}
function save(s: Session | null) {
  try {
    if (!s) {
      localStorage.removeItem(CUR);
      return;
    }
    writeSession(s);
    localStorage.setItem(CUR, s.id);
  } catch {
    /* see above */
  }
}

function loadCompanies(): Company[] {
  try {
    return JSON.parse(localStorage.getItem(COMPANIES) || '[]') as Company[];
  } catch {
    return [];
  }
}
function saveCompanies(cs: Company[]) {
  try {
    localStorage.setItem(COMPANIES, JSON.stringify(cs));
  } catch {
    setStorageProblem(true);
  }
}

/** The address bar tracks where you are, so the browser's back and forward buttons work. */
type View = 'talk' | 'summary' | 'plan';
function routeFromHash(): { id: string; view: View } | null {
  const m = window.location.hash.match(/^#\/c\/([^/]+)(\/(plan|summary))?$/);
  return m ? { id: decodeURIComponent(m[1]), view: (m[3] as View) || 'talk' } : null;
}
const hashFor = (s: Session | null, view: View) => (s ? `#/c/${encodeURIComponent(s.id)}${view === 'talk' ? '' : `/${view}`}` : '');

export default function App() {
  const [session, setSession] = useState<Session | null>(() => load());
  const [view, setView] = useState<View>(() => routeFromHash()?.view ?? 'talk');
  const [smart, setSmart] = useState<SmartState>('checking');
  const smartRef = useRef(smart);
  smartRef.current = smart;
  const [aiOpen, setAiOpen] = useState(false);
  const [aiName, setAiName] = useState('');
  const [thinking, setThinking] = useState(false);
  const [consentFor, setConsentFor] = useState<string | null>(() => readLocal(CONSENTED));
  const [present, setPresent] = useState(false);
  const [toast, setToast] = useState('');
  // Prepped companies are saved in this browser too.
  const [companies, setCompanies] = useState<Company[]>(loadCompanies);
  // The company open on the prep page survives a refresh.
  const [selectedCo, setSelectedCo] = useState<string | null>(() => readLocal(SELECTED_CO));
  useEffect(() => writeLocal(SELECTED_CO, selectedCo), [selectedCo]);
  const [storageFull, setStorageFull] = useState(storageProblem);
  const sRef = useRef(session);
  sRef.current = session;

  useEffect(() => save(session), [session]);
  useEffect(() => saveCompanies(companies), [companies]);
  useEffect(() => {
    storageListeners.add(setStorageFull);
    return () => void storageListeners.delete(setStorageFull);
  }, []);

  // Back and forward: each conversation (and its plan tab) has its own address.
  const firstRoute = useRef(true);
  useEffect(() => {
    const want = hashFor(session, view);
    const have = window.location.hash.replace(/^#$/, '');
    if (have === want) return;
    const url = want || window.location.pathname + window.location.search;
    if (firstRoute.current) window.history.replaceState(null, '', url);
    else window.history.pushState(null, '', url);
    firstRoute.current = false;
  }, [session?.id, view]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    firstRoute.current = false;
    const onPop = () => {
      const r = routeFromHash();
      const next = r ? loadOne(r.id) : null;
      if (sRef.current && sRef.current.id !== next?.id) {
        speechRef.current?.stop();
        setSelectedCo(sRef.current.companyId ?? null);
      }
      setSession(next);
      if (r) setView(r.view);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  // AI help: check the server now, and keep checking while it's off or paused, so a slow first
  // start of the server or one failed call doesn't leave it off for the rest of the visit.
  useEffect(() => {
    if (smart === 'on') return;
    let alive = true;
    const check = () => checkSmart().then((s) => alive && s === 'on' && setSmart('on'));
    if (smart === 'checking') checkSmart().then((s) => alive && setSmart((cur) => (cur === 'checking' ? s : cur)));
    const t = setInterval(check, 8000);
    window.addEventListener('focus', check);
    return () => {
      alive = false;
      clearInterval(t);
      window.removeEventListener('focus', check);
    };
  }, [smart]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  // Whose AI the text goes to, so the consent message can say so.
  useEffect(() => {
    if (smart === 'on') void fetchAiStatus().then((s) => setAiName(s?.label ?? ''));
  }, [smart]);

  const list = useMemo(() => (session ? suggestions(session) : []), [session]);
  const top = list[0] ?? null;
  const topRef = useRef(top);
  topRef.current = top;

  const add = useCallback((text: string, source: 'typed' | 'speech' = 'typed') => {
    setSession((s) => {
      if (!s) return s;
      const next = addEntry(s, text, { source, active: topRef.current });
      if (source !== 'typed') return next;
      // Typed notes go in the transcript too, marked, so they count toward answers and get saved.
      const heard = hearQuestions(next.questions ?? [], next.askedQ, text);
      const questions = smartRef.current === 'on' ? next.questions : heard.questions;
      return { ...next, transcript: [...next.transcript, `[Note] ${text}`].slice(-MAX_TRANSCRIPT), questions, askedQ: heard.askedQ };
    });
  }, []);

  // Speech: every finished phrase goes to the transcript and is matched against the prep
  // questions right away; the useful ones also become notes.
  const onHeard = useCallback(
    (text: string) => {
      if (!text) return;
      setSession((s) => {
        if (!s) return s;
        const heard = hearQuestions(s.questions ?? [], s.askedQ, text);
        // With Claude on, it writes the answers (restated, from the whole conversation); the
        // built-in matching only fills in when Claude isn't available.
        const questions = smartRef.current === 'on' ? s.questions : heard.questions;
        return { ...s, transcript: [...s.transcript, text].slice(-MAX_TRANSCRIPT), questions, askedQ: heard.askedQ };
      });
      const words = text.split(/\s+/).length;
      const s = sRef.current;
      if (!s || isOwnQuestion(text)) return;
      const probe = addEntry(s, text, { source: 'speech' });
      const kind = probe.entries[probe.entries.length - 1]?.kind;
      if ((kind && kind !== 'note') || words >= 9) add(text, 'speech');
    },
    [add],
  );
  const speech = useSpeech(onHeard);
  const speechRef = useRef(speech);
  speechRef.current = speech;

  // AI help: after new notes settle, ask Claude to tidy and suggest. Rules keep working meanwhile.
  const entryCount = session?.entries.length ?? 0;
  useEffect(() => {
    if (smart !== 'on' || !session || entryCount === 0 || session.aiAt === entryCount) return;
    const id = session.id;
    const t = setTimeout(async () => {
      const cur = sRef.current;
      if (!cur || cur.id !== id) return;
      setThinking(true);
      try {
        const out = await requestAnalysis(cur, topRef.current?.q);
        if (out) setSession((s) => (s && s.id === id ? mergeAnalysis(s, out, cur.entries.length) : s));
      } catch {
        setSmart('error');
      } finally {
        setThinking(false);
      }
    }, 1800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryCount, smart]);

  // Live answers: shortly after each new phrase, Claude rereads the transcript and fills in the
  // prep questions. One request at a time; if more was heard meanwhile, it runs again right after.
  const heardCount = session?.transcript.length ?? 0;
  const answering = useRef(false);
  const again = useRef(false);
  const runAnswers = useCallback(async () => {
    const cur = sRef.current;
    if (!cur || !cur.questions?.length || !cur.transcript.length) return;
    if (answering.current) {
      again.current = true;
      return;
    }
    answering.current = true;
    setThinking(true);
    try {
      const out = await requestAnswers(cur);
      setSession((s) => {
        if (!s || s.id !== cur.id) return s;
        const heard = s.transcript.join('\n');
        return { ...s, questions: mergeAgenda(mergeAiAnswers(s.questions ?? [], out.answers, heard), out, heard) };
      });
    } catch {
      /* the built-in matching keeps working */
    } finally {
      answering.current = false;
      setThinking(false);
      if (again.current) {
        again.current = false;
        void runAnswers();
      }
    }
  }, []);
  useEffect(() => {
    if (smart !== 'on' || heardCount === 0) return;
    const t = setTimeout(() => void runAnswers(), 500);
    return () => clearTimeout(t);
  }, [heardCount, smart, runAnswers]);

  const start = (client: Client, questions: PrepQuestion[], companyId?: string, quick?: QuickMeeting) => {
    speech.stop();
    setSession({ ...newSession(client, loadAll(), questions), companyId, ...(quick?.on ? { quick } : {}) });
    setView('talk');
  };
  const open = (s: Session) => {
    speech.stop();
    setSession(s);
    setView('talk');
  };
  // Back to the company list. The conversation is already saved; it can be resumed from there.
  // If it hasn't been downloaded since the last change, ask first.
  const [leaving, setLeaving] = useState(false);
  const unsaved = !!session && needsDownload(session);
  const leaveNow = () => {
    setLeaving(false);
    writeLocal(LISTENING, null);
    speech.stop();
    if (sRef.current) setSelectedCo(sRef.current.companyId ?? null);
    save(null);
    setSession(null);
  };
  const goHome = () => (unsaved ? setLeaving(true) : leaveNow());
  const [planWriting, setPlanWriting] = useState(false);
  const [planError, setPlanError] = useState('');
  const planStale = (s: Session) => smartRef.current === 'on' && hasContent(s) && s.aiPlanSig !== progressSig(s);
  /** Has Claude (re)write the plan if anything changed since it last did. Returns the updated session. */
  const writePlan = async (cur: Session, force = false): Promise<Session> => {
    if (!force && !planStale(cur)) return cur;
    setPlanWriting(true);
    setPlanError('');
    try {
      const aiPlan = await requestPlan(cur);
      const sig = progressSig(cur);
      setSession((s) => (s && s.id === cur.id ? { ...s, aiPlan, aiPlanSig: sig } : s));
      return { ...cur, aiPlan, aiPlanSig: sig };
    } catch {
      setPlanError('Couldn’t update the written plan just now. Showing the last version.');
      return cur;
    } finally {
      setPlanWriting(false);
    }
  };
  const [building, setBuilding] = useState(false);
  const [buildError, setBuildError] = useState('');
  const buildProject = async () => {
    const cur = sRef.current;
    if (!cur?.aiPlan) return;
    setBuilding(true);
    setBuildError('');
    try {
      const project = await requestProject(cur, cur.aiPlan, cur.choices ?? {});
      setSession((s) => (s && s.id === cur.id ? { ...s, projects: [...(s.projects ?? []), project], activeProject: project.id } : s));
    } catch {
      setBuildError('Couldn’t build the project just now. Try again in a moment.');
    } finally {
      setBuilding(false);
    }
  };
  const downloadNow = () => {
    const start = sRef.current;
    if (!start) return;
    const finish = (cur: Session) => {
      downloadEverything(cur);
      const sig = exportSig(cur);
      setSession((s) => (s && s.id === cur.id ? { ...s, downloadedSig: sig } : s));
      // Already left the conversation while the plan was being written: save the mark directly.
      if (!sRef.current) writeSession({ ...cur, downloadedSig: sig });
    };
    // Make sure the download has an up-to-date written plan; no wait when it already does.
    if (planStale(start)) void writePlan(start).then(finish);
    else finish(start);
  };
  useEffect(() => {
    if (view === 'talk' || !session || planWriting || !planStale(session)) return;
    void writePlan(session);
  }, [view, session?.id, smart]); // eslint-disable-line react-hooks/exhaustive-deps
  // Closing the tab or reloading with changes not downloaded: the browser asks first.
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);
  const canListen = speechSupported() && CAN_LISTEN;
  // Remember the client's OK and whether we were listening, so a refresh picks up where it left off.
  useEffect(() => {
    if (consentFor && !consentFor.startsWith('ask:')) writeLocal(CONSENTED, consentFor);
  }, [consentFor]);
  useEffect(() => {
    if (canListen && session && readLocal(LISTENING) === session.id && readLocal(CONSENTED) === session.id) speech.start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id]);
  const listenOn = () => {
    if (session) writeLocal(LISTENING, session.id);
    speech.start();
  };
  const listenOff = () => {
    writeLocal(LISTENING, null);
    speech.stop();
  };
  const listenHint = !CAN_LISTEN ? 'Listening works on the real site.' : !speechSupported() ? 'This browser can’t listen. Chrome or Edge can.' : '';

  const listenClick = () => {
    if (!session) return;
    if (speech.listening) listenOff();
    else if (consentFor !== session.id) setConsentFor(`ask:${session.id}`);
    else listenOn();
  };

  const storageNote = storageFull && (
    <div className="storage-warn" role="alert">
      This browser’s storage is full, so new changes aren’t being saved. Download transcripts you want to keep, then delete old conversations.
    </div>
  );

  const aiDialog = aiOpen && (
    <AiSettings
      onClose={() => setAiOpen(false)}
      onChange={() => {
        setAiName('');
        setSmart('checking');
      }}
    />
  );

  if (!session)
    return (
      <>
        {storageNote}
        {aiDialog}
        <Start companies={companies} setCompanies={setCompanies} selected={selectedCo} setSelected={setSelectedCo} onStart={start} onOpen={open} smart={smart} onAi={() => setAiOpen(true)} />
      </>
    );

  const live = speech.listening;
  const plan = buildPlan(session);

  return (
    <div className={present ? 'present' : ''}>
      {storageNote}
      {aiDialog}
      <header className="top">
        <div className="row top-left">
          <button className="back" onClick={goHome} aria-label="Back to companies">
            ← Companies
          </button>
          <div className="brand">
            {BRAND.name} <span>{BRAND.suffix}</span>
          </div>
        </div>
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={view === 'talk'} onClick={() => setView('talk')}>
            Conversation
          </button>
          <button role="tab" aria-selected={view === 'summary'} onClick={() => setView('summary')}>
            Summary
          </button>
          <button role="tab" aria-selected={view === 'plan'} onClick={() => setView('plan')}>
            Plan
          </button>
        </div>
        <div className="row ctl">
          {view !== 'talk' && (
            <button className={`listen ${live ? 'on' : ''}`} onClick={listenClick} disabled={!canListen} title={listenHint}>
              <span className="dot" />
              {live ? 'Listening' : 'Start listening'}
            </button>
          )}
          <button className={`dl ${unsaved ? 'unsaved' : ''}`} onClick={downloadNow} title={unsaved ? 'Not downloaded since the last change' : 'Downloaded'}>
            {unsaved && <span className="dot" />}
            Download
          </button>
          <Menu
            onNew={goHome}
            onCopy={async () => {
              await copy(planToMarkdown(session));
              setToast('Plan copied as text');
            }}
            onTranscript={downloadNow}
          />
        </div>
      </header>

      {leaving && (
        <div className="modal" role="dialog" aria-modal="true" aria-labelledby="leave-h">
          <div className="modal-box">
            <h2 id="leave-h">Download before you go?</h2>
            <p>The answers, plan and transcript from this conversation haven’t been downloaded since the last change. They stay saved in this browser either way.</p>
            <div className="row">
              <button
                className="pri"
                onClick={() => {
                  downloadNow();
                  leaveNow();
                }}
              >
                Download everything
              </button>
              <button onClick={leaveNow}>Leave without downloading</button>
              <button className="ghost" onClick={() => setLeaving(false)}>
                Stay
              </button>
            </div>
          </div>
        </div>
      )}

      {consentFor === `ask:${session.id}` && (
        <Consent
          name={firstName(session.client)}
          ai={smart === 'on' ? aiName || 'the connected AI service' : ''}
          onCancel={() => setConsentFor(null)}
          onOk={() => {
            setConsentFor(session.id);
            listenOn();
          }}
        />
      )}

      <main className="wrap">
        {view === 'talk' ? (
          <Conversation
            s={session}
            list={list}
            set={setSession}
            add={add}
            onListen={listenClick}
            canListen={canListen}
            listenHint={listenHint}
            listening={live}
            interim={speech.interim}
            speechError={speech.error}
            thinking={thinking}
          />
        ) : view === 'summary' ? (
          <SummaryView s={session} plan={plan} qs={session.questions ?? []} />
        ) : (
          <PlanView
            s={session}
            plan={plan}
            smart={smart}
            writing={planWriting}
            writeError={planError}
            stale={planStale(session)}
            onRewrite={() => void writePlan(session, true)}
            onBuild={() => void buildProject()}
            building={building}
            buildError={buildError}
            canPrint={CAN_PRINT}
            set={setSession}
            present={present}
            setPresent={setPresent}
            onCopy={async () => {
              await copy(planToMarkdown(session));
              setToast('Plan copied as text');
            }}
            onRecap={async () => {
              await copy(recapText(session));
              setToast('Recap copied. Paste it into a follow-up email and edit as you like.');
            }}
          />
        )}
        <footer className="foot">
          <span>
            AI help: {smart === 'on' ? (thinking ? 'updating…' : `on${aiName ? ` (${aiName})` : ''}`) : smart === 'checking' ? 'checking…' : smart === 'error' ? 'paused' : 'off, using built-in rules'}
          </span>{' '}
          <button className="link" onClick={() => setAiOpen(true)}>
            {smart === 'on' ? 'AI settings' : 'Connect AI'}
          </button>
        </footer>
      </main>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

/** The one-file demo runs inside a page that can't print. */
const CAN_PRINT = import.meta.env.MODE !== 'demo';
const CAN_LISTEN = import.meta.env.MODE !== 'demo';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = document.createElement('textarea');
    t.value = text;
    document.body.appendChild(t);
    t.select();
    document.execCommand('copy');
    t.remove();
  }
}

// ---------------------------------------------------------------- start

const blankPerson = (): Person => ({ name: '', role: '' });
/** Indexes of questions, grouped by category in a fixed order; anything uncategorized goes last under "Other". */
function sectionsOf(qs: { group?: string }[]): { group: string; idx: number[] }[] {
  const order: string[] = [...QUESTION_GROUPS];
  const by = new Map<string, number[]>();
  qs.forEach((q, i) => {
    const g = q.group && order.includes(q.group) ? q.group : 'Other';
    by.set(g, [...(by.get(g) ?? []), i]);
  });
  return [...order, 'Other'].filter((g) => by.has(g)).map((g) => ({ group: g, idx: by.get(g)! }));
}
function progressLabel(s: Session): string {
  const qs = s.questions ?? [];
  if (qs.length) return `${qs.filter((q) => q.status === 'answered').length} of ${qs.length} answered`;
  return `${s.entries.length} notes`;
}
const initials = (s: string) =>
  s
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
const blankCompany = (): Company => ({ id: uid('c'), org: '', website: '', people: [blankPerson()], background: '', questions: [] });
const move = <T,>(xs: T[], from: number, to: number): T[] => {
  const out = xs.slice();
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
};

function Start({
  companies,
  setCompanies,
  selected,
  setSelected,
  onStart,
  onOpen,
  smart,
  onAi,
}: {
  companies: Company[];
  setCompanies: React.Dispatch<React.SetStateAction<Company[]>>;
  selected: string | null;
  setSelected: (id: string | null) => void;
  onStart: (c: Client, questions: PrepQuestion[], companyId?: string, quick?: QuickMeeting) => void;
  onOpen: (s: Session) => void;
  smart: SmartState;
  onAi: () => void;
}) {
  const [all, setAll] = useState<Session[]>(() => loadAll().sort((a, b) => b.createdAt - a.createdAt));
  const past = all.filter((x) => x.entries.length || x.transcript.length || x.questions?.some((q) => q.status === 'answered'));
  const [asking, setAsking] = useState<string | null>(null);
  const co = companies.find((x) => x.id === selected) ?? null;
  const [find, setFind] = useState('');
  const needle = find.trim().toLowerCase();
  const shown = companies.filter(
    (c) => !needle || c.id === selected || [c.org, c.website, ...c.people.map((p) => p.name)].some((t) => t?.toLowerCase().includes(needle)),
  );
  const addCompany = () => {
    setFind('');
    const c = blankCompany();
    setCompanies((xs) => [...xs, c]);
    setSelected(c.id);
  };
  return (
    <div className="start-page">
      <header className="top">
        <div className="brand">
          {BRAND.name} <span>{BRAND.suffix}</span>
        </div>
        <button className="dl" onClick={onAi}>
          {smart === 'on' ? 'AI connected' : 'Connect AI'}
        </button>
      </header>
      <main className="wrap start">
        <div className="start-grid">
          <aside className="start-side">
            <div className="panel">
              <div className="panel-head">
                <h2>Companies</h2>
                <span className="count">{companies.length}</span>
              </div>
              <input
                type="search"
                className="company-search"
                placeholder="Search name or owner"
                aria-label="Search companies"
                value={find}
                onChange={(e) => setFind(e.target.value)}
              />
              {companies.length === 0 && <p className="panel-note">No companies yet. Add the first one you’re meeting.</p>}
              {companies.length > 0 && shown.length === 0 && <p className="panel-note">No company matches “{find.trim()}”.</p>}
              <ul className="companies">
                {shown.map((c) => (
                  <li key={c.id}>
                    <button className={`company ${c.id === selected ? 'sel' : ''}`} aria-pressed={c.id === selected} onClick={() => setSelected(c.id)}>
                      <span className="avatar" aria-hidden="true">
                        {initials(c.org) || '+'}
                      </span>
                      <span className="company-text">
                        <span className="company-name">
                          {c.org.trim() || 'Untitled company'}
                        </span>
                        <span className="company-sub">{peopleLine(c) || 'No people yet'}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <button className="add-company" onClick={addCompany}>
                + Add a company
              </button>
            </div>
            {past.length > 0 && (
              <div className="panel">
                <div className="panel-head">
                  <h2>Earlier conversations</h2>
                </div>
                <ul className="past">
                  {past.map((x) => (
                    <li key={x.id}>
                      <button className="link" onClick={() => onOpen(x)}>
                        {clientLabel(x.client)}
                      </button>
                      <span className="mini">
                        {new Date(x.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · {progressLabel(x)}
                      </span>
                      {asking === x.id ? (
                        <span className="row sm-gap">
                          <span className="mini">Delete from this device?</span>
                          <button
                            className="sm"
                            onClick={() => {
                              deleteSession(x.id);
                              setAll(all.filter((y) => y.id !== x.id));
                              setAsking(null);
                            }}
                          >
                            Delete
                          </button>
                          <button className="ghost sm" onClick={() => setAsking(null)}>
                            Keep
                          </button>
                        </span>
                      ) : (
                        <button className="x sm" aria-label={`Delete conversation: ${clientLabel(x.client)}`} onClick={() => setAsking(x.id)}>
                          ×
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
          {co ? (
            <Prep
              key={co.id}
              co={co}
              past={past}
              resume={all.find((x) => x.companyId === co.id)}
              onResume={onOpen}
              smart={smart}
              update={(f) => setCompanies((xs) => xs.map((x) => (x.id === co.id ? f(x) : x)))}
              onRemove={() => {
                setCompanies((xs) => xs.filter((x) => x.id !== co.id));
                setSelected(null);
              }}
              onStart={() => onStart({ org: co.org.trim(), website: co.website?.trim(), people: peopleOf(co), background: co.background?.trim() }, co.questions, co.id, co.quick)}
            />
          ) : (
            <div className="panel start-empty">
              <h2>{companies.length ? 'Select a company' : 'Start with a company'}</h2>
              <p>{companies.length ? 'Choose a company from the list or add a new one.' : 'Add the company you’re meeting, or jump right in and type notes as you talk.'}</p>
              <div className="row">
                <button className="pri" onClick={addCompany}>
                  + Add a company
                </button>
                <button className="ghost" onClick={() => onStart({ org: '', people: [] }, [])}>
                  Jump right in
                </button>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

function Prep({
  co,
  past,
  resume,
  onResume,
  smart,
  update,
  onRemove,
  onStart,
}: {
  co: Company;
  past: Session[];
  resume?: Session;
  onResume: (s: Session) => void;
  smart: SmartState;
  update: (f: (c: Company) => Company) => void;
  onRemove: () => void;
  onStart: () => void;
}) {
  const [suggesting, setSuggesting] = useState(false);
  const [suggestError, setSuggestError] = useState('');
  const setQs = (qs: PrepQuestion[]) => update((c) => ({ ...c, questions: qs }));
  const setQ = (i: number, p: Partial<PrepQuestion>) => setQs(co.questions.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const filled = (qs: PrepQuestion[]) => qs.filter((q) => q.q.trim());
  const suggest = async () => {
    setSuggestError('');
    const have = new Set(co.questions.map((q) => q.q.trim().toLowerCase()));
    setSuggesting(true);
    try {
      const more = await requestQuestions(co, filled(co.questions).map((q) => q.q));
      update((c) => ({ ...c, questions: [...filled(c.questions), ...more.filter((q) => !have.has(q.q.toLowerCase()))] }));
    } catch {
      setSuggestError('Couldn’t get suggestions right now. Try again in a moment.');
    } finally {
      setSuggesting(false);
    }
  };
  const people = co.people.length ? co.people : [blankPerson()];
  const setPeople = (ps: Person[]) => update((c) => ({ ...c, people: ps }));
  const setPerson = (i: number, p: Partial<Person>) => setPeople(people.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const knownNames = Array.from(new Set(past.flatMap((x) => peopleOf(x.client).map((p) => p.name)).filter(Boolean)));
  const metBefore = past.some((x) => sameClient(co, x.client));
  const [qOpen, setQOpen] = useState(() => {
    try {
      return localStorage.getItem(PREP_Q_OPEN) !== '0';
    } catch {
      return true;
    }
  });
  const toggleQs = () => {
    setQOpen(!qOpen);
    try {
      localStorage.setItem(PREP_Q_OPEN, qOpen ? '0' : '1');
    } catch {
      /* only a convenience */
    }
  };
  const mustAsk = co.questions.filter((q) => q.q.trim() && importanceOf(q) === 3).length;
  return (
    <form
      className="panel start-form"
      onSubmit={(e) => {
        e.preventDefault();
        onStart();
      }}
    >
      <div className="prep-head">
        <h2>{co.org.trim() || 'New company'}</h2>
      </div>
      <div className="prep-actions">
        <div className="row">
          {resume ? (
            <>
              <button type="button" className="pri" onClick={() => onResume(resume)}>
                Resume conversation
              </button>
              <button type="submit">Start a new conversation</button>
            </>
          ) : (
            <button className="pri" type="submit">
              Start the conversation
            </button>
          )}
        </div>
        {resume && (
          <p className="mini">
            Last conversation {new Date(resume.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · {progressLabel(resume)}
          </p>
        )}
        {metBefore && !resume && <p className="mini">Previous conversation on file.</p>}
      </div>
      <div className="prep-two">
        <label>
          Business
          <input value={co.org} onChange={(e) => update((c) => ({ ...c, org: e.target.value }))} placeholder="Company or organization" autoFocus={!co.org} />
        </label>
        <label>
          Website
          <input value={co.website ?? ''} onChange={(e) => update((c) => ({ ...c, website: e.target.value }))} placeholder="example.com" />
        </label>
      </div>
      <fieldset className="people">
        <legend>Who you’ll be talking with</legend>
        {people.map((p, i) => (
          <div key={i} className="person-row">
            <input value={p.name} list="known-names" onChange={(e) => setPerson(i, { name: e.target.value })} placeholder="Name" aria-label={`Person ${i + 1} name`} />
            <input value={p.role} onChange={(e) => setPerson(i, { role: e.target.value })} placeholder="Role" aria-label={`Person ${i + 1} role`} />
            <button
              type="button"
              className="x"
              aria-label={`Remove person ${i + 1}`}
              onClick={() => setPeople(people.length > 1 ? people.filter((_, j) => j !== i) : [blankPerson()])}
            >
              ×
            </button>
          </div>
        ))}
        <datalist id="known-names">
          {knownNames.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
        <button type="button" className="ghost sm add-person" onClick={() => setPeople([...people, blankPerson()])}>
          + Add another person
        </button>
      </fieldset>
      <label>
        Background research
        <textarea
          value={co.background ?? ''}
          onChange={(e) => update((c) => ({ ...c, background: e.target.value }))}
          placeholder="Research notes"
          rows={8}
        />
      </label>
      <fieldset className="qlist">
        <legend>
          <button type="button" className="q-toggle" aria-expanded={qOpen} onClick={toggleQs}>
            <span className="chev" aria-hidden="true">
              {qOpen ? '▾' : '▸'}
            </span>
            Questions to get answered <span className="count">{co.questions.length}</span>
          </button>
        </legend>
        <QuickToggle quick={co.quick} onChange={(quick) => update((c) => ({ ...c, quick }))} total={co.questions.filter((q) => q.q.trim()).length} />
        {!qOpen && (
          <p className="mini">
            {co.questions.length} questions, {mustAsk} marked must ask.{' '}
            <button type="button" className="link" onClick={toggleQs}>
              Show them
            </button>
          </p>
        )}
        {qOpen && (
          <>
            {sectionsOf(co.questions).map(({ group, idx }) => (
              <div key={group} className="q-section">
                <h4 className="q-group">{group}</h4>
                <ol>
                  {idx.map((i, k) => {
                    const q = co.questions[i];
                    return (
                      <li key={i} className="q-row">
                        <span className="q-num">{i + 1}</span>
                        <div className="q-fields">
                          <div className="q-meta">
                            <input
                              className="q-label"
                              value={q.label ?? ''}
                              placeholder="Short name"
                              aria-label={`Short name for question ${i + 1}`}
                              onChange={(e) => setQ(i, { label: e.target.value })}
                              onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
                            />
                            <select className="q-group-pick" value={q.group ?? ''} aria-label={`Category for question ${i + 1}`} onChange={(e) => setQ(i, { group: e.target.value || undefined })}>
                              <option value="">Other</option>
                              {QUESTION_GROUPS.map((g) => (
                                <option key={g} value={g}>
                                  {g}
                                </option>
                              ))}
                            </select>
                            <select
                              className={`q-imp imp-${importanceOf(q)}`}
                              value={importanceOf(q)}
                              aria-label={`Priority for question ${i + 1}`}
                              onChange={(e) => setQ(i, { importance: Number(e.target.value) as Importance })}
                            >
                              {([3, 2, 1] as Importance[]).map((v) => (
                                <option key={v} value={v}>
                                  {IMPORTANCE_LABEL[v]}
                                </option>
                              ))}
                            </select>
                          </div>
                          <textarea
                            rows={1}
                            className="q-input"
                            value={q.q}
                            aria-label={`Question ${i + 1}`}
                            onChange={(e) => setQ(i, { q: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key !== 'Enter') return;
                              e.preventDefault();
                              setQs([...co.questions.slice(0, i + 1), { q: '', group: q.group }, ...co.questions.slice(i + 1)]);
                              setTimeout(() => (document.querySelector(`[aria-label="Short name for question ${i + 2}"]`) as HTMLInputElement | null)?.focus());
                            }}
                          />
                        </div>
                        <button type="button" className="x" aria-label={`Move question ${i + 1} up`} disabled={k === 0} onClick={() => setQs(move(co.questions, i, idx[k - 1]))}>
                          ↑
                        </button>
                        <button type="button" className="x" aria-label={`Move question ${i + 1} down`} disabled={k === idx.length - 1} onClick={() => setQs(move(co.questions, i, idx[k + 1]))}>
                          ↓
                        </button>
                        <button type="button" className="x" aria-label={`Remove question ${i + 1}`} onClick={() => setQs(co.questions.filter((_, j) => j !== i))}>
                          ×
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </div>
            ))}
            <div className="row">
              <button type="button" className="ghost sm add-person" onClick={() => setQs([...co.questions, { q: '' }])}>
                + Add a question
              </button>
              {smart === 'on' && (
                <button type="button" className="ghost sm add-person" disabled={suggesting} onClick={suggest}>
                  {suggesting ? 'Suggesting…' : 'Suggest questions from research'}
                </button>
              )}
            </div>
            {co.questions.length === 0 && (
              <p className="mini">
                Add the questions you want answered by the end of the meeting.{smart !== 'on' && ' With AI connected, the app can also suggest some from your research.'}
              </p>
            )}
            {suggestError && <p className="mini">{suggestError}</p>}
          </>
        )}
      </fieldset>
      <div className="row">
        <button type="button" className="ghost" onClick={onRemove}>
          Remove company
        </button>
      </div>
    </form>
  );
}

const PREP_Q_OPEN = 'dnt-prep-questions-open';

/** "Quick meeting": a checkbox and the minutes available. Shows how many questions that leaves room for. */
function QuickToggle({ quick, onChange, total }: { quick?: QuickMeeting; onChange: (q: QuickMeeting) => void; total: number }) {
  const minutes = quick?.minutes ?? 15;
  const n = Math.min(total, questionsFor(minutes));
  return (
    <div className={`quick ${quick?.on ? 'on' : ''}`}>
      <label className="check">
        <input type="checkbox" checked={!!quick?.on} onChange={(e) => onChange({ on: e.target.checked, minutes })} />
        Quick meeting
      </label>
      {quick?.on && (
        <>
          <label className="quick-min">
            <input
              type="number"
              min={1}
              max={240}
              inputMode="numeric"
              value={minutes || ''}
              aria-label="Minutes you have"
              onChange={(e) => onChange({ on: true, minutes: Math.max(0, Math.min(240, Number(e.target.value) || 0)) })}
            />
            minutes
          </label>
          <span className="mini">
            Shows the {n === 1 ? 'one most important question' : `${n} most important questions`} (about {MINUTES_PER_QUESTION} minutes each).
          </span>
        </>
      )}
    </div>
  );
}

function Menu({ onNew, onCopy, onTranscript }: { onNew: () => void; onCopy: () => void; onTranscript: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="menu">
      <button className="ghost" aria-expanded={open} onClick={() => setOpen(!open)} aria-label="More">
        •••
      </button>
      {open && (
        <div className="menu-pop" onClick={() => setOpen(false)}>
          <button onClick={onCopy}>Copy plan as text</button>
          <button onClick={onTranscript}>Download transcript</button>
          {CAN_PRINT && <button onClick={() => window.print()}>Print plan</button>}
          <button onClick={onNew}>Back to companies</button>
        </div>
      )}
    </div>
  );
}

function Consent({ name, ai, onOk, onCancel }: { name: string; ai: string; onOk: () => void; onCancel: () => void }) {
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="consent-h">
      <div className="modal-box">
        <h2 id="consent-h">Before you start listening</h2>
        <p>
          Let {name} know you’re using this to take notes, and ask if that’s okay. Your browser turns speech into text, and may send the audio to its maker’s
          speech service to do that. This app saves no audio.{' '}
          {ai ? `The text is saved in this browser and also sent to ${ai} to write answers.` : 'The text stays in this browser.'}
        </p>
        <div className="row">
          <button className="pri" onClick={onOk}>
            {cap(name)} said it’s okay
          </button>
          <button onClick={onCancel}>Not now, I’ll type notes</button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- conversation

function Conversation({
  s,
  list,
  set,
  add,
  onListen,
  canListen,
  listenHint,
  listening,
  interim,
  speechError,
  thinking,
}: {
  s: Session;
  list: Suggestion[];
  set: React.Dispatch<React.SetStateAction<Session | null>>;
  add: (t: string) => void;
  onListen: () => void;
  canListen: boolean;
  listenHint: string;
  listening: boolean;
  interim: string;
  speechError: string;
  thinking: boolean;
}) {
  const top = list[0];
  const [note, setNote] = useState('');
  const who = firstName(s.client);
  const ideas = measureIdeas(s);
  const upd = (f: (x: Session) => Session) => set((x) => (x ? f(x) : x));
  const qs = s.questions ?? [];
  const done = qs.filter((q) => q.status === 'answered' && !q.partial).length;
  // With no questions prepared, notes are the main thing, so they start unfolded.
  const [notesOpen] = useState(qs.length === 0);
  const partly = qs.filter((q) => q.status === 'answered' && q.partial).length;

  return (
    <section>
      <div className="who">{[s.client.org, peopleLine(s.client) && `With ${peopleLine(s.client)}`].filter(Boolean).join(' · ') || 'New conversation'}</div>
      <div className={`listenbar ${listening ? 'on' : ''}`}>
        <button className="mic" onClick={onListen} disabled={!canListen} title={listenHint} aria-label={listening ? 'Stop listening' : 'Start listening'}>
          <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
            <path fill="currentColor" d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-2.08A7 7 0 0 0 19 12h-2Z" />
          </svg>
        </button>
        <div className="lb-text">
          <div className="lb-title">{listening ? 'Listening' : 'Start listening'}</div>
          <div className="lb-sub" aria-live="polite">
            {speechError ||
              (listening
                ? interim
                  ? `“${interim}”`
                  : thinking
                    ? 'Updating answers…'
                    : 'Answers fill in as you talk.'
                : listenHint || 'Tap the microphone. Answers fill in as you talk.')}
          </div>
        </div>
        <div className="lb-progress" data-testid="q-progress" aria-label={`${done} of ${qs.length} answered`}>
          <Ring done={done} total={qs.length} />
          <span>
            <b>{done}</b> of {qs.length} answered
            {partly > 0 && <small className="lb-partly"> · {partly} partly</small>}
          </span>
        </div>
      </div>
      <div className="grid">
        <div>
          <Questions s={s} upd={upd} listening={listening} />

          {top && (
            <div className="followup" aria-live="polite">
              <div className="lbl">Suggested follow-up</div>
              <p className="followup-q" data-testid="next-q">
                {top.q}
              </p>
              <p className="why">{top.why}</p>
              <div className="row">
                <button
                  className="sm"
                  onClick={() =>
                    upd((x) => ({
                      ...x,
                      questions: [...(x.questions ?? []), { id: uid('q'), q: top.q, answer: '', status: 'open', quotes: [] }],
                      covered: [...x.covered, top.id],
                    }))
                  }
                >
                  Add to questions
                </button>
                <button className="ghost sm" onClick={() => upd((x) => ({ ...x, skipped: [...x.skipped.filter((k) => k !== top.id), top.id], pinned: x.pinned.filter((p) => p !== top.id) }))}>
                  Not now
                </button>
              </div>
            </div>
          )}

          <details className="sec fold">
            <summary>
              <h3>Measures</h3>
            </summary>
            <Measures s={s} upd={upd} ideas={ideas} who={who} />
          </details>

          <details className="sec fold" open={notesOpen}>
            <summary>
              <h3>Notes and transcript</h3>
            </summary>
            <form
              className="note"
              onSubmit={(e) => {
                e.preventDefault();
                if (!note.trim()) return;
                add(note);
                setNote('');
              }}
            >
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note" aria-label="Quick note" />
              <button type="submit">Add</button>
            </form>
            {isPromise(note) && <p className="warn">Sounds like a promise. Record it as {who}’s aim instead.</p>}
            {s.entries.length === 0 ? (
              <p className="empty">No notes yet.</p>
            ) : (
              <ul className="feed">
                {s.entries
                  .slice()
                  .reverse()
                  .map((e, i) => (
                    <li key={e.id} className={i === 0 ? 'new' : ''}>
                      <select
                        className={`tag k-${e.kind}`}
                        value={e.kind}
                        aria-label="Kind of note"
                        onChange={(ev) => upd((x) => ({ ...x, entries: x.entries.map((y) => (y.id === e.id ? { ...y, kind: ev.target.value as Kind, locked: true } : y)) }))}
                      >
                        {KINDS.map((k) => (
                          <option key={k} value={k}>
                            {KIND_LABEL[k]}
                          </option>
                        ))}
                      </select>
                      <span>
                        {e.text}
                        {e.kind === 'unknown' && e.about && <small className="about">About: {e.about}</small>}
                        {isPricing(e.text) && <small className="about">Kept off the plan (pricing)</small>}
                        {isPromise(e.text) && <small className="about warn-t">Sounds like a promise. It stays off the plan.</small>}
                      </span>
                      <button className="x" aria-label="Remove note" onClick={() => upd((x) => ({ ...x, entries: x.entries.filter((y) => y.id !== e.id) }))}>
                        ×
                      </button>
                    </li>
                  ))}
              </ul>
            )}
            {s.transcript.length > 0 && (
              <details className="transcript">
                <summary>Everything heard ({s.transcript.length})</summary>
                <ol>
                  {s.transcript.map((t, i) => (
                    <li key={i}>{t}</li>
                  ))}
                </ol>
              </details>
            )}
          </details>
        </div>

        <aside>
          <PersonCard s={s} upd={upd} />
          <div className="card">
            <h3>Plan taking shape</h3>
            {coverage(s).map((c) => (
              <div key={c.label}>
                <div className="fl">{c.label}</div>
                <div className="fill">
                  <i style={{ width: `${Math.round(c.v * 100)}%` }} />
                </div>
              </div>
            ))}
          </div>
        </aside>
      </div>
    </section>
  );
}

const BY_LABEL: Record<NonNullable<Question['by']>, string> = { rules: 'From the conversation', claude: 'AI summary', you: 'Edited' };

/** Progress ring for the listening bar. */
function Ring({ done, total }: { done: number; total: number }) {
  const r = 18;
  const c = 2 * Math.PI * r;
  const f = total ? done / total : 0;
  return (
    <svg viewBox="0 0 44 44" width="44" height="44" aria-hidden="true" className="ring">
      <circle cx="22" cy="22" r={r} className="ring-bg" />
      {f > 0 && <circle cx="22" cy="22" r={r} className="ring-fg" strokeDasharray={`${c * f} ${c}`} transform="rotate(-90 22 22)" />}
    </svg>
  );
}

/**
 * The prep questions as cards: a short name with the full question under it. Answered cards
 * turn green as answers come in. Within each category the most important come first, and
 * Claude can move, add or set aside questions as the conversation goes. Click a card to edit
 * its answer or priority.
 */
function Questions({ s, upd, listening }: { s: Session; upd: (f: (x: Session) => Session) => void; listening: boolean }) {
  const all = s.questions ?? [];
  const qs = all.filter((q) => !q.setAside);
  const aside = all.filter((q) => q.setAside);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [adding, setAdding] = useState('');
  const setQs = (f: (q: Question) => Question) => upd((x) => ({ ...x, questions: (x.questions ?? []).map(f) }));
  const save = (id: string, v: string) => {
    upd((x) => ({ ...x, questions: setAnswer(x.questions ?? [], id, v) }));
    setEditing(false);
  };
  const toggle = (q: Question) => {
    setEditing(false);
    setOpen(open === q.id ? null : q.id);
  };
  const quick = s.quick?.on ? s.quick : undefined;
  const openCount = qs.filter((q) => q.status === 'open').length;

  const card = (q: Question) => {
    const isOpen = open === q.id;
    const asked = q.id === s.askedQ && q.status === 'open';
    const imp = importanceOf(q);
    return (
      <li key={q.id} className={`qcard ${q.status} ${q.partial ? 'partial' : ''} ${asked ? 'asked' : ''} ${isOpen ? 'expanded' : ''} imp-${imp}`}>
        <button className="qc-head" onClick={() => toggle(q)} aria-expanded={isOpen}>
          <span className="qc-mark" aria-hidden="true">
            {q.status === 'answered' ? (q.partial ? '◐' : '✓') : ''}
          </span>
          <span className="qc-label">{q.label || q.q}</span>
        </button>
        {q.label && <p className="qc-q">{q.q}</p>}
        {(imp === 3 || q.moved || q.added) && q.status === 'open' && (
          <div className="qc-tags">
            {imp === 3 && <span className="qc-tag must">Must ask</span>}
            {q.moved === 'up' && imp !== 3 && <span className="qc-tag up">Moved up</span>}
            {q.moved === 'down' && <span className="qc-tag down">Moved down</span>}
            {q.added && (
              <span className="qc-tag new" title={q.added}>
                New
              </span>
            )}
          </div>
        )}
        {q.partial && <span className="qc-partly">Partly answered</span>}
        {q.partial && q.missing && (
          <p className="qc-missing">
            <span>Still ask</span> {q.missing}
          </p>
        )}
        {asked && listening && <span className="qc-now">Listening for this</span>}
        {q.status === 'answered' && !isOpen && <p className="qans qc-ans">{q.answer}</p>}
        {isOpen && (
          <div className="qc-more">
            {q.added && <p className="mini">Added during the conversation: {q.added}</p>}
            {q.quotes.length > 1 && !editing && (
              <div className="qc-from">
                <span>Pieced together from</span>
                <ul>
                  {q.quotes.map((x, i) => (
                    <li key={i}>“{x}”</li>
                  ))}
                </ul>
              </div>
            )}
            {editing ? (
              <form
                className="qedit"
                onSubmit={(e) => {
                  e.preventDefault();
                  save(q.id, draft);
                }}
              >
                <textarea value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={`Answer to: ${q.q}`} rows={3} autoFocus />
                <div className="row">
                  <button type="submit" className="pri sm">
                    Save
                  </button>
                  <button type="button" className="ghost sm" onClick={() => setEditing(false)}>
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <>
                {q.status === 'answered' && <p className="qans">{q.answer}</p>}
                <div className="qmeta">
                  {q.by && <span>{BY_LABEL[q.by]}</span>}
                  <button
                    className="link"
                    onClick={() => {
                      setDraft(q.answer);
                      setEditing(true);
                    }}
                  >
                    {q.status === 'answered' ? 'Edit' : 'Write an answer'}
                  </button>
                  {q.status === 'answered' && (
                    <button className="link" onClick={() => save(q.id, '')}>
                      Reopen
                    </button>
                  )}
                  <select
                    className={`q-imp imp-${imp}`}
                    value={imp}
                    aria-label={`Priority for: ${q.label || q.q}`}
                    onChange={(e) => setQs((y) => (y.id === q.id ? { ...y, importance: Number(e.target.value) as Importance, moved: undefined, kept: true } : y))}
                  >
                    {([3, 2, 1] as Importance[]).map((v) => (
                      <option key={v} value={v}>
                        {IMPORTANCE_LABEL[v]}
                      </option>
                    ))}
                  </select>
                  {q.status === 'open' && (
                    <button
                      className="link"
                      onClick={() => {
                        setOpen(null);
                        setQs((y) => (y.id === q.id ? { ...y, setAside: 'Set aside by you', kept: false } : y));
                      }}
                    >
                      Set aside
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </li>
    );
  };

  const picks = quick ? quickPick(qs, quick.minutes) : [];
  const answered = qs.filter((q) => q.status === 'answered');
  return (
    <div className="qpanel">
      <QuickToggle quick={s.quick} total={openCount} onChange={(q) => upd((x) => ({ ...x, quick: q }))} />
      {quick ? (
        <>
          <section className="qsection">
            <h4 className="q-group">
              Most important for {quick.minutes} minutes
              <span>
                {picks.length} of {openCount} open
              </span>
            </h4>
            {picks.length ? <ul className="qgrid">{picks.map(card)}</ul> : <p className="mini">Every question is answered.</p>}
          </section>
          {answered.length > 0 && (
            <details className="qsection q-fold">
              <summary className="q-group">Answered ({answered.length})</summary>
              <ul className="qgrid">{answered.map(card)}</ul>
            </details>
          )}
        </>
      ) : (
        sectionsOf(qs).map(({ group, idx }) => {
          const inGroup = byImportance(idx.map((i) => qs[i]));
          return (
            <section key={group} className="qsection">
              <h4 className="q-group">
                {group}
                <span>
                  {inGroup.filter((q) => q.status === 'answered' && !q.partial).length} of {inGroup.length}
                </span>
              </h4>
              <ul className="qgrid">{inGroup.map(card)}</ul>
            </section>
          );
        })
      )}
      {aside.length > 0 && (
        <details className="qsection q-fold">
          <summary className="q-group">Set aside ({aside.length})</summary>
          <ul className="q-aside">
            {aside.map((q) => (
              <li key={q.id}>
                <span>
                  <b>{q.label || q.q}</b>
                  <small>{q.setAside}</small>
                </span>
                <button className="ghost sm" onClick={() => setQs((y) => (y.id === q.id ? { ...y, setAside: undefined, kept: true } : y))}>
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {all.length === 0 && <p className="mini">No questions on the list yet. Add one below, or just take notes.</p>}
      <form
        className="qadd"
        onSubmit={(e) => {
          e.preventDefault();
          if (!adding.trim()) return;
          upd((x) => ({ ...x, questions: [...(x.questions ?? []), { id: uid('q'), q: adding.trim(), answer: '', status: 'open', quotes: [], kept: true }] }));
          setAdding('');
        }}
      >
        <input value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Add a question" aria-label="Add a question" />
        <button type="submit" className="sm">
          Add
        </button>
      </form>
    </div>
  );
}

/** Changes whenever there's something new worth downloading. */
const progressSig = (s: Session) =>
  [s.transcript.length, s.entries.length, ...(s.questions ?? []).map((q) => `${q.status}:${q.answer.length}`), s.headline].join('|');
const hasContent = (s: Session) => s.transcript.length > 0 || s.entries.length > 0 || (s.questions ?? []).some((q) => q.status === 'answered');
/** Also changes when projects or choices are edited, so those count as something new to download. */
const exportSig = (s: Session) => `${progressSig(s)}#${JSON.stringify(s.choices ?? {})}#${JSON.stringify(s.projects ?? [])}`;
const needsDownload = (s: Session) => hasContent(s) && s.downloadedSig !== exportSig(s);

/** One file with everything: questions and answers, the plan, and the full transcript. */
export function exportText(s: Session): string {
  const qs = s.questions ?? [];
  const answered = qs.filter((q) => q.status === 'answered');
  const open = qs.filter((q) => q.status === 'open');
  const name = (q: Question) => (q.label ? `${q.label}: ${q.q}` : q.q);
  return [
    `# ${clientLabel(s.client)}`,
    new Date(s.createdAt).toLocaleString(),
    '',
    '## Questions and answers',
    ...(answered.length ? answered.flatMap((q) => [`**${name(q)}**${q.partial ? ' (partly answered)' : ''}`, q.answer, ...(q.partial && q.missing ? [`Still to ask: ${q.missing}`] : []), '']) : ['None answered yet.', '']),
    ...(open.length ? ['### Not answered yet', ...open.map((q) => `- ${name(q)}`), ''] : []),
    '---',
    '',
    planToMarkdown(s),
    '---',
    '',
    '# Summary (your notes)',
    summaryToMarkdown(s),
    '---',
    '',
    '## Transcript',
    ...(s.transcript.length ? s.transcript : ['Nothing heard yet.']),
    '',
  ].join('\n');
}

function downloadEverything(s: Session) {
  const when = new Date(s.createdAt);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([exportText(s)], { type: 'text/markdown' }));
  const slug = (s.client.org || 'conversation').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  a.download = `${slug}-${when.toISOString().slice(0, 10)}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function PersonCard({ s, upd }: { s: Session; upd: (f: (x: Session) => Session) => void }) {
  const [v, setV] = useState('');
  return (
    <div className="card">
      <h3>{cap(firstName(s.client))}</h3>
      {s.carried?.person.length ? (
        <div className="carried">
          <div className="also-l">From last time</div>
          <ul>
            {s.carried.person.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {s.person.length ? (
        <ul>
          {s.person.map((p) => (
            <li key={p}>
              {p}
              <button className="x sm" aria-label="Remove" onClick={() => upd((x) => ({ ...x, person: x.person.filter((y) => y !== p) }))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mini">No personal notes yet.</p>
      )}
      <form
        className="note sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (v.trim()) upd((x) => ({ ...x, person: [...x.person, v.trim()] }));
          setV('');
        }}
      >
        <input value={v} onChange={(e) => setV(e.target.value)} placeholder="Add a personal note" aria-label="Personal note" />
      </form>
    </div>
  );
}

const FIELDS: { f: MeasureField; label: string; ph: string }[] = [
  { f: 'today', label: 'Today', ph: 'Their number, or “don’t know”' },
  { f: 'aim', label: 'Their aim', ph: 'In their words' },
  { f: 'how', label: 'Counted in', ph: 'Where it’s written down' },
  { f: 'owner', label: 'Who watches it', ph: 'A name' },
];

function Measures({ s, upd, ideas, who }: { s: Session; upd: (f: (x: Session) => Session) => void; ideas: string[]; who: string }) {
  if (!s.measures.length && !ideas.length) return null;
  const setField = (m: Measure, f: MeasureField, v: string) => upd((x) => setMeasureField(x, m.id, f, v));
  return (
    <div className="sec">
      <h3>Measures that matter</h3>
      {s.measures.map((m) => {
        const status = buildStatus(m);
        return (
          <div key={m.id} className={`measure ${m.activity ? 'act' : ''}`}>
            <div className="m-head">
              <input className="m-name" value={m.name} aria-label="Measure name" onChange={(e) => upd((x) => ({ ...x, measures: x.measures.map((y) => (y.id === m.id ? { ...y, name: e.target.value } : y)) }))} />
              <span className={`pill p-${status}`}>{STATUS_LABEL[status]}</span>
            </div>
            {m.activity ? (
              <p className="mini">
                Counts activity, not results. It can go up while nothing improves for {who}’s clients or team, so it stays off the plan’s measures.{' '}
                <button className="link" onClick={() => upd((x) => ({ ...x, measures: x.measures.map((y) => (y.id === m.id ? { ...y, activity: false } : y)) }))}>
                  It’s an outcome here
                </button>
              </p>
            ) : (
              <div className="m-grid">
                {FIELDS.map(({ f, label, ph }) => (
                  <label key={f}>
                    <span>{label}</span>
                    <input
                      value={m[f]}
                      placeholder={m.unknown.includes(f) ? 'Not known yet: find out' : ph}
                      className={m.unknown.includes(f) ? 'unk' : ''}
                      onChange={(e) => setField(m, f, e.target.value)}
                    />
                  </label>
                ))}
              </div>
            )}
            {!m.activity && (
              <ul className="checks" aria-label="Is this measure ready to rely on?">
                {[
                  ['Starting number', !!m.today],
                  ['Counted somewhere', !!m.how],
                  ['Someone watches it', !!m.owner],
                  [`${cap(who)} agreed`, m.confirmed],
                ].map(([l, ok]) => (
                  <li key={l as string} className={ok ? 'ok' : ''}>
                    {ok ? '✓' : '○'} {l}
                  </li>
                ))}
              </ul>
            )}
            <div className="row m-foot">
              {!m.activity && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={m.confirmed}
                    disabled={!m.today || !m.aim}
                    onChange={(e) => upd((x) => ({ ...x, measures: x.measures.map((y) => (y.id === m.id ? { ...y, confirmed: e.target.checked } : y)) }))}
                  />
                  Read back and {who} agreed
                </label>
              )}
              <button className="link" onClick={() => upd((x) => ({ ...x, measures: x.measures.filter((y) => y.id !== m.id) }))}>
                Remove
              </button>
            </div>
          </div>
        );
      })}
      <div className="row">
        <button
          className="ghost sm"
          onClick={() =>
            upd((x) => ({
              ...x,
              measures: [...x.measures, { id: uid('m'), name: 'New measure', today: '', aim: '', how: '', owner: '', confirmed: false, unknown: [], estimate: false, activity: false, edited: [] }],
            }))
          }
        >
          + Add a measure
        </button>
      </div>
      {ideas.length > 0 && (
        <div className="ideas">
          <span className="also-l">Measures worth asking about</span>
          {ideas.map((i) => (
            <button key={i} className="chip" onClick={() => upd((x) => ({ ...x, aiSuggestions: [ideaToSuggestion(i, x), ...x.aiSuggestions], aiAt: x.entries.length, pinned: [`idea:${i}`, ...x.pinned] }))}>
              {i}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function buildStatus(m: Measure) {
  if (m.activity) return 'activity' as const;
  if (m.unknown.length || !m.today) return 'find-out' as const;
  return m.confirmed ? ('confirmed' as const) : ('to-confirm' as const);
}

