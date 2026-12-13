import { expect, it } from "vitest";

import { getSupabaseIntegrationEnvironment } from "../support/supabase-environment.ts";

it("未認証の user_access SELECT を拒否し、状態行を返さない", async () => {
  const { supabaseUrl, publishableKey } = getSupabaseIntegrationEnvironment();
  const url = new URL("/rest/v1/user_access?select=user_id&limit=1", supabaseUrl);

  const response = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json", apikey: publishableKey },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {
    throw new Error("実Supabase Data APIへの接続に失敗しました。");
  });

  const body: unknown = await response.json().catch(() => {
    throw new Error(`未認証SELECTの応答がJSONではありません。HTTP ${response.status}。`);
  });

  expect(response.status).toBe(401);
  expect(Array.isArray(body)).toBe(false);
  // 診断が失敗した場合も、応答本文や識別子をテスト出力に含めない。
  const permissionDenied =
    typeof body === "object" &&
    body !== null &&
    "code" in body &&
    body.code === "42501";
  expect(permissionDenied, "PostgreSQLの権限エラー 42501").toBe(true);
}, 20_000);
