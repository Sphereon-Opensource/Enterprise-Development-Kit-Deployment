#!/usr/bin/env sh
# EDK hardening SQL, RLS and the datasource config require these exact role names.
# The two PostgreSQL servers have independent role catalogs and passwords.
set -eu

marker=${PGDATA:-/var/lib/postgresql/data}/.edk-secret-management-roles-ready
pg_isready --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}" >/dev/null 2>&1 || exit 1
[ -f "$marker" ] && exit 0

scope=${EDK_POSTGRES_SCOPE:-$POSTGRES_DB}
case "$scope" in
  platform)
    admin_password=${SECRET_MANAGEMENT_ADMIN_DB_PASSWORD:?platform admin password required}
    serving_password=${SECRET_MANAGEMENT_PLATFORM_SERVING_DB_PASSWORD:?platform serving password required}
    runtime_password=${SECRET_MANAGEMENT_PLATFORM_RUNTIME_DB_PASSWORD:?platform runtime password required}
    ;;
  tenant)
    # The grants in SecretManagementPostgresHardening reference the admin role.
    # It is an inert grantee here. No platform password is present on this server.
    admin_password=''
    serving_password=${SECRET_MANAGEMENT_TENANT_DB_PASSWORD:?tenant serving password required}
    runtime_password=${SECRET_MANAGEMENT_TENANT_RUNTIME_DB_PASSWORD:?tenant runtime password required}
    ;;
  *) echo "Expected a dedicated platform or tenant PostgreSQL server" >&2; exit 1 ;;
esac

psql --set=ON_ERROR_STOP=1 \
  --set=scope="$scope" \
  --set=admin_password="$admin_password" \
  --set=serving_password="$serving_password" \
  --set=runtime_password="$runtime_password" \
  --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}" <<'SQL'
BEGIN;
SELECT pg_advisory_xact_lock(755624362, 20250802);
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_database WHERE datname IN ('platform','tenant') AND datname <> current_database()) THEN
    RAISE EXCEPTION 'platform and tenant must have independent PostgreSQL role catalogs';
  END IF;
END $$;
REVOKE CONNECT ON DATABASE :"DBNAME" FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SELECT format('CREATE ROLE %I NOLOGIN', role_name)
FROM (VALUES ('secret_management_admin'), ('secret_management_tenant_serving'),
             ('secret_management_runtime')) AS roles(role_name)
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = role_name)
\gexec

SELECT :'scope' = 'platform' AS platform_server \gset
\if :platform_server
ALTER ROLE secret_management_admin
  WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD :'admin_password';
GRANT CONNECT ON DATABASE :"DBNAME" TO secret_management_admin;
GRANT USAGE ON SCHEMA public TO secret_management_admin;
\else
ALTER ROLE secret_management_admin NOLOGIN PASSWORD NULL;
REVOKE CONNECT ON DATABASE :"DBNAME" FROM secret_management_admin;
\endif
ALTER ROLE secret_management_tenant_serving
  WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD :'serving_password';
ALTER ROLE secret_management_runtime
  WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD :'runtime_password';
ALTER ROLE secret_management_admin SET search_path TO public;
ALTER ROLE secret_management_tenant_serving SET search_path TO public;
ALTER ROLE secret_management_runtime SET search_path TO public;
GRANT CONNECT ON DATABASE :"DBNAME" TO secret_management_tenant_serving, secret_management_runtime;
GRANT USAGE ON SCHEMA public TO secret_management_tenant_serving, secret_management_runtime;
COMMIT;
SQL

[ -f "$marker" ] || : > "$marker"
