-- ==========================================================================
-- Instructor API. Plain edits go through the tables (guarded by RLS); these
-- functions cover what needs several rows at once or the private schema.
-- ==========================================================================

create function private.require_instructor() returns void
language plpgsql stable set search_path = ''
as $$ begin
    if not public.is_instructor() then raise exception 'NOT_INSTRUCTOR' using errcode = '42501'; end if;
end $$;

create function private.set_password(p_student_id uuid, p_password text) returns void
language plpgsql set search_path = ''
as $$
begin
    if length(coalesce(p_password, '')) < 6 then raise exception 'The password needs at least 6 characters.'; end if;
    insert into private.student_credentials (student_id, password_hash)
    values (p_student_id, extensions.crypt(p_password, extensions.gen_salt('bf', 8)))
    on conflict (student_id) do update
        set password_hash = excluded.password_hash, failed_logins = 0, locked_until = null;
    delete from private.student_tokens where student_id = p_student_id;
end $$;

-- p_students: [{rollNo, name, batch, password}]. All or nothing.
create function public.admin_add_students(p_students jsonb) returns integer
language plpgsql security definer set search_path = ''
as $$
declare r record; v_id uuid; n integer := 0;
begin
    perform private.require_instructor();
    for r in select * from jsonb_to_recordset(p_students) as x("rollNo" text, name text, batch text, password text) loop
        begin
            insert into public.students (roll_no, full_name, batch)
            values (btrim(r."rollNo"), btrim(r.name), nullif(btrim(r.batch), '')) returning id into v_id;
        exception
            when unique_violation then raise exception 'Roll number % already exists.', r."rollNo";
            when check_violation or not_null_violation then
                raise exception 'Check the entry "% %": a roll number (letters, digits, - / _) and a name are needed.', r."rollNo", r.name;
        end;
        perform private.set_password(v_id, r.password);
        n := n + 1;
    end loop;
    return n;
end $$;

create function public.admin_reset_password(p_student_id uuid, p_password text) returns void
language plpgsql security definer set search_path = ''
as $$ begin
    perform private.require_instructor();
    perform private.set_password(p_student_id, p_password);
end $$;

/* Creates a draft exam from a paper file (format documented in docs/PAPER_FORMAT.md). */
create function public.admin_import_paper(p jsonb) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
    v_exam uuid; v_section uuid; v_passages jsonb := '{}'; v_id uuid;
    r record; s record; q record; n integer := 0;
begin
    perform private.require_instructor();

    insert into public.exams (exam_type, title, description, max_attempts, results_mode, fullscreen_required, fullscreen_warnings)
    values (coalesce(p ->> 'examType', 'sbi-prelims'), p ->> 'title', p ->> 'description',
            coalesce((p ->> 'maxAttempts')::int, 1), coalesce(p ->> 'resultsMode', 'full'),
            coalesce((p ->> 'fullscreenRequired')::boolean, true), coalesce((p ->> 'fullscreenWarnings')::int, 3))
    returning id into v_exam;

    for r in select key, value from jsonb_each(coalesce(p -> 'passages', '{}')) loop
        insert into public.passages (exam_id, title, body)
        values (v_exam, coalesce(r.value ->> 'title', 'Directions'), r.value ->> 'body') returning id into v_id;
        v_passages := v_passages || jsonb_build_object(r.key, v_id);
    end loop;

    for s in select value as v, ordinality as pos from jsonb_array_elements(p -> 'sections') with ordinality loop
        insert into public.exam_sections (exam_id, position, name, question_count, duration_seconds, marks_correct, marks_negative)
        values (v_exam, s.pos, s.v ->> 'name',
                coalesce((s.v ->> 'count')::int, jsonb_array_length(s.v -> 'questions')),
                (s.v ->> 'durationSeconds')::int,
                coalesce((s.v ->> 'marksCorrect')::numeric, 1), coalesce((s.v ->> 'marksNegative')::numeric, 0.25))
        returning id into v_section;

        for q in select value as v, ordinality as pos
                   from jsonb_array_elements(coalesce(s.v -> 'questions', '[]')) with ordinality loop
            n := n + 1;
            if q.v ->> 'passage' is not null and not v_passages ? (q.v ->> 'passage') then
                raise exception 'Question %: passage "%" is not defined in this file.', n, q.v ->> 'passage';
            end if;
            begin
                insert into public.questions (section_id, passage_id, position, topic, body, options, correct_option, explanation)
                values (v_section, (v_passages ->> (q.v ->> 'passage'))::uuid, q.pos, q.v ->> 'topic', q.v ->> 'body',
                        q.v -> 'options', upper(q.v ->> 'correct'), q.v ->> 'explanation');
            exception when check_violation or not_null_violation then
                raise exception 'Question %: needs a body, 2 to 6 options, and "correct" naming one of them.', n;
            end;
        end loop;
    end loop;
    return v_exam;
end $$;

-- Publishing checks the paper is complete first.
create function public.admin_set_exam_status(p_exam_id uuid, p_status text) returns void
language plpgsql security definer set search_path = ''
as $$
declare s record; v_any boolean := false;
begin
    perform private.require_instructor();
    if p_status = 'published' then
        for s in select x.name, x.question_count, (select count(*) from public.questions q where q.section_id = x.id) as have
                   from public.exam_sections x where x.exam_id = p_exam_id order by x.position loop
            v_any := true;
            if s.have <> s.question_count then
                raise exception '% has % of % questions. Complete it before publishing.', s.name, s.have, s.question_count;
            end if;
        end loop;
        if not v_any then raise exception 'This exam has no sections.'; end if;
    end if;
    update public.exams set status = p_status where id = p_exam_id;
