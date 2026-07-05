#!/usr/bin/env node
// Local verification harness — NOT part of the deployed migration path.
//
// Applies supabase/migrations/*.sql to a scratch local Postgres database
// (stubbing just enough of Supabase's `auth` schema to do so — see
// local_auth_shim.sql), then proves the invariants CLAUDE.md calls out:
//   - RLS negative tests per role (org isolation, unassigned sites,
//     internal notes, draft audits).
//   - activate_template_version() enforces Σ points = 100.
//   - finalize_audit() is atomic, idempotent-guarded, and its score matches
//     computeAuditScore() in @a2nexus/shared exactly (scoring parity).
//   - activity_log is append-only.
//
// Requires a local Postgres reachable via PG_HOST/PG_PORT (defaults below
// match the throwaway instance started for this session).

const { Client, Pool } = require("pg");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { computeAuditScore } = require("../../packages/shared/dist/index.js");

const PG_HOST = process.env.PG_HOST || "/tmp/a2nexus-pg-sock";
const PG_PORT = Number(process.env.PG_PORT || 5544);
const DB_NAME = "a2nexus_verify";

const results = [];
function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"} - ${name}${detail ? " :: " + detail : ""}`);
}

async function assertTrue(name, condition, detail) {
  record(name, !!condition, detail);
}

async function assertThrows(name, fn, matchRegex) {
  try {
    await fn();
    record(name, false, "expected an exception, none thrown");
  } catch (err) {
    const msg = String(err.message || err);
    const ok = matchRegex ? matchRegex.test(msg) : true;
    record(name, ok, ok ? undefined : `wrong error: ${msg}`);
  }
}

