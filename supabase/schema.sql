-- =====================================================================
-- 솔빛네 사진함 · Supabase 스키마
-- Supabase 대시보드 → SQL Editor 에 통째로 붙여 넣고 Run 하세요.
-- 맨 아래 "처음 관리자" 부분의 이메일을 본인 구글 이메일로 바꾼 뒤 실행해야 해요.
-- 여러 번 실행해도 안전하도록 만들었어요.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- 테이블
-- ---------------------------------------------------------------------

-- 가족 구성원: 여기 등록된 구글 이메일만 들어올 수 있어요.
create table if not exists public.members (
  id          uuid primary key default gen_random_uuid(),
  email       text not null,
  name        text not null check (char_length(name) between 1 and 8),
  color       text not null default 'c1',
  is_admin    boolean not null default false,
  removed     boolean not null default false,
  created_at  timestamptz not null default now()
);
create unique index if not exists members_email_key on public.members (lower(email));

-- 가족 공통 설정 (한 줄만 있어요)
create table if not exists public.settings (
  id           int primary key default 1 check (id = 1),
  family_name  text not null default '우리집' check (char_length(family_name) between 1 and 12),
  del_perm     text not null default 'owner' check (del_perm in ('owner', 'all')),
  trash_days   int  not null default 30 check (trash_days in (7, 30, 90)),
  updated_at   timestamptz not null default now()
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

-- 행사 앨범 기준: 이 기간에 찍은 사진은 이 앨범으로 자동 정리돼요.
create table if not exists public.events (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 20),
  date_from  date not null,
  date_to    date not null,
  created_at timestamptz not null default now(),
  check (date_to >= date_from)
);

-- 사진
create table if not exists public.photos (
  id           uuid primary key default gen_random_uuid(),
  uploaded_by  uuid not null references public.members (id),
  path         text not null,          -- 보기용 사진 (스토리지 경로)
  thumb_path   text not null,          -- 작은 미리보기
  file_name    text,
  taken_at     timestamptz not null,   -- 찍은 시각 (없으면 파일 날짜)
  date_source  text not null check (date_source in ('exif', 'file')),
  width        int,
  height       int,
  bytes        bigint not null default 0,  -- 저장된 두 파일 합계
  orig_bytes   bigint,
  hash         text not null,          -- 같은 사진 두 번 올리기 방지
  place        text check (place is null or char_length(place) <= 30),
  created_at   timestamptz not null default now(),
  deleted_at   timestamptz             -- 휴지통에 넣은 시각
);
create unique index if not exists photos_hash_key on public.photos (hash);
create index if not exists photos_taken_at_idx on public.photos (taken_at desc);

-- 사진에 나온 사람 (직접 표시)
create table if not exists public.photo_people (
  photo_id  uuid not null references public.photos (id) on delete cascade,
  member_id uuid not null references public.members (id) on delete cascade,
  primary key (photo_id, member_id)
);

-- 직접 만든 앨범
create table if not exists public.albums (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 20),
  created_by  uuid references public.members (id),
  created_at  timestamptz not null default now()
);
create unique index if not exists albums_name_key on public.albums (name);

create table if not exists public.album_photos (
  album_id  uuid not null references public.albums (id) on delete cascade,
  photo_id  uuid not null references public.photos (id) on delete cascade,
  added_at  timestamptz not null default now(),
  primary key (album_id, photo_id)
);

-- ---------------------------------------------------------------------
-- 로그인한 사람이 누구인지 알려 주는 함수
-- ---------------------------------------------------------------------

create or replace function public.current_member_id()
returns uuid
language sql stable security definer
set search_path = public
as $$
  select id from public.members
  where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
    and not removed
  limit 1
$$;

create or replace function public.is_member()
returns boolean
language sql stable security definer
set search_path = public
as $$ select public.current_member_id() is not null $$;

create or replace function public.is_admin()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from public.members
    where id = public.current_member_id() and is_admin
  )
$$;

