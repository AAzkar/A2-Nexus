#!/usr/bin/env node
// Local verification harness for supabase/functions/sync-events/core.ts —
// NOT part of the deployed path. Applies the migrations to a scratch local
// Postgres (same approach as verify.cjs), then drives processSyncBatch()
// through role-scoped sessions (SET LOCAL ROLE authenticated + the jwt
// claim GUC) so RLS is genuinely enforced, exactly as it would be for a
// real /sync/events request.
//
// core.ts is loaded via a native `import()` — Node 24 strips TS types from
// plain .ts files with no build step required.

const { Client, Pool } = require("pg");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");

const PG_HOST = process.env.PG_HOST || "/tmp/a2nexus-pg-sock";
const PG_PORT = Number(process.env.PG_PORT || 5544);
const DB_NAME = "a2nexus_verify_sync";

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
  const { processSyncBatch } = await import(
    path.join(__dirname, "..", "functions", "sync-events", "core.ts")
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
  const siteAssigned = (
    await setup.query(
      "INSERT INTO sites (organization_id, name, address) VALUES ($1, 'Site Assigned', 'x') RETURNING id",
      [ids.org],
    )
  ).rows[0].id;
  const siteNotAssigned = (
    await setup.query(
      "INSERT INTO sites (organization_id, name, address) VALUES ($1, 'Site Not Assigned', 'x') RETURNING id",
      [ids.org],
    )
  ).rows[0].id;
  await setup.query("INSERT INTO site_assignments (site_id, user_id) VALUES ($1, $2)", [
    siteAssigned,
    ids.cleanerA,
  ]);

  async function runAs(sub, request) {
    const db = dbClientFor(pgPool, sub);
    try {
      const result = await processSyncBatch(db, request);
      await db.finish(true);
      return result;
    } catch (err) {
      await db.finish(false);
      throw err;
    }
  }

  // ---- Happy path: clock_in -> task_completed -> note_added -> clock_out
  const shiftId = crypto.randomUUID();
  const now = () => new Date().toISOString();
  const happyPathEvents = [
    {
      client_event_id: crypto.randomUUID(),
      shift_client_uuid: shiftId,
      event_type: "clock_in",
      payload: { site_id: siteAssigned },
      occurred_at: now(),
    },
    {
      client_event_id: crypto.randomUUID(),
      shift_client_uuid: shiftId,
      event_type: "task_completed",
      payload: { task_id: "task-1" },
      occurred_at: now(),
    },
    {
      client_event_id: crypto.randomUUID(),
      shift_client_uuid: shiftId,
      event_type: "note_added",
      payload: { text: "all good" },
      occurred_at: now(),
    },
    {
      client_event_id: crypto.randomUUID(),
      shift_client_uuid: shiftId,
      event_type: "clock_out",
      payload: { manual: false },
      occurred_at: now(),
    },
  ];

  const happyResult = await runAs(ids.cleanerA, { device_id: "device-1", events: happyPathEvents });
  assertTrue(
    "happy path: all 4 events accepted",
    happyResult.accepted.length === 4 && happyResult.rejected.length === 0,
    JSON.stringify(happyResult),
  );

  const shiftRow = (await setup.query("SELECT * FROM shifts WHERE id = $1", [shiftId])).rows[0];
  assertTrue("happy path: shifts row created with correct site and cleaner", !!shiftRow && shiftRow.site_id === siteAssigned && shiftRow.cleaner_id === ids.cleanerA);
  assertTrue("happy path: clock_out_at recorded", shiftRow.clock_out_at !== null);
  const eventRows = (await setup.query("SELECT * FROM shift_events WHERE shift_id = $1", [shiftId])).rows;
  assertTrue("happy path: all 4 events persisted to shift_events", eventRows.length === 4, `got ${eventRows.length}`);

  // Payload must round-trip as a real jsonb *object*, not a double-encoded
  // string — a regression here silently breaks every client-side fold of
  // shift_events (checklist/notes/photo counts all read `payload.<field>`
  // directly) without failing any row-count check above.
  const noteRow = eventRows.find((r) => r.event_type === "note_added");
  assertTrue(
    "happy path: payload round-trips as an object, not a JSON string",
    typeof noteRow.payload === "object" && noteRow.payload !== null,
    `typeof payload = ${typeof noteRow.payload}, value = ${JSON.stringify(noteRow.payload)}`,
  );
  assertTrue(
    "happy path: payload field is directly readable (payload.text), not double-encoded",
    noteRow.payload.text === "all good",
    JSON.stringify(noteRow.payload),
  );

  // ---- Idempotent replay: same batch again -> no duplicate rows ----------
  const replayResult = await runAs(ids.cleanerA, { device_id: "device-1", events: happyPathEvents });
  assertTrue(
    "replay: same batch is accepted again (idempotent), not rejected",
    replayResult.accepted.length === 4 && replayResult.rejected.length === 0,
  );
  const eventRowsAfterReplay = (await setup.query("SELECT * FROM shift_events WHERE shift_id = $1", [shiftId])).rows;
  assertTrue(
    "replay: no duplicate shift_events rows",
    eventRowsAfterReplay.length === 4,
    `got ${eventRowsAfterReplay.length}`,
  );
  const shiftCountAfterReplay = (await setup.query("SELECT COUNT(*) AS n FROM shifts WHERE id = $1", [shiftId])).rows[0].n;
  assertTrue("replay: no duplicate shifts row", Number(shiftCountAfterReplay) === 1);

  // ---- Malformed payload rejected before touching the DB -----------------
  const malformedResult = await runAs(ids.cleanerA, {
    device_id: "device-1",
    events: [
      {
        client_event_id: crypto.randomUUID(),
        shift_client_uuid: crypto.randomUUID(),
        event_type: "task_completed",
        payload: { wrong_field: "oops" },
        occurred_at: now(),
      },
    ],
  });
  assertTrue(
    "malformed payload is rejected with malformed_payload",
    malformedResult.rejected.length === 1 && malformedResult.rejected[0].reason === "malformed_payload",
    JSON.stringify(malformedResult),
  );

  // ---- Event referencing an unknown shift is rejected ---------------------
  const unknownShiftResult = await runAs(ids.cleanerA, {
    device_id: "device-1",
    events: [
      {
        client_event_id: crypto.randomUUID(),
        shift_client_uuid: crypto.randomUUID(), // never clocked in
        event_type: "task_completed",
        payload: { task_id: "task-1" },
        occurred_at: now(),
      },
    ],
  });
  assertTrue(
    "event for an unknown shift is rejected with unknown_shift",
    unknownShiftResult.rejected.length === 1 && unknownShiftResult.rejected[0].reason === "unknown_shift",
    JSON.stringify(unknownShiftResult),
  );

  // ---- clock_in at a site the cleaner isn't assigned to is rejected -------
  const wrongSiteResult = await runAs(ids.cleanerA, {
    device_id: "device-1",
    events: [
      {
        client_event_id: crypto.randomUUID(),
        shift_client_uuid: crypto.randomUUID(),
        event_type: "clock_in",
        payload: { site_id: siteNotAssigned },
        occurred_at: now(),
      },
    ],
  });
  assertTrue(
    "clock_in at an unassigned site is rejected with shift_not_owned",
    wrongSiteResult.rejected.length === 1 && wrongSiteResult.rejected[0].reason === "shift_not_owned",
    JSON.stringify(wrongSiteResult),
  );

  // ---- Another cleaner cannot write events onto cleaner A's shift ---------
  const foreignShiftResult = await runAs(ids.cleanerB, {
    device_id: "device-2",
    events: [
      {
        client_event_id: crypto.randomUUID(),
        shift_client_uuid: shiftId, // belongs to cleaner A
        event_type: "note_added",
        payload: { text: "trying to write on someone else's shift" },
        occurred_at: now(),
      },
    ],
  });
  assertTrue(
    "cleaner B cannot write onto cleaner A's shift (looks like unknown_shift to B)",
    foreignShiftResult.rejected.length === 1 && foreignShiftResult.rejected[0].reason === "unknown_shift",
    JSON.stringify(foreignShiftResult),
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
