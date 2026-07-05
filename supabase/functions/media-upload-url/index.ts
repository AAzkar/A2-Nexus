// Deno Edge Function entrypoint for POST /media-upload-url.
//
// NOT executed or tested in this environment — same caveat as
// supabase/functions/sync-events/index.ts: no Deno runtime available here.
// Treat as reviewed-but-unexecuted until smoke-tested against a real
// Supabase project. core.ts is the tested part
// (supabase/test/verify_media.cjs).
//
// Same RLS-session setup as sync-events/index.ts for the `shift_event_media`
// insert. The signed-upload-URL creation, however, goes through a
// supabase-js client carrying the caller's own JWT (not the raw Postgres
// connection) — Storage's signed-upload-URL endpoint is itself subject to
// the `evidence_insert` policy (supabase/migrations/004_shift_event_media.sql),
// so this function never touches the service role key.

import postgres from "npm:postgres@3";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  getOrCreateUploadSlot,
  MediaRequestError,
  type DbClient,
  type MediaUploadUrlRequest,
} from "./core.ts";
import { handleCorsPreflight, jsonResponse } from "../_shared/cors.ts";

const DB_URL = Deno.env.get("SUPABASE_DB_URL")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

const REASON_STATUS: Record<string, number> = {
  malformed_payload: 400,
  unknown_shift: 404,
  shift_not_owned: 403,
};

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

  let body: MediaUploadUrlRequest;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "invalid_json_body" }, { status: 400 });
  }

  const sql = postgres(DB_URL, { max: 1 });
  let storagePath: string;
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

      return getOrCreateUploadSlot(db, body);
    });
    storagePath = result.storage_path;
  } catch (err) {
    if (err instanceof MediaRequestError) {
      return jsonResponse(
        { reason: err.reason, detail: err.message },
        { status: REASON_STATUS[err.reason] ?? 400 },
      );
    }
    console.error("media-upload-url failed:", err);
    return jsonResponse({ error: "internal_error" }, { status: 500 });
  } finally {
    await sql.end();
  }

  // Subject to the evidence_insert storage policy for this caller's JWT —
  // never uses the service role key.
  const { data: signed, error: signError } = await authClient.storage
    .from("evidence")
    .createSignedUploadUrl(storagePath);

  if (signError || !signed) {
    console.error("createSignedUploadUrl failed:", signError);
    return jsonResponse({ error: "could_not_sign_upload" }, { status: 500 });
  }

  return jsonResponse({ path: signed.path, token: signed.token });
});
