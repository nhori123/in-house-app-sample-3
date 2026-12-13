import { describe, expect, it } from "vitest";

import {
  handleSampleImport,
  parseAllowedOrigin,
} from "../../../supabase/functions/sample-import/handler.ts";
import type {
  AccessResult,
  HandlerDependencies,
  InsertResult,
  VerifyUserResult,
} from "../../../supabase/functions/sample-import/handler.ts";

// 許可オリジンは架空のURL。
const ORIGIN = "https://app.example.test";

// 正常な2件のCSV（架空）。
const VALID_CSV = "内容\nテスト1\nテスト2\n";

// 呼出し記録付きの模擬の依存。通信はしない。追加（INSERT）の呼出しも記録する。
function setup(options?: {
  allowedOrigin?: string | undefined;
  verify?: VerifyUserResult;
  access?: AccessResult;
  insert?: InsertResult;
}) {
  const calls: string[] = [];
  const dependencies: HandlerDependencies = {
    allowedOrigin:
      options && "allowedOrigin" in options ? options.allowedOrigin : ORIGIN,
    verifyUser: (token) => {
      calls.push(`verify:${token}`);
      return Promise.resolve(
        options?.verify ?? { kind: "verified", userId: "user-1" },
      );
    },
    checkAccess: (token, userId) => {
      calls.push(`access:${token}:${userId}`);
      return Promise.resolve(options?.access ?? { kind: "active" });
    },
    insertContents: (token, contents) => {
      calls.push(`insert:${token}:${JSON.stringify(contents)}`);
      return Promise.resolve(
        options?.insert ?? { kind: "inserted", count: contents.length },
      );
    },
  };
  return { calls, dependencies };
}

function post(
  headers: Record<string, string> = {},
  body: BodyInit = VALID_CSV,
): Request {
  return new Request("https://functions.example.test/functions/v1/sample-import", {
    method: "POST",
    headers: { "Content-Type": "text/csv; charset=utf-8", ...headers },
    body,
  });
}

const AUTH = { Authorization: "Bearer dummy-token" };

async function errorOf(response: Response): Promise<unknown> {
  return ((await response.json()) as { error: unknown }).error;
}

describe("parseAllowedOrigin", () => {
  it("https の正規形のオリジン1件だけを許可する", () => {
    expect(parseAllowedOrigin("https://app.example.test")).toBe(
      "https://app.example.test",
    );
    expect(parseAllowedOrigin("https://app.example.test:8443")).toBe(
      "https://app.example.test:8443",
    );
  });

  it.each([
    ["未設定", undefined],
    ["空文字", ""],
    ["httpのオリジン", "http://app.example.test"],
    ["末尾スラッシュ", "https://app.example.test/"],
    ["パス付き", "https://app.example.test/path"],
    ["前後の空白", " https://app.example.test"],
    ["2件の指定", "https://a.example.test,https://b.example.test"],
    ["ワイルドカード", "*"],
    ["ワイルドカード付きホスト", "https://*.example.test"],
    ["大文字を含む（正規形ではない）", "https://App.Example.test"],
    ["URLではない", "app.example.test"],
    ["localhost", "https://localhost"],
    ["localhost のサブドメイン", "https://app.localhost"],
    ["IPv4アドレス", "https://127.0.0.1"],
    ["IPv6アドレス", "https://[::1]"],
  ])("%s は許可しない", (_name, raw) => {
    expect(parseAllowedOrigin(raw)).toBeNull();
  });
});

