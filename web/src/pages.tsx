import { useEffect, useState } from 'react';
import { api } from './api';
import { Heat, Mark, rupees, Tracker } from './ui';

export function Browse({ onCart }: { onCart: (c: any) => void }) {
  const [f, setF] = useState({ q: '', max_price: '', max_eta: '', min_rating: '', veg: false });
  const [data, setData] = useState<any>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    const t = setTimeout(() => api(`/restaurants?${new URLSearchParams(Object.entries(f).filter(([, v]) => v).map(([k, v]) => [k, String(v)]))}`).then(setData).catch((e) => setMsg(e.message)), 250);
    return () => clearTimeout(t);
  }, [f]);
  const add = async (d: any, replace = false) => {
    try { onCart(await api('/cart/items', 'POST', { dish_id: d.dish_id, quantity: 1, replace_cart: replace })); setMsg(`Added ${d.name}.`); }
    catch (e) {
      const m = (e as Error).message;
      if (m.includes('another restaurant') && !replace) { onCart(await api('/cart', 'DELETE')); return add(d, true); }
      setMsg(m);
    }
  };
  const field = (k: 'q' | 'max_price' | 'max_eta' | 'min_rating', label: string, type = 'number') => (
    <label>{label}<input type={type} min="0" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>
  );
  return (
    <section className="page">
      <h1>Browse</h1>
      <div className="filters">
        {field('q', 'Dish or cuisine', 'search')}{field('max_price', 'Max price (₹)')}{field('max_eta', 'Max minutes')}{field('min_rating', 'Min rating')}
        <label className="check"><input type="checkbox" checked={f.veg} onChange={(e) => setF({ ...f, veg: e.target.checked })} />Veg only</label>
      </div>
      <p className="meta" role="status">{msg || (data ? `${data.total_matching_dishes} dishes safe for you, ${data.excluded_for_safety.count} hidden by your diet and allergies` : 'Loading menus…')}</p>
      {data?.restaurants.length === 0 && <p>No matches. Raise the price or time limit.</p>}
      {data?.restaurants.map((r: any) => (
        <article key={r.restaurant_id} className="resto">
          <h2>{r.name}</h2>
          <p className="meta">{r.cuisine}, rated {r.rating}, {r.distance_km} km away</p>
          <ul>{r.dishes.map((d: any) => (
            <li key={d.dish_id}><Mark type={d.veg_type} /><div><b>{d.name}</b><small><Heat level={d.spice_level} /> {d.eta_minutes} min</small></div><span className="amt">{rupees(d.price)}</span><button onClick={() => add(d)}>Add</button></li>
          ))}</ul>
        </article>
      ))}
    </section>
  );
}

export function Orders({ version }: { version: number }) {
  const [orders, setOrders] = useState<any[] | null>(null);
  const load = () => api('/orders').then((d) => setOrders(d.orders)).catch(() => setOrders([]));
  useEffect(() => { load(); }, [version]);
  return (
    <section className="page">
      <h1>Your orders</h1>
      {orders?.length === 0 && <p>No orders yet. Your history appears here, and Genie learns your usual from it.</p>}
      {orders?.map((o) => (
        <article key={o.order_id} className="resto">
          <h2>{o.restaurant_name}</h2>
          <p>{o.items.map((i: any) => `${i.quantity} × ${i.name}`).join(', ')}</p>
          <p className="meta">{o.order_id}, {rupees(o.total)}, {new Date(o.placed_at).toLocaleString('en-IN')}</p>
          <Tracker status={o.status} />
          {['PLACED', 'ACCEPTED'].includes(o.status) && <button onClick={() => api(`/orders/${o.order_id}/cancel`, 'POST', {}).then(load, load)}>Cancel order</button>}
        </article>
      ))}
    </section>
  );
}

