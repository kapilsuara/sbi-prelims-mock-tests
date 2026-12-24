# SBI mock tests

Two web portals on GitHub Pages, sharing one Supabase database:

| Portal | Address after deployment | For |
|---|---|---|
| Student | `https://<account>.github.io/<repo>/student/` | Taking exams, seeing results |
| Instructor | `https://<account>.github.io/<repo>/instructor/` | Exams, questions, students, results |

The exam follows the SBI PO Prelims pattern. Sections run in order, each with its own clock.

| Section | Questions | Marks | Time |
|---|---|---|---|
| English Language | 40 | 40 | 20 min |
| Quantitative Aptitude | 30 | 30 | 20 min |
| Reasoning Ability | 30 | 30 | 20 min |

+1 for a correct answer, −0.25 for a wrong one. Every number can be changed per exam, and the earlier 30/35/35 split is available as a preset.

## Go live

**1. Create the database (free).** Make a project at [supabase.com](https://supabase.com), choosing the Mumbai region. Then, in this folder:

```bash
npm install
npx supabase login
npx supabase link --project-ref <project-ref>     # the id in the project's URL
npx supabase db push
```

**2. Turn off public sign-up.** In the Supabase dashboard, go to Authentication > Sign In / Providers and switch off *Allow new users to sign up*.

**3. Create the instructor.** Go to Authentication > Users > Add user, enter an email and a strong password, and tick *Auto Confirm User*. Then run this in the SQL Editor:

```sql
insert into public.instructors (user_id, display_name)
select id, 'Your name' from auth.users where email = 'you@example.com';
```

**4. Publish the site.** Push this folder to GitHub, then in the repository settings:
- Secrets and variables > Actions > **Variables**: add `SUPABASE_URL` (the Project URL) and `SUPABASE_KEY` (the **publishable** key, never the secret one).
- Pages > Source: **GitHub Actions**.

Run the *Deploy portals* workflow. Later pushes to `main` deploy by themselves.

**5. Add content.** Sign in to the instructor portal, import `private/papers/sbi-prelims-mock-1.json`, publish it, and add students. Hand out the roll numbers and passwords it creates.

### Before exam day

- **Free Supabase projects pause after a week without use.** Open the instructor portal the day before. The Pro plan ($25/month) does not pause.
- **iPhones cannot go full screen.** Students need Chrome or Edge on a computer or Android phone, or you can turn off the full-screen rule in the exam's settings.

## Run it locally

Needs Docker and Node 20+.

```bash
npm run db:start                                      # local Supabase
npm run instructor -- teacher@example.test pass-1234  # local sign-in
npm run dev                                           # both portals on http://127.0.0.1:8080
npm test                                              # API and security tests
```

## How it fits together

```
site/                 published to GitHub Pages; no build step
  shared/             backend client, exam patterns, report view, theme
  student/            sign-in, exam list, results
    exam/             state, section clock, saving, full-screen rule
  instructor/         results, exams, students
supabase/migrations/  the whole backend: tables, access rules, scoring, API
tests/                API and security tests
tools/                local development helpers
private/              question papers; never committed
```

- **Answer keys stay on the server.** Browsers get questions without answers. The database scores each paper, and solutions are sent only after submission, if the exam allows it.
- **The clock is the server's.** Closing the tab or changing the device's time does not add time.
- **Lost connections are safe.** Answers are kept on the device and saved every 30 seconds. A paper finished offline is sent when the connection returns, and marked late if it arrives after the deadline.
- **Students** sign in with a roll number and password. They have no direct table access, only seven token-checked functions.
- **Instructors** use Supabase Auth, and only accounts listed in `public.instructors` can read or change anything.

One limit to know: section locking happens in the browser. A technically skilled student could change an earlier section's answers after its time ends, though not see the key or gain total time.

## SBI Mains

The objective paper is supported: 170 questions, 200 marks and 3 hours in four timed sections with different marks. The pattern is in `site/shared/exam-types.js`; add an entry there to support another exam. The descriptive paper is not supported. It would need a typed-answer question and manual marking.
