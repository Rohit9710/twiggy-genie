import { db } from '../db.ts';
import { createUser } from './users.ts';

/** Public logins for reviewers, listed in the README. Not secrets. */
export async function seedDemoUsers() {
  const demos = [
    { email: 'veg@demo.twiggy.test', name: 'Asha', diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' },
    { email: 'jain@demo.twiggy.test', name: 'Mehul', diet: 'jain', allergens: [], city: 'Mumbai' },
    { email: 'nonveg@demo.twiggy.test', name: 'Karthik', diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' },
  ];
  for (const { email, ...profile } of demos) {
    if (!(await db.q('SELECT 1 FROM users WHERE email=$1', [email])).length) await createUser(profile, { email, password: 'GenieDemo123' });
  }
}
