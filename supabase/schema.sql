create table if not exists public.photo_library_items (
  user_id uuid not null references auth.users (id) on delete cascade,
  item_type text not null check (item_type in ('photo', 'album')),
  item_id text not null,
  metadata jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, item_type, item_id)
);

alter table public.photo_library_items enable row level security;

revoke all on public.photo_library_items from anon;
grant select, insert, update, delete on public.photo_library_items to authenticated;

drop policy if exists "Users can read their own photo library" on public.photo_library_items;
create policy "Users can read their own photo library"
  on public.photo_library_items for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can add to their own photo library" on public.photo_library_items;
create policy "Users can add to their own photo library"
  on public.photo_library_items for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own photo library" on public.photo_library_items;
create policy "Users can update their own photo library"
  on public.photo_library_items for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their own photo library" on public.photo_library_items;
create policy "Users can delete their own photo library"
  on public.photo_library_items for delete to authenticated
  using ((select auth.uid()) = user_id);

insert into storage.buckets (id, name, public, file_size_limit)
values ('photo-library-media', 'photo-library-media', false, 52428800)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit;

drop policy if exists "Users can read their own photo media" on storage.objects;
create policy "Users can read their own photo media"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'photo-library-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users can upload their own photo media" on storage.objects;
create policy "Users can upload their own photo media"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'photo-library-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users can update their own photo media" on storage.objects;
create policy "Users can update their own photo media"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'photo-library-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'photo-library-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "Users can delete their own photo media" on storage.objects;
create policy "Users can delete their own photo media"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'photo-library-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
