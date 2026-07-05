import { notFound } from "next/navigation";
import { createClient } from "../../../../lib/supabase/server";
import { getCurrentProfile } from "../../../../lib/auth";
import { CorrectiveActionClient } from "./CorrectiveActionClient";

export default async function CorrectiveActionPage({
  params,
}: {
  params: Promise<{ actionId: string }>;
}) {
  const { actionId } = await params;
  const supabase = await createClient();

  const { data: action } = await supabase
    .from("corrective_actions")
    .select(
      "id, status, site_id, owner_id, due_date, root_cause, corrective_step, resolution_evidence_url, created_at, closed_at, sites(name), audits(submitted_at), audit_responses(result, audit_questions(text, points, fail_criteria))",
    )
    .eq("id", actionId)
    .maybeSingle();

  if (!action) notFound();

  const [{ data: notes }, { data: assignments }, viewer] = await Promise.all([
    supabase
      .from("corrective_action_notes")
      .select("id, body, internal, created_at, author_id, profiles(full_name)")
      .eq("corrective_action_id", actionId)
      .order("created_at", { ascending: true }),
    supabase
      .from("site_assignments")
      .select("user_id, profiles(full_name, role)")
      .eq("site_id", action.site_id),
    getCurrentProfile(),
  ]);

  if (!viewer) notFound();

  const site = action.sites as unknown as { name: string } | null;
  const audit = action.audits as unknown as { submitted_at: string } | null;
  const response = action.audit_responses as unknown as {
    result: string;
    audit_questions: { text: string; points: number; fail_criteria: string | null } | null;
  } | null;

  const assignableOwners = (assignments ?? [])
    .map((a) => ({
      userId: a.user_id,
      fullName: (a.profiles as unknown as { full_name: string; role: string } | null)?.full_name ?? "—",
    }))
    .filter((o) => o.userId);

  const formattedNotes = (notes ?? []).map((n) => ({
    id: n.id,
    body: n.body,
    internal: n.internal,
    createdAt: n.created_at,
    authorId: n.author_id,
    authorName: (n.profiles as unknown as { full_name: string } | null)?.full_name ?? "—",
  }));

  return (
    <CorrectiveActionClient
      action={{
        id: action.id,
        status: action.status,
        siteId: action.site_id,
        siteName: site?.name ?? "",
        ownerId: action.owner_id,
        dueDate: action.due_date,
        rootCause: action.root_cause,
        correctiveStep: action.corrective_step,
        resolutionEvidenceUrl: action.resolution_evidence_url,
        auditSubmittedAt: audit?.submitted_at ?? null,
        questionText: response?.audit_questions?.text ?? "",
        questionPoints: response?.audit_questions?.points ?? 0,
        failCriteria: response?.audit_questions?.fail_criteria ?? null,
      }}
      notes={formattedNotes}
      assignableOwners={assignableOwners}
      viewer={{ userId: viewer.userId, role: viewer.role }}
    />
  );
}
