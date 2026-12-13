import { expect, it } from "vitest";

import { getSupabaseIntegrationEnvironment } from "../support/supabase-environment.ts";

// 名簿は、保存先のテーブルと、画面の一覧が使うビューの両方を確認する。
it.each([
  ["名簿テーブル", "user_profiles"],
  ["名簿の一覧用ビュー", "user_profiles_with_access"],
])("未認証の%s SELECTをHTTP 401・42501で拒否し、行を返さない", async (label, resource) => {
  const { supabaseUrl, publishableKey } = getSupabaseIntegrationEnvironment();
  const url = new URL(`/rest/v1/${resource}?select=user_id&limit=1`, supabaseUrl.origin);

  // Publishable keyだけでアクセスし、Cookie・利用者トークンは送らない。
  const response = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json", apikey: publishableKey },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {
    throw new Error("実Supabase Data APIへの接続に失敗しました。");
  });

  const body: unknown = await response.json().catch(() => {
    throw new Error(`未認証の${label} SELECTの応答がJSONではありません。HTTP ${response.status}。`);
  });
  const isErrorObject = typeof body === "object" && body !== null && !Array.isArray(body);

  // 失敗した場合も、応答本文・接続値・完全URLをテストの診断に出さない。
  expect(response.status).toBe(401);
  expect(isErrorObject, "名簿の行の配列ではなくエラーオブジェクト").toBe(true);
  expect(isErrorObject && "code" in body && body.code === "42501", "PostgreSQLの権限エラー 42501").toBe(true);
}, 20_000);
