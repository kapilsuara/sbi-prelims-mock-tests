-- ==========================================================================
-- Internal helpers: saving answers, scoring and building reports.
-- Everything here is in the private schema and cannot be called over HTTP.
-- ==========================================================================

create function private.request_header(p_name text) returns text
language sql stable set search_path = ''
as $$ select nullif(current_setting('request.headers', true), '')::json ->> p_name $$;

create function private.to_ts(p_ms double precision) returns timestamptz
language sql immutable set search_path = ''
as $$ select case when p_ms between 1e12 and 1e13 then to_timestamp(p_ms / 1000) end $$;

-- Questions of an exam with their paper-wide number (1..n across sections).
create view private.numbered_questions as
select q.*, s.exam_id, s.position as section_position, s.name as section_name,
       s.marks_correct, s.marks_negative,
       (row_number() over (partition by s.exam_id order by s.position, q.position, q.id))::int as number
from public.questions q
join public.exam_sections s on s.id = q.section_id;

/* Stores the browser's answer sheet. Unknown questions and options that do not
   exist are ignored, so a tampered payload can at worst lose its own answers. */
create function private.save_answers(p_attempt public.attempts, p_payload jsonb) returns void
language plpgsql set search_path = ''
as $$
begin
    insert into public.attempt_answers as aa
        (attempt_id, question_id, selected_option, status, time_spent, visit_count,
         answer_changes, first_visited_at, answered_at)
    select distinct on (q.id)
           p_attempt.id, q.id,
           case when x.selected ~ '^[A-F]$' and ascii(x.selected) - 64 <= jsonb_array_length(q.options)
                then x.selected end,
           case when x.status in ('not-visited', 'not-answered', 'answered', 'marked', 'marked-answered')
                then x.status else 'not-answered' end,
           least(greatest(coalesce(x.time, 0), 0), 86400)::int,
           least(greatest(coalesce(x.visits, 0), 0), 10000)::int,
           least(greatest(coalesce(x.changes, 0), 0), 10000)::int,
           private.to_ts(x."firstVisitedAt"),
           private.to_ts(x."answeredAt")
    from jsonb_to_recordset(case when jsonb_typeof(p_payload -> 'answers') = 'array'
                                 then p_payload -> 'answers' else '[]' end)
         as x(id text, selected text, status text, time double precision, visits double precision,
              changes double precision, "firstVisitedAt" double precision, "answeredAt" double precision)
    join public.questions q on q.id::text = x.id
    join public.exam_sections s on s.id = q.section_id and s.exam_id = p_attempt.exam_id
    on conflict (attempt_id, question_id) do update
        set selected_option = excluded.selected_option, status = excluded.status,
            time_spent = excluded.time_spent, visit_count = excluded.visit_count,
            answer_changes = excluded.answer_changes,
            first_visited_at = excluded.first_visited_at, answered_at = excluded.answered_at;

    update public.attempts
       set last_seen_at = now(),
           left_at = case when p_payload ->> 'leaving' = 'true' then now() end,
           fullscreen_exits = greatest(fullscreen_exits,
               case when p_payload ->> 'fullscreenExits' ~ '^\d{1,4}$'
                    then (p_payload ->> 'fullscreenExits')::int else 0 end),
           fullscreen_log = case when jsonb_typeof(p_payload -> 'fullscreenLog') = 'array'
                                  and jsonb_array_length(p_payload -> 'fullscreenLog') <= 100
                                 then p_payload -> 'fullscreenLog' else fullscreen_log end
     where id = p_attempt.id;
end $$;

/* Marks an attempt against the current answer key. The browser's own idea of
   what was right is never consulted. */
create function private.score_attempt(p_attempt_id uuid) returns void
language plpgsql set search_path = ''
as $$
begin
    update public.attempt_answers aa
       set is_correct = case when aa.selected_option is not null
                             then aa.selected_option = q.correct_option end
      from public.questions q
     where q.id = aa.question_id and aa.attempt_id = p_attempt_id;

    update public.attempts a
       set total_questions = t.total, attempted = t.attempted, correct = t.correct,
           incorrect = t.incorrect, score = t.score, max_marks = t.max_marks
      from (
        select count(*)::int as total,
               count(aa.selected_option)::int as attempted,
               (count(*) filter (where aa.is_correct))::int as correct,
               (count(*) filter (where not aa.is_correct))::int as incorrect,
               coalesce(sum(case when aa.is_correct then s.marks_correct
                                 when not aa.is_correct then -s.marks_negative else 0 end), 0) as score,
               coalesce(sum(s.marks_correct), 0) as max_marks
          from public.attempts at
          join public.exam_sections s on s.exam_id = at.exam_id
          join public.questions q on q.section_id = s.id
          left join public.attempt_answers aa on aa.question_id = q.id and aa.attempt_id = at.id
         where at.id = p_attempt_id
      ) t
     where a.id = p_attempt_id;
end $$;

