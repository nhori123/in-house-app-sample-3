import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('astro:middleware', () => ({ defineMiddleware: (handler: unknown) => handler }));
vi.mock('../../../src/lib/supabase/server.ts', () => ({
  createSupabaseServerClient: vi.fn(),
}));

import { onRequest } from '../../../src/middleware.ts';
import { createSupabaseServerClient } from '../../../src/lib/supabase/server.ts';

const createClient = vi.mocked(createSupabaseServerClient);
const maybeSingle = vi.fn();
const eq = vi.fn(() => ({ maybeSingle }));
const select = vi.fn(() => ({ eq }));
const from = vi.fn(() => ({ select }));
const getClaims = vi.fn();
const next = vi.fn(async (_userId: App.Locals['userId']) => new Response('BUSINESS_HTML'));

async function request(path = '/sample/', method = 'GET') {
  const url = new URL(path, 'https://example.test');
  const locals: Pick<App.Locals, 'userId'> = {};
  const response = await onRequest(
    { url, request: new Request(url, { method }), locals } as never,
    () => next(locals.userId),
  );

  // Astroの型はvoidも許すが、このmiddlewareは必ずResponseを返す契約。
  // 実行時にも確認し、以降の検証ではResponseとして型を絞り込む。
  if (!(response instanceof Response)) {
    throw new Error('middlewareがResponseを返しませんでした。');
  }

  return { response, locals };
}

beforeEach(() => {
  vi.clearAllMocks();
  getClaims.mockResolvedValue({ data: { claims: { sub: 'test-user' } }, error: null });
  maybeSingle.mockResolvedValue({ data: { is_active: true }, error: null });
  createClient.mockReturnValue({
    supabase: { auth: { getClaims }, from },
    applyToResponse: (response: Response) => {
      response.headers.set('X-Test-Cookie-Handling', 'applied');
      return response;
    },
  } as never);
});

describe('業務HTML配信前の利用可否確認', () => {
  it('有効な本人の状態だけを読み、業務ページを描画する', async () => {
    const { response, locals } = await request();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('BUSINESS_HTML');
    expect(getClaims).toHaveBeenCalledOnce();
    expect(from).toHaveBeenCalledExactlyOnceWith('user_access');
    expect(select).toHaveBeenCalledWith('is_active');
    expect(eq).toHaveBeenCalledWith('user_id', 'test-user');
    expect(maybeSingle).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledExactlyOnceWith('test-user');
    expect(locals.userId).toBe('test-user');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('連続する要求ではそれぞれの本人IDを描画前に渡す', async () => {
    const first = await request();
    getClaims.mockResolvedValue({ data: { claims: { sub: 'another-test-user' } }, error: null });
    const second = await request();

    expect(first.response.status).toBe(200);
    expect(second.response.status).toBe(200);
    expect(eq.mock.calls).toEqual([
      ['user_id', 'test-user'],
      ['user_id', 'another-test-user'],
    ]);
    expect(next.mock.calls).toEqual([['test-user'], ['another-test-user']]);
    expect(first.locals.userId).toBe('test-user');
    expect(second.locals.userId).toBe('another-test-user');
  });

  it.each([{ is_active: false }, null])('無効・行なしでは業務処理を呼ばず403を返す: %j', async (data) => {
    maybeSingle.mockResolvedValue({ data, error: null });
    const { response, locals } = await request();
    expect(response.status).toBe(403);
    expect(next).not.toHaveBeenCalled();
    expect(locals.userId).toBeUndefined();
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('X-Test-Cookie-Handling')).toBe('applied');
    const html = await response.text();
    expect(html).toContain('エラーが発生しました。管理者にお問い合わせください。');
    expect(html).toContain('method="post" action="/auth/logout"');
    expect(html).not.toContain('BUSINESS_HTML');
    expect(html).not.toContain('<script');
  });

  it.each(['error', 'throw'])('照会失敗は詳細を漏らさず503: %s', async (mode) => {
    if (mode === 'throw') maybeSingle.mockRejectedValueOnce(new Error('PRIVATE_DB_ERROR'));
    else maybeSingle.mockResolvedValue({ data: null, error: { message: 'PRIVATE_DB_ERROR' } });
    const { response, locals } = await request();
    expect(response.status).toBe(503);
    expect(next).not.toHaveBeenCalled();
    expect(locals.userId).toBeUndefined();
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const html = await response.text();
    expect(html).toContain('管理者にお問い合わせください。');
    expect(html).not.toContain('PRIVATE_DB_ERROR');
    expect(html).not.toContain('BUSINESS_HTML');
  });

  it('未認証ではDB照会せず空本文303でログインへ移動する', async () => {
    getClaims.mockResolvedValue({ data: null, error: null });
    const { response, locals } = await request();
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/login/');
    expect(await response.text()).toBe('');
    expect(from).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(locals.userId).toBeUndefined();
  });

  it.each(['/auth/logout', '/auth/logout/'])('停止中でもログアウトの処理へ進める: %s', async (path) => {
    maybeSingle.mockResolvedValue({ data: null, error: null });
    const { locals } = await request(path, 'POST');
    expect(from).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(locals.userId).toBeUndefined();
  });

  it('認証済みloginは従来のDashboardへの一方向リダイレクトを維持する', async () => {
    const { response, locals } = await request('/login/');
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/dashboard/');
    expect(from).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(locals.userId).toBeUndefined();
  });

  it('未認証のログイン画面は本人IDを渡さず描画する', async () => {
    getClaims.mockResolvedValue({ data: null, error: null });
    const { response, locals } = await request('/login/');
    expect(response.status).toBe(200);
    expect(from).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(locals.userId).toBeUndefined();
  });

  it.each([
    ['GET', '/'],
    ['POST', '/auth/login'],
    ['GET', '/auth/callback'],
    ['GET', '/favicon.ico'],
    ['GET', '/_astro/test.js'],
  ])('公開経路は本人IDを渡さず処理する: %s %s', async (method, path) => {
    const { locals } = await request(path, method);
    expect(createClient).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(locals.userId).toBeUndefined();
  });
});
