import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { chat } from './agent/genie.ts';
import { resetSession } from './agent/session.ts';
import { config, CITIES } from './config.ts';
import { db } from './db.ts';
import { addToCart, clearCart, preview, shareCart, userForShareCode, viewCart } from './domain/cart.ts';
import { menu, search } from './domain/catalog.ts';
import { AppError } from './domain/errors.ts';
import { cancelOrder, getOrder, listOrders, orderEvents, placeOrder, tick, usuals } from './domain/orders.ts';
import { ALLERGENS, DIETS, normalizeAllergens, violations } from './domain/safety.ts';
import { suggestions } from './domain/suggest.ts';
import { createUser, issueToken, login, revokeToken, updateProfile, userForToken, type User } from './domain/users.ts';
import { createMcpServer } from './mcp/server.ts';

type Authed = Request & { user: User };
const bearer = (req: Request) => req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
const cookie = (req: Request) => req.headers.cookie?.match(/(?:^|;\s*)tg=([^;]+)/)?.[1];
const h = (fn: (req: any, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).then((out) => { if (!res.headersSent) res.json(out ?? { ok: true }); }).catch(next);
};

function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = (req as Authed).user?.id ?? req.ip ?? '';
    let e = hits.get(key);
    if (!e || e.reset < now) hits.set(key, (e = { n: 0, reset: now + windowMs }));
    if (++e.n > max) return void res.status(429).json({ error: 'Too many requests. Wait a minute and try again.' });
    next();
  };
}

const auth = (req: Request, res: Response, next: NextFunction) => {
  const token = bearer(req) ?? cookie(req);
  (token ? userForToken(token) : Promise.resolve(null)).then((user) => {
    if (!user) return void res.status(401).json({ error: 'Log in to continue.' });
    (req as Authed).user = user;
    next();
  }).catch(next);
};

