import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { getEnv } from "./env";

/**
 * Creates a Supabase client with the service role key, bypassing RLS.
 * Use for admin operations only.
 */
export function createServiceClient() {
  const env = getEnv();
  return createClient<Database>(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Creates a Supabase client that validates a user JWT token.
 * Used to authenticate requests via Bearer token.
 */
export function createUserClient(jwt: string) {
  const env = getEnv();
  return createClient<Database>(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
