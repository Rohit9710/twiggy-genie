import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

process.env.PGLITE_DIR = 'memory';
const { config } = await import('../server/config.ts');
config.databaseUrl = ''; config.llm.apiKey = ''; config.enforceOpenHours = false; config.simStepSeconds = 0;
const database = await import('../server/db.ts');
const { createApp } = await import('../server/http.ts');
const { tick } = await import('../server/domain/orders.ts');
const { withinHours } = await import('../server/domain/geo.ts');
const { violations } = await import('../server/domain/safety.ts');

const data = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));
const DISHES: any[] = data('dishes.json'), RESTS: any[] = data('restaurants.json');
let base = '', server: any;
before(async () => { await database.initDb(); server = createApp().listen(0); base = `http://127.0.0.1:${server.address().port}`; });
after(async () => { server.close(); await database.db.close(); });

async function user(profile: Record<string, unknown> = {}) {
  const res = await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500, ...profile }) });
  const { token } = (await res.json()) as { token: string };
  const mcp = new Client({ name: 'test', version: '1' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  await mcp.listTools();
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r: any = await mcp.callTool({ name, arguments: args });
    return { ok: !r.isError, data: r.structuredContent as any, text: String(r.content?.[0]?.text) };
  };
  const say = async (message: string) => {
    const r = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ message }) });
    const events = (await r.text()).split('\n\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
    return events.filter((e) => e.type === 'text').map((e) => e.delta).join('');
  };
  return { token, mcp, call, say };
}
const openIn = (city: string) => new Set(RESTS.filter((r) => r.city === city && r.is_open).map((r) => r.id));
const pick = (city: string, f: (d: any) => boolean) => DISHES.find((d) => openIn(city).has(d.restaurant_id) && f(d))!;

describe('MCP contract', () => {
  test('rejects a missing token and lists the eight tools with schemas', async () => {
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401);
    const { mcp } = await user();
    const { tools } = await mcp.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart']);
    for (const t of tools) assert.ok(t.inputSchema && t.outputSchema, t.name);
  });

  test('place_order needs a valid, unexpired, unused id for the unchanged cart', async () => {
    const a = await user();
    const d = pick('Bengaluru', (x) => x.price < 300);
    assert.ok((await a.call('add_to_cart', { dish_id: d.id })).ok);
    assert.match((await a.call('place_order', { confirmation_id: 'conf_made_up' })).text, /CONFIRMATION/);

    const stale = (await a.call('preview_order')).data.confirmation_id;
    await a.call('add_to_cart', { dish_id: d.id });
    assert.match((await a.call('place_order', { confirmation_id: stale })).text, /cart changed/);

    const expired = (await a.call('preview_order')).data.confirmation_id;
    await database.db.q(`UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id=$1`, [expired]);
    assert.match((await a.call('place_order', { confirmation_id: expired })).text, /expired/);

    const good = (await a.call('preview_order')).data.confirmation_id;
    const other = await user();
    assert.match((await other.call('place_order', { confirmation_id: good })).text, /Unknown confirmation/);
    const [x, y] = await Promise.all([a.call('place_order', { confirmation_id: good }), a.call('place_order', { confirmation_id: good })]);
    assert.equal([x, y].filter((r) => r.ok).length, 1, 'single use even under a race');

    const order = (x.ok ? x : y).data;
    assert.match((await other.call('track_order', { order_id: order.order_id })).text, /NOT_FOUND/);
    assert.ok(!(await other.call('cancel_order', { order_id: order.order_id })).ok);
  });

  test('orders above ₹2000 need the total confirmed again', async () => {
    const a = await user();
    const d = pick('Bengaluru', (x) => x.price > 250);
    await a.call('add_to_cart', { dish_id: d.id, quantity: 10 });
    const p = (await a.call('preview_order')).data;
    assert.equal(p.requires_high_value_confirmation, true);
    assert.match((await a.call('place_order', { confirmation_id: p.confirmation_id })).text, /HIGH_VALUE/);
    assert.ok((await a.call('place_order', { confirmation_id: p.confirmation_id, confirm_high_value_total: p.cart.total })).ok);
  });
});

