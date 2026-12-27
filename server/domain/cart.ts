import { createHash, randomBytes } from 'node:crypto';
import { config } from '../config.ts';
import { db } from '../db.ts';
import { getDish } from './catalog.ts';
import { AppError } from './errors.ts';
import { etaMinutes, distanceKm, isOpenNow } from './geo.ts';
import { dishAllergens, normalizeAllergens, stricterDiet, violations, type Constraints, type Diet } from './safety.ts';
import { getUser, type User } from './users.ts';

export interface CartLine { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; veg_type: 'veg' | 'egg' | 'nonveg'; spice_level: number; allergens: string[]; added_by: string }
export interface Cart {
  restaurant: { restaurant_id: string; name: string; open_now: boolean } | null;
  items: CartLine[]; total: number; eta_minutes: number | null; warnings: string[];
  profile: { diet: Diet; allergens: string[]; budget: number; city: string; address: string };
}

async function meta(userId: string) {
  await db.q('INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
  const [c] = await db.q('SELECT * FROM carts WHERE user_id=$1', [userId]);
  return c as { restaurant_id: string | null; extra_allergens: string[]; extra_diet: Diet | null; share_code: string | null };
}

export const constraintsFor = (user: User, cart: { extra_allergens: string[]; extra_diet: Diet | null }): Constraints => ({
  diet: stricterDiet(user.diet, cart.extra_diet),
  allergens: [...new Set([...user.allergens, ...cart.extra_allergens])],
});

export async function viewCart(userId: string): Promise<Cart> {
  const user = await getUser(userId);
  const m = await meta(userId);
  const c = constraintsFor(user, m);
  const rows = await db.q(`SELECT ci.quantity, ci.added_by, d.* FROM cart_items ci JOIN dishes d ON d.id=ci.dish_id WHERE ci.user_id=$1 ORDER BY ci.position`, [userId]);
  const [r] = m.restaurant_id && rows.length ? await db.q('SELECT * FROM restaurants WHERE id=$1', [m.restaurant_id]) : [];
  const items: CartLine[] = rows.map((d) => ({ dish_id: d.id, name: d.name, quantity: d.quantity, unit_price: d.price, line_total: d.price * d.quantity, veg_type: d.veg_type, spice_level: d.spice_level, allergens: dishAllergens(d as any), added_by: d.added_by }));
  const total = items.reduce((s, i) => s + i.line_total, 0);
  const warnings: string[] = [];
  for (const d of rows) for (const v of violations(d as any, c)) warnings.push(`${d.name} breaks your rules (${v}). Remove it before ordering.`);
  if (r && !isOpenNow(r as any)) warnings.push(`${r.name} is closed right now.`);
  if (total > user.budget) warnings.push(`₹${total} is above your usual budget of ₹${user.budget}.`);
  if (total > config.highValueLimit) warnings.push(`Orders above ₹${config.highValueLimit} need a second confirmation.`);
  return {
    restaurant: r ? { restaurant_id: r.id, name: r.name, open_now: isOpenNow(r as any) } : null,
    items, total,
    eta_minutes: r ? etaMinutes(Math.max(...rows.map((d) => d.prep_minutes)), distanceKm(user, r as any)) : null,
    warnings,
    profile: { diet: c.diet, allergens: c.allergens, budget: user.budget, city: user.city, address: user.address },
  };
}

export interface AddInput {
  dish_id: string; quantity?: number; mode?: 'add' | 'set'; replace_cart?: boolean;
  exclude_allergens?: string[]; diet?: Diet; added_by?: string; guest?: Partial<Constraints>;
}

export async function addToCart(userId: string, input: AddInput): Promise<Cart> {
  const user = await getUser(userId);
  const quantity = input.quantity ?? 1;
  const mode = input.mode ?? 'add';
  const addedBy = input.added_by ?? '';
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50 || (quantity === 0 && mode !== 'set'))
    throw new AppError('BAD_INPUT', 'quantity must be 1 to 50 (or 0 with mode "set" to remove).');
  const m = await meta(userId);
  // Restrictions stated for this cart stick to it until it is cleared.
  const extraAllergens = [...new Set([...m.extra_allergens, ...normalizeAllergens(input.exclude_allergens ?? [])])];
  const extraDiet = input.diet ? stricterDiet(input.diet, m.extra_diet) : m.extra_diet;
  await db.q('UPDATE carts SET extra_allergens=$2, extra_diet=$3 WHERE user_id=$1', [userId, JSON.stringify(extraAllergens), extraDiet]);

  if (quantity === 0) {
    await db.q('DELETE FROM cart_items WHERE user_id=$1 AND dish_id=$2', [userId, input.dish_id]);
    return viewCart(userId);
  }
  const { row, dish, city } = await getDish(user, input.dish_id);
  const base = constraintsFor(user, { extra_allergens: extraAllergens, extra_diet: extraDiet });
  const c: Constraints = {
    diet: stricterDiet(base.diet, input.guest?.diet),
    allergens: [...new Set([...base.allergens, ...normalizeAllergens(input.guest?.allergens ?? [])])],
  };
  const bad = violations(row as any, c);
  if (bad.length) throw new AppError('BLOCKED', `Not added: ${dish.name} is unsafe for this profile (${bad.join(', ')}).`);
  if (city !== user.city) throw new AppError('BLOCKED', `${dish.restaurant_name} is in ${city} and does not deliver to ${user.city}.`);
  if (!isOpenNow(row as any)) throw new AppError('CLOSED', `${dish.restaurant_name} is closed and cannot take orders.`);

  const [{ n }] = await db.q('SELECT count(*)::int AS n FROM cart_items WHERE user_id=$1', [userId]) as any;
  if (n > 0 && m.restaurant_id !== dish.restaurant_id) {
    if (!input.replace_cart) throw new AppError('CONFLICT', 'Your cart has items from another restaurant. Set replace_cart to true to start a new cart.');
    await db.q('DELETE FROM cart_items WHERE user_id=$1', [userId]);
  }
  await db.q('UPDATE carts SET restaurant_id=$2 WHERE user_id=$1', [userId, dish.restaurant_id]);
  await db.q(`INSERT INTO cart_items (user_id,dish_id,quantity,added_by) VALUES ($1,$2,$3,$4)
    ON CONFLICT (user_id,dish_id,added_by) DO UPDATE SET quantity = LEAST(50, ${mode === 'add' ? 'cart_items.quantity + excluded.quantity' : 'excluded.quantity'})`,
    [userId, dish.dish_id, quantity, addedBy]);
  return viewCart(userId);
}

