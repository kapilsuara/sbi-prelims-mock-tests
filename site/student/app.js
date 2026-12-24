/* Student portal: sign in, choose an exam, take it, see results.
   Pages:  #/   #/exam/<id>   #/result/<attemptId> */
import { configured, student } from '../shared/backend.js';
import { $, esc, fmtDate, fmtMarks, fmtDuration, sectionStrip, toast, NOT_CONFIGURED } from '../shared/ui.js';
import { renderReport } from '../shared/report.js';
import { EXAM_TYPES, examTypeLabel } from '../shared/exam-types.js';
import { deliverUnsent } from './exam/sync.js';
import { unsentPapers } from './exam/state.js';
import { enterFullscreen, fullscreenSupported } from './exam/proctor.js';
import { runExam } from './exam/exam.js';

const app = $('#app');
let inExam = false, retry = null;

const frame = html => {
    const me = student.current;
    app.innerHTML = `<header class="topbar"><a class="brand" href="#/">SBI <span>Mock Tests</span></a>
        <div class="who"><span>${esc(me.name)} · ${esc(me.rollNo)}</span><button class="link" id="signOut">Sign out</button></div></header>
        <main class="page">${html}</main>
        <footer class="foot">Independent practice platform. Not affiliated with or endorsed by State Bank of India.</footer>`;
    $('#signOut').onclick = async () => { await student.signOut(); location.hash = '#/'; route(); };
};
const problem = e => `<div class="card stack"><h1>Something went wrong</h1><p>${esc(e.message)}</p><div><button class="btn primary" id="again">Try again</button></div></div>`;

async function route() {
    clearTimeout(retry);
    if (inExam) return;
    if (!configured) { app.innerHTML = NOT_CONFIGURED; return; }
    if (!student.current) return signIn();
    const [, page, id] = location.hash.split('/');
    try {
        if (unsentPapers(student.current.rollNo).length) return await sending();
        if (page === 'exam') await instructions(id);
        else if (page === 'result') await result(id);
        else await home();
        window.scrollTo(0, 0);
    } catch (e) {
        if (e.code === 'SESSION_EXPIRED') { student.forget(); return signIn('Please sign in again to continue.'); }
        frame(problem(e));
        $('#again').onclick = route;
    }
}

/* ------------------------------------------------------------------- sign in */

function signIn(notice) {
    app.innerHTML = `<div class="signin">
        <section class="signin-side"><h1>SBI mock tests</h1>
            <p>Full-length Prelims and Mains papers on the real pattern, with a separate clock for each section.</p>
            <h2>Prelims</h2>${sectionStrip(EXAM_TYPES['sbi-prelims'].variants[0].sections)}
            <h2>Mains</h2>${sectionStrip(EXAM_TYPES['sbi-mains'].variants[0].sections)}</section>
        <main class="signin-form"><form>
            <h2>Student sign in</h2>
            ${notice ? `<p class="note">${esc(notice)}</p>` : ''}
            <label class="field">Roll number<input name="roll" autocomplete="username" autocapitalize="characters" spellcheck="false" required autofocus></label>
            <label class="field">Password<input name="password" type="password" autocomplete="current-password" required></label>
            <p class="form-error" role="alert" hidden></p>
            <button class="btn primary">Sign in</button>
            <p class="muted">Your instructor gives you your roll number and password.</p>
        </form></main></div>`;
    const form = $('form');
    form.onsubmit = async e => {
        e.preventDefault();
        const btn = $('button', form), error = $('.form-error', form);
        btn.disabled = true; error.hidden = true;
        try { await student.signIn(form.roll.value, form.password.value); route(); }
        catch (err) { error.textContent = err.message; error.hidden = false; btn.disabled = false; }
    };
}

/* ---------------------------------------------------------------------- home */

