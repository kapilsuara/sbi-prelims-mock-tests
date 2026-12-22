/* Keeps the server's copy of the answers up to date and delivers the finished
   paper. The exam itself never waits for the network. */
import { student } from '../../shared/backend.js';
import { st, currentPayload, buildPayload, saveLocal, forgetLocal, unsentPapers } from './state.js';

const SAVE_EVERY_MS = 30000;
let timer = null, onStatus = () => {};

export async function saveNow({ leaving = false } = {}) {
    if (!st.running) return;
    const attempt = st.attemptId;
    try {
        const r = await student.call('save_progress', { p_attempt_id: attempt, p_payload: currentPayload({ leaving }) }, { keepalive: leaving });
        onStatus(true);
        if (r.status === 'submitted' && st.running && st.attemptId === attempt) document.dispatchEvent(new Event('exam:closed'));
    } catch (e) {
        onStatus(false);
    }
}

const onHide = () => { saveLocal(); saveNow({ leaving: true }); };
const onVisibility = () => document.hidden ? onHide() : saveNow();
const onOnline = () => saveNow();
const onOffline = () => onStatus(false);

export function startSync(statusCallback) {
    onStatus = statusCallback;
    timer = setInterval(saveNow, SAVE_EVERY_MS);
    window.addEventListener('pagehide', onHide);          // the reliable event on phones
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    saveNow();
}
export function stopSync() {
    clearInterval(timer);
    window.removeEventListener('pagehide', onHide);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
}

/** Sends one finished paper. The device copy is deleted only once the server has it. */
export async function deliver(id, paper) {
    await student.call('submit_attempt', { p_attempt_id: id, p_payload: buildPayload(paper, { reason: paper.pendingReason }) });
    forgetLocal(id);
}

export async function deliverUnsent() {
    const me = student.current;
    let sent = 0;
    for (const p of unsentPapers(me ? me.rollNo : '')) {
        try { await deliver(p.id, p); sent++; }
        catch (e) {
            // The attempt was removed by the instructor: nothing left to deliver.
            if (e.code === 'ATTEMPT_NOT_FOUND') forgetLocal(p.id); else throw e;
        }
    }
    return sent;
}
