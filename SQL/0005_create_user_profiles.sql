-- 前提：SQL/0001～0004を適用済み。人間が対象環境と全文を確認してSQL Editorで実行する。
-- 同名のオブジェクトがある場合はエラーで停止する。既存オブジェクトは削除・置換しない。
-- トランザクションを開始する。
begin;

-- Authユーザーごとの名簿を保存する。名簿は認証や利用停止の判定には使わない。
create table public.user_profiles (
  user_id uuid primary key,
  display_name text,
  email text,
  sort_order integer,
  -- アカウントの完全削除は、管理者がAuth側（auth.users）で行う。
  -- Authユーザーを削除すると、対応する名簿行も連動して削除される。
  -- 逆向きの連動はないため、名簿行を削除してもAuthユーザーは削除されない。
  constraint user_profiles_user_id_fkey foreign key (user_id)
    references auth.users(id)
    on update restrict
    on delete cascade,
  -- 表示名は未設定（NULL）を許可する。設定する場合は1～100文字とし、
  -- 前後に空白がある値は拒否する。同じ表示名は許可する。
  constraint user_profiles_display_name_format_check check (
    char_length(display_name) between 1 and 100
    -- POSIX空白文字には、半角スペース、タブ、改行等が含まれる。
    -- U+3000は、日本語で一般的に使用される全角スペースである。
    and display_name !~ U&'^[[:space:]\3000]|[[:space:]\3000]$'
  ),
  -- 表示順は未設定（NULL）を許可する。設定する場合は0以上とする。
  constraint user_profiles_sort_order_check check (sort_order >= 0)
);

-- 名簿テーブルのRLSを有効化する。
alter table public.user_profiles enable row level security;

-- 名簿へ利用状態を合わせた一覧用ビューを作成する。
-- security_invokerにより、ビューの所有者ではなく操作者の権限とRLSで
-- 元の2テーブルを参照する。この指定を外すと、RLSによる制限が働かなくなる。
-- 利用状態の行がない異常を見つけられるようにLEFT JOINする。
-- is_activeは、trueが有効、falseが停止、NULLが利用状態の行なしを表す。
create view public.user_profiles_with_access
  with (security_invoker = true)
as
select
  profile.user_id,
  profile.display_name,
  profile.email,
  profile.sort_order,
  access.is_active
from public.user_profiles as profile
left join public.user_access as access
  on access.user_id = profile.user_id;

-- 名簿テーブルとビューへ自動付与された可能性がある権限を取り消す。
revoke all privileges on table public.user_profiles
  from public, anon, authenticated, service_role;
revoke all privileges on table public.user_profiles_with_access
  from public, anon, authenticated, service_role;

-- 【権限を絞る理由】
-- 名簿の行は、Authユーザーと1対1で対応させる。行の作成はauth.usersへの
-- 追加時に動くトリガー、削除はauth.usersの削除に連動するON DELETE CASCADEで行う。
-- 作成と削除はauth.users側の操作に連動するため、アプリ利用者にもservice_roleにも、
-- user_profilesテーブルのINSERT・DELETE権限を付与しない。
-- 名簿行だけを削除すると、再ログインしても行は作り直されず、一覧に表示されなくなる。

-- authenticatedへ閲覧と、display_name・sort_order列だけの更新権限を付与する。
-- user_idはAuthユーザーとの対応を保つため、更新権限を付与しない。
-- emailの修正は管理者がSQL Editorで行うため、更新権限を付与しない。
grant select on table public.user_profiles to authenticated;
grant update (display_name, sort_order) on table public.user_profiles
  to authenticated;

-- service_roleへは閲覧権限だけを付与する。アプリケーションやブラウザーからは使用しない。
-- service_roleはRLSを迂回するため、使わない書き込み権限は付与しない。
-- 更新も許可すると、user_idの変更による名簿行の付け替えや、emailの変更ができてしまう。
grant select on table public.user_profiles to service_role;

-- ビューは閲覧専用とする。名簿の編集はuser_profilesテーブルに対して行う。
grant select on table public.user_profiles_with_access
  to authenticated, service_role;

-- 有効な操作者だけが、利用停止中の利用者を含む全員の名簿を閲覧できる。
create policy user_profiles_select_authenticated
  on public.user_profiles
  for select
  to authenticated
  using ((select private.is_active_user()));

-- 有効な操作者だけが、自分を含む全員の名簿を更新できる。
-- 更新できる列は、上の列単位のGRANTで制限する。
create policy user_profiles_update_authenticated
  on public.user_profiles
  for update
  to authenticated
  using ((select private.is_active_user()))
  with check ((select private.is_active_user()));