async function home() {
    const d = await student.call('student_home');
    frame(`<h1>Exams</h1>
        ${d.exams.map(examCard).join('') || '<div class="card empty">No exam is open right now. Your instructor will publish one here.</div>'}
        <section class="card"><h2>Your results</h2>${d.results.length ? `<div class="table-scroll"><table>
            <thead><tr><th>Exam</th><th>Submitted</th><th class="num">Score</th><th class="num">Correct</th><th></th></tr></thead>
            <tbody>${d.results.map(r => `<tr><td><b>${esc(r.title)}</b></td><td>${fmtDate(r.submittedAt)}</td>
                ${r.mode === 'hidden' ? '<td class="muted" colspan="3">Results not released yet</td>'
                : `<td class="num"><b>${fmtMarks(r.score)}</b> / ${Number(r.maxMarks)}</td><td class="num">${r.correct} of ${r.attempted}</td>
                   <td class="num"><a class="btn small" href="#/result/${r.attemptId}">View result</a></td>`}</tr>`).join('')}</tbody></table></div>`
            : '<p class="empty">Results appear here after you submit a paper.</p>'}</section>`);
}

function availability(x) {
    if (x.openAttempt) return x.openAttempt.secondsLeft > 0
        ? { action: 'Resume paper', note: `Your paper is running: ${fmtDuration(x.openAttempt.secondsLeft)} left.`, warn: true }
        : { action: 'See result', note: 'Time ran out on this paper.' };
    if (x.attemptsUsed >= x.maxAttempts) return { note: 'You have completed this exam.' };
    if (x.opensAt && new Date(x.opensAt) > Date.now()) return { note: `Opens ${fmtDate(x.opensAt)}` };
    if (x.closesAt && new Date(x.closesAt) <= Date.now()) return { note: 'This exam has closed.' };
    return { action: 'View instructions', note: x.closesAt ? `Open until ${fmtDate(x.closesAt)}` : '' };
}

function examCard(x) {
    const a = availability(x);
    return `<section class="card exam-card"><div class="row spread"><div><h2>${esc(x.title)}</h2>
            <p class="muted">${esc(x.description || examTypeLabel(x.examType))}</p></div>
            ${a.action ? `<a class="btn primary" href="#/exam/${x.id}">${a.action}</a>` : ''}</div>
        ${sectionStrip(x.sections)}
        ${a.note ? `<p class="${a.warn ? 'note warn' : 'muted'}">${esc(a.note)}</p>` : ''}</section>`;
}

/* --------------------------------------------------------------- instructions */

