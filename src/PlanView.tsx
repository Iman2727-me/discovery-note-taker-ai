// The Plan tab (for the business owner) and the Summary tab (for the consultant).
import { useState } from 'react';
import { IMPACT_LABEL, STATUS_LABEL, uid } from './lib/engine';
import type { SmartState } from './lib/ai';
import type { Metric, Plan, PlanLine, Project, Question, Session, Stage } from './lib/types';

type SetSession = React.Dispatch<React.SetStateAction<Session | null>>;

const STAGES = ['Understand', 'Design', 'Build', 'Try', 'Review'];
export const blankProject = (choices: Record<string, string> = {}): Project => ({
  id: uid('p'),
  name: 'New project',
  goal: '',
  choices,
  scopeIn: [],
  scopeOut: [],
  stages: STAGES.map((name) => ({ id: uid('st'), name, notes: [] })),
  metrics: [],
  constraints: [],
  createdAt: Date.now(),
});

// ---------------------------------------------------------------- plan

export function PlanView({
  s,
  plan,
  set,
  present,
  setPresent,
  onCopy,
  onRecap,
  smart,
  writing,
  writeError,
  stale,
  onRewrite,
  onBuild,
  building,
  buildError,
  canPrint,
}: {
  s: Session;
  plan: Plan;
  set: SetSession;
  present: boolean;
  setPresent: (b: boolean) => void;
  onCopy: () => void;
  onRecap: () => void;
  smart: SmartState;
  writing: boolean;
  writeError: string;
  stale: boolean;
  onRewrite: () => void;
  onBuild: () => void;
  building: boolean;
  buildError: string;
  canPrint: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [h, setH] = useState(plan.headline);
  const upd = (f: (x: Session) => Session) => set((x) => (x ? f(x) : x));
  const choices = s.choices ?? {};
  const projects = s.projects ?? [];
  const active = projects.find((p) => p.id === s.activeProject) ?? projects[projects.length - 1];
  const decided = plan.decisions.filter((d) => choices[d.id]).length;
  const updProject = (id: string, f: (p: Project) => Project) => upd((x) => ({ ...x, projects: (x.projects ?? []).map((p) => (p.id === id ? f(p) : p)) }));
  const addProject = (p: Project) => upd((x) => ({ ...x, projects: [...(x.projects ?? []), p], activeProject: p.id }));
  const sameChoices = (a: Record<string, string>, b: Record<string, string>) => {
    const ka = Object.keys(a).filter((k) => a[k]);
    const kb = Object.keys(b).filter((k) => b[k]);
    return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
  };
  const existing = projects.find((p) => decided > 0 && sameChoices(p.choices, choices));
  const choiceLabels = (c: Record<string, string>) =>
    plan.decisions.map((d) => d.options.find((o) => o.id === c[d.id])?.label).filter(Boolean) as string[];

  // Measures tracked live count toward the dashboard alongside Claude's metrics.
  const liveMetrics: Metric[] = plan.measures
    .filter((m) => m.status !== 'activity')
    .map((m) => ({ name: m.name, baseline: /^Not (known|asked)/.test(m.today) ? '' : m.today, target: m.aim === 'Their call' ? '' : m.aim, how: m.how }));

  return (
    <section className="plan">
      <div className="row ctl plan-tools">
        {smart === 'on' && (
          <span className="plan-status" aria-live="polite">
            {writing ? 'Writing the plan from the conversation…' : writeError || (stale ? 'New since the last write-up' : s.aiPlan ? 'Written from the conversation' : '')}
          </span>
        )}
        {smart === 'on' && (
          <button onClick={onRewrite} disabled={writing}>
            {s.aiPlan ? 'Rewrite plan' : 'Write plan'}
          </button>
        )}
        <button onClick={() => setPresent(!present)}>{present ? 'Exit present mode' : 'Present'}</button>
        <button onClick={onRecap}>Copy follow-up recap</button>
        <button onClick={onCopy}>Copy as text</button>
        {canPrint && <button onClick={() => window.print()}>Print</button>}
      </div>

      <div className="hero">
        {editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              upd((x) => ({ ...x, headline: h.trim() }));
              setEditing(false);
            }}
          >
            <input
              className="h-edit"
              value={h}
              onChange={(e) => setH(e.target.value)}
              autoFocus
              onBlur={() => {
                upd((x) => ({ ...x, headline: h.trim() }));
                setEditing(false);
              }}
            />
          </form>
        ) : (
          <h2
            onClick={() => {
              setH(plan.headline);
              setEditing(true);
            }}
            title="Click to edit"
          >
            {plan.headline}
          </h2>
        )}
        {plan.summary && <p className="plan-summary">{plan.summary}</p>}
      </div>

      {/* 1. Where help would pay off most */}
      <section className="pl-sec">
        <h3>Where help would pay off most</h3>
        {plan.opportunities.length ? (
          <div className="opp-grid">
            {plan.opportunities.map((o, i) => (
              <article key={i} className={`opp ${o.area === 'Operations' ? 'ops' : 'bi'}`}>
                <div className="opp-top">
                  <span className="opp-icon" aria-hidden="true">
                    {o.area === 'Operations' ? <GearIcon /> : <ChartIcon />}
                  </span>
                  <span className="opp-area">{o.area}</span>
                </div>
                <b className="opp-title">{o.title}</b>
                <p>{o.detail}</p>
                <div className="impact" aria-label={`${IMPACT_LABEL[o.impact]} impact`}>
                  {[1, 2, 3].map((n) => (
                    <i key={n} className={n <= o.impact ? 'on' : ''} />
                  ))}
                  <span>{IMPACT_LABEL[o.impact]} impact</span>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <p className="tbd">{smart === 'on' ? 'Appears once the conversation has been written up.' : 'Connect AI to see where help would pay off most.'}</p>
        )}
      </section>

      {/* 2. Decisions that shape the project */}
      <section className="pl-sec">
        <div className="pl-head">
          <h3>Decisions</h3>
          {plan.decisions.length > 0 && (
            <span className="count">
              {decided} of {plan.decisions.length} decided
            </span>
          )}
        </div>
        {plan.decisions.length > 0 ? (
          <ol className="decisions">
            {plan.decisions.map((d, i) => (
              <li key={d.id} className={`decision ${choices[d.id] ? 'made' : ''}`}>
                <div className="dec-q">
                  <span className="dec-num">{i + 1}</span>
                  <div>
                    <b>{d.question}</b>
                    {d.why && <p>{d.why}</p>}
                  </div>
                </div>
                <div className="dec-opts" role="radiogroup" aria-label={d.question}>
                  {d.options.map((o) => {
                    const on = choices[d.id] === o.id;
                    return (
                      <button
                        key={o.id}
                        role="radio"
                        aria-checked={on}
                        className={`dec-opt ${on ? 'on' : ''}`}
                        onClick={() => upd((x) => ({ ...x, choices: { ...(x.choices ?? {}), [d.id]: on ? '' : o.id } }))}
                      >
                        <b>{o.label}</b>
                        {o.detail && <span>{o.detail}</span>}
                      </button>
                    );
                  })}
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="tbd">{smart === 'on' ? 'Decisions appear once the conversation has been written up.' : 'Connect AI for decisions, or start a blank project below.'}</p>
        )}
        <div className="row dec-actions">
          {plan.decisions.length > 0 &&
            (existing ? (
              <button className="pri" onClick={() => upd((x) => ({ ...x, activeProject: existing.id }))}>
                Open the project for these choices
              </button>
            ) : (
              <button className="pri" onClick={onBuild} disabled={building || decided === 0 || smart !== 'on'}>
                {building ? 'Building the project…' : 'Build a project from these choices'}
              </button>
            ))}
          <button className="ghost" onClick={() => addProject(blankProject(choices))}>
            Start a blank project
          </button>
        </div>
        {buildError && <p className="mini">{buildError}</p>}
      </section>

      {/* 3. Projects, one tab per combination of choices */}
      {active && (
        <section className="pl-sec project">
          <div className="proj-tabs" role="tablist" aria-label="Projects">
            {projects.map((p) => (
              <button key={p.id} role="tab" aria-selected={p.id === active.id} className={`proj-tab ${p.id === active.id ? 'on' : ''}`} onClick={() => upd((x) => ({ ...x, activeProject: p.id }))}>
                {p.name || 'Project'}
              </button>
            ))}
          </div>
          <ProjectBoard
            key={active.id}
            p={active}
            built={choiceLabels(active.choices)}
            update={(f) => updProject(active.id, f)}
            onRemove={() => upd((x) => ({ ...x, projects: (x.projects ?? []).filter((p) => p.id !== active.id), activeProject: undefined }))}
            extraMetrics={liveMetrics}
          />
        </section>
      )}

      {!active && (
        <>
          <section className="pl-sec">
            <h3>How we’ll know it worked</h3>
            <Dashboard metrics={[...plan.metrics, ...liveMetrics]} />
          </section>
          {plan.rules.length > 0 && (
            <section className="pl-sec">
              <h3>Constraints</h3>
              <Chips items={plan.rules.map((r) => r.text)} />
            </section>
          )}
        </>
      )}

      <p className="mini plan-foot">
        Built only from what was said{s.client.org ? ` with ${s.client.org.replace(/[.]$/, '')}` : ''}. Nothing here is a promise.
        {plan.heldBack > 0 && ` ${plan.heldBack} note${plan.heldBack > 1 ? 's' : ''} about pricing kept off this page.`}
      </p>
    </section>
  );
}

// ---------------------------------------------------------------- project

function ProjectBoard({
  p,
  built,
  update,
  onRemove,
  extraMetrics,
}: {
  p: Project;
  built: string[];
  update: (f: (p: Project) => Project) => void;
  onRemove: () => void;
  extraMetrics: Metric[];
}) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="proj">
      <div className="proj-head">
        <input className="proj-name" value={p.name} aria-label="Project name" onChange={(e) => update((x) => ({ ...x, name: e.target.value }))} />
        <textarea className="proj-goal" rows={1} value={p.goal} placeholder="What this project sets out to do" aria-label="Project goal" onChange={(e) => update((x) => ({ ...x, goal: e.target.value }))} />
        {built.length > 0 && (
          <div className="proj-built">
            <span>Built from</span>
            {built.map((b) => (
              <span key={b} className="chip-sm">
                {b}
              </span>
            ))}
          </div>
        )}
      </div>

      <h4 className="pl-sub">Scope</h4>
      <div className="scope2">
        <ListEditor title="In scope" cls="in" items={p.scopeIn} onChange={(xs) => update((x) => ({ ...x, scopeIn: xs }))} />
        <ListEditor title="Out of scope" cls="out" items={p.scopeOut} onChange={(xs) => update((x) => ({ ...x, scopeOut: xs }))} />
      </div>

      <h4 className="pl-sub">Stages</h4>
      <Whiteboard stages={p.stages} onChange={(stages) => update((x) => ({ ...x, stages }))} />

      <h4 className="pl-sub">How we’ll know it worked</h4>
      <Dashboard metrics={[...p.metrics, ...extraMetrics.filter((m) => !p.metrics.some((x) => x.name.toLowerCase() === m.name.toLowerCase()))]} />

      <h4 className="pl-sub">Constraints</h4>
      <ListEditor title="" cls="cons" items={p.constraints} onChange={(xs) => update((x) => ({ ...x, constraints: xs }))} chips />

      <div className="row proj-foot">
        {asking ? (
          <>
            <span className="mini">Remove this project?</span>
            <button className="sm" onClick={onRemove}>
              Remove
            </button>
            <button className="ghost sm" onClick={() => setAsking(false)}>
              Keep
            </button>
          </>
        ) : (
          <button className="ghost sm" onClick={() => setAsking(true)}>
            Remove project
          </button>
        )}
      </div>
    </div>
  );
}

const NOTE_COLORS = ['lilac', 'mint', 'sky', 'rose'];

/** Stages as columns of sticky notes: click a note to edit it, drag notes between stages. */
export function Whiteboard({ stages, onChange }: { stages: Stage[]; onChange: (s: Stage[]) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const moveNote = (noteId: string, toStage: string, beforeId?: string) => {
    const note = stages.flatMap((st) => st.notes).find((n) => n.id === noteId);
    if (!note) return;
    onChange(
      stages.map((st) => {
        const rest = st.notes.filter((n) => n.id !== noteId);
        if (st.id !== toStage) return { ...st, notes: rest };
        const at = beforeId ? rest.findIndex((n) => n.id === beforeId) : -1;
        return { ...st, notes: at < 0 ? [...rest, note] : [...rest.slice(0, at), note, ...rest.slice(at)] };
      }),
    );
  };
  const save = (stageId: string, noteId: string) => {
    const text = draft.trim();
    onChange(stages.map((st) => (st.id !== stageId ? st : { ...st, notes: text ? st.notes.map((n) => (n.id === noteId ? { ...n, text } : n)) : st.notes.filter((n) => n.id !== noteId) })));
    setEditing(null);
  };
  const addNote = (stageId: string) => {
    const id = uid('n');
    onChange(stages.map((st) => (st.id === stageId ? { ...st, notes: [...st.notes, { id, text: '' }] } : st)));
    setDraft('');
    setEditing(id);
  };
  return (
    <div className="board" role="list" aria-label="Project stages">
      {stages.map((st, si) => (
        <div
          key={st.id}
          role="listitem"
          className={`lane ${over === st.id ? 'over' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(st.id);
          }}
          onDragLeave={() => setOver(null)}
          onDrop={(e) => {
            e.preventDefault();
            if (dragging) moveNote(dragging, st.id);
            setDragging(null);
            setOver(null);
          }}
        >
          <div className="lane-head">
            <span className="lane-num">{si + 1}</span>
            <input value={st.name} aria-label={`Stage ${si + 1} name`} onChange={(e) => onChange(stages.map((x) => (x.id === st.id ? { ...x, name: e.target.value } : x)))} />
          </div>
          <div className="notes">
            {st.notes.map((n) =>
              editing === n.id ? (
                <textarea
                  key={n.id}
                  className={`note-card ${NOTE_COLORS[si % NOTE_COLORS.length]} editing`}
                  value={draft}
                  autoFocus
                  aria-label="Edit note"
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => save(st.id, n.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      save(st.id, n.id);
                    }
                    if (e.key === 'Escape') setEditing(null);
                  }}
                />
              ) : (
                <div
                  key={n.id}
                  className={`note-card ${NOTE_COLORS[si % NOTE_COLORS.length]} ${dragging === n.id ? 'lifted' : ''}`}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/plain', n.id);
                    setDragging(n.id);
                  }}
                  onDragEnd={() => {
                    setDragging(null);
                    setOver(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (dragging && dragging !== n.id) moveNote(dragging, st.id, n.id);
                    setDragging(null);
                    setOver(null);
                  }}
                >
                  <button
                    className="note-text"
                    onClick={() => {
                      setDraft(n.text);
                      setEditing(n.id);
                    }}
                  >
                    {n.text}
                  </button>
                  <span className="note-tools">
                    <button aria-label={`Move “${n.text}” to the previous stage`} disabled={si === 0} onClick={() => moveNote(n.id, stages[si - 1].id)}>
                      ‹
                    </button>
                    <button aria-label={`Move “${n.text}” to the next stage`} disabled={si === stages.length - 1} onClick={() => moveNote(n.id, stages[si + 1].id)}>
                      ›
                    </button>
                    <button aria-label={`Remove “${n.text}”`} onClick={() => onChange(stages.map((x) => (x.id === st.id ? { ...x, notes: x.notes.filter((y) => y.id !== n.id) } : x)))}>
                      ×
                    </button>
                  </span>
                </div>
              ),
            )}
          </div>
          <button className="add-note" onClick={() => addNote(st.id)} aria-label={`Add a note to ${st.name}`}>
            + Add note
          </button>
        </div>
      ))}
      <button className="add-lane" onClick={() => onChange([...stages, { id: uid('st'), name: 'New stage', notes: [] }])} aria-label="Add a stage">
        + Stage
      </button>
    </div>
  );
}

/** Metric tiles: today's number, the target, and where it's counted. Blank values show what still needs agreeing. */
export function Dashboard({ metrics }: { metrics: Metric[] }) {
  if (!metrics.length) return <p className="tbd">Agree on one or two numbers to watch together.</p>;
  return (
    <div className="dash">
      {metrics.map((m, i) => (
        <div key={i} className="metric">
          <div className="metric-name">{m.name}</div>
          <div className="metric-vals">
            <div>
              <span className="mv-label">Today</span>
              <span className={`mv ${m.baseline ? '' : 'empty'}`}>{m.baseline || 'To measure'}</span>
            </div>
            <span className="mv-arrow" aria-hidden="true">
              →
            </span>
            <div>
              <span className="mv-label">Target</span>
              <span className={`mv ${m.target ? 'target' : 'empty'}`}>{m.target || 'To agree'}</span>
            </div>
          </div>
          {m.how && <div className="metric-how">Counted in {m.how.replace(/^in /i, '')}</div>}
        </div>
      ))}
    </div>
  );
}

function Chips({ items }: { items: string[] }) {
  return (
    <div className="chips">
      {items.map((x, i) => (
        <span key={i} className="chip-lg">
          {x}
        </span>
      ))}
    </div>
  );
}

function ListEditor({ title, cls, items, onChange, chips }: { title: string; cls: string; items: string[]; onChange: (xs: string[]) => void; chips?: boolean }) {
  const [v, setV] = useState('');
  return (
    <div className={`list-ed ${cls}`}>
      {title && <h5>{title}</h5>}
      <ul className={chips ? 'chips' : ''}>
        {items.map((x, i) => (
          <li key={i} className={chips ? 'chip-lg' : ''}>
            <span>{x}</span>
            <button className="x sm" aria-label={`Remove “${x}”`} onClick={() => onChange(items.filter((_, j) => j !== i))}>
              ×
            </button>
          </li>
        ))}
      </ul>
      <form
        className="list-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (v.trim()) onChange([...items, v.trim()]);
          setV('');
        }}
      >
        <input value={v} onChange={(e) => setV(e.target.value)} placeholder="Add a line" aria-label={`Add to ${title || cls}`} />
      </form>
    </div>
  );
}

const GearIcon = () => (
  <svg viewBox="0 0 24 24" width="22" height="22">
    <path
      fill="currentColor"
      d="M19.4 13a7.6 7.6 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.3 7.3 0 0 0-1.7-1L15 3.5h-4l-.4 2.5a7.3 7.3 0 0 0-1.7 1l-2.4-1-2 3.4 2 1.6a7.6 7.6 0 0 0 0 2l-2 1.6 2 3.4 2.4-1a7.3 7.3 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7.3 7.3 0 0 0 1.7-1l2.4 1 2-3.4-2-1.6ZM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z"
      transform="translate(-1 0)"
    />
  </svg>
);
const ChartIcon = () => (
  <svg viewBox="0 0 24 24" width="22" height="22">
    <path fill="currentColor" d="M4 20h16v2H2V3h2v17Zm3-3V10h3v7H7Zm5 0V5h3v12h-3Zm5 0v-5h3v5h-3Z" />
  </svg>
);

// ---------------------------------------------------------------- summary (for the consultant)

export function SummaryView({ s, plan, qs }: { s: Session; plan: Plan; qs: Question[] }) {
  const lines = (xs: PlanLine[], empty: string) =>
    xs.length ? (
      <ul>
        {xs.map((x, i) => (
          <li key={i} title={x.from ? `From: ${x.from}` : undefined}>
            {x.text}
          </li>
        ))}
      </ul>
    ) : (
      <span className="tbd">{empty}</span>
    );
  const answered = qs.filter((q) => q.status === 'answered');
  const groups = Array.from(new Set(answered.map((q) => q.group || 'Other')));
  return (
    <section className="summary">
      <div className="sum-head">
        <h2>Summary</h2>
        <p className="mini">Your notes from the conversation{s.client.org ? ` with ${s.client.org}` : ''}. Not part of the plan you show.</p>
      </div>
      <div className="cols">
        <div className="box">
          <h3>Where things are today</h3>
          {lines(plan.today, 'Comes up in conversation')}
        </div>
        <div className="box">
          <h3>What they want</h3>
          {lines(plan.goals, 'Comes up in conversation')}
        </div>
        <div className="box">
          <h3>Who it helps</h3>
          {lines(plan.who, 'Comes up in conversation')}
        </div>
      </div>
      <div className="box learned">
        <h3>What we learned</h3>
        {answered.length ? (
          groups.map((g) => (
            <div key={g} className="learned-group">
              <h4 className="q-group">{g}</h4>
              <dl>
                {answered
                  .filter((q) => (q.group || 'Other') === g)
                  .map((q) => (
                    <div key={q.id} className={q.partial ? 'partial' : ''}>
                      <dt>
                        {q.label || q.q}
                        {q.partial && <span className="qc-partly">Partly answered</span>}
                      </dt>
                      <dd>{q.answer}</dd>
                    </div>
                  ))}
              </dl>
            </div>
          ))
        ) : (
          <span className="tbd">Answers appear here as questions get answered.</span>
        )}
      </div>
      {plan.findOut.length > 0 && (
        <div className="box findout">
          <h3>Still to find out</h3>
          <ul>
            {plan.findOut.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      )}
      {plan.measures.length > 0 && (
        <div className="box">
          <h3>Measures heard</h3>
          <ul>
            {plan.measures.map((m) => (
              <li key={m.id}>
                {m.name}: {m.today} → {m.aim} <span className={`pill p-${m.status}`}>{STATUS_LABEL[m.status]}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
