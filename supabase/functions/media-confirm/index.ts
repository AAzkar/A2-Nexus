// Deno Edge Function entrypoint for POST /media-confirm.
//
// NOT executed or tested in this environment — same caveat as the sibling
// sync-events and media-upload-url functions. core.ts is the tested part
// (supabase/test/verify_media.cjs).

import postgres from "npm:postgres@3";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  confirmMediaUpload,
  MediaRequestError,
  type DbClient,
  type MediaConfirmRequest,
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

  let body: MediaConfirmRequest;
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

      return confirmMediaUpload(db, body);
    });

    return jsonResponse(result);
  } catch (err) {
    if (err instanceof MediaRequestError) {
      return jsonResponse(
        { reason: err.reason, detail: err.message },
        { status: REASON_STATUS[err.reason] ?? 400 },
      );
    }
    console.error("media-confirm failed:", err);
    return jsonResponse({ error: "internal_error" }, { status: 500 });
  } finally {
    await sql.end();
  }
});
