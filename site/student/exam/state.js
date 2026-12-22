/* Everything the running exam knows, and its copy in localStorage.

   The device copy is what makes the exam survive a refresh, a crash or a lost
   connection. The clock is not part of it: time is always worked out from when
   the server says the attempt started. */

export const st = {
    attemptId: null, rollNo: '', exam: null, sections: [], passages: {}, questions: [],
    responses: [],            // one per question, same order as `questions`
    index: 0,                 // the question on screen
    section: 0,               // the open section
    startedAtMs: 0,           // attempt start, in this device's clock
    fs: { exits: 0, active: false, log: [] },
    running: false
};

const key = id => `mock.attempt.${id}`;
const blank = () => ({ selected: null, status: 'not-visited', time: 0, visits: 0, changes: 0, firstVisitedAt: null, answeredAt: null });

function read(id) { try { return JSON.parse(localStorage.getItem(key(id))); } catch { return null; } }

export function loadAttempt(data) {
    let start = 0;
    const local = read(data.attemptId);
    Object.assign(st, {
        attemptId: data.attemptId, rollNo: data.student.rollNo, exam: data.exam, passages: data.passages, questions: data.questions,
        sections: data.sections.map(s => {
            const count = data.questions.filter(q => q.sectionId === s.id).length;
            const sec = { ...s, count, start, end: start + count - 1 };
            start += count;
            return sec;
        }),
        startedAtMs: Date.now() - data.elapsedMs,
        // This device's copy is newer than the server's; use the server's on a new device.
        responses: data.questions.map(q => ({ ...blank(), ...((local && local.responses[q.id]) || q.saved || {}) })),
        fs: { exits: Math.max(data.fullscreenExits, local ? local.fs.exits : 0), active: Boolean(local && local.fs.active),
              log: local ? local.fs.log : data.fullscreenLog },
        running: true
    });
    st.section = sectionAt(elapsed());
    const sec = st.sections[st.section];
    st.index = local && local.index >= sec.start && local.index <= sec.end ? local.index : sec.start;
}

export function saveLocal(pendingReason) {
    try {
        localStorage.setItem(key(st.attemptId), JSON.stringify({
            rollNo: st.rollNo, index: st.index, fs: st.fs, pendingReason,
            responses: Object.fromEntries(st.questions.map((q, i) => [q.id, st.responses[i]]))
        }));
    } catch { /* storage full or blocked: the server copy still exists */ }
}
export const forgetLocal = id => localStorage.removeItem(key(id));

export function buildPayload({ responses, fs }, extra = {}) {
    return {
        answers: Object.entries(responses).filter(([, r]) => r.status !== 'not-visited').map(([id, r]) => ({ id, ...r, time: Math.round(r.time) })),
        fullscreenExits: fs.exits, fullscreenLog: fs.log, ...extra
    };
}
export const currentPayload = extra => buildPayload(
    { responses: Object.fromEntries(st.questions.map((q, i) => [q.id, st.responses[i]])), fs: st.fs }, extra);

/** Finished papers on this device that have not reached the server yet. */
export function unsentPapers(rollNo) {
    return Object.keys(localStorage).filter(k => k.startsWith('mock.attempt.')).map(k => {
        const id = k.slice('mock.attempt.'.length);
        return { id, ...read(id) };
    }).filter(p => p.pendingReason && p.rollNo === rollNo);
}

/* ------------------------------------------------------------ section clock */

export const elapsed = () => (Date.now() - st.startedAtMs) / 1000;
const sectionEnd = i => st.sections.slice(0, i + 1).reduce((n, s) => n + s.durationSeconds, 0);

/** The section open after `seconds`, or sections.length once the paper is over. */
export function sectionAt(seconds) {
    const i = st.sections.findIndex((_, k) => seconds < sectionEnd(k));
    return i < 0 ? st.sections.length : i;
}
export const secondsLeft = () => sectionEnd(st.section) - elapsed();
export const isLastSection = () => st.section === st.sections.length - 1;
