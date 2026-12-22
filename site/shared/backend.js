/* The only file that talks to Supabase: plain fetch calls to its REST and
   sign-in endpoints, so the portals need no library or build step. */

const cfg = window.APP_CONFIG || {};
const BASE = (cfg.supabaseUrl || '').replace(/\/+$/, '');
export const configured = Boolean(BASE && cfg.supabaseKey);

export class ApiError extends Error {
    constructor(message, code, status) { super(message); this.code = code; this.status = status; }
    get offline() { return this.code === 'NETWORK'; }
}

async function request(path, { method = 'POST', body, token, headers, keepalive, timeout = 20000 } = {}) {
    let res, text;
    try {
        res = await fetch(BASE + path, {
            method, keepalive, cache: 'no-store',
            signal: keepalive ? undefined : AbortSignal.timeout(timeout),
            headers: { apikey: cfg.supabaseKey, 'Content-Type': 'application/json',
                       ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        text = await res.text();
    } catch {
        throw new ApiError('Cannot reach the server. Check your internet connection.', 'NETWORK', 0);
    }
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* a gateway error page */ }
    if (res.ok) return data;

    const message = data && (data.message || data.msg || data.error_description);
    // A gateway or rate-limit failure is temporary, the same as being offline.
    if (res.status >= 502 || res.status === 429) throw new ApiError('The server is busy. Please try again.', 'NETWORK', res.status);
    const known = ['SESSION_EXPIRED', 'ATTEMPT_NOT_FOUND', 'NOT_INSTRUCTOR'].find(c => message === c);
    throw new ApiError({ SESSION_EXPIRED: 'Please sign in again.', ATTEMPT_NOT_FOUND: 'This attempt could not be found.',
        NOT_INSTRUCTOR: 'This account is not an instructor.' }[known] || message || `Request failed (${res.status})`,
        known || (data && data.code), res.status);
}

const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); }
};

/* ---------------------------------------------------------------- students */

const STUDENT_KEY = 'mock.student';
export const student = {
    get current() { return store.get(STUDENT_KEY); },         // {token, name, rollNo}
    async signIn(rollNo, password) {
        const r = await request('/rest/v1/rpc/student_login', { body: { p_roll_no: rollNo, p_password: password } });
        if (!r.ok) throw new ApiError(r.error, 'LOGIN');
        store.set(STUDENT_KEY, { token: r.token, ...r.student });
    },
    forget() { store.set(STUDENT_KEY, null); },
    async signOut() {
        const s = this.current;
        this.forget();
        if (s) await request('/rest/v1/rpc/student_logout', { body: { p_token: s.token } }).catch(() => {});
    },
    call(fn, args = {}, opts = {}) {
        const s = this.current;
        if (!s) return Promise.reject(new ApiError('Please sign in again.', 'SESSION_EXPIRED'));
        return request(`/rest/v1/rpc/${fn}`, { ...opts, body: { p_token: s.token, ...args } });
    }
};

/* ------------------------------------------------------------- instructors */

const ADMIN_KEY = 'mock.instructor';
let refreshing = null;

function keepSession(s) {
    store.set(ADMIN_KEY, { access: s.access_token, refresh: s.refresh_token, email: s.user && s.user.email,
                           expires: Date.now() + s.expires_in * 1000 });
}

async function adminToken() {
    const s = store.get(ADMIN_KEY);
    if (!s) throw new ApiError('Please sign in again.', 'SESSION_EXPIRED');
    if (s.expires - Date.now() > 60000) return s.access;
    // One refresh at a time: a refresh token only works once.
    refreshing = refreshing || request('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: s.refresh } })
        .then(keepSession)
        .catch(e => { if (e.offline) throw e; store.set(ADMIN_KEY, null); throw new ApiError('Please sign in again.', 'SESSION_EXPIRED'); })
        .finally(() => { refreshing = null; });
    await refreshing;
    return store.get(ADMIN_KEY).access;
}

export const admin = {
    get email() { const s = store.get(ADMIN_KEY); return s && s.email; },
    async signIn(email, password) {
        const s = await request('/auth/v1/token?grant_type=password', { body: { email, password } })
            .catch(e => { throw e.status === 400 ? new ApiError('Email or password is incorrect.', 'LOGIN') : e; });
        const ok = await request('/rest/v1/rpc/is_instructor', { body: {}, token: s.access_token });
        if (!ok) throw new ApiError('This account is not set up as an instructor.', 'LOGIN');
        keepSession(s);
    },
    async signOut() {
        const token = await adminToken().catch(() => null);
        store.set(ADMIN_KEY, null);
        if (token) await request('/auth/v1/logout', { token }).catch(() => {});
    },
    async call(fn, args = {}) { return request(`/rest/v1/rpc/${fn}`, { body: args, token: await adminToken() }); },

    /** Reads every matching row, a page at a time (the server caps one page at 1000). */
    async list(table, query) {
        const rows = [];
        for (;;) {
            const page = await request(`/rest/v1/${table}?${query}&limit=1000&offset=${rows.length}`, { method: 'GET', token: await adminToken() });
            rows.push(...page);
            if (page.length < 1000) return rows;
        }
    },
    async insert(table, row) {
        return (await request(`/rest/v1/${table}`, { body: row, token: await adminToken(), headers: { Prefer: 'return=representation' } }))[0];
    },
    async update(table, id, changes) {
        return request(`/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: changes, token: await adminToken() });
    },
    async remove(table, id) {
        return request(`/rest/v1/${table}?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', token: await adminToken() });
    }
};