-- 이 사진을 지우거나 고칠 수 있는지 (설정의 '사진 삭제' 권한에 따라)
create or replace function public.can_manage_photo(owner uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select public.is_member() and (
    owner = public.current_member_id()
    or (select del_perm from public.settings where id = 1) = 'all'
  )
$$;

-- 스토리지 파일 경로의 첫 폴더(올린 사람 id)로 권한 확인
create or replace function public.can_manage_object(object_name text)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select public.is_member() and (
    split_part(object_name, '/', 1) = public.current_member_id()::text
    or (select del_perm from public.settings where id = 1) = 'all'
  )
$$;

-- ---------------------------------------------------------------------
-- 권한 (RLS): 등록된 가족만 읽고 쓸 수 있어요.
-- ---------------------------------------------------------------------

alter table public.members      enable row level security;
alter table public.settings     enable row level security;
alter table public.events       enable row level security;
alter table public.photos       enable row level security;
alter table public.photo_people enable row level security;
alter table public.albums       enable row level security;
alter table public.album_photos enable row level security;

-- members: 가족은 모두 볼 수 있고, 추가·수정은 관리자만
drop policy if exists members_select on public.members;
create policy members_select on public.members for select to authenticated using (public.is_member());
drop policy if exists members_insert on public.members;
create policy members_insert on public.members for insert to authenticated with check (public.is_admin());
drop policy if exists members_update on public.members;
create policy members_update on public.members for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- settings: 가족 누구나
drop policy if exists settings_select on public.settings;
create policy settings_select on public.settings for select to authenticated using (public.is_member());
drop policy if exists settings_update on public.settings;
create policy settings_update on public.settings for update to authenticated using (public.is_member()) with check (public.is_member());

-- events: 가족 누구나
drop policy if exists events_all on public.events;
create policy events_all on public.events for all to authenticated using (public.is_member()) with check (public.is_member());

-- photos: 보기·올리기는 가족 누구나, 고치기·지우기는 권한 설정에 따라
drop policy if exists photos_select on public.photos;
create policy photos_select on public.photos for select to authenticated using (public.is_member());
drop policy if exists photos_insert on public.photos;
create policy photos_insert on public.photos for insert to authenticated
  with check (public.is_member() and uploaded_by = public.current_member_id());
drop policy if exists photos_update on public.photos;
create policy photos_update on public.photos for update to authenticated
  using (public.can_manage_photo(uploaded_by)) with check (public.can_manage_photo(uploaded_by));
drop policy if exists photos_delete on public.photos;
create policy photos_delete on public.photos for delete to authenticated
  using (public.can_manage_photo(uploaded_by));

-- photo_people, albums, album_photos: 가족 누구나
drop policy if exists photo_people_all on public.photo_people;
create policy photo_people_all on public.photo_people for all to authenticated using (public.is_member()) with check (public.is_member());
drop policy if exists albums_all on public.albums;
create policy albums_all on public.albums for all to authenticated using (public.is_member()) with check (public.is_member());
drop policy if exists album_photos_all on public.album_photos;
create policy album_photos_all on public.album_photos for all to authenticated using (public.is_member()) with check (public.is_member());

-- ---------------------------------------------------------------------
-- 사진 파일 저장소 (비공개 버킷)
-- 파일 경로: <올린 사람 id>/<사진 id>.jpg , <올린 사람 id>/<사진 id>_t.jpg
-- ---------------------------------------------------------------------

insert into storage.buckets (id, name, public)
values ('photos', 'photos', false)
on conflict (id) do nothing;

drop policy if exists photos_bucket_select on storage.objects;
create policy photos_bucket_select on storage.objects for select to authenticated
  using (bucket_id = 'photos' and public.is_member());

drop policy if exists photos_bucket_insert on storage.objects;
create policy photos_bucket_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'photos'
    and public.is_member()
    and split_part(name, '/', 1) = public.current_member_id()::text
  );

drop policy if exists photos_bucket_delete on storage.objects;
create policy photos_bucket_delete on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and public.can_manage_object(name));

-- ---------------------------------------------------------------------
-- 처음 관리자: 아래 이메일과 이름을 본인 것으로 바꾸세요.
-- 나머지 가족은 앱의 설정 화면에서 추가하면 돼요.
-- ---------------------------------------------------------------------

insert into public.members (email, name, color, is_admin)
values ('YOUR_EMAIL@gmail.com', '아빠', 'c1', true)
on conflict ((lower(email))) do update set is_admin = true, removed = false;
