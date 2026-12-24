-- SBI Mains deducts a quarter of the marks: 0.375 and 0.125. Two decimals would
-- round those, so section marks now keep three. The view and trigger read these
-- columns and must be rebuilt around the change.
drop view private.numbered_questions;
drop trigger rescore_on_marks_change on public.exam_sections;

alter table public.exam_sections
    alter column marks_correct type numeric(7, 3),
    alter column marks_negative type numeric(7, 3);

create view private.numbered_questions as
select q.*, s.exam_id, s.position as section_position, s.name as section_name,
       s.marks_correct, s.marks_negative,
       (row_number() over (partition by s.exam_id order by s.position, q.position, q.id))::int as number
from public.questions q
join public.exam_sections s on s.id = q.section_id;

create trigger rescore_on_marks_change after update of marks_correct, marks_negative on public.exam_sections
    for each row when (old.marks_correct is distinct from new.marks_correct
                    or old.marks_negative is distinct from new.marks_negative)
    execute function private.rescore_after_key_change();
