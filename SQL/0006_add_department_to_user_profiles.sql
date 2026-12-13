-- 前提：SQL/0001～0005を適用済み。人間が対象環境と全文を確認してSQL Editorで実行する。
-- 列・制約・索引・権限・ビューの変更を一括で確定する。
begin;

-- 1人につき1部署を保存する。既存の名簿と新規登録時の初期値は未所属（NULL）。
-- 存在する部署だけを設定できる。部署を削除したときは所属列だけをNULLへ戻す。
alter table public.user_profiles
  add column department_id bigint,
  add constraint user_profiles_department_id_fkey
    foreign key (department_id) references public.departments(id)
    on update restrict
    on delete set null;

-- 部署の削除時などに、その部署を参照する名簿行を探すための索引。
create index user_profiles_department_id_idx
  on public.user_profiles (department_id);

-- 表示名と表示順に加え、所属列の更新だけを許可する。
-- 更新できる行は既存のRLSで判定し、操作者本人が有効な場合に許可する。
grant update (department_id) on table public.user_profiles
  to authenticated;

-- 一覧用ビューの既存5列を保持し、所属と部署ツリーの並び順を末尾に加える。
-- 名簿・利用状態・部署は、ビューを呼び出した利用者の権限とRLSで参照する。
create or replace view public.user_profiles_with_access
  with (security_invoker = true)
as
-- 最上位部署からたどり、階層ごとに「表示順・ID」の2値を配列に追加する。
-- 配列は先頭から比較され、同じ値が続く場合は短い親の配列が先に並ぶ。
with recursive department_tree (id, department_sort_key) as (
  select root.id, array[root.sort_order::bigint, root.id]
  from public.departments as root
  where root.parent_id is null

  union all

  select child.id, parent.department_sort_key || array[child.sort_order::bigint, child.id]
  from public.departments as child
  join department_tree as parent on parent.id = child.parent_id
)
select
  profile.user_id,
  profile.display_name,
  profile.email,
  profile.sort_order,
  access.is_active,
  profile.department_id,
  department.department_sort_key
from public.user_profiles as profile
-- 利用状態の行がない名簿行も残す。is_activeは従来どおりNULLになる。
left join public.user_access as access on access.user_id = profile.user_id
-- 未所属の名簿行も残す。並び順の値はNULLとなり、取得時にNULLS LASTで末尾に置く。
left join department_tree as department on department.id = profile.department_id;

-- すべて成功した場合に変更をまとめて確定する。
commit;

-- 以下は適用後の読取専用確認SQL。1文ずつ選択して実行する。
-- 利用者ID・表示名・メールなど、名簿行の値は出力しない。

-- 期待：名簿にNULL可のbigint列。ビューは従来の5列に続いてbigint、bigint[]の順。
select table_name, ordinal_position, column_name, data_type, udt_name, is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name in ('user_profiles', 'user_profiles_with_access')
order by table_name, ordinal_position;

-- 期待：外部キーはdepartments(id)を参照し、ON UPDATE RESTRICT・ON DELETE SET NULL。
-- 既存の主キー・Authユーザーへの外部キー・CHECK制約も0005の定義と照合する。
select conname, convalidated, pg_catalog.pg_get_constraintdef(oid) as definition
from pg_catalog.pg_constraint
where conrelid = 'public.user_profiles'::regclass
order by conname;

-- 期待：department_id単独の有効なB-tree索引がある。
select i.indisvalid, pg_catalog.pg_get_indexdef(i.indexrelid) as definition
from pg_catalog.pg_index as i
where i.indrelid = 'public.user_profiles'::regclass
  and i.indexrelid = pg_catalog.to_regclass('public.user_profiles_department_id_idx');

-- 期待：列単位の明示的な権限は、authenticatedの名簿3列へのUPDATEだけ。
-- ACLのgrantee=0はPUBLICであり、結果に出ないことを確認する。
select
  a.attrelid::regclass as object_name,
  a.attname as column_name,
  case when acl.grantee = 0 then 'PUBLIC'
    else pg_catalog.pg_get_userbyid(acl.grantee)::text end as grantee,
  acl.privilege_type,
  acl.is_grantable
from pg_catalog.pg_attribute as a
cross join lateral pg_catalog.aclexplode(a.attacl) as acl
where a.attrelid in (
  'public.user_profiles'::regclass,
  'public.user_profiles_with_access'::regclass
)
  and a.attnum > 0
  and not a.attisdropped
order by object_name, column_name, grantee, privilege_type;

-- 期待：authenticatedとservice_roleのテーブル・ビューへのSELECTの4行だけ。
-- テーブル全体へのUPDATE等や、PUBLIC・anonへの付与がないことを確認する。
select
  c.relname as object_name,
  case when acl.grantee = 0 then 'PUBLIC'
    else pg_catalog.pg_get_userbyid(acl.grantee)::text end as grantee,
  acl.privilege_type,
  acl.is_grantable
from pg_catalog.pg_class as c
cross join lateral pg_catalog.aclexplode(c.relacl) as acl
where c.oid in ('public.user_profiles'::regclass, 'public.user_profiles_with_access'::regclass)
  and acl.grantee <> c.relowner
order by object_name, grantee, privilege_type;

-- 継承を含む列の実効UPDATE権限も確認する。
-- 期待：結果はauthenticatedの名簿3列（display_name・sort_order・department_id）だけ。
select role_name, a.attrelid::regclass as object_name, a.attname as column_name
from (values ('anon'), ('authenticated'), ('service_role')) as roles(role_name)
cross join pg_catalog.pg_attribute as a
where a.attrelid in ('public.user_profiles'::regclass, 'public.user_profiles_with_access'::regclass)
  and a.attnum > 0
  and not a.attisdropped
  and pg_catalog.has_column_privilege(role_name, a.attrelid, a.attnum, 'UPDATE')
order by role_name, object_name, column_name;

-- 期待：3テーブルでRLSが有効。ビューのoptionsにsecurity_invoker=trueがある。
select relname, relrowsecurity as rls_enabled, reloptions as options
from pg_catalog.pg_class
where oid in (
  'public.user_profiles'::regclass,
  'public.user_access'::regclass,
  'public.departments'::regclass,
  'public.user_profiles_with_access'::regclass
)
order by relname;

-- 期待：従来の5列、所属の2列、部署の再帰問い合わせ、2つのLEFT JOINがある。
select pg_catalog.pg_get_viewdef(
  'public.user_profiles_with_access'::regclass, true
) as view_definition;

-- 期待：既存ポリシーのロール・操作・条件が0002、0004、0005の定義と一致する。
select tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_catalog.pg_policies
where schemaname = 'public'
  and tablename in ('user_access', 'departments', 'user_profiles')
order by tablename, policyname;

-- 期待：auth.usersの利用状態用と名簿用の登録トリガーの定義・有効状態が従来どおり。
select tgname, tgenabled, pg_catalog.pg_get_triggerdef(oid) as definition
from pg_catalog.pg_trigger
where tgrelid = 'auth.users'::regclass
  and not tgisinternal
order by tgname;

-- 期待：profilesは適用前に控えた件数と同じ。view_rowsはprofilesと同数。
-- 適用直後のassigned_profilesとview_rows_with_sort_keyは0。
select
  (select count(*) from public.user_profiles) as profiles,
  (select count(*) from public.user_profiles_with_access) as view_rows,
  (select count(department_id) from public.user_profiles) as assigned_profiles,
  (select count(department_sort_key) from public.user_profiles_with_access) as view_rows_with_sort_key;
