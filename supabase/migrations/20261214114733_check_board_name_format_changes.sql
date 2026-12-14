create or replace function public.enforce_unique_board_name_per_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_name text;
begin
  normalized_name := pg_catalog.lower(
    pg_catalog.btrim(
      pg_catalog.regexp_replace(new.name, '[[:space:]]+', ' ', 'g')
    )
  );

  if tg_op = 'UPDATE'
     and new.owner_id is not distinct from old.owner_id
     and new.name is not distinct from old.name then
    return new;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(new.owner_id::text || ':' || normalized_name, 0)
  );

  if exists (
    select 1
    from public.boards b
    where b.owner_id = new.owner_id
      and b.id is distinct from new.id
      and pg_catalog.lower(
        pg_catalog.btrim(
          pg_catalog.regexp_replace(b.name, '[[:space:]]+', ' ', 'g')
        )
      ) = normalized_name
  ) then
    raise exception using
      errcode = '23505',
      message = 'Dieser Boardname ist für diesen Besitzer bereits vorhanden.';
  end if;

  return new;
end;
$$;