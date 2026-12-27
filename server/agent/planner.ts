/** Deterministic planner: runs Genie with no API key and backs it up when the model is unavailable. */
import { findRestaurantByName, categoryOf, getDish } from '../domain/catalog.ts';
import { getUser } from '../domain/users.ts';
import { usuals } from '../domain/orders.ts';
import { DISHES, hasFoodSignal, type Parsed } from './parse.ts';
import { previewAndAsk, stripCode, type Suggestion, type Turn } from './session.ts';

const limits = (t: Turn) => ({
  ...(t.session.allergens.length ? { exclude_allergens: t.session.allergens } : {}),
  ...(t.session.diet ? { diet: t.session.diet } : {}),
});

async function searchDishes(t: Turn, args: Record<string, unknown>): Promise<{ dishes: any[]; excluded: { count: number; reasons: string[] } }> {
  const res = await t.call('search_restaurants', { ...limits(t), ...(t.session.maxEta ? { max_eta_minutes: t.session.maxEta } : {}), limit: 8, ...args });
  if (!res.ok) return { dishes: [], excluded: { count: 0, reasons: [] } };
  return { dishes: res.data.restaurants.flatMap((r: any) => r.dishes), excluded: res.data.excluded_for_safety };
}

const describe = (reasons: string[]) => reasons.map((r) => r.replace('allergen:', '').replace('diet:', '').replace('_', ' ')).join(', ');

function offer(t: Turn, lead: string, dishes: any[], qty: number) {
  const seen = new Set<string>();
  const picks: Suggestion[] = dishes.filter((d) => !seen.has(d.name) && seen.add(d.name)).slice(0, 3);
  t.session.suggestions = picks;
  t.session.suggestedQty = qty;
  if (!picks.length) return t.say(`${lead} I could not find a safe alternative right now. Want to try a different dish or cuisine?`);
  t.say(`${lead}\n\nThese are safe for you:\n${picks.map((d, i) => `${i + 1}. ${d.name}, ${d.restaurant_name} (₹${d.price})`).join('\n')}\n\nWhich one should I add?`);
  t.emit({ type: 'suggestions', items: picks });
}

async function addAndPreview(t: Turn, dishId: string, quantity: number, mode: 'add' | 'set' = 'set') {
  const res = await t.call('add_to_cart', { dish_id: dishId, quantity, mode, replace_cart: true, ...limits(t) });
  if (!res.ok) return t.say(stripCode(res.error));
  t.session.suggestions = [];
  await previewAndAsk(t);
}

