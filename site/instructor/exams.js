/* Exams: create from a pattern or a paper file, edit settings, sections,
   questions and shared passages, publish. */
import { admin } from '../shared/backend.js';
import { $, $$, esc, fmtDate, optionLetter, plainText, safeHtml, sectionStrip, toast, dialog, confirmDialog, download } from '../shared/ui.js';
import { EXAM_TYPES, examTypeLabel, topicsFor } from '../shared/exam-types.js';

const STATUS = { draft: ['', 'Draft'], published: ['good', 'Published'], closed: ['warn', 'Closed'] };
const RESULTS = [['full', 'Score and full solutions'], ['score', 'Score only'], ['hidden', 'Nothing until released']];
const tag = s => `<span class="tag ${STATUS[s][0]}">${STATUS[s][1]}</span>`;
const toSection = s => ({ name: s.name, count: s.question_count, durationSeconds: s.duration_seconds, marksCorrect: Number(s.marks_correct), marksNegative: Number(s.marks_negative) });

/* ----------------------------------------------------------------- the list */

export async function examsPage(el) {
    const load = async () => {
        const exams = await admin.list('exams', 'select=*,exam_sections(*),attempts(count)&order=created_at.desc');
        el.innerHTML = `<div class="page-head"><h1>Exams</h1><div class="row"><button class="btn" data-act="import">Import paper file</button><button class="btn primary" data-act="new">New exam</button></div></div>
            ${exams.map(x => `<section class="card stack"><div class="row spread"><div><h2><a href="#/exam/${x.id}">${esc(x.title)}</a> ${tag(x.status)}</h2>
                <p class="muted">${esc(examTypeLabel(x.exam_type))} · created ${fmtDate(x.created_at)} · ${x.attempts[0].count} attempt${x.attempts[0].count === 1 ? '' : 's'}</p></div>
                <div class="row"><a class="btn small" href="#/results/${x.id}">Results</a><a class="btn small primary" href="#/exam/${x.id}">Edit</a></div></div>
                ${sectionStrip(x.exam_sections.sort((a, b) => a.position - b.position).map(toSection))}</section>`).join('')
            || '<div class="card empty">No exams yet. Import a paper file, or start a new exam and type in the questions.</div>'}`;
    };
    el.addEventListener('click', async e => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'new') newExam();
        if (act === 'import') importPaper();
    });
    await load();
}

function newExam() {
    const choices = Object.entries(EXAM_TYPES).flatMap(([type, t]) => t.variants.map((v, i) => [`${type}|${i}`, `${t.label}: ${v.label}`]));
    return dialog({
        title: 'New exam', buttons: [['Cancel', '', ''], ['Create draft', 'ok', 'primary']],
        body: `<label class="field">Title<input name="title" maxlength="120" required placeholder="SBI PO Prelims – Mock 2"></label>
            <label class="field">Pattern<select name="pattern">${choices.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select><small>You can change section sizes, times and marks later.</small></label>`,
        onSubmit: async f => {
            const [type, i] = f.pattern.value.split('|');
            const id = await admin.call('admin_import_paper', { p: { examType: type, title: f.title.value.trim(),
                sections: EXAM_TYPES[type].variants[i].sections.map(({ topics, ...s }) => ({ ...s, questions: [] })) } });
            location.hash = `#/exam/${id}`;
        }
    });
}

function importPaper() {
    return dialog({
        title: 'Import paper file', buttons: [['Cancel', '', ''], ['Import as draft', 'ok', 'primary']],
        body: `<label class="field">Paper file (.json)<input type="file" name="file" accept=".json,application/json" required><small>The format is described in docs/PAPER_FORMAT.md. Export any exam to get an example.</small></label>`,
        onSubmit: async f => {
            let p;
            try { p = JSON.parse(await f.file.files[0].text()); } catch { throw new Error('This file is not valid JSON.'); }
            if (!p || !p.title || !Array.isArray(p.sections) || !p.sections.length) throw new Error('This file is not a paper: it needs a title and sections.');
            const id = await admin.call('admin_import_paper', { p });
            toast('Paper imported as a draft. Check it, then publish.');
            location.hash = `#/exam/${id}`;
        }
    });
}

