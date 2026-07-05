-- A2 Nexus — 002_seed_default_audit_template
--
-- Seeds the default 33-question / 100-point audit template (category
-- breakdown from the product brief: Restrooms 7q/22pts, Office Space
-- 7q/20pts, Kitchenette 8q/21pts, Lobby/Lift Entrance 3q/17pts, Meeting
-- Rooms 4q/12pts, Stationery/Break Area 4q/8pts).
--
-- The brief specified counts and point totals per area, not exact question
-- wording or per-question weights — those below are placeholder content
-- for a real commercial-cleaning audit, standing in until A2 supplies the
-- actual wording. Swap the `text`/`points` values in a follow-up migration
-- once real content exists; the structure (6 areas, 33 questions, 100
-- points) is what other invariants depend on.
--
-- This migration seeds and activates the template directly with plain SQL
-- rather than calling the activate_template_version() RPC: that function
-- authorizes via auth_role() (i.e. a real end-user session), which doesn't
-- exist during a migration run. The Σ=100 check is re-asserted here anyway
-- so this migration fails loudly if the seed data below is ever edited
-- into an inconsistent state.

do $$
declare
  v_template_id uuid;
  v_version_id uuid;
  v_area_id uuid;
  v_total numeric;
begin
  insert into audit_templates (name)
  values ('Standard A2 Audit')
  returning id into v_template_id;

  insert into audit_template_versions (template_id, version_number, status)
  values (v_template_id, 1, 'draft')
  returning id into v_version_id;

  -- Restrooms — 7 questions, 22 points
  insert into audit_areas (template_version_id, name, sort_order)
  values (v_version_id, 'Restrooms', 1)
  returning id into v_area_id;

  insert into audit_questions (area_id, text, points, sort_order) values
    (v_area_id, 'Floors clean, dry and free of debris', 4, 1),
    (v_area_id, 'Toilets and urinals clean and sanitised', 4, 2),
    (v_area_id, 'Sinks, taps and mirrors clean and streak-free', 3, 3),
    (v_area_id, 'Soap, paper towel and toilet paper dispensers stocked', 3, 4),
    (v_area_id, 'Bins emptied and liners replaced', 3, 5),
    (v_area_id, 'No malodour present', 3, 6),
    (v_area_id, 'Fixtures and fittings free of visible damage', 2, 7);

  -- Office Space — 7 questions, 20 points
  insert into audit_areas (template_version_id, name, sort_order)
  values (v_version_id, 'Office Space', 2)
  returning id into v_area_id;

  insert into audit_questions (area_id, text, points, sort_order) values
    (v_area_id, 'Desks and workstations clean and clear of debris', 3, 1),
    (v_area_id, 'Carpets and floors vacuumed or mopped', 3, 2),
    (v_area_id, 'Bins emptied and liners replaced', 3, 3),
    (v_area_id, 'Glass partitions and doors free of smudges', 3, 4),
    (v_area_id, 'Air vents and surfaces free of visible dust', 3, 5),
    (v_area_id, 'Light switches and door handles wiped down', 3, 6),
    (v_area_id, 'General tidiness and presentation acceptable', 2, 7);

  -- Kitchenette — 8 questions, 21 points
  insert into audit_areas (template_version_id, name, sort_order)
  values (v_version_id, 'Kitchenette', 3)
  returning id into v_area_id;

  insert into audit_questions (area_id, text, points, sort_order) values
    (v_area_id, 'Benchtops clean and sanitised', 3, 1),
    (v_area_id, 'Sink clean and free of standing water', 3, 2),
    (v_area_id, 'Microwave interior and exterior clean', 3, 3),
    (v_area_id, 'Fridge exterior clean and free of spills', 2, 4),
    (v_area_id, 'Floors clean, dry and free of debris', 3, 5),
    (v_area_id, 'Bins emptied and liners replaced', 3, 6),
    (v_area_id, 'Dishware and crockery stored, none left dirty', 2, 7),
    (v_area_id, 'Consumables (tea, coffee, condiments) tidily stocked', 2, 8);

  -- Lobby / Lift Entrance — 3 questions, 17 points
  insert into audit_areas (template_version_id, name, sort_order)
  values (v_version_id, 'Lobby / Lift Entrance', 4)
  returning id into v_area_id;

  insert into audit_questions (area_id, text, points, sort_order) values
    (v_area_id, 'Floors clean, polished and free of marks', 6, 1),
    (v_area_id, 'Glass doors and entrance free of smudges and fingerprints', 6, 2),
    (v_area_id, 'Mats clean and free of trip hazards', 5, 3);

  -- Meeting Rooms — 4 questions, 12 points
  insert into audit_areas (template_version_id, name, sort_order)
  values (v_version_id, 'Meeting Rooms', 5)
  returning id into v_area_id;

  insert into audit_questions (area_id, text, points, sort_order) values
    (v_area_id, 'Tables clean and free of marks', 3, 1),
    (v_area_id, 'Chairs clean and correctly arranged', 3, 2),
    (v_area_id, 'Whiteboards and screens clean and streak-free', 3, 3),
    (v_area_id, 'Bins emptied and room presentation-ready', 3, 4);

  -- Stationery / Break Area — 4 questions, 8 points
  insert into audit_areas (template_version_id, name, sort_order)
  values (v_version_id, 'Stationery / Break Area', 6)
  returning id into v_area_id;

  insert into audit_questions (area_id, text, points, sort_order) values
    (v_area_id, 'Stationery supplies tidily stocked', 2, 1),
    (v_area_id, 'Printer/copier area clean and clear of jams', 2, 2),
    (v_area_id, 'Break area surfaces wiped down', 2, 3),
    (v_area_id, 'General consumables restocked (napkins, cups)', 2, 4);

  select coalesce(sum(q.points), 0) into v_total
  from audit_questions q
  join audit_areas a on a.id = q.area_id
  where a.template_version_id = v_version_id;

  if v_total <> 100 then
    raise exception 'seed template totals % points, expected exactly 100', v_total;
  end if;

  update audit_template_versions
    set status = 'active', activated_at = now()
    where id = v_version_id;
end $$;
