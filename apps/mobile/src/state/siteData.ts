/**
 * Hardcoded stand-in for the downstream `cache_sites` / `cache_checklists`
 * mirrors described in docs/SYNC_PROTOCOL.md ("Device-side storage") — those
 * get populated by a periodic server refresh that doesn't exist yet. This
 * file goes away once that sync-down path is built.
 */

export interface Site {
  id: string;
  name: string;
  address: string;
}

export const SITES: Site[] = [
  { id: "site-1", name: "Riverside Office Tower", address: "12 Riverside Dr" },
  { id: "site-2", name: "Harbourview Retail Centre", address: "88 Harbour St" },
  { id: "site-3", name: "Northgate Business Park", address: "5 Northgate Rd" },
];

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
