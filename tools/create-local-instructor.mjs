/* npm run instructor -- you@example.com a-password     (local stack only) */
import { createInstructor } from './local-supabase.mjs';
const [email, password] = process.argv.slice(2);
if (!email || !password) { console.error('Usage: npm run instructor -- <email> <password>'); process.exit(1); }
await createInstructor(email, password);
console.log(`${email} can now sign in to the local instructor portal.`);
