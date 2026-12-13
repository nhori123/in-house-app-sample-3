-- 前提：0001・0002を適用済みで、確認用利用者を人間が有効化していること。
-- SQL Editorのpostgresロールで、人間が対象環境と全文を確認して適用する。
-- 既存4ポリシーの条件だけを、1トランザクションで変更する。
begin;

-- 閲覧対象の行：現在有効な操作者には従来どおり全行を許可する。
alter policy sample_select_authenticated
  on public.sample
  to authenticated
  using ((select private.is_active_user()));

-- 追加する行：操作者が現在有効である場合だけ許可する。
alter policy sample_insert_authenticated
  on public.sample
  to authenticated
  with check ((select private.is_active_user()));

-- 更新前の対象行と更新後の行の両方に、有効な操作者という条件を課す。
alter policy sample_update_authenticated
  on public.sample
  to authenticated
  using ((select private.is_active_user()))
  with check ((select private.is_active_user()));

-- 削除対象の行：操作者が現在有効である場合だけ許可する。
alter policy sample_delete_authenticated
  on public.sample
  to authenticated
  using ((select private.is_active_user()));

commit;

-- 以下は設定確認専用の読取SQL。実データ・利用者識別情報は取得しない。
-- 期待：RLS有効。テーブル構造・制約・シーケンス・GRANTは0001のまま。
select relrowsecurity as rls_enabled
from pg_catalog.pg_class
where oid = 'public.sample'::regclass;

-- 期待：authenticated向けのSELECT・INSERT・UPDATE・DELETEの4行だけ。
-- SELECT・DELETEのqual、INSERTのwith_check、UPDATEの両方が
-- (SELECT private.is_active_user())を使用する。
-- 想定外の追加ポリシーがあれば、無効利用者を許可し得るため確認を止める。
select policyname, permissive, roles, cmd, qual, with_check
from pg_catalog.pg_policies
where schemaname = 'public'
  and tablename = 'sample'
order by policyname;

-- 期待：authenticatedはprivateスキーマのUSAGEと判定関数のEXECUTEがtrue。
-- 関数本体・所有者・権限・user_accessのポリシーは0002から変更しない。
select
  has_schema_privilege('authenticated', 'private', 'USAGE')
    as authenticated_schema_usage,
  has_function_privilege('authenticated', 'private.is_active_user()', 'EXECUTE')
    as authenticated_function_execute;

-- 実Data APIでの有効利用者CRUD・無効利用者拒否は別途確認する。
-- postgresやservice_roleはRLSを迂回するため、SQL Editorでデータを
-- 操作できただけではアプリ利用者のRLSが成立した証拠にならない。
