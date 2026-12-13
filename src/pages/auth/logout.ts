import type { APIRoute } from 'astro';
import {
  createAuthRedirect,
  createAuthRejection,
  isSameOriginPost,
} from '../../lib/auth/endpoint.ts';
import { createSupabaseServerClient } from '../../lib/supabase/server.ts';
import { APP_ROUTES } from '../../routes.ts';

export const POST: APIRoute = async (context) => {
  if (!isSameOriginPost(context.request)) {
    return createAuthRejection();
  }

  const { supabase, applyToResponse } =
    createSupabaseServerClient(context);
  const { error } = await supabase.auth.signOut({ scope: 'local' });

  if (error) {
    return applyToResponse(createAuthRedirect(APP_ROUTES.error));
  }

  return applyToResponse(createAuthRedirect(APP_ROUTES.login));
};
