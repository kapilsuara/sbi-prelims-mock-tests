-- ==========================================================================
-- Mock-test platform: tables and row-level security.
--
-- Who can touch what:
--   anon (students' browsers)  no table access at all. Students go through the
--                              token-checked functions in ..._student_api.sql.
--   authenticated              only rows allowed by the policies below, which
--                              all require membership of public.instructors.
--   private schema             never exposed over HTTP: password hashes, login
--                              tokens and internal helpers.
--
-- An exam is just data (sections, durations, marks per section), so another
-- pattern such as SBI Mains needs new rows, not new tables.
-- ==========================================================================

create schema if not exists private;
revoke all on schema private from public;

create extension if not exists pgcrypto with schema extensions;

-- ------------------------------------------------------------------ people

create table public.instructors (
    user_id      uuid primary key references auth.users (id) on delete cascade,
    display_name text not null default 'Instructor',
    created_at   timestamptz not null default now()
);

create table public.students (
    id         uuid primary key default gen_random_uuid(),
    roll_no    text not null check (roll_no ~ '^[A-Za-z0-9/_-]{2,30}$'),
    full_name  text not null check (length(btrim(full_name)) between 1 and 80),
    batch      text,
    active     boolean not null default true,
    created_at timestamptz not null default now()
);
create unique index students_roll_no_key on public.students (upper(roll_no));

create table private.student_credentials (
    student_id    uuid primary key references public.students (id) on delete cascade,
    password_hash text not null,
    failed_logins integer not null default 0,
    locked_until  timestamptz
);

create table private.student_tokens (
    token_hash text primary key,
    student_id uuid not null references public.students (id) on delete cascade,
    expires_at timestamptz not null
);
create index student_tokens_student_idx on private.student_tokens (student_id);

-- ------------------------------------------------------------------- exams

create table public.exams (
    id                  uuid primary key default gen_random_uuid(),
    exam_type           text not null default 'sbi-prelims',
    title               text not null check (length(btrim(title)) between 1 and 120),
    description         text,
    status              text not null default 'draft' check (status in ('draft', 'published', 'closed')),
    opens_at            timestamptz,
    closes_at           timestamptz,
    max_attempts        integer not null default 1 check (max_attempts between 1 and 50),
    results_mode        text not null default 'full' check (results_mode in ('full', 'score', 'hidden')),
    fullscreen_required boolean not null default true,
    fullscreen_warnings integer not null default 3 check (fullscreen_warnings between 0 and 20),
    created_at          timestamptz not null default now(),
    check (closes_at is null or opens_at is null or closes_at > opens_at)
);

create table public.exam_sections (
    id               uuid primary key default gen_random_uuid(),
    exam_id          uuid not null references public.exams (id) on delete cascade,
    position         integer not null,
    name             text not null,
    question_count   integer not null check (question_count between 1 and 300),
    duration_seconds integer not null check (duration_seconds between 30 and 14400),
    marks_correct    numeric(6, 2) not null default 1 check (marks_correct > 0),
    marks_negative   numeric(6, 2) not null default 0.25 check (marks_negative >= 0),
    unique (exam_id, position)
);

-- Shared directions: a comprehension passage, puzzle or data set used by
-- several questions.
create table public.passages (
    id      uuid primary key default gen_random_uuid(),
    exam_id uuid not null references public.exams (id) on delete cascade,
    title   text not null default 'Directions',
    body    text not null
);
create index passages_exam_idx on public.passages (exam_id);

create table public.questions (
    id             uuid primary key default gen_random_uuid(),
    section_id     uuid not null references public.exam_sections (id) on delete cascade,
    passage_id     uuid references public.passages (id) on delete set null,
    position       integer not null,
    topic          text,
    body           text not null,
    options        jsonb not null,           -- ["text", ...]; A is the first
    correct_option text not null,            -- 'A', 'B', ...
    explanation    text,
    check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 2 and 6),
    check (correct_option ~ '^[A-F]$' and ascii(correct_option) - 64 <= jsonb_array_length(options))
);
create index questions_section_idx on public.questions (section_id, position);
create index questions_passage_idx on public.questions (passage_id);

