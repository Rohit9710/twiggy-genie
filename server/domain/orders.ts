import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { config } from '../config.ts';
import { db } from '../db.ts';
import { assertOrderable, cartHash, clearCart } from './cart.ts';
import { AppError } from './errors.ts';

export const FLOW = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export type Status = (typeof FLOW)[number] | 'CANCELLED';
export interface Order { order_id: string; status: Status; restaurant_id: string; restaurant_name: string; items: { dish_id: string; name: string; quantity: number; unit_price: number }[]; total: number; address: string; eta_minutes: number; placed_at: string }

let idle = false;
export const orderEvents = new EventEmitter().setMaxListeners(0);

const SELECT = `SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id=o.restaurant_id`;
const view = (o: any): Order => ({ order_id: o.id, status: o.status, restaurant_id: o.restaurant_id, restaurant_name: o.restaurant_name, items: o.items, total: o.total, address: o.address, eta_minutes: o.eta_minutes, placed_at: new Date(o.placed_at).toISOString() });

export async function placeOrder(userId: string, confirmationId: string, confirmHighValueTotal?: number): Promise<Order> {
  const [conf] = await db.q('SELECT * FROM confirmations WHERE id=$1 AND user_id=$2', [confirmationId ?? '', userId]);
  if (!conf) throw new AppError('CONFIRMATION', 'Unknown confirmation id. Call preview_order first.');
  if (conf.used_at) throw new AppError('CONFIRMATION', 'That confirmation id was already used.');
  if (new Date(conf.expires_at).getTime() <= Date.now()) throw new AppError('CONFIRMATION', 'That confirmation id has expired. Call preview_order again.');
  const cart = await assertOrderable(userId);
  if (cartHash(cart) !== conf.cart_hash) throw new AppError('CONFIRMATION', 'The cart changed after the preview. Call preview_order again.');
  if (cart.total > config.highValueLimit && confirmHighValueTotal !== cart.total)
    throw new AppError('HIGH_VALUE', `This order is ₹${cart.total}, above ₹${config.highValueLimit}. Ask the user to confirm the amount again, then call place_order with confirm_high_value_total=${cart.total}.`);

  const id = `ORD-${randomBytes(5).toString('hex').toUpperCase()}`;
  await db.tx(async (t) => {
    // Atomic single use: two concurrent calls cannot both win this update.
    const won = await t.q('UPDATE confirmations SET used_at=now() WHERE id=$1 AND used_at IS NULL RETURNING id', [confirmationId]);
    if (!won.length) throw new AppError('CONFIRMATION', 'That confirmation id was already used.');
    const items = cart.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price }));
    await t.q(`INSERT INTO orders (id,user_id,restaurant_id,status,items,total,address,eta_minutes,next_transition_at) VALUES ($1,$2,$3,'PLACED',$4,$5,$6,$7,$8)`,
      [id, userId, cart.restaurant!.restaurant_id, JSON.stringify(items), cart.total, cart.profile.address, cart.eta_minutes, next()]);
  });
  idle = false;
  await clearCart(userId);
  return getOrder(userId, id);
}

const next = () => new Date(Date.now() + config.simStepSeconds * 1000).toISOString();

/** Advances every due order by one step. Safe to call from a timer or lazily on reads. */
export async function tick(): Promise<void> {
  if (idle) return; // nothing is moving, so let a serverless database sleep
  const due = await db.q(`SELECT id,user_id,status FROM orders WHERE next_transition_at <= now()`);
  for (const o of due) {
    const to = FLOW[FLOW.indexOf(o.status) + 1];
    if (!to) continue;
    const moved = await db.q(`UPDATE orders SET status=$3, updated_at=now(), next_transition_at=$4 WHERE id=$1 AND status=$2 RETURNING id`,
      [o.id, o.status, to, to === 'DELIVERED' ? null : next()]);
    if (moved.length) orderEvents.emit('status', { userId: o.user_id, order: await getOrder(o.user_id, o.id) });
  }
  if (!due.length) idle = !(await db.q('SELECT 1 FROM orders WHERE next_transition_at IS NOT NULL LIMIT 1')).length;
}

export async function getOrder(userId: string, orderId: string): Promise<Order> {
  const [o] = await db.q(`${SELECT} WHERE o.id=$1 AND o.user_id=$2`, [orderId, userId]);
  if (!o) throw new AppError('NOT_FOUND', `No order ${orderId} on your account.`);
  return view(o);
}
export async function listOrders(userId: string, limit = 20): Promise<Order[]> {
  return (await db.q(`${SELECT} WHERE o.user_id=$1 ORDER BY o.placed_at DESC LIMIT $2`, [userId, limit])).map(view);
}
export async function cancelOrder(userId: string, orderId: string): Promise<Order> {
  await getOrder(userId, orderId);
  const done = await db.q(`UPDATE orders SET status='CANCELLED', next_transition_at=NULL, updated_at=now() WHERE id=$1 AND user_id=$2 AND status IN ('PLACED','ACCEPTED') RETURNING id`, [orderId, userId]);
  if (!done.length) throw new AppError('CONFLICT', 'This order can no longer be cancelled; the kitchen has already started.');
  const order = await getOrder(userId, orderId);
  orderEvents.emit('status', { userId, order });
  return order;
}

/** Preference memory (G2): the dishes this user orders most. */
export async function usuals(userId: string) {
  const counts = new Map<string, { dish_id: string; name: string; restaurant_id: string; restaurant_name: string; times: number }>();
  for (const o of await listOrders(userId, 50)) {
    if (o.status === 'CANCELLED') continue;
    for (const i of o.items) {
      const e = counts.get(i.dish_id) ?? { dish_id: i.dish_id, name: i.name, restaurant_id: o.restaurant_id, restaurant_name: o.restaurant_name, times: 0 };
      e.times++; counts.set(i.dish_id, e);
    }
  }
  return [...counts.values()].sort((a, b) => b.times - a.times).slice(0, 10);
}
