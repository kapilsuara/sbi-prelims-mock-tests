/* API tests against a LOCAL Supabase stack (npm run db:start, then npm test).
   They cover the rules that matter once the app is public: students never see
   the answer key early, scores come from the server, and roles stay apart. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { localSupabase, createInstructor } from '../tools/local-supabase.mjs';

const { url, anonKey, sql } = localSupabase();
const run = Date.now().toString(36);

async function http(path, { method = 'POST', token, body } = {}) {
    const res = await fetch(url + path, {
        method,
        headers: { apikey: anonKey, 'Content-Type': 'application/json', Prefer: 'return=representation',
                   Authorization: `Bearer ${token || anonKey}` },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
}
const rpc = (fn, body, token) => http(`/rest/v1/rpc/${fn}`, { body, token });
async function ok(promise) {
    const r = await promise;
    assert.ok(r.status < 300, `expected success, got ${r.status}: ${JSON.stringify(r.data)}`);
    return r.data;
}

const paper = (over = {}) => ({
    title: `Test paper ${run}`, passages: { p1: { title: 'Directions', body: 'Shared text' } },
    sections: [
        { name: 'English Language', durationSeconds: 60, questions: [
            { body: 'Q1', passage: 'p1', options: ['a', 'b', 'c', 'd', 'e'], correct: 'B', explanation: 'SECRET-1' },
            { body: 'Q2', passage: 'p1', options: ['a', 'b', 'c', 'd', 'e'], correct: 'C', explanation: 'SECRET-2' }] },
        { name: 'Quantitative Aptitude', durationSeconds: 60, questions: [
            { body: 'Q3', options: ['a', 'b', 'c', 'd', 'e'], correct: 'A', explanation: 'SECRET-3' }] }
    ], ...over
});

let admin;
const students = {};
let seq = 0;
async function newStudent(name = 'Test Student') {
    const rollNo = `T${run}${seq++}`;
    await ok(rpc('admin_add_students', { p_students: [{ rollNo, name, password: 'secret12' }] }, admin));
    const login = await ok(rpc('student_login', { p_roll_no: rollNo.toLowerCase(), p_password: 'secret12' }));
    return { rollNo, token: login.token };
}
async function newExam(over, publish = true) {
    const id = await ok(rpc('admin_import_paper', { p: paper(over) }, admin));
    if (publish) await ok(rpc('admin_set_exam_status', { p_exam_id: id, p_status: 'published' }, admin));
    return id;
}
const start = (s, exam) => ok(rpc('start_attempt', { p_token: s.token, p_exam_id: exam }));
const answer = (a, picks) => a.questions.map((q, i) => ({ id: q.id, selected: picks[i] ?? null,
    status: picks[i] ? 'answered' : 'not-answered', time: 5, visits: 1, changes: 0, firstVisitedAt: Date.now() }));

test.before(async () => {
    const email = `teacher-${run}@example.test`;
    await createInstructor(email, 'teach-pass-1');
    admin = (await ok(http('/auth/v1/token?grant_type=password', { body: { email, password: 'teach-pass-1' } }))).access_token;
});

test('anonymous visitors cannot read or write any table', async () => {
    for (const t of ['students', 'exams', 'exam_sections', 'questions', 'passages', 'attempts', 'attempt_answers', 'instructors']) {
        const r = await http(`/rest/v1/${t}?select=*`, { method: 'GET' });
        assert.ok(r.status === 401 || r.status === 403, `${t} answered ${r.status}`);
    }
});

test('anonymous visitors cannot call instructor functions', async () => {
    const id = '00000000-0000-0000-0000-000000000000';
    for (const [fn, body] of [['admin_add_students', { p_students: [] }], ['admin_import_paper', { p: {} }],
        ['admin_exam_results', { p_exam_id: id }], ['admin_attempt_report', { p_attempt_id: id }],
        ['admin_reset_password', { p_student_id: id, p_password: 'x' }],
        ['admin_set_exam_status', { p_exam_id: id, p_status: 'draft' }]]) {
        const r = await rpc(fn, body);
        assert.ok([401, 403, 404].includes(r.status), `${fn} answered ${r.status}`);
    }
});

test('a signed-in account that is not an instructor gets nothing', async () => {
    const email = `outsider-${run}@example.test`;
    await createInstructor(email, 'outsider-1', { grant: false });
    const token = (await ok(http('/auth/v1/token?grant_type=password', { body: { email, password: 'outsider-1' } }))).access_token;
    await newExam();
    assert.deepEqual(await ok(http('/rest/v1/questions?select=*', { method: 'GET', token })), []);
    assert.equal((await rpc('admin_import_paper', { p: paper() }, token)).status, 403);
    assert.equal((await http('/rest/v1/instructors', { token, body: { user_id: crypto.randomUUID() } })).status, 403);
});

test('public sign-up is off', async () => {
    const r = await http('/auth/v1/signup', { body: { email: `x-${run}@example.test`, password: 'whatever-1' } });
    assert.ok(r.status >= 400);
});

test('the answer key and solutions are not sent before submission', async () => {
    const s = await newStudent(); const exam = await newExam();
    const text = JSON.stringify([await start(s, exam), await ok(rpc('student_home', { p_token: s.token }))]);
    assert.ok(!text.includes('SECRET'));
    assert.ok(!/"correct(_option)?":\s*"/.test(text));
});

test('the server scores the paper and ignores what the browser claims', async () => {
    const s = await newStudent(); const exam = await newExam();
    const a = await start(s, exam);
    await ok(rpc('submit_attempt', { p_token: s.token, p_attempt_id: a.attemptId, p_payload: {
        score: 999, correct: 3, reason: 'candidate', answers: answer(a, ['B', 'A', null]) } }));
    const r = await ok(rpc('get_result', { p_token: s.token, p_attempt_id: a.attemptId }));
    assert.equal(r.attempt.score, 0.75);
    assert.deepEqual([r.attempt.attempted, r.attempt.correct, r.attempt.incorrect, r.attempt.max_marks], [2, 1, 1, 3]);
    assert.deepEqual(r.sections.map(x => x.score), [0.75, 0]);
    assert.equal(r.questions[0].explanation, 'SECRET-1');
});

test('a submitted paper cannot be changed, and retrying is harmless', async () => {
    const s = await newStudent(); const exam = await newExam();
    const a = await start(s, exam);
    const send = (fn, picks) => ok(rpc(fn, { p_token: s.token, p_attempt_id: a.attemptId, p_payload: { answers: answer(a, picks) } }));
    await send('submit_attempt', ['A', null, null]);
    await send('submit_attempt', ['B', 'C', 'A']);
    assert.equal((await send('save_progress', ['B', 'C', 'A'])).status, 'submitted');
    assert.equal((await ok(rpc('get_result', { p_token: s.token, p_attempt_id: a.attemptId }))).attempt.score, -0.25);
});

test('attempts are limited, and resuming keeps the same clock and answers', async () => {
    const s = await newStudent(); const exam = await newExam();
    const a = await start(s, exam);
    await ok(rpc('save_progress', { p_token: s.token, p_attempt_id: a.attemptId, p_payload: { answers: answer(a, ['B']), fullscreenExits: 2 } }));
    sql(`update public.attempts set started_at = started_at - interval '30 seconds' where id = '${a.attemptId}'`);
    const b = await start(s, exam);
    assert.equal(b.attemptId, a.attemptId);
    assert.ok(b.elapsedMs >= 30000 && b.elapsedMs < 40000);
    assert.equal(b.questions[0].saved.selected, 'B');
    assert.equal(b.fullscreenExits, 2);
    await ok(rpc('submit_attempt', { p_token: s.token, p_attempt_id: a.attemptId, p_payload: { answers: [] } }));
    const again = await rpc('start_attempt', { p_token: s.token, p_exam_id: exam });
    assert.equal(again.status, 400);
    assert.match(again.data.message, /already taken/);
});

test('one student cannot reach another student\'s paper', async () => {
    const s1 = await newStudent(), s2 = await newStudent(); const exam = await newExam();
    const a = await start(s1, exam);
    for (const [fn, extra] of [['save_progress', { p_payload: {} }], ['submit_attempt', { p_payload: {} }], ['get_result', {}]]) {
        assert.match((await rpc(fn, { p_token: s2.token, p_attempt_id: a.attemptId, ...extra })).data.message, /ATTEMPT_NOT_FOUND/);
    }
});

test('an abandoned paper is closed with its saved answers; offline answers still count until the result is seen', async () => {
    const s = await newStudent(); const exam = await newExam();
    const a = await start(s, exam);
    await ok(rpc('save_progress', { p_token: s.token, p_attempt_id: a.attemptId, p_payload: { answers: answer(a, ['B']) } }));
    sql(`update public.attempts set started_at = started_at - interval '1 hour', deadline_at = deadline_at - interval '1 hour' where id = '${a.attemptId}'`);
    const res = await ok(rpc('admin_exam_results', { p_exam_id: exam }, admin));
    assert.equal(res.attempts[0].submitReason, 'expired');
    assert.equal(res.attempts[0].score, 1);

    const submit = picks => ok(rpc('submit_attempt', { p_token: s.token, p_attempt_id: a.attemptId, p_payload: { answers: answer(a, picks), reason: 'timeout' } }));
    await submit(['B', 'C']);
    const late = await ok(rpc('get_result', { p_token: s.token, p_attempt_id: a.attemptId }));
    assert.equal(late.attempt.score, 2);
    assert.ok(late.attempt.late_seconds > 3000);
    await submit(['B', 'C', 'A']);
    assert.equal((await ok(rpc('get_result', { p_token: s.token, p_attempt_id: a.attemptId }))).attempt.score, 2);
});

test('results_mode controls what a student sees', async () => {
    for (const mode of ['score', 'hidden']) {
        const s = await newStudent(); const exam = await newExam({ resultsMode: mode });
        const a = await start(s, exam);
        await ok(rpc('submit_attempt', { p_token: s.token, p_attempt_id: a.attemptId, p_payload: { answers: answer(a, ['B']) } }));
        const r = await ok(rpc('get_result', { p_token: s.token, p_attempt_id: a.attemptId }));
        const home = await ok(rpc('student_home', { p_token: s.token }));
        assert.ok(!JSON.stringify([r, home]).includes('SECRET'));
        assert.equal(r.questions ?? null, null);
        assert.equal('score' in r.attempt, mode === 'score');
        assert.equal('score' in home.results[0], mode === 'score');
    }
});

test('drafts, closed windows and incomplete papers cannot be taken', async () => {
    const s = await newStudent();
    const draft = await newExam({}, false);
    assert.match((await rpc('start_attempt', { p_token: s.token, p_exam_id: draft })).data.message, /not open/);
    const p = paper(); p.sections[1].count = 5;
    const short = await ok(rpc('admin_import_paper', { p }, admin));
    assert.match((await rpc('admin_set_exam_status', { p_exam_id: short, p_status: 'published' }, admin)).data.message, /has 1 of 5/);
    const later = await newExam();
    await ok(http(`/rest/v1/exams?id=eq.${later}`, { method: 'PATCH', token: admin, body: { opens_at: new Date(Date.now() + 36e5) } }));
    assert.match((await rpc('start_attempt', { p_token: s.token, p_exam_id: later })).data.message, /not opened/);
});

test('correcting a key re-marks submitted papers; answered questions cannot be deleted; an exam can', async () => {
    const s = await newStudent(); const exam = await newExam();
    const a = await start(s, exam);
    await ok(rpc('submit_attempt', { p_token: s.token, p_attempt_id: a.attemptId, p_payload: { answers: answer(a, ['A']) } }));
    const qid = a.questions[0].id;
    await ok(http(`/rest/v1/questions?id=eq.${qid}`, { method: 'PATCH', token: admin, body: { correct_option: 'A' } }));
    assert.equal((await ok(rpc('get_result', { p_token: s.token, p_attempt_id: a.attemptId }))).attempt.score, 1);
    assert.equal((await http(`/rest/v1/questions?id=eq.${qid}`, { method: 'DELETE', token: admin })).status, 409);
    await ok(http(`/rest/v1/exams?id=eq.${exam}`, { method: 'DELETE', token: admin }));
});

test('logins: wrong passwords lock the account, a reset unlocks it and ends old sessions', async () => {
    const s = await newStudent();
    const login = p => ok(rpc('student_login', { p_roll_no: s.rollNo, p_password: p }));
    for (let i = 0; i < 8; i++) assert.equal((await login('wrong')).ok, false);
    assert.match((await login('secret12')).error, /Too many/);
    const [st] = await ok(http(`/rest/v1/students?roll_no=eq.${s.rollNo}&select=id`, { method: 'GET', token: admin }));
    await ok(rpc('admin_reset_password', { p_student_id: st.id, p_password: 'newpass1' }, admin));
    assert.equal((await login('newpass1')).ok, true);
    assert.match((await rpc('student_home', { p_token: s.token })).data.message, /SESSION_EXPIRED/);
});

test('malformed answer sheets are tolerated', async () => {
    const s = await newStudent(); const exam = await newExam();
    const a = await start(s, exam);
    const id = a.questions[0].id;
    for (const answers of ['nope', [{ id: 'x' }], [{ id, selected: 'Z', status: 'bogus', time: -5 }], [{ id }, { id }]]) {
        await ok(rpc('save_progress', { p_token: s.token, p_attempt_id: a.attemptId, p_payload: { answers } }));
    }
});
