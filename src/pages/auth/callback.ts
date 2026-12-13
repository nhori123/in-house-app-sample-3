import type { APIRoute } from 'astro';
import { APP_ROUTES } from '../../routes.ts';
import { createAuthRedirect } from '../../lib/auth/endpoint.ts';
import { createSupabaseServerClient } from '../../lib/supabase/server.ts';

export const GET: APIRoute = async (context) => {
  const requestUrl = new URL(context.request.url);
  const code = requestUrl.searchParams.get('code');

  if (requestUrl.searchParams.has('error') || !code) {
    return createAuthRedirect(APP_ROUTES.error);
  }

  const { supabase, applyToResponse } =
    createSupabaseServerClient(context);
  const { error } = await supabase.auth.exchangeCodeForSession(code);

  if (error) {
    return applyToResponse(createAuthRedirect(APP_ROUTES.error));
  }

  return applyToResponse(createAuthRedirect(APP_ROUTES.dashboard));
};
