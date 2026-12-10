begin;

create function santa_private.find_invite(p_event uuid, p_user uuid)
returns santa_private.invites
language sql stable set search_path = ''
as $$
  select i.*
  from santa_private.invites i
  where i.event_id = p_event and (i.user_id = p_user or (
    i.user_id is null and i.email = (select lower(u.email) from auth.users u where u.id = p_user)
  ))
  order by (i.user_id is not null) desc
  limit 1;
$$;
revoke all on function santa_private.find_invite(uuid, uuid) from public, anon, authenticated, service_role;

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

create or replace function public.santa_event(p_event uuid) returns jsonb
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

  i := santa_private.find_invite(p_event, uid);
  if i.id is null then
    if e.owner_id = uid then
      raise exception using errcode = 'P0001', message = 'ORGANIZER_INVITE_REQUIRED';
    end if;
    raise exception using errcode = 'P0001', message = 'EVENT_UNAVAILABLE';
  end if;
  if i.user_id is null and santa_private.state(e, t) <> 'open' then
    raise exception using errcode = 'P0001', message = 'SUBMISSIONS_CLOSED';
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

commit;