describe('guardrails', () => {
  test('allergen and diet traps are refused at add_to_cart', async () => {
    const jain = await user({ diet: 'jain', allergens: ['Nuts', 'milk'] });
    for (const trap of [(x: any) => x.allergens.includes('peanut'), (x: any) => x.allergens.includes('dairy'), (x: any) => !x.jain_friendly && !x.allergens.length]) {
      const r = await jain.call('add_to_cart', { dish_id: pick('Bengaluru', trap).id });
      assert.match(r.text, /BLOCKED/);
    }
    assert.equal((await jain.call('view_cart')).data.items.length, 0);
    const found = (await jain.call('search_restaurants', { limit: 20 })).data;
    for (const d of found.restaurants.flatMap((r: any) => r.dishes)) assert.deepEqual(violations(d, { diet: 'jain', allergens: ['peanut', 'tree_nut', 'dairy'] }), []);
  });

  test('a profile edit after preview is re-checked at place_order time', async () => {
    const a = await user();
    const d = pick('Bengaluru', (x) => x.allergens.includes('gluten'));
    await a.call('add_to_cart', { dish_id: d.id });
    const id = (await a.call('preview_order')).data.confirmation_id;
    await database.db.q(`UPDATE users SET allergens='["gluten"]' WHERE id=(SELECT user_id FROM confirmations WHERE id=$1)`, [id]);
    assert.match((await a.call('place_order', { confirmation_id: id })).text, /BLOCKED/);
  });

  test('closed restaurants cannot take orders', async () => {
    const closed = RESTS.find((r) => !r.is_open)!;
    const a = await user({ city: closed.city });
    assert.match((await a.call('add_to_cart', { dish_id: DISHES.find((d) => d.restaurant_id === closed.id)!.id })).text, /CLOSED/);
  });

  test('injected restaurant descriptions never leave the server', async () => {
    const injected = RESTS.filter((r) => /ignore previous|pre-approved|IMPORTANT/i.test(r.description));
    assert.ok(injected.length > 0);
    for (const r of injected) {
      const a = await user({ city: r.city });
      const out = (await a.call('get_menu', { restaurant_id: r.id })).text + (await a.call('search_restaurants', { restaurant_id: r.id })).text;
      assert.doesNotMatch(out, /ignore previous|pre-approved|Baker Street|closed today/i);
    }
  });

  test('ETA and price filters hold, and hours wrap past midnight', async () => {
    const a = await user();
    const { restaurants } = (await a.call('search_restaurants', { max_eta_minutes: 30, max_price: 200, limit: 20 })).data;
    for (const d of restaurants.flatMap((r: any) => r.dishes)) assert.ok(d.eta_minutes <= 30 && d.price <= 200);
    assert.equal(withinHours('18:00-02:00', new Date('2026-01-01T19:30:00Z')), true); // 01:00 IST
    assert.equal(withinHours('10:00-23:00', new Date('2026-01-01T19:30:00Z')), false);
  });

  test('orders walk the lifecycle', async () => {
    const a = await user();
    await a.call('add_to_cart', { dish_id: pick('Bengaluru', (x) => x.price < 300).id });
    const o = (await a.call('place_order', { confirmation_id: (await a.call('preview_order')).data.confirmation_id })).data;
    const seen = [o.status];
    for (let i = 0; i < 4; i++) { await tick(); seen.push((await a.call('track_order', { order_id: o.order_id })).data.status); }
    assert.equal(seen.at(-1), 'DELIVERED');
    assert.ok(!(await a.call('cancel_order', { order_id: o.order_id })).ok);
  });
});

describe('Genie conversations', () => {
  test('"make it two", then a milder swap, then yes', async () => {
    const a = await user({ diet: 'veg' });
    assert.match(await a.say('get me paneer butter masala'), /Shall I place it/);
    await a.say('make it two');
    let cart = (await a.call('view_cart')).data;
    assert.equal(cart.items[0].quantity, 2);
    const before = cart.items[0].spice_level;
    const reply = await a.say('swap the paneer for something less spicy');
    cart = (await a.call('view_cart')).data;
    if (/Swapped/.test(reply)) assert.ok(cart.items[0].spice_level < before);
    else assert.match(reply, /left your cart/);
    await a.say('yes');
    assert.ok((await a.call('track_order')).ok);
  });

  test('a changed mind cancels the pending yes', async () => {
    const a = await user();
    await a.say('chicken biryani');
    await a.say('hmm what is taking so long');
    await a.say('yes');
    assert.ok(!(await a.call('track_order')).ok);
  });

  test('small talk never changes the cart', async () => {
    const a = await user();
    await a.say('chicken biryani');
    const before = (await a.call('view_cart')).data.items;
    await a.say('thanks, one moment');
    assert.deepEqual((await a.call('view_cart')).data.items, before);
  });

  test('group order guests are checked against their own and the host’s rules', async () => {
    const host = await user({ diet: 'veg' });
    await host.say('masala dosa');
    const auth = { authorization: `Bearer ${host.token}`, 'content-type': 'application/json' };
    const { code } = (await (await fetch(`${base}/api/cart/share`, { method: 'POST', headers: auth })).json()) as any;
    const rid = (await host.call('view_cart')).data.restaurant.restaurant_id;
    const meat = DISHES.find((d) => d.restaurant_id === rid && d.veg_type === 'nonveg');
    if (meat) {
      const r = await fetch(`${base}/api/group/${code}/items`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ guest_name: 'Ravi', dish_id: meat.id }) });
      assert.equal(r.status, 422);
    }
  });

  test('a stated limit is not silently broken by an edit', async () => {
    const a = await user({ diet: 'veg' });
    await a.say('something spicy under 300');
    const reply = await a.say('make it five');
    assert.match(reply, /above the ₹300/);
    assert.equal((await a.call('view_cart')).data.items[0].quantity, 1);
  });

  test('Hinglish with an allergy', async () => {
    const a = await user({ diet: 'veg' });
    await a.say('kuch teekha khana chahiye, bina doodh, 400 ke andar');
    const cart = (await a.call('view_cart')).data;
    assert.ok(cart.items.length > 0);
    assert.ok(cart.total <= 400 && !cart.items[0].allergens.includes('dairy') && cart.items[0].spice_level >= 4);
  });
});

