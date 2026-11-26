-- Runs once, when the dev container initialises its data directory.
CREATE DATABASE wingman_core OWNER wingman_core_owner;
CREATE DATABASE demo_ops OWNER demo_owner;
-- Nobody else may connect to the core database (the reader must never reach it).
REVOKE ALL ON DATABASE wingman_core FROM PUBLIC;
GRANT CONNECT ON DATABASE wingman_core TO wingman_core_owner;