export async function newRequest(t: Turn, p: Parsed): Promise<void> {
  const s = t.session;
  // Ask, don't act: with nothing to search on, never touch the cart.
  if (!hasFoodSignal(p)) return t.say('I did not catch a dish or a change there, so your cart is as it was. You can say "make it two", "swap it for something milder", or name a dish.');
  const user = await getUser(t.userId);
  const qty = p.quantity ?? 1;
  const perItem = (total: number) => Math.floor(total / qty);
  s.suggestions = [];

  let restaurantId: string | undefined;
  if (p.restaurant) {
    const found = await findRestaurantByName(p.restaurant);
    const here = found.find((r: any) => r.city === user.city);
    if (!here) {
      const why = found.length ? `${p.restaurant} is in ${found[0]!.city} and does not deliver to ${user.city}.` : `I cannot find a restaurant called ${p.restaurant}.`;
      const alt = await searchDishes(t, { category: 'main' });
      return offer(t, why, alt.dishes, qty);
    }
    restaurantId = here.id;
  }

  const base: Record<string, unknown> = {
    ...(restaurantId ? { restaurant_id: restaurantId } : {}),
    ...(p.dishNames.length ? { dish_names: p.dishNames } : {}),
    ...(p.cuisine ? { cuisine: p.cuisine } : {}),
    ...(p.spicier ? { min_spice: 4 } : {}), ...(p.milder ? { max_spice: 2 } : {}),
  };
  if (s.maxTotal) base.max_price = perItem(s.maxTotal);
  const category = p.category ?? (p.dishNames.length || p.cuisine ? undefined : 'main');

  // The profile budget is a soft preference; a limit the user states is hard.
  const attempts = [
    { ...base, category, ...(s.maxTotal ? {} : { max_price: perItem(user.budget) }) },
    { ...base, category },
    ...(p.category && !p.meal ? [] : [base]),
  ];
  let out = { dishes: [] as any[], excluded: { count: 0, reasons: [] as string[] } };
  for (const a of attempts) { out = await searchDishes(t, a); if (out.dishes.length) break; }

  if (out.dishes.length) {
    const best = [...out.dishes].sort((a, b) => Number(b.price * qty <= (s.maxTotal ?? user.budget)) - Number(a.price * qty <= (s.maxTotal ?? user.budget)) || b.rating - a.rating || a.eta_minutes - b.eta_minutes)[0]!;
    const why = [`rated ${best.rating}`, `spice ${best.spice_level}/5`, `about ${best.eta_minutes} min`].join(', ');
    t.say(`I picked ${best.name} from ${best.restaurant_name} (${why}).`);
    return addAndPreview(t, best.dish_id, qty);
  }

  const wanted = p.dishNames.length ? p.foodWords.join(' ') || p.dishNames[0]! : p.cuisine ? `${p.cuisine} food` : p.category ?? 'a dish';
  const unsafe = out.excluded.reasons.length > 0 && (p.dishNames.length || p.cuisine);
  const limitsSaid = [s.maxTotal && `under ₹${s.maxTotal}`, s.maxEta && `within ${s.maxEta} min`, p.spicier && 'spicy'].filter(Boolean).join(', ');

  // Offer the closest safe thing without adding it. Stated limits are kept here.
  if (p.dishNames.length || p.cuisine) {
    const family = p.foodWords.includes('biryani') ? DISHES.filter((d) => d.includes('Biryani'))
      : p.foodWords.includes('rice') ? DISHES.filter((d) => d.includes('Rice'))
      : p.foodWords.some((w) => ['prawn', 'crab', 'curry'].includes(w)) ? ['Chettinad Chicken', 'Rogan Josh', 'Fish Fry', 'Butter Chicken'] : undefined;
    const price = s.maxTotal ? { max_price: perItem(s.maxTotal) } : {};
    let alt = await searchDishes(t, { category: p.category ?? 'main', ...(family ? { dish_names: family } : {}), ...price });
    if (!alt.dishes.length) alt = await searchDishes(t, { category: 'main', ...price });
    const lead = unsafe ? `I won't add ${wanted}: it conflicts with your rules (${describe(out.excluded.reasons)}).`
      : `No open restaurant in ${user.city} has ${wanted}${limitsSaid ? ` ${limitsSaid}` : ''} that is safe for you right now.`;
    return offer(t, lead, alt.dishes, qty);
  }
  // Only the price is in the way: show what it would cost, and let the user decide.
  if (s.maxTotal) {
    const { max_price: _, ...rest } = base;
    const near = await searchDishes(t, { ...rest, category, sort: 'price' });
    if (near.dishes.length) {
      const limit = s.maxTotal;
      s.maxTotal = undefined;
      return offer(t, `Nothing safe in ${user.city} fits ${limitsSaid}. I have not added anything. The closest options cost more than ₹${limit}.`, near.dishes, qty);
    }
  }
  t.say(`I could not find ${wanted} that is safe for you${limitsSaid ? ` and ${limitsSaid}` : ''} in ${user.city} right now. I have not added anything. Which should I relax: price, delivery time or the kind of food?`);
}

