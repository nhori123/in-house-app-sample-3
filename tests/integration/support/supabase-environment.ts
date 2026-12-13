const SUPABASE_URL_ENV = "PUBLIC_SUPABASE_URL";
const SUPABASE_PUBLISHABLE_KEY_ENV = "PUBLIC_SUPABASE_PUBLISHABLE_KEY";

export type SupabaseIntegrationEnvironment = {
  supabaseUrl: URL;
  publishableKey: string;
};

function requireEnvironmentValue(name: string): string {
  const nodeGlobal = globalThis as typeof globalThis & {
    process?: { env?: Record<string, string | undefined> };
  };
  const value = nodeGlobal.process?.env?.[name]?.trim();

  if (!value) {
    throw new Error(
      `統合テストに必要な環境変数 ${name} が設定されていません。値は出力しません。`,
    );
  }

  return value;
}

function requireSupabaseUrl(value: string): URL {
  let supabaseUrl: URL;

  try {
    supabaseUrl = new URL(value);
  } catch {
    throw new Error(
      `${SUPABASE_URL_ENV} が有効なURLではありません。値は出力しません。`,
    );
  }

  if (
    supabaseUrl.protocol !== "https:" ||
    !supabaseUrl.hostname.endsWith(".supabase.co")
  ) {
    throw new Error(
      `${SUPABASE_URL_ENV} はSupabaseのHTTPSホストである必要があります。値は出力しません。`,
    );
  }

  return supabaseUrl;
}

function requirePublishableKey(value: string): string {
  if (!value.startsWith("sb_publishable_")) {
    throw new Error(
      `${SUPABASE_PUBLISHABLE_KEY_ENV} はPublishable keyである必要があります。値は出力しません。`,
    );
  }

  return value;
}

// 統合テスト共通の接続値を取得し、安全な公開可能値だけであることを通信前に確認する。
export function getSupabaseIntegrationEnvironment(): SupabaseIntegrationEnvironment {
  return {
    supabaseUrl: requireSupabaseUrl(
      requireEnvironmentValue(SUPABASE_URL_ENV),
    ),
    publishableKey: requirePublishableKey(
      requireEnvironmentValue(SUPABASE_PUBLISHABLE_KEY_ENV),
    ),
  };
}
