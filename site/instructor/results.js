/* Results of one exam (live sittings, scores, weak questions) and one candidate's report. */
import { admin } from '../shared/backend.js';
import { $, esc, fmtDate, fmtDuration, fmtMarks, pct, plural, plainText, toast, confirmDialog, download, toCsv, SUBMIT_REASON } from '../shared/ui.js';
import { renderReport, meter } from '../shared/report.js';

const STATE = {
    live: ['good', 'Writing now'], left: ['warn', 'Tab closed or hidden'], lost: ['warn', 'Connection lost'],
    'time-over': ['bad', 'Time over, not submitted'], submitted: ['info', 'Submitted']
};
const REFRESH_MS = 20000;

export async function resultsPage(el, id) {
    const exams = await admin.list('exams', 'select=id,title,status&order=created_at.desc');
    if (!exams.length) {
        el.innerHTML = '<h1>Results</h1><div class="card empty">Results appear here once you publish an exam and students take it. <a href="#/exams">Create an exam</a></div>';
        return;
    }
    const exam = exams.find(e => e.id === id) || exams.find(e => e.status === 'published') || exams[0];
    let data, sort = { key: 'startedAt', dir: -1 }, query = '';

    el.innerHTML = `<div class="page-head"><h1>Results</h1><div class="row">
            <select class="picker" aria-label="Exam">${exams.map(e => `<option value="${e.id}" ${e.id === exam.id ? 'selected' : ''}>${esc(e.title)}</option>`).join('')}</select>
            <button class="btn" data-act="csv">Download CSV</button></div></div>
        <div id="summary" class="stack"></div>
        <section class="card"><div class="row spread"><h2>Candidates</h2><input class="search" type="search" placeholder="Search name, roll number or batch" aria-label="Search candidates"></div><div id="rows"></div></section>
        <section class="card" id="hard"></section>`;

    const load = async () => { data = await admin.call('admin_exam_results', { p_exam_id: exam.id }); draw(); };
    const draw = () => { $('#summary', el).innerHTML = summary(data); drawRows(); $('#hard', el).innerHTML = hardest(data.questions); };
    const drawRows = () => { $('#rows', el).innerHTML = table(data.attempts, sort, query, el); };

    $('.picker', el).onchange = e => { location.hash = `#/results/${e.target.value}`; };
    $('.search', el).oninput = e => { query = e.target.value.trim().toLowerCase(); drawRows(); };
    el.addEventListener('click', async e => {
        const b = e.target.closest('[data-act], [data-sort], tr.click');
        if (!b) return;
        if (b.dataset.sort) {
            sort = { key: b.dataset.sort, dir: sort.key === b.dataset.sort ? -sort.dir : -1 };
            drawRows();
        } else if (b.dataset.act === 'csv') {
            download(`${exam.title}.csv`.replace(/[\\/:*?"<>|]/g, '-'), csv(data.attempts), 'text/csv');
        } else if (b.dataset.act === 'delete') {
            const a = data.attempts.find(x => x.id === b.dataset.id);
            if (await confirmDialog('Delete this attempt?', `${a.name}'s answers and score for this attempt are deleted permanently. They can then take the exam again.`, 'Delete attempt', true)) {
                try { await admin.remove('attempts', a.id); toast('Attempt deleted.'); await load(); } catch (err) { toast(err.message, 'bad'); }
            }
        } else if (b.matches('tr.click') && !e.target.closest('a')) {
            location.hash = `#/report/${b.dataset.id}`;
        }
    });

    await load();
    const timer = setInterval(() => { if (!document.hidden) load().catch(() => {}); }, REFRESH_MS);
    return () => clearInterval(timer);
}

function summary({ attempts, sections }) {
    const done = attempts.filter(a => a.state === 'submitted'), open = attempts.filter(a => a.state !== 'submitted');
    const max = done.length ? Number(done[0].maxMarks) : 0;
    const avg = done.reduce((n, a) => n + Number(a.score), 0) / (done.length || 1);
    const tiles = [
        ['Writing now', open.filter(a => a.state === 'live').length, open.length ? `${plural(open.length, 'paper')} not submitted` : 'no papers in progress'],
        ['Submitted', done.length, plural(new Set(done.map(a => a.rollNo)).size, 'student')],
        ['Average score', done.length ? fmtMarks(avg) : '—', max ? `out of ${max}` : ''],
        ['Best score', done.length ? fmtMarks(Math.max(...done.map(a => a.score))) : '—', max ? `out of ${max}` : ''],
        ['Average accuracy', done.length ? `${pct(done.reduce((n, a) => n + a.correct, 0), done.reduce((n, a) => n + a.attempted, 0))}%` : '—', 'correct of answered']
    ];
    return `<dl class="tiles kpis">${tiles.map(([k, v, n]) => `<div><dt>${k}</dt><dd>${v}</dd><small>${n}</small></div>`).join('')}</dl>
        ${done.length ? `<div class="two"><section class="card"><h2>Score spread</h2>${distribution(done, max)}</section>
        <section class="card"><h2>Average by section</h2>${sections.map(s => `<div class="hbar"><div class="row spread"><b>${esc(s.name)}</b><span class="num">${fmtMarks(s.avgScore)} / ${Number(s.maxMarks)}</span></div>
            <span class="meter-track"><i style="width:${Math.max(0, pct(s.avgScore, s.maxMarks))}%"></i></span></div>`).join('')}</section></div>` : ''}`;
}

/** Ten equal bands of the maximum marks; negative totals fall in the first. */
function distribution(done, max) {
    const bands = Array(10).fill(0);
    done.forEach(a => { bands[Math.min(9, Math.max(0, Math.floor((a.score / max) * 10)))]++; });
    const top = Math.max(...bands), edge = i => Math.round((max * i) / 10);
    return `<div class="dist" role="img" aria-label="Number of papers in each score band: ${bands.map((n, i) => `${edge(i)} to ${edge(i + 1)}: ${n}`).join(', ')}">
        ${bands.map((n, i) => `<div title="${edge(i)} to ${edge(i + 1)} marks: ${plural(n, 'paper')}"><b>${n || ''}</b><i style="height:${(n / top) * 140}px"></i>${edge(i)}</div>`).join('')}</div>
        <p class="muted">Papers by score. Each bar starts at the mark shown below it.</p>`;
}

function table(attempts, sort, query) {
    const COLS = [['name', 'Candidate'], ['state', 'Status'], ['score', 'Score', 1], ['correct', 'Correct / answered', 1], ['duration', 'Time', 1], ['fullscreenExits', 'Full-screen exits', 1], ['startedAt', 'Started']];
    const list = attempts.filter(a => !query || `${a.name} ${a.rollNo} ${a.batch || ''}`.toLowerCase().includes(query))
        .sort((a, b) => {
            const [x, y] = [a[sort.key], b[sort.key]];
            return sort.dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y)));
        });
    if (!list.length) return `<p class="empty">${attempts.length ? 'No candidate matches your search.' : 'No one has started this exam yet.'}</p>`;
    return `<div class="table-scroll"><table><thead><tr>${COLS.map(([k, label, num]) => `<th class="${num ? 'num' : ''}" aria-sort="${sort.key === k ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}"><button data-sort="${k}">${label}${sort.key === k ? (sort.dir > 0 ? ' ↑' : ' ↓') : ''}</button></th>`).join('')}<th></th></tr></thead>
        <tbody>${list.map(a => {
            const [cls, label] = STATE[a.state], done = a.state === 'submitted';
            return `<tr class="click" data-id="${a.id}"><td><a href="#/report/${a.id}"><b>${esc(a.name)}</b></a><br><span class="muted">${esc(a.rollNo)}${a.batch ? ` · ${esc(a.batch)}` : ''}</span></td>
                <td><span class="tag ${cls}">${label}</span>${done && a.submitReason !== 'candidate' ? `<br><small class="muted">${esc(SUBMIT_REASON[a.submitReason])}</small>` : ''}${a.lateSeconds > 60 ? `<br><small class="muted">Arrived ${fmtDuration(a.lateSeconds)} late</small>` : ''}</td>
                <td class="num">${done ? `<b>${fmtMarks(a.score)}</b>` : '—'}</td><td class="num">${done ? `${a.correct} / ${a.attempted}` : `${a.answered} answered`}</td>
                <td class="num">${done ? fmtDuration(a.duration) : '—'}</td><td class="num">${a.fullscreenExits}</td><td>${fmtDate(a.startedAt)}</td>
                <td><button class="btn small quiet-danger" data-act="delete" data-id="${a.id}" aria-label="Delete attempt by ${esc(a.name)}">Delete</button></td></tr>`;
        }).join('')}</tbody></table></div>`;
}

