-- Notify users when they are added to a board.
-- The creator's own owner membership is intentionally not announced.
create or replace function public.notify_board_assignment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_board_name text;
  v_actor_name text;
begin
  if new.user_id = auth.uid() then
    return new;
  end if;

  select b.name
    into v_board_name
    from public.boards b
   where b.id = new.board_id;

  select coalesce(nullif(p.full_name, ''), 'Ein Teammitglied')
    into v_actor_name
    from public.profiles p
   where p.id = auth.uid();

  insert into public.notifications (
    user_id, board_id, type, title, body
  )
  values (
    new.user_id,
    new.board_id,
    'board_assignment',
    'Neues Board zugewiesen',
    coalesce(v_actor_name, 'Ein Teammitglied')
      || ' hat dich zum Board „'
      || left(coalesce(v_board_name, 'Neues Board'), 120)
      || '“ hinzugefügt.'
  );

  return new;
end;
$$;

drop trigger if exists board_members_assignment_notification on public.board_members;
create trigger board_members_assignment_notification
after insert on public.board_members
for each row
execute function public.notify_board_assignment();