describe("OPTIONS（事前確認）", () => {
  it("許可オリジンには204で許可ヘッダーを返し、本文はなく、保存・照会をしない", async () => {
    const { calls, dependencies } = setup();
    const response = await handleSampleImport(
      new Request("https://functions.example.test/", {
        method: "OPTIONS",
        headers: { Origin: ORIGIN },
      }),
      dependencies,
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    expect(response.headers.get("Access-Control-Allow-Methods")).toBe("POST, OPTIONS");
    const allowHeaders = response.headers.get("Access-Control-Allow-Headers") ?? "";
    for (const name of ["authorization", "apikey", "content-type", "x-client-info"]) {
      expect(allowHeaders).toContain(name);
    }
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).toBe("");
    expect(calls).toEqual([]);
  });

  it.each([
    ["他のオリジン", "https://other.example.test", ORIGIN],
    ["Originなし", undefined, ORIGIN],
    ["許可オリジン未設定", ORIGIN, undefined],
    ["許可オリジンの設定が不正（http）", "http://app.example.test", "http://app.example.test"],
  ])("%s には許可ヘッダーを返さない", async (_name, origin, allowed) => {
    const { calls, dependencies } = setup({ allowedOrigin: allowed });
    const response = await handleSampleImport(
      new Request("https://functions.example.test/", {
        method: "OPTIONS",
        headers: origin === undefined ? {} : { Origin: origin },
      }),
      dependencies,
    );
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(response.headers.get("Access-Control-Allow-Methods")).toBeNull();
    expect(response.headers.get("Access-Control-Allow-Headers")).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("未対応メソッド", () => {
  it.each(["GET", "HEAD", "PUT", "PATCH", "DELETE"])("%s は405", async (method) => {
    const { calls, dependencies } = setup();
    const response = await handleSampleImport(
      new Request("https://functions.example.test/", { method }),
      dependencies,
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST, OPTIONS");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(calls).toEqual([]);
  });
});

describe("POST: 本人確認", () => {
  it.each([
    ["Authorizationなし", {}],
    ["Bearerではない方式", { Authorization: "Basic abc" }],
    ["トークンが空", { Authorization: "Bearer " }],
    ["トークンに空白を含む", { Authorization: "Bearer a b" }],
  ])("%s は401で、本人確認・状態照会へ進まない", async (_name, headers) => {
    const { calls, dependencies } = setup();
    const response = await handleSampleImport(post(headers), dependencies);
    expect(response.status).toBe(401);
    expect(await errorOf(response)).toBe("unauthenticated");
    expect(calls).toEqual([]);
  });

  it("トークンが不正なら401で、状態照会へ進まない", async () => {
    const { calls, dependencies } = setup({ verify: { kind: "unauthenticated" } });
    const response = await handleSampleImport(
      post({ Authorization: "Bearer dummy-token" }),
      dependencies,
    );
    expect(response.status).toBe(401);
    expect(await errorOf(response)).toBe("unauthenticated");
    expect(calls).toEqual(["verify:dummy-token"]);
  });

  it("認証サービスの障害は503で、状態照会へ進まない", async () => {
    const { calls, dependencies } = setup({ verify: { kind: "unavailable" } });
    const response = await handleSampleImport(
      post({ Authorization: "Bearer dummy-token" }),
      dependencies,
    );
    expect(response.status).toBe(503);
    expect(await errorOf(response)).toBe("service-unavailable");
    expect(calls).toEqual(["verify:dummy-token"]);
  });

  it("Bearerの方式名は大文字小文字を区別しない", async () => {
    const { calls, dependencies } = setup();
    await handleSampleImport(post({ Authorization: "bearer dummy-token" }), dependencies);
    expect(calls[0]).toBe("verify:dummy-token");
  });
});

describe("POST: 利用状態", () => {
  it("利用停止中（状態行なしを含む）は403", async () => {
    const { calls, dependencies } = setup({ access: { kind: "inactive" } });
    const response = await handleSampleImport(
      post({ Authorization: "Bearer dummy-token" }),
      dependencies,
    );
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toBe("forbidden");
    // 照会には、検証で得た本人IDを使う。
    expect(calls).toEqual(["verify:dummy-token", "access:dummy-token:user-1"]);
  });

  it("状態を読めない障害は503", async () => {
    const { dependencies } = setup({ access: { kind: "unavailable" } });
    const response = await handleSampleImport(
      post({ Authorization: "Bearer dummy-token" }),
      dependencies,
    );
    expect(response.status).toBe(503);
    expect(await errorOf(response)).toBe("service-unavailable");
  });

  it("本人確認・停止・障害で止まる場合、本文を読まない", async () => {
    for (const options of [
      { verify: { kind: "unauthenticated" } as const },
      { verify: { kind: "unavailable" } as const },
      { access: { kind: "inactive" } as const },
      { access: { kind: "unavailable" } as const },
    ]) {
      const request = post(AUTH);
      await handleSampleImport(request, setup(options).dependencies);
      expect(request.bodyUsed).toBe(false);
    }
    const noAuth = post();
    await handleSampleImport(noAuth, setup().dependencies);
    expect(noAuth.bodyUsed).toBe(false);
  });
});

describe("POST: 一括追加", () => {
  it("正常なCSVは、検証済みの内容を1回だけ追加し、200と追加件数を返す", async () => {
    const { calls, dependencies } = setup();
    const response = await handleSampleImport(post(AUTH), dependencies);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ insertedCount: 2 });
    expect(calls).toEqual([
      "verify:dummy-token",
      "access:dummy-token:user-1",
      `insert:dummy-token:${JSON.stringify(["テスト1", "テスト2"])}`,
    ]);
  });

  it("前後の空白を除いた内容を追加する", async () => {
    const { calls, dependencies } = setup();
    await handleSampleImport(post(AUTH, "内容\n  前後に空白  \n"), dependencies);
    expect(calls.at(-1)).toBe(`insert:dummy-token:${JSON.stringify(["前後に空白"])}`);
  });

  it("同じCSVを2回送ると、2回とも追加する（重複を理由に拒否しない）", async () => {
    const { calls, dependencies } = setup();
    expect((await handleSampleImport(post(AUTH), dependencies)).status).toBe(200);
    expect((await handleSampleImport(post(AUTH), dependencies)).status).toBe(200);
    expect(calls.filter((c) => c.startsWith("insert:"))).toHaveLength(2);
  });

  it("行に不備があれば400で番号を返し、1件も追加しない", async () => {
    const { calls, dependencies } = setup();
    const response = await handleSampleImport(
      post(AUTH, "内容\n正常\n\n正常\n" + "あ".repeat(201) + "\n"),
      dependencies,
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "invalid-records",
      recordNumbers: [2, 4],
    });
    expect(calls.some((c) => c.startsWith("insert:"))).toBe(false);
  });

  it("最終行だけが不正でも、1件も追加しない", async () => {
    const { calls, dependencies } = setup();
    const response = await handleSampleImport(
      post(AUTH, `内容\na\nb\n${"あ".repeat(201)}\n`),
      dependencies,
    );
    expect(response.status).toBe(400);
    expect(calls.some((c) => c.startsWith("insert:"))).toBe(false);
  });

  it.each([
    ["見出しの相違", "本文\na\n"],
    ["0件", "内容\n"],
    ["空のボディ", ""],
    ["引用符の閉じ忘れ", '内容\n"abc\n'],
  ])("ファイル全体の不備（%s）は400 invalid-file で、追加しない", async (_name, csv) => {
    const { calls, dependencies } = setup();
    const response = await handleSampleImport(post(AUTH, csv), dependencies);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid-file" });
    expect(calls.some((c) => c.startsWith("insert:"))).toBe(false);
  });

  it("UTF-8として不正な本文は400 invalid-file", async () => {
    const { calls, dependencies } = setup();
    const bytes = new Uint8Array([...new TextEncoder().encode("内容\n"), 0xff, 0x0a]);
    const response = await handleSampleImport(post(AUTH, bytes), dependencies);
    expect(response.status).toBe(400);
    expect(await errorOf(response)).toBe("invalid-file");
    expect(calls.some((c) => c.startsWith("insert:"))).toBe(false);
  });

  it("102,400バイトちょうどのCSVは読み込んで検証する（413にしない）", async () => {
    // 見出し「内容\n」は7バイト。残りを1行の内容（引用符で囲む）にして、ちょうど102,400にする。
    // 内容は200文字までなので、検証は不正（行）になるが、サイズでは弾かない。
    const prefix = new TextEncoder().encode('内容\n"');
    const filler = "a".repeat(102_400 - prefix.byteLength - 1);
    const body = new TextEncoder().encode(`内容\n"${filler}"`);
    expect(body.byteLength).toBe(102_400);
    const { dependencies } = setup();
    const response = await handleSampleImport(post(AUTH, body), dependencies);
    expect(response.status).toBe(400);
    expect(await errorOf(response)).toBe("invalid-records");
  });

  it("102,401バイトは413で、追加しない", async () => {
    const { calls, dependencies } = setup();
    const response = await handleSampleImport(
      post(AUTH, new Uint8Array(102_401).fill(0x61)),
      dependencies,
    );
    expect(response.status).toBe(413);
    expect(await errorOf(response)).toBe("too-large");
    expect(calls.some((c) => c.startsWith("insert:"))).toBe(false);
  });

  it("Content-Length の宣言が上限超過なら、本文を読まずに413", async () => {
    const { calls, dependencies } = setup();
    const request = post({ ...AUTH, "Content-Length": "102401" });
    const response = await handleSampleImport(request, dependencies);
    expect(response.status).toBe(413);
    expect(request.bodyUsed).toBe(false);
    expect(calls.some((c) => c.startsWith("insert:"))).toBe(false);
  });

  it.each([
    ["追加時に403（利用停止など）", { kind: "forbidden" }, 403, "forbidden"],
    ["追加時に401（トークン期限切れなど）", { kind: "unauthenticated" }, 401, "unauthenticated"],
    ["DBが拒否（保存されていない）", { kind: "rejected" }, 500, "save-failed"],
    ["成否不明（通信途絶・5xx・応答不一致）", { kind: "unknown" }, 502, "result-unknown"],
  ] as Array<[string, InsertResult, number, string]>)(
    "%s は成功扱いにせず %i %s",
    async (_name, insert, status, code) => {
      const { calls, dependencies } = setup({ insert });
      const response = await handleSampleImport(post(AUTH), dependencies);
      expect(response.status).toBe(status);
      expect(await errorOf(response)).toBe(code);
      // 自動で再送しない：追加の呼出しは1回だけ。
      expect(calls.filter((c) => c.startsWith("insert:"))).toHaveLength(1);
    },
  );
});

describe("応答の共通条件", () => {
  const scenarios: Array<[string, () => Promise<Response>]> = [
    ["405", () => handleSampleImport(new Request("https://f.example.test/", { method: "GET", headers: { Origin: ORIGIN } }), setup().dependencies)],
    ["401", () => handleSampleImport(post({ Origin: ORIGIN }), setup().dependencies)],
    ["403", () => handleSampleImport(post({ Origin: ORIGIN, Authorization: "Bearer t" }), setup({ access: { kind: "inactive" } }).dependencies)],
    ["503", () => handleSampleImport(post({ Origin: ORIGIN, Authorization: "Bearer t" }), setup({ verify: { kind: "unavailable" } }).dependencies)],
    ["200", () => handleSampleImport(post({ Origin: ORIGIN, Authorization: "Bearer t" }), setup().dependencies)],
    ["400", () => handleSampleImport(post({ Origin: ORIGIN, Authorization: "Bearer t" }, "本文\n"), setup().dependencies)],
    ["413", () => handleSampleImport(post({ Origin: ORIGIN, Authorization: "Bearer t" }, new Uint8Array(102_401)), setup().dependencies)],
    ["502", () => handleSampleImport(post({ Origin: ORIGIN, Authorization: "Bearer t" }), setup({ insert: { kind: "unknown" } }).dependencies)],
  ];

  it.each(scenarios)("%s の応答は no-store・JSON で、許可オリジンには読める許可ヘッダーを付ける", async (_name, run) => {
    const response = await run();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Content-Type")).toBe("application/json");
    expect(response.headers.get("Vary")).toBe("Origin");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
  });

  it("他オリジンのPOSTにも許可ヘッダーを付けない（本人確認は通常どおり行う）", async () => {
    const { calls, dependencies } = setup();
    const response = await handleSampleImport(
      post({ Origin: "https://other.example.test", Authorization: "Bearer t" }),
      dependencies,
    );
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(calls).toEqual([
      "verify:t",
      "access:t:user-1",
      `insert:t:${JSON.stringify(["テスト1", "テスト2"])}`,
    ]);
  });
});
