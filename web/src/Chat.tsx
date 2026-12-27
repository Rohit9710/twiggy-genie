import { useEffect, useRef, useState } from 'react';
import { api, streamChat } from './api';

export interface Step { id: string; name: string; summary?: string; ok?: boolean; ms?: number; args?: unknown }
export interface Message { id: number; from: 'you' | 'genie'; text: string; steps?: Step[]; choices?: { label: string; send: string }[]; note?: string }

const LABEL: Record<string, string> = { search_restaurants: 'Searched restaurants', get_menu: 'Read the menu', add_to_cart: 'Updated your cart', view_cart: 'Checked your cart', preview_order: 'Priced your order', place_order: 'Placed the order', track_order: 'Checked the order', cancel_order: 'Cancelled the order' };

const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
let nextId = 1;

export function Chat({ messages, setMessages, onEvent, name }: {
  messages: Message[]; setMessages: React.Dispatch<React.SetStateAction<Message[]>>; onEvent: (e: any) => void; name: string;
}) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [speak, setSpeak] = useState(false);
  const [ideas, setIdeas] = useState<{ label: string; send: string }[]>([]);
  const [micError, setMicError] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { api('/suggestions').then((d) => setIdeas(d.ideas)).catch(() => {}); }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [messages]);

  async function send(text: string) {
    if (!text.trim() || busy) return;
    setBusy(true);
    setDraft('');
    const id = nextId += 2;
    setMessages((m) => [...m.map((x) => ({ ...x, choices: undefined })), { id: id - 1, from: 'you', text }, { id, from: 'genie', text: '', steps: [] }]);
    const patch = (f: (m: Message) => Message) => setMessages((all) => all.map((m) => (m.id === id ? f(m) : m)));
    let reply = '';
    try {
      await streamChat(text, (e) => {
        onEvent(e);
        if (e.type === 'text') { reply += e.delta; patch((m) => ({ ...m, text: m.text + e.delta })); }
        if (e.type === 'tool_start') patch((m) => ({ ...m, steps: [...m.steps!, { id: e.id, name: e.name, args: e.args }] }));
        if (e.type === 'tool_end') patch((m) => ({ ...m, steps: m.steps!.map((s) => (s.id === e.id ? { ...s, ok: e.ok, ms: e.ms, summary: e.summary } : s)) }));
        if (e.type === 'preview') patch((m) => ({ ...m, choices: [{ label: 'Yes, place order', send: 'yes' }, { label: 'Not yet', send: 'no' }] }));
        if (e.type === 'suggestions') patch((m) => ({ ...m, choices: e.items.map((d: any, i: number) => ({ label: `Add ${d.name}`, send: String(i + 1) })) }));
        if (e.type === 'notice' || e.type === 'error') patch((m) => ({ ...m, note: e.message }));
      });
      if (speak && reply) speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(reply.replace(/[•₹]/g, ' ')), { lang: 'en-IN' }));
    } catch (e) {
      patch((m) => ({ ...m, note: (e as Error).message }));
    } finally { setBusy(false); }
  }

  function listen() {
    const r = new Recognition();
    r.lang = 'en-IN';
    r.onresult = (e: any) => send(e.results[0][0].transcript);
    r.onend = () => setListening(false);
    r.onerror = (e: any) => setMicError(e.error === 'not-allowed' ? 'The microphone is blocked. Allow it in your browser settings.' : 'I did not catch that. Press Speak and try again.');
    setMicError('');
    setListening(true);
    r.start();
  }

  return (
    <section className="chat" aria-label="Chat with Genie">
      <div className="thread" aria-live="polite">
        {!messages.length && (
          <div className="hello">
            <h1>What are we eating, {name.split(' ')[0]}?</h1>
            <p>Tell me in English or Hinglish. I check your diet and allergies, and I ask before ordering.</p>
            <div className="chips">{ideas.map((i) => <button key={i.label} onClick={() => send(i.send)}>{i.label}</button>)}</div>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`msg ${m.from}`}>
            {!!m.steps?.length && (
              <details className="trace" open={busy || undefined}>
                <summary>{m.steps.length} {m.steps.length === 1 ? 'step' : 'steps'}: {LABEL[m.steps.at(-1)!.name]?.toLowerCase()}</summary>
                <ul>{m.steps.map((s) => (
                  <li key={s.id} className={s.ok === false ? 'bad' : s.ok ? 'good' : 'run'} title={JSON.stringify(s.args)}>
                    <b>{LABEL[s.name] ?? s.name}</b> <span>{s.summary ?? 'working…'}</span>{s.ms !== undefined && <small>{s.ms} ms</small>}
                  </li>
                ))}</ul>
              </details>
            )}
            {(m.text || m.from === 'genie') && <p className="bubble">{m.text || <span className="typing">Thinking…</span>}</p>}
            {m.note && <p className="note">{m.note}</p>}
            {m.choices && <div className="chips">{m.choices.map((c) => <button key={c.label} className={c.send === 'yes' ? 'primary' : ''} disabled={busy} onClick={() => send(c.send)}>{c.label}</button>)}</div>}
          </div>
        ))}
        <div ref={end} />
      </div>
      {micError && <p className="note micnote" role="alert">{micError}</p>}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); send(draft); }}>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Paneer biryani for two, no peanuts" aria-label="Message Genie" maxLength={1000} />
        {Recognition && <button type="button" className={listening ? 'live' : ''} onClick={listen}>{listening ? 'Listening' : 'Speak'}</button>}
        {'speechSynthesis' in window && <button type="button" aria-pressed={speak} onClick={() => { speechSynthesis.cancel(); setSpeak(!speak); }}>{speak ? 'Voice on' : 'Voice off'}</button>}
        <button className="primary" disabled={busy || !draft.trim()}>Send</button>
      </form>
    </section>
  );
}
