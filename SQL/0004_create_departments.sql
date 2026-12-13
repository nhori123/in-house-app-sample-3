-- 前提：SQL/0001～0003を適用済み。人間が対象環境を確認してSQL Editorで実行する。
begin;

create table public.departments (
  id bigint generated always as identity (
    sequence name public.departments_id_seq
  ) primary key,
  name text not null,
  parent_id bigint,
  sort_order integer not null,
  constraint departments_name_format_check check (
    char_length(name) between 1 and 100
    and name !~ U&'^[[:space:]\3000]|[[:space:]\3000]$'
  ),
  constraint departments_sort_order_check check (sort_order >= 0),
  constraint departments_parent_id_fkey foreign key (parent_id)
    references public.departments(id) on delete restrict
);

-- 子部署の検索と、同じ親の下での表示順・ID順に使う。
create index departments_parent_sort_order_idx
  on public.departments (parent_id, sort_order, id);

alter table public.departments enable row level security;

revoke all privileges on table public.departments
  from public, anon, authenticated, service_role;
revoke all privileges on sequence public.departments_id_seq
  from public, anon, authenticated, service_role;

grant select, insert, update, delete on table public.departments
  to authenticated, service_role;
grant usage, select on sequence public.departments_id_seq
  to authenticated, service_role;

create policy departments_select_authenticated
  on public.departments
  for select to authenticated
  using ((select private.is_active_user()));

create policy departments_insert_authenticated
  on public.departments
  for insert to authenticated
  with check ((select private.is_active_user()));

create policy departments_update_authenticated
  on public.departments
  for update to authenticated
  using ((select private.is_active_user()))
  with check ((select private.is_active_user()));

create policy departments_delete_authenticated
  on public.departments
  for delete to authenticated
  using ((select private.is_active_user()));

-- 階層を書き換えるトランザクションを、この1行の更新で直列化する。
create table private.departments_write_guard (
  singleton boolean primary key check (singleton)
);
insert into private.departments_write_guard (singleton) values (true);

revoke all privileges on table private.departments_write_guard
  from public, anon, authenticated, service_role;

-- 関数所有者の権限で全階層を検査し、非公開の調整用テーブルを更新する。
-- 追加・親変更を行う利用者に、調整用テーブルへの権限は付与しない。
create function private.check_departments_hierarchy()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  max_depth constant integer := 3;
  depth_exceeded boolean;
  reachable_count bigint;
  department_count bigint;
begin
  -- RLS等で変更行が0件の場合や、階層に影響しない編集では調整用の行も更新しない。
  if tg_op = 'INSERT' then
    if not exists (select 1 from new_departments) then
      return null;
    end if;
  elsif not exists (
    select 1
    from new_departments as changed
    left join old_departments as original on original.id = changed.id
    where original.id is null or changed.parent_id is distinct from original.parent_id
  ) then
    return null;
  end if;

  -- 同じ値でもUPDATEして、行ロックを保持しつつ新しい行バージョンを作る。
  -- READ COMMITTEDでは待機後のSELECTが先行側の確定済み変更を参照する。
  -- REPEATABLE READ・SERIALIZABLEでは、古いスナップショットでこの行を
  -- 更新しようとしたトランザクションが直列化エラーで中止される。
  update private.departments_write_guard
  set singleton = true
  where singleton = true;

  if not found then
    raise exception 'Department hierarchy write guard is missing';
  end if;

  -- 第1階層から上限の1段先までを探索する。上限超過はそこで検出できる。
  -- 親が各行につき1件なので、循環する部署には第1階層から到達できない。
  with recursive hierarchy (id, depth) as (
    select id, 1
    from public.departments
    where parent_id is null

    union all

    select child.id, parent.depth + 1
    from hierarchy as parent
    join public.departments as child on child.parent_id = parent.id
    where parent.depth <= max_depth
  )
  select
    count(*) filter (where depth > max_depth) > 0,
    count(*),
    (select count(*) from public.departments)
  into depth_exceeded, reachable_count, department_count
  from hierarchy;

  if depth_exceeded then
    raise exception 'Department hierarchy exceeds maximum depth (%)', max_depth
      using errcode = '23514';
  end if;

  if reachable_count <> department_count then
    raise exception 'Department hierarchy contains a cycle'
      using errcode = '23514';
  end if;

  return null;