-- INSERTとDELETEは許可しないため、RLSポリシーも作成しない。

-- 新規Authユーザーを、名簿へ一度だけ登録する。
-- 利用者に名簿のINSERT権限を付与せず登録できるように、関数所有者の権限で実行する。
-- 表示名と表示順は未設定とする。メールがない場合はNULLで保存する。
create function private.handle_new_user_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.user_profiles (user_id, email)
  values (new.id, nullif(new.email, ''))
  on conflict (user_id) do nothing;
  return new;
end;
$$;

-- トリガー専用の関数は、APIで使うロールから直接実行できないようにする。
revoke all privileges on function private.handle_new_user_profile()
  from public, anon, authenticated, service_role;

-- 新規Authユーザー作成後に名簿行を作成する。再ログインやメール変更では実行しない。
-- この処理が失敗すると、Authユーザーの作成も失敗する。
-- 利用状態を登録する既存のトリガーとは独立し、実行順序に依存しない。
create trigger on_auth_user_created_user_profile
  after insert on auth.users
  for each row
  execute function private.handle_new_user_profile();

-- 既存Authユーザーは利用状態にかかわらず、不足している名簿行だけを登録する。
-- 既存行があれば上書きしない。
insert into public.user_profiles (user_id, email)
select id, nullif(email, '')
from auth.users
on conflict (user_id) do nothing;

-- すべて成功した場合に変更をまとめて確定する。
commit;

-- 以下は適用直後の読取専用確認SQL。1文ずつ選択して実行する。
-- 利用者ID・表示名・メールの値は出力しない。

-- 期待：テーブルはuser_idがuuidでNOT NULL。display_name・emailはtext、
-- sort_orderはintegerで、この3列はNULL可。
-- ビューは同じ4列とbooleanのis_active（ビューの列はNULL可と表示される）。
select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name in ('user_profiles', 'user_profiles_with_access')
order by table_name, ordinal_position;

-- 期待：主キー、表示名形式、非負の表示順、外部キーの4件。
-- 外部キーはauth.users(id)を参照し、ON UPDATE RESTRICT・ON DELETE CASCADE。
select conname, pg_catalog.pg_get_constraintdef(oid) as definition
from pg_catalog.pg_constraint
where conrelid = 'public.user_profiles'::regclass
order by conname;

-- 期待：テーブルはrls_enabledがtrue。ビューのoptionsにsecurity_invoker=trueがある。
select relname, relkind, relrowsecurity as rls_enabled, reloptions as options
from pg_catalog.pg_class
where oid in (
  'public.user_profiles'::regclass,
  'public.user_profiles_with_access'::regclass
)
order by relname;

-- 期待：user_profilesを起点に、user_accessをuser_idでLEFT JOINする。
select pg_catalog.pg_get_viewdef(
  'public.user_profiles_with_access'::regclass, true
) as view_definition;

-- 所有者を除くテーブル単位の権限。ACLのgrantee=0はPUBLIC。
-- 期待：authenticatedとservice_roleの、テーブル・ビューに対するSELECTの4行だけ。
select
  relation.relname as object_name,
  case when acl.grantee = 0 then 'PUBLIC'
    else pg_catalog.pg_get_userbyid(acl.grantee)::text end as grantee,
  acl.privilege_type,
  acl.is_grantable
from pg_catalog.pg_class as relation
cross join lateral pg_catalog.aclexplode(relation.relacl) as acl
where relation.oid in (
    'public.user_profiles'::regclass,
    'public.user_profiles_with_access'::regclass
  )
  and acl.grantee <> relation.relowner
order by object_name, grantee, privilege_type;

-- 列単位で付与した権限。
-- 期待：authenticatedのdisplay_name・sort_orderに対するUPDATEの2行だけ。
select
  attribute.attrelid::regclass as object_name,
  attribute.attname as column_name,
  case when acl.grantee = 0 then 'PUBLIC'
    else pg_catalog.pg_get_userbyid(acl.grantee)::text end as grantee,
  acl.privilege_type,
  acl.is_grantable
from pg_catalog.pg_attribute as attribute
cross join lateral pg_catalog.aclexplode(attribute.attacl) as acl
where attribute.attrelid in (
  'public.user_profiles'::regclass,
  'public.user_profiles_with_access'::regclass
)
order by object_name, column_name, grantee, privilege_type;