export async function clearCart(userId: string) {
  await db.q('DELETE FROM cart_items WHERE user_id=$1', [userId]);
  await db.q(`UPDATE carts SET restaurant_id=NULL, extra_allergens='[]', extra_diet=NULL, share_code=NULL WHERE user_id=$1`, [userId]);
  return viewCart(userId);
}

export const cartHash = (cart: Cart) => createHash('sha256').update(JSON.stringify([
  cart.restaurant?.restaurant_id, cart.items.map((i) => [i.dish_id, i.quantity, i.unit_price, i.added_by]), cart.total, cart.profile.address,
])).digest('hex');

/** Throws unless this exact cart could legally be ordered right now. Used by preview AND place. */
export async function assertOrderable(userId: string): Promise<Cart> {
  const cart = await viewCart(userId);
  if (!cart.items.length || !cart.restaurant) throw new AppError('BAD_INPUT', 'Your cart is empty.');
  if (!cart.restaurant.open_now) throw new AppError('CLOSED', `${cart.restaurant.name} is closed and cannot take orders.`);
  const unsafe = cart.warnings.find((w) => w.includes('breaks your rules'));
  if (unsafe) throw new AppError('BLOCKED', unsafe);
  const [r] = await db.q('SELECT city FROM restaurants WHERE id=$1', [cart.restaurant.restaurant_id]);
  if (r!.city !== cart.profile.city) throw new AppError('BLOCKED', 'This restaurant does not deliver to your city. Clear the cart.');
  return cart;
}

export async function preview(userId: string, opts: { max_total?: number } = {}) {
  const cart = await assertOrderable(userId);
  if (opts.max_total && cart.total > opts.max_total)
    throw new AppError('BLOCKED', `The cart is ₹${cart.total}, above the ₹${opts.max_total} limit you gave. No confirmation id was issued.`);
  const id = `conf_${randomBytes(18).toString('base64url')}`;
  const expires = new Date(Date.now() + config.confirmationTtlSeconds * 1000).toISOString();
  await db.q('DELETE FROM confirmations WHERE user_id=$1 AND used_at IS NULL', [userId]);
  await db.q('INSERT INTO confirmations (id,user_id,cart_hash,total,expires_at) VALUES ($1,$2,$3,$4,$5)', [id, userId, cartHash(cart), cart.total, expires]);
  return { confirmation_id: id, expires_at: expires, requires_high_value_confirmation: cart.total > config.highValueLimit, cart };
}

export async function shareCart(userId: string) {
  const m = await meta(userId);
  const code = m.share_code ?? randomBytes(9).toString('base64url');
  await db.q('UPDATE carts SET share_code=$2 WHERE user_id=$1', [userId, code]);
  return code;
}
export async function userForShareCode(code: string) {
  const [row] = await db.q('SELECT user_id FROM carts WHERE share_code=$1', [code]);
  if (!row) throw new AppError('NOT_FOUND', 'This group order link has ended.');
  return getUser(row.user_id);
}
