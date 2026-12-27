/** Deterministic reading of a message, English and Hinglish. Used for guardrails in both agent modes. */
import { normalizeAllergens, type Diet } from '../domain/safety.ts';

export const DISHES = ['Mysore Masala Dosa', 'Masala Dosa', 'Idli Sambar', 'Medu Vada', 'Rava Upma', 'Lemon Rice', 'Jeera Rice', 'Schezwan Fried Rice', 'Egg Fried Rice', 'Veg Hakka Noodles', 'Veg Manchurian', 'Chilli Paneer', 'Kung Pao Chicken', 'Hyderabadi Chicken Biryani', 'Mutton Biryani', 'Egg Biryani', 'Paneer Biryani', 'Veg Dum Biryani', 'Butter Chicken', 'Chettinad Chicken', 'Rogan Josh', 'Paneer Butter Masala', 'Kadai Paneer', 'Dal Makhani', 'Chole Bhature', 'Aloo Paratha', 'Pav Bhaji', 'Vada Pav', 'Dabeli', 'Pani Puri', 'Bhel Puri', 'Sprouts Chaat', 'Chicken Kathi Roll', 'Grilled Chicken Bowl', 'Paneer Tikka Salad', 'Quinoa Salad', 'Millet Khichdi', 'Veg Thali (Coastal)', 'Prawn Curry', 'Crab Masala', 'Fish Fry', 'Gulab Jamun', 'Rasmalai', 'Chocolate Brownie', 'Fruit Custard', 'Peanut Chikki'];

const FOOD_WORDS = ['biryani', 'dosa', 'paneer', 'chicken', 'mutton', 'prawn', 'crab', 'fish', 'egg', 'rice', 'noodles', 'manchurian', 'idli', 'vada', 'upma', 'thali', 'salad', 'paratha', 'roll', 'curry', 'chaat', 'khichdi', 'jamun', 'brownie', 'rasmalai', 'custard', 'chikki', 'dal', 'chole', 'bhaji', 'puri', 'dabeli', 'masala', 'quinoa'];
const NUM: Record<string, number> = { a: 1, one: 1, ek: 1, two: 2, do: 2, three: 3, teen: 3, four: 4, char: 4, chaar: 4, five: 5, paanch: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, das: 10, couple: 2 };
const N = '(\\d{1,2}|one|ek|two|three|teen|four|char|chaar|five|paanch|six|seven|eight|nine|ten|das)';
const toNum = (s: string) => NUM[s] ?? Number(s);

export interface Parsed {
  text: string; yes: boolean; no: boolean; allergens: string[]; diet?: Diet; maxTotal?: number; maxEta?: number; quantity?: number;
  dishNames: string[]; foodWords: string[]; cuisine?: string; category?: 'main' | 'snack' | 'dessert' | 'light'; meal?: boolean;
  spicier?: boolean; milder?: boolean; cheaper?: boolean; restaurant?: string;
}

