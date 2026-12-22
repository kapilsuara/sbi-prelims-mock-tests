/* The exam screen: question, answers, palette and the section clock.
   Sections run in order. A section cannot be left early or reopened, and the
   paper can only be submitted from the last one, as in the real exam. */
import { $, $$, esc, safeHtml, fmtClock, optionLetter, toast, dialog } from '../../shared/ui.js';
import { st, loadAttempt, saveLocal, secondsLeft, sectionAt, elapsed, isLastSection } from './state.js';
import { startSync, stopSync, saveNow } from './sync.js';
import { startProctor, stopProctor } from './proctor.js';

const STATUS = [['answered', 'Answered'], ['not-answered', 'Not answered'], ['not-visited', 'Not visited'],
    ['marked', 'Marked for review'], ['marked-answered', 'Answered and marked (will be evaluated)']];

let root, clockTimer, zoom = 1, watch = 0, onFinish;

const sec = () => st.sections[st.section];
const resp = () => st.responses[st.index];

export function runExam(el, data, { resumed, finished }) {
    root = el;
    onFinish = finished;
    loadAttempt(data);
    if (st.section >= st.sections.length) return finish('timeout');

    root.innerHTML = `<div class="exam">
        <header class="exam-head"><h1>${esc(st.exam.title)}</h1>
            <span class="net" id="net" role="status">Saved</span>
            <div class="who">${esc(data.student.name)}<small>${esc(data.student.rollNo)}</small></div>
            <div class="clock" id="clock"><small>Section time left</small><b role="timer"></b></div></header>
        <div class="sec-tabs" id="tabs"></div>
        <div class="exam-main">
            <main class="exam-work">
                <div class="q-bar"><b id="qNo"></b><span class="marks" id="qMarks"></span>
                    <span class="zoom"><button data-zoom="-1" aria-label="Smaller text">A−</button><button data-zoom="1" aria-label="Larger text">A+</button></span></div>
                <div class="q-split" id="split"></div>
                <div class="actions">
                    <button class="btn" data-act="mark">Mark for review &amp; next</button>
                    <button class="btn" data-act="clear">Clear response</button>
                    <button class="btn palette-toggle" data-act="palette">Questions</button>
                    <button class="btn push" data-act="prev">Previous</button>
                    <button class="btn primary" data-act="next">Save &amp; next</button>
                </div>
            </main>
            <aside class="palette" id="palette" aria-label="Question palette">
                <ul class="counts" id="counts"></ul><h2 id="palTitle"></h2>
                <div class="p-grid" id="grid"></div>
                <div class="p-foot"><button class="btn primary" data-act="submit">Submit paper</button></div>
            </aside>
        </div></div>`;

    root.onclick = onClick;
    root.onchange = e => { if (e.target.name === 'option') choose(e.target.value); };
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('exam:closed', onClosed);

    show(st.index);
    clockTimer = setInterval(tick, 250);
    tick();
    startSync(online => {
        const n = $('#net');
        if (!n) return;
        n.classList.toggle('off', !online);
        n.textContent = online ? 'Saved' : 'Offline: answers kept on this device';
    });
    startProctor({ resumed, tooMany: () => finish('fullscreen') });
}

/* -------------------------------------------------------------- time per question */

function stopWatch() {
    if (watch) resp().time += (Date.now() - watch) / 1000;
    watch = 0;
}
const onVisibility = () => { if (document.hidden) { stopWatch(); saveLocal(); } else watch = Date.now(); };

/* ------------------------------------------------------------------------ clock */

function tick() {
    const now = sectionAt(elapsed());
    if (now >= st.sections.length) return finish('timeout');
    if (now !== st.section) openSection(now);
    const left = secondsLeft();
    $('#clock b').textContent = fmtClock(left);
    $('#clock').classList.toggle('low', left <= 120);
    const gate = $('.gate-clock');
    if (gate) gate.textContent = `${sec().name}: ${fmtClock(left)} left`;
}

function openSection(i) {
    const done = sec().name;
    stopWatch();
    st.section = i;
    $$('dialog').forEach(d => d.dispatchEvent(new Event('cancel')));
    show(sec().start);
    saveNow();
    toast(`Time is over for ${done}. ${sec().name} has started.`);
}

/* ---------------------------------------------------------------------- drawing */

function show(index) {
    stopWatch();
    st.index = index;
    const q = st.questions[index], r = resp(), s = sec();
    r.visits++;
    r.firstVisitedAt = r.firstVisitedAt || Date.now();
    if (r.status === 'not-visited') r.status = 'not-answered';
    if (!document.hidden) watch = Date.now();
    saveLocal();

    $('#qNo').textContent = `Question ${q.number}`;
    $('#qMarks').textContent = `+${Number(s.marksCorrect)} correct, −${Number(s.marksNegative)} wrong`;
    const split = $('#split'), p = st.passages[q.passageId];
    // Keep the passage (and how far it was scrolled) while moving within a set.
    if (split.dataset.passage !== (q.passageId || '') || !split.children.length) {
        split.dataset.passage = q.passageId || '';
        split.classList.toggle('has-passage', Boolean(p));
        split.innerHTML = `${p ? `<section class="q-pane q-passage" tabindex="0" aria-label="Directions"><h2>${esc(p.title)}</h2><div class="rich">${safeHtml(p.body)}</div></section>` : ''}
            <section class="q-pane" id="question"></section>`;
    }
    $('#question').innerHTML = `<div class="rich">${safeHtml(q.body)}</div>
        <fieldset class="options" aria-label="Options">${q.options.map((o, i) => {
            const L = optionLetter(i);
            return `<label><input type="radio" name="option" value="${L}" ${r.selected === L ? 'checked' : ''}><span class="rich">${safeHtml(o)}</span></label>`;
        }).join('')}</fieldset>`;
    $('#question').scrollTop = 0;
    $('[data-act=prev]').disabled = index === s.start;
    drawPalette();
}

