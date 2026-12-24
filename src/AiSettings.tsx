// "Connect AI": pick a provider and paste a key. The key goes to the app's own server on this
// computer and is kept in its memory; it is never saved in the browser.
import { useEffect, useRef, useState } from 'react';

export interface AiStatus {
  connected: boolean;
  editable: boolean;
  provider?: 'anthropic' | 'openai-compatible';
  model?: string;
  label: string;
  source?: 'app' | 'env';
}

/** null when there's no server behind the page (a static copy or the one-file demo). */
export async function fetchAiStatus(): Promise<AiStatus | null> {
  try {
    const r = await fetch('/api/settings');
    const s = r.ok ? await r.json() : null;
    return s && typeof s.connected === 'boolean' ? (s as AiStatus) : null;
  } catch {
    return null;
  }
}

const SERVICES = [
  { id: 'claude', name: 'Claude (recommended)', url: '', keyUrl: 'https://platform.claude.com/' },
  { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys' },
  { id: 'gemini', name: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', keyUrl: 'https://aistudio.google.com/apikey' },
  { id: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys' },
  { id: 'ollama', name: 'Ollama (on this computer, no key)', url: 'http://localhost:11434/v1', keyUrl: '' },
  { id: 'custom', name: 'Another OpenAI-compatible service', url: '', keyUrl: '' },
];

export function AiSettings({ onClose, onChange }: { onClose: () => void; onChange: () => void }) {
  const [status, setStatus] = useState<AiStatus | null | 'loading'>('loading');
  const [service, setService] = useState(SERVICES[0]);
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => void fetchAiStatus().then(setStatus), []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);

  const claude = service.id === 'claude';
  const send = async (init: RequestInit) => {
    setBusy(true);
    setError('');
    try {
      const r = await fetch('/api/settings', { headers: { 'content-type': 'application/json' }, ...init });
      const body = await r.json();
      if (!r.ok) return setError(body.error || 'That didn’t work. Try again.');
      setStatus(body);
      setApiKey('');
      onChange();
    } catch {
      setError('Couldn’t reach the app’s server. Is it still running?');
    } finally {
      setBusy(false);
    }
  };

  const s = status;
  const form = s !== 'loading' && !!s && !s.connected && s.editable;
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-labelledby="ai-h">
      <div className="modal-box ai-box">
        <h2 id="ai-h">Connect AI</h2>
        {s === 'loading' ? (
          <p>Checking…</p>
        ) : !s ? (
          <p>This copy has no server behind it, so AI help isn’t available here. Run the app with npm to use it. Everything else works.</p>
        ) : s.connected ? (
          <p>
            Connected to <b>{s.label}</b> ({s.model}).{' '}
            {s.source === 'env' ? 'It’s set with environment variables or the .env file on the server.' : 'The key is held in memory and forgotten when you stop the app.'}
          </p>
        ) : !s.editable ? (
          <p>AI help is off. On a hosted copy, whoever runs it turns it on with environment variables on the server.</p>
        ) : (
          <p>
            Optional. The app works without it, using built-in rules. With AI it writes the answers, suggests questions and drafts the plan. Your provider may charge your account for
            each update.
          </p>
        )}
        {form && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send({ method: 'POST', body: JSON.stringify({ provider: claude ? 'anthropic' : 'openai-compatible', apiKey, model, baseUrl: service.url || baseUrl }) });
            }}
          >
            <label>
              Provider
              <select
                value={service.id}
                onChange={(e) => {
                  setService(SERVICES.find((x) => x.id === e.target.value)!);
                  setModel('');
                  setApiKey('');
                  setError('');
                }}
              >
                {SERVICES.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </label>
            {service.id === 'custom' && (
              <label>
                Service address
                <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://example.com/v1" />
              </label>
            )}
            {service.id !== 'ollama' && (
              <label>
                API key
                <input type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
              </label>
            )}
            <label>
              Model
              <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={claude ? 'claude-opus-5-5 (default)' : 'The exact model name'} />
            </label>
            {service.keyUrl && (
              <p className="mini">
                <a href={service.keyUrl} target="_blank" rel="noreferrer">
                  Get a key
                </a>
              </p>
            )}
            <p className="mini">The key goes only to the app’s server on this computer, which uses it to call the provider. It isn’t saved in the browser or on disk.</p>
            <div className="row">
              <button type="submit" className="pri" disabled={busy}>
                {busy ? 'Checking…' : 'Connect'}
              </button>
              <button type="button" onClick={onClose}>
                Not now
              </button>
            </div>
          </form>
        )}
        {error && (
          <p className="warn" role="alert">
            {error}
          </p>
        )}
        {!form && (
          <div className="row">
            <button className="pri" onClick={onClose}>
              Close
            </button>
            {s !== 'loading' && s?.connected && s.editable && s.source === 'app' && (
              <button disabled={busy} onClick={() => void send({ method: 'DELETE' })}>
                Disconnect
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