export const DIET_LABEL: Record<string, string> = { veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-vegetarian' };
export function ProfileFields({ p, set, meta }: { p: any; set: (p: any) => void; meta: any }) {
  return (
    <>
      <label>Diet<select value={p.diet} onChange={(e) => set({ ...p, diet: e.target.value })}>{meta.diets.map((d: string) => <option key={d} value={d}>{DIET_LABEL[d]}</option>)}</select></label>
      <fieldset><legend>Allergies</legend>{meta.allergens.map((a: string) => (
        <label key={a} className="pill"><input type="checkbox" checked={p.allergens.includes(a)} onChange={(e) => set({ ...p, allergens: e.target.checked ? [...p.allergens, a] : p.allergens.filter((x: string) => x !== a) })} />{a.replace('_', ' ')}</label>
      ))}</fieldset>
      <label>City<select value={p.city} onChange={(e) => set({ ...p, city: e.target.value, address: '' })}>{meta.cities.map((c: string) => <option key={c}>{c}</option>)}</select></label>
      <label>Delivery address<input value={p.address} onChange={(e) => set({ ...p, address: e.target.value })} placeholder="Flat, street, area" /></label>
      <label>Usual budget per order (₹)<input type="number" min="1" value={p.budget} onChange={(e) => set({ ...p, budget: Number(e.target.value) })} /></label>
    </>
  );
}

export function Profile({ user, meta, onSave }: { user: any; meta: any; onSave: (u: any) => void }) {
  const [p, set] = useState(user);
  const [msg, setMsg] = useState('');
  const [token, setToken] = useState('');
  return (
    <section className="page">
      <h1>Profile</h1>
      <form className="form" onSubmit={async (e) => {
        e.preventDefault();
        try { const r = await api('/me', 'PATCH', { ...p, address: p.address || undefined, lat: undefined, lng: undefined }); set(r.user); onSave(r.user); setMsg('Saved.'); }
        catch (err) { setMsg((err as Error).message); }
      }}>
        <label>Name<input value={p.name} onChange={(e) => set({ ...p, name: e.target.value })} /></label>
        <ProfileFields p={p} set={set} meta={meta} />
        <button className="primary">Save profile</button><p role="status">{msg}</p>
      </form>
      <h2>Order from another assistant</h2>
      <p>Connect Claude, Cursor or MCP Inspector to <code>{location.origin}/mcp</code> with this bearer token. It acts as you, so keep it private.</p>
      <button onClick={async () => setToken((await api('/me/mcp-token', 'POST', {})).token)}>Create token</button>
      {token && <pre>{token}</pre>}
    </section>
  );
}

export function Group({ code }: { code: string }) {
  const [me, set] = useState({ guest_name: '', diet: 'veg', allergens: '' });
  const [data, setData] = useState<any>(null);
  const [msg, setMsg] = useState('');
  const load = () => api(`/group/${code}?diet=${me.diet}&allergens=${encodeURIComponent(me.allergens)}`).then(setData).catch((e) => setMsg(e.message));
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [me.diet, me.allergens]);
  return (
    <main className="page solo">
      <h1>{data ? `${data.host} is ordering from ${data.restaurant}` : 'Group order'}</h1>
      <div className="filters">
        <label>Your name<input value={me.guest_name} onChange={(e) => set({ ...me, guest_name: e.target.value })} /></label>
        <label>Your diet<select value={me.diet} onChange={(e) => set({ ...me, diet: e.target.value })}>{Object.entries(DIET_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>Your allergies<input value={me.allergens} placeholder="peanut, dairy" onChange={(e) => set({ ...me, allergens: e.target.value })} /></label>
      </div>
      <p role="status">{msg}</p>
      {data && <p className="meta">On the ticket: {data.items.map((i: any) => `${i.quantity} × ${i.name} (${i.added_by})`).join(', ') || 'nothing yet'}. Total {rupees(data.total)}.</p>}
      <article className="resto"><ul>{data?.dishes.map((d: any) => (
        <li key={d.dish_id}><Mark type={d.veg_type} /><div><b>{d.name}</b><small><Heat level={d.spice_level} /></small></div><span className="amt">{rupees(d.price)}</span>
          <button onClick={() => api(`/group/${code}/items`, 'POST', { ...me, allergens: me.allergens.split(','), dish_id: d.dish_id }).then(() => { setMsg(`Added ${d.name}. The host places the order.`); load(); }).catch((e) => setMsg(e.message))}>Add</button></li>
      ))}</ul></article>
    </main>
  );
}