function drawPalette() {
    const s = sec();
    const range = st.responses.slice(s.start, s.end + 1);
    $('#counts').innerHTML = STATUS.map(([k, label]) => `<li><span class="pq ${k}">${range.filter(r => r.status === k).length}</span>${label}</li>`).join('');
    $('#palTitle').textContent = s.name;
    $('#grid').innerHTML = range.map((r, i) => {
        const n = st.questions[s.start + i].number;
        return `<button class="pq ${r.status} ${s.start + i === st.index ? 'current' : ''}" data-go="${s.start + i}" aria-label="Question ${n}, ${r.status.replace('-', ' ')}">${n}</button>`;
    }).join('');
    $('#grid .current')?.scrollIntoView({ block: 'nearest' });
    $('#tabs').innerHTML = st.sections.map((x, i) => {
        const note = i < st.section ? 'closed' : i === st.section ? 'open' : i === st.section + 1 ? 'opens next' : 'later';
        return `<button class="sec-tab ${i === st.section ? 'on' : ''}" data-tab="${i}">${esc(x.name)}<small>${note}</small></button>`;
    }).join('');
}

/* ---------------------------------------------------------------------- actions */

function onClick(e) {
    const b = e.target.closest('button');
    if (e.target.classList.contains('palette-shade')) return palette(false);
    if (!b || !st.running) return;
    const { act, go, tab, zoom: z } = b.dataset;
    if (go) { palette(false); show(Number(go)); }
    else if (tab) sectionNotice(Number(tab));
    else if (z) { zoom = Math.min(1.5, Math.max(.85, zoom + .1 * z)); $('#split').style.setProperty('--zoom', zoom); }
    else if (act === 'next') { resp().status = resp().selected ? 'answered' : 'not-answered'; next(); }
    else if (act === 'mark') { resp().status = resp().selected ? 'marked-answered' : 'marked'; next(); }
    else if (act === 'clear') { resp().selected = null; resp().status = 'not-answered'; show(st.index); }
    else if (act === 'prev' && st.index > sec().start) show(st.index - 1);
    else if (act === 'palette') palette(true);
    else if (act === 'submit') { palette(false); submit(); }
}

/* Choosing an option counts at once: a candidate who runs out of time before
   pressing "Save & next" keeps the answer. */
function choose(letter) {
    const r = resp();
    if (r.selected && r.selected !== letter) r.changes++;
    r.selected = letter;
    r.answeredAt = Date.now();
    r.status = r.status.startsWith('marked') ? 'marked-answered' : 'answered';
    saveLocal();
    drawPalette();
}

function next() {
    if (st.index < sec().end) return show(st.index + 1);
    saveLocal();
    drawPalette();
    if (isLastSection()) return submit();
    toast(`Last question of ${sec().name}. Review your answers; the next section opens when this one's time ends.`);
}

function palette(open) {
    $('#palette').classList.toggle('open', open);
    $('.palette-shade', root)?.remove();
    if (open) {
        const shade = Object.assign(document.createElement('button'), { className: 'palette-shade', ariaLabel: 'Close question list' });
        $('.exam', root).append(shade);
    }
}

function sectionNotice(i) {
    if (i < st.section) toast(`${st.sections[i].name} is over and cannot be reopened.`);
    else if (i > st.section) toast(`${st.sections[i].name} opens when the current section's time ends.`);
}

async function submit() {
    if (!isLastSection()) {
        return toast(`You can submit from ${st.sections.at(-1).name}, the last section. It opens when the earlier sections' time ends.`);
    }
    const rows = st.sections.map(s => {
        const r = st.responses.slice(s.start, s.end + 1);
        return `<tr><td>${esc(s.name)}</td><td class="num">${r.filter(x => x.selected).length}</td><td class="num">${r.filter(x => !x.selected).length}</td><td class="num">${r.filter(x => x.status.startsWith('marked')).length}</td></tr>`;
    }).join('');
    const yes = await dialog({ title: 'Submit your paper?', body: `<table><thead><tr><th>Section</th><th class="num">Answered</th><th class="num">Not answered</th><th class="num">Marked</th></tr></thead><tbody>${rows}</tbody></table>
        <p>You cannot change your answers after submitting.</p>`, buttons: [['Keep working', '', ''], ['Submit paper', 'yes', 'primary']] });
    if (yes && st.running) finish('candidate');
}

/* The server already closed this paper, e.g. it was submitted in another tab. */
const onClosed = () => finish('candidate');

function finish(reason) {
    if (!st.running) return;
    stopWatch();
    st.running = false;
    clearInterval(clockTimer);
    stopSync();
    document.removeEventListener('visibilitychange', onVisibility);
    document.removeEventListener('exam:closed', onClosed);
    $$('dialog').forEach(d => d.dispatchEvent(new Event('cancel')));
    root.onclick = root.onchange = null;
    saveLocal(reason);          // marked as finished before anything is sent
    stopProctor();
    onFinish(st.attemptId);
}
