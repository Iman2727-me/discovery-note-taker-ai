import { useCallback, useEffect, useRef, useState } from 'react';

// Minimal typing for the Web Speech API (Chrome, Edge, Safari).
interface SpeechResult { isFinal: boolean; 0: { transcript: string } }
interface SpeechEvent { resultIndex: number; results: ArrayLike<SpeechResult> }
interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: SpeechEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

const Ctor = (): (new () => Recognition) | undefined =>
  typeof window === 'undefined' ? undefined : ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);

export const speechSupported = () => !!Ctor();

export function useSpeech(onFinal: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState('');
  const rec = useRef<Recognition | null>(null);
  const want = useRef(false);
  const cb = useRef(onFinal);
  cb.current = onFinal;

  const stop = useCallback(() => {
    want.current = false;
    rec.current?.stop();
    setListening(false);
    setInterim('');
  }, []);

  const start = useCallback(() => {
    const C = Ctor();
    if (!C) {
      setError('This browser can’t listen. Chrome or Edge can; quick notes work everywhere.');
      return;
    }
    setError('');
    const r = new C();
    r.continuous = true;
    r.interimResults = true;
    r.lang = navigator.language || 'en-US';
    r.onresult = (e) => {
      let live = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) cb.current(res[0].transcript.trim());
        else live += res[0].transcript;
      }
      setInterim(live);
    };
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        want.current = false;
        setError('Microphone access was blocked. Allow it in the browser’s address bar, or use quick notes.');
      } else if (e.error !== 'no-speech' && e.error !== 'aborted') setError(`Listening paused (${e.error}).`);
    };
    // Chrome ends recognition after a pause; keep going until stopped.
    r.onend = () => {
      if (want.current) {
        try { r.start(); } catch { /* already started */ }
      } else setListening(false);
    };
    rec.current = r;
    want.current = true;
    try {
      r.start();
      setListening(true);
    } catch {
      setError('Couldn’t start listening.');
    }
  }, []);

  useEffect(() => () => { want.current = false; rec.current?.stop(); }, []);
  return { listening, interim, error, start, stop };
}
