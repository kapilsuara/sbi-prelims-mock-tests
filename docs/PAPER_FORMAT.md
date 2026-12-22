# Paper file format

A paper file is JSON. Import it in the instructor portal under **Exams > Import paper file**; it becomes a draft exam. **Export** on any exam produces a file in this format.

```json
{
  "format": "mock-paper/1",
  "examType": "sbi-prelims",
  "title": "SBI PO Prelims – Mock 2",
  "description": "Optional line shown to students",
  "passages": {
    "p1": { "title": "Directions (1–5): Read the passage.", "body": "<p>Text shared by several questions</p>" }
  },
  "sections": [
    {
      "name": "English Language",
      "count": 40,
      "durationSeconds": 1200,
      "marksCorrect": 1,
      "marksNegative": 0.25,
      "questions": [
        {
          "topic": "Reading Comprehension",
          "passage": "p1",
          "body": "What does the writer suggest?",
          "options": ["First", "Second", "Third", "Fourth", "Fifth"],
          "correct": "B",
          "explanation": "Why B is right."
        }
      ]
    }
  ]
}
```

- Sections run in the order given. `count` is how many questions the section needs before the exam can be published.
- `options` holds 2 to 6 entries; `correct` is the letter of one of them, with `A` first.
- `passage`, `topic` and `explanation` are optional.
- `body`, `options` and `explanation` may use simple HTML: paragraphs, bold, lists, tables, images over https, and inline SVG charts. Scripts, styles and links are removed. In HTML, write `<` as `&lt;`.
- Optional exam settings: `maxAttempts`, `resultsMode` (`full`, `score` or `hidden`), `fullscreenRequired`, `fullscreenWarnings`.

Check a file before importing it: `npm run check:paper -- private/papers/your-paper.json`
