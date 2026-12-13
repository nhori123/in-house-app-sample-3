import { handleSampleImport } from "./handler.ts";
import type { HandlerDependencies } from "./handler.ts";
import { createSupabaseAccess } from "./supabase-access.ts";
import type { SupabaseLikeClient } from "./supabase-access.ts";

// 環境変数を読む関数。本番では Deno.env.get、単体テストでは模擬を渡す。
export type ReadEnvironment = (name: string) => string | undefined;

// Supabaseクライアントを作る関数。本番では supabase-js の createClient、単体テストでは模擬を渡す。
export type CreateSupabaseClient = (
  url: string,
  publishableKey: string,
  options: {
    global: { headers: { Authorization: string } };
    auth: {
      persistSession: false;
      autoRefreshToken: false;
      detectSessionInUrl: false;
    };
  },
) => SupabaseLikeClient;

// SUPABASE_PUBLISHABLE_KEYS は、キー名をキーとするJSON辞書。'default' のキーを使う。
// 読めない場合に旧キーなどへ切り替えず、利用不可（undefined）として扱う。
export function readPublishableKey(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return undefined;
    }
    const key = (parsed as Record<string, unknown>)["default"];
    return typeof key === "string" && key.length > 0 ? key : undefined;
  } catch {
    return undefined;
  }
}

// 環境設定を読み、入口の判定へつなぐ。index.ts はこの関数を呼ぶだけにする。
export function handleWithEnvironment(
  request: Request,
  readEnvironment: ReadEnvironment,
  createSupabaseClient: CreateSupabaseClient,
): Promise<Response> {
  const supabaseUrl = readEnvironment("SUPABASE_URL");
  const publishableKey = readPublishableKey(
    readEnvironment("SUPABASE_PUBLISHABLE_KEYS"),
  );
  const allowedOrigin = readEnvironment("ALLOWED_ORIGIN");

  // Supabaseへ接続する設定が読めない場合は、利用者の本人確認ができないため、
  // 判定を通過させずに「利用不可（503）」を返す。
  let dependencies: HandlerDependencies;
  if (supabaseUrl === undefined || supabaseUrl === "" || publishableKey === undefined) {
    dependencies = {
      allowedOrigin,
      verifyUser: () => Promise.resolve({ kind: "unavailable" }),
      checkAccess: () => Promise.resolve({ kind: "unavailable" }),
      // 本人確認が通らないため呼ばれない。万一呼ばれても保存せず、成否不明として扱う。
      insertContents: () => Promise.resolve({ kind: "unknown" }),
    };
  } else {
    const access = createSupabaseAccess((token) =>
      createSupabaseClient(supabaseUrl, publishableKey, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      }),
    );
    dependencies = {
      allowedOrigin,
      verifyUser: access.verifyUser,
      checkAccess: access.checkAccess,
      insertContents: access.insertContents,
    };
  }

  return handleSampleImport(request, dependencies);
}
