"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "../../../../lib/supabase/client";

export function StartAuditButton({
  siteId,
  activeTemplateVersionId,
}: {
  siteId: string;
  activeTemplateVersionId: string | null;
}) {
  const supabase = createClient();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    if (!activeTemplateVersionId) return;
    setBusy(true);
    setError(null);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Not signed in");

      const { data, error: insertError } = await supabase
        .from("audits")
        .insert({
          site_id: siteId,
          template_version_id: activeTemplateVersionId,
          conducted_by: user.id,
        })
        .select("id")
        .single();
      if (insertError) throw insertError;

      router.push(`/console/audits/${data.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
      setBusy(false);
    }
  }

  return (
    <div style={styles.wrap}>
      <button
        style={{
          ...styles.button,
          ...(activeTemplateVersionId ? {} : styles.buttonDisabled),
        }}
        onClick={handleClick}
        disabled={busy || !activeTemplateVersionId}
        title={
          activeTemplateVersionId ? undefined : "This site has no active audit template"
        }
      >
        {busy ? "Starting…" : "Start audit"}
      </button>
      {error && <p style={styles.error}>{error}</p>}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrap: { display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 },
  button: {
    minHeight: 44,
    padding: "0 16px",
    borderRadius: 8,
    background: "#1d4ed8",
    color: "white",
    border: "none",
    fontWeight: 600,
    fontSize: 14,
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  buttonDisabled: { background: "#9ca3af", cursor: "not-allowed" },
  error: { fontSize: 12, color: "#991b1b", maxWidth: 200, textAlign: "right" },
};
