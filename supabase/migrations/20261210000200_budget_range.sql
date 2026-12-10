begin;

alter table santa_private.events add column budget_max integer;
update santa_private.events set budget_max = budget;
alter table santa_private.events
  alter column budget_max set not null,
  add constraint events_budget_max_check check (budget_max between budget and 1000000);

create or replace function santa_private.settings(e santa_private.events) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object(
    'title', e.title, 'event_at', e.event_at,
    'budget', jsonb_build_object('min', e.budget, 'max', e.budget_max),
    'rules', e.rules, 'deadline', e.deadline
  );
$$;

drop function public.santa_save_event(uuid, text, timestamptz, integer, text, timestamptz, timestamptz);

create function public.santa_save_event(
  p_event uuid, p_title text, p_event_at timestamptz, p_budget integer,
  p_rules text, p_deadline timestamptz, p_reveal_at timestamptz, p_budget_max integer default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  e santa_private.events;
  upper_budget integer := coalesce(p_budget_max, p_budget);
begin
  if p_event is null then
    if not exists (select 1 from santa_private.organizers where user_id = uid) then
      raise exception using errcode = 'P0001', message = 'FORBIDDEN';
    end if;
  else
    e := santa_private.lock_event(p_event, uid);
    if e.closed_at is not null then
      raise exception using errcode = 'P0001', message = 'EVENT_CLOSED';
    end if;
    if e.drawn_at is not null and p_reveal_at is distinct from e.reveal_at then
      raise exception using errcode = 'P0001', message = 'REVEAL_FROZEN';
    end if;
    if (e.sealed_at is not null or e.drawn_at is not null or clock_timestamp() >= e.deadline)
        and p_deadline is distinct from e.deadline then
      raise exception using errcode = 'P0001', message = 'SUBMISSIONS_CLOSED';
    end if;
  end if;

  if p_budget is null or p_budget not between 1 and 1000000 or
     upper_budget not between p_budget and 1000000 then
    raise exception using errcode = 'P0001', message = 'INVALID_BUDGET';
  end if;

  if p_title is null or char_length(btrim(p_title)) not between 1 and 100 or
     p_rules is null or char_length(btrim(p_rules)) not between 1 and 3000 or
     p_event_at is null or not isfinite(p_event_at) or
     p_deadline is null or not isfinite(p_deadline) or
     p_reveal_at is null or not isfinite(p_reveal_at) then
    raise exception using errcode = 'P0001', message = 'INVALID_SETTINGS';
  end if;

  if p_event is null then
    insert into santa_private.events(owner_id, title, event_at, budget, budget_max, rules, deadline, reveal_at)
    values (uid, btrim(p_title), p_event_at, p_budget, upper_budget, btrim(p_rules), p_deadline, p_reveal_at)
    returning id into p_event;
  else
    update santa_private.events set title = btrim(p_title), event_at = p_event_at,
      budget = p_budget, budget_max = upper_budget, rules = btrim(p_rules),
      deadline = p_deadline, reveal_at = p_reveal_at
    where id = p_event;
  end if;
  return p_event;
end;
$$;

revoke all on function public.santa_save_event(uuid, text, timestamptz, integer, text, timestamptz, timestamptz, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.santa_save_event(uuid, text, timestamptz, integer, text, timestamptz, timestamptz, integer)
  to authenticated;

create or replace function public.santa_result(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  result jsonb;
begin
  select jsonb_build_object(
    'bopomofo', w.bopomofo, 'budget', jsonb_build_object('min', e.budget, 'max', e.budget_max),
    'event_at', e.event_at, 'rules', e.rules
  ) into result
  from santa_private.events e
    join santa_private.invites i on i.event_id = e.id and i.user_id = uid
    join santa_private.assignments a on (a.event_id, a.giver_id) = (i.event_id, i.id)
    join santa_private.wishes w on (w.event_id, w.participant_id) = (a.event_id, a.recipient_id)
  where e.id = p_event and e.drawn_at is not null and e.closed_at is null;
  if not found then raise exception using errcode = 'P0001', message = 'RESULT_UNAVAILABLE'; end if;
  return result;
end;
$$;

commit;
