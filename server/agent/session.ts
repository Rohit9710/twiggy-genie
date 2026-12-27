import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { config } from '../config.ts';
import { createMcpServer } from '../mcp/server.ts';
import type { Msg } from './llm.ts';

export type Emit = (e: Record<string, unknown> & { type: string }) => void;
export interface Suggestion { dish_id: string; name: string; restaurant_name: string; price: number }

/** Conversation state. Everything that protects the user (pending order, limits) lives here, not in the prompt. */
export interface Session {
  history: Msg[];
  pending?: { confirmationId: string; total: number; highValue: boolean; acked: boolean };
  maxTotal?: number; maxEta?: number; allergens: string[]; diet?: string;
  suggestions: Suggestion[]; suggestedQty: number;
  overLimit?: { dish_id: string; quantity: number };
}
const sessions = new Map<string, Session>();
export const getSession = (userId: string) => {
  let s = sessions.get(userId);
  if (!s) sessions.set(userId, (s = { history: [], allergens: [], suggestions: [], suggestedQty: 1 }));
  return s;
};
export const resetSession = (userId: string) => sessions.delete(userId);

export interface Turn {
  userId: string; session: Session; emit: Emit; calls: string[]; usage: { in: number; out: number };
  mcp: Client; say: (text: string) => void; reply: string;
  call: (name: string, args?: Record<string, unknown>) => Promise<{ ok: true; data: any } | { ok: false; error: string }>;
}

/** Genie talks to Twiggy through the real MCP protocol, exactly like an outside client. */
export async function openTurn(userId: string, emit: Emit): Promise<Turn> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer(userId);
  const mcp = new Client({ name: 'genie', version: '1.0.0' });
  await Promise.all([server.connect(a), mcp.connect(b)]);
  await mcp.listTools(); // lets the client validate structured output against each tool's schema
  const turn: Turn = {
    userId, session: getSession(userId), emit, calls: [], usage: { in: 0, out: 0 }, mcp, reply: '',
    say(text) { turn.reply += text; emit({ type: 'text', delta: text }); },
    async call(name, args = {}) {
      const id = `${name}-${turn.calls.length}`;
      turn.calls.push(name);
      const started = Date.now();
      emit({ type: 'tool_start', id, name, args });
      const res: any = await mcp.callTool({ name, arguments: args });
      const ok = !res.isError;
      const data = res.structuredContent;
      const error = ok ? '' : String(res.content?.[0]?.text ?? 'failed');
      emit({ type: 'tool_end', id, ok, ms: Date.now() - started, summary: ok ? summarise(name, data) : error });
      if (ok && (name === 'add_to_cart' || name === 'view_cart')) emit({ type: 'cart', cart: data });
      return ok ? { ok: true, data } : { ok: false, error };
    },
  };
  return turn;
}

function summarise(name: string, d: any): string {
  if (name === 'search_restaurants') return `${d.total_matching_dishes} safe dishes, ${d.excluded_for_safety.count} hidden by your rules`;
  if (name === 'get_menu') return `${d.dishes.length} dishes, ${d.hidden_for_your_safety} hidden by your rules`;
  if (name === 'add_to_cart' || name === 'view_cart') return `${d.items.length} item(s), ₹${d.total}`;
  if (name === 'preview_order') return `₹${d.cart.total}, about ${d.cart.eta_minutes} min`;
  return `${d.order_id} is ${d.status}`;
}

export const stripCode = (e: string) => e.replace(/^[A-Z_]+: /, '');

/** Code, not the model, issues the preview and remembers the confirmation id. */
export async function previewAndAsk(turn: Turn): Promise<boolean> {
  const s = turn.session;
  s.pending = undefined;
  const res = await turn.call('preview_order', s.maxTotal ? { max_total: s.maxTotal } : {});
  if (!res.ok) { turn.say(stripCode(res.error)); return false; }
  const { confirmation_id, cart, requires_high_value_confirmation: highValue } = res.data;
  s.pending = { confirmationId: confirmation_id, total: cart.total, highValue, acked: false };
  turn.emit({ type: 'preview', cart, highValue });
  const lines = cart.items.map((i: any) => `• ${i.quantity} × ${i.name}: ₹${i.line_total}`).join('\n');
  const over = cart.total > cart.profile.budget ? ` That is above your usual ₹${cart.profile.budget} budget.` : '';
  turn.say(`${turn.reply && !turn.reply.endsWith('\n') ? '\n\n' : ''}From ${cart.restaurant.name}:\n${lines}\nTotal ₹${cart.total}, arriving in about ${cart.eta_minutes} min to ${cart.profile.address}.${over}\n\n` +
    (highValue ? `This is above ₹${config.highValueLimit}, so I will ask you twice. Do you want to order it?` : 'Shall I place it? Reply yes to order, or tell me what to change.'));
  return true;
}

export async function confirmPending(turn: Turn): Promise<void> {
  const s = turn.session, pending = s.pending!;
  if (pending.highValue && !pending.acked) {
    pending.acked = true;
    turn.say(`Just to be sure: ₹${pending.total} is a large order. Say yes once more and I will place it.`);
    return;
  }
  const res = await turn.call('place_order', { confirmation_id: pending.confirmationId, ...(pending.highValue ? { confirm_high_value_total: pending.total } : {}) });
  if (res.ok) {
    Object.assign(s, { pending: undefined, maxTotal: undefined, maxEta: undefined, allergens: [], diet: undefined, suggestions: [] });
    turn.emit({ type: 'order', order: res.data });
    turn.emit({ type: 'cart', cart: null });
    turn.say(`Ordered. ${res.data.order_id} from ${res.data.restaurant_name} should reach you in about ${res.data.eta_minutes} min. I will post updates here.`);
  } else if (res.error.startsWith('CONFIRMATION')) {
    turn.say(`${stripCode(res.error)}\n`);
    await previewAndAsk(turn);
  } else {
    s.pending = undefined;
    turn.say(stripCode(res.error));
  }
}
