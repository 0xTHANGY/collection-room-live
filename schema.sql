begin;

create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  room_owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  story text not null check (char_length(btrim(story)) between 1 and 600),
  image_path text not null check (
    image_path in (
      user_id::text || '/' || id::text || '.webp',
      user_id::text || '/' || id::text || '.jpg',
      user_id::text || '/' || id::text || '.png'
    )
  ),
  created_at timestamptz not null default now()
);

create index if not exists items_created_idx on public.items (created_at desc, id desc);
create index if not exists items_uploader_idx on public.items (user_id, created_at desc);
create index if not exists items_room_idx on public.items (room_owner_id, created_at desc);

alter table public.items enable row level security;
revoke all on public.items from public, anon, authenticated;
grant select on public.items to anon, authenticated;
grant insert (id, user_id, room_owner_id, name, story, image_path),
      update (name, story), delete on public.items to authenticated;

drop policy if exists "items public read" on public.items;
create policy "items public read"
  on public.items for select to anon, authenticated using (true);

-- QR invites allow submissions to an existing user's room. The author always
-- remains the authenticated submitter. Column grants prohibit moving a row.
drop policy if exists "items insert own" on public.items;
create policy "items insert own"
  on public.items for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "items update own" on public.items;
create policy "items update own"
  on public.items for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "items delete own" on public.items;
create policy "items delete own"
  on public.items for delete to authenticated
  using ((select auth.uid()) = user_id);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'collection-photos', 'collection-photos', true, 5242880,
  array['image/webp', 'image/jpeg', 'image/png']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Supabase enables RLS on its managed storage.objects table.
drop policy if exists "collection photos public read" on storage.objects;
create policy "collection photos public read"
  on storage.objects for select to anon, authenticated
  using (bucket_id = 'collection-photos');

drop policy if exists "collection photos insert own" on storage.objects;
create policy "collection photos insert own"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'collection-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "collection photos update own" on storage.objects;
create policy "collection photos update own"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'collection-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'collection-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "collection photos delete own" on storage.objects;
create policy "collection photos delete own"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'collection-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'items'
  ) then
    alter publication supabase_realtime add table public.items;
  end if;
end;
$$;

commit;
