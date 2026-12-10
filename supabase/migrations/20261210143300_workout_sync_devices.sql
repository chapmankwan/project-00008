create table if not exists public.workout_sync_devices (
    user_id uuid not null references auth.users (id) on delete cascade,
    session_id uuid not null,
    device_name text not null check (length(device_name) between 1 and 80),
    created_at timestamptz not null default pg_catalog.now(),
    last_seen_at timestamptz not null default pg_catalog.now(),
    revoked_at timestamptz,
    primary key (user_id, session_id)
);

create index if not exists workout_sync_devices_user_last_seen_idx
    on public.workout_sync_devices (user_id, last_seen_at desc);

alter table public.workout_sync_devices enable row level security;
revoke all on public.workout_sync_devices from anon, authenticated;

create or replace function public.register_workout_sync_device(
    p_device_name text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user_id uuid := auth.uid();
    v_session_id_text text := auth.jwt() ->> 'session_id';
    v_session_id uuid;
    v_registered boolean;
begin
    if v_user_id is null then
        raise exception using errcode = '42501', message = 'Authentication required';
    end if;
    if v_session_id_text is null or v_session_id_text !~ '^[0-9a-f-]{36}$' then
        raise exception using errcode = '42501', message = 'A valid auth session is required for device registration';
    end if;
    if p_device_name is null
        or length(pg_catalog.btrim(p_device_name)) not between 1 and 80 then
        raise exception using errcode = '22023', message = 'Invalid device registration';
    end if;
    v_session_id := v_session_id_text::uuid;

    insert into public.workout_sync_devices as existing (
        user_id,
        session_id,
        device_name
    )
    values (
        v_user_id,
        v_session_id,
        pg_catalog.btrim(p_device_name)
    )
    on conflict (user_id, session_id) do update
    set last_seen_at = pg_catalog.clock_timestamp()
    where existing.revoked_at is null
    returning true into v_registered;

    if v_registered is distinct from true then
        raise exception using errcode = '42501', message = 'This device has been revoked from sync access';
    end if;
    return true;
end;
$$;

create or replace function public.assert_active_workout_sync_device()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user_id uuid := auth.uid();
    v_session_id_text text := auth.jwt() ->> 'session_id';
    v_session_id uuid;
begin
    if v_user_id is null then
        raise exception using errcode = '42501', message = 'Authentication required';
    end if;

    if v_session_id_text is null or v_session_id_text !~ '^[0-9a-f-]{36}$' then
        raise exception using errcode = '42501', message = 'A valid auth session is required for sync';
    end if;
    v_session_id := v_session_id_text::uuid;

    update public.workout_sync_devices as device
    set last_seen_at = pg_catalog.clock_timestamp()
    where device.user_id = v_user_id
        and device.session_id = v_session_id
        and device.revoked_at is null;
    if not found then
        raise exception using errcode = '42501', message = 'This device is not registered or has been revoked from sync access';
    end if;
end;
$$;

create or replace function public.list_workout_sync_devices()
returns table (
    session_id text,
    device_name text,
    created_at text,
    last_seen_at text,
    revoked_at text,
    is_current boolean
)
language sql
security definer
set search_path = ''
as $$
    select
        device.session_id::text,
        device.device_name,
        device.created_at::text,
        device.last_seen_at::text,
        device.revoked_at::text,
        device.session_id::text = (auth.jwt() ->> 'session_id')
    from public.workout_sync_devices as device
    where device.user_id = auth.uid()
    order by device.last_seen_at desc
$$;

create or replace function public.revoke_workout_sync_device(p_session_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user_id uuid := auth.uid();
begin
    if v_user_id is null then
        raise exception using errcode = '42501', message = 'Authentication required';
    end if;

    update public.workout_sync_devices as device
    set revoked_at = coalesce(device.revoked_at, pg_catalog.clock_timestamp())
    where device.user_id = v_user_id
        and device.session_id = p_session_id;
    return found;
end;
$$;

alter function public.push_workout_changes(jsonb) rename to push_workout_changes_unchecked;
alter function public.pull_workout_changes(bigint, integer) rename to pull_workout_changes_unchecked;

create or replace function public.push_workout_changes(p_items jsonb)
returns table (
    table_name text,
    record_id text,
    accepted boolean,
    payload jsonb,
    deleted boolean,
    client_updated_at text,
    revision text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
    perform public.assert_active_workout_sync_device();
    return query
    select
        pushed.table_name,
        pushed.record_id,
        pushed.accepted,
        pushed.payload,
        pushed.deleted,
        pushed.client_updated_at,
        pushed.revision
    from public.push_workout_changes_unchecked(p_items) as pushed;
end;
$$;

create or replace function public.pull_workout_changes(
    p_after_revision bigint,
    p_limit integer default 500
)
returns table (
    table_name text,
    record_id text,
    payload jsonb,
    deleted boolean,
    client_updated_at text,
    revision text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
    perform public.assert_active_workout_sync_device();
    return query
    select
        pulled.table_name,
        pulled.record_id,
        pulled.payload,
        pulled.deleted,
        pulled.client_updated_at,
        pulled.revision
    from public.pull_workout_changes_unchecked(p_after_revision, p_limit) as pulled;
end;
$$;

revoke all on function public.register_workout_sync_device(text) from public, anon;
revoke all on function public.assert_active_workout_sync_device() from public, anon, authenticated;
revoke all on function public.list_workout_sync_devices() from public, anon;
revoke all on function public.revoke_workout_sync_device(uuid) from public, anon;
revoke all on function public.push_workout_changes_unchecked(jsonb) from public, anon, authenticated;
revoke all on function public.pull_workout_changes_unchecked(bigint, integer) from public, anon, authenticated;
revoke all on function public.push_workout_changes(jsonb) from public, anon;
revoke all on function public.pull_workout_changes(bigint, integer) from public, anon;
grant execute on function public.register_workout_sync_device(text) to authenticated;
grant execute on function public.list_workout_sync_devices() to authenticated;
grant execute on function public.revoke_workout_sync_device(uuid) to authenticated;
grant execute on function public.push_workout_changes(jsonb) to authenticated;
grant execute on function public.pull_workout_changes(bigint, integer) to authenticated;

notify pgrst, 'reload schema';
