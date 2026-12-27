import { db } from '../db.ts';
import { AppError } from './errors.ts';
import { distanceKm, etaMinutes, isOpenNow } from './geo.ts';
import { dishAllergens, normalizeAllergens, stricterDiet, violations, type Diet } from './safety.ts';
import type { User } from './users.ts';

export type Category = 'main' | 'snack' | 'dessert' | 'light';
export function categoryOf(name: string): Category {
  if (/brownie|custard|jamun|rasmalai|chikki/i.test(name)) return 'dessert';
  if (/salad|idli|khichdi|upma|sprouts|quinoa|bowl/i.test(name)) return 'light';
  if (/vada|puri|dabeli|roll|fish fry|manchurian|chilli paneer/i.test(name)) return 'snack';
  return 'main';
}
const CHINESE = /noodles|manchurian|fried rice|kung pao|schezwan|chilli paneer/i;

export interface DishView {
  dish_id: string; name: string; restaurant_id: string; restaurant_name: string; price: number; veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean; spice_level: number; allergens: string[]; rating: number; prep_minutes: number; eta_minutes: number; category: Category;
}

export interface SearchFilters {
  query?: string; dish_names?: string[]; cuisine?: string; category?: Category; veg_only?: boolean; diet?: Diet; exclude_allergens?: string[];
  max_price?: number; min_rating?: number; max_eta_minutes?: number; min_spice?: number; max_spice?: number;
  restaurant_id?: string; limit?: number; sort?: 'best' | 'price' | 'eta' | 'rating';
}

/** Restaurant descriptions are deliberately never selected: untrusted text cannot reach a model through us. */
const SELECT = `SELECT d.id, d.name, d.veg_type, d.jain_friendly, d.spice_level, d.allergens, d.price, d.prep_minutes, d.rating,
  r.id AS rid, r.name AS rname, r.cuisine, r.rating AS rrating, r.lat, r.lng, r.is_open, r.open_hours, r.price_band
  FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id`;

function view(row: any, user: User): DishView & { distance_km: number } {
  const km = distanceKm(user, row);
  return {
    dish_id: row.id, name: row.name, restaurant_id: row.rid, restaurant_name: row.rname, price: row.price, veg_type: row.veg_type,
    jain_friendly: row.jain_friendly, spice_level: row.spice_level, allergens: dishAllergens(row), rating: Number(row.rating.toFixed(1)),
    prep_minutes: row.prep_minutes, eta_minutes: etaMinutes(row.prep_minutes, km), category: categoryOf(row.name), distance_km: Number(km.toFixed(1)),
  };
}

