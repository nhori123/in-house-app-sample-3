import { describe, expect, it } from "vitest";

import {
  handleWithEnvironment,
  readPublishableKey,
} from "../../../supabase/functions/sample-import/app.ts";
import type { CreateSupabaseClient } from "../../../supabase/functions/sample-import/app.ts";
import type { SupabaseLikeClient } from "../../../supabase/functions/sample-import/supabase-access.ts";

// すべて架空の値。実際のURL・キー・トークンは使わない。
const ENV = {
  SUPABASE_URL: "https://project.example.test",
  SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: "dummy-publishable-key" }),
  ALLOWED_ORIGIN: "https://app.example.test",
};

function readerOf(values: Record<string, string | undefined>) {
  return (name: string) => values[name];
}

// 通信しない模擬のクライアントの工場。作成時の引数と、呼ばれた操作を記録する。
function fakeFactory(options?: { isActive?: boolean }) {
  const created: Array<{ url: string; key: string; authorization: string; persistSession: boolean }> = [];
  const operations: string[] = [];
  const client: SupabaseLikeClient = {
    auth: {
      getClaims: (jwt) => {
        operations.push(`getClaims:${jwt}`);
        return Promise.resolve({ data: { claims: { sub: "user-1" } }, error: null });
      },
    },
    from: (table) => {
      operations.push(`from:${table}`);
      return {
        insert: (rows) => ({
          select: (columns) => {
            operations.push(`insert:${JSON.stringify(rows)}`);
            operations.push(`select:${columns}`);
            return Promise.resolve({
              data: rows.map((_row, index) => ({ id: index + 1 })),
              error: null,
              status: 201,
            });
          },
        }),
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              Promise.resolve({
                data: { is_active: options?.isActive ?? true },
                error: null,
              }),
          }),
        }),
      };
    },
  };
  const factory: CreateSupabaseClient = (url, key, clientOptions) => {
    created.push({
      url,
      key,
      authorization: clientOptions.global.headers.Authorization,
      persistSession: clientOptions.auth.persistSession,
    });
    return client;
  };
  return { factory, created, operations };
}

function post(token?: string): Request {
  return new Request("https://functions.example.test/", {
    method: "POST",
    headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
    body: "内容\nテスト\n",
  });
}

describe("readPublishableKey", () => {
  it("JSON辞書の default を返す", () => {
    expect(readPublishableKey(JSON.stringify({ default: "k1", other: "k2" }))).toBe("k1");
  });

  it.each([
    ["未設定", undefined],
    ["空文字", ""],
    ["JSONではない", "not-json"],
    ["オブジェクトではない", '"k1"'],
    ["nullのJSON", "null"],
    ["defaultがない", JSON.stringify({ other: "k2" })],
    ["defaultが空文字", JSON.stringify({ default: "" })],
    ["defaultが文字列ではない", JSON.stringify({ default: 1 })],
  ])("%s は読めない（旧キー等への切替えはしない）", (_name, raw) => {
    expect(readPublishableKey(raw)).toBeUndefined();
  });
});

describe("handleWithEnvironment", () => {
  it("有効な利用者のCSVを追加し（200）、本人のトークンとPublishable keyでクライアントを作る", async () => {
    const { factory, created, operations } = fakeFactory();
    const response = await handleWithEnvironment(post("dummy-token"), readerOf(ENV), factory);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ insertedCount: 1 });
    expect(created.length).toBeGreaterThan(0);
    for (const entry of created) {
      expect(entry).toEqual({
        url: "https://project.example.test",
        key: "dummy-publishable-key",
        authorization: "Bearer dummy-token",
        persistSession: false,
      });
    }
    // 本人の状態行を読み、sample へ新規追加を1回だけ行う。既存行の更新・削除に当たる操作はない。
    expect(operations).toEqual([
      "getClaims:dummy-token",
      "from:user_access",
      "from:sample",
      `insert:${JSON.stringify([{ content: "テスト" }])}`,
      "select:id",
    ]);
  });

  it("不正なCSVは400で、sample へアクセスしない", async () => {
    const { factory, operations } = fakeFactory();
    const request = new Request("https://functions.example.test/", {
      method: "POST",
      headers: { Authorization: "Bearer dummy-token" },
      body: "本文\nテスト\n",
    });
    const response = await handleWithEnvironment(request, readerOf(ENV), factory);
    expect(response.status).toBe(400);
    expect(operations).toEqual(["getClaims:dummy-token", "from:user_access"]);
  });

  it("利用停止中は403で、状態行以外へアクセスしない", async () => {
    const { factory, operations } = fakeFactory({ isActive: false });
    const response = await handleWithEnvironment(post("dummy-token"), readerOf(ENV), factory);
    expect(response.status).toBe(403);
    expect(operations).toEqual(["getClaims:dummy-token", "from:user_access"]);
  });

  it("認証ヘッダーがなければ401で、クライアントを作らない", async () => {
    const { factory, created } = fakeFactory();
    const response = await handleWithEnvironment(post(), readerOf(ENV), factory);
    expect(response.status).toBe(401);
    expect(created).toEqual([]);
  });

  it.each([
    ["SUPABASE_URL が未設定", { ...ENV, SUPABASE_URL: undefined }],
    ["SUPABASE_URL が空", { ...ENV, SUPABASE_URL: "" }],
    ["Publishable key が未設定", { ...ENV, SUPABASE_PUBLISHABLE_KEYS: undefined }],
    ["Publishable key が不正", { ...ENV, SUPABASE_PUBLISHABLE_KEYS: "not-json" }],
  ])("%s の場合、POSTは503で、クライアントを作らない", async (_name, env) => {
    const { factory, created } = fakeFactory();
    const response = await handleWithEnvironment(post("dummy-token"), readerOf(env), factory);
    expect(response.status).toBe(503);
    expect(created).toEqual([]);
  });

  it("接続設定が読めなくても、OPTIONSと405は通常どおり応答する", async () => {
    const { factory } = fakeFactory();
    const env = { ALLOWED_ORIGIN: ENV.ALLOWED_ORIGIN };
    const preflight = await handleWithEnvironment(
      new Request("https://functions.example.test/", {
        method: "OPTIONS",
        headers: { Origin: ENV.ALLOWED_ORIGIN },
      }),
      readerOf(env),
      factory,
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(ENV.ALLOWED_ORIGIN);

    const get = await handleWithEnvironment(
      new Request("https://functions.example.test/", { method: "GET" }),
      readerOf(env),
      factory,
    );
    expect(get.status).toBe(405);
  });

  it("許可オリジンの設定は、要求のたびに環境から読む（変更が再配備なしで反映される）", async () => {
    const { factory } = fakeFactory();
    const values: Record<string, string | undefined> = { ...ENV };
    const preflight = () =>
      handleWithEnvironment(
        new Request("https://functions.example.test/", {
          method: "OPTIONS",
          headers: { Origin: "https://new.example.test" },
        }),
        readerOf(values),
        factory,
      );

    expect((await preflight()).headers.get("Access-Control-Allow-Origin")).toBeNull();
    values.ALLOWED_ORIGIN = "https://new.example.test";
    expect((await preflight()).headers.get("Access-Control-Allow-Origin")).toBe(
      "https://new.example.test",
    );
  });
});
