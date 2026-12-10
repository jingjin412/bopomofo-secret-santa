begin;

create or replace function public.santa_remove_invite(p_event uuid, p_invite uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  e santa_private.events := santa_private.lock_event(p_event, santa_private.require_user());
  participant santa_private.invites;
begin
  if e.closed_at is not null or e.drawn_at is not null then
    raise exception using errcode = 'P0001', message = 'ROSTER_LOCKED';
  end if;
  if e.approval_required then
    select * into participant from santa_private.invites where event_id = p_event and id = p_invite;
    if not found then return; end if;
    -- Keep only the review outcome so this account cannot submit another application.
    insert into santa_private.applications (event_id, user_id, name, status)
      values (p_event, participant.user_id, participant.name, 'rejected')
      on conflict (event_id, user_id) do update set status = 'rejected', bopomofo = null;
  elsif exists (select 1 from santa_private.wishes where event_id = p_event and participant_id = p_invite) then
    raise exception using errcode = 'P0001', message = 'SUBMITTED_MEMBER';
  end if;
  -- The foreign key deletes the wish in the same transaction.
  delete from santa_private.invites where event_id = p_event and id = p_invite;
end;
$$;

create or replace function public.santa_delete(p_event uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare e santa_private.events := santa_private.lock_event(p_event, santa_private.require_user());
begin
  if e.drawn_at is not null and e.closed_at is null then
    raise exception using errcode = 'P0001', message = 'CLOSE_FIRST';
  end if;
  delete from santa_private.events where id = p_event;
end;
$$;

commit;
