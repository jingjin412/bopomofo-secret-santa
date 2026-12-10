begin;

alter table santa_private.events
  add column wish_limit integer not null default 80 check (wish_limit between 1 and 80);
alter table santa_private.events alter column wish_limit set default 6;

alter table santa_private.wishes
  drop constraint wishes_bopomofo_check,
  add constraint wishes_bopomofo_check check (
    char_length(replace(bopomofo, ' ', '')) between 1 and 80 and
    bopomofo collate "C" ~ '^[ㄅ-ㄩ]+( [ㄅ-ㄩ]+)*$'
  );

create or replace function santa_private.settings(e santa_private.events) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object(
    'title', e.title, 'event_at', e.event_at,
    'budget', jsonb_build_object('min', e.budget, 'max', e.budget_max),
    'rules', e.rules, 'deadline', e.deadline, 'wish_limit', e.wish_limit
  );
$$;

alter function public.santa_save_event(uuid,text,timestamptz,integer,text,timestamptz,timestamptz,integer)
  set schema santa_private;
alter function santa_private.santa_save_event(uuid,text,timestamptz,integer,text,timestamptz,timestamptz,integer)
  rename to save_event;
revoke all on function santa_private.save_event(uuid,text,timestamptz,integer,text,timestamptz,timestamptz,integer)
  from public, anon, authenticated, service_role;

create function public.santa_save_event(
  p_event uuid, p_title text, p_event_at timestamptz, p_budget integer,
  p_rules text, p_deadline timestamptz, p_reveal_at timestamptz,
  p_budget_max integer default null, p_wish_limit integer default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  event_id uuid;
  e santa_private.events;
begin
  event_id := santa_private.save_event(p_event, p_title, p_event_at, p_budget,
    p_rules, p_deadline, p_reveal_at, p_budget_max);
  if p_wish_limit is null then return event_id; end if;
  if p_wish_limit not between 1 and 80 then
    raise exception using errcode = 'P0001', message = 'INVALID_WISH_LIMIT';
  end if;

  select * into e from santa_private.events where id = event_id;
  if p_wish_limit = e.wish_limit then return event_id; end if;

  -- The event is already locked by save_event, which serializes edits with submissions.
  if p_event is not null and (santa_private.state(e, clock_timestamp()) <> 'open' or exists (
    select 1 from santa_private.wishes w where w.event_id = e.id
  )) then
    raise exception using errcode = 'P0001', message = 'WISH_LIMIT_LOCKED';
  end if;

  update santa_private.events set wish_limit = p_wish_limit where id = event_id;
  return event_id;
end;
$$;

revoke all on function public.santa_save_event(uuid,text,timestamptz,integer,text,timestamptz,timestamptz,integer,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.santa_save_event(uuid,text,timestamptz,integer,text,timestamptz,timestamptz,integer,integer)
  to authenticated;

create or replace function public.santa_submit(p_event uuid, p_wish text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  e santa_private.events := santa_private.lock_event(p_event);
  participant uuid;
  normalized text;
begin
  select id into participant from santa_private.invites where event_id = p_event and user_id = uid;
  if not found or e.closed_at is not null then
    raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE';
  end if;
  if santa_private.state(e, clock_timestamp()) <> 'open' then
    raise exception using errcode = 'P0001', message = 'SUBMISSIONS_CLOSED';
  end if;
  if p_wish is null or char_length(p_wish) > 240 or p_wish collate "C" !~ '^[ㄅ-ㄩ 　]+$' then
    raise exception using errcode = 'P0001', message = 'INVALID_WISH';
  end if;

  normalized := btrim(regexp_replace(p_wish, '[ 　]+', ' ', 'g'));
  if normalized = '' then raise exception using errcode = 'P0001', message = 'INVALID_WISH'; end if;
  if char_length(replace(normalized, ' ', '')) > e.wish_limit then
    raise exception using errcode = 'P0001', message = 'WISH_TOO_LONG';
  end if;

  insert into santa_private.wishes(event_id, participant_id, bopomofo)
    values (p_event, participant, normalized)
    on conflict (event_id, participant_id) do update set bopomofo = excluded.bopomofo;
end;
$$;

commit;