create function private.finish_attempt(p_attempt_id uuid, p_reason text) returns void
language plpgsql set search_path = ''
as $$
begin
    update public.attempts
       set status = 'submitted', submit_reason = p_reason, submitted_at = now(),
           -- an abandoned paper is not "late", it simply ran out
           late_seconds = case when p_reason = 'expired' then 0
                               else greatest(0, extract(epoch from now() - deadline_at))::int end,
           duration_seconds = extract(epoch from
               least(case when p_reason = 'expired' then last_seen_at else now() end, deadline_at) - started_at)::int
     where id = p_attempt_id;
    perform private.score_attempt(p_attempt_id);
end $$;

-- Correcting an answer key, or the marks of a section, re-marks every paper
-- already submitted, so students and instructors never see different scores.
create function private.rescore_after_key_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
    perform private.score_attempt(a.id)
       from public.attempts a
      where a.status = 'submitted'
        and a.exam_id = (select exam_id from public.exam_sections
                          where id = case when tg_table_name = 'questions'
                                          then (to_jsonb(new) ->> 'section_id')::uuid else new.id end);
    return null;
end $$;

create trigger rescore_on_key_change after update of correct_option on public.questions
    for each row when (old.correct_option is distinct from new.correct_option)
    execute function private.rescore_after_key_change();
create trigger rescore_on_marks_change after update of marks_correct, marks_negative on public.exam_sections
    for each row when (old.marks_correct is distinct from new.marks_correct
                    or old.marks_negative is distinct from new.marks_negative)
    execute function private.rescore_after_key_change();

create function private.sections_json(p_exam_id uuid) returns jsonb
language sql stable set search_path = ''
as $$
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', id, 'name', name, 'count', question_count, 'durationSeconds', duration_seconds,
        'marksCorrect', marks_correct, 'marksNegative', marks_negative) order by position), '[]')
    from public.exam_sections where exam_id = p_exam_id
$$;

/* One attempt, ready to display. p_full adds the questions, the key and the
   solutions, so it must only be true for instructors or when the exam's
   results_mode allows it. */
create function private.build_report(p_attempt_id uuid, p_full boolean) returns jsonb
language sql stable set search_path = ''
as $$
    select jsonb_build_object(
        'attempt', to_jsonb(a) - 'student_id' - 'client_ip' - 'user_agent' - 'result_viewed_at',
        'student', jsonb_build_object('name', st.full_name, 'rollNo', st.roll_no),
        'exam', jsonb_build_object('id', e.id, 'title', e.title, 'examType', e.exam_type),
        'rank', case when a.status = 'submitted' then (
            select jsonb_build_object('position', 1 + count(*) filter (where o.score > a.score), 'outOf', count(*))
              from public.attempts o where o.exam_id = a.exam_id and o.status = 'submitted') end,
        'sections', (
            select jsonb_agg(jsonb_build_object(
                'name', x.name, 'total', x.total, 'attempted', x.attempted, 'correct', x.correct,
                'incorrect', x.incorrect, 'score', x.score, 'maxMarks', x.max_marks,
                'timeSpent', x.time_spent, 'durationSeconds', x.duration_seconds) order by x.position)
            from (
                select s.position, s.name, s.duration_seconds,
                       count(q.id) as total, count(aa.selected_option) as attempted,
                       count(*) filter (where aa.selected_option = q.correct_option) as correct,
                       count(*) filter (where aa.selected_option <> q.correct_option) as incorrect,
                       coalesce(sum(case when aa.selected_option = q.correct_option then s.marks_correct
                                         when aa.selected_option <> q.correct_option then -s.marks_negative
                                         else 0 end), 0) as score,
                       count(q.id) * s.marks_correct as max_marks,
                       coalesce(sum(aa.time_spent), 0) as time_spent
                  from public.exam_sections s
                  left join public.questions q on q.section_id = s.id
                  left join public.attempt_answers aa on aa.question_id = q.id and aa.attempt_id = a.id
                 where s.exam_id = a.exam_id
                 group by s.id
            ) x),
        'passages', case when p_full then (
            select coalesce(jsonb_object_agg(p.id, jsonb_build_object('title', p.title, 'body', p.body)), '{}')
              from public.passages p where p.exam_id = a.exam_id) end,
        'questions', case when p_full then (
            select jsonb_agg(jsonb_build_object(
                'id', q.id, 'number', q.number, 'section', q.section_name, 'topic', q.topic,
                'passageId', q.passage_id, 'body', q.body, 'options', q.options,
                'correct', q.correct_option, 'explanation', q.explanation,
                'marksCorrect', q.marks_correct, 'marksNegative', q.marks_negative,
                'selected', aa.selected_option, 'status', coalesce(aa.status, 'not-visited'),
                'time', coalesce(aa.time_spent, 0), 'visits', coalesce(aa.visit_count, 0),
                'changes', coalesce(aa.answer_changes, 0)) order by q.number)
              from private.numbered_questions q
              left join public.attempt_answers aa on aa.question_id = q.id and aa.attempt_id = a.id
             where q.exam_id = a.exam_id) end
    )
    from public.attempts a
    join public.students st on st.id = a.student_id
    join public.exams e on e.id = a.exam_id
    where a.id = p_attempt_id
$$;
