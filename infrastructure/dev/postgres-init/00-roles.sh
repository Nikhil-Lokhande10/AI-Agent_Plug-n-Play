#!/bin/sh
# Runs once, when the dev container initialises its data directory.
# Passwords come from the environment (dev defaults in .env.example), never from this file.
set -eu
psql -v ON_ERROR_STOP=1 -v pw="${WINGMAN_DEV_DB_PASSWORD:-devpass}" --username "$POSTGRES_USER" --dbname postgres <<'SQL'
CREATE ROLE wingman_core_owner LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'pw';
-- demo_owner owns the demo data; it is NOLOGIN and only used through SET ROLE while seeding (02 §1.3).
CREATE ROLE demo_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE ROLE wingman_reader LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'pw';
SQL