/* ------------------------------------------------------------------ one exam */

export async function examPage(el, id) {
    let exam, sections, passages, questions, attempts, open = 0;

    const load = async () => {
        const [row] = await admin.list('exams', `select=*,exam_sections(*),passages(*),attempts(count)&id=eq.${encodeURIComponent(id)}`);
        if (!row) throw new Error('This exam no longer exists.');
        exam = row;
        attempts = row.attempts[0].count;
        sections = row.exam_sections.sort((a, b) => a.position - b.position);
        passages = row.passages;
        questions = await admin.list('questions', `select=*&section_id=in.(${sections.map(s => s.id).join(',')})&order=position,id`);
        draw();
    };
    const inSection = s => questions.filter(q => q.section_id === s.id);

    const draw = () => {
        const s = sections[open], list = inSection(s);
        const before = sections.slice(0, open).reduce((n, x) => n + inSection(x).length, 0);
        el.innerHTML = `<div class="row"><a class="btn small" href="#/exams">All exams</a></div>
            <div class="page-head"><div><h1>${esc(exam.title)} ${tag(exam.status)}</h1><p class="muted">${exam.status === 'published' ? 'Students can see and take this exam.' : exam.status === 'closed' ? 'Students can no longer start this exam.' : 'Only instructors can see this exam.'}</p></div>
                <div class="row">${exam.status === 'published' ? '<button class="btn" data-act="status" data-to="closed">Close exam</button>' : '<button class="btn primary" data-act="status" data-to="published">Publish</button>'}
                <button class="btn" data-act="settings">Settings</button><button class="btn" data-act="export">Export</button><button class="btn" data-act="duplicate">Duplicate</button><button class="btn quiet-danger" data-act="delete">Delete</button></div></div>
            ${attempts ? `<p class="note warn">Students have already taken this exam. If you correct an answer key or a section's marks, their scores update automatically.</p>` : ''}
            <section class="card stack"><div class="row spread"><h2>Sections</h2><button class="btn small" data-act="sections">Edit sections</button></div>${sectionStrip(sections.map(toSection))}</section>
            <section class="card"><div class="chips">${sections.map((x, i) => { const n = inSection(x).length; return `<button class="chip ${i === open ? 'on' : ''}" data-open="${i}" aria-pressed="${i === open}">${esc(x.name)} (${n} of ${x.question_count})</button>`; }).join('')}</div>
                <div class="row spread"><p class="muted">${list.length < s.question_count ? `Add ${s.question_count - list.length} more to complete this section.` : list.length > s.question_count ? `${list.length - s.question_count} too many for this section.` : 'This section is complete.'}</p>
                <div class="row"><button class="btn small" data-act="passages">Shared passages (${passages.length})</button><button class="btn small primary" data-act="q-new">Add question</button></div></div>
                ${list.map((q, i) => `<div class="q-item"><b>${before + i + 1}</b><div><div>${esc(shorten(plainText(q.body), 180))}</div>
                    <small class="muted">${esc(q.topic || 'No topic')} · answer ${q.correct_option}${q.passage_id ? ' · uses a passage' : ''}${q.explanation ? '' : ' · no solution'}</small></div>
                    <div class="row"><button class="btn small" data-act="q-up" data-id="${q.id}" ${i ? '' : 'disabled'} aria-label="Move question up">↑</button><button class="btn small" data-act="q-edit" data-id="${q.id}">Edit</button>
                    <button class="btn small quiet-danger" data-act="q-delete" data-id="${q.id}">Delete</button></div></div>`).join('') || '<p class="empty">No questions in this section yet.</p>'}
            </section>`;
    };

    const actions = {
        settings: async () => { await settings(exam); },
        sections: async () => { await editSections(sections); },
        passages: async () => { await editPassages(exam.id, passages); },
        status: async b => {
            await admin.call('admin_set_exam_status', { p_exam_id: exam.id, p_status: b.dataset.to });
            toast(b.dataset.to === 'published' ? 'Published. Students can take it now.' : 'Closed. Papers already running can still finish.');
        },
        export: async () => download(`${exam.title}.json`.replace(/[\\/:*?"<>|]/g, '-'), JSON.stringify(toPaper(), null, 1), 'application/json'),
        duplicate: async () => {
            const copy = await admin.call('admin_import_paper', { p: { ...toPaper(), title: `${exam.title} (copy)`.slice(0, 120) } });
            toast('Copied as a new draft.');
            location.hash = `#/exam/${copy}`;
            return false;
        },
        delete: async () => {
            if (!await confirmDialog('Delete this exam?', attempts ? `All questions and ${attempts} student attempt(s) are deleted permanently. To keep the results, close the exam instead.` : 'All its questions are deleted permanently.', 'Delete exam', true)) return false;
            await admin.remove('exams', exam.id);
            toast('Exam deleted.');
            location.hash = '#/exams';
            return false;
        },
        'q-new': async () => { await editQuestion({ section: sections[open], position: Math.max(0, ...inSection(sections[open]).map(q => q.position)) + 1, passages }); },
        'q-edit': async b => { await editQuestion({ section: sections[open], q: questions.find(q => q.id === b.dataset.id), passages }); },
        'q-up': async b => {
            const list = inSection(sections[open]), i = list.findIndex(q => q.id === b.dataset.id);
            [list[i - 1], list[i]] = [list[i], list[i - 1]];
            for (const [k, q] of list.entries()) if (q.position !== k + 1) await admin.update('questions', q.id, { position: k + 1 });
        },
        'q-delete': async b => {
            if (!await confirmDialog('Delete this question?', 'The question and its solution are deleted permanently.', 'Delete question', true)) return false;
            await admin.remove('questions', b.dataset.id).catch(e => { throw e.code === '23503' ? new Error('Students have answered this question, so it cannot be deleted. Edit it instead.') : e; });
        }
    };
    el.addEventListener('click', async e => {
        const b = e.target.closest('[data-act], [data-open]');
        if (!b) return;
        if (b.dataset.open) { open = Number(b.dataset.open); draw(); return; }
        b.disabled = true;
        try { if (await actions[b.dataset.act](b) !== false) await load(); }
        catch (err) { toast(err.message, 'bad'); await load().catch(() => {}); }
        finally { b.disabled = false; }
    });

    function toPaper() {
        return {
            format: 'mock-paper/1', examType: exam.exam_type, title: exam.title, description: exam.description || undefined,
            maxAttempts: exam.max_attempts, resultsMode: exam.results_mode, fullscreenRequired: exam.fullscreen_required, fullscreenWarnings: exam.fullscreen_warnings,
            passages: Object.fromEntries(passages.map(p => [p.id, { title: p.title, body: p.body }])),
            sections: sections.map(s => ({ ...toSection(s), questions: inSection(s).map(q => ({ topic: q.topic || undefined, passage: q.passage_id || undefined,
                body: q.body, options: q.options, correct: q.correct_option, explanation: q.explanation || undefined })) }))
        };
    }
    await load();
}

