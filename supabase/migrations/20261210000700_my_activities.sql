begin;

create or replace function public.santa_home() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := santa_private.require_user();
  t timestamptz := statement_timestamp();
begin
  return jsonb_build_object(
    'can_create', true,
    'managed', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'event_at', e.event_at,
        'state', santa_private.state(e, t)) order by e.event_at desc)
      from santa_private.events e where e.owner_id = uid
    ), '[]'::jsonb),
    'joined', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'event_at', e.event_at,
        'state', santa_private.state(e, t)) order by e.event_at desc)
      from santa_private.events e join santa_private.invites i on i.event_id = e.id
      where i.user_id = uid and e.closed_at is null
    ), '[]'::jsonb),
    'applications', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'title', e.title, 'event_at', e.event_at,
        'state', santa_private.state(e, t), 'status', a.status) order by e.event_at desc)
      from santa_private.events e join santa_private.applications a on a.event_id = e.id
      where a.user_id = uid and e.closed_at is null
    ), '[]'::jsonb)
  );
end;
$$;

commit;
