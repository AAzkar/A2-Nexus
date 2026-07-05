import { createClient } from "./supabase/server";

export type UserRole =
  | "super_admin"
  | "a2_management"
  | "finance"
  | "cleaner"
  | "client_user";

export interface CurrentProfile {
  userId: string;
  role: UserRole;
}

/**
 * Resolves the signed-in user's role for server-side route gating. Reads
 * under the caller's own session (no service role key) — `profiles_select`'s
 * RLS policy already allows `user_id = auth.uid()`
 * (supabase/migrations/001_initial_schema.sql), so this works for any
 * authenticated user checking their own profile.
 */
export async function getCurrentProfile(): Promise<CurrentProfile | null> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("user_id", user.id)
    .single();
  if (!profile) return null;

  return { userId: user.id, role: profile.role as UserRole };
}
