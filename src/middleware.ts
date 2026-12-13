import { defineMiddleware } from 'astro:middleware';
import {
  applyAuthNoStore,
  createAccessError,
  createAuthRedirect,
} from './lib/auth/endpoint.ts';
import { createSupabaseServerClient } from './lib/supabase/server.ts';
import {
  APP_ROUTES,
  PUBLIC_APP_ROUTES,
  PUBLIC_ASSET_PATHS,
  PUBLIC_ASSET_PREFIXES,
} from './routes.ts';

function normalizePathname(pathname: string): string {
  if (pathname === '/') {
    return pathname;
  }

  return pathname.replace(/\/+$/, '');
}

function isSameRoute(pathname: string, route: string): boolean {
  return normalizePathname(pathname) === normalizePathname(route);
}

function isPublicAppRoute(pathname: string): boolean {
  return PUBLIC_APP_ROUTES.some((route) =>
    isSameRoute(pathname, route),
  );
}

function isPublicAsset(pathname: string): boolean {
  return (
    PUBLIC_ASSET_PATHS.some((path) => pathname === path) ||
    PUBLIC_ASSET_PREFIXES.some((prefix) =>
      pathname.startsWith(prefix),
    )
  );
}

export const onRequest = defineMiddleware(async (context, next) => {
  const pathname = context.url.pathname;

  if (isPublicAsset(pathname)) {
    return next();
  }

  const isLoginRoute = isSameRoute(pathname, APP_ROUTES.login);

  if (isPublicAppRoute(pathname) && !isLoginRoute) {
    return next();
  }

  const { supabase, applyToResponse } =
    createSupabaseServerClient(context);
  const { data, error } = await supabase.auth.getClaims();
  const userId = data?.claims.sub;
  const isAuthenticated =
    error === null &&
    typeof userId === 'string' &&
    userId.length > 0;

  if (isLoginRoute) {
    if (isAuthenticated) {
      return applyToResponse(
        createAuthRedirect(APP_ROUTES.dashboard),
      );
    }

    return applyToResponse(await next());
  }

  if (!isAuthenticated) {
    return applyToResponse(createAuthRedirect(APP_ROUTES.login));
  }

  // 停止中・DB障害中でも、認証済み利用者の既存ログアウトを妨げない。
  if (!isSameRoute(pathname, APP_ROUTES.authLogout)) {
    try {
      const { data: access, error: accessError } = await supabase
        .from('user_access')
        .select('is_active')
        .eq('user_id', userId)
        .maybeSingle();

      if (accessError) {
        return applyToResponse(createAccessError(503));
      }

      // RLSで不可視の行もnullとなる。明示的なtrueの場合だけ描画する。
      if (access?.is_active !== true) {
        return applyToResponse(createAccessError(403));
      }
    } catch {
      // 例外の内容には接続情報等が含まれ得るため、表示・ログ出力しない。
      return applyToResponse(createAccessError(503));
    }

    context.locals.userId = userId;
  }

  const response = await next();
  return applyToResponse(applyAuthNoStore(response));
});
