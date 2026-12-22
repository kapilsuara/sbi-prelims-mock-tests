/* The result of one attempt. The student portal and the instructor portal use
   the same view, so both always see the same figures. */
import { $, esc, fmtDate, fmtDuration, fmtMarks, optionLetter, pct, plural, safeHtml, SUBMIT_REASON } from './ui.js';

const OUTCOME = { correct: ['✓', 'Correct'], incorrect: ['✕', 'Incorrect'], skipped: ['–', 'Not answered'] };
const outcomeOf = q => !q.selected ? 'skipped' : q.selected === q.correct ? 'correct' : 'incorrect';

export function renderReport(root, data, { admin = false } = {}) {
    const a = data.attempt;
    const open = a.status !== 'submitted';
    const rows = (data.questions || []).map(q => ({ ...q, outcome: outcomeOf(q) }));
    // An unfinished paper has no stored totals yet, so add up its sections.
    const sum = k => data.sections.reduce((n, s) => n + Number(s[k]), 0);
    const t = open ? { score: sum('score'), max: sum('maxMarks'), attempted: sum('attempted'), correct: sum('correct'), incorrect: sum('incorrect'), total: sum('total') }
        : { score: a.score, max: a.max_marks, attempted: a.attempted, correct: a.correct, incorrect: a.incorrect, total: a.total_questions };

    const tiles = [
        ['Accuracy', `${pct(t.correct, t.attempted)}%`, `${t.correct} of ${t.attempted} answered`],
        ['Attempted', t.attempted, `of ${t.total} questions`],
        ['Correct', t.correct, `${t.incorrect} incorrect`],
        ...(data.rank ? [['Rank', data.rank.position, `of ${plural(data.rank.outOf, 'attempt')}`]] : []),
        ...(open ? [] : [['Time used', fmtDuration(a.duration_seconds), 'on the whole paper']]),
        ...(admin ? [['Full-screen exits', a.fullscreen_exits, a.fullscreen_exits ? 'see log below' : 'none']] : [])
    ];

    root.innerHTML = `
        <section class="card scorecard">
            <div class="score-main">
                <p class="muted">${esc(data.exam.title)}</p>
                <h1>${admin ? `${esc(data.student.name)} <small>${esc(data.student.rollNo)}</small>` : 'Your result'}</h1>
                <p class="score"><strong>${fmtMarks(t.score)}</strong> <span>/ ${fmtMarks(t.max)}</span></p>
                <p class="muted">${open ? `Not submitted yet. Showing answers saved so far; last seen ${fmtDate(a.last_seen_at)}.`
                    : `${esc(SUBMIT_REASON[a.submit_reason] || 'Submitted')} · ${fmtDate(a.submitted_at)}`}</p>
                ${a.late_seconds > 60 ? `<p class="note warn">${admin ? `This paper reached the server ${fmtDuration(a.late_seconds)} after its deadline, usually because the candidate was offline.`
                    : 'Your paper reached the server late because the connection was lost.'}</p>` : ''}
            </div>
            <dl class="tiles">${tiles.map(([k, v, n]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd><small>${esc(n)}</small></div>`).join('')}</dl>
        </section>
        ${sectionTable(data.sections)}
        ${rows.length ? topicTable(rows) + timeChart(rows, data.averages) + `<section class="card" id="solutions"></section>`
            : `<p class="note">Your instructor has chosen to share scores only for this exam. Solutions are not available.</p>`}
        ${admin ? sittingCard(data) : ''}`;
    if (rows.length) solutions($('#solutions', root), rows, data);
}

function sectionTable(sections) {
    return `<section class="card"><h2>Sections</h2><div class="table-scroll"><table>
        <thead><tr><th>Section</th><th class="num">Score</th><th class="num">Attempted</th><th class="num">Correct</th><th class="num">Incorrect</th><th>Accuracy</th><th class="num">Time on questions</th></tr></thead>
        <tbody>${sections.map(s => `<tr><td><b>${esc(s.name)}</b></td><td class="num"><b>${fmtMarks(s.score)}</b> / ${Number(s.maxMarks)}</td>
            <td class="num">${s.attempted} / ${s.total}</td><td class="num">${s.correct}</td><td class="num">${s.incorrect}</td>
            <td>${meter(s.correct, s.attempted)}</td><td class="num">${fmtDuration(s.timeSpent)} / ${fmtDuration(s.durationSeconds)}</td></tr>`).join('')}
        </tbody></table></div></section>`;
}

export const meter = (a, b) => b ? `<span class="meter"><span class="meter-track"><i style="width:${pct(a, b)}%"></i></span>${pct(a, b)}%</span>`
    : '<span class="muted">—</span>';

function topicTable(rows) {
    const topics = new Map();
    for (const q of rows) {
        const key = `${q.section}|${q.topic || 'Other'}`;
        const t = topics.get(key) || { name: q.topic || 'Other', section: q.section, total: 0, attempted: 0, correct: 0, marks: 0, time: 0 };
        t.total++; t.time += q.time;
        if (q.selected) { t.attempted++; t.marks += q.outcome === 'correct' ? Number(q.marksCorrect) : -q.marksNegative; }
        if (q.outcome === 'correct') t.correct++;
        topics.set(key, t);
    }
    return `<section class="card"><h2>Topics</h2><div class="table-scroll"><table>
        <thead><tr><th>Topic</th><th>Section</th><th class="num">Attempted</th><th class="num">Correct</th><th>Accuracy</th><th class="num">Marks</th><th class="num">Avg time</th></tr></thead>
        <tbody>${[...topics.values()].map(t => `<tr><td><b>${esc(t.name)}</b></td><td class="muted">${esc(t.section)}</td><td class="num">${t.attempted} / ${t.total}</td>
            <td class="num">${t.correct}</td><td>${meter(t.correct, t.attempted)}</td><td class="num">${fmtMarks(t.marks)}</td><td class="num">${fmtDuration(t.time / t.total)}</td></tr>`).join('')}
        </tbody></table></div></section>`;
}

function timeChart(rows, averages) {
    const max = Math.max(30, ...rows.map(q => q.time));
    return `<section class="card"><h2>Time per question</h2>
        <p class="legend"><span class="key correct">✓ Correct</span><span class="key incorrect">✕ Incorrect</span><span class="key skipped">– Not answered</span></p>
        <div class="table-scroll"><div class="bars" role="img" aria-label="Time spent on each question; the longest was ${fmtDuration(max)}">
            <span class="bars-max">${fmtDuration(max)}</span>
            ${rows.map((q, i) => `<span class="bar ${q.outcome} ${i && rows[i - 1].section !== q.section ? 'new-section' : ''}"
                title="Q${q.number} · ${esc(q.topic || '')} · ${OUTCOME[q.outcome][1]} · ${fmtDuration(q.time)}${averages && averages[q.id] ? ` (average ${fmtDuration(averages[q.id])})` : ''}">
                <i style="height:${(q.time / max) * 100}%"></i><small>${q.number % 5 === 0 || q.number === 1 ? q.number : ''}</small></span>`).join('')}
        </div></div></section>`;
}

function solutions(root, rows, data) {
    const FILTERS = [['all', 'All', () => true], ['correct', 'Correct', q => q.outcome === 'correct'],
        ['incorrect', 'Incorrect', q => q.outcome === 'incorrect'], ['skipped', 'Not answered', q => q.outcome === 'skipped'],
        ['marked', 'Marked for review', q => q.status.startsWith('marked')]];
    const sections = [...new Set(rows.map(q => q.section))];
    let filter = 'all', section = sections[0];

    const draw = () => {
        const inSection = rows.filter(q => q.section === section);
        const list = inSection.filter(FILTERS.find(f => f[0] === filter)[2]);
        let lastPassage = null;
        root.innerHTML = `<h2>Questions and solutions</h2>
            <div class="chips">${sections.map(s => `<button class="chip ${s === section ? 'on' : ''}" data-section="${esc(s)}" aria-pressed="${s === section}">${esc(s)}</button>`).join('')}</div>
            <div class="chips">${FILTERS.map(([k, label, fn]) => `<button class="chip ${k === filter ? 'on' : ''}" data-filter="${k}" aria-pressed="${k === filter}">${label} (${inSection.filter(fn).length})</button>`).join('')}</div>
            ${list.map(q => {
                const p = q.passageId && q.passageId !== lastPassage ? data.passages[q.passageId] : null;
                lastPassage = q.passageId || lastPassage;
                return `${p ? `<details class="shared" open><summary>${esc(p.title)}</summary><div class="rich">${safeHtml(p.body)}</div></details>` : ''}${solution(q, data.averages)}`;
            }).join('') || '<p class="empty">No questions here.</p>'}`;
    };
    root.addEventListener('click', e => {
        const b = e.target.closest('.chip');
        if (!b) return;
        if (b.dataset.section) section = b.dataset.section; else filter = b.dataset.filter;
        draw();
    });
    draw();
}

function solution(q, averages) {
    const marks = q.outcome === 'correct' ? `+${Number(q.marksCorrect)}` : q.outcome === 'incorrect' ? `−${Number(q.marksNegative)}` : '0';
    return `<article class="solution">
        <header><b>Q${q.number}</b><span class="tag ${q.outcome}">${OUTCOME[q.outcome].join(' ')} · ${marks}</span>
            <span class="muted">${esc(q.topic || '')} · ${fmtDuration(q.time)}${averages && averages[q.id] ? ` (average ${fmtDuration(averages[q.id])})` : ''}</span></header>
        <div class="rich">${safeHtml(q.body)}</div>
        <ul class="answers">${q.options.map((o, i) => {
            const L = optionLetter(i), right = L === q.correct, mine = L === q.selected;
            return `<li class="${right ? 'right' : mine ? 'wrong' : ''}"><b>${L}</b><span class="rich">${safeHtml(o)}</span>${right || mine ? `<em>${[right && 'Correct answer', mine && 'Chosen'].filter(Boolean).join(' · ')}</em>` : ''}</li>`;
        }).join('')}</ul>
        ${q.explanation ? `<div class="explain rich"><b>Solution</b> ${safeHtml(q.explanation)}</div>` : ''}
    </article>`;
}

function sittingCard({ attempt: a, device, questions }) {
    const number = new Map((questions || []).map(q => [q.id, q.number]));
    const label = { exit: 'Left full screen', reload: 'Page reloaded or reopened', return: 'Returned to full screen' };
    const log = Array.isArray(a.fullscreen_log) ? a.fullscreen_log : [];
    return `<section class="card"><h2>Sitting details</h2>
        <dl class="facts"><dt>Started</dt><dd>${fmtDate(a.started_at)}</dd><dt>Submitted</dt><dd>${fmtDate(a.submitted_at)}</dd>
            <dt>IP address</dt><dd>${esc(device.ip || '—')}</dd><dt>Browser</dt><dd>${esc(device.userAgent || '—')}</dd></dl>
        ${log.length ? `<h3>Full-screen log</h3><div class="table-scroll"><table><thead><tr><th>Time</th><th>Event</th><th>On question</th></tr></thead>
            <tbody>${log.map(e => `<tr><td>${new Date(e.at).toLocaleTimeString()}</td><td>${label[e.kind] || esc(e.kind)}</td><td>${number.get(e.questionId) ?? '—'}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </section>`;
}

