// このファイルは、Workers上のAstro SSRで要求ごとにSupabaseクライアントを作成する。
// ブラウザーからData APIへ直接通信するクライアントではなく、サーバー側の認証とCookie更新に使用する。
import {
  createServerClient,
  parseCookieHeader,
  type CookieOptions,
} from '@supabase/ssr';
import {
  PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  PUBLIC_SUPABASE_URL,
} from 'astro:env/client';
import type {
  APIContext,
  AstroCookieSetOptions,
} from 'astro';

type SupabaseRequestContext = Pick<APIContext, 'cookies' | 'request'>;

function toAstroCookieOptions(
  options: CookieOptions,
): AstroCookieSetOptions {
  return {
    domain: options.domain,
    path: options.path,
    expires: options.expires,
    httpOnly: options.httpOnly,
    maxAge: options.maxAge,
    sameSite: options.sameSite,
    secure: options.secure,
    encode: options.encode,
    partitioned: options.partitioned,
  };
}

function mergeResponseHeaders(
  response: Response,
  headersToMerge: Headers,
): Response {
  let hasHeaders = false;
  headersToMerge.forEach(() => {
    hasHeaders = true;
  });

  if (!hasHeaders) {
    return response;
  }

  const headers = new Headers(response.headers);
  headersToMerge.forEach((value, name) => {
    headers.set(name, value);
  });

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function createSupabaseServerClient(
  context: SupabaseRequestContext,
) {
  const responseHeaders = new Headers();
  const isHttps = new URL(context.request.url).protocol === 'https:';

  const supabase = createServerClient(
    PUBLIC_SUPABASE_URL,
    PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookieOptions: {
        path: '/',
        sameSite: 'lax',
        secure: isHttps,
      },
      cookies: {
        getAll() {
          return parseCookieHeader(
            context.request.headers.get('cookie') ?? '',
          );
        },
        setAll(cookiesToSet, cacheHeaders) {
          cookiesToSet.forEach(({ name, value, options }) => {
            context.cookies.set(
              name,
              value,
              toAstroCookieOptions(options),
            );
          });

          Object.entries(cacheHeaders).forEach(([name, value]) => {
            responseHeaders.set(name, value);
          });
        },
      },
    },
  );

  return {
    supabase,
    applyToResponse(response: Response) {
      return mergeResponseHeaders(response, responseHeaders);
    },
  };
}
