/* Student records: add one or many, reset passwords, disable, delete. */
import { admin } from '../shared/backend.js';
import { $, esc, fmtDate, toast, dialog, confirmDialog, download, toCsv } from '../shared/ui.js';

// No 0/O, 1/l/I: passwords are often read out or copied by hand.
function newPassword() {
    const set = 'abcdefghjkmnpqrstuvwxyz23456789';
    const max = 256 - (256 % set.length);
    let out = '';
    while (out.length < 8) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < max && out.length < 8) out += set[b % set.length];
    return out;
}

export async function studentsPage(el) {
    let rows, query = '';
    el.innerHTML = `<div class="page-head"><h1>Students</h1><button class="btn primary" data-act="add">Add students</button></div>
        <section class="card"><div class="row spread"><input class="search" type="search" placeholder="Search name, roll number or batch" aria-label="Search students"><span class="muted" id="count"></span></div><div id="rows"></div></section>`;

    const load = async () => {
        rows = await admin.list('students', 'select=id,roll_no,full_name,batch,active,created_at,attempts(status,score)&order=roll_no');
        draw();
    };
    const draw = () => {
        const list = rows.filter(s => !query || `${s.full_name} ${s.roll_no} ${s.batch || ''}`.toLowerCase().includes(query));
        $('#count', el).textContent = `${list.length} of ${rows.length}`;
        $('#rows', el).innerHTML = !rows.length ? '<p class="empty">No students yet. Add them here, then give each one their roll number and password.</p>'
            : `<div class="table-scroll"><table><thead><tr><th>Student</th><th>Roll number</th><th>Batch</th><th class="num">Papers taken</th><th>Added</th><th>Access</th><th></th></tr></thead><tbody>${list.map(s => `
                <tr><td><b>${esc(s.full_name)}</b></td><td>${esc(s.roll_no)}</td><td>${esc(s.batch || '—')}</td><td class="num">${s.attempts.filter(a => a.status === 'submitted').length}</td><td>${fmtDate(s.created_at)}</td>
                <td><span class="tag ${s.active ? 'good' : 'bad'}">${s.active ? 'Active' : 'Disabled'}</span></td>
                <td><div class="row"><button class="btn small" data-act="edit" data-id="${s.id}">Edit</button><button class="btn small" data-act="reset" data-id="${s.id}">Reset password</button>
                <button class="btn small quiet-danger" data-act="delete" data-id="${s.id}">Delete</button></div></td></tr>`).join('')}</tbody></table></div>`;
    };

    $('.search', el).oninput = e => { query = e.target.value.trim().toLowerCase(); draw(); };
    el.addEventListener('click', async e => {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        const s = rows.find(x => x.id === b.dataset.id);
        try {
            if (b.dataset.act === 'add') await addStudents();
            if (b.dataset.act === 'edit') await editStudent(s);
            if (b.dataset.act === 'reset') await resetPassword(s);
            if (b.dataset.act === 'delete') {
                if (!await confirmDialog('Delete this student?', `${s.full_name} (${s.roll_no}) and all their results are deleted permanently. To only stop them signing in, edit the student and turn off access.`, 'Delete student', true)) return;
                await admin.remove('students', s.id);
                toast('Student deleted.');
            }
            if (b.dataset.act !== 'reset') await load();
        } catch (err) { toast(err.message, 'bad'); }
    });
    await load();
}

export function parseStudents(text) {
    return text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map((line, i) => {
        const [rollNo, name, batch = ''] = line.split(/\t|,/).map(p => p.trim());
        if (!rollNo || !name) throw new Error(`Line ${i + 1}: write a roll number and a name, separated by a comma.`);
        return { rollNo, name, batch, password: newPassword() };
    });
}

async function addStudents() {
    let added = null;
    await dialog({
        title: 'Add students', buttons: [['Cancel', '', ''], ['Add students', 'add', 'primary']],
        body: `<label class="field">One student per line<textarea name="list" rows="8" required placeholder="SBI001, Asha Verma, Morning batch&#10;SBI002, Rohan Das"></textarea>
            <small>Roll number, name, batch (optional). You can paste these columns from a spreadsheet. A password is created for each student.</small></label>`,
        onSubmit: async form => { const list = parseStudents(form.list.value); await admin.call('admin_add_students', { p_students: list }); added = list; }
    });
    if (added) await showPasswords(added);
}

const showPasswords = list => dialog({
    title: list.length === 1 ? 'Password created' : 'Passwords created', buttons: [['Download CSV', 'csv', ''], ['Done', '', 'primary']],
    body: `<p class="note warn">Save these now. Passwords are stored encrypted and cannot be shown again, only reset.</p>
        <div class="table-scroll"><table><thead><tr><th>Name</th><th>Roll number</th><th>Password</th></tr></thead><tbody>${list.map(s =>
            `<tr><td>${esc(s.name)}</td><td class="creds">${esc(s.rollNo)}</td><td class="creds"><b>${esc(s.password)}</b></td></tr>`).join('')}</tbody></table></div>`
}).then(v => {
    if (v === 'csv') download('student-passwords.csv', toCsv([['Name', 'Roll number', 'Batch', 'Password'], ...list.map(s => [s.name, s.rollNo, s.batch, s.password])]), 'text/csv');
});

async function resetPassword(s) {
    if (!await confirmDialog('Reset password?', `${s.full_name} gets a new password and is signed out everywhere.`, 'Reset password')) return;
    const password = newPassword();
    await admin.call('admin_reset_password', { p_student_id: s.id, p_password: password });
    await showPasswords([{ name: s.full_name, rollNo: s.roll_no, batch: s.batch, password }]);
}

const editStudent = s => dialog({
    title: 'Edit student', buttons: [['Cancel', '', ''], ['Save', 'save', 'primary']],
    body: `<label class="field">Name<input name="full_name" value="${esc(s.full_name)}" maxlength="80" required></label>
        <label class="field">Roll number<input name="roll_no" value="${esc(s.roll_no)}" pattern="[A-Za-z0-9\\/_\\-]{2,30}" title="2 to 30 letters, digits, - / or _" required></label>
        <label class="field">Batch<input name="batch" value="${esc(s.batch || '')}"></label>
        <label class="check"><input type="checkbox" name="active" ${s.active ? 'checked' : ''}> Can sign in</label>`,
    onSubmit: f => admin.update('students', s.id, { full_name: f.full_name.value.trim(), roll_no: f.roll_no.value.trim(), batch: f.batch.value.trim() || null, active: f.active.checked })
        .catch(e => { throw e.code === '23505' ? new Error('Another student already has this roll number.') : e; })
});
