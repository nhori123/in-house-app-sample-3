import { describe, expect, it } from "vitest";

import { getSupabaseIntegrationEnvironment } from "../support/supabase-environment.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

describe("未認証のSample SELECT拒否", () => {
  it("publishable keyだけの読取要求を401・42501で拒否し、行を返さない", async () => {
    // Git管理外の環境変数から公開可能な接続値だけを受け取り、取得列と件数を最小限に限定する。
    const { supabaseUrl, publishableKey } =
      getSupabaseIntegrationEnvironment();
    const requestUrl = new URL(
      "/rest/v1/sample?select=id&limit=1",
      supabaseUrl.origin,
    );

    let response: Response;

    try {
      // Cookieや利用者トークンを付けず、anonとしてData APIへ読取専用GETだけを送る。
      response = await fetch(requestUrl, {
        method: "GET",
        headers: {
          Accept: "application/json",
          apikey: publishableKey,
        },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error(
        "実Supabase Data APIへ接続できませんでした。接続値や完全URLは出力しません。",
      );
    }

    let body: unknown;

    try {
      body = await response.json();
    } catch {
      throw new Error(
        `未認証SELECTの応答をJSONとして確認できませんでした。HTTP ${response.status}。応答本文は出力しません。`,
      );
    }

    // ステータス、PostgreSQLエラーコード、行配列が返っていないことを別々に検証する。
    const responseIsErrorObject = isRecord(body);
    const responseCode = isRecord(body) ? body.code : undefined;
    const hasReturnedRows = Array.isArray(body) && body.length > 0;

    expect(response.status).toBe(401);
    expect(responseIsErrorObject).toBe(true);
    expect(responseCode).toBe("42501");
    expect(hasReturnedRows).toBe(false);
  });
});
