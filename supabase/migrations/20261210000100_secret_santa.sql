begin;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema santa_private;
revoke all on schema santa_private from public, anon, authenticated, service_role;
alter default privileges in schema santa_private revoke execute on functions from public;

create table santa_private.organizers (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table santa_private.events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete restrict,
  title text not null check (char_length(title) between 1 and 100),
  event_at timestamptz not null,
  budget integer not null check (budget between 1 and 1000000),
  rules text not null check (char_length(rules) between 1 and 3000),
  deadline timestamptz not null,
  reveal_at timestamptz not null,
  sealed_at timestamptz,
  drawn_at timestamptz,
  closed_at timestamptz,
  check (isfinite(event_at) and isfinite(deadline) and isfinite(reveal_at)),
  check (drawn_at is null or (sealed_at is not null and drawn_at < reveal_at))
);
create index events_by_owner on santa_private.events(owner_id);

create table santa_private.invites (
  event_id uuid not null references santa_private.events(id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  email text not null check (char_length(email) <= 254 and email = lower(email)),
  user_id uuid references auth.users(id) on delete restrict,
  name text check (char_length(name) between 1 and 60),
  primary key (event_id, id),
  unique (event_id, email),
  unique (event_id, user_id),
  check ((name is null) = (user_id is null))
);
create index invites_by_user on santa_private.invites(user_id) where user_id is not null;

create table santa_private.wishes (
  event_id uuid not null,
  participant_id uuid not null,
  bopomofo text not null check (
    char_length(bopomofo) between 1 and 80 and
    bopomofo collate "C" ~ '^[ㄅ-ㄩ]+( [ㄅ-ㄩ]+)*$'
  ),
  primary key (event_id, participant_id),
  foreign key (event_id, participant_id) references santa_private.invites(event_id, id) on delete cascade
);

create table santa_private.assignments (
  event_id uuid not null,
  giver_id uuid not null,
  recipient_id uuid not null,
  delivered boolean not null default false,
  primary key (event_id, giver_id),
  unique (event_id, recipient_id),
  check (giver_id <> recipient_id),
  foreign key (event_id, giver_id) references santa_private.wishes(event_id, participant_id) on delete cascade,
  foreign key (event_id, recipient_id) references santa_private.wishes(event_id, participant_id) on delete cascade
);

-- Default-deny RLS. There are no direct client table grants or permissive policies.
alter table santa_private.organizers enable row level security;
alter table santa_private.events enable row level security;
alter table santa_private.invites enable row level security;
alter table santa_private.wishes enable row level security;
alter table santa_private.assignments enable row level security;
revoke all on all tables in schema santa_private from public, anon, authenticated, service_role;

create policy deny_client_access on santa_private.organizers as restrictive for all
  to anon, authenticated using (false) with check (false);
create policy deny_client_access on santa_private.events as restrictive for all
  to anon, authenticated using (false) with check (false);
create policy deny_client_access on santa_private.invites as restrictive for all
  to anon, authenticated using (false) with check (false);
create policy deny_client_access on santa_private.wishes as restrictive for all
  to anon, authenticated using (false) with check (false);
create policy deny_client_access on santa_private.assignments as restrictive for all
  to anon, authenticated using (false) with check (false);

create function santa_private.require_user() returns uuid
language plpgsql stable set search_path = ''
as $$
declare uid uuid := auth.uid();
begin
  if uid is null or not exists (
    select 1 from auth.users u
    where u.id = uid and u.email_confirmed_at is not null and u.email is not null
  ) then
    raise exception using errcode = 'P0001', message = 'AUTH_REQUIRED';
  end if;
  return uid;
end;
$$;

create function santa_private.lock_event(p_event uuid, p_owner uuid default null)
returns santa_private.events
language plpgsql set search_path = ''
as $$
declare e santa_private.events;
begin
  select * into e from santa_private.events
  where id = p_event and (p_owner is null or owner_id = p_owner) for update;
  if not found then
    raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE';
  end if;
  return e;
end;
$$;

create function santa_private.state(e santa_private.events, t timestamptz) returns text
language sql immutable set search_path = ''
as $$
  select case
    when e.closed_at is not null then 'closed'
    when e.drawn_at is not null then 'drawn'
    when e.sealed_at is not null or t >= e.deadline then 'sealed'
    else 'open'
  end;
$$;

create function santa_private.can_reveal(e santa_private.events, t timestamptz) returns boolean
language sql immutable set search_path = ''
as $$
  select e.closed_at is null and e.drawn_at is not null and t >= e.reveal_at;
$$;

create function santa_private.require_reveal(e santa_private.events, t timestamptz) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if not santa_private.can_reveal(e, t) then
    raise exception using errcode = 'P0001', message = 'REVEAL_LOCKED';
  end if;
end;
$$;

create function santa_private.settings(e santa_private.events) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object('title', e.title, 'event_at', e.event_at, 'budget', e.budget,
    'rules', e.rules, 'deadline', e.deadline);
$$;

-- Uniform integer in [0, p_bound). Reject the incomplete tail before taking modulo.
create function santa_private.random_below(p_bound integer) returns integer
language plpgsql volatile set search_path = ''
as $$
declare
  sample bytea;
  n bigint;
  ceiling bigint := 4294967296 - (4294967296 % p_bound);
begin
  loop
    sample := extensions.gen_random_bytes(4);
    n := (get_byte(sample, 0)::bigint << 24) + (get_byte(sample, 1) << 16)
       + (get_byte(sample, 2) << 8) + get_byte(sample, 3);
    if n < ceiling then return (n % p_bound)::integer; end if;
  end loop;
end;
$$;

create function santa_private.derange(p_ids uuid[]) returns uuid[]
language plpgsql volatile set search_path = ''
as $$
declare
  shuffled uuid[];
  swap_id uuid;
  n integer := cardinality(p_ids);
  i integer;
  j integer;
begin
  if n < 2 then raise exception using errcode = 'P0001', message = 'NEED_TWO'; end if;
  loop
    shuffled := p_ids;
    for i in reverse n..2 loop
      j := santa_private.random_below(i) + 1;
      swap_id := shuffled[i];
      shuffled[i] := shuffled[j];
      shuffled[j] := swap_id;
    end loop;
    if not exists (select 1 from generate_subscripts(p_ids, 1) s where p_ids[s] = shuffled[s]) then
      return shuffled;
    end if;
  end loop;
end;
$$;

create function public.santa_home() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare uid uuid := santa_private.require_user();
begin
  return jsonb_build_object(
    'can_create', exists (select 1 from santa_private.organizers where user_id = uid),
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

create function public.santa_save_event(
  p_event uuid, p_title text, p_event_at timestamptz, p_budget integer,
  p_rules text, p_deadline timestamptz, p_reveal_at timestamptz
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  e santa_private.events;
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

  if p_title is null or char_length(btrim(p_title)) not between 1 and 100 or
     p_rules is null or char_length(btrim(p_rules)) not between 1 and 3000 or
     p_budget is null or p_budget not between 1 and 1000000 or
     p_event_at is null or not isfinite(p_event_at) or
     p_deadline is null or not isfinite(p_deadline) or
     p_reveal_at is null or not isfinite(p_reveal_at) then
    raise exception using errcode = 'P0001', message = 'INVALID_SETTINGS';
  end if;

  if p_event is null then
    insert into santa_private.events(owner_id, title, event_at, budget, rules, deadline, reveal_at)
    values (uid, btrim(p_title), p_event_at, p_budget, btrim(p_rules), p_deadline, p_reveal_at)
    returning id into p_event;
  else
    update santa_private.events set title = btrim(p_title), event_at = p_event_at,
      budget = p_budget, rules = btrim(p_rules), deadline = p_deadline, reveal_at = p_reveal_at
    where id = p_event;
  end if;
  return p_event;
end;
$$;

create function public.santa_admin(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  e santa_private.events;
  t timestamptz := statement_timestamp();
begin
  select * into e from santa_private.events where id = p_event and owner_id = uid;
  if not found then raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE'; end if;
  return santa_private.settings(e) || jsonb_build_object(
    'reveal_at', e.reveal_at, 'server_now', t, 'state', santa_private.state(e, t),
    'can_reveal', santa_private.can_reveal(e, t),
    'roster', coalesce((
      select jsonb_agg(jsonb_build_object('id', i.id, 'email', i.email, 'name', i.name,
        'submitted', w.participant_id is not null) order by i.email)
      from santa_private.invites i left join santa_private.wishes w
        on (w.event_id, w.participant_id) = (i.event_id, i.id)
      where i.event_id = p_event
    ), '[]'::jsonb)
  );
end;
$$;

create function public.santa_add_invites(p_event uuid, p_emails text[]) returns void
language plpgsql security definer set search_path = ''
as $$
declare e santa_private.events := santa_private.lock_event(p_event, santa_private.require_user());
begin
  if santa_private.state(e, clock_timestamp()) <> 'open' then
    raise exception using errcode = 'P0001', message = 'SUBMISSIONS_CLOSED';
  end if;
  if coalesce(cardinality(p_emails), 0) not between 1 and 200 or exists (
    select 1 from unnest(p_emails) addr where addr is null or
      char_length(btrim(addr)) > 254 or btrim(addr) !~ '^[^[:space:]@]+@[^[:space:]@.]+([.][^[:space:]@.]+)+$'
  ) then
    raise exception using errcode = 'P0001', message = 'INVALID_EMAILS';
  end if;
  insert into santa_private.invites(event_id, email)
    select p_event, lower(btrim(addr)) from unnest(p_emails) addr
    on conflict (event_id, email) do nothing;
  if (select count(*) from santa_private.invites where event_id = p_event) > 200 then
    raise exception using errcode = 'P0001', message = 'ROSTER_LIMIT';
  end if;
end;
$$;

create function public.santa_remove_invite(p_event uuid, p_invite uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare e santa_private.events := santa_private.lock_event(p_event, santa_private.require_user());
begin
  if e.closed_at is not null or e.drawn_at is not null then
    raise exception using errcode = 'P0001', message = 'ROSTER_LOCKED';
  end if;
  if exists (select 1 from santa_private.wishes where event_id = p_event and participant_id = p_invite) then
    raise exception using errcode = 'P0001', message = 'SUBMITTED_MEMBER';
  end if;
  delete from santa_private.invites where event_id = p_event and id = p_invite;
end;
$$;

create function public.santa_event(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  e santa_private.events;
  i santa_private.invites;
  t timestamptz := statement_timestamp();
  own_wish text;
begin
  select * into e from santa_private.events where id = p_event and closed_at is null;
  if not found then raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE'; end if;

  select * into i from santa_private.invites
  where event_id = p_event and (user_id = uid or (
    user_id is null and email = (select lower(u.email) from auth.users u where u.id = uid)
  )) order by (user_id is not null) desc limit 1;
  if not found or (i.user_id is null and santa_private.state(e, t) <> 'open') then
    raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE';
  end if;

  select w.bopomofo into own_wish from santa_private.wishes w
    where w.event_id = p_event and w.participant_id = i.id and i.user_id = uid;
  return santa_private.settings(e) || jsonb_build_object(
    'state', santa_private.state(e, t), 'name', i.name, 'wish', own_wish,
    'expected', (select count(*) from santa_private.invites where event_id = p_event),
    'submitted', (select count(*) from santa_private.wishes where event_id = p_event)
  );
end;
$$;

create function public.santa_join(p_event uuid, p_name text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  e santa_private.events := santa_private.lock_event(p_event);
begin
  if e.closed_at is null and exists (
    select 1 from santa_private.invites where event_id = p_event and user_id = uid
  ) then return; end if;
  if santa_private.state(e, clock_timestamp()) <> 'open' then
    raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE';
  end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 60
    or p_name ~ '[[:cntrl:]]' then
    raise exception using errcode = 'P0001', message = 'INVALID_NAME';
  end if;
  update santa_private.invites set user_id = uid, name = btrim(p_name)
    where event_id = p_event and user_id is null
      and email = (select lower(u.email) from auth.users u where u.id = uid);
  if not found then raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE'; end if;
end;
$$;

create function public.santa_submit(p_event uuid, p_wish text) returns void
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
  if p_wish is null or char_length(p_wish) > 80 or p_wish collate "C" !~ '^[ㄅ-ㄩ 　]+$' then
    raise exception using errcode = 'P0001', message = 'INVALID_WISH';
  end if;
  normalized := btrim(regexp_replace(p_wish, '[ 　]+', ' ', 'g'));
  if normalized = '' then raise exception using errcode = 'P0001', message = 'INVALID_WISH'; end if;

  insert into santa_private.wishes(event_id, participant_id, bopomofo)
    values (p_event, participant, normalized)
    on conflict (event_id, participant_id) do update set bopomofo = excluded.bopomofo;
end;
$$;

create function public.santa_seal(p_event uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare e santa_private.events := santa_private.lock_event(p_event, santa_private.require_user());
begin
  if e.closed_at is not null then raise exception using errcode = 'P0001', message = 'EVENT_CLOSED'; end if;
  update santa_private.events set sealed_at = coalesce(sealed_at, clock_timestamp()) where id = p_event;
end;
$$;

create function public.santa_draw(p_event uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  e santa_private.events := santa_private.lock_event(p_event, santa_private.require_user());
  participants uuid[];
  recipients uuid[];
  drawn_time timestamptz;
begin
  -- A second caller takes the same row lock and observes the committed draw.
  if e.drawn_at is not null then return; end if;
  if e.closed_at is not null then raise exception using errcode = 'P0001', message = 'EVENT_CLOSED'; end if;
  select array_agg(id order by id) into participants from santa_private.invites where event_id = p_event;
  if coalesce(cardinality(participants), 0) < 2 then
    raise exception using errcode = 'P0001', message = 'NEED_TWO';
  end if;
  if (select count(*) from santa_private.wishes where event_id = p_event) <> cardinality(participants) then
    raise exception using errcode = 'P0001', message = 'WISHES_MISSING';
  end if;

  recipients := santa_private.derange(participants);
  drawn_time := clock_timestamp();
  if drawn_time >= e.reveal_at then
    raise exception using errcode = 'P0001', message = 'REVEAL_MUST_BE_FUTURE';
  end if;
  insert into santa_private.assignments(event_id, giver_id, recipient_id)
    select p_event, participants[s], recipients[s] from generate_subscripts(participants, 1) s;
  update santa_private.events set drawn_at = drawn_time, sealed_at = coalesce(sealed_at, drawn_time)
    where id = p_event;
end;
$$;

create function public.santa_result(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  result jsonb;
begin
  select jsonb_build_object('bopomofo', w.bopomofo, 'budget', e.budget,
    'event_at', e.event_at, 'rules', e.rules) into result
  from santa_private.events e
    join santa_private.invites i on i.event_id = e.id and i.user_id = uid
    join santa_private.assignments a on (a.event_id, a.giver_id) = (i.event_id, i.id)
    join santa_private.wishes w on (w.event_id, w.participant_id) = (a.event_id, a.recipient_id)
  where e.id = p_event and e.drawn_at is not null and e.closed_at is null;
  if not found then raise exception using errcode = 'P0001', message = 'RESULT_UNAVAILABLE'; end if;
  return result;
end;
$$;

create function public.santa_reveal(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  e santa_private.events;
begin
  select * into e from santa_private.events where id = p_event and owner_id = uid;
  if not found then raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE'; end if;
  perform santa_private.require_reveal(e, statement_timestamp());
  return (
    select jsonb_agg(jsonb_build_object('id', a.giver_id, 'giver', g.name,
      'recipient', r.name, 'bopomofo', w.bopomofo, 'delivered', a.delivered)
      order by g.name, a.giver_id)
    from santa_private.assignments a
      join santa_private.invites g on (g.event_id, g.id) = (a.event_id, a.giver_id)
      join santa_private.invites r on (r.event_id, r.id) = (a.event_id, a.recipient_id)
      join santa_private.wishes w on (w.event_id, w.participant_id) = (a.event_id, a.recipient_id)
    where a.event_id = p_event
  );
end;
$$;

create function public.santa_delivery(p_event uuid, p_giver uuid, p_delivered boolean) returns void
language plpgsql security definer set search_path = ''
as $$
declare e santa_private.events := santa_private.lock_event(p_event, santa_private.require_user());
begin
  perform santa_private.require_reveal(e, clock_timestamp());
  if p_delivered is null then raise exception using errcode = 'P0001', message = 'INVALID_DELIVERY'; end if;
  update santa_private.assignments set delivered = p_delivered where event_id = p_event and giver_id = p_giver;
  if not found then raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE'; end if;
end;
$$;

create function public.santa_close(p_event uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  e santa_private.events := santa_private.lock_event(p_event, santa_private.require_user());
  t timestamptz := clock_timestamp();
begin
  if e.drawn_at is not null and t < greatest(e.event_at, e.reveal_at) then
    raise exception using errcode = 'P0001', message = 'EVENT_IN_PROGRESS';
  end if;
  update santa_private.events set closed_at = coalesce(closed_at, t) where id = p_event;
end;
$$;

create function public.santa_delete(p_event uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare e santa_private.events := santa_private.lock_event(p_event, santa_private.require_user());
begin
  if e.closed_at is null then raise exception using errcode = 'P0001', message = 'CLOSE_FIRST'; end if;
  delete from santa_private.events where id = p_event;
end;
$$;

revoke all on all functions in schema santa_private from public, anon, authenticated, service_role;

-- Supabase projects may grant execute on new public functions by default.
do $$
declare signature text;
begin
  foreach signature in array array[
    'santa_home()', 'santa_save_event(uuid,text,timestamptz,integer,text,timestamptz,timestamptz)',
    'santa_admin(uuid)', 'santa_add_invites(uuid,text[])', 'santa_remove_invite(uuid,uuid)',
    'santa_event(uuid)', 'santa_join(uuid,text)', 'santa_submit(uuid,text)', 'santa_seal(uuid)',
    'santa_draw(uuid)', 'santa_result(uuid)', 'santa_reveal(uuid)', 'santa_delivery(uuid,uuid,boolean)',
    'santa_close(uuid)', 'santa_delete(uuid)'
  ] loop
    execute 'revoke all on function public.' || signature || ' from public, anon, authenticated, service_role';
    execute 'grant execute on function public.' || signature || ' to authenticated';
  end loop;
end;
$$;

commit;
