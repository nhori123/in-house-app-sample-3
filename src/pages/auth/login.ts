import type { APIRoute } from 'astro';
import { APP_ROUTES } from '../../routes.ts';
import {
  createAuthRedirect,
  createAuthRejection,
  isSameOriginPost,
} from '../../lib/auth/endpoint.ts';
import { createSupabaseServerClient } from '../../lib/supabase/server.ts';

export const POST: APIRoute = async (context) => {
  if (!isSameOriginPost(context.request)) {
    return createAuthRejection();
  }

  const { supabase, applyToResponse } =
    createSupabaseServerClient(context);
  const redirectTo = new URL(
    APP_ROUTES.authCallback,
    context.request.url,
  ).toString();

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'azure',
    options: {
      scopes: 'email',
      redirectTo,
      skipBrowserRedirect: true,
    },
  });

  if (error || !data.url) {
    return applyToResponse(createAuthRedirect(APP_ROUTES.error));
  }

  return applyToResponse(createAuthRedirect(data.url));
};
