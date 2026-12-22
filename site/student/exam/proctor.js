/* Full-screen rule. Every time the candidate leaves full screen a warning
   covers the paper while the clock runs on; one exit more than the exam's
   allowed warnings submits the paper. A reload also leaves full screen, so it
   counts the same way. The app opens no browser dialogs, so none is miscounted. */
import { $, esc, plural } from '../../shared/ui.js';
import { st, saveLocal } from './state.js';
import { saveNow } from './sync.js';

const root = document.documentElement;
export const fullscreenSupported = () => Boolean(
    root.requestFullscreen ? document.fullscreenEnabled !== false : root.webkitRequestFullscreen);
const isFullscreen = () => Boolean(document.fullscreenElement || document.webkitFullscreenElement);

/** Must be called directly from a click: browsers refuse otherwise. */
export async function enterFullscreen() {
    await (root.requestFullscreen ? root.requestFullscreen({ navigationUI: 'hide' }) : root.webkitRequestFullscreen());
    // Chrome and Edge: Esc must then be held to exit, so a stray tap costs nothing.
    if (navigator.keyboard && navigator.keyboard.lock) navigator.keyboard.lock(['Escape']).catch(() => {});
}

let onTooMany = () => {};

export function startProctor({ resumed, tooMany }) {
    if (!st.exam.fullscreenRequired) return;
    onTooMany = tooMany;
    document.addEventListener('fullscreenchange', onChange);
    document.addEventListener('webkitfullscreenchange', onChange);
    if (isFullscreen()) { st.fs.active = true; saveLocal(); return; }
    if (resumed && st.fs.active) recordExit('reload'); else showGate(false);
}

export function stopProctor() {
    document.removeEventListener('fullscreenchange', onChange);
    document.removeEventListener('webkitfullscreenchange', onChange);
    $('.gate')?.remove();
    if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock();
    if (isFullscreen()) Promise.resolve((document.exitFullscreen || document.webkitExitFullscreen).call(document)).catch(() => {});
}

function log(kind) {
    st.fs.log = [...st.fs.log, { kind, at: new Date().toISOString(), questionId: st.questions[st.index].id }].slice(-100);
}

function onChange() {
    if (!st.running) return;
    if (isFullscreen()) {
        if (!st.fs.active && st.fs.exits) log('return');
        st.fs.active = true;
        saveLocal();
        $('.gate')?.remove();
    } else if (st.fs.active) {
        recordExit('exit');
    }
}

function recordExit(kind) {
    st.fs.active = false;
    st.fs.exits++;
    log(kind);
    saveLocal();
    if (st.fs.exits > st.exam.fullscreenWarnings) { onTooMany(); return; }
    saveNow();                       // the instructor sees it straight away
    showGate(true);
}

function showGate(isWarning) {
    $('.gate')?.remove();
    const max = st.exam.fullscreenWarnings, left = max - st.fs.exits;
    const gate = document.createElement('div');
    gate.className = 'gate';
    gate.setAttribute('role', 'alertdialog');
    gate.setAttribute('aria-labelledby', 'gateTitle');
    gate.innerHTML = `<div class="card">
        <h1 id="gateTitle">${isWarning ? `Warning ${st.fs.exits} of ${max}: you left full screen` : 'Return to full screen'}</h1>
        <p>${isWarning ? (left > 0 ? `You have ${esc(plural(left, 'warning'))} left. After that, leaving full screen submits your paper.`
            : 'This was your last warning. If you leave full screen again, your paper is submitted.')
            : 'This exam can only be taken in full screen.'}</p>
        <p class="gate-clock"></p>
        <button class="btn primary">Continue in full screen</button>
        <p class="form-error" hidden>Full screen was blocked. Click again and allow it if your browser asks.</p></div>`;
    $('button', gate).onclick = () => enterFullscreen().catch(() => { $('.form-error', gate).hidden = false; });
    document.body.append(gate);
    $('button', gate).focus();
}