end;
$$;

revoke all privileges on function private.check_departments_hierarchy()
  from public, anon, authenticated, service_role;

-- 文単位のAFTERトリガーで、複数行の変更も反映後の状態で検査する。
-- 子が残る親の削除は外部キーが拒否する。末端の削除で循環や深さは増えない。
create trigger departments_check_hierarchy_insert
  after insert on public.departments
  referencing new table as new_departments
  for each statement
  execute function private.check_departments_hierarchy();

create trigger departments_check_hierarchy_update
  after update on public.departments
  referencing old table as old_departments new table as new_departments
  for each statement
  execute function private.check_departments_hierarchy();

-- 新規作成直後の空テーブルに、架空の本部2、支店4、課8を登録する。
-- 直前に登録した親の実際のIDを使う。「全社」の行は作らない。
insert into public.departments (name, parent_id, sort_order)
values ('第一本部', null, 10), ('第二本部', null, 20);

insert into public.departments (name, parent_id, sort_order)
select branch.name, headquarters.id, branch.sort_order
from public.departments as headquarters
cross join (values ('一支店', 10), ('二支店', 20)) as branch(name, sort_order)
where headquarters.parent_id is null;

insert into public.departments (name, parent_id, sort_order)
select section.name, branch.id, section.sort_order
from public.departments as branch
cross join (values ('1課', 10), ('2課', 20)) as section(name, sort_order)
where branch.parent_id is not null;

commit;

-- 以下は適用直後の読取専用確認SQL。実データや利用者IDは出力しない。

-- 期待：idはbigintのGENERATED ALWAYS、nameはtext、parent_idはNULL可の
-- bigint、sort_orderはinteger。parent_id以外はNOT NULL。
select column_name, data_type, is_nullable, identity_generation
from information_schema.columns
where table_schema = 'public' and table_name = 'departments'
order by ordinal_position;

-- 期待：主キー、名前形式、非負の表示順、ON DELETE RESTRICTの自己参照外部キー。
select conname, pg_catalog.pg_get_constraintdef(oid) as definition
from pg_catalog.pg_constraint
where conrelid = 'public.departments'::regclass
order by conname;

-- 期待：RLS有効、所有シーケンスはpublic.departments_id_seq。
select
  relrowsecurity as rls_enabled,
  pg_catalog.pg_get_serial_sequence('public.departments', 'id') as identity_sequence
from pg_catalog.pg_class
where oid = 'public.departments'::regclass;

-- ACLのgrantee=0はPUBLIC。PUBLIC・anonの権限はなく、
-- authenticated・service_roleにテーブルCRUDとシーケンスUSAGE・SELECTのみを付与。
select
  relation.relname as object_name,
  case when acl.grantee = 0 then 'PUBLIC'
    else pg_catalog.pg_get_userbyid(acl.grantee)::text end as grantee,
  acl.privilege_type,
  acl.is_grantable
from pg_catalog.pg_class as relation
cross join lateral pg_catalog.aclexplode(relation.relacl) as acl
where relation.oid in ('public.departments'::regclass, 'public.departments_id_seq'::regclass)
order by object_name, grantee, privilege_type;

