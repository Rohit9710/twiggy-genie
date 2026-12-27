import { useState } from 'react';
import { api } from './api';
import { Mark, rupees, Tracker } from './ui';

export function Ticket({ cart, order, onCart, onOrder }: { cart: any; order: any; onCart: (c: any) => void; onOrder: (o: any) => void }) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState<any>(null);
  const [link, setLink] = useState('');
  const run = async (f: () => Promise<void>) => { setError(''); try { await f(); } catch (e) { setError((e as Error).message); setPending(null); } };
  const change = (dish_id: string, quantity: number) => run(async () => { setPending(null); onCart(await api('/cart/items', 'POST', { dish_id, quantity, mode: 'set' })); });
  const items = cart?.items ?? [];
  const current = pending && JSON.stringify(pending.cart.items) === JSON.stringify(items) ? pending : null;

  return (
    <aside className="ticketwrap" aria-label="Your order">
      {order && (
        <div className="live-order">
          <h2>{order.restaurant_name}</h2>
          <p>{order.order_id}, {rupees(order.total)}, about {order.eta_minutes} min</p>
          <Tracker status={order.status} />
        </div>
      )}
      <div className="ticket">
        <h2>{cart?.restaurant?.name ?? 'Your ticket'}</h2>
        {!items.length && <p className="empty">Nothing on it yet. Ask Genie for a dish, or add one from Browse.</p>}
        <ul>
          {items.map((i: any) => (
            <li key={i.dish_id + i.added_by}>
              <Mark type={i.veg_type} />
              <div>
                <b>{i.name}</b>
                <small>{i.added_by ? `added by ${i.added_by}` : i.allergens.length ? `has ${i.allergens.join(', ').replace(/_/g, ' ')}` : 'no listed allergens'}</small>
              </div>
              {!i.added_by && (
                <span className="qty">
                  <button onClick={() => change(i.dish_id, i.quantity - 1)} aria-label={`One less ${i.name}`}>−</button>
                  {i.quantity}
                  <button onClick={() => change(i.dish_id, i.quantity + 1)} aria-label={`One more ${i.name}`}>+</button>
                </span>
              )}
              {i.added_by && <span className="qty">× {i.quantity}</span>}
              <span className="amt">{rupees(i.line_total)}</span>
            </li>
          ))}
        </ul>
        {!!items.length && (
          <>
            <div className="total"><span>Total</span><span>{rupees(cart.total)}</span></div>
            <p className="meta">About {cart.eta_minutes} min to {cart.profile.address}</p>
            {cart.warnings.map((w: string) => <p key={w} className="warn">{w}</p>)}
            {current ? (
              <button className="primary wide" onClick={() => run(async () => {
                if (current.requires_high_value_confirmation && !current.acked) return setPending({ ...current, acked: true });
                onOrder(await api('/orders', 'POST', { confirmation_id: current.confirmation_id, ...(current.requires_high_value_confirmation ? { confirm_high_value_total: cart.total } : {}) }));
                setPending(null); onCart(await api('/cart'));
              })}>{current.acked ? `Confirm ${rupees(cart.total)} again` : `Place order, ${rupees(cart.total)}`}</button>
            ) : (
              <button className="wide" onClick={() => run(async () => setPending(await api('/orders/preview', 'POST', {})))}>Review order</button>
            )}
            <div className="row">
              <button className="text" onClick={() => run(async () => {
                const url = `${location.origin}/g/${(await api('/cart/share', 'POST', {})).code}`;
                setLink(url); await navigator.clipboard?.writeText(url).catch(() => {});
              })}>Invite friends to add</button>
              <button className="text" onClick={() => run(async () => { setLink(''); onCart(await api('/cart', 'DELETE')); })}>Clear ticket</button>
            </div>
            {link && <p className="meta">Group link copied: <a href={link}>{link}</a></p>}
          </>
        )}
        {error && <p className="warn">{error}</p>}
      </div>
    </aside>
  );
}
