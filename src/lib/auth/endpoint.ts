import { APP_ROUTES } from '../../routes.ts';

const AUTH_RESPONSE_HEADERS = {
  'Cache-Control': 'private, no-store',
  Expires: '0',
  Pragma: 'no-cache',
} as const;

export function applyAuthNoStore(response: Response): Response {
  const headers = new Headers(response.headers);

  Object.entries(AUTH_RESPONSE_HEADERS).forEach(([name, value]) => {
    headers.set(name, value);
  });

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function isSameOriginPost(request: Request): boolean {
  if (request.method !== 'POST') {
    return false;
  }

  const origin = request.headers.get('origin');
  return origin !== null && origin === new URL(request.url).origin;
}

export function createAuthRedirect(location: string): Response {
  return applyAuthNoStore(new Response(null, {
    status: 303,
    headers: {
      Location: location,
    },
  }));
}

export function createAuthRejection(): Response {
  return applyAuthNoStore(new Response(null, {
    status: 403,
  }));
}

// 利用停止の理由やDBエラーを含めず、ログアウトだけを提供する。
export function createAccessError(status: 403 | 503): Response {
  return applyAuthNoStore(new Response(`<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>エラー</title></head>
<body><main><p>エラーが発生しました。管理者にお問い合わせください。</p>
<form method="post" action="${APP_ROUTES.authLogout}"><button type="submit">ログアウト</button></form>
</main></body></html>`, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  }));
}
