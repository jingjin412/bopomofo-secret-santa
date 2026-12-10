begin;

alter table santa_private.events
  add column approval_required boolean not null default false,
  add column passphrase_hash text;
alter table santa_private.events alter column approval_required set default true;

create table santa_private.applications (
  event_id uuid not null references santa_private.events(id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  status text not null default 'pending' check (status in ('pending', 'rejected')),
  bopomofo text,
  primary key (event_id, id),
  unique (event_id, user_id),
  check ((status = 'pending') = (bopomofo is not null))
);

create table santa_private.passphrase_attempts (
  event_id uuid not null references santa_private.events(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  window_started timestamptz not null,
  attempts integer not null,
  primary key (event_id, user_id)
);

alter table santa_private.applications enable row level security;
alter table santa_private.passphrase_attempts enable row level security;
create policy deny_client_access on santa_private.applications as restrictive
  for all to anon, authenticated using (false) with check (false);
create policy deny_client_access on santa_private.passphrase_attempts as restrictive
  for all to anon, authenticated using (false) with check (false);
revoke all on santa_private.applications, santa_private.passphrase_attempts from public, anon, authenticated, service_role;

alter function public.santa_save_event(uuid,text,timestamptz,integer,text,timestamptz,timestamptz,integer,integer)
  set schema santa_private;
alter function santa_private.santa_save_event(uuid,text,timestamptz,integer,text,timestamptz,timestamptz,integer,integer)
  rename to save_event_with_limit;
alter function public.santa_add_invites(uuid,text[]) set schema santa_private;
alter function public.santa_event(uuid) set schema santa_private;
revoke all on function santa_private.save_event_with_limit(uuid,text,timestamptz,integer,text,timestamptz,timestamptz,integer,integer),
  santa_private.santa_add_invites(uuid,text[]), santa_private.santa_event(uuid) from public, anon, authenticated, service_role;

create or replace function santa_private.save_event(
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
  if p_event is not null then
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

create or replace function public.santa_home() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare uid uuid := santa_private.require_user();
begin
  return jsonb_build_object(
    'can_create', true,
    'managed', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'event_at', e.event_at,
        'state', santa_private.state(e, statement_timestamp())) order by e.event_at desc)
      from santa_private.events e where e.owner_id = uid
    ), '[]'::jsonb),
    'joined', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'event_at', e.event_at,
        'state', santa_private.state(e, statement_timestamp())) order by e.event_at desc)
      from santa_private.events e join santa_private.invites i on i.event_id = e.id
      where i.user_id = uid and e.closed_at is null
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.santa_admin(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  e santa_private.events;
  own_invite santa_private.invites;
  t timestamptz := statement_timestamp();
begin
  select * into e from santa_private.events where id = p_event and owner_id = uid;
  if not found then raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE'; end if;
  own_invite := santa_private.find_invite(p_event, uid);
  return santa_private.settings(e) || jsonb_build_object(
    'reveal_at', e.reveal_at, 'server_now', t, 'state', santa_private.state(e, t),
    'own_invite', case
      when own_invite.user_id is not null then 'joined'
      when own_invite.id is not null then 'invited'
      else 'missing'
    end,
    'approval_required', e.approval_required,
    'passphrase_required', e.passphrase_hash is not null,
    'applications', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'status', a.status)
        order by a.name, a.id)
      from santa_private.applications a where a.event_id = p_event
    ), '[]'::jsonb),
    'can_reveal', santa_private.can_reveal(e, t),
    'roster', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id,
        'email', case when e.approval_required then null else i.email end, 'name', i.name,
        'submitted', w.participant_id is not null) order by i.email)
      from santa_private.invites i left join santa_private.wishes w
        on (w.event_id, w.participant_id) = (i.event_id, i.id)
      where i.event_id = p_event
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function santa_private.save_event_with_limit(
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
  ) or exists (select 1 from santa_private.applications a where a.event_id = e.id)) then
    raise exception using errcode = 'P0001', message = 'WISH_LIMIT_LOCKED';
  end if;

  update santa_private.events set wish_limit = p_wish_limit where id = event_id;
  return event_id;
end;
$$;

