/* Small helpers used by both portals: formatting, safe HTML, dialogs, toasts. */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ------------------------------------------------------------- formatting */

export function fmtClock(totalSeconds) {
    const s = Math.max(0, Math.ceil(totalSeconds));
    const h = Math.floor(s / 3600);
    const rest = [Math.floor((s % 3600) / 60), s % 60].map(n => String(n).padStart(2, '0')).join(':');
    return h ? `${h}:${rest}` : rest;
}
export function fmtDuration(seconds) {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    return m < 60 ? `${m}m${s % 60 ? ` ${s % 60}s` : ''}` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
export const fmtDate = iso => iso ? new Date(iso).toLocaleString(undefined,
    { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
export const fmtMarks = n => Number(n || 0).toFixed(2).replace('-', '−');
export const pct = (a, b) => b > 0 ? Math.round((a / b) * 100) : 0;
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const optionLetter = i => String.fromCharCode(65 + i);

export const SUBMIT_REASON = {
    candidate: 'Submitted by candidate', timeout: 'Time ran out',
    fullscreen: 'Auto-submitted: left full screen too often', expired: 'Closed after time ran out (not submitted)'
};

/* ---------------------------------------------------------------- safe HTML
   Question text may contain simple formatting, tables and SVG charts. It is
   filtered on the way to the screen, so a pasted or imported paper can never
   run a script. */

const TAGS = new Set(('p br b strong i em u s sub sup span div ul ol li table caption thead tbody tr th td img ' +
    'svg g line rect circle ellipse path polyline polygon text tspan').split(' '));
const DROP = new Set('script style iframe object embed template noscript form link meta base foreignobject'.split(' '));
const ATTRS = new Set(('class colspan rowspan alt width height role aria-label viewbox x y x1 x2 y1 y2 cx cy r rx ry d points ' +
    'dx dy fill stroke stroke-width stroke-dasharray stroke-linecap opacity font-size font-weight text-anchor transform').split(' '));

export function safeHtml(html) {
    const doc = new DOMParser().parseFromString(`<body>${html ?? ''}`, 'text/html');
    const clean = node => {
        for (const el of [...node.children]) {
            const tag = el.localName.toLowerCase();
            if (DROP.has(tag)) { el.remove(); continue; }
            clean(el);
            if (!TAGS.has(tag)) { el.replaceWith(...el.childNodes); continue; }
            for (const a of [...el.attributes]) {
                const isImage = tag === 'img' && a.name === 'src' && /^(https:|data:image\/(png|jpeg|gif|webp);)/i.test(a.value);
                if (!isImage && (!ATTRS.has(a.name.toLowerCase()) || /url\s*\(/i.test(a.value))) el.removeAttribute(a.name);
            }
        }
    };
    clean(doc.body);
    return doc.body.innerHTML;
}
/** One-line version for lists; drops the standing directions when there is other text. */
export function plainText(html) {
    const body = new DOMParser().parseFromString((html ?? '').replace(/<(br|\/p|\/td|\/li|\/div)\b/gi, ' <$1'), 'text/html').body;
    if (body.children.length > 1) body.querySelectorAll('.q-dir').forEach(d => d.remove());
    return body.textContent.replace(/\s+/g, ' ').trim();
}

/* ------------------------------------------------------- toasts and dialogs */

export function toast(message, kind = '') {
    let box = $('#toasts');
    if (!box) { box = Object.assign(document.createElement('div'), { id: 'toasts' }); box.setAttribute('role', 'status'); document.body.append(box); }
    const el = Object.assign(document.createElement('div'), { className: `toast ${kind}`, textContent: message });
    box.append(el);
    setTimeout(() => el.remove(), 5000);
}

/**
 * Opens a dialog and resolves with the clicked button's value (null if closed).
 * onSubmit(form, value) runs before closing; throwing keeps the dialog open and
 * shows the message. Never uses alert()/confirm(), which can end full screen.
 */
export function dialog({ title, body, buttons = [['Close', '', '']], wide = false, onOpen, onSubmit }) {
    return new Promise(resolve => {
        const dlg = document.createElement('dialog');
        dlg.className = `dialog ${wide ? 'wide' : ''}`;
        dlg.innerHTML = `<form method="dialog" novalidate>
            <header><h2>${esc(title)}</h2></header>
            <div class="dialog-body">${body}<p class="form-error" role="alert" hidden></p></div>
            <footer>${buttons.map(([label, value, cls]) =>
                `<button class="btn ${cls || ''}" ${value ? `value="${esc(value)}"` : 'type="button" data-close'}>${esc(label)}</button>`).join('')}</footer>
        </form>`;
        // Inside the full-screen page if there is one, otherwise it would be invisible.
        (document.fullscreenElement && document.fullscreenElement !== document.documentElement ? document.fullscreenElement : document.body).append(dlg);
        const form = $('form', dlg), error = $('.form-error', dlg);
        const close = v => { dlg.close(); dlg.remove(); resolve(v || null); };

        form.addEventListener('submit', async e => {
            e.preventDefault();
            const value = e.submitter && e.submitter.value;
            if (!value || !onSubmit) return close(value);
            if (!form.reportValidity()) return;
            const all = $$('footer .btn', dlg);
            all.forEach(b => { b.disabled = true; });
            error.hidden = true;
            try { await onSubmit(form, value); close(value); }
            catch (err) { error.textContent = err.message; error.hidden = false; error.scrollIntoView({ block: 'nearest' }); }
            finally { all.forEach(b => { b.disabled = false; }); }
        });
        // Plain buttons, so pressing Enter in a field saves instead of cancelling.
        $$('[data-close]', dlg).forEach(b => { b.onclick = () => close(null); });
        dlg.addEventListener('cancel', e => { e.preventDefault(); close(null); });
        dlg.showModal();
        if (onOpen) onOpen(dlg);
    });
}
export const confirmDialog = (title, text, action = 'Confirm', danger = false) =>
    dialog({ title, body: `<p>${esc(text)}</p>`, buttons: [['Cancel', '', ''], [action, 'yes', danger ? 'danger' : 'primary']] });

export function download(filename, text, type = 'text/plain') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
/** CSV with a BOM for Excel; cells that a spreadsheet would run as a formula are quoted as text. */
export function toCsv(rows) {
    const cell = v => {
        let s = String(v ?? '');
        if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
        return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return '\ufeff' + rows.map(r => r.map(cell).join(',')).join('\r\n');
}

/* --------------------------------------------------------- the section strip
   One bar split in proportion to each section's time: the shape of the paper. */
export function sectionStrip(sections) {
    return `<ol class="strip">${sections.map(s => `
        <li style="flex-grow:${s.durationSeconds}">
            <span class="strip-bar"></span><b>${esc(s.name)}</b>
            <span>${s.count} questions · ${Math.round(s.durationSeconds / 60)} min</span>
        </li>`).join('')}</ol>`;
}

export const NOT_CONFIGURED = `<div class="card narrow center"><h1>Not connected yet</h1>
    <p>This portal has not been linked to its database. Follow “Go live” in the README, then deploy again.</p></div>`;
