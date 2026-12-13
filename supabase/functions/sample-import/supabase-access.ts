import type { AccessResult, InsertResult, VerifyUserResult } from "./handler.ts";

// Supabaseクライアントのうち、このファイルが使う部分だけを表す型。
// 単体テストでは、通信しない模擬のクライアントを渡す。
// 本物のクエリ結果は Promise ではなく await できる PromiseLike のため、戻り値は PromiseLike と書く。
export type SupabaseLikeClient = {
  auth: {
    getClaims(jwt: string): PromiseLike<{
      data: { claims: { sub?: unknown } } | null;
      error: { name?: string } | null;
    }>;
  };
  from(table: string): {
    select(columns: string): {
      eq(
        column: string,
        value: string,
      ): {
        maybeSingle(): PromiseLike<{
          data: { is_active?: unknown } | null;
          error: unknown;
        }>;
      };
    };
    // 複数行を1回のINSERTで送り、追加された行を返させる。
    insert(rows: Array<{ content: string }>): {
      select(columns: string): PromiseLike<{
        data: unknown;
        error: unknown;
        status: number;
      }>;
    };
  };
};

// 利用者のトークンを付けたクライアントを作る関数。
export type CreateClientForToken = (token: string) => SupabaseLikeClient;

// 認証サービスへ接続できない、再試行可能な通信失敗を表すSDKのエラー名。
const RETRYABLE_AUTH_ERROR_NAME = "AuthRetryableFetchError";

export function createSupabaseAccess(createClientForToken: CreateClientForToken) {
  return {
    // 利用者のトークンの署名と期限を getClaims(token) で検証し、本人IDを取り出す。
    async verifyUser(token: string): Promise<VerifyUserResult> {
      try {
        const { data, error } = await createClientForToken(token).auth.getClaims(
          token,
        );
        if (error !== null) {
          return error.name === RETRYABLE_AUTH_ERROR_NAME
            ? { kind: "unavailable" }
            : { kind: "unauthenticated" };
        }
        const userId = data?.claims.sub;
        return typeof userId === "string" && userId.length > 0
          ? { kind: "verified", userId }
          : { kind: "unauthenticated" };
      } catch {
        // 例外の内容には接続情報等が含まれ得るため、保持・出力しない。
        return { kind: "unavailable" };
      }
    },

    // 本人のトークンで、本人の状態行（user_access）を読む。RLSは本人の権限で適用される。
    async checkAccess(token: string, userId: string): Promise<AccessResult> {
      try {
        const { data, error } = await createClientForToken(token)
          .from("user_access")
          .select("is_active")
          .eq("user_id", userId)
          .maybeSingle();
        if (error) {
          return { kind: "unavailable" };
        }
        // 行なし・RLSで不可視（null）・true以外は、明示的な有効ではないため拒否側に倒す。
        return data?.is_active === true
          ? { kind: "active" }
          : { kind: "inactive" };
      } catch {
        return { kind: "unavailable" };
      }
    },

    // 検証済みの内容を、本人のトークンで public.sample へ1回の複数行INSERTとして追加する。
    // 全件成功か全件失敗かはDB（1回の要求＝1トランザクション）が保証する。
    // ここでは結果が確定したか（保存された／されていない）と、不明かを区別し、再送はしない。
    async insertContents(
      token: string,
      contents: string[],
    ): Promise<InsertResult> {
      try {
        const { data, error, status } = await createClientForToken(token)
          .from("sample")
          .insert(contents.map((content) => ({ content })))
          .select("id");

        if (error) {
          // 401・403・その他の4xxは、DBが要求を拒否した応答で、保存されていないことが確定する。
          if (status === 401) {
            return { kind: "unauthenticated" };
          }
          if (status === 403) {
            return { kind: "forbidden" };
          }
          if (status >= 400 && status < 500) {
            return { kind: "rejected" };
          }
          // 通信途絶（status 0）・5xx等は、保存後に応答だけ失われた可能性があるため不明とする。
          return { kind: "unknown" };
        }

        // 成功応答でも、2xxで、追加行が送った件数と一致し、各行にIDがあることを確認する。
        const isConfirmed =
          status >= 200 &&
          status < 300 &&
          Array.isArray(data) &&
          data.length === contents.length &&
          data.every(
            (row) =>
              typeof row === "object" &&
              row !== null &&
              typeof (row as { id?: unknown }).id === "number",
          );
        return isConfirmed
          ? { kind: "inserted", count: contents.length }
          : { kind: "unknown" };
      } catch {
        // 例外の内容には接続情報等が含まれ得るため保持・出力しない。送信後の例外は成否不明とする。
        return { kind: "unknown" };
      }
    },
  };
}