async function instructions(id) {
    const d = await student.call('student_home');
    const x = d.exams.find(e => e.id === id);
    if (!x || !availability(x).action) { location.replace('#/'); return; }
    const resumed = Boolean(x.openAttempt);
    const total = x.sections.reduce((n, s) => n + s.count, 0);
    const minutes = Math.round(x.sections.reduce((n, s) => n + s.durationSeconds, 0) / 60);
    const [s0] = x.sections, last = x.sections.at(-1), w = x.fullscreenWarnings;
    const blocked = x.fullscreenRequired && !fullscreenSupported();
    const sameMarks = x.sections.every(s => s.marksCorrect === s0.marksCorrect && s.marksNegative === s0.marksNegative);

    frame(`<section class="card stack"><div><p class="muted">${resumed ? 'Resume' : 'Instructions'}</p><h1>${esc(x.title)}</h1></div>
        ${sectionStrip(x.sections)}
        <ul class="rules">
            <li><b>${total} questions in ${minutes} minutes.</b> Each section has its own clock. When it ends, the section closes and the next one opens by itself.</li>
            <li>You cannot move to the next section early, return to a finished one, or carry time over.</li>
            <li>${sameMarks ? `Each correct answer earns ${Number(s0.marksCorrect)} mark. Each wrong answer costs ${Number(s0.marksNegative)}.` : 'Marks differ by section and are shown above each question. Wrong answers lose marks.'} Unanswered questions cost nothing.</li>
            ${x.fullscreenRequired ? `<li><b>Stay in full screen.</b> ${w ? `Leaving it, or reloading the page, gives a warning. After ${w} warning${w === 1 ? '' : 's'}, leaving again submits your paper.` : 'Leaving it submits your paper.'}</li>` : ''}
            <li>The clock starts when you begin and does not stop, even if you close the page. If that happens, sign in again to continue.</li>
            <li>Answers are saved as you choose them. If your internet drops, keep working. You can submit from ${esc(last.name)}, or the paper submits itself when time ends.</li>
        </ul>
        ${blocked ? '<p class="note bad">This browser cannot show full screen, which this exam requires. Use Chrome or Edge on a computer or Android phone. iPhones do not support it.</p>' : ''}
        <p class="form-error" role="alert" hidden></p>
        <div class="row"><a class="btn" href="#/">Back</a><button class="btn primary" id="begin" ${blocked ? 'disabled' : ''}>${resumed ? 'Continue paper' : 'Start paper'}</button></div></section>`);

    $('#begin').onclick = async e => {
        const btn = e.target, error = $('.form-error');
        btn.disabled = true; error.hidden = true;
        try {
            if (x.fullscreenRequired) {
                await enterFullscreen().catch(() => { throw new Error('Full screen was blocked. Click again and allow it if your browser asks.'); });
            }
            const data = await student.call('start_attempt', { p_exam_id: id });
            if (data.finished) { leaveFullscreen(); location.hash = `#/result/${data.attemptId}`; return; }
            inExam = true;
            sessionStorage.setItem('mock.running', id);
            runExam(app, data, { resumed, finished });
        } catch (err) {
            leaveFullscreen();
            if (err.code === 'SESSION_EXPIRED') { student.forget(); return signIn('Please sign in again to continue.'); }
            error.textContent = err.message; error.hidden = false; btn.disabled = false;
        }
    };
}
const leaveFullscreen = () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); };

/** After a reload in the middle of a paper, go straight back into it. */
async function resumeAfterReload(id) {
    const data = await student.call('start_attempt', { p_exam_id: id });
    if (data.finished) { location.hash = `#/result/${data.attemptId}`; return; }
    inExam = true;
    runExam(app, data, { resumed: true, finished });
}

/* --------------------------------------------------------- after the last answer */

function finished(attemptId) {
    inExam = false;
    sessionStorage.removeItem('mock.running');
    history.replaceState(null, '', `#/result/${attemptId}`);
    route();
}

/** Delivers finished papers, retrying until the server has them. */
async function sending() {
    frame(`<section class="card narrow center"><h1>Submitting your paper…</h1><p id="sendNote">This takes a moment.</p></section>`);
    try {
        await deliverUnsent();
        route();
    } catch (e) {
        if (e.code === 'SESSION_EXPIRED') { student.forget(); return signIn('Your paper is saved on this device. Sign in again to submit it.'); }
        $('#sendNote').innerHTML = `<b>Not submitted yet.</b> ${esc(e.message)} Your answers are safe on this device. Keep this page open; it tries again every few seconds.`;
        retry = setTimeout(route, 5000);
    }
}

async function result(id) {
    const r = await student.call('get_result', { p_attempt_id: id });
    if (r.mode === 'hidden') {
        return frame(`<section class="card narrow center"><h1>Paper submitted</h1><p>${esc(r.exam.title)}</p>
            <p class="muted">Your instructor will release the results later.</p><p><a class="btn primary" href="#/">Back to exams</a></p></section>`);
    }
    frame('<div class="row"><a class="btn small" href="#/">Back to exams</a></div><div id="report" class="stack"></div>');
    renderReport($('#report'), r);
}

/* ---------------------------------------------------------------------- start */

window.addEventListener('hashchange', route);
window.addEventListener('online', () => { if (student.current && !inExam && unsentPapers(student.current.rollNo).length) route(); });
const running = sessionStorage.getItem('mock.running');
if (configured && running && student.current && !unsentPapers(student.current.rollNo).length) {
    resumeAfterReload(running).catch(e => { sessionStorage.removeItem('mock.running'); if (!e.offline) toast(e.message, 'bad'); route(); });
} else route();
