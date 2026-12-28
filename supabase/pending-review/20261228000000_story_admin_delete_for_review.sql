-- SUCCESS STORIES: admin can only DELETE a story (stories are collected, not published or reviewed).
-- Deletes the story and every member's part from the database and returns the media paths, so the admin page can remove the
-- files through the storage API (the database cannot delete stored files itself). Admins may also delete files in the bucket.

create or replace function public.admin_delete_success_story(p_story uuid)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  v_media jsonb;
begin
  perform public.follow_up_require_admin();
  select coalesce(jsonb_agg(m.x ->> 'path') filter (where m.x ->> 'path' is not null), '[]'::jsonb) into v_media
    from public.success_story_parts pt, jsonb_array_elements(pt.media) m(x)
   where pt.story_id = p_story;
  delete from public.success_story_parts where story_id = p_story;
  delete from public.success_stories where id = p_story;
  return jsonb_build_object('deleted', true, 'media', v_media);
end;
$$;
revoke all on function public.admin_delete_success_story(uuid) from public, anon;
grant execute on function public.admin_delete_success_story(uuid) to authenticated;

drop policy if exists "Admins delete story media" on storage.objects;
create policy "Admins delete story media" on storage.objects for delete to authenticated
  using (bucket_id = 'success-stories' and exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin is true));