-- テーブル単位の実効権限。
-- 期待：authenticatedとservice_roleはcan_selectだけがtrue。anonは全項目false。
-- 列単位の更新権限は、このcan_updateには含まれない。
select
  role_name,
  object_name,
  pg_catalog.has_table_privilege(role_name, object_name, 'SELECT') as can_select,
  pg_catalog.has_table_privilege(role_name, object_name, 'INSERT') as can_insert,
  pg_catalog.has_table_privilege(role_name, object_name, 'UPDATE') as can_update,
  pg_catalog.has_table_privilege(role_name, object_name, 'DELETE') as can_delete,
  pg_catalog.has_table_privilege(role_name, object_name, 'TRUNCATE') as can_truncate,
  pg_catalog.has_table_privilege(role_name, object_name, 'REFERENCES') as can_reference,
  pg_catalog.has_table_privilege(role_name, object_name, 'TRIGGER') as can_trigger,
  pg_catalog.has_table_privilege(role_name, object_name, 'MAINTAIN') as can_maintain
from (values ('anon'), ('authenticated'), ('service_role')) as roles(role_name)
cross join (
  values ('public.user_profiles'), ('public.user_profiles_with_access')
) as objects(object_name)
order by object_name, role_name;

-- 列ごとの実効権限。列単位で追加・参照制約の権限がないことも確認する。
-- 期待：can_updateがtrueなのは、authenticatedのdisplay_name・sort_orderだけ。
-- can_selectはauthenticatedとservice_roleがtrue、anonがfalse。
-- can_insertとcan_referenceはすべてfalse。
select
  role_name,
  attribute.attrelid::regclass as object_name,
  attribute.attname as column_name,
  pg_catalog.has_column_privilege(role_name, attribute.attrelid, attribute.attnum, 'SELECT') as can_select,
  pg_catalog.has_column_privilege(role_name, attribute.attrelid, attribute.attnum, 'INSERT') as can_insert,
  pg_catalog.has_column_privilege(role_name, attribute.attrelid, attribute.attnum, 'UPDATE') as can_update,
  pg_catalog.has_column_privilege(role_name, attribute.attrelid, attribute.attnum, 'REFERENCES') as can_reference
from (values ('anon'), ('authenticated'), ('service_role')) as roles(role_name)
cross join pg_catalog.pg_attribute as attribute
where attribute.attrelid in (
    'public.user_profiles'::regclass,
    'public.user_profiles_with_access'::regclass
  )
  and attribute.attnum > 0
  and not attribute.attisdropped
order by object_name, role_name, attribute.attnum;

-- 期待：authenticated向けのSELECT・UPDATEの2ポリシーだけ。
-- SELECTのqualと、UPDATEのqual・with_checkがprivate.is_active_user()を使う。
select policyname, permissive, roles, cmd, qual, with_check
from pg_catalog.pg_policies
where schemaname = 'public' and tablename = 'user_profiles'
order by policyname;

-- 期待：利用状態用と名簿用の2トリガーが、どちらも有効（tgenabled = O）。
select t.tgname, t.tgenabled, pg_catalog.pg_get_triggerdef(t.oid) as definition
from pg_catalog.pg_trigger as t
where t.tgrelid = 'auth.users'::regclass
  and not t.tgisinternal
order by t.tgname;

-- 期待：関数は所有者権限で実行し、検索パスは空。
select
  pg_catalog.pg_get_userbyid(p.proowner) as owner,
  p.prosecdef as security_definer,
  p.proconfig as function_settings
from pg_catalog.pg_proc as p
where p.oid = 'private.handle_new_user_profile()'::regprocedure;

-- 期待：APIで使う3ロールには、関数を直接実行する権限がない。
select
  role_name,
  pg_catalog.has_function_privilege(
    role_name, 'private.handle_new_user_profile()', 'EXECUTE'
  ) as can_execute_trigger_function
from (values ('anon'), ('authenticated'), ('service_role')) as roles(role_name);

-- 件数だけを確認する。
-- 期待：auth_usersとprofilesは同数。残りの3項目はすべて0。
select
  (select count(*) from auth.users) as auth_users,
  (select count(*) from public.user_profiles) as profiles,
  (
    select count(*)
    from auth.users as u
    left join public.user_profiles as p on p.user_id = u.id
    where p.user_id is null
  ) as users_without_profile,
  (
    select count(*)
    from auth.users as u
    join public.user_profiles as p on p.user_id = u.id
    where p.email is distinct from nullif(u.email, '')
  ) as email_mismatches,
  (
    select count(*)
    from public.user_profiles
    where display_name is not null or sort_order is not null
  ) as profiles_with_initial_values;
