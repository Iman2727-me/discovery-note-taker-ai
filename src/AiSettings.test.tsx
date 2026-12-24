// @vitest-environment jsdom
// The app starts empty and works without AI; connecting one is a short form.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

const OFF = { connected: false, editable: true, label: '' };
const ON = { connected: true, editable: true, label: 'Claude', model: 'claude-opus-5-5', source: 'app' };
let connected = false;
let posts: any[] = [];

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', '/');
  connected = false;
  posts = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url !== '/api/settings') return new Response(JSON.stringify({ ok: true, smart: connected }));
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.at(-1).apiKey === 'bad') return new Response(JSON.stringify({ error: 'The service didn’t accept that key.' }), { status: 400 });
        connected = true;
      }
      if (init?.method === 'DELETE') connected = false;
      return new Response(JSON.stringify(connected ? ON : OFF));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

describe('a fresh copy', () => {
  it('has no companies and no questions until someone adds them', async () => {
    render(<App />);
    await settle();
    expect(document.querySelectorAll('.companies li')).toHaveLength(0);
    expect(screen.getByText(/No companies yet/)).toBeTruthy();
    fireEvent.click(screen.getAllByText('+ Add a company')[0]);
    expect(screen.queryByLabelText('Question 1')).toBeNull();
    expect(screen.getByText(/Add the questions you want answered/)).toBeTruthy();
  });
});

describe('Connect AI', () => {
  it('shows a refused key, then connects, keeps the key out of browser storage, and disconnects', async () => {
    render(<App />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Connect AI' }));
    await settle();
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'bad' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await settle();
    expect(screen.getByRole('alert').textContent).toMatch(/didn’t accept/);

    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'made-up-good-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await settle();
    expect(posts.at(-1)).toMatchObject({ provider: 'anthropic', apiKey: 'made-up-good-key' });
    expect(screen.getByRole('dialog').textContent).toMatch(/Connected to Claude/);
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/made-up-good-key/);
    expect(screen.getByRole('button', { name: 'AI connected' })).toBeTruthy();

    fireEvent.click(screen.getByText('Disconnect'));
    await settle();
    expect(screen.getByRole('button', { name: 'Connect AI' })).toBeTruthy();
  });

  it('offers other services, including one on this computer without a key', async () => {
    render(<App />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Connect AI' }));
    await settle();
    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'ollama' } });
    expect(screen.queryByLabelText('API key')).toBeNull();
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'some-model' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await settle();
    expect(posts.at(-1)).toMatchObject({ provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', model: 'some-model' });
  });
});