function hardest(questions) {
    const ranked = questions.filter(q => q.correct < q.answered).sort((a, b) => a.correct / a.answered - b.correct / b.answered || b.answered - a.answered).slice(0, 10);
    return `<h2>Hardest questions</h2>${ranked.length ? `<div class="table-scroll"><table><thead><tr><th class="num">No.</th><th>Question</th><th>Topic</th><th>Answered correctly</th><th class="num">Answered by</th><th class="num">Avg time</th></tr></thead>
        <tbody>${ranked.map(q => { const t = plainText(q.body); return `<tr><td class="num"><b>${q.number}</b></td><td>${esc(t.length > 90 ? t.slice(0, 88) + '…' : t)}</td><td>${esc(q.topic || '—')}</td><td>${meter(q.correct, q.answered)}</td><td class="num">${q.answered}</td><td class="num">${fmtDuration(q.avgTime)}</td></tr>`; }).join('')}</tbody></table></div>`
        : '<p class="empty">Questions that candidates get wrong appear here.</p>'}`;
}

function csv(attempts) {
    return toCsv([['Name', 'Roll number', 'Batch', 'Status', 'Score', 'Max marks', 'Attempted', 'Correct', 'Incorrect', 'Time (seconds)', 'Full-screen exits', 'Started', 'Submitted', 'How it ended'],
        ...attempts.map(a => { const d = a.state === 'submitted'; return [a.name, a.rollNo, a.batch, STATE[a.state][1], d ? a.score : '', d ? a.maxMarks : '', d ? a.attempted : a.answered, d ? a.correct : '', d ? a.incorrect : '', d ? a.duration : '',
            a.fullscreenExits, a.startedAt, a.submittedAt, SUBMIT_REASON[a.submitReason] || '']; })]);
}

export async function reportPage(el, id) {
    const data = await admin.call('admin_attempt_report', { p_attempt_id: id });
    el.innerHTML = `<div class="row spread"><a class="btn small" href="#/results/${data.exam.id}">Back to results</a><button class="btn small">Print or save as PDF</button></div><div class="stack" id="report"></div>`;
    $('button', el).onclick = () => window.print();
    renderReport($('#report', el), data, { admin: true });
}