const shorten = (t, n) => t.length > n ? `${t.slice(0, n - 1)}…` : t;

/* ------------------------------------------------------------------- dialogs */

// datetime-local works in local time without a zone; the database stores UTC.
const toLocal = iso => iso ? new Date(new Date(iso) - new Date(iso).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
const fromLocal = v => v ? new Date(v).toISOString() : null;

const settings = x => dialog({
    title: 'Exam settings', buttons: [['Cancel', '', ''], ['Save', 'ok', 'primary']],
    body: `<label class="field">Title<input name="title" value="${esc(x.title)}" maxlength="120" required></label>
        <label class="field">Description<input name="description" value="${esc(x.description || '')}" maxlength="300"></label>
        <div class="grid-2"><label class="field">Opens<input type="datetime-local" name="opens" value="${toLocal(x.opens_at)}"><small>Empty: as soon as it is published</small></label>
        <label class="field">Closes<input type="datetime-local" name="closes" value="${toLocal(x.closes_at)}"><small>No new starts after this</small></label>
        <label class="field">Attempts per student<input type="number" name="max" min="1" max="50" value="${x.max_attempts}" required></label>
        <label class="field">Students see after submitting<select name="mode">${RESULTS.map(([v, l]) => `<option value="${v}" ${v === x.results_mode ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
        <label class="check"><input type="checkbox" name="fs" ${x.fullscreen_required ? 'checked' : ''}> Require full screen</label>
        <label class="field">Full-screen warnings before the paper is submitted<input type="number" name="warnings" min="0" max="20" value="${x.fullscreen_warnings}" required><small>iPhones cannot use full screen. Turn it off if students need to use one.</small></label>`,
    onSubmit: async f => {
        const opens = fromLocal(f.opens.value), closes = fromLocal(f.closes.value);
        if (opens && closes && closes <= opens) throw new Error('The closing time must be after the opening time.');
        await admin.update('exams', x.id, { title: f.title.value.trim(), description: f.description.value.trim() || null, opens_at: opens, closes_at: closes,
            max_attempts: Number(f.max.value), results_mode: f.mode.value, fullscreen_required: f.fs.checked, fullscreen_warnings: Number(f.warnings.value) });
    }
});

const editSections = sections => dialog({
    title: 'Edit sections', wide: true, buttons: [['Cancel', '', ''], ['Save', 'ok', 'primary']],
    body: `<p class="muted">Sections run in this order. New times apply to papers started after you save.</p>${sections.map((s, i) => `<div class="section-row">
        <label class="field">Name<input name="name${i}" value="${esc(s.name)}" required></label>
        <label class="field">Questions<input type="number" name="count${i}" min="1" max="300" value="${s.question_count}" required></label>
        <label class="field">Minutes<input type="number" name="min${i}" min="0.5" max="240" step="0.5" value="${s.duration_seconds / 60}" required></label>
        <label class="field">Marks if correct<input type="number" name="pos${i}" min="0.01" step="0.01" value="${Number(s.marks_correct)}" required></label>
        <label class="field">Marks lost if wrong<input type="number" name="neg${i}" min="0" step="0.01" value="${Number(s.marks_negative)}" required></label></div>`).join('')}`,
    onSubmit: async f => {
        for (const [i, s] of sections.entries()) {
            const v = k => f[`${k}${i}`].value;
            await admin.update('exam_sections', s.id, { name: v('name').trim(), question_count: Number(v('count')), duration_seconds: Math.round(v('min') * 60), marks_correct: Number(v('pos')), marks_negative: Number(v('neg')) });
        }
    }
});

/* Text boxes accept plain text or simple HTML. Plain text is escaped, so
   "x < y" is safe to type; line breaks are kept either way. */
const HAS_TAG = /<\/?(p|br|b|strong|i|em|u|sup|sub|span|div|ul|ol|li|table|t[rhd]|thead|tbody|svg|img)\b[^>]*>/i;
const toHtml = t => HAS_TAG.test(t) ? t.trim() : esc(t.trim()).replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\r?\n/g, '<br>');
function toText(html) {
    const lines = (html || '').replace(/<br\s*\/?>/gi, '\n');
    return HAS_TAG.test(lines) ? html : new DOMParser().parseFromString(lines, 'text/html').body.textContent;
}

function editQuestion({ section, q, position, passages }) {
    const options = q ? q.options : ['', '', '', '', ''];
    const topics = topicsFor(section.name);
    return dialog({
        title: q ? 'Edit question' : `New question: ${section.name}`, wide: true, buttons: [['Cancel', '', ''], ['Save question', 'ok', 'primary']],
        body: `<div class="grid-2"><label class="field">Topic<input name="topic" list="topics" value="${esc((q && q.topic) || '')}"><datalist id="topics">${topics.map(t => `<option value="${esc(t)}">`).join('')}</datalist></label>
            <label class="field">Shared passage<select name="passage"><option value="">None</option>${passages.map(p => `<option value="${p.id}" ${q && q.passage_id === p.id ? 'selected' : ''}>${esc(shorten(`${p.title} ${plainText(p.body)}`, 90))}</option>`).join('')}</select><small>Create passages with “Shared passages” first.</small></label></div>
            <label class="field">Question<textarea name="body" rows="4" required>${esc(toText(q && q.body))}</textarea><small>Plain text, or simple HTML for bold text and tables.</small></label>
            <fieldset style="border:0;padding:0;margin:0"><legend class="field" style="margin-bottom:8px">Options. Select the correct one.</legend>${options.map((o, i) => `<div class="option-row"><input type="radio" name="correct" value="${optionLetter(i)}" ${q && q.correct_option === optionLetter(i) ? 'checked' : ''} required aria-label="Option ${optionLetter(i)} is correct"><b>${optionLetter(i)}</b><input name="opt${i}" value="${esc(toText(o))}" required aria-label="Option ${optionLetter(i)}"></div>`).join('')}</fieldset>
            <label class="field">Solution<textarea name="explanation" rows="3">${esc(toText(q && q.explanation))}</textarea></label>
            <div><p class="field">Preview</p><div class="preview rich"></div></div>`,
        onOpen: dlg => {
            const f = $('form', dlg);
            const preview = () => { $('.preview', dlg).innerHTML = `${safeHtml(toHtml(f.body.value))}<ol type="A">${$$('[name^=opt]', f).map(o => `<li>${safeHtml(toHtml(o.value))}</li>`).join('')}</ol>`; };
            f.addEventListener('input', preview);
            preview();
        },
        onSubmit: async f => {
            const row = { topic: f.topic.value.trim() || null, passage_id: f.passage.value || null, body: toHtml(f.body.value), correct_option: f.correct.value,
                options: options.map((_, i) => toHtml(f[`opt${i}`].value)), explanation: toHtml(f.explanation.value) || null };
            if (q) await admin.update('questions', q.id, row); else await admin.insert('questions', { ...row, section_id: section.id, position });
        }
    });
}

async function editPassages(examId, passages) {
    const pick = await dialog({
        title: 'Shared passages', wide: true, buttons: [['Close', '', ''], ['Add passage', 'new', 'primary']],
        body: passages.map(p => `<div class="row spread"><div style="flex:1;min-width:0"><b>${esc(p.title)}</b><br><span class="muted">${esc(shorten(plainText(p.body), 130))}</span></div><button class="btn small" value="${p.id}">Edit</button></div>`).join('')
            || '<p class="empty">Add a comprehension passage, puzzle or data set here, then choose it in each question that uses it.</p>'
    });
    if (!pick) return;
    const p = passages.find(x => x.id === pick);
    await dialog({
        title: p ? 'Edit passage' : 'New passage', wide: true, buttons: [['Cancel', '', ''], ['Save passage', 'ok', 'primary']],
        body: `<label class="field">Heading<input name="heading" required value="${esc(p ? p.title : 'Directions: Read the following and answer the questions.')}"></label>
            <label class="field">Text<textarea name="body" rows="12" required>${esc(toText(p && p.body))}</textarea><small>Plain text, or simple HTML for tables and charts.</small></label><div><p class="field">Preview</p><div class="preview rich"></div></div>`,
        onOpen: dlg => { const f = $('form', dlg), draw = () => { $('.preview', dlg).innerHTML = safeHtml(toHtml(f.body.value)); }; f.addEventListener('input', draw); draw(); },
        onSubmit: f => { const row = { title: f.heading.value.trim(), body: toHtml(f.body.value) }; return p ? admin.update('passages', p.id, row) : admin.insert('passages', { ...row, exam_id: examId }); }
    });
}
