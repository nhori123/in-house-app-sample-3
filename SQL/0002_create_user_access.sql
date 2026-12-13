-- トランザクションを開始する。
begin;

-- RLS判定用の関数を公開APIの対象外に置く。
create schema if not exists private;
revoke all privileges on schema private
  from public, anon, authenticated, service_role;
grant usage on schema private to authenticated;

-- Authユーザーごとのアプリ利用可否を保存する。
create table public.user_access (
  user_id uuid primary key
    references auth.users(id)
    on update restrict
    on delete cascade,
  is_active boolean not null default false
);

-- user_access自身をRLSポリシーから直接参照すると再帰するため、
-- 現在の操作者自身の状態だけをSECURITY DEFINERで判定する。
create function private.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.user_access
    where user_id = (select auth.uid())
      and is_active = true
  );
$$;

-- 新規Authユーザーを、無効状態で一度だけ登録する。
create function private.handle_new_user_access()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.user_access (user_id)
  values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

-- 新規Authユーザー作成後に利用状態行を作成する。
create trigger on_auth_user_created_user_access
  after insert on auth.users
  for each row
  execute function private.handle_new_user_access();

-- 既存Authユーザーを無効状態で登録する。既存行があれば上書きしない。
insert into public.user_access (user_id)
select id
from auth.users
on conflict (user_id) do nothing;

-- テーブルへ自動付与された可能性がある権限を取り消す。
revoke all privileges on table public.user_access
  from public, anon, authenticated, service_role;

-- authenticatedへ、状態の閲覧とis_active列だけの更新権限を付与する。
grant select on table public.user_access to authenticated;
grant update (is_active) on table public.user_access to authenticated;

-- service_roleへ、Sampleと同等のテーブルCRUD権限を付与する。
-- アプリケーションやブラウザーからは使用しない。
grant select, insert, update, delete on table public.user_access
  to service_role;

-- RLSを有効化する。
alter table public.user_access enable row level security;

-- 有効な操作者だけが、全員の状態を閲覧できる。
create policy user_access_select_authenticated
  on public.user_access
  for select
  to authenticated
  using ((select private.is_active_user()));

-- 有効な操作者だけが、全員のis_activeを変更できる。
create policy user_access_update_authenticated
  on public.user_access
  for update
  to authenticated
  using ((select private.is_active_user()))
  with check ((select private.is_active_user()));

-- SECURITY DEFINER関数の既定EXECUTE権限を取り消し、
-- RLS評価に必要なauthenticatedだけへ限定する。
revoke all privileges on function private.is_active_user()
  from public, anon, authenticated, service_role;
grant execute on function private.is_active_user() to authenticated;

revoke all privileges on function private.handle_new_user_access()
  from public, anon, authenticated, service_role;

-- すべて成功した場合に変更をまとめて確定する。
commit;
