/* Helpers for the LOCAL Supabase stack only. Nothing here can reach a hosted
   project: the address and keys come from `supabase status`. */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let cached = null;

export function localSupabase() {
    if (cached) return cached;
    let status;
    try {
        const out = execFileSync('npx', ['supabase', 'status', '-o', 'json'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        status = JSON.parse(out.slice(out.indexOf('{')));
    } catch {
        throw new Error('The local Supabase stack is not running. Start Docker, then run: npm run db:start');
    }
    const db = 'supabase_db_sbi_mock_test';
    cached = {
        url: status.API_URL,
        anonKey: status.PUBLISHABLE_KEY || status.ANON_KEY,
        serviceKey: status.SECRET_KEY || status.SERVICE_ROLE_KEY,
        sql: q => execFileSync('docker', ['exec', '-i', db, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'], { input: q, encoding: 'utf8' }).trim()
    };
    return cached;
}

/** Creates a sign-in account and (unless grant is false) makes it an instructor. */
export async function createInstructor(email, password, { grant = true } = {}) {
    const { url, serviceKey, sql } = localSupabase();
    const res = await fetch(url + '/auth/v1/admin/users', {
        method: 'POST',
        headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, email_confirm: true })
    });
    const user = await res.json();
    if (!res.ok && user.error_code !== 'email_exists') throw new Error(JSON.stringify(user));
    if (grant) sql(`insert into public.instructors (user_id) select id from auth.users where email = '${email.replace(/'/g, "''")}' on conflict do nothing`);
}
