import { CITIES } from '../config.ts';
import { usuals } from './orders.ts';
import type { User } from './users.ts';

export interface Idea { label: string; send: string }
interface Weather { temp: number; rain: number }
const cache = new Map<string, { at: number; value: Weather | null }>();

/** Open-Meteo needs no key. Only the city centre is sent, never the user's address. */
async function weather(city: string): Promise<Weather | null> {
  const hit = cache.get(city);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.value;
  let value: Weather | null = null;
  try {
    const { lat, lng } = CITIES[city]!;
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation`, { signal: AbortSignal.timeout(2500) });
    const c = ((await res.json()) as any).current;
    if (res.ok && typeof c?.temperature_2m === 'number') value = { temp: c.temperature_2m, rain: c.precipitation ?? 0 };
  } catch { /* suggestions are optional: fall back to time of day */ }
  cache.set(city, { at: Date.now(), value });
  return value;
}

export async function suggestions(user: User, now = new Date()): Promise<Idea[]> {
  const ideas: Idea[] = [];
  const [usual] = await usuals(user.id);
  if (usual) ideas.push({ label: `Your usual from ${usual.restaurant_name}?`, send: `my usual from ${usual.restaurant_name}` });
  const w = await weather(user.city);
  if (w && w.rain > 0) ideas.push({ label: `Raining in ${user.city}: something spicy?`, send: 'something spicy under 350' });
  else if (w && w.temp >= 30) ideas.push({ label: `${Math.round(w.temp)}°C in ${user.city}: something light?`, send: 'something light under 350' });
  else if (w && w.temp <= 20) ideas.push({ label: `${Math.round(w.temp)}°C in ${user.city}: something spicy?`, send: 'something spicy under 350' });
  const h = new Date(now.getTime() + 5.5 * 3600_000).getUTCHours();
  const meal = h < 11 ? 'a light breakfast under 200' : h < 16 ? 'lunch under 350 in 40 minutes' : h < 19 ? 'a snack under 200' : h < 23 ? 'dinner under 400' : 'a late-night dessert';
  ideas.push({ label: meal, send: meal }, { label: 'kuch teekha khana, 300 ke andar', send: 'kuch teekha khana, 300 ke andar' });
  return ideas;
}
