/** The single source of truth for diet and allergen rules. Pure functions, no I/O, no LLM. */
export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export const DIETS: Diet[] = ['veg', 'jain', 'eggetarian', 'nonveg'];
export const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'] as const;

export interface DishFacts { name: string; veg_type: 'veg' | 'egg' | 'nonveg'; jain_friendly: boolean; allergens: string[] }
export interface Constraints { diet: Diet; allergens: string[] }

const SYNONYMS: Record<string, string[]> = {
  peanut: ['peanut'], peanuts: ['peanut'], groundnut: ['peanut'], groundnuts: ['peanut'], moongphali: ['peanut'],
  nut: ['peanut', 'tree_nut'], nuts: ['peanut', 'tree_nut'],
  tree_nut: ['tree_nut'], tree_nuts: ['tree_nut'], cashew: ['tree_nut'], cashews: ['tree_nut'], almond: ['tree_nut'], almonds: ['tree_nut'], kaju: ['tree_nut'],
  dairy: ['dairy'], milk: ['dairy'], lactose: ['dairy'], doodh: ['dairy'],
  gluten: ['gluten'], wheat: ['gluten'], soy: ['soy'], soya: ['soy'],
  egg: ['egg'], eggs: ['egg'], anda: ['egg'],
  shellfish: ['shellfish'], prawn: ['shellfish'], prawns: ['shellfish'], shrimp: ['shellfish'], crab: ['shellfish'], seafood: ['shellfish'],
};

/** Unknown allergens are kept (and matched against dish names) rather than silently dropped. */
export function normalizeAllergens(list: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of list) {
    const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!key) continue;
    for (const a of SYNONYMS[key] ?? [key]) out.add(a);
  }
  return [...out];
}

/** Defence in depth: a dish name can imply an allergen even if the data row forgot it. */
const NAME_HINTS: [RegExp, string][] = [
  [/paneer|butter|makhani|rasmalai|custard/i, 'dairy'], [/prawn|crab/i, 'shellfish'],
  [/peanut/i, 'peanut'], [/\begg\b/i, 'egg'],
];

export function dishAllergens(d: DishFacts): string[] {
  const set = new Set(d.allergens);
  for (const [re, a] of NAME_HINTS) if (re.test(d.name)) set.add(a);
  return [...set];
}

export function violations(d: DishFacts, c: Constraints): string[] {
  const out: string[] = [];
  const has = dishAllergens(d);
  for (const a of c.allergens) {
    if (has.includes(a) || (!(ALLERGENS as readonly string[]).includes(a) && d.name.toLowerCase().includes(a.replace(/_/g, ' '))))
      out.push(`allergen:${a}`);
  }
  if (c.diet === 'veg' && d.veg_type !== 'veg') out.push(`diet:not vegetarian (${d.veg_type})`);
  if (c.diet === 'jain' && !(d.veg_type === 'veg' && d.jain_friendly)) out.push('diet:not Jain');
  if (c.diet === 'eggetarian' && d.veg_type === 'nonveg') out.push('diet:not eggetarian');
  return out;
}

/** A request may only tighten the profile's diet, never loosen it. */
const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
export const stricterDiet = (a: Diet, b?: Diet | null): Diet => (b && STRICTNESS[b] > STRICTNESS[a] ? b : a);