create function public.santa_save_event(
  p_event uuid, p_title text, p_event_at timestamptz, p_budget integer,
  p_rules text, p_deadline timestamptz, p_reveal_at timestamptz, p_budget_max integer default null,
  p_wish_limit integer default null, p_passphrase text default null, p_clear_passphrase boolean default false
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  result_id uuid;
  phrase text := nullif(btrim(p_passphrase), '');
  e santa_private.events;
begin
  result_id := santa_private.save_event_with_limit(p_event, p_title, p_event_at, p_budget, p_rules,
    p_deadline, p_reveal_at, p_budget_max, p_wish_limit);
  if phrase is null and p_clear_passphrase is not true then return result_id; end if;
  select * into e from santa_private.events where id = result_id;
  if not e.approval_required or (p_event is not null and santa_private.state(e, clock_timestamp()) <> 'open') then
    raise exception using errcode = 'P0001', message = 'SUBMISSIONS_CLOSED';
  end if;
  if char_length(phrase) > 64 or (phrase is not null and p_clear_passphrase is true) then
    raise exception using errcode = 'P0001', message = 'INVALID_PASSPHRASE';
  end if;
  update santa_private.events set passphrase_hash = case when phrase is null then null else
    extensions.crypt(encode(extensions.digest(phrase, 'sha256'), 'hex'), extensions.gen_salt('bf', 8)) end
  where id = result_id;
  delete from santa_private.passphrase_attempts where event_id = result_id;
  return result_id;
end;
$$;

create function public.santa_add_invites(p_event uuid, p_emails text[]) returns void
language plpgsql security definer set search_path = ''
as $$
declare e santa_private.events := santa_private.lock_event(p_event, santa_private.require_user());
begin
  if e.approval_required then
    raise exception using errcode = 'P0001', message = 'APPROVAL_REQUIRED';
  end if;
  perform santa_private.santa_add_invites(p_event, p_emails);
end;
$$;

create function public.santa_event(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  e santa_private.events;
  t timestamptz := statement_timestamp();
  application_status text;
  event_state text;
begin
  select * into e from santa_private.events where id = p_event and closed_at is null;
  if not found then raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE'; end if;
  if not e.approval_required or exists (
    select 1 from santa_private.invites where event_id = p_event and user_id = uid
  ) then
    return santa_private.santa_event(p_event);
  end if;
  select status into application_status from santa_private.applications where event_id = p_event and user_id = uid;
  event_state := santa_private.state(e, t);
  if application_status is null and event_state <> 'open' then
    raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE';
  end if;
  return santa_private.settings(e) || jsonb_build_object('state', event_state,
    'name', null, 'wish', null, 'expected', 0, 'submitted', 0,
    'application', coalesce(application_status, 'new'), 'passphrase_required', e.passphrase_hash is not null);
end;
$$;

-- Return errors as statuses so failed attempts are committed and still count against the limit.
create function santa_private.check_passphrase(e santa_private.events, uid uuid, phrase text) returns text
language plpgsql set search_path = ''
as $$
declare
  t timestamptz := clock_timestamp();
  used integer;
  previous_window timestamptz;
begin
  if e.passphrase_hash is null then return 'ok'; end if;
  select attempts, window_started into used, previous_window
    from santa_private.passphrase_attempts where event_id = e.id and user_id = uid;
  if used >= 8 and previous_window > t - interval '5 minutes' then return 'rate_limited'; end if;
  if phrase is not null and char_length(phrase) <= 64 and
    extensions.crypt(encode(extensions.digest(btrim(phrase), 'sha256'), 'hex'), e.passphrase_hash) = e.passphrase_hash then
    delete from santa_private.passphrase_attempts where event_id = e.id and user_id = uid;
    return 'ok';
  end if;
  insert into santa_private.passphrase_attempts as a values (e.id, uid, t, 1)
    on conflict (event_id, user_id) do update set
      attempts = case when a.window_started <= t - interval '5 minutes' then 1 else a.attempts + 1 end,
      window_started = case when a.window_started <= t - interval '5 minutes' then t else a.window_started end;
  return 'bad_passphrase';
end;
$$;

create function public.santa_application_gate(p_event uuid, p_passphrase text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  e santa_private.events := santa_private.lock_event(p_event);
begin
  if not e.approval_required or santa_private.state(e, clock_timestamp()) <> 'open' then
    raise exception using errcode = 'P0001', message = 'SUBMISSIONS_CLOSED';
  end if;
  return santa_private.check_passphrase(e, uid, p_passphrase);
end;
$$;

create function public.santa_apply(p_event uuid, p_name text, p_wish text, p_passphrase text default null)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  e santa_private.events := santa_private.lock_event(p_event);
  gate text;
  normalized text;
begin
  if not e.approval_required or santa_private.state(e, clock_timestamp()) <> 'open' then
    raise exception using errcode = 'P0001', message = 'SUBMISSIONS_CLOSED';
  end if;
  if exists (select 1 from santa_private.applications where event_id = p_event and user_id = uid)
    or exists (select 1 from santa_private.invites where event_id = p_event and user_id = uid) then
    return 'ok';
  end if;
  gate := santa_private.check_passphrase(e, uid, p_passphrase);
  if gate <> 'ok' then return gate; end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 60 or p_name ~ '[[:cntrl:]]' then
    raise exception using errcode = 'P0001', message = 'INVALID_NAME';
  end if;
  if p_wish is null or char_length(p_wish) > 240 or p_wish collate "C" !~ '^[ㄅ-ㄩ 　]+$' then
    raise exception using errcode = 'P0001', message = 'INVALID_WISH';
  end if;
  normalized := btrim(regexp_replace(p_wish, '[ 　]+', ' ', 'g'));
  if normalized = '' then raise exception using errcode = 'P0001', message = 'INVALID_WISH'; end if;
  if char_length(replace(normalized, ' ', '')) > e.wish_limit then
    raise exception using errcode = 'P0001', message = 'WISH_TOO_LONG';
  end if;
  insert into santa_private.applications(event_id, user_id, name, bopomofo)
    values (p_event, uid, btrim(p_name), normalized);
  return 'ok';
end;
$$;

create function public.santa_review_application(p_event uuid, p_application uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  e santa_private.events := santa_private.lock_event(p_event, santa_private.require_user());
  a santa_private.applications;
  address text;
  participant uuid;
begin
  if not e.approval_required or santa_private.state(e, clock_timestamp()) <> 'open' then
    raise exception using errcode = 'P0001', message = 'SUBMISSIONS_CLOSED';
  end if;
  if p_approve is null then raise exception using errcode = 'P0001', message = 'INVALID_REVIEW'; end if;
  select * into a from santa_private.applications where event_id = p_event and id = p_application;
  if not found or a.status <> 'pending' then return; end if;

  if p_approve then
    if (select count(*) from santa_private.invites where event_id = p_event) >= 200 then
      raise exception using errcode = 'P0001', message = 'ROSTER_LIMIT';
    end if;
    select lower(email) into address from auth.users where id = a.user_id and email_confirmed_at is not null;
    if address is null then raise exception using errcode = 'P0001', message = 'INVALID_REVIEW'; end if;
    insert into santa_private.invites(event_id, email, user_id, name)
      values (p_event, address, a.user_id, a.name)
      on conflict (event_id, email) do nothing returning id into participant;
    if participant is null then raise exception using errcode = 'P0001', message = 'INVALID_REVIEW'; end if;
    insert into santa_private.wishes(event_id, participant_id, bopomofo) values (p_event, participant, a.bopomofo);
    delete from santa_private.applications where event_id = p_event and id = a.id;
  else
    update santa_private.applications set status = 'rejected', bopomofo = null
      where event_id = p_event and id = a.id;
  end if;
end;
$$;

revoke all on function santa_private.check_passphrase(santa_private.events,uuid,text) from public, anon, authenticated, service_role;
do $$
declare signature text;
begin
  foreach signature in array array[
    'santa_save_event(uuid,text,timestamptz,integer,text,timestamptz,timestamptz,integer,integer,text,boolean)',
    'santa_add_invites(uuid,text[])', 'santa_event(uuid)', 'santa_application_gate(uuid,text)',
    'santa_apply(uuid,text,text,text)', 'santa_review_application(uuid,uuid,boolean)'
  ] loop
    execute 'revoke all on function public.' || signature || ' from public, anon, authenticated, service_role';
    execute 'grant execute on function public.' || signature || ' to authenticated';
  end loop;
end;
$$;

commit;
