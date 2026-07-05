-- LOCAL VALIDATION ONLY — see local_auth_shim.sql. Run AFTER the migrations,
-- once the tables it grants on actually exist. Broad table grants here
-- mirror Supabase's real setup, where privileges are wide open and RLS
-- policies (not GRANT/REVOKE) are the enforcement layer.

grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage on all sequences in schema public to authenticated;
