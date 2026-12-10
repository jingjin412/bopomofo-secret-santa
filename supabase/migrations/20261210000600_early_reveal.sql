begin;

create table santa_private.reveal_changes (
  id bigint generated always as identity primary key,
  event_id uuid not null references santa_private.events(id) on delete cascade,
  previous_at timestamptz not null,
  reveal_at timestamptz not null,
  changed_at timestamptz not null,
  kind text not null check (kind in ('immediate', 'rescheduled')),
  check (reveal_at < previous_at)
);
create index reveal_changes_by_event on santa_private.reveal_changes(event_id, id desc);

alter table santa_private.reveal_changes enable row level security;
create policy deny_client_access on santa_private.reveal_changes as restrictive
  for all to anon, authenticated using (false) with check (false);
revoke all on santa_private.reveal_changes from public, anon, authenticated, service_role;

create function public.santa_advance_reveal(p_event uuid, p_reveal_at timestamptz default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  e santa_private.events := santa_private.lock_event(p_event, santa_private.require_user());
  t timestamptz := clock_timestamp();
  new_time timestamptz;
begin
  if e.drawn_at is null or e.closed_at is not null then
    raise exception using errcode = 'P0001', message = 'REVEAL_UNAVAILABLE';
  end if;
  if t >= e.reveal_at then
    raise exception using errcode = 'P0001', message = 'REVEAL_ALREADY_OPEN';
  end if;
  if p_reveal_at is not null and
    (not isfinite(p_reveal_at) or p_reveal_at <= t or p_reveal_at >= e.reveal_at) then
    raise exception using errcode = 'P0001', message = 'INVALID_EARLY_REVEAL';
  end if;

  -- An immediate release still follows the immutable draw timestamp.
  new_time := coalesce(p_reveal_at, greatest(t, e.drawn_at + interval '1 microsecond'));
  if new_time >= e.reveal_at then
    raise exception using errcode = 'P0001', message = 'REVEAL_ALREADY_OPEN';
  end if;
  update santa_private.events set reveal_at = new_time where id = e.id;
  insert into santa_private.reveal_changes(event_id, previous_at, reveal_at, changed_at, kind)
    values (e.id, e.reveal_at, new_time, t,
      case when p_reveal_at is null then 'immediate' else 'rescheduled' end);
end;
$$;

create function public.santa_reveal_history(p_event uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  e santa_private.events;
begin
  select * into e from santa_private.events where id = p_event and closed_at is null;
  if not found or (e.owner_id <> uid and not exists (
    select 1 from santa_private.invites where event_id = p_event and user_id = uid
  )) then
    raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('previous_at', c.previous_at, 'reveal_at', c.reveal_at,
      'changed_at', c.changed_at, 'kind', c.kind) order by c.id desc)
    from santa_private.reveal_changes c where c.event_id = p_event
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.santa_advance_reveal(uuid, timestamptz), public.santa_reveal_history(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.santa_advance_reveal(uuid, timestamptz), public.santa_reveal_history(uuid)
  to authenticated;

commit;
