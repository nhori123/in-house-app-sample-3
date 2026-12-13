import { describe, expect, it } from "vitest";

import {
  applyAuthNoStore,
  createAuthRedirect,
  createAuthRejection,
  isSameOriginPost,
} from "../../../src/lib/auth/endpoint.ts";

// 実環境へ接続せずOrigin判定を確認するため、予約済みの架空ドメインを使用する。
const APP_URL = "https://app.example.test/auth/login";
const APP_ORIGIN = "https://app.example.test";

// 認証関連の応答に共通して必要なキャッシュ禁止ヘッダーをまとめて確認する。
function expectAuthNoStore(response: Response): void {
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("Expires")).toBe("0");
  expect(response.headers.get("Pragma")).toBe("no-cache");
}

describe("isSameOriginPost", () => {
  it("allows a POST request from the same origin", () => {
    // 要求先とOriginが一致するPOSTリクエストを組み立てる。
    const request = new Request(APP_URL, {
      method: "POST",
      headers: { Origin: APP_ORIGIN },
    });

    // 正規のフォーム送信として許可されることを確認する。
    expect(isSameOriginPost(request)).toBe(true);
  });

  // HTTPメソッド、Originの有無、Originの一致を変えた拒否対象をまとめる。
  const rejectedRequests: Array<[string, Request]> = [
    ["a GET request", new Request(APP_URL, { headers: { Origin: APP_ORIGIN } })],
    ["a POST request without Origin", new Request(APP_URL, { method: "POST" })],
    [
      "a POST request from another origin",
      new Request(APP_URL, {
        method: "POST",
        headers: { Origin: "https://other.example.test" },
      }),
    ],
  ];

  // 各拒否対象が認証処理へ進まないことを同じ判定で確認する。
  it.each(rejectedRequests)("rejects %s", (_caseName, request) => {
    expect(isSameOriginPost(request)).toBe(false);
  });
});

describe("applyAuthNoStore", () => {
  it("preserves the response and applies the authentication cache policy", async () => {
    // 既存のステータス、本文、ヘッダーと、上書き前のキャッシュ設定を持つ応答を用意する。
    const response = applyAuthNoStore(new Response("response body", {
      status: 202,
      headers: {
        "Cache-Control": "public, max-age=3600",
        "X-Test": "preserved",
      },
    }));

    // 既存の応答内容を維持しながら、認証用のキャッシュ禁止設定だけが適用されることを確認する。
    expect(response.status).toBe(202);
    expect(response.headers.get("X-Test")).toBe("preserved");
    expect(await response.text()).toBe("response body");
    expectAuthNoStore(response);
  });
});

describe("createAuthRedirect", () => {
  it("returns an empty 303 response with Location and no-store headers", async () => {
    // 認証成功後を想定した固定パスへのリダイレクト応答を作成する。
    const response = createAuthRedirect("/dashboard/");

    // 303、遷移先、空の本文、キャッシュ禁止設定が揃うことを確認する。
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/dashboard/");
    expect(await response.text()).toBe("");
    expectAuthNoStore(response);
  });
});

describe("createAuthRejection", () => {
  it("returns an empty 403 response with no-store headers", async () => {
    // 同一Originではない要求等に返す拒否応答を作成する。
    const response = createAuthRejection();

    // 403、遷移先なし、空の本文、キャッシュ禁止設定が揃うことを確認する。
    expect(response.status).toBe(403);
    expect(response.headers.has("Location")).toBe(false);
    expect(await response.text()).toBe("");
    expectAuthNoStore(response);
  });
});