const YES = /^(yes|yeah|yep|yup|y|ok|okay|sure|confirm(ed)?|go ahead|do it|place( it| the order| order)?|order it|haan+|haa?nji|ha|theek hai|thik hai|kar do|order kar do|bhej do)([ ,]+(please|confirm|place( it| the order)?|order it|go ahead|kar do|karo|ji|bhai))*( ₹?[\d,]+)?[ .!]*$/;
const NO = /^(no|nope|nahi+n?|not now|don'?t|stop|wait|hold on|mat karo)\b[ .!]*/;

export function parse(input: string): Parsed {
  const text = input.toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ').trim();
  const p: Parsed = { text, yes: YES.test(text), no: NO.test(text) && text.split(' ').length <= 4, allergens: [], dishNames: [], foodWords: [] };

  // Allergens: "no peanuts", "without dairy", "allergic to soy and egg", "gluten free", "bina doodh"
  const found: string[] = [];
  const grab = (re: RegExp) => { for (const m of text.matchAll(re)) found.push(...m[1]!.split(/,| and | or | aur /).map((s) => s.trim().replace(/ /g, '_'))); };
  const A = '(?:peanuts?|groundnuts?|tree ?nuts?|nuts?|cashews?|almonds?|kaju|dairy|milk|lactose|doodh|gluten|wheat|soy|soya|eggs?|anda|shellfish|prawns?|shrimp|crab|seafood)';
  const list = `(${A}(?:(?:, ?| and | or | aur )${A})*)`;
  grab(new RegExp(`(?:\\bno|\\bwithout|allergic to|allergy to|\\bavoid|\\bbina|can't (?:eat|have))\\s+(?:any\\s+)?${list}\\b`, 'g'));
  grab(new RegExp(`\\b${list}[- ](?:free|allergy|allergic|nahi)\\b`, 'g'));
  p.allergens = normalizeAllergens(found);
  // Strip those phrases so "no egg" does not read as a request for egg.
  let food = text.replace(new RegExp(`(?:no|without|allergic to|allergy to|avoid|bina|can't (?:eat|have))\\s+(?:any\\s+)?${list}\\b`, 'g'), ' ')
    .replace(new RegExp(`\\b${list}[- ](?:free|allergy|allergic|nahi)\\b`, 'g'), ' ');

  if (/\bjain\b/.test(food)) p.diet = 'jain';
  else if (/\beggetarian\b/.test(food)) p.diet = 'eggetarian';
  else if (/\b(vegetarian|shakahari|(?<!non[- ])veg)\b/.test(food) && !/\bnon[- ]?veg/.test(food)) p.diet = 'veg';

  const money = food.match(/(?:under|below|within|less than|upto|up to|max(?:imum)?|budget(?: of| is)?)\s*(?:rs\.? ?|₹ ?)?(\d[\d,]{1,5})(?!\d| ?min)/) ?? food.match(/(?:rs\.? ?|₹ ?)?(\d{2,5}) ?(?:rupees )?(?:ke andar|ke under|tak|se kam)/);
  if (money) p.maxTotal = Number(money[1]!.replace(/,/g, ''));
  const eta = food.match(/(\d{1,3}) ?(?:min|mins|minutes)\b/);
  if (eta) p.maxEta = Number(eta[1]);
  else if (/half an hour|aadhe ghante/.test(food)) p.maxEta = 30;
  food = food.replace(money?.[0] ?? '\u0000', ' ').replace(eta?.[0] ?? '\u0000', ' ');

  const q = food.match(new RegExp(`\\bfor ${N}\\b`)) ?? food.match(new RegExp(`\\b${N} ?(?:x |plates? |portions? )`)) ??
    food.match(new RegExp(`\\b${N} (?=[a-z]+ ?(?:[a-z]+ )?(?:${FOOD_WORDS.join('|')}))`)) ?? food.match(new RegExp(`\\b${N} (?=(?:${FOOD_WORDS.join('|')}))`)) ??
    food.match(new RegExp(`(?:make (?:it|that|them)|change (?:it|that) to) ${N}\\b`)) ?? food.match(/\b(do|teen|ek|char) (?:kar do|karo|plate)\b/) ?? food.match(/\b(couple) of\b/);
  if (q) p.quantity = toNum(q[1]!);

  p.foodWords = FOOD_WORDS.filter((w) => new RegExp(`\\b${w}s?\\b`).test(food));
  const whole = DISHES.filter((d) => food.includes(d.toLowerCase().replace(' (coastal)', '')));
  p.dishNames = p.foodWords.length ? DISHES.filter((d) => p.foodWords.every((w) => d.toLowerCase().includes(w))) : whole;
  if (whole.length === 1 && p.dishNames.length === 0) p.dishNames = whole;

  if (/\bchinese\b/.test(food)) p.cuisine = 'Chinese';
  else if (/south indian/.test(food)) p.cuisine = 'South Indian';
  else if (/north indian/.test(food)) p.cuisine = 'North Indian';
  else if (/street food/.test(food)) p.cuisine = 'Street Food';
  else if (/sea ?food/.test(food)) p.cuisine = 'Seafood';
  if (/\b(dessert|sweets?|meetha|mithai)\b/.test(food)) p.category = 'dessert';
  else if (/\b(snacks?|nashta)\b/.test(food)) p.category = 'snack';
  else if (/\b(light|halka|healthy)\b/.test(food)) p.category = 'light';
  else if (/\b(lunch|dinner|meal|khana|food)\b/.test(food)) { p.category = 'main'; p.meal = true; }

  p.milder = /less spicy|not (?:too |so )?spicy|\bmild(er)?\b|kam (?:teekha|spicy|mirchi)/.test(food);
  p.spicier = !p.milder && /\b(spicy|spicier|teekha|tikha|chatpata)\b/.test(food);
  p.cheaper = /\b(cheaper|sasta)\b/.test(food);
  const from = input.match(/\bfrom ([A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+)* \d{1,3})\b/) ?? input.match(/\bfrom ([a-z]+ (?:[a-z]+ )?\d{1,3})\b/i);
  if (from) p.restaurant = from[1];
  return p;
}

/** Ask-versus-act rule: act only if there is at least one thing to search on. */
export const hasFoodSignal = (p: Parsed) =>
  Boolean(p.dishNames.length || p.cuisine || p.category || p.spicier || p.milder || p.diet || p.allergens.length || p.maxTotal || p.maxEta || p.restaurant);
