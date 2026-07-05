"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

const STATUSES = ["open", "in_progress", "awaiting_verification", "closed"] as const;

export function CorrectiveActionsFilterBar({
  sites,
}: {
  sites: Array<{ id: string; name: string }>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function setParam(key: string, value: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(key, value);
    else params.delete(key);
    router.push(`${pathname}?${params.toString()}`);
  }

  return (
    <div style={styles.bar}>
      <select
        style={styles.select}
        value={searchParams.get("status") ?? ""}
        onChange={(e) => setParam("status", e.target.value)}
      >
        <option value="">All statuses</option>
        {STATUSES.map((s) => (
          <option key={s} value={s}>
            {s.replace("_", " ")}
          </option>
        ))}
      </select>

      <select
        style={styles.select}
        value={searchParams.get("site_id") ?? ""}
        onChange={(e) => setParam("site_id", e.target.value)}
      >
        <option value="">All sites</option>
        {sites.map((site) => (
          <option key={site.id} value={site.id}>
            {site.name}
          </option>
        ))}
      </select>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  bar: { display: "flex", gap: 8, marginBottom: 16 },
  select: {
    minHeight: 40,
    borderRadius: 8,
    border: "1px solid #ccc",
    padding: "0 10px",
    fontSize: 14,
  },
};
