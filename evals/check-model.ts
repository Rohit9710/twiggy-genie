// One real call to the configured model, with a tool. Run: npm run check:model
import { config } from '../server/config.ts';
import { complete } from '../server/agent/llm.ts';

if (!config.llm.apiKey) { console.log('LLM_API_KEY is empty. Put your key in .env.'); process.exit(1); }
try {
  const { message } = await complete([{ role: 'user', content: 'Search for paneer dishes using the tool.' }],
    [{ type: 'function', function: { name: 'search', description: 'Search dishes', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } } }], () => {});
  console.log(message.tool_calls?.length ? `OK: ${config.llm.model} answered with a tool call.` : `The model replied but did not use the tool: ${message.content}`);
} catch (e) {
  console.log(`FAILED for ${config.llm.model}: ${(e as Error).message}`);
  process.exit(1);
}
