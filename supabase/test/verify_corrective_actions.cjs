#!/usr/bin/env node
// Local verification harness — NOT part of the deployed migration path.
//
// Applies supabase/migrations/*.sql to a scratch local Postgres database
// (same pattern as verify.cjs/verify_media.cjs), then proves migration 005's
// invariants:
//   - transition_corrective_action() enforces the legal-transition table,
//     role gating, and the resolution-evidence requirement.
//   - The guard trigger makes it the *mechanically* only path — a direct
//     UPDATE of status/closed_at is rejected even for a2_management.
//   - TS canTransitionCorrectiveAction() (packages/shared) agrees with the
//     SQL function's actual accept/reject behavior across a role/transition
//     matrix (parity, same discipline as verify.cjs's scoring parity).
//
// Requires a local Postgres reachable via PG_HOST/PG_PORT (defaults below
// match the throwaway instance started for this session).

const { Client, Pool } = require("pg");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { canTransitionCorrectiveAction } = require("../../packages/shared/dist/index.js");

const PG_HOST = process.env.PG_HOST || "/tmp/a2nexus-pg-sock";
const PG_PORT = Number(process.env.PG_PORT || 5544);
const DB_NAME = "a2nexus_verify_ca";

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

  console.log("Applying local auth shim (pre)...");
  await setup.query(readSql(testDir, "local_auth_shim.sql"));
  for (const file of fs.readdirSync(migrationsDir).sort()) {
    console.log(`Applying migration ${file}...`);
    await setup.query(readSql(migrationsDir, file));
  }
  console.log("Applying local auth shim (post-grants)...");
  await setup.query(readSql(testDir, "local_auth_shim_post.sql"));

  const pgPool = new Pool({ host: PG_HOST, port: PG_PORT, user: "postgres", database: DB_NAME });

  // ---- Fixtures ---------------------------------------------------------
  const ids = {
    org: crypto.randomUUID(),
    superAdmin: crypto.randomUUID(),
    a2mgmt: crypto.randomUUID(),
    cleanerAssigned: crypto.randomUUID(),
    cleanerUnassigned: crypto.randomUUID(),
    clientUser: crypto.randomUUID(),
  };

  const userIds = [ids.superAdmin, ids.a2mgmt, ids.cleanerAssigned, ids.cleanerUnassigned, ids.clientUser];
  for (const u of userIds) {
    await setup.query("INSERT INTO auth.users (id) VALUES ($1)", [u]);
  }

  await setup.query("INSERT INTO organizations (id, name) VALUES ($1, 'Org A')", [ids.org]);
  await setup.query(
    `INSERT INTO profiles (user_id, role, full_name, organization_id) VALUES
       ($1, 'super_admin', 'Super Admin', NULL),
       ($2, 'a2_management', 'A2 Manager', NULL),
       ($3, 'cleaner', 'Cleaner Assigned', NULL),
       ($4, 'cleaner', 'Cleaner Unassigned', NULL),
       ($5, 'client_user', 'Client User', $6)`,
    [ids.superAdmin, ids.a2mgmt, ids.cleanerAssigned, ids.cleanerUnassigned, ids.clientUser, ids.org],
  );

  const site = (
    await setup.query(
      "INSERT INTO sites (organization_id, name, address) VALUES ($1, 'Site A', '1 A St') RETURNING id",
      [ids.org],
    )
  ).rows[0].id;
  await setup.query("INSERT INTO site_assignments (site_id, user_id) VALUES ($1, $2)", [
    site,
    ids.cleanerAssigned,
  ]);

  const templateVersion = (
    await setup.query("SELECT id FROM audit_template_versions WHERE status = 'active' LIMIT 1")
  ).rows[0];
  const questions = (
    await setup.query(
      `SELECT q.id FROM audit_questions q
       JOIN audit_areas a ON a.id = q.area_id
       WHERE a.template_version_id = $1
       ORDER BY q.id`,
      [templateVersion.id],
    )
  ).rows;

  // One corrective action per test case, each from its own finalized audit
  // with exactly one failing response — isolates each transition test from
  // the others' state.
  async function newOpenCorrectiveAction() {
    const auditId = (
      await setup.query(
        `INSERT INTO audits (site_id, template_version_id, conducted_by, passing_threshold)
         VALUES ($1, $2, $3, 80) RETURNING id`,
        [site, templateVersion.id, ids.a2mgmt],
      )
    ).rows[0].id;
    for (const [i, q] of questions.entries()) {
      await setup.query("INSERT INTO audit_responses (audit_id, question_id, result) VALUES ($1, $2, $3)", [
        auditId,
        q.id,
        i === 0 ? "fail" : "pass",
      ]);
    }
    await withSession(
      pgPool,
      { sub: ids.a2mgmt, role: "authenticated" },
      (c) => c.query("SELECT finalize_audit($1)", [auditId]),
      { commit: true },
    );
    return (
      await setup.query("SELECT id FROM corrective_actions WHERE audit_id = $1 LIMIT 1", [auditId])
    ).rows[0].id;
  }

  async function transition(sub, actionId, newStatus, evidenceUrl) {
    return withSession(
      pgPool,
      { sub, role: "authenticated" },
      (c) =>
        c.query("SELECT * FROM transition_corrective_action($1, $2, $3)", [
          actionId,
          newStatus,
          evidenceUrl ?? null,
        ]),
      { commit: true },
    );
  }

  // ---- open -> in_progress ------------------------------------------------
  {
    const caUnassignedCleaner = await newOpenCorrectiveAction();
    await assertThrows(
      "open->in_progress rejected for unrelated cleaner",
      () => transition(ids.cleanerUnassigned, caUnassignedCleaner, "in_progress"),
      /not authorized/,
    );

    const caAssignedCleaner = await newOpenCorrectiveAction();
    await transition(ids.cleanerAssigned, caAssignedCleaner, "in_progress");
    const row = (await setup.query("SELECT status FROM corrective_actions WHERE id = $1", [caAssignedCleaner])).rows[0];
    await assertTrue("open->in_progress accepted for assigned cleaner", row.status === "in_progress");

    const caMgmt = await newOpenCorrectiveAction();
    await transition(ids.a2mgmt, caMgmt, "in_progress");
    const row2 = (await setup.query("SELECT status FROM corrective_actions WHERE id = $1", [caMgmt])).rows[0];
    await assertTrue("open->in_progress accepted for management", row2.status === "in_progress");
  }

  // ---- in_progress -> awaiting_verification (evidence requirement) --------
  {
    const ca = await newOpenCorrectiveAction();
    await transition(ids.a2mgmt, ca, "in_progress");
    await assertThrows(
      "in_progress->awaiting_verification rejected without evidence (management)",
      () => transition(ids.a2mgmt, ca, "awaiting_verification"),
      /resolution evidence is required/,
    );

    const ca2 = await newOpenCorrectiveAction();
    await transition(ids.cleanerAssigned, ca2, "in_progress");
    await assertThrows(
      "in_progress->awaiting_verification rejected without evidence (cleaner)",
      () => transition(ids.cleanerAssigned, ca2, "awaiting_verification"),
      /resolution evidence is required/,
    );

    await transition(ids.cleanerAssigned, ca2, "awaiting_verification", "https://example.com/proof.jpg");
    const row = (await setup.query("SELECT status, resolution_evidence_url FROM corrective_actions WHERE id = $1", [ca2])).rows[0];
    await assertTrue(
      "in_progress->awaiting_verification accepted for cleaner with evidence",
      row.status === "awaiting_verification" && row.resolution_evidence_url === "https://example.com/proof.jpg",
    );
  }

  // ---- awaiting_verification -> closed / in_progress (management only) ---
  {
    async function toAwaitingVerification() {
      const ca = await newOpenCorrectiveAction();
      await transition(ids.a2mgmt, ca, "in_progress");
      await transition(ids.a2mgmt, ca, "awaiting_verification", "https://example.com/proof.jpg");
      return ca;
    }

    const ca1 = await toAwaitingVerification();
    await assertThrows(
      "awaiting_verification->closed rejected for assigned cleaner",
      () => transition(ids.cleanerAssigned, ca1, "closed"),
      /not authorized/,
    );
    await transition(ids.a2mgmt, ca1, "closed");
    const row1 = (await setup.query("SELECT status, closed_at FROM corrective_actions WHERE id = $1", [ca1])).rows[0];
    await assertTrue(
      "awaiting_verification->closed accepted for management, sets closed_at",
      row1.status === "closed" && row1.closed_at !== null,
    );

    const ca2 = await toAwaitingVerification();
    await assertThrows(
      "awaiting_verification->in_progress rejected for assigned cleaner",
      () => transition(ids.cleanerAssigned, ca2, "in_progress"),
      /not authorized/,
    );
    await transition(ids.a2mgmt, ca2, "in_progress");
    const row2 = (await setup.query("SELECT status FROM corrective_actions WHERE id = $1", [ca2])).rows[0];
    await assertTrue("awaiting_verification->in_progress (rejected verification) accepted for management", row2.status === "in_progress");
  }

  // ---- closed -> open (reopen, management only) ---------------------------
  {
    const ca = await newOpenCorrectiveAction();
    await transition(ids.a2mgmt, ca, "in_progress");
    await transition(ids.a2mgmt, ca, "awaiting_verification", "https://example.com/proof.jpg");
    await transition(ids.a2mgmt, ca, "closed");

    await assertThrows(
      "closed->open rejected for assigned cleaner",
      () => transition(ids.cleanerAssigned, ca, "open"),
      /not authorized/,
    );
    await transition(ids.a2mgmt, ca, "open");
    const row = (await setup.query("SELECT status, closed_at FROM corrective_actions WHERE id = $1", [ca])).rows[0];
    await assertTrue("closed->open accepted for management, clears closed_at", row.status === "open" && row.closed_at === null);
  }

  // ---- Illegal jumps, regardless of role ----------------------------------
  {
    const illegalJumps = [
      ["open", "closed"],
      ["open", "awaiting_verification"],
    ];
    for (const [from, to] of illegalJumps) {
      const ca = await newOpenCorrectiveAction();
      if (from === "in_progress") await transition(ids.a2mgmt, ca, "in_progress");
      await assertThrows(
        `illegal transition rejected: ${from} -> ${to}`,
        () => transition(ids.a2mgmt, ca, to),
        /illegal corrective action transition/,
      );
    }
  }

  // ---- Guard trigger: direct UPDATE bypass is rejected, even for a2_management
  {
    const ca = await newOpenCorrectiveAction();
    await withSession(pgPool, { sub: ids.a2mgmt, role: "authenticated" }, async (c) => {
      await assertThrows(
        "guard trigger rejects a direct UPDATE of status, even for a2_management",
        () => c.query("UPDATE corrective_actions SET status = 'closed' WHERE id = $1", [ca]),
        /may only change via transition_corrective_action/,
      );
    });
  }

  // ---- Parity: TS canTransitionCorrectiveAction() vs SQL RPC behavior -----
  {
    const matrix = [
      { from: "open", to: "in_progress", isManagement: false, isOwnerOrAssignedCleaner: true, hasResolutionEvidence: true },
      { from: "open", to: "in_progress", isManagement: false, isOwnerOrAssignedCleaner: false, hasResolutionEvidence: true },
      { from: "in_progress", to: "awaiting_verification", isManagement: true, isOwnerOrAssignedCleaner: false, hasResolutionEvidence: false },
      { from: "in_progress", to: "awaiting_verification", isManagement: true, isOwnerOrAssignedCleaner: false, hasResolutionEvidence: true },
      { from: "awaiting_verification", to: "closed", isManagement: false, isOwnerOrAssignedCleaner: true, hasResolutionEvidence: true },
      { from: "awaiting_verification", to: "closed", isManagement: true, isOwnerOrAssignedCleaner: false, hasResolutionEvidence: true },
    ];

    for (const [i, m] of matrix.entries()) {
      const ca = await newOpenCorrectiveAction();
      // Drive the CA to `m.from` first via management (always legal to set up fixtures).
      if (m.from !== "open") await transition(ids.a2mgmt, ca, "in_progress");
      if (m.from === "awaiting_verification") await transition(ids.a2mgmt, ca, "awaiting_verification", "https://example.com/proof.jpg");

      const actingUser = m.isManagement
        ? ids.a2mgmt
        : m.isOwnerOrAssignedCleaner
          ? ids.cleanerAssigned
          : ids.cleanerUnassigned;
      const evidenceArg = m.hasResolutionEvidence ? "https://example.com/proof.jpg" : null;

      let sqlAccepted = true;
      try {
        await transition(actingUser, ca, m.to, evidenceArg);
      } catch {
        sqlAccepted = false;
      }
      const tsAccepted = canTransitionCorrectiveAction(m);
      await assertTrue(
        `parity #${i} (${m.from}->${m.to}, mgmt=${m.isManagement}, owner=${m.isOwnerOrAssignedCleaner}, evidence=${m.hasResolutionEvidence})`,
        sqlAccepted === tsAccepted,
        `sql=${sqlAccepted} ts=${tsAccepted}`,
      );
    }
  }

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
