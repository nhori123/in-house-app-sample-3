// Supabase Edge Function「sample-import」の入口。判定の本体は app.ts・handler.ts にあり、
// ここでは環境変数とSupabase SDKを渡すだけにする（単体テストの対象外のため、処理を書かない）。
import { createClient } from "@supabase/supabase-js";
import { handleWithEnvironment } from "./app.ts";
import type { SupabaseLikeClient } from "./supabase-access.ts";

// Denoの実行環境が提供する、このファイルで使う部分だけの型宣言。
// Node向けの型検査（エディタ）で「Deno が見つからない」とならないようにするためのもので、実行時の動作は変えない。
declare const Deno: {
  serve(handler: (request: Request) => Response | Promise<Response>): unknown;
  env: { get(name: string): string | undefined };
};

Deno.serve((request) =>
  handleWithEnvironment(
    request,
    (name) => Deno.env.get(name),
    (url, publishableKey, options) => {
      const client = createClient(url, publishableKey, options);
      // SDKのクライアント型は非常に深く、SupabaseLikeClient と照合するとエディタの型検査が
      // 深さの上限に達する（TS2589）。使う操作は supabase-access.ts が限定し、単体テストで
      // 確認しているため、SDK境界のここだけ型の照合を省く。
      return client as unknown as SupabaseLikeClient;
    },
  )
);