/** Returns true if the message was an edit, a follow-up or an order command. */
export async function followUp(t: Turn, p: Parsed): Promise<boolean> {
  const s = t.session;
  const text = p.text;

  if (s.overLimit && (p.yes || /raise|that'?s (fine|ok)|go over|no problem/.test(text))) {
    const { dish_id, quantity } = s.overLimit;
    s.overLimit = undefined; s.maxTotal = undefined;
    await addAndPreview(t, dish_id, quantity);
    return true;
  }
  s.overLimit = undefined;

  if (s.suggestions.length) {
    const ordinal = text.match(/^(?:the )?(1|2|3|first|second|third|pehla|doosra|teesra)\b/)?.[1];
    const index = ordinal ? { 1: 0, 2: 1, 3: 2, first: 0, second: 1, third: 2, pehla: 0, doosra: 1, teesra: 2 }[ordinal as '1'] : undefined;
    const pick = index !== undefined ? s.suggestions[index] : s.suggestions.find((x) => text.includes(x.name.toLowerCase())) ?? (p.yes ? s.suggestions[0] : undefined);
    if (pick) { await addAndPreview(t, pick.dish_id, p.quantity ?? s.suggestedQty); return true; }
  }

  if (/\btrack\b|where('?s| is) (my )?(order|food)|order status|kahan hai/.test(text)) {
    const res = await t.call('track_order');
    if (res.ok) { t.emit({ type: 'order', order: res.data }); t.say(`${res.data.order_id} from ${res.data.restaurant_name} is ${res.data.status.replace(/_/g, ' ').toLowerCase()}.`); }
    else t.say(stripCode(res.error));
    return true;
  }
  if (/cancel (my |the |that )?order|order cancel/.test(text)) {
    const last = await t.call('track_order');
    if (!last.ok) { t.say(stripCode(last.error)); return true; }
    const res = await t.call('cancel_order', { order_id: last.data.order_id });
    if (res.ok) t.emit({ type: 'order', order: res.data });
    t.say(res.ok ? `Cancelled ${res.data.order_id}.` : stripCode(res.error));
    return true;
  }
  if (/\b(my )?usual\b|same as (last|before)|order again|wahi wala/.test(text)) {
    const past = await usuals(t.userId);
    if (!past.length) { t.say('You have no past orders yet, so there is no usual. What are you in the mood for?'); return true; }
    const place = text.match(/usual (?:from|at) (.+?)[?.! ]*$/)?.[1]?.replace(/'s\b/g, '').trim();
    if (place && !past.some((x) => x.restaurant_name.toLowerCase().includes(place))) {
      const prices = new Map<string, number>();
      for (const x of past.slice(0, 3)) prices.set(x.dish_id, (await getDish(await getUser(t.userId), x.dish_id)).dish.price);
      offer(t, `You have no past order from ${place}, so I have not added anything.`, past.map((x) => ({ ...x, price: prices.get(x.dish_id) })).slice(0, 3), p.quantity ?? 1);
      return true;
    }
    if (place) past.splice(0, past.length, ...past.filter((x) => x.restaurant_name.toLowerCase().includes(place)));
    t.say(`Your usual: ${past[0]!.name} from ${past[0]!.restaurant_name}.`);
    await addAndPreview(t, past[0]!.dish_id, p.quantity ?? 1);
    return true;
  }

  const view = await t.mcp.callTool({ name: 'view_cart', arguments: {} });
  const cart = view.structuredContent as any;
  const edit = /\b(make (it|that|them)|change (it|that)|swap|replace|instead|remove|delete|drop|hata|add more|one more|ek aur)\b|kar do$/.test(text);
  if (!cart.items.length) {
    if (edit && !p.dishNames.length) { t.say('Your cart is empty, so there is nothing to change yet. Which dish would you like?'); return true; }
    return false;
  }
  if (/(clear|empty) (the |my )?cart|start over|sab hata/.test(text)) {
    for (const i of cart.items) await t.call('add_to_cart', { dish_id: i.dish_id, quantity: 0, mode: 'set' });
    Object.assign(s, { pending: undefined, maxTotal: undefined, maxEta: undefined, allergens: [], diet: undefined });
    t.say('Cart cleared. What would you like instead?');
    return true;
  }
  if (/\b(show|view|what'?s in)\b.*\bcart\b/.test(text)) { await previewAndAsk(t); return true; }

  const last = cart.items.at(-1);
  const named = cart.items.find((i: any) => p.foodWords.some((w) => i.name.toLowerCase().includes(w)));

  if (/\b(swap|replace|change)\b.*\b(for|with|to)\b|instead|something else/.test(text) && !/(make|change) (it|that) (to )?(\d|two|three|four)/.test(text)) {
    const targetWords = p.foodWords.filter((w) => cart.items.some((i: any) => i.name.toLowerCase().includes(w)));
    const old = cart.items.find((i: any) => targetWords.some((w) => i.name.toLowerCase().includes(w))) ?? last;
    const res = await t.call('get_menu', { restaurant_id: cart.restaurant.restaurant_id, ...(s.allergens.length ? { exclude_allergens: s.allergens } : {}) });
    if (!res.ok) { t.say(stripCode(res.error)); return true; }
    const newWords = p.foodWords.filter((w) => !old.name.toLowerCase().includes(w));
    const options = res.data.dishes.filter((d: any) => d.name.replace(/ \(.*\)$/, '') !== old.name.replace(/ \(.*\)$/, '') &&
      (!p.milder || d.spice_level < old.spice_level) && (!p.spicier || d.spice_level > old.spice_level) && (!p.cheaper || d.price < old.unit_price) &&
      (!newWords.length || newWords.some((w) => d.name.toLowerCase().includes(w))) && (newWords.length || d.category === categoryOf(old.name) || d.category === 'light' && categoryOf(old.name) === 'main') &&
      (!s.maxTotal || cart.total - old.line_total + d.price * old.quantity <= s.maxTotal))
      .sort((a: any, b: any) => Math.abs(a.price - old.unit_price) - Math.abs(b.price - old.unit_price) || b.rating - a.rating);
    if (!options.length) { t.say(`${cart.restaurant.name} has no safe swap for ${old.name} that fits. I left your cart as it was.`); return true; }
    const next = options[0];
    await t.call('add_to_cart', { dish_id: old.dish_id, quantity: 0, mode: 'set' });
    t.say(`Swapped ${old.name} (spice ${old.spice_level}/5) for ${next.name} (spice ${next.spice_level}/5).`);
    await addAndPreview(t, next.dish_id, old.quantity);
    return true;
  }
  if (/\b(remove|delete|drop|hata)/.test(text)) {
    const item = named ?? last;
    const res = await t.call('add_to_cart', { dish_id: item.dish_id, quantity: 0, mode: 'set' });
    t.say(`Removed ${item.name}.`);
    s.pending = undefined;
    if (res.ok && res.data.items.length) await previewAndAsk(t);
    else t.say(' Your cart is empty now.');
    return true;
  }
  const more = /\b(add more|one more|ek aur)\b/.test(text);
  if (more || (p.quantity && /make (it|that|them)|change (it|that)|kar do|karo|plates?$/.test(text))) {
    const item = named ?? last;
    const quantity = more ? item.quantity + 1 : p.quantity!;
    const total = cart.total - item.line_total + item.unit_price * quantity;
    if (s.maxTotal && total > s.maxTotal) {
      s.overLimit = { dish_id: item.dish_id, quantity }; 
      t.say(`${quantity} × ${item.name} would bring the total to ₹${total}, above the ₹${s.maxTotal} you set. Should I go over it?`);
      return true;
    }
    await addAndPreview(t, item.dish_id, quantity);
    return true;
  }
  if (/^(also |and )?add\b|\balso\b|saath mein/.test(text) && (p.dishNames.length || p.category)) {
    const found = await searchDishes(t, { restaurant_id: cart.restaurant.restaurant_id, ...(p.dishNames.length ? { dish_names: p.dishNames } : {}), ...(p.category ? { category: p.category } : {}) });
    if (!found.dishes.length) { t.say(`${cart.restaurant.name} has nothing like that which is safe for you. Your cart is unchanged.`); return true; }
    await addAndPreview(t, found.dishes[0].dish_id, p.quantity ?? 1, 'add');
    return true;
  }
  return false;
}
