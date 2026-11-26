-- Applied by `wingman demo seed` after RLS (02 §1.3).
REVOKE ALL ON DATABASE demo_ops FROM PUBLIC;
GRANT CONNECT ON DATABASE demo_ops TO wingman_reader;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA ops TO wingman_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA ops TO wingman_reader;
-- nothing else: no INSERT/UPDATE/DELETE/TRUNCATE, no CREATE, no membership in demo_owner
