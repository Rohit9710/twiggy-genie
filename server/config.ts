import 'dotenv/config';

const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : d);
const env = process.env;

/** Any OpenAI-compatible endpoint works. These presets save typing the URL. */
const PRESETS: Record<string, { baseUrl: string; model: string }> = {
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.5-flash-lite' },
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
};
const preset = PRESETS[env.LLM_PROVIDER ?? ''];

export const config = {
  port: num(env.PORT, 3000),
  databaseUrl: env.DATABASE_URL || '',
  pgliteDir: env.PGLITE_DIR ?? './.pgdata',
  isProd: env.NODE_ENV === 'production',
  simStepSeconds: num(env.SIM_STEP_SECONDS, 30),
  confirmationTtlSeconds: num(env.CONFIRMATION_TTL_SECONDS, 300),
  highValueLimit: 2000,
  /** is_open:false is always enforced. Opening hours (IST) are enforced only when this is true. */
  enforceOpenHours: env.ENFORCE_OPEN_HOURS === 'true',
  llm: {
    apiKey: env.LLM_API_KEY || '',
    baseUrl: env.LLM_BASE_URL || preset?.baseUrl || PRESETS.gemini!.baseUrl,
    model: env.LLM_MODEL || preset?.model || PRESETS.gemini!.model,
    priceIn: num(env.LLM_PRICE_IN_PER_M, 0),
    priceOut: num(env.LLM_PRICE_OUT_PER_M, 0),
  },
};

export const CITIES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};
