import { config } from './config.ts';
import { initDb } from './db.ts';
import { tick } from './domain/orders.ts';
import { seedDemoUsers } from './domain/demo.ts';
import { createApp } from './http.ts';

await initDb();
if (process.env.SEED_DEMO !== 'false') await seedDemoUsers();
setInterval(() => void tick().catch(console.error), 2000);
createApp().listen(config.port, () => {
  console.log(`Twiggy Genie on http://localhost:${config.port}  (MCP at /mcp, agent: ${config.llm.apiKey ? config.llm.model : 'built-in planner'})`);
});
