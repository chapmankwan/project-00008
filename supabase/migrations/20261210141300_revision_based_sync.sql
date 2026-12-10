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
declare
    v_user_id uuid := auth.uid();
    v_item jsonb;
    v_table_name text;
    v_record_id text;
    v_operation text;
    v_payload jsonb;
    v_timestamp_text text;
    v_timestamp bigint;
    v_base_revision_text text;
    v_base_revision bigint;
    v_accepted boolean;
    v_current_payload jsonb;
    v_current_deleted boolean;
    v_current_timestamp bigint;
    v_current_revision bigint;
begin
    if v_user_id is null then
        raise exception using errcode = '42501', message = 'Authentication required';
    end if;
    if p_items is null or pg_catalog.jsonb_typeof(p_items) is distinct from 'array' then
        raise exception using errcode = '22023', message = 'items must be an array';
    end if;
    if pg_catalog.jsonb_array_length(p_items) > 200 then
        raise exception using errcode = '22023', message = 'At most 200 items may be pushed at once';
    end if;

    for v_item in
        select source.value
        from pg_catalog.jsonb_array_elements(p_items) as source(value)
    loop
        if pg_catalog.jsonb_typeof(v_item) is distinct from 'object' then
            raise exception using errcode = '22023', message = 'Each sync item must be an object';
        end if;

        v_table_name := v_item ->> 'table';
        v_record_id := v_item ->> 'recordId';
        v_operation := v_item ->> 'op';
        v_timestamp_text := v_item ->> 'ts';
        v_base_revision_text := v_item ->> 'baseRevision';

        if v_table_name is null or v_table_name not in ('exercises', 'templates', 'templateExercises', 'sessions', 'sessionSets') then
            raise exception using errcode = '22023', message = 'Unsupported table';
        end if;
        if v_record_id is null or length(v_record_id) not between 1 and 200 then
            raise exception using errcode = '22023', message = 'Invalid record id';
        end if;
        if v_operation is null or v_operation not in ('put', 'delete') then
            raise exception using errcode = '22023', message = 'Invalid operation';
        end if;
        if pg_catalog.jsonb_typeof(v_item -> 'ts') is distinct from 'number'
            or v_timestamp_text is null
            or v_timestamp_text !~ '^[0-9]{1,16}$' then
            raise exception using errcode = '22023', message = 'Invalid update timestamp';
        end if;
        if v_base_revision_text is null or v_base_revision_text !~ '^[0-9]{1,19}$' then
            raise exception using errcode = '22023', message = 'Invalid base revision';
        end if;
        if v_base_revision_text::numeric > 9223372036854775807::numeric then
            raise exception using errcode = '22023', message = 'Invalid base revision';
        end if;

        v_timestamp := v_timestamp_text::bigint;
        v_base_revision := v_base_revision_text::bigint;
        v_payload := v_item -> 'payload';

        if v_operation = 'put' and (
            pg_catalog.jsonb_typeof(v_payload) is distinct from 'object'
            or v_payload ->> 'id' is distinct from v_record_id
        ) then
            raise exception using errcode = '22023', message = 'Put payload must contain the matching id';
        end if;

        if v_base_revision = 0 then
            insert into public.workout_sync_records (
                user_id,
                table_name,
                record_id,
                payload,
                deleted,
                client_updated_at
            )
            values (
                v_user_id,
                v_table_name,
                v_record_id,
                case when v_operation = 'put' then v_payload else null end,
                v_operation = 'delete',
                v_timestamp
            )
            on conflict (user_id, table_name, record_id) do nothing
            returning payload, deleted, client_updated_at, revision
            into v_current_payload, v_current_deleted, v_current_timestamp, v_current_revision;
        else
            update public.workout_sync_records as current_record
            set
                payload = case when v_operation = 'put' then v_payload else null end,
                deleted = v_operation = 'delete',
                client_updated_at = v_timestamp,
                revision = nextval('public.workout_sync_revision_seq')
            where current_record.user_id = v_user_id
                and current_record.table_name = v_table_name
                and current_record.record_id = v_record_id
                and current_record.revision = v_base_revision
            returning payload, deleted, client_updated_at, revision
            into v_current_payload, v_current_deleted, v_current_timestamp, v_current_revision;
        end if;

        v_accepted := found;
        if not v_accepted and v_base_revision > 0 then
            insert into public.workout_sync_records (
                user_id,
                table_name,
                record_id,
                payload,
                deleted,
                client_updated_at
            )
            values (
                v_user_id,
                v_table_name,
                v_record_id,
                case when v_operation = 'put' then v_payload else null end,
                v_operation = 'delete',
                v_timestamp
            )
            on conflict (user_id, table_name, record_id) do nothing
            returning payload, deleted, client_updated_at, revision
            into v_current_payload, v_current_deleted, v_current_timestamp, v_current_revision;
            v_accepted := found;
        end if;

        if not v_accepted then
            select
                stored.payload,
                stored.deleted,
                stored.client_updated_at,
                stored.revision
            into v_current_payload, v_current_deleted, v_current_timestamp, v_current_revision
            from public.workout_sync_records as stored
            where stored.user_id = v_user_id
                and stored.table_name = v_table_name
                and stored.record_id = v_record_id;
        end if;

        return query
        select
            v_table_name,
            v_record_id,
            v_accepted,
            v_current_payload,
            v_current_deleted,
            v_current_timestamp::text,
            v_current_revision::text;
    end loop;
end;
$$;

revoke all on function public.push_workout_changes(jsonb) from public, anon;
grant execute on function public.push_workout_changes(jsonb) to authenticated;
