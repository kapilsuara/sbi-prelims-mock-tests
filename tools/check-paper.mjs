/* Checks paper files before import: npm run check:paper -- private/papers/x.json */
import fs from 'node:fs';
let bad = 0;
for (const file of process.argv.slice(2)) {
    const p = JSON.parse(fs.readFileSync(file, 'utf8')), problems = [], used = new Set(), seen = new Map();
    if (!p.title) problems.push('no title');
    let n = 0;
    for (const s of p.sections || []) {
        if (s.count !== undefined && s.count !== s.questions.length) problems.push(`${s.name}: ${s.questions.length} questions, expected ${s.count}`);
        if (!(s.durationSeconds > 0)) problems.push(`${s.name}: no durationSeconds`);
        for (const q of s.questions) {
            n++;
            const at = `Q${n}`, len = Array.isArray(q.options) ? q.options.length : 0;
            if (!q.body) problems.push(`${at}: no body`);
            if (len < 2 || len > 6 || q.options.some(o => !String(o).trim())) problems.push(`${at}: needs 2 to 6 non-empty options`);
            else if (new Set(q.options).size !== len) problems.push(`${at}: two options are the same`);
            if (!/^[A-F]$/.test(q.correct || '') || q.correct.charCodeAt(0) - 64 > len) problems.push(`${at}: "correct" does not name an option`);
            if (!q.explanation) problems.push(`${at}: no explanation`);
            if (q.passage) { used.add(q.passage); if (!(p.passages || {})[q.passage]) problems.push(`${at}: unknown passage "${q.passage}"`); }
            const key = `${q.passage}|${q.body}`;
            if (seen.has(key)) problems.push(`${at}: same question as Q${seen.get(key)}`);
            seen.set(key, n);
        }
    }
    for (const k of Object.keys(p.passages || {})) if (!used.has(k)) problems.push(`passage "${k}" is not used`);
    console.log(problems.length ? `${file}\n  ${problems.join('\n  ')}` : `${file}: OK, ${n} questions`);
    bad += problems.length;
}
process.exit(bad ? 1 : 0);
