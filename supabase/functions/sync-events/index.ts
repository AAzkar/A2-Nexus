// Deno Edge Function entrypoint for POST /sync/events.
//
// NOT executed or tested in this environment — no Deno runtime or Supabase
// CLI was available to run `supabase functions serve`. Treat this file as
// reviewed-but-unexecuted until it's smoke-tested against a real Supabase
// project. It's deliberately thin: almost everything that matters lives in
// core.ts, which supabase/test/verify_sync_events.cjs exercises against a
// real local Postgres — that's what's actually proven to work.
//
// Connects directly to Postgres (not through the PostgREST client) so it
// can run the raw, transactional SQL core.ts needs, but reproduces exactly
// what PostgREST would do for RLS: verify the caller's JWT, then set
// `role = authenticated` and `request.jwt.claim.sub` for the session
// before running any query. RLS enforces ownership from there — this file
// does not re-check it.

import postgres from "npm:postgres@3";
import { createClient } from "npm:@supabase/supabase-js@2";
import { processSyncBatch, type SyncBatchRequest, type DbClient } from "./core.ts";
import { handleCorsPreflight, jsonResponse } from "../_shared/cors.ts";

const DB_URL = Deno.env.get("SUPABASE_DB_URL")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  if (req.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, { status: 405 });
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    return jsonResponse({ error: "missing_authorization_header" }, { status: 401 });
  }

  const authClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error: authError } = await authClient.auth.getUser();
  if (authError || !userData.user) {
    return jsonResponse({ error: "invalid_or_expired_token" }, { status: 401 });
  }

  let body: SyncBatchRequest;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "invalid_json_body" }, { status: 400 });
  }

  const sql = postgres(DB_URL, { max: 1 });
  try {
    const result = await sql.begin(async (tx) => {
      await tx`SET LOCAL ROLE authenticated`;
      await tx`SELECT set_config('request.jwt.claim.sub', ${userData.user.id}, true)`;

      const db: DbClient = {
        query: async (text, params = []) => {
          const rows = await tx.unsafe(text, params as never[]);
          return { rows: rows as unknown as Record<string, unknown>[] };
        },
      };

      return processSyncBatch(db, body);
    });

    return jsonResponse(result);
  } catch (err) {
    console.error("sync-events failed:", err);
    return jsonResponse({ error: "internal_error" }, { status: 500 });
  } finally {
    await sql.end();
  }
});
