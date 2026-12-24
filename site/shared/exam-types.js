/* Exam patterns. The instructor portal builds new exams from these; everything
   after that (tabs, clocks, marking, reports) is driven by the sections stored
   with the exam. To support another pattern, add an entry here. */

const min = m => m * 60;
// A wrong answer costs a quarter of the question's marks.
const section = (name, count, minutes, topics, marks = 1) =>
    ({ name, count, durationSeconds: min(minutes), marksCorrect: marks, marksNegative: marks / 4, topics });

const ENGLISH = ['Reading Comprehension', 'Cloze Test', 'Para Jumbles', 'Error Detection', 'Phrase Replacement',
    'Word Swap', 'Spelling', 'Fillers', 'Double Fillers', 'Sentence Rearrangement', 'Phrasal Verbs', 'Vocabulary'];
const QUANT = ['Simplification', 'Approximation', 'Number Series', 'Quadratic Equations', 'Percentage', 'Ratio & Proportion',
    'Profit & Loss', 'Simple & Compound Interest', 'Time & Work', 'Time, Speed & Distance', 'Boats & Streams', 'Trains',
    'Mixture', 'Partnership', 'Ages', 'Average', 'Mensuration', 'Probability', 'Permutation & Combination',
    'Data Interpretation', 'Data Sufficiency'];
const REASONING = ['Puzzle', 'Seating Arrangement', 'Syllogism', 'Inequality', 'Coding-Decoding', 'Blood Relations',
    'Direction & Distance', 'Order & Ranking', 'Alphanumeric Series', 'Alphabet Test', 'Input-Output', 'Data Sufficiency'];
const DATA_ANALYSIS = ['Data Interpretation', 'Missing Data Interpretation', 'Caselet', 'Data Sufficiency', 'Quantity Comparison',
    'Quadratic Equations', 'Number System', 'Mixture', 'Mensuration', 'Probability', 'Time, Speed & Distance'];
const AWARENESS = ['Current Affairs', 'Banking Awareness', 'Economy', 'Static Awareness'];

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
    },
    'sbi-mains': {
        label: 'SBI Mains',
        variants: [
            { label: 'Objective paper (170 questions, 200 marks)', sections: [
                section('Reasoning & Computer Aptitude', 40, 50, [...REASONING, 'Critical Reasoning', 'Computer Aptitude'], 1.5),
                section('Data Analysis & Interpretation', 30, 45, DATA_ANALYSIS, 2),
                section('General, Economy & Banking Awareness', 60, 45, AWARENESS),
                section('English Language', 40, 40, [...ENGLISH, 'Idioms', 'Sentence Improvement', 'Paragraph Completion', 'Odd Sentence Out', 'Column Matching'], 0.5)] }
        ]
    }
};

export const examTypeLabel = type => (EXAM_TYPES[type] || { label: type }).label;

/* English Language is in both exams, so its topics are merged. */
export const topicsFor = sectionName => [...new Set(Object.values(EXAM_TYPES)
    .flatMap(t => t.variants.flatMap(v => v.sections))
    .filter(s => s.name === sectionName).flatMap(s => s.topics))];
