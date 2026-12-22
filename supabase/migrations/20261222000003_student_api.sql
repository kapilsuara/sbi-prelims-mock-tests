-- ==========================================================================
-- Student API: the only way a student's browser reaches the database.
-- Every function except student_login() starts by checking the login token.
-- ==========================================================================

create function private.student_for_token(p_token text) returns public.students
language plpgsql stable set search_path = ''
as $$
declare v public.students;
begin
    select s.* into v
      from private.student_tokens t join public.students s on s.id = t.student_id
     where t.token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
       and t.expires_at > now() and s.active;
    if v.id is null then raise exception 'SESSION_EXPIRED'; end if;
    return v;
end $$;

-- Failures are returned, not raised: raising would roll back the failed-login counter.
create function public.student_login(p_roll_no text, p_password text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
    v_student public.students;
    v_cred    private.student_credentials;
    v_token   text;
    c_bad constant jsonb := '{"ok": false, "error": "Roll number or password is incorrect."}';
begin
    select * into v_student from public.students where upper(roll_no) = upper(btrim(p_roll_no));
    if v_student.id is null then
        perform extensions.crypt(coalesce(p_password, ''), extensions.gen_salt('bf', 8));  -- same cost either way
        return c_bad;
    end if;

    select * into v_cred from private.student_credentials where student_id = v_student.id for update;
    if v_cred.locked_until > now() then
        return jsonb_build_object('ok', false, 'error',
            'Too many wrong passwords. Try again in a few minutes, or ask your instructor to reset it.');
    end if;

    if v_cred.password_hash is null
       or extensions.crypt(coalesce(p_password, ''), v_cred.password_hash) <> v_cred.password_hash then
        update private.student_credentials
           set failed_logins = case when failed_logins >= 7 then 0 else failed_logins + 1 end,
               locked_until  = case when failed_logins >= 7 then now() + interval '5 minutes' end
         where student_id = v_student.id;
        return c_bad;
    end if;

    if not v_student.active then
        return '{"ok": false, "error": "This account is disabled. Please contact your instructor."}';
    end if;

    update private.student_credentials set failed_logins = 0, locked_until = null where student_id = v_student.id;
    delete from private.student_tokens where expires_at < now();

    v_token := encode(extensions.gen_random_bytes(32), 'hex');
    insert into private.student_tokens (token_hash, student_id, expires_at)
    values (encode(extensions.digest(v_token, 'sha256'), 'hex'), v_student.id, now() + interval '24 hours');

    return jsonb_build_object('ok', true, 'token', v_token,
        'student', jsonb_build_object('name', v_student.full_name, 'rollNo', v_student.roll_no));
end $$;

create function public.student_logout(p_token text) returns void
language sql security definer set search_path = ''
as $$ delete from private.student_tokens
       where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex') $$;

create function public.student_home(p_token text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_student public.students := private.student_for_token(p_token);
begin
    return jsonb_build_object(
        'student', jsonb_build_object('name', v_student.full_name, 'rollNo', v_student.roll_no),
        'exams', (
            select coalesce(jsonb_agg(jsonb_build_object(
                'id', e.id, 'title', e.title, 'description', e.description, 'examType', e.exam_type,
                'opensAt', e.opens_at, 'closesAt', e.closes_at, 'maxAttempts', e.max_attempts,
                'fullscreenRequired', e.fullscreen_required, 'fullscreenWarnings', e.fullscreen_warnings,
                'sections', private.sections_json(e.id),
                'attemptsUsed', (select count(*) from public.attempts a
                                  where a.exam_id = e.id and a.student_id = v_student.id),
                'openAttempt', (select jsonb_build_object('id', a.id,
                                    'secondsLeft', greatest(0, extract(epoch from a.deadline_at - now()))::int)
                                  from public.attempts a
                                 where a.exam_id = e.id and a.student_id = v_student.id and a.status = 'in_progress')
                ) order by e.created_at desc), '[]')
            from public.exams e where e.status = 'published'),
        'results', (
            select coalesce(jsonb_agg(
                jsonb_build_object('attemptId', a.id, 'title', e.title, 'submittedAt', a.submitted_at,
                    'submitReason', a.submit_reason, 'mode', e.results_mode)
                || case when e.results_mode = 'hidden' then '{}'::jsonb else jsonb_build_object(
                    'score', a.score, 'maxMarks', a.max_marks, 'attempted', a.attempted,
                    'correct', a.correct, 'total', a.total_questions) end
                order by a.submitted_at desc), '[]')
            from public.attempts a join public.exams e on e.id = a.exam_id
            where a.student_id = v_student.id and a.status = 'submitted')
    );
end $$;

/* Starts a paper, or resumes the one already running. The clock is
   attempts.started_at on the server: closing the tab does not stop it, and
   changing the device's clock does not add time. */
create function public.start_attempt(p_token text, p_exam_id uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
    v_student public.students := private.student_for_token(p_token);
    v_exam    public.exams;
    v_attempt public.attempts;
    v_seconds integer;
begin
    perform 1 from public.students where id = v_student.id for update;  -- two tabs cannot both start

    select * into v_exam from public.exams where id = p_exam_id;
    if v_exam.id is null then raise exception 'This exam does not exist.'; end if;

    select * into v_attempt from public.attempts
     where exam_id = p_exam_id and student_id = v_student.id and status = 'in_progress';

    if v_attempt.id is not null and now() >= v_attempt.deadline_at then
        perform private.finish_attempt(v_attempt.id, 'expired');
        return jsonb_build_object('finished', true, 'attemptId', v_attempt.id);
    end if;

    if v_attempt.id is null then
        if v_exam.status <> 'published' then raise exception 'This exam is not open.'; end if;
        if v_exam.opens_at > now() then raise exception 'This exam has not opened yet.'; end if;
        if v_exam.closes_at <= now() then raise exception 'This exam has closed.'; end if;
        if (select count(*) from public.attempts
             where exam_id = p_exam_id and student_id = v_student.id) >= v_exam.max_attempts then
            raise exception 'You have already taken this exam.';
        end if;

        select sum(duration_seconds) into v_seconds from public.exam_sections where exam_id = p_exam_id;
        insert into public.attempts (exam_id, student_id, deadline_at, client_ip, user_agent)
        values (p_exam_id, v_student.id, now() + make_interval(secs => v_seconds),
                left(btrim(split_part(private.request_header('x-forwarded-for'), ',', 1)), 60),
                left(private.request_header('user-agent'), 300))
        returning * into v_attempt;
    end if;

    return jsonb_build_object(
        'attemptId', v_attempt.id,
        'elapsedMs', (extract(epoch from clock_timestamp() - v_attempt.started_at) * 1000)::bigint,
        'student', jsonb_build_object('name', v_student.full_name, 'rollNo', v_student.roll_no),
        'exam', jsonb_build_object('id', v_exam.id, 'title', v_exam.title,
            'fullscreenRequired', v_exam.fullscreen_required, 'fullscreenWarnings', v_exam.fullscreen_warnings),
        'fullscreenExits', v_attempt.fullscreen_exits,
        'fullscreenLog', v_attempt.fullscreen_log,
        'sections', private.sections_json(p_exam_id),
        'passages', (select coalesce(jsonb_object_agg(id, jsonb_build_object('title', title, 'body', body)), '{}')
                       from public.passages where exam_id = p_exam_id),
        -- No correct_option and no explanation here: the key stays on the server.
        'questions', (
            select jsonb_agg(jsonb_build_object('id', q.id, 'number', q.number, 'sectionId', q.section_id,
                'passageId', q.passage_id, 'body', q.body, 'options', q.options,
                'saved', case when aa.question_id is not null then jsonb_build_object(
                    'selected', aa.selected_option, 'status', aa.status, 'time', aa.time_spent,
                    'visits', aa.visit_count, 'changes', aa.answer_changes,
                    'firstVisitedAt', extract(epoch from aa.first_visited_at) * 1000,
                    'answeredAt', extract(epoch from aa.answered_at) * 1000) end) order by q.number)
            from private.numbered_questions q
            left join public.attempt_answers aa on aa.question_id = q.id and aa.attempt_id = v_attempt.id
            where q.exam_id = p_exam_id)
    );
end $$;

create function public.save_progress(p_token text, p_attempt_id uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
    v_student public.students := private.student_for_token(p_token);
    v_attempt public.attempts;
begin
    select * into v_attempt from public.attempts
     where id = p_attempt_id and student_id = v_student.id for update;
    if v_attempt.id is null then raise exception 'ATTEMPT_NOT_FOUND'; end if;
    if v_attempt.status = 'in_progress' then
        perform private.save_answers(v_attempt, p_payload);
    end if;
    return jsonb_build_object('status', v_attempt.status);
end $$;

/* Safe to call again: a retry after a lost response returns the stored result.
   A paper the server closed itself ('expired') still accepts the browser's copy,
   which may hold answers typed while offline - unless its result has been seen. */
create function public.submit_attempt(p_token text, p_attempt_id uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
    v_student public.students := private.student_for_token(p_token);
    v_attempt public.attempts;
    v_reason  text := p_payload ->> 'reason';
begin
    select * into v_attempt from public.attempts
     where id = p_attempt_id and student_id = v_student.id for update;
    if v_attempt.id is null then raise exception 'ATTEMPT_NOT_FOUND'; end if;

    if v_attempt.status = 'in_progress'
       or (v_attempt.submit_reason = 'expired' and v_attempt.result_viewed_at is null) then
        perform private.save_answers(v_attempt, p_payload);
        perform private.finish_attempt(v_attempt.id,
            case when v_reason in ('candidate', 'timeout', 'fullscreen') then v_reason else 'candidate' end);
    end if;
    return jsonb_build_object('ok', true, 'attemptId', p_attempt_id);
end $$;

create function public.get_result(p_token text, p_attempt_id uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
    v_student public.students := private.student_for_token(p_token);
    v_attempt public.attempts;
    v_mode    text;
begin
    select * into v_attempt from public.attempts
     where id = p_attempt_id and student_id = v_student.id and status = 'submitted';
    if v_attempt.id is null then raise exception 'ATTEMPT_NOT_FOUND'; end if;
    select results_mode into v_mode from public.exams where id = v_attempt.exam_id;

    if v_mode = 'hidden' then
        return jsonb_build_object('mode', 'hidden',
            'exam', (select jsonb_build_object('title', title) from public.exams where id = v_attempt.exam_id),
            'attempt', jsonb_build_object('submitted_at', v_attempt.submitted_at, 'submit_reason', v_attempt.submit_reason));
    end if;

    update public.attempts set result_viewed_at = coalesce(result_viewed_at, now()) where id = p_attempt_id;
    return private.build_report(p_attempt_id, v_mode = 'full') || jsonb_build_object('mode', v_mode);
end $$;