end $$;

/* Everything the results screen shows for one exam. Also closes papers whose
   time ran out 10+ minutes ago (the wait lets a reconnecting browser submit). */
create function public.admin_exam_results(p_exam_id uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
    perform private.require_instructor();
    perform private.finish_attempt(id, 'expired') from public.attempts
      where exam_id = p_exam_id and status = 'in_progress' and deadline_at < now() - interval '10 minutes';

    return jsonb_build_object(
        'attempts', (
            select coalesce(jsonb_agg(jsonb_build_object(
                'id', a.id, 'name', s.full_name, 'rollNo', s.roll_no, 'batch', s.batch,
                'state', case when a.status = 'submitted' then 'submitted'
                              when now() >= a.deadline_at then 'time-over'
                              when a.left_at is not null then 'left'
                              when a.last_seen_at < now() - interval '100 seconds' then 'lost'
                              else 'live' end,
                'answered', (select count(selected_option) from public.attempt_answers where attempt_id = a.id),
                'startedAt', a.started_at, 'submittedAt', a.submitted_at, 'submitReason', a.submit_reason,
                'lateSeconds', a.late_seconds, 'lastSeenAt', a.last_seen_at, 'duration', a.duration_seconds,
                'score', a.score, 'maxMarks', a.max_marks, 'attempted', a.attempted, 'correct', a.correct,
                'incorrect', a.incorrect, 'total', a.total_questions, 'fullscreenExits', a.fullscreen_exits
                ) order by a.started_at desc), '[]')
            from public.attempts a join public.students s on s.id = a.student_id where a.exam_id = p_exam_id),
        'sections', (
            select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'maxMarks', x.max_marks,
                'avgScore', round(x.avg_score, 2)) order by x.position), '[]')
            from (
                select s.position, s.name, s.question_count * s.marks_correct as max_marks,
                       coalesce(sum(case when aa.is_correct then s.marks_correct
                                         when not aa.is_correct then -s.marks_negative else 0 end), 0)
                       / greatest(1, (select count(*) from public.attempts
                                       where exam_id = p_exam_id and status = 'submitted')) as avg_score
                  from public.exam_sections s
                  left join public.questions q on q.section_id = s.id
                  left join public.attempt_answers aa on aa.question_id = q.id
                       and aa.attempt_id in (select id from public.attempts where exam_id = p_exam_id and status = 'submitted')
                 where s.exam_id = p_exam_id group by s.id) x),
        'questions', (
            select coalesce(jsonb_agg(jsonb_build_object('number', x.number, 'section', x.section_name,
                'topic', x.topic, 'body', x.body, 'answered', x.answered, 'correct', x.correct,
                'avgTime', x.avg_time) order by x.number), '[]')
            from (
                select q.number, q.section_name, q.topic, q.body, count(aa.selected_option) as answered,
                       count(*) filter (where aa.is_correct) as correct,
                       round(avg(aa.time_spent) filter (where aa.visit_count > 0)) as avg_time
                  from private.numbered_questions q
                  left join public.attempt_answers aa on aa.question_id = q.id
                       and aa.attempt_id in (select id from public.attempts where exam_id = p_exam_id and status = 'submitted')
                 where q.exam_id = p_exam_id
                 group by q.id, q.number, q.section_name, q.topic, q.body) x)
    );
end $$;

create function public.admin_attempt_report(p_attempt_id uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v jsonb;
begin
    perform private.require_instructor();
    select private.build_report(a.id, true) || jsonb_build_object('mode', 'full',
               'device', jsonb_build_object('ip', a.client_ip, 'userAgent', a.user_agent),
               'averages', (
                   select coalesce(jsonb_object_agg(x.question_id, x.avg_time), '{}') from (
                       select aa.question_id, round(avg(aa.time_spent)) as avg_time
                         from public.attempt_answers aa join public.attempts o on o.id = aa.attempt_id
                        where o.exam_id = a.exam_id and o.status = 'submitted' and aa.visit_count > 0
                        group by aa.question_id) x))
      into v from public.attempts a where a.id = p_attempt_id;
    if v is null then raise exception 'ATTEMPT_NOT_FOUND'; end if;
    return v;
end $$;

-- --------------------------------------------------------------- who may call what
-- Functions are executable by everyone by default, so start from nothing.

revoke execute on all functions in schema private from public, anon, authenticated;
revoke execute on all functions in schema public  from public, anon, authenticated;
alter default privileges in schema public  revoke execute on functions from public, anon, authenticated;
alter default privileges in schema private revoke execute on functions from public;

grant execute on function
    public.student_login(text, text), public.student_logout(text), public.student_home(text),
    public.start_attempt(text, uuid), public.save_progress(text, uuid, jsonb),
    public.submit_attempt(text, uuid, jsonb), public.get_result(text, uuid)
to anon, authenticated;

grant execute on function
    public.is_instructor(), public.admin_add_students(jsonb), public.admin_reset_password(uuid, text),
    public.admin_import_paper(jsonb), public.admin_set_exam_status(uuid, text),
    public.admin_exam_results(uuid), public.admin_attempt_report(uuid)
to authenticated;
