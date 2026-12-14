-- Permit board administrators to delete boards they administer, even when
-- another user originally created the board. Owners retain delete access.
drop policy if exists boards_delete on public.boards;
create policy boards_delete
on public.boards
for delete
to authenticated
using (owner_id = (select auth.uid()) or public.board_role_for(id) = 'admin'::public.board_role);