-- 期待：anonは全項目false。authenticated・service_roleは
-- テーブルCRUDとシーケンスUSAGE・SELECTだけがtrue。
select
  role_name,
  pg_catalog.has_table_privilege(role_name, 'public.departments', 'SELECT') as can_select,
  pg_catalog.has_table_privilege(role_name, 'public.departments', 'INSERT') as can_insert,
  pg_catalog.has_table_privilege(role_name, 'public.departments', 'UPDATE') as can_update,
  pg_catalog.has_table_privilege(role_name, 'public.departments', 'DELETE') as can_delete,
  pg_catalog.has_table_privilege(role_name, 'public.departments', 'TRUNCATE') as can_truncate,
  pg_catalog.has_sequence_privilege(role_name, 'public.departments_id_seq', 'USAGE') as can_use_sequence,
  pg_catalog.has_sequence_privilege(role_name, 'public.departments_id_seq', 'SELECT') as can_read_sequence,
  pg_catalog.has_sequence_privilege(role_name, 'public.departments_id_seq', 'UPDATE') as can_update_sequence
from (values ('anon'), ('authenticated'), ('service_role')) as roles(role_name);

-- 期待：authenticated向けの4ポリシーがprivate.is_active_user()を使う。
select policyname, roles, cmd, qual, with_check
from pg_catalog.pg_policies
where schemaname = 'public' and tablename = 'departments'
order by policyname;

-- 期待：INSERT・UPDATE後の文単位トリガーが2件とも有効（tgenabled = O）。
select t.tgenabled, pg_catalog.pg_get_triggerdef(t.oid) as definition
from pg_catalog.pg_trigger as t
where t.tgrelid = 'public.departments'::regclass
  and t.tgname in ('departments_check_hierarchy_insert', 'departments_check_hierarchy_update')
order by t.tgname;

-- 期待：調整用の行は1件。関数は所有者権限で実行し、検索パスは空。
select
  (select count(*) from private.departments_write_guard) as guard_rows,
  p.prosecdef as security_definer,
  p.proconfig as function_settings
from pg_catalog.pg_proc as p
where p.oid = 'private.check_departments_hierarchy()'::regprocedure;

-- 期待：いずれのアプリ用・API管理用ロールにも直接実行や調整用テーブル更新の権限なし。
select
  role_name,
  pg_catalog.has_function_privilege(
    role_name, 'private.check_departments_hierarchy()', 'EXECUTE'
  ) as can_execute_trigger_function,
  pg_catalog.has_table_privilege(
    role_name, 'private.departments_write_guard', 'UPDATE'
  ) as can_update_guard
from (values ('anon'), ('authenticated'), ('service_role')) as roles(role_name);

-- 期待：14件、全社0件、本部2件、支店4件、課8件。初期配置・表示順はすべて一致。
with recursive hierarchy (id, path, sort_path) as (
  select id, array[name], array[sort_order]
  from public.departments
  where parent_id is null

  union all

  select child.id, parent.path || child.name, parent.sort_path || child.sort_order
  from hierarchy as parent
  join public.departments as child on child.parent_id = parent.id
),
headquarters (name, sort_order) as (
  values ('第一本部', 10), ('第二本部', 20)
),
branches (name, sort_order) as (
  values ('一支店', 10), ('二支店', 20)
),
sections (name, sort_order) as (
  values ('1課', 10), ('2課', 20)
),
expected (path, sort_path) as (
  select array[headquarters.name], array[headquarters.sort_order]
  from headquarters

  union all

  select array[headquarters.name, branch.name], array[headquarters.sort_order, branch.sort_order]
  from headquarters
  cross join branches as branch

  union all

  select array[headquarters.name, branch.name, section.name],
         array[headquarters.sort_order, branch.sort_order, section.sort_order]
  from headquarters
  cross join branches as branch
  cross join sections as section
)
select
  (select count(*) from public.departments) as total_departments,
  (select count(*) from public.departments where name = '全社') as company_rows,
  count(*) filter (where cardinality(path) = 1) as headquarters_count,
  count(*) filter (where cardinality(path) = 2) as branch_count,
  count(*) filter (where cardinality(path) = 3) as section_count,
  not exists (
    select path, sort_path from expected
    except all
    select path, sort_path from hierarchy
  ) and not exists (
    select path, sort_path from hierarchy
    except all
    select path, sort_path from expected
  ) as initial_layout_matches
from hierarchy;
