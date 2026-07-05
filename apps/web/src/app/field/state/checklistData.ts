/**
 * Ported verbatim from apps/mobile/src/state/siteData.ts's CHECKLIST_TASKS.
 * Stays a hardcoded shared constant for v1 — a real per-site checklist data
 * model doesn't exist server-side yet (needs Console UI to author them,
 * Phase-2-adjacent). Sites, unlike checklists, are real (see field/page.tsx).
 */
export interface ChecklistTask {
  id: string;
  label: string;
}

export const CHECKLIST_TASKS: ChecklistTask[] = [
  { id: "task-vacuum", label: "Vacuum common areas" },
  { id: "task-bins", label: "Empty all bins" },
  { id: "task-restrooms", label: "Clean restrooms" },
  { id: "task-mop", label: "Mop hard floors" },
  { id: "task-restock", label: "Restock consumables" },
];
