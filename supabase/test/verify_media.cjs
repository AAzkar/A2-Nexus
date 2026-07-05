#!/usr/bin/env node
// Local verification harness for supabase/functions/media-upload-url/core.ts
// and supabase/functions/media-confirm/core.ts — NOT part of the deployed
// path. Same approach as verify_sync_events.cjs: applies migrations to a
// scratch local Postgres, then drives the core functions through
// role-scoped sessions so RLS is genuinely enforced.
//
// Caveat: this only covers the `shift_event_media` table/RLS half of
// migration 004 — storage.buckets/storage.objects don't exist on bare
// local Postgres (see that migration's guard), so the Storage bucket
// policies cannot be exercised here. That half needs a real Supabase
// project (see the plan's "Requires the real hosted project" section).
//
// core.ts files are loaded via native `import()` — Node 24 strips TS types
// from plain .ts files with no build step required.

const { Client, Pool } = require("pg");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");

const PG_HOST = process.env.PG_HOST || "/tmp/a2nexus-pg-sock";
const PG_PORT = Number(process.env.PG_PORT || 5544);
const DB_NAME = "a2nexus_verify_media";

const results = [];
function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} - ${name}${detail ? " :: " + detail : ""}`);
}
function assertTrue(name, condition, detail) {
  record(name, !!condition, detail);
}

// Wraps a pg Pool connection as core.ts's DbClient interface, with the RLS
// session context (role + jwt claim) set up for one caller.
function dbClientFor(pool, sub) {
  let clientPromise = null;
  async function getClient() {
    if (!clientPromise) {
      clientPromise = (async () => {
        const client = await pool.connect();
        await client.query("BEGIN");
        await client.query("SET LOCAL ROLE authenticated");
        await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [sub]);
        return client;
      })();
    }
    return clientPromise;
  }
  return {
    async query(text, params = []) {
      const client = await getClient();
      return client.query(text, params);
    },
    async finish(commit) {
      if (!clientPromise) return;
      const client = await clientPromise;
      await client.query(commit ? "COMMIT" : "ROLLBACK");
      client.release();
    },
  };
}

async function main() {
  const { getOrCreateUploadSlot } = await import(
    path.join(__dirname, "..", "functions", "media-upload-url", "core.ts")
  );
  const { confirmMediaUpload } = await import(
    path.join(__dirname, "..", "functions", "media-confirm", "core.ts")
  );

  const admin = new Client({ host: PG_HOST, port: PG_PORT, user: "postgres", database: "postgres" });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
  await admin.query(`CREATE DATABASE ${DB_NAME}`);
  await admin.end();

  const setup = new Client({ host: PG_HOST, port: PG_PORT, user: "postgres", database: DB_NAME });
  await setup.connect();

  const migrationsDir = path.join(__dirname, "..", "migrations");
  const testDir = __dirname;
  const readSql = (dir, file) => fs.readFileSync(path.join(dir, file), "utf8");

  await setup.query(readSql(testDir, "local_auth_shim.sql"));
  for (const file of fs.readdirSync(migrationsDir).sort()) {
    console.log(`Applying migration ${file}...`);
    await setup.query(readSql(migrationsDir, file));
  }
  await setup.query(readSql(testDir, "local_auth_shim_post.sql"));

  const pgPool = new Pool({ host: PG_HOST, port: PG_PORT, user: "postgres", database: DB_NAME });

  // ---- Fixtures --------------------------------------------------------
  const ids = {
    org: crypto.randomUUID(),
    cleanerA: crypto.randomUUID(),
    cleanerB: crypto.randomUUID(),
  };
  for (const u of [ids.cleanerA, ids.cleanerB]) {
    await setup.query("INSERT INTO auth.users (id) VALUES ($1)", [u]);
  }
  await setup.query("INSERT INTO organizations (id, name) VALUES ($1, 'Org')", [ids.org]);
  await setup.query(
    `INSERT INTO profiles (user_id, role, full_name) VALUES ($1, 'cleaner', 'Cleaner A'), ($2, 'cleaner', 'Cleaner B')`,
    [ids.cleanerA, ids.cleanerB],
  );
  const site = (
    await setup.query(
      "INSERT INTO sites (organization_id, name, address) VALUES ($1, 'Site', 'x') RETURNING id",
      [ids.org],
    )
  ).rows[0].id;
  await setup.query("INSERT INTO site_assignments (site_id, user_id) VALUES ($1, $2)", [
    site,
    ids.cleanerA,
  ]);

  async function uploadUrlAs(sub, request) {
    const db = dbClientFor(pgPool, sub);
    try {
      const result = await getOrCreateUploadSlot(db, request);
      await db.finish(true);
      return { ok: true, result };
    } catch (err) {
      await db.finish(false);
      if (err && err.reason) return { ok: false, reason: err.reason, detail: err.message };
      throw err;
    }
  }

  async function confirmAs(sub, request) {
    const db = dbClientFor(pgPool, sub);
    try {
      const result = await confirmMediaUpload(db, request);
      await db.finish(true);
      return { ok: true, result };
    } catch (err) {
      await db.finish(false);
      if (err && err.reason) return { ok: false, reason: err.reason, detail: err.message };
      throw err;
    }
  }

  // Cleaner A clocks in directly via SQL (sync-events isn't under test here).
  const shiftId = crypto.randomUUID();
  const clockInAs = dbClientFor(pgPool, ids.cleanerA);
  await clockInAs.query(
    "insert into shifts (id, site_id, clock_in_at) values ($1, $2, now())",
    [shiftId, site],
  );
  await clockInAs.finish(true);

  // ---- Happy path: get an upload slot, then confirm it -------------------
  const mediaId = crypto.randomUUID();
  const happy = await uploadUrlAs(ids.cleanerA, {
    media_client_uuid: mediaId,
    shift_client_uuid: shiftId,
    task_id: "task-1",
    content_type: "image/jpeg",
  });
  assertTrue(
    "happy path: upload slot created",
    happy.ok && happy.result.storage_path === `${shiftId}/${mediaId}.jpg`,
    JSON.stringify(happy),
  );

  const row = (
    await setup.query("select status from shift_event_media where media_client_uuid = $1", [mediaId])
  ).rows[0];
  assertTrue("happy path: row starts pending_upload", row && row.status === "pending_upload");

  const confirmed = await confirmAs(ids.cleanerA, { media_client_uuid: mediaId, bytes: 12345 });
  assertTrue("happy path: confirm succeeds", confirmed.ok && confirmed.result.confirmed === true);

  const rowAfterConfirm = (
    await setup.query("select status, bytes from shift_event_media where media_client_uuid = $1", [mediaId])
  ).rows[0];
  assertTrue(
    "happy path: row flipped to uploaded with bytes recorded",
    rowAfterConfirm.status === "uploaded" && rowAfterConfirm.bytes === 12345,
    JSON.stringify(rowAfterConfirm),
  );

  // ---- Idempotent replay: same media_client_uuid returns same path -------
  const replay = await uploadUrlAs(ids.cleanerA, {
    media_client_uuid: mediaId,
    shift_client_uuid: shiftId,
    task_id: "task-1",
    content_type: "image/jpeg",
  });
  assertTrue(
    "replay: getOrCreateUploadSlot returns the same path, no error",
    replay.ok && replay.result.storage_path === happy.result.storage_path,
  );
  const countAfterReplay = (
    await setup.query("select count(*)::int as n from shift_event_media where media_client_uuid = $1", [mediaId])
  ).rows[0].n;
  assertTrue("replay: no duplicate row", countAfterReplay === 1, `got ${countAfterReplay}`);

  // ---- Double-confirm is a safe no-op ------------------------------------
  const doubleConfirm = await confirmAs(ids.cleanerA, { media_client_uuid: mediaId, bytes: 99 });
  assertTrue("double-confirm: still succeeds", doubleConfirm.ok && doubleConfirm.result.confirmed === true);
  const rowAfterDoubleConfirm = (
    await setup.query("select bytes from shift_event_media where media_client_uuid = $1", [mediaId])
  ).rows[0];
  assertTrue(
    "double-confirm: bytes from the first confirm are untouched (no-op, not overwritten)",
    rowAfterDoubleConfirm.bytes === 12345,
    JSON.stringify(rowAfterDoubleConfirm),
  );

  // ---- Unknown shift is rejected -----------------------------------------
  const unknownShift = await uploadUrlAs(ids.cleanerA, {
    media_client_uuid: crypto.randomUUID(),
    shift_client_uuid: crypto.randomUUID(), // never clocked in
    content_type: "image/jpeg",
  });
  assertTrue(
    "unknown shift is rejected with unknown_shift",
    !unknownShift.ok && unknownShift.reason === "unknown_shift",
    JSON.stringify(unknownShift),
  );

  // ---- Malformed payload (bad content_type) is rejected -------------------
  const malformed = await uploadUrlAs(ids.cleanerA, {
    media_client_uuid: crypto.randomUUID(),
    shift_client_uuid: shiftId,
    content_type: "application/pdf",
  });
  assertTrue(
    "unsupported content_type is rejected with malformed_payload",
    !malformed.ok && malformed.reason === "malformed_payload",
    JSON.stringify(malformed),
  );

  // ---- RLS negative test: cleaner B cannot get a slot on A's shift --------
  const foreignUpload = await uploadUrlAs(ids.cleanerB, {
    media_client_uuid: crypto.randomUUID(),
    shift_client_uuid: shiftId, // belongs to cleaner A
    content_type: "image/jpeg",
  });
  assertTrue(
    "cleaner B cannot get an upload slot on cleaner A's shift (looks like unknown_shift to B)",
    !foreignUpload.ok && foreignUpload.reason === "unknown_shift",
    JSON.stringify(foreignUpload),
  );

  // ---- RLS negative test: cleaner B cannot confirm/read A's media row -----
  const foreignConfirm = await confirmAs(ids.cleanerB, { media_client_uuid: mediaId });
  assertTrue(
    "cleaner B cannot confirm cleaner A's media row",
    !foreignConfirm.ok && foreignConfirm.reason === "unknown_shift",
    JSON.stringify(foreignConfirm),
  );

  await pgPool.end();
  await setup.end();

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length > 0) {
    console.log("\nFAILURES:");
    for (const f of failed) console.log(` - ${f.name}${f.detail ? " :: " + f.detail : ""}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Harness crashed:", err);
  process.exit(1);
});
