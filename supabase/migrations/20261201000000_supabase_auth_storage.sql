create table if not exists public.photo_libraries (
  user_id uuid primary key references auth.users (id) on delete cascade,
  photos jsonb not null default '[]'::jsonb,
  albums jsonb not null default '[]'::jsonb,
  person_names jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.photo_libraries enable row level security;
grant select, insert, update, delete on public.photo_libraries to authenticated;

create policy "Users can read their own photo library"
  on public.photo_libraries for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can create their own photo library"
  on public.photo_libraries for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update their own photo library"
  on public.photo_libraries for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users can delete their own photo library"
  on public.photo_libraries for delete to authenticated
  using ((select auth.uid()) = user_id);

insert into storage.buckets (id, name, public)
values ('user-photos', 'user-photos', false)
on conflict (id) do update set public = false;

create policy "Users can read their own photo files"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'user-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

create policy "Users can upload their own photo files"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'user-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

create policy "Users can update their own photo files"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'user-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  )
  with check (
    bucket_id = 'user-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

create policy "Users can delete their own photo files"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'user-photos'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );
