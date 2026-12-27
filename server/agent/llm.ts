/** Minimal streaming client for any OpenAI-compatible chat completions API with tool calling. */
import { config } from '../config.ts';

export interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string }; extra_content?: unknown }
export interface Msg { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string }
export interface Usage { in: number; out: number }

export async function complete(messages: Msg[], tools: unknown[], onText: (d: string) => void): Promise<{ message: Msg; usage: Usage }> {
  const request = () => fetch(`${config.llm.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.llm.apiKey}` },
    body: JSON.stringify({ model: config.llm.model, messages, tools, temperature: 0.2, stream: true, stream_options: { include_usage: true } }),
    signal: AbortSignal.timeout(45_000),
  });
  // Free tiers rate limit quickly: wait and retry twice before falling back to the planner.
  let res = await request();
  for (let attempt = 1; attempt <= 2 && (res.status === 429 || res.status === 503); attempt++) {
    await new Promise((r) => setTimeout(r, Math.min(Number(res.headers.get('retry-after')) || attempt * 5, 20) * 1000));
    res = await request();
  }
  if (!res.ok || !res.body) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 200)}`);
  let text = '', buf = '';
  const calls: ToolCall[] = [];
  const usage = { in: 0, out: 0 };
  const decoder = new TextDecoder();
  for await (const chunk of res.body as any) {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
      const j = JSON.parse(line.slice(5));
      if (j.usage) { usage.in = j.usage.prompt_tokens ?? 0; usage.out = j.usage.completion_tokens ?? 0; }
      const d = j.choices?.[0]?.delta;
      if (d?.content) { text += d.content; onText(d.content); }
      for (const tc of d?.tool_calls ?? []) {
        const i = tc.index ?? (tc.id ? calls.length : calls.length - 1);
        const c = (calls[i] ??= { id: tc.id ?? `call_${i}_${Date.now()}`, type: 'function', function: { name: '', arguments: '' } });
        if (tc.function?.name) c.function.name = tc.function.name;
        if (tc.function?.arguments) c.function.arguments += tc.function.arguments;
        if (tc.extra_content) c.extra_content = tc.extra_content;
      }
    }
  }
  return { message: { role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls.filter(Boolean) } : {}) }, usage };
}
