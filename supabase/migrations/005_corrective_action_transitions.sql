-- A2 Nexus — 005_corrective_action_transitions
--
-- Console Phase 2 needs a corrective-action lifecycle
-- (open -> in_progress -> awaiting_verification -> closed, plus two
-- management-only reopen paths) that CLAUDE.md already describes as living
-- in @a2nexus/shared ("CA transitions") — but no such logic existed anywhere
-- until now. This migration is the SQL half of that pair, mirroring
-- packages/shared/src/audit/caTransitions.ts exactly (same legal-transition
-- table, same evidence requirement, same role gating) — the same
-- TS-function/SQL-function-mirror discipline finalize_audit() and
-- computeAuditScore() already established.
--
-- Unlike finalize_audit()/activate_template_version(), which rely purely on
-- being the documented "only path" (corrective_actions_update /
-- audits_update RLS still permit a direct UPDATE that bypasses them), this
-- migration also adds a guard trigger that makes transition_corrective_action()
-- the *mechanically* only path for status/closed_at changes — a direct
-- UPDATE of those two columns is rejected even for a2_management/super_admin.
-- This is intentionally stricter than the existing precedent, at the user's
-- request.

-- ============================================================================
-- Guard trigger: corrective_actions.status/closed_at only via the RPC below
-- ============================================================================

create function guard_corrective_action_status_change() returns trigger
language plpgsql as $$
begin
  if (new.status is distinct from old.status or new.closed_at is distinct from old.closed_at)
     and coalesce(current_setting('a2nexus.ca_transition', true), '') <> 'true' then
    raise exception 'corrective_actions.status/closed_at may only change via transition_corrective_action()';
  end if;
  return new;
end;
$$;

create trigger corrective_actions_guard_status
  before update on corrective_actions
  for each row execute function guard_corrective_action_status_change();

-- ============================================================================
-- transition_corrective_action() — the only path to changing status/closed_at
-- ============================================================================

create function transition_corrective_action(
  p_action_id uuid,
  p_new_status corrective_action_status,
  p_resolution_evidence_url text default null
) returns corrective_actions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_action corrective_actions;
  v_role user_role;
  v_is_owner_or_assigned boolean;
  v_evidence text;
  v_legal boolean := false;
  v_management_only boolean := false;
begin
  select * into v_action
  from corrective_actions
  where id = p_action_id and deleted_at is null
  for update;

  if v_action is null then
    raise exception 'corrective action % not found', p_action_id;
  end if;

  v_role := auth_role();
  -- NULL-safe: v_action.owner_id is often NULL (unassigned), and
  -- `NULL = auth.uid()` evaluates to NULL rather than false, which would
  -- make the `or` below NULL too and silently skip the authorization check
  -- in the `if` further down (PL/pgSQL treats a NULL condition as false).
  v_is_owner_or_assigned :=
    (v_action.owner_id is not null and v_action.owner_id = auth.uid())
    or (v_role = 'cleaner' and is_assigned_to_site(v_action.site_id));
  v_evidence := coalesce(p_resolution_evidence_url, v_action.resolution_evidence_url);

  -- Legal-transition table (mirrors CORRECTIVE_ACTION_TRANSITIONS in
  -- packages/shared/src/audit/caTransitions.ts exactly).
  if v_action.status = 'open' and p_new_status = 'in_progress' then
    v_legal := true;
  elsif v_action.status = 'in_progress' and p_new_status = 'awaiting_verification' then
    v_legal := true;
    if v_evidence is null then
      raise exception 'resolution evidence is required to move to awaiting_verification';
    end if;
  elsif v_action.status = 'awaiting_verification' and p_new_status = 'closed' then
    v_legal := true;
    v_management_only := true;
  elsif v_action.status = 'awaiting_verification' and p_new_status = 'in_progress' then
    v_legal := true;
    v_management_only := true;
  elsif v_action.status = 'closed' and p_new_status = 'open' then
    v_legal := true;
    v_management_only := true;
  end if;

  if not v_legal then
    raise exception 'illegal corrective action transition: % -> %', v_action.status, p_new_status;
  end if;

  if v_management_only then
    if v_role not in ('a2_management', 'super_admin') then
      raise exception 'not authorized to transition corrective action % from % to %',
        p_action_id, v_action.status, p_new_status;
    end if;
  else
    if v_role not in ('a2_management', 'super_admin') and not v_is_owner_or_assigned then
      raise exception 'not authorized to transition corrective action % from % to %',
        p_action_id, v_action.status, p_new_status;
    end if;
  end if;

  perform set_config('a2nexus.ca_transition', 'true', true);

  update corrective_actions
    set status = p_new_status,
        resolution_evidence_url = v_evidence,
        closed_at = case
          when p_new_status = 'closed' then now()
          when p_new_status = 'open' then null
          else closed_at
        end
    where id = p_action_id
    returning * into v_action;

  return v_action;
end;
$$;
