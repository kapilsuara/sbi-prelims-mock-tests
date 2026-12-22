/* Instructor portal shell: sign-in, navigation and routing.
   Pages:  #/results[/<examId>]  #/report/<attemptId>  #/exams  #/exam/<id>  #/students */
import { configured, admin } from '../shared/backend.js';
import { $, esc, NOT_CONFIGURED } from '../shared/ui.js';
import { resultsPage, reportPage } from './results.js';
import { examsPage, examPage } from './exams.js';
import { studentsPage } from './students.js';

const PAGES = { results: resultsPage, report: reportPage, exams: examsPage, exam: examPage, students: studentsPage };
const NAV = [['results', 'Results'], ['exams', 'Exams'], ['students', 'Students']];
const app = $('#app');
let cleanup = null, visit = 0;

async function route() {
    if (cleanup) { cleanup(); cleanup = null; }
    if (!configured) { app.innerHTML = NOT_CONFIGURED; return; }
    if (!admin.email) return signIn();
    const [, name = 'results', id] = location.hash.split('/');
    const page = PAGES[name] ? name : 'results';
    const mine = ++visit;
    const active = { report: 'results', exam: 'exams' }[page] || page;
    app.innerHTML = `<header class="topbar"><a class="brand" href="#/results">SBI Prelims <span>Instructor</span></a>
        <nav aria-label="Main">${NAV.map(([k, label]) => `<a href="#/${k}" class="${k === active ? 'on' : ''}" ${k === active ? 'aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
        <div class="who"><span>${esc(admin.email)}</span><button class="link" id="signOut">Sign out</button></div></header>
        <main class="page" id="page"><p class="empty">Loading…</p></main>
        <footer class="foot">Independent practice platform. Not affiliated with or endorsed by State Bank of India.</footer>`;
    $('#signOut').onclick = async () => { await admin.signOut(); route(); };
    window.scrollTo(0, 0);
    // Each page draws into its own element, so a slow page cannot overwrite the next one.
    const el = document.createElement('div');
    el.className = 'stack';
    try {
        const done = await PAGES[page](el, id);
        if (mine !== visit) { if (done) done(); return; }
        cleanup = done || null;
        $('#page').replaceChildren(el);
    } catch (e) {
        if (mine !== visit) return;
        if (e.code === 'SESSION_EXPIRED') return signIn(e.message);
        $('#page').innerHTML = `<div class="card stack"><h1>Something went wrong</h1><p>${esc(e.message)}</p><div><button class="btn primary">Try again</button></div></div>`;
        $('#page button').onclick = route;
    }
}

function signIn(notice) {
    app.innerHTML = `<main class="login card"><form><div><h1>Instructor sign in</h1><p class="muted">SBI Prelims mock tests</p></div>
        ${notice ? `<p class="note">${esc(notice)}</p>` : ''}
        <label class="field">Email<input name="email" type="email" autocomplete="username" required autofocus></label>
        <label class="field">Password<input name="password" type="password" autocomplete="current-password" required></label>
        <p class="form-error" role="alert" hidden></p><button class="btn primary">Sign in</button></form></main>`;
    const form = $('form');
    form.onsubmit = async e => {
        e.preventDefault();
        const btn = $('button', form), error = $('.form-error', form);
        btn.disabled = true; error.hidden = true;
        try { await admin.signIn(form.email.value.trim(), form.password.value); route(); }
        catch (err) { error.textContent = err.message; error.hidden = false; btn.disabled = false; }
    };
}

window.addEventListener('hashchange', route);
route();
