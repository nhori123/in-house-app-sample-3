-- トランザクションを開始する。
begin;

-- public.sampleテーブルとpublic.sample_id_seqシーケンスを作成する。
create table public.sample (
  id bigint generated always as identity (
    sequence name public.sample_id_seq
  ) primary key,
  content text not null,
  constraint sample_content_format_check check (
    char_length(content) between 1 and 200
    -- POSIX空白文字には、半角スペース、タブ、改行等が含まれる。
    -- U+3000は、日本語で一般的に使用される全角スペースである。
    and content !~ U&'^[[:space:]\3000]|[[:space:]\3000]$'
  )
);

-- SampleテーブルのRLSを有効化する。
alter table public.sample enable row level security;

-- Sampleテーブルと所有シーケンスへ自動付与された可能性がある権限を取り消す。
revoke all privileges on table public.sample
  from public, anon, authenticated, service_role;
revoke all privileges on sequence public.sample_id_seq
  from public, anon, authenticated, service_role;

-- authenticatedへCRUDと自動採番に必要な権限を付与する。
grant select, insert, update, delete on table public.sample
  to authenticated;
grant usage, select on sequence public.sample_id_seq
  to authenticated;

-- service_roleへ全行の閲覧・追加・更新・削除と、自動採番に必要な権限だけを付与する。
-- テーブル全消去や構造変更、シーケンス値の変更に使用する権限は付与しない。
grant select, insert, update, delete on table public.sample
  to service_role;
grant usage, select on sequence public.sample_id_seq
  to service_role;

-- authenticatedが全行を閲覧できるRLSポリシーを作成する。
create policy sample_select_authenticated
  on public.sample
  for select
  to authenticated
  using (true);

-- authenticatedが行を追加できるRLSポリシーを作成する。
create policy sample_insert_authenticated
  on public.sample
  for insert
  to authenticated
  with check (true);

-- authenticatedが既存行と変更後の行を更新できるRLSポリシーを作成する。
create policy sample_update_authenticated
  on public.sample
  for update
  to authenticated
  using (true)
  with check (true);

-- authenticatedが行を削除できるRLSポリシーを作成する。
create policy sample_delete_authenticated
  on public.sample
  for delete
  to authenticated
  using (true);

-- すべて成功した場合に変更をまとめて確定する。
commit;
