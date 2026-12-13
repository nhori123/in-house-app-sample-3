import { describe, expect, it } from "vitest";

import { createSupabaseAccess } from "../../../supabase/functions/sample-import/supabase-access.ts";
import type { SupabaseLikeClient } from "../../../supabase/functions/sample-import/supabase-access.ts";

type ClaimsResult = Awaited<ReturnType<SupabaseLikeClient["auth"]["getClaims"]>>;
type AccessRow = Awaited<
  ReturnType<
    ReturnType<
      ReturnType<ReturnType<SupabaseLikeClient["from"]>["select"]>["eq"]
    >["maybeSingle"]
  >
>;

type InsertOutcome = { data: unknown; error: unknown; status: number };

// 通信しない模擬のクライアント。呼ばれた操作を記録する。更新・削除に当たる操作は存在しない。
function fakeClient(options: {
  claims?: ClaimsResult | (() => never);
  access?: AccessRow | (() => never);
  insert?: InsertOutcome | (() => never);
}) {
  const operations: string[] = [];
  const client: SupabaseLikeClient = {
    auth: {
      getClaims(jwt) {
        operations.push(`getClaims:${jwt}`);
        if (typeof options.claims === "function") {
          options.claims();
        }
        return Promise.resolve(
          (options.claims as ClaimsResult | undefined) ?? {
            data: { claims: { sub: "user-1" } },
            error: null,
          },
        );
      },
    },
    from(table) {
      operations.push(`from:${table}`);
      return {
        insert(rows) {
          operations.push(`insert:${JSON.stringify(rows)}`);
          return {
            select(columns) {
              operations.push(`select:${columns}`);
              if (typeof options.insert === "function") {
                options.insert();
              }
              return Promise.resolve(
                (options.insert as InsertOutcome | undefined) ?? {
                  data: [{ id: 1 }, { id: 2 }],
                  error: null,
                  status: 201,
                },
              );
            },
          };
        },
        select(columns) {
          operations.push(`select:${columns}`);
          return {
            eq(column, value) {
              operations.push(`eq:${column}=${value}`);
              return {
                maybeSingle() {
                  operations.push("maybeSingle");
                  if (typeof options.access === "function") {
                    options.access();
                  }
                  return Promise.resolve(
                    (options.access as AccessRow | undefined) ?? {
                      data: { is_active: true },
                      error: null,
                    },
                  );
                },
              };
            },
          };
        },
      };
    },
  };
  return { client, operations };
}

function accessWith(options: Parameters<typeof fakeClient>[0]) {
  const { client, operations } = fakeClient(options);
  const tokens: string[] = [];
  const access = createSupabaseAccess((token) => {
    tokens.push(token);
    return client;
  });
  return { access, operations, tokens };
}

describe("verifyUser", () => {
  it("検証済みの本人ID（sub）を返し、渡されたトークンを getClaims へ渡す", async () => {
    const { access, operations, tokens } = accessWith({});
    expect(await access.verifyUser("dummy-token")).toEqual({
      kind: "verified",
      userId: "user-1",
    });
    expect(operations).toEqual(["getClaims:dummy-token"]);
    expect(tokens).toEqual(["dummy-token"]);
  });

  it("署名・期限の不正などのエラーは未認証", async () => {
    const { access } = accessWith({
      claims: { data: null, error: { name: "AuthInvalidJwtError" } },
    });
    expect(await access.verifyUser("t")).toEqual({ kind: "unauthenticated" });
  });

  it("認証サービスへ接続できない再試行可能な通信失敗は障害（503側）", async () => {
    const { access } = accessWith({
      claims: { data: null, error: { name: "AuthRetryableFetchError" } },
    });
    expect(await access.verifyUser("t")).toEqual({ kind: "unavailable" });
  });

  it.each([
    ["dataもerrorもない", { data: null, error: null }],
    ["subがない", { data: { claims: {} }, error: null }],
    ["subが空文字", { data: { claims: { sub: "" } }, error: null }],
    ["subが文字列ではない", { data: { claims: { sub: 123 } }, error: null }],
  ] as Array<[string, ClaimsResult]>)("%s は未認証", async (_name, claims) => {
    const { access } = accessWith({ claims });
    expect(await access.verifyUser("t")).toEqual({ kind: "unauthenticated" });
  });

  it("例外は障害として扱い、例外の内容を返さない", async () => {
    const { access } = accessWith({
      claims: () => {
        throw new Error("secret-connection-detail");
      },
    });
    const result = await access.verifyUser("t");
    expect(result).toEqual({ kind: "unavailable" });
    expect(JSON.stringify(result)).not.toContain("secret-connection-detail");
  });
});