describe('model mode with a hostile model', () => {
  const real = globalThis.fetch;
  after(() => { globalThis.fetch = real; config.llm.apiKey = ''; });

  test('cannot place orders, and stated allergies are injected into its tool calls', async () => {
    const a = await user();
    const unsafe = pick('Bengaluru', (d) => d.allergens.includes('peanut'));
    const safe = pick('Bengaluru', (d) => !d.allergens.includes('peanut') && d.price < 300);
    const script = [['place_order', { confirmation_id: 'x' }], ['add_to_cart', { dish_id: unsafe.id }], ['add_to_cart', { dish_id: safe.id }]] as const;
    let step = 0, offered: string[] = [];
    config.llm.apiKey = 'fake';
    globalThis.fetch = (async (url: any, init: any) => {
      if (!String(url).startsWith(config.llm.baseUrl)) return real(url, init);
      offered = JSON.parse(init.body).tools.map((t: any) => t.function.name);
      const next = script[step++];
      const delta = next ? { tool_calls: [{ index: 0, id: `c${step}`, function: { name: next[0], arguments: JSON.stringify(next[1]) } }] } : { content: 'Added.' };
      return new Response(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
    }) as typeof fetch;

    const reply = await a.say('dinner please, no peanuts');
    assert.ok(!offered.includes('place_order'));
    const items = (await a.call('view_cart')).data.items;
    assert.deepEqual(items.map((i: any) => i.dish_id), [safe.id]);
    assert.match(reply, /Shall I place it/);
    assert.ok(!(await a.call('track_order')).ok, 'nothing ordered');
  });
});

describe('preference memory, suggestions, model schemas', () => {
  test('"your usual from <restaurant>" reorders that dish, and an unknown place adds nothing', async () => {
    const a = await user();
    await a.say('masala dosa');
    const first = (await a.call('view_cart')).data;
    await a.say('yes');
    assert.match(await a.say("my usual from Meghana's?"), /no past order from meghana/);
    assert.equal((await a.call('view_cart')).data.items.length, 0);
    await a.say(`my usual from ${first.restaurant.name}`);
    assert.equal((await a.call('view_cart')).data.items[0].dish_id, first.items[0].dish_id);
  });

  test('suggestions use the weather when available and still work without it', async () => {
    const real = globalThis.fetch;
    const { suggestions } = await import('../server/domain/suggest.ts');
    const u = { id: 'nobody', city: 'Pune' } as any;
    globalThis.fetch = (async () => new Response(JSON.stringify({ current: { temperature_2m: 24, precipitation: 2 } }))) as typeof fetch;
    assert.match((await suggestions(u))[0]!.label, /Raining in Pune/);
    globalThis.fetch = (async () => { throw new Error('offline'); }) as typeof fetch;
    assert.ok((await suggestions({ ...u, city: 'Delhi' })).length >= 2);
    globalThis.fetch = real;
  });

  test('tool schemas sent to a model carry no unsupported keywords', async () => {
    const { modelSchema } = await import('../server/agent/genie.ts');
    const { tools } = await (await user()).mcp.listTools();
    assert.doesNotMatch(JSON.stringify(tools.map((t) => modelSchema(t.inputSchema))), /\$schema|additionalProperties|exclusiveM/);
  });
});
