/* Exam patterns. The instructor portal builds new exams from these; everything
   after that (tabs, clocks, marking, reports) is driven by the sections stored
   with the exam. To support another pattern, add an entry here. */

const min = m => m * 60;
const section = (name, count, minutes, topics) =>
    ({ name, count, durationSeconds: min(minutes), marksCorrect: 1, marksNegative: 0.25, topics });

const ENGLISH = ['Reading Comprehension', 'Cloze Test', 'Para Jumbles', 'Error Detection', 'Phrase Replacement',
    'Word Swap', 'Spelling', 'Fillers', 'Double Fillers', 'Sentence Rearrangement', 'Phrasal Verbs', 'Vocabulary'];
const QUANT = ['Simplification', 'Approximation', 'Number Series', 'Quadratic Equations', 'Percentage', 'Ratio & Proportion',
    'Profit & Loss', 'Simple & Compound Interest', 'Time & Work', 'Time, Speed & Distance', 'Boats & Streams', 'Trains',
    'Mixture', 'Partnership', 'Ages', 'Average', 'Mensuration', 'Probability', 'Permutation & Combination',
    'Data Interpretation', 'Data Sufficiency'];
const REASONING = ['Puzzle', 'Seating Arrangement', 'Syllogism', 'Inequality', 'Coding-Decoding', 'Blood Relations',
    'Direction & Distance', 'Order & Ranking', 'Alphanumeric Series', 'Alphabet Test', 'Input-Output', 'Data Sufficiency'];

export const EXAM_TYPES = {
    'sbi-prelims': {
        label: 'SBI Prelims',
        variants: [
            { label: 'Current pattern (40 / 30 / 30)', sections: [
                section('English Language', 40, 20, ENGLISH),
                section('Quantitative Aptitude', 30, 20, QUANT),
                section('Reasoning Ability', 30, 20, REASONING)] },
            { label: 'Earlier pattern (30 / 35 / 35)', sections: [
                section('English Language', 30, 20, ENGLISH),
                section('Quantitative Aptitude', 35, 20, QUANT),
                section('Reasoning Ability', 35, 20, REASONING)] }
        ]
    }
};

export const examTypeLabel = type => (EXAM_TYPES[type] || { label: type }).label;

export function topicsFor(sectionName) {
    for (const t of Object.values(EXAM_TYPES))
        for (const v of t.variants)
            for (const s of v.sections) if (s.name === sectionName) return s.topics;
    return [];
}