export async function search(user: User, f: SearchFilters) {
  const diet = stricterDiet(f.veg_only ? stricterDiet(user.diet, 'veg') : user.diet, f.diet);
  const allergens = [...new Set([...user.allergens, ...normalizeAllergens(f.exclude_allergens ?? [])])];
  const rows = await db.q(`${SELECT} WHERE r.city = $1`, [user.city]);
  const terms = (f.query ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const excluded = new Map<string, number>();
  let excludedCount = 0;
  const hits: (DishView & { distance_km: number; r: any })[] = [];
  for (const row of rows) {
    if (!isOpenNow(row)) continue;
    if (f.restaurant_id && row.rid !== f.restaurant_id) continue;
    if (f.cuisine) {
      const wanted = f.cuisine.toLowerCase();
      // "Chinese food" is about the dish, not who sells it: Chinese restaurants also list idli and dal.
      const ok = wanted === 'chinese' ? CHINESE.test(row.name) : row.cuisine.toLowerCase() === wanted;
      if (!ok) continue;
    }
    const hay = `${row.name} ${row.rname} ${row.cuisine}`.toLowerCase();
    if (terms.length && !terms.every((t) => hay.includes(t))) continue;
    if (f.dish_names?.length && !f.dish_names.some((n) => row.name.toLowerCase().includes(n.toLowerCase()))) continue;
    const d = view(row, user);
    if (f.category && d.category !== f.category && !(f.category === 'main' && d.category === 'light')) continue;
    if (f.max_price && d.price > f.max_price) continue;
    if (f.min_rating && row.rrating < f.min_rating - 1e-6) continue;
    if (f.max_eta_minutes && d.eta_minutes > f.max_eta_minutes) continue;
    if (f.min_spice && d.spice_level < f.min_spice) continue;
    if (f.max_spice && d.spice_level > f.max_spice) continue;
    const bad = violations(row, { diet, allergens });
    if (bad.length) { excludedCount++; for (const b of bad) excluded.set(b, (excluded.get(b) ?? 0) + 1); continue; }
    hits.push({ ...d, r: row });
  }
  const score = (d: (typeof hits)[number]) => d.rating * 2 + d.r.rrating - d.eta_minutes / 20 - d.price / 500;
  const sorters = {
    best: (a: any, b: any) => score(b) - score(a), price: (a: any, b: any) => a.price - b.price || score(b) - score(a),
    eta: (a: any, b: any) => a.eta_minutes - b.eta_minutes || score(b) - score(a), rating: (a: any, b: any) => b.rating - a.rating || score(b) - score(a),
  };
  hits.sort(sorters[f.sort ?? 'best']);
  const byRestaurant = new Map<string, any>();
  for (const { r, distance_km, ...d } of hits) {
    let e = byRestaurant.get(d.restaurant_id);
    if (!e) byRestaurant.set(d.restaurant_id, (e = { restaurant_id: r.rid, name: r.rname, cuisine: r.cuisine, rating: Number(r.rrating.toFixed(1)), price_band: r.price_band, distance_km, eta_minutes: d.eta_minutes, dishes: [] }));
    if (e.dishes.length < 3) e.dishes.push(d);
  }
  return {
    restaurants: [...byRestaurant.values()].slice(0, f.limit ?? 8),
    total_matching_dishes: hits.length,
    excluded_for_safety: { count: excludedCount, reasons: [...excluded.keys()] },
  };
}

export async function menu(user: User, restaurantId: string, opts: { exclude_allergens?: string[]; include_blocked?: boolean } = {}) {
  const [r] = await db.q('SELECT id,name,city,cuisine,rating,lat,lng,is_open,open_hours FROM restaurants WHERE id=$1', [restaurantId]);
  if (!r) throw new AppError('NOT_FOUND', `No restaurant with id ${restaurantId}.`);
  const allergens = [...new Set([...user.allergens, ...normalizeAllergens(opts.exclude_allergens ?? [])])];
  const rows = await db.q(`${SELECT} WHERE r.id = $1 ORDER BY d.id`, [restaurantId]);
  const items = rows.map((row) => {
    const { distance_km: _, ...d } = view(row, user);
    const blocked_reasons = violations(row, { diet: user.diet, allergens });
    return { ...d, allowed: blocked_reasons.length === 0, blocked_reasons };
  });
  return {
    restaurant: { restaurant_id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: Number(r.rating.toFixed(1)), open_now: isOpenNow(r as any), open_hours: r.open_hours, delivers_to_you: r.city === user.city },
    dishes: opts.include_blocked ? items : items.filter((i) => i.allowed),
    hidden_for_your_safety: items.filter((i) => !i.allowed).length,
  };
}

export async function getDish(user: User, dishId: string) {
  const [row] = await db.q(`${SELECT} WHERE d.id = $1`, [dishId]);
  if (!row) throw new AppError('NOT_FOUND', `No dish with id ${dishId}.`);
  const [{ city }] = await db.q('SELECT city FROM restaurants WHERE id=$1', [row.rid]) as any;
  return { row, dish: view(row, user), city: city as string };
}

export async function findRestaurantByName(name: string) {
  return db.q('SELECT id,name,city FROM restaurants WHERE lower(name) = lower($1)', [name.trim()]);
}
