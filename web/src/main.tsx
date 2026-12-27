import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api } from './api';
import { Chat, type Message } from './Chat';
import { Browse, Group, Orders, Profile, ProfileFields } from './pages';
import { Ticket } from './Ticket';
import './styles.css';

function Auth({ meta, onDone }: { meta: any; onDone: () => void }) {
  const [signup, setSignup] = useState(true);
  const [p, set] = useState<any>({ name: '', email: '', password: '', diet: 'veg', allergens: [], city: 'Bengaluru', address: '', budget: 500 });
  const [error, setError] = useState('');
  return (
    <main className="auth">
      <div className="pitch">
        <div className="brand">Twiggy <b>Genie</b></div>
        <h1>Say what you want to eat. Nothing is ordered until you say yes.</h1>
        <p>Your diet and allergies are checked on every dish, in six cities.</p>
      </div>
      <form className="form" onSubmit={async (e) => {
        e.preventDefault(); setError('');
        try { await api(signup ? '/auth/signup' : '/auth/login', 'POST', signup ? { ...p, address: p.address || undefined } : p); onDone(); }
        catch (err) { setError((err as Error).message); }
      }}>
        <h2>{signup ? 'Create your account' : 'Log in'}</h2>
        {signup && <label>Name<input required value={p.name} onChange={(e) => set({ ...p, name: e.target.value })} /></label>}
        <label>Email<input type="email" required value={p.email} onChange={(e) => set({ ...p, email: e.target.value })} /></label>
        <label>Password<input type="password" required minLength={8} value={p.password} onChange={(e) => set({ ...p, password: e.target.value })} /></label>
        {signup && <ProfileFields p={p} set={set} meta={meta} />}
        {error && <p className="warn" role="alert">{error}</p>}
        <button className="primary">{signup ? 'Create account' : 'Log in'}</button>
        <button type="button" className="text" onClick={() => { setSignup(!signup); setError(''); }}>{signup ? 'I already have an account' : 'Create a new account'}</button>
      </form>
    </main>
  );
}

const VIEWS = ['Order', 'Browse', 'History', 'Profile'] as const;

function App() {
  const [meta, setMeta] = useState<any>(null);
  const [user, setUser] = useState<any>(undefined);
  const [view, setView] = useState<(typeof VIEWS)[number]>('Order');
  const [cart, setCart] = useState<any>(null);
  const [order, setOrder] = useState<any>(null);
  const [version, setVersion] = useState(0);
  const [messages, setMessages] = useState<Message[]>([]);
  const [sheet, setSheet] = useState(false);

  const load = useCallback(() => {
    api('/me').then((d) => { setUser(d.user); api('/cart').then(setCart); }).catch(() => setUser(null));
  }, []);
  useEffect(() => { api('/meta').then(setMeta); load(); }, [load]);

  // Live tracking: the server pushes every status change.
  useEffect(() => {
    if (!user) return;
    const es = new EventSource('/api/orders/stream');
    es.onmessage = (e) => {
      const { order: o } = JSON.parse(e.data);
      setOrder(o); setVersion((v) => v + 1);
      setMessages((m) => [...m, { id: Date.now(), from: 'genie', text: `${o.order_id} from ${o.restaurant_name} is now ${o.status.replace(/_/g, ' ').toLowerCase()}.` }]);
    };
    return () => es.close();
  }, [user?.id]);

  if (user === undefined || !meta) return <p className="loading">Loading…</p>;
  if (!user) return <Auth meta={meta} onDone={load} />;

  const onEvent = (e: any) => {
    if (e.type === 'cart') setCart(e.cart);
    if (e.type === 'preview') setCart(e.cart);
    if (e.type === 'order') { setOrder(e.order); setVersion((v) => v + 1); }
  };
  const count = cart?.items?.reduce((s: number, i: any) => s + i.quantity, 0) ?? 0;

  return (
    <div className="shell">
      <nav>
        <div className="brand">Twiggy <b>Genie</b></div>
        {VIEWS.map((v) => <button key={v} aria-current={view === v ? 'page' : undefined} onClick={() => { setView(v); setSheet(false); }}>{v}</button>)}
        <button className="out" onClick={async () => { await api('/auth/logout', 'POST', {}); setUser(null); setMessages([]); setCart(null); setOrder(null); }}>Log out</button>
      </nav>
      <main>
        {view === 'Order' && <Chat messages={messages} setMessages={setMessages} onEvent={onEvent} name={user.name} />}
        {view === 'Browse' && <Browse onCart={setCart} />}
        {view === 'History' && <Orders version={version} />}
        {view === 'Profile' && <Profile user={user} meta={meta} onSave={(u) => { setUser(u); api('/cart').then(setCart); }} />}
      </main>
      <div className={`side ${sheet ? 'open' : ''}`}><Ticket cart={cart} order={order} onCart={setCart} onOrder={(o) => { setOrder(o); setVersion((v) => v + 1); }} /></div>
      <button className="sheet-toggle" onClick={() => setSheet(!sheet)} aria-expanded={sheet}>{sheet ? 'Close ticket' : `Ticket (${count})`}</button>
    </div>
  );
}

const group = location.pathname.match(/^\/g\/([\w-]+)$/);
createRoot(document.getElementById('root')!).render(group ? <Group code={group[1]!} /> : <App />);