function sse(res: Response) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  return (data: unknown) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(data)}\n\n`); };
}

async function startSession(res: Response, user: User) {
  const token = await issueToken(user.id, 'session', 7);
  res.cookie('tg', token, { httpOnly: true, sameSite: 'strict', secure: config.isProd, maxAge: 7 * 86400_000 });
  return { user };
}

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => { res.set({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' }); next(); });
  app.use(express.json({ limit: '100kb' }));
  app.get('/healthz', h(async () => { return { ok: true, model: config.llm.apiKey ? config.llm.model : 'rules' }; }));

  // ---------- MCP: stateless Streamable HTTP, bearer token per user ----------
  app.post('/mcp', async (req, res, next) => {
    try {
      const token = bearer(req);
      const user = token ? await userForToken(token) : null;
      if (!user) return void res.set('WWW-Authenticate', 'Bearer').status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Missing or invalid bearer token' }, id: null });
      const server = createMcpServer(user.id);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { void transport.close(); void server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) { next(e); }
  });
  app.all('/mcp', (_req, res) => void res.set('Allow', 'POST').status(405).end());

  // ---------- Auth ----------
  const authLimit = limiter(30, 60_000);
  app.post('/api/eval/token', limiter(600, 60_000), h(async (req) => {
    const { diet, allergens = [], city, budget = 500 } = req.body ?? {};
    if (!diet || !city) throw new AppError('BAD_INPUT', 'diet and city are required');
    const user = await createUser({ diet, allergens, city, budget, name: 'Eval user' });
    return { token: await issueToken(user.id, 'mcp', 7) };
  }));
  app.post('/api/auth/signup', authLimit, h(async (req, res) => {
    const { email, password, ...profile } = req.body ?? {};
    return startSession(res, await createUser(profile, { email: String(email ?? ''), password: String(password ?? '') }));
  }));
  app.post('/api/auth/login', authLimit, h(async (req, res) => startSession(res, await login(req.body?.email, req.body?.password))));
  app.post('/api/auth/logout', h(async (req, res) => { const t = cookie(req); if (t) await revokeToken(t); res.clearCookie('tg'); }));
  app.get('/api/meta', h(async () => ({ cities: Object.keys(CITIES), diets: DIETS, allergens: ALLERGENS })));

  // ---------- Group orders (public, by unguessable link) ----------
  app.get('/api/group/:code', h(async (req) => {
    const host = await userForShareCode(req.params.code);
    const cart = await viewCart(host.id);
    if (!cart.restaurant) throw new AppError('NOT_FOUND', 'The host has no cart open.');
    const guest = { diet: (DIETS as string[]).includes(String(req.query.diet)) ? (req.query.diet as User['diet']) : 'nonveg' as const, allergens: normalizeAllergens(String(req.query.allergens ?? '').split(',')) };
    const m = await menu(host, cart.restaurant.restaurant_id);
    return {
      host: host.name, restaurant: cart.restaurant.name,
      dishes: m.dishes.filter((d) => !violations(d, guest).length),
      items: cart.items.map((i) => ({ name: i.name, quantity: i.quantity, added_by: i.added_by || host.name, line_total: i.line_total })), total: cart.total,
    };
  }));
  app.post('/api/group/:code/items', limiter(60, 60_000), h(async (req) => {
    const host = await userForShareCode(req.params.code);
    const { guest_name, dish_id, quantity = 1, diet, allergens } = req.body ?? {};
    const name = String(guest_name ?? '').trim().slice(0, 30);
    if (!name) throw new AppError('BAD_INPUT', 'Add your name first.');
    if (!(Number.isInteger(quantity) && quantity >= 1 && quantity <= 10)) throw new AppError('BAD_INPUT', 'quantity must be 1 to 10');
    const cart = await addToCart(host.id, { dish_id: String(dish_id), quantity, added_by: name, guest: { diet: (DIETS as string[]).includes(diet) ? diet : undefined, allergens: Array.isArray(allergens) ? allergens.map(String) : [] } });
    return { total: cart.total };
  }));

  // ---------- Commerce API (authenticated) ----------
  const api = express.Router();
  api.use(auth);
  api.get('/me', h(async (req: Authed) => ({ user: req.user, usuals: await usuals(req.user.id) })));
  api.patch('/me', h(async (req: Authed) => { resetSession(req.user.id); return { user: await updateProfile(req.user.id, req.body ?? {}) }; }));
  api.get('/suggestions', h(async (req: Authed) => ({ ideas: await suggestions(req.user) })));
  api.post('/me/mcp-token', h(async (req: Authed) => ({ token: await issueToken(req.user.id, 'mcp', 30) })));
  api.get('/restaurants', h(async (req: Authed) => {
    const q = req.query as Record<string, string>;
    const n = (v?: string) => (v ? Number(v) || undefined : undefined);
    return search(req.user, { query: q.q, cuisine: q.cuisine, veg_only: q.veg === 'true', max_price: n(q.max_price), min_rating: n(q.min_rating), max_eta_minutes: n(q.max_eta), limit: n(q.limit) ?? 20 });
  }));
  api.get('/restaurants/:id/menu', h(async (req: Authed) => menu(req.user, String(req.params.id))));
  api.get('/cart', h(async (req: Authed) => viewCart(req.user.id)));
  api.post('/cart/items', h(async (req: Authed) => {
    const { dish_id, quantity, mode, replace_cart } = req.body ?? {};
    return addToCart(req.user.id, { dish_id: String(dish_id), quantity, mode, replace_cart });
  }));
  api.delete('/cart', h(async (req: Authed) => clearCart(req.user.id)));
  api.post('/cart/share', h(async (req: Authed) => ({ code: await shareCart(req.user.id) })));
  api.post('/orders/preview', h(async (req: Authed) => preview(req.user.id)));
  api.post('/orders', h(async (req: Authed) => placeOrder(req.user.id, req.body?.confirmation_id, req.body?.confirm_high_value_total)));
  api.get('/orders', h(async (req: Authed) => { await tick(); return { orders: await listOrders(req.user.id) }; }));
  api.get('/orders/stream', (req: any, res) => {
    const send = sse(res);
    const listener = (e: { userId: string; order: unknown }) => { if (e.userId === req.user.id) send({ type: 'status', order: e.order }); };
    orderEvents.on('status', listener);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    res.on('close', () => { clearInterval(ping); orderEvents.off('status', listener); });
  });
  api.get('/orders/:id', h(async (req: Authed) => getOrder(req.user.id, String(req.params.id))));
  api.post('/orders/:id/cancel', h(async (req: Authed) => cancelOrder(req.user.id, String(req.params.id))));
  api.post('/chat', limiter(40, 60_000), async (req: any, res) => {
    const message = String(req.body?.message ?? '').trim();
    if (!message) return void res.status(400).json({ error: 'Type a message.' });
    const send = sse(res);
    try { await chat(req.user.id, message, send); }
    catch (e) { console.error(e); send({ type: 'error', message: 'Something went wrong. Your cart is safe; try again.' }); }
    res.end();
  });
  api.delete('/chat', h(async (req: Authed) => { resetSession(req.user.id); }));
  app.use('/api', api);

  const dist = fileURLToPath(new URL('../web/dist', import.meta.url));
  if (existsSync(dist)) {
    app.use(express.static(dist));
    app.get(/^(?!\/(api|mcp)).*/, (_req, res) => res.sendFile('index.html', { root: dist }));
  }
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) return void res.status(err.status).json({ error: err.message, code: err.code });
    if (err?.type === 'entity.parse.failed') return void res.status(400).json({ error: 'Invalid JSON.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on our side.' });
  });
  return app;
}
