import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { CITIES } from '../config.ts';
import { db } from '../db.ts';
import { AppError } from './errors.ts';
import { DIETS, normalizeAllergens, type Diet } from './safety.ts';

const scryptAsync = promisify(scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export interface User { id: string; email: string | null; name: string; diet: Diet; allergens: string[]; city: string; address: string; lat: number; lng: number; budget: number }
export interface ProfileInput { name?: string; diet?: string; allergens?: string[]; city?: string; address?: string; budget?: number; lat?: number; lng?: number }
const COLS = 'id,email,name,diet,allergens,city,address,lat,lng,budget';

export function canonicalCity(c: string): string {
  const k = c.trim().toLowerCase();
  const alias: Record<string, string> = { bangalore: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', madras: 'Chennai', poona: 'Pune' };
  const hit = alias[k] ?? Object.keys(CITIES).find((n) => n.toLowerCase() === k);
  if (!hit) throw new AppError('BAD_INPUT', `We deliver in ${Object.keys(CITIES).join(', ')}.`);
  return hit;
}

function clean(p: ProfileInput, base: Omit<User, 'id' | 'email'>): Omit<User, 'id' | 'email'> {
  const diet = (p.diet ?? base.diet) as Diet;
  if (!DIETS.includes(diet)) throw new AppError('BAD_INPUT', `diet must be one of ${DIETS.join(', ')}`);
  const city = p.city ? canonicalCity(p.city) : base.city;
  const moved = city !== base.city;
  const budget = Math.round(Number(p.budget ?? base.budget));
  if (!(budget > 0 && budget <= 100_000)) throw new AppError('BAD_INPUT', 'budget must be a positive number of rupees');
  if (p.allergens !== undefined && (!Array.isArray(p.allergens) || p.allergens.some((a) => typeof a !== 'string')))
    throw new AppError('BAD_INPUT', 'allergens must be a list of strings');
  return {
    diet, city, budget,
    name: String(p.name ?? base.name).slice(0, 60),
    allergens: p.allergens ? normalizeAllergens(p.allergens) : base.allergens,
    address: String(p.address ?? (moved ? `Central ${city}` : base.address)).slice(0, 200),
    lat: Number.isFinite(p.lat) ? p.lat! : moved ? CITIES[city]!.lat : base.lat,
    lng: Number.isFinite(p.lng) ? p.lng! : moved ? CITIES[city]!.lng : base.lng,
  };
}

async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(pw, salt, 64)).toString('hex')}`;
}

export async function createUser(p: ProfileInput, creds?: { email: string; password: string }): Promise<User> {
  const city = canonicalCity(p.city ?? 'Bengaluru');
  const u = clean({ ...p, city }, { name: 'Guest', diet: 'veg', allergens: [], city, address: `Central ${city}`, ...CITIES[city]!, budget: 500 });
  let email: string | null = null, hash: string | null = null;
  if (creds) {
    email = creds.email.trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) throw new AppError('BAD_INPUT', 'Enter a valid email address.');
    if (creds.password.length < 8) throw new AppError('BAD_INPUT', 'Use a password of at least 8 characters.');
    if ((await db.q('SELECT 1 FROM users WHERE email=$1', [email])).length) throw new AppError('CONFLICT', 'That email already has an account. Log in instead.');
    hash = await hashPassword(creds.password);
  }
  const id = randomUUID();
  await db.q(`INSERT INTO users (id,email,password_hash,name,diet,allergens,city,address,lat,lng,budget) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [id, email, hash, u.name, u.diet, JSON.stringify(u.allergens), u.city, u.address, u.lat, u.lng, u.budget]);
  return { id, email, ...u };
}

export async function login(email: string, password: string): Promise<User> {
  const [row] = await db.q(`SELECT ${COLS}, password_hash FROM users WHERE email=$1`, [String(email).trim().toLowerCase()]);
  const [salt, stored] = (row?.password_hash ?? `00:${'00'.repeat(64)}`).split(':');
  const given = await scryptAsync(String(password), Buffer.from(salt, 'hex'), 64);
  if (!timingSafeEqual(given, Buffer.from(stored, 'hex')) || !row) throw new AppError('UNAUTHORIZED', 'Email or password is incorrect.');
  const { password_hash: _, ...user } = row;
  return user as User;
}

export async function getUser(id: string): Promise<User> {
  const [u] = await db.q<User>(`SELECT ${COLS} FROM users WHERE id=$1`, [id]);
  if (!u) throw new AppError('UNAUTHORIZED', 'Unknown user.');
  return u;
}

export async function updateProfile(id: string, p: ProfileInput): Promise<User> {
  const cur = await getUser(id);
  const u = clean(p, cur);
  await db.q(`UPDATE users SET name=$2,diet=$3,allergens=$4,city=$5,address=$6,lat=$7,lng=$8,budget=$9 WHERE id=$1`,
    [id, u.name, u.diet, JSON.stringify(u.allergens), u.city, u.address, u.lat, u.lng, u.budget]);
  return getUser(id);
}

/** Only the SHA-256 of a token is stored. */
export async function issueToken(userId: string, kind: 'session' | 'mcp', days = 30): Promise<string> {
  const token = `tg_${randomBytes(32).toString('base64url')}`;
  await db.q('INSERT INTO tokens (hash,user_id,kind,expires_at) VALUES ($1,$2,$3,$4)',
    [sha(token), userId, kind, new Date(Date.now() + days * 86400_000).toISOString()]);
  return token;
}
export async function userForToken(token: string): Promise<User | null> {
  const [row] = await db.q('SELECT user_id FROM tokens WHERE hash=$1 AND expires_at > now()', [sha(token)]);
  return row ? getUser(row.user_id) : null;
}
export const revokeToken = (token: string) => db.q('DELETE FROM tokens WHERE hash=$1', [sha(token)]);
