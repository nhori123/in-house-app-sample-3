// ブラウザーからSupabase Data APIへ直接通信するためのクライアントを作成する。
// ログイン中の利用者のCookieセッションを使用し、利用者に許可された範囲でテーブルを操作する。
import { createBrowserClient } from '@supabase/ssr';
import {
  PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  PUBLIC_SUPABASE_URL,
} from 'astro:env/client';
import type { Database } from '../../types/database.types';

export function createSupabaseBrowserClient() {
  return createBrowserClient<Database>(
    PUBLIC_SUPABASE_URL,
    PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
}
