// sample-import の入口の判定と、CSVの一括追加。
// 許可オリジン → メソッド → 本人確認 → 利用状態 → 本文の読込み → 全行検証 → 1回の追加 の順に進め、
// 1つでも通らなければそこで止めて保存しない。
// 通信相手（本人確認・利用状態の照会・追加）は引数で受け取り、このファイルは外部へ通信しない。

import { CSV_MAX_BODY_BYTES, readBodyWithLimit } from "./body-reader.ts";
import { validateCsvBytes } from "./csv-validation.ts";

export type VerifyUserResult =
  | { kind: "verified"; userId: string }
  // 認証情報がない、または署名・期限が不正。
  | { kind: "unauthenticated" }
  // 認証サービスへ接続できないなど、本人確認の成否を判定できない。
  | { kind: "unavailable" };

export type AccessResult =
  // 本人の状態行があり、is_active が明示的に true。
  | { kind: "active" }
  // 状態行がない、または true 以外。
  | { kind: "inactive" }
  // 状態を読めない障害。
  | { kind: "unavailable" };

export type InsertResult =
  // 全件を追加し、応答の件数が送った件数と一致した。
  | { kind: "inserted"; count: number }
  // DBが、追加時点の本人の権限を拒否した（保存されていないことが確定）。
  | { kind: "forbidden" }
  | { kind: "unauthenticated" }
  // DBがその他の理由で拒否した（保存されていないことが確定）。
  | { kind: "rejected" }
  // 通信途絶・DB側の障害・応答の件数や形の不一致。保存されたか確認できない。
  | { kind: "unknown" };

export type HandlerDependencies = {
  // 環境設定 ALLOWED_ORIGIN の値（未設定なら undefined）。
  allowedOrigin: string | undefined;
  verifyUser(token: string): Promise<VerifyUserResult>;
  checkAccess(token: string, userId: string): Promise<AccessResult>;
  // 検証済みの内容を、本人の権限で1回の複数行INSERTにより追加する。再送はしない。
  insertContents(token: string, contents: string[]): Promise<InsertResult>;
};

const ALLOWED_METHODS = "POST, OPTIONS";
const ALLOWED_HEADERS =
  "authorization, apikey, content-type, x-client-info, x-retry-count";

// 環境設定の値から、許可するオリジンを取り出す。
// https のオリジン1件の正規形（末尾スラッシュ・パス・空白・複数指定・ワイルドカードなし）で、
// localhost・ループバック・IPアドレスでないときだけ有効。それ以外は null（どのオリジンも許可しない）。
export function parseAllowedOrigin(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  if (url.protocol !== "https:" || url.origin !== raw) {
    return null;
  }

  const host = url.hostname;
  // URLの標準解析は '*' 等を含むホスト名も受け付けるため、通常のドメイン名の形だけに限定する。
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(host)) {
    return null;
  }

  const isLocalOrAddress =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.startsWith("[") ||
    /^\d+\.\d+\.\d+\.\d+$/.test(host);
  return isLocalOrAddress ? null : raw;
}

// Authorization: Bearer <token> から利用者のトークンを取り出す。形式が違えば null。
function readBearerToken(request: Request): string | null {
  const header = request.headers.get("Authorization");
  if (header === null) {
    return null;
  }
  const match = /^Bearer ([^\s]+)$/i.exec(header);
  return match === null ? null : match[1];
}

function buildHeaders(
  request: Request,
  allowedOrigin: string | null,
): Headers {
  const headers = new Headers({
    "Cache-Control": "no-store",
    Vary: "Origin",
  });
  // CORS は本人確認の代わりにならない。許可オリジンのブラウザーが応答を読めるようにするだけ。
  if (allowedOrigin !== null && request.headers.get("Origin") === allowedOrigin) {
    headers.set("Access-Control-Allow-Origin", allowedOrigin);
    headers.set("Access-Control-Allow-Methods", ALLOWED_METHODS);
    headers.set("Access-Control-Allow-Headers", ALLOWED_HEADERS);
  }
  return headers;
}

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  headers: Headers,
): Response {
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify(body), { status, headers });
}

function errorResponse(status: number, code: string, headers: Headers): Response {
  return jsonResponse(status, { error: code }, headers);
}

// 宣言された本文の大きさ（Content-Length）が上限を超えているか。数値でなければ判定しない。
function isDeclaredTooLarge(request: Request): boolean {
  const declared = request.headers.get("Content-Length");
  return (
    declared !== null &&
    /^\d+$/.test(declared) &&
    Number(declared) > CSV_MAX_BODY_BYTES
  );
}

export async function handleSampleImport(
  request: Request,
  dependencies: HandlerDependencies,
): Promise<Response> {
  const allowedOrigin = parseAllowedOrigin(dependencies.allowedOrigin);
  const headers = buildHeaders(request, allowedOrigin);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers });
  }

  if (request.method !== "POST") {
    headers.set("Allow", ALLOWED_METHODS);
    return errorResponse(405, "method-not-allowed", headers);
  }

  const token = readBearerToken(request);
  if (token === null) {
    return errorResponse(401, "unauthenticated", headers);
  }

  const verified = await dependencies.verifyUser(token);
  if (verified.kind === "unauthenticated") {
    return errorResponse(401, "unauthenticated", headers);
  }
  if (verified.kind === "unavailable") {
    return errorResponse(503, "service-unavailable", headers);
  }

  const access = await dependencies.checkAccess(token, verified.userId);
  if (access.kind === "unavailable") {
    return errorResponse(503, "service-unavailable", headers);
  }
  if (access.kind === "inactive") {
    return errorResponse(403, "forbidden", headers);
  }

  // ここまで通った利用者の本文だけを読む。宣言が上限超過なら読まず、読み始めても上限で打ち切る。
  if (isDeclaredTooLarge(request)) {
    return errorResponse(413, "too-large", headers);
  }
  const body = await readBodyWithLimit(request.body, CSV_MAX_BODY_BYTES);
  if (body.kind === "too-large") {
    return errorResponse(413, "too-large", headers);
  }

  // 全行を検証する。1件でも不備があれば、1件も保存しない。
  const validation = validateCsvBytes(body.bytes);
  if (validation.kind === "invalid-file") {
    return errorResponse(400, "invalid-file", headers);
  }
  if (validation.kind === "invalid-records") {
    return jsonResponse(
      400,
      { error: "invalid-records", recordNumbers: validation.recordNumbers },
      headers,
    );
  }

  // 検証を通った全行を、1回の追加で保存する。失敗しても自動で再送しない。
  const inserted = await dependencies.insertContents(token, validation.contents);
  switch (inserted.kind) {
    case "inserted":
      return jsonResponse(200, { insertedCount: inserted.count }, headers);
    case "forbidden":
      return errorResponse(403, "forbidden", headers);
    case "unauthenticated":
      return errorResponse(401, "unauthenticated", headers);
    case "rejected":
      return errorResponse(500, "save-failed", headers);
    case "unknown":
      return errorResponse(502, "result-unknown", headers);
  }
}