describe("checkAccess", () => {
  it("本人の user_access から is_active だけを、本人IDで限定して1回読む（書込みなし）", async () => {
    const { access, operations, tokens } = accessWith({});
    expect(await access.checkAccess("dummy-token", "user-1")).toEqual({
      kind: "active",
    });
    expect(operations).toEqual([
      "from:user_access",
      "select:is_active",
      "eq:user_id=user-1",
      "maybeSingle",
    ]);
    expect(tokens).toEqual(["dummy-token"]);
  });

  it.each([
    ["is_activeがfalse", { data: { is_active: false }, error: null }],
    ["行なし（またはRLSで不可視）", { data: null, error: null }],
    ["is_activeがnull", { data: { is_active: null }, error: null }],
    ["is_activeが文字列の\"true\"", { data: { is_active: "true" }, error: null }],
    ["is_activeが1", { data: { is_active: 1 }, error: null }],
  ] as Array<[string, AccessRow]>)("%s は有効としない", async (_name, row) => {
    const { access } = accessWith({ access: row });
    expect(await access.checkAccess("t", "user-1")).toEqual({ kind: "inactive" });
  });

  it("DBのエラーは障害として扱う", async () => {
    const { access } = accessWith({
      access: { data: null, error: { code: "XX000" } },
    });
    expect(await access.checkAccess("t", "user-1")).toEqual({ kind: "unavailable" });
  });

  it("例外は障害として扱う", async () => {
    const { access } = accessWith({
      access: () => {
        throw new Error("boom");
      },
    });
    expect(await access.checkAccess("t", "user-1")).toEqual({ kind: "unavailable" });
  });
});

describe("insertContents", () => {
  const contents = ["テスト1", "テスト2"];

  it("本人のトークンで、sample へ content だけの複数行を1回のINSERTで送り、追加行のIDだけを返させる", async () => {
    const { access, operations, tokens } = accessWith({});
    expect(await access.insertContents("dummy-token", contents)).toEqual({
      kind: "inserted",
      count: 2,
    });
    expect(operations).toEqual([
      "from:sample",
      `insert:${JSON.stringify([{ content: "テスト1" }, { content: "テスト2" }])}`,
      "select:id",
    ]);
    expect(tokens).toEqual(["dummy-token"]);
  });

  it.each([
    ["401", 401, { kind: "unauthenticated" }],
    ["403（RLS・GRANTの拒否）", 403, { kind: "forbidden" }],
    ["400（制約違反など）", 400, { kind: "rejected" }],
    ["409（一意制約など）", 409, { kind: "rejected" }],
    ["500（DB側の障害）", 500, { kind: "unknown" }],
    ["502（ゲートウェイの障害）", 502, { kind: "unknown" }],
    ["0（通信途絶）", 0, { kind: "unknown" }],
  ])("DBのエラー応答 %s は、確定した拒否と成否不明を区別する", async (_name, status, expected) => {
    const { access } = accessWith({
      insert: { data: null, error: { code: "X" }, status },
    });
    expect(await access.insertContents("t", contents)).toEqual(expected);
  });

  it.each([
    ["追加行が少ない", { data: [{ id: 1 }], error: null, status: 201 }],
    ["追加行が多い", { data: [{ id: 1 }, { id: 2 }, { id: 3 }], error: null, status: 201 }],
    ["配列ではない", { data: { id: 1 }, error: null, status: 201 }],
    ["dataがnull", { data: null, error: null, status: 201 }],
    ["IDがない行", { data: [{ id: 1 }, {}], error: null, status: 201 }],
    ["IDが数値ではない行", { data: [{ id: 1 }, { id: "2" }], error: null, status: 201 }],
    ["行がオブジェクトではない", { data: [{ id: 1 }, null], error: null, status: 201 }],
    ["2xxではない成功扱い", { data: [{ id: 1 }, { id: 2 }], error: null, status: 0 }],
  ] as Array<[string, InsertOutcome]>)("応答の不一致（%s）は成功扱いにせず成否不明", async (_name, insert) => {
    const { access } = accessWith({ insert });
    expect(await access.insertContents("t", contents)).toEqual({ kind: "unknown" });
  });

  it("送信中の例外は成否不明とし、例外の内容を返さない", async () => {
    const { access } = accessWith({
      insert: () => {
        throw new Error("secret-connection-detail");
      },
    });
    const result = await access.insertContents("t", contents);
    expect(result).toEqual({ kind: "unknown" });
    expect(JSON.stringify(result)).not.toContain("secret-connection-detail");
  });

  it("失敗しても自動で再送しない（INSERTは1回）", async () => {
    const { access, operations } = accessWith({
      insert: { data: null, error: { code: "X" }, status: 500 },
    });
    await access.insertContents("t", contents);
    expect(operations.filter((o) => o.startsWith("insert:"))).toHaveLength(1);
  });
});