// By default rolls back afterwards (safe for read-only RLS assertions).
// Pass `{ commit: true }` when impersonating a real actor performing a
// write (e.g. finalize_audit()) that later assertions depend on.
async function withSession(pool, { sub, role }, fn, { commit = false } = {}) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL ROLE ${role}`);
    if (sub) {
      await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [sub]);
    }
    const result = await fn(client);
    await client.query(commit ? "COMMIT" : "ROLLBACK");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  const admin = new Client({
    host: PG_HOST,
    port: PG_PORT,
    user: "postgres",
    database: "postgres",
  });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME}`);
  await admin.query(`CREATE DATABASE ${DB_NAME}`);
  await admin.end();

  const setup = new Client({ host: PG_HOST, port: PG_PORT, user: "postgres", database: DB_NAME });
  await setup.connect();

  const migrationsDir = path.join(__dirname, "..", "migrations");
  const testDir = __dirname;

  const readSql = (dir, file) => fs.readFileSync(path.join(dir, file), "utf8");

  console.log("Applying local auth shim (pre)...");
  await setup.query(readSql(testDir, "local_auth_shim.sql"));

  for (const file of fs.readdirSync(migrationsDir).sort()) {
    console.log(`Applying migration ${file}...`);
    await setup.query(readSql(migrationsDir, file));
  }

  console.log("Applying local auth shim (post-grants)...");
  await setup.query(readSql(testDir, "local_auth_shim_post.sql"));

  // A pool (not the single `setup` client) so `withSession` can open
  // independent connections for each role-scoped transaction.
  const pgPool = new Pool({ host: PG_HOST, port: PG_PORT, user: "postgres", database: DB_NAME });

  // ---- Fixtures ------------------------------------------------------
  const ids = {
    orgA: crypto.randomUUID(),
    orgB: crypto.randomUUID(),
    superAdmin: crypto.randomUUID(),
    a2mgmt: crypto.randomUUID(),
    cleanerAssigned: crypto.randomUUID(),
    cleanerUnassigned: crypto.randomUUID(),
    clientA: crypto.randomUUID(),
    clientB: crypto.randomUUID(),
    finance: crypto.randomUUID(),
  };

  const allUsers = [
    ids.superAdmin,
    ids.a2mgmt,
    ids.cleanerAssigned,
    ids.cleanerUnassigned,
    ids.clientA,
    ids.clientB,
    ids.finance,
  ];
  for (const u of allUsers) {
    await setup.query("INSERT INTO auth.users (id) VALUES ($1)", [u]);
  }

  await setup.query("INSERT INTO organizations (id, name) VALUES ($1, 'Org A'), ($2, 'Org B')", [
    ids.orgA,
    ids.orgB,
  ]);

  await setup.query(
    `INSERT INTO profiles (user_id, role, full_name, organization_id) VALUES
       ($1, 'super_admin', 'Super Admin', NULL),
       ($2, 'a2_management', 'A2 Manager', NULL),
       ($3, 'cleaner', 'Cleaner Assigned', NULL),
       ($4, 'cleaner', 'Cleaner Unassigned', NULL),
       ($5, 'client_user', 'Client A User', $7),
       ($6, 'client_user', 'Client B User', $8),
       ($9, 'finance', 'Finance User', NULL)`,
    [
      ids.superAdmin,
      ids.a2mgmt,
      ids.cleanerAssigned,
      ids.cleanerUnassigned,
      ids.clientA,
      ids.clientB,
      ids.orgA,
      ids.orgB,
      ids.finance,
    ],
  );

  const siteA = (
    await setup.query(
      "INSERT INTO sites (organization_id, name, address) VALUES ($1, 'Site A', '1 A St') RETURNING id",
      [ids.orgA],
    )
  ).rows[0].id;
  const siteB = (
    await setup.query(
      "INSERT INTO sites (organization_id, name, address) VALUES ($1, 'Site B', '1 B St') RETURNING id",
      [ids.orgB],
    )
  ).rows[0].id;

  await setup.query("INSERT INTO site_assignments (site_id, user_id) VALUES ($1, $2)", [
    siteA,
    ids.cleanerAssigned,
  ]);

  const templateVersion = (
    await setup.query(
      "SELECT id FROM audit_template_versions WHERE status = 'active' LIMIT 1",
    )
  ).rows[0];
  await assertTrue("seed: exactly one active template version exists", !!templateVersion);

  const questions = (
    await setup.query(
      `SELECT q.id, q.points FROM audit_questions q
       JOIN audit_areas a ON a.id = q.area_id
       WHERE a.template_version_id = $1
       ORDER BY q.id`,
      [templateVersion.id],
    )
  ).rows;
  await assertTrue("seed: 33 questions loaded", questions.length === 33, `got ${questions.length}`);

  const totalPoints = questions.reduce((s, q) => s + Number(q.points), 0);
  await assertTrue("seed: questions total exactly 100 points", Math.abs(totalPoints - 100) < 1e-9, `got ${totalPoints}`);

  // A DRAFT audit at site A — must be invisible to client_user/cleaner until finalized.
  const draftAudit = (
    await setup.query(
      `INSERT INTO audits (site_id, template_version_id, conducted_by, passing_threshold)
       VALUES ($1, $2, $3, 80) RETURNING id`,
      [siteA, templateVersion.id, ids.a2mgmt],
    )
  ).rows[0].id;

  // Response mix: first 3 fail, rest pass — deliberately NOT NA-heavy here;
  // separate NA/all-fail parity fixtures are exercised further down.
  const failIds = new Set(questions.slice(0, 3).map((q) => q.id));
  for (const q of questions) {
    await setup.query(
      "INSERT INTO audit_responses (audit_id, question_id, result) VALUES ($1, $2, $3)",
      [draftAudit, q.id, failIds.has(q.id) ? "fail" : "pass"],
    );
  }

  // A SUBMITTED audit at site B, finalized up front, for cross-org isolation checks.
  const auditB = (
    await setup.query(
      `INSERT INTO audits (site_id, template_version_id, conducted_by, passing_threshold)
       VALUES ($1, $2, $3, 80) RETURNING id`,
      [siteB, templateVersion.id, ids.a2mgmt],
    )
  ).rows[0].id;
  for (const q of questions) {
    await setup.query(
      "INSERT INTO audit_responses (audit_id, question_id, result) VALUES ($1, $2, 'pass')",
      [auditB, q.id],
    );
  }
  // finalize_audit() authorizes via auth.uid()/auth_role(), so it must be
  // called as the conducting user (or super_admin), not the raw setup
  // connection — impersonate a2mgmt (the conductor) and commit the result.
  await withSession(
    pgPool,
    { sub: ids.a2mgmt, role: "authenticated" },
    (c) => c.query("SELECT finalize_audit($1)", [auditB]),
    { commit: true },
  );

  // Corrective action notes: one internal, one client-visible, on a CA from
  // an already-finalized audit at site A (finalize the draft now).
  const finalizedA = await withSession(
    pgPool,
    { sub: ids.a2mgmt, role: "authenticated" },
    async (c) => (await c.query("SELECT * FROM finalize_audit($1)", [draftAudit])).rows[0],
    { commit: true },
  );
  const caAtSiteA = (
    await setup.query("SELECT id FROM corrective_actions WHERE audit_id = $1 LIMIT 1", [draftAudit])
  ).rows[0].id;
  await setup.query(
    "INSERT INTO corrective_action_notes (corrective_action_id, author_id, body, internal) VALUES ($1, $2, 'Internal root cause detail', true)",
    [caAtSiteA, ids.a2mgmt],
  );
  await setup.query(
    "INSERT INTO corrective_action_notes (corrective_action_id, author_id, body, internal) VALUES ($1, $2, 'Client-visible update', false)",
    [caAtSiteA, ids.a2mgmt],
  );

  // ---- RLS: organization / site isolation -----------------------------
  await withSession(pgPool, { sub: ids.clientA, role: "authenticated" }, async (c) => {
    const orgs = await c.query("SELECT id FROM organizations");
    await assertTrue("client_user sees only their own organization", orgs.rows.length === 1 && orgs.rows[0].id === ids.orgA);

    const sites = await c.query("SELECT id FROM sites");
    await assertTrue("client_user sees only their own org's sites", sites.rows.length === 1 && sites.rows[0].id === siteA);
  });

  await withSession(pgPool, { sub: ids.clientB, role: "authenticated" }, async (c) => {
    const sites = await c.query("SELECT id FROM sites");
    await assertTrue("client B sees only site B, not site A", sites.rows.length === 1 && sites.rows[0].id === siteB);
  });

  await withSession(pgPool, { sub: ids.cleanerAssigned, role: "authenticated" }, async (c) => {
    const sites = await c.query("SELECT id FROM sites");
    await assertTrue("assigned cleaner sees only their assigned site", sites.rows.length === 1 && sites.rows[0].id === siteA);
  });

  await withSession(pgPool, { sub: ids.cleanerUnassigned, role: "authenticated" }, async (c) => {
    const sites = await c.query("SELECT id FROM sites");
    await assertTrue("unassigned cleaner sees zero sites", sites.rows.length === 0, `got ${sites.rows.length}`);
  });

  // ---- RLS: draft audits invisible until finalized --------------------
  await withSession(pgPool, { sub: ids.clientA, role: "authenticated" }, async (c) => {
    const audits = await c.query("SELECT id, status FROM audits");
    await assertTrue(
      "client_user never sees a draft audit, only submitted",
      audits.rows.every((r) => r.status === "submitted"),
      JSON.stringify(audits.rows),
    );
  });

  // ---- RLS: internal corrective-action notes ---------------------------
  await withSession(pgPool, { sub: ids.clientA, role: "authenticated" }, async (c) => {
    const notes = await c.query("SELECT body, internal FROM corrective_action_notes");
    await assertTrue(
      "client_user never sees internal=true corrective action notes",
      notes.rows.every((n) => n.internal === false),
      JSON.stringify(notes.rows),
    );
    await assertTrue(
      "client_user does see the non-internal note",
      notes.rows.some((n) => n.body === "Client-visible update"),
    );
  });

  await withSession(pgPool, { sub: ids.superAdmin, role: "authenticated" }, async (c) => {
    const notes = await c.query("SELECT internal FROM corrective_action_notes");
    await assertTrue(
      "super_admin sees both internal and non-internal notes",
      notes.rows.some((n) => n.internal) && notes.rows.some((n) => !n.internal),
    );
  });

  // ---- RLS: finance has no policy-granted access to audits -------------
  await withSession(pgPool, { sub: ids.finance, role: "authenticated" }, async (c) => {
    const audits = await c.query("SELECT id FROM audits");
    await assertTrue("finance role sees zero audits (no policy grants it)", audits.rows.length === 0, `got ${audits.rows.length}`);
    const sites = await c.query("SELECT id FROM sites");
    await assertTrue("finance role does see sites (needed for billing)", sites.rows.length === 2);
  });

  // ---- RLS: activity_log restricted to super_admin ---------------------
  await withSession(pgPool, { sub: ids.a2mgmt, role: "authenticated" }, async (c) => {
    const log = await c.query("SELECT id FROM activity_log");
    await assertTrue("a2_management cannot read activity_log", log.rows.length === 0, `got ${log.rows.length}`);
  });
  await withSession(pgPool, { sub: ids.superAdmin, role: "authenticated" }, async (c) => {
    const log = await c.query("SELECT id FROM activity_log");
    await assertTrue("super_admin can read activity_log", log.rows.length > 0);
  });

  // ---- activity_log append-only -----------------------------------------
  await assertThrows(
    "activity_log rejects UPDATE",
    () => setup.query("UPDATE activity_log SET action = 'tampered' WHERE id = (SELECT id FROM activity_log LIMIT 1)"),
    /append-only/,
  );
  await assertThrows(
    "activity_log rejects DELETE",
    () => setup.query("DELETE FROM activity_log WHERE id = (SELECT id FROM activity_log LIMIT 1)"),
    /append-only/,
  );

  // ---- activate_template_version(): authorization + Σ=100 ---------------
  await withSession(pgPool, { sub: ids.a2mgmt, role: "authenticated" }, async (c) => {
    await assertThrows(
      "activate_template_version rejects non-super_admin",
      () => c.query("SELECT activate_template_version($1)", [templateVersion.id]),
      /only super_admin/,
    );
  });

  const badTemplate = (await setup.query("INSERT INTO audit_templates (name) VALUES ('Bad Template') RETURNING id")).rows[0].id;
  const badVersion = (
    await setup.query(
      "INSERT INTO audit_template_versions (template_id, version_number) VALUES ($1, 1) RETURNING id",
      [badTemplate],
    )
  ).rows[0].id;
  const badArea = (
    await setup.query("INSERT INTO audit_areas (template_version_id, name) VALUES ($1, 'Area') RETURNING id", [badVersion])
  ).rows[0].id;
  await setup.query("INSERT INTO audit_questions (area_id, text, points) VALUES ($1, 'Q1', 50)", [badArea]);
  // Total is only 50, not 100.

  await withSession(pgPool, { sub: ids.superAdmin, role: "authenticated" }, async (c) => {
    await assertThrows(
      "activate_template_version rejects a template that doesn't total 100",
      () => c.query("SELECT activate_template_version($1)", [badVersion]),
      /must equal exactly 100/,
    );
  });

  // ---- finalize_audit(): idempotency guard + authorization --------------
  await withSession(pgPool, { sub: ids.a2mgmt, role: "authenticated" }, async (c) => {
    await assertThrows(
      "finalize_audit rejects finalizing an already-submitted audit",
      () => c.query("SELECT finalize_audit($1)", [draftAudit]),
      /already finalized/,
    );
  });

  const unauthorizedAudit = (
    await setup.query(
      `INSERT INTO audits (site_id, template_version_id, conducted_by, passing_threshold)
       VALUES ($1, $2, $3, 80) RETURNING id`,
      [siteA, templateVersion.id, ids.a2mgmt],
    )
  ).rows[0].id;
  await withSession(pgPool, { sub: ids.cleanerAssigned, role: "authenticated" }, async (c) => {
    await assertThrows(
      "finalize_audit rejects a caller who isn't the conductor or super_admin",
      () => c.query("SELECT finalize_audit($1)", [unauthorizedAudit]),
      /not authorized/,
    );
  });

  // ---- Corrective actions created atomically for each fail ---------------
  const cas = await setup.query("SELECT id FROM corrective_actions WHERE audit_id = $1", [draftAudit]);
  await assertTrue(
    "finalize_audit creates exactly one corrective action per failed question",
    cas.rows.length === failIds.size,
    `expected ${failIds.size}, got ${cas.rows.length}`,
  );

  // ---- Scoring parity: TS computeAuditScore vs SQL finalize_audit --------
  async function parityCase(name, resultFor) {
    const auditId = (
      await setup.query(
        `INSERT INTO audits (site_id, template_version_id, conducted_by, passing_threshold)
         VALUES ($1, $2, $3, 80) RETURNING id`,
        [siteA, templateVersion.id, ids.a2mgmt],
      )
    ).rows[0].id;

    const responses = questions.map((q) => ({ question_id: q.id, result: resultFor(q) }));
    for (const r of responses) {
      await setup.query("INSERT INTO audit_responses (audit_id, question_id, result) VALUES ($1, $2, $3)", [
        auditId,
        r.question_id,
        r.result,
      ]);
    }

    const sqlResult = await withSession(
      pgPool,
      { sub: ids.a2mgmt, role: "authenticated" },
      async (c) => (await c.query("SELECT * FROM finalize_audit($1)", [auditId])).rows[0],
      { commit: true },
    );
    const tsQuestions = questions.map((q) => ({ id: q.id, points: Number(q.points) }));
    const tsResult = computeAuditScore(tsQuestions, responses, 80);

    await assertTrue(
      `scoring parity (${name}): score matches`,
      Number(sqlResult.score) === tsResult.score,
      `sql=${sqlResult.score} ts=${tsResult.score}`,
    );
    await assertTrue(
      `scoring parity (${name}): passed matches`,
      sqlResult.passed === tsResult.passed,
      `sql=${sqlResult.passed} ts=${tsResult.passed}`,
    );
  }

  await parityCase("all pass", () => "pass");
  await parityCase("all fail", () => "fail");
  await parityCase("all NA (vacuous pass)", () => "na");
  await parityCase("NA-heavy mix", (q, i) => {
    const idx = questions.indexOf(q);
    if (idx < 20) return "na";
    return idx % 2 === 0 ? "pass" : "fail";
  });
  await parityCase("mixed pass/fail, no NA", (q) => {
    const idx = questions.indexOf(q);
    return idx % 3 === 0 ? "fail" : "pass";
  });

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