-- ---------------------------------------------------------------- attempts

create table public.attempts (
    id               uuid primary key default gen_random_uuid(),
    exam_id          uuid not null references public.exams (id) on delete cascade,
    student_id       uuid not null references public.students (id) on delete cascade,
    status           text not null default 'in_progress' check (status in ('in_progress', 'submitted')),
    started_at       timestamptz not null default now(),
    deadline_at      timestamptz not null,
    last_seen_at     timestamptz not null default now(),
    left_at          timestamptz,             -- set when the tab was closed or hidden
    submitted_at     timestamptz,
    submit_reason    text check (submit_reason in ('candidate', 'timeout', 'fullscreen', 'expired')),
    late_seconds     integer not null default 0,  -- how long after the deadline it arrived
    result_viewed_at timestamptz,
    duration_seconds integer not null default 0,
    total_questions  integer not null default 0,
    attempted        integer not null default 0,
    correct          integer not null default 0,
    incorrect        integer not null default 0,
    score            numeric(7, 2) not null default 0,
    max_marks        numeric(7, 2) not null default 0,
    fullscreen_exits integer not null default 0,
    fullscreen_log   jsonb not null default '[]',
    client_ip        text,
    user_agent       text
);
create index attempts_exam_idx on public.attempts (exam_id, started_at desc);
create index attempts_student_idx on public.attempts (student_id);
create unique index attempts_one_open_idx on public.attempts (exam_id, student_id)
    where status = 'in_progress';

create table public.attempt_answers (
    attempt_id       uuid not null references public.attempts (id) on delete cascade,
    -- NO ACTION: a question that candidates have answered cannot be deleted on
    -- its own, but deleting the whole exam still removes everything.
    question_id      uuid not null references public.questions (id),
    selected_option  text,
    is_correct       boolean,                 -- set by private.score_attempt()
    status           text not null default 'not-visited'
        check (status in ('not-visited', 'not-answered', 'answered', 'marked', 'marked-answered')),
    time_spent       integer not null default 0,
    visit_count      integer not null default 0,
    answer_changes   integer not null default 0,
    first_visited_at timestamptz,
    answered_at      timestamptz,
    primary key (attempt_id, question_id)
);
create index attempt_answers_question_idx on public.attempt_answers (question_id);

-- ------------------------------------------------------ row-level security

create function public.is_instructor() returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.instructors where user_id = auth.uid()) $$;

do $$
declare t text;
begin
    foreach t in array array['instructors', 'students', 'exams', 'exam_sections', 'passages',
                             'questions', 'attempts', 'attempt_answers'] loop
        execute format('alter table public.%I enable row level security', t);
        execute format('revoke all on public.%I from anon, authenticated', t);
    end loop;

    -- Content the instructor portal edits directly.
    foreach t in array array['exams', 'exam_sections', 'passages', 'questions'] loop
        execute format('grant select, insert, update, delete on public.%I to authenticated', t);
        execute format('create policy instructor_all on public.%I for all to authenticated
                        using ((select public.is_instructor())) with check ((select public.is_instructor()))', t);
    end loop;

    -- Results can be read and removed, never edited.
    foreach t in array array['attempts', 'attempt_answers'] loop
        execute format('grant select, delete on public.%I to authenticated', t);
        execute format('create policy instructor_read on public.%I for select to authenticated
                        using ((select public.is_instructor()))', t);
        execute format('create policy instructor_delete on public.%I for delete to authenticated
                        using ((select public.is_instructor()))', t);
    end loop;
end $$;

-- Students are created through admin_add_students(), which also sets a password.
grant select, update, delete on public.students to authenticated;
create policy instructor_all on public.students for all to authenticated
    using ((select public.is_instructor())) with check ((select public.is_instructor()));

grant select on public.instructors to authenticated;
create policy own_row on public.instructors for select to authenticated
    using (user_id = (select auth.uid()));
