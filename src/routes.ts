export const APP_ROUTES = {
  error: '/',
  login: '/login/',
  dashboard: '/dashboard/',
  sample: '/sample/',
  departments: '/departments/',
  userProfiles: '/user-profiles/',
  authLogin: '/auth/login',
  authCallback: '/auth/callback',
  authLogout: '/auth/logout',
} as const;

// Note: ここにないルートは、保護ページとして扱われるため、ログインしていないユーザーはアクセスできない。
export const PUBLIC_APP_ROUTES = [
  APP_ROUTES.error,
  APP_ROUTES.login,
  APP_ROUTES.authLogin,
  APP_ROUTES.authCallback,
] as const;

export const PUBLIC_ASSET_PATHS = [
  '/favicon.ico',
  '/favicon.svg',
  '/logo.webp',
  '/robots.txt',
] as const;

export const PUBLIC_ASSET_PREFIXES = ['/_astro/'] as const;
