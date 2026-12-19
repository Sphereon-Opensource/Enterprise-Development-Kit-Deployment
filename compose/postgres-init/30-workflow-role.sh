#!/usr/bin/env sh
# The platform provisions tenant schemas after this database becomes healthy.
# Apply grants in the provisioning transaction, including for newly added tenants.
set -eu

marker=${PGDATA:-/var/lib/postgresql/data}/.edk-workflow-role-ready
pg_isready --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}" >/dev/null 2>&1 || exit 1
[ -f "$marker" ] && exit 0
[ "${EDK_POSTGRES_SCOPE:-$POSTGRES_DB}" = tenant ] || { echo "Tenant PostgreSQL server required" >&2; exit 1; }

workflow_user=${EDK_WORKFLOW_DB_USERNAME:-}
if [ -n "$workflow_user" ]; then
  : "${EDK_WORKFLOW_DB_PASSWORD:?workflow password required}"
fi
runtime_user=${EDK_TENANT_RUNTIME_DB_USERNAME:-edk_tenant_runtime}
if [ "$workflow_user" = "$runtime_user" ]; then
  echo "Tenant and workflow accounts must be distinct" >&2
  exit 1
fi
for role in "$workflow_user" "$runtime_user"; do
  case "$role" in
    "$POSTGRES_USER"|"${DEPLOYMENT_OWNER_USERNAME:-$POSTGRES_USER}"|secret_management_*|oidfed|oidfed_runtime|pg_*)
      echo "Tenant workload account conflicts with a reserved account" >&2; exit 1 ;;
  esac
done

psql --set=ON_ERROR_STOP=1 \
  --set=workflow_user="$workflow_user" \
  --set=workflow_password="${EDK_WORKFLOW_DB_PASSWORD:-}" \
  --set=runtime_user="$runtime_user" \
  --set=runtime_password="${EDK_TENANT_RUNTIME_DB_PASSWORD:?tenant runtime password required}" \
  --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}" <<'SQL'
BEGIN;
SELECT pg_advisory_xact_lock(755624362, 20260417);
SELECT format('CREATE ROLE %I NOLOGIN', role_name)
FROM (VALUES (:'workflow_user'), (:'runtime_user')) AS roles(role_name)
WHERE role_name <> '' AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname = role_name)
\gexec
SELECT :'workflow_user' <> '' AS enable_workflow \gset
\if :enable_workflow
GRANT CONNECT ON DATABASE :"DBNAME" TO :"workflow_user";
GRANT USAGE ON SCHEMA public TO :"workflow_user";
ALTER ROLE :"workflow_user" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD :'workflow_password';
\endif
ALTER ROLE :"runtime_user" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD :'runtime_password';
GRANT CONNECT ON DATABASE :"DBNAME" TO :"runtime_user";
GRANT USAGE ON SCHEMA public TO :"runtime_user";

CREATE SCHEMA IF NOT EXISTS edk_provisioning;
REVOKE ALL ON SCHEMA edk_provisioning FROM PUBLIC;
SELECT pg_get_userbyid(datdba) AS db_owner FROM pg_database WHERE datname = current_database() \gset
GRANT USAGE ON SCHEMA edk_provisioning TO :"db_owner";
-- Tenant modules can create many tables concurrently. Grant schema usage once
-- when the owner creates the schema, not from each table's DDL transaction:
-- concurrent GRANTs on the same pg_namespace row can abort provisioning.
CREATE OR REPLACE FUNCTION edk_provisioning.grant_tenant_schema(schema_id oid)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  ns name;
  runtime_role name := current_setting('edk.runtime_role');
  workflow_role name := current_setting('edk.workflow_role');
BEGIN
  SELECT nspname INTO ns FROM pg_namespace
  WHERE oid = schema_id AND nspowner = current_user::regrole AND starts_with(nspname, 'tenant_');
  IF NOT FOUND THEN RETURN; END IF;
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', ns, runtime_role);
  IF workflow_role <> '' THEN
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', ns, workflow_role);
  END IF;
END $$;
ALTER FUNCTION edk_provisioning.grant_tenant_schema(oid) SET edk.runtime_role TO :'runtime_user';
ALTER FUNCTION edk_provisioning.grant_tenant_schema(oid) SET edk.workflow_role TO :'workflow_user';

CREATE OR REPLACE FUNCTION edk_provisioning.grant_table(table_id oid)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  ns name;
  tbl name;
  seq regclass;
  runtime_role name := current_setting('edk.runtime_role');
  workflow_role name := current_setting('edk.workflow_role');
  workflow_table boolean;
BEGIN
  SELECT n.nspname, c.relname INTO ns, tbl
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.oid = table_id AND c.relkind IN ('r', 'p') AND c.relowner = current_user::regrole
    AND (n.nspname = 'public' OR (starts_with(n.nspname, 'tenant_') AND n.nspowner = current_user::regrole));
  IF NOT FOUND THEN RETURN; END IF;

  -- SchemaManager's validation path needs the recorded version, never DDL or version writes.
  IF tbl = '_schema_version' THEN
    EXECUTE format('GRANT SELECT ON %I.%I TO %I', ns, tbl, runtime_role);
    IF workflow_role <> '' THEN
      EXECUTE format('GRANT SELECT ON %I.%I TO %I', ns, tbl, workflow_role);
    END IF;
    RETURN;
  END IF;
  -- EDK grants these exclusively through its dedicated secret-management pools.
  IF tbl ~ '^(secret_|platform_|tenant_secret_|global_tenant_secret_|tenant_provider_|system_credential_|kms_secret_)' THEN
    RETURN;
  END IF;

  workflow_table := workflow_role <> '' AND tbl IN (
    'workflow_definition', 'workflow_definition_tag', 'workflow_authoring_operation_receipt',
    'workflow_definition_family_lock', 'workflow_definition_participant',
    'registered_step_type', 'workflow_steptype_operation_receipt', 'registered_step_type_identity_lock',
    'lifecycle_execution', 'lifecycle_command_result', 'lifecycle_input_receipt',
    'command_execution_idempotency',
    'kv_entry', 'kv_versioned_stream', 'kv_version', 'kv_version_link',
    'kv_legacy_namespace_fence', 'kv_legacy_archive', 'kv_legacy_guard_installation',
    'event', 'event_stream_state', 'event_command_receipt',
    'event_transmission', 'event_delivery_receipt',
    'form_definition', 'form_step', 'form_session', 'form_session_event',
    'form_submission_binding', 'form_submission', 'form_submission_delivery',
    'form_owned_session', 'forms_credential_path_upgrade',
    'tenant_routing', 'tenant_domain', 'tenant_public_endpoint',
    'tenant_config_property', 'tenant_config_security_migration',
    'audit_event'
  );
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I.%I TO %I', ns, tbl, runtime_role);
  IF workflow_table THEN
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I.%I TO %I', ns, tbl, workflow_role);
  END IF;

  FOR seq IN SELECT d.objid::regclass FROM pg_depend d JOIN pg_class s ON s.oid = d.objid
    WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass
      AND d.refobjid = table_id AND d.deptype IN ('a','i') AND s.relkind = 'S'
  LOOP
    EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO %I', seq, runtime_role);
    IF workflow_table THEN
      EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %s TO %I', seq, workflow_role);
    END IF;
  END LOOP;
END $$;
ALTER FUNCTION edk_provisioning.grant_table(oid) SET edk.runtime_role TO :'runtime_user';
ALTER FUNCTION edk_provisioning.grant_table(oid) SET edk.workflow_role TO :'workflow_user';

CREATE OR REPLACE FUNCTION edk_provisioning.grant_created_tables()
RETURNS event_trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF current_user::regrole = (SELECT datdba FROM pg_database WHERE datname = current_database()) THEN
    IF TG_TAG = 'CREATE SCHEMA' THEN
      PERFORM edk_provisioning.grant_tenant_schema(objid)
        FROM pg_event_trigger_ddl_commands() WHERE classid = 'pg_namespace'::regclass;
    END IF;
    PERFORM edk_provisioning.grant_table(objid)
      FROM pg_event_trigger_ddl_commands() WHERE classid = 'pg_class'::regclass;
  END IF;
END $$;
DROP EVENT TRIGGER IF EXISTS edk_tenant_runtime_grants;
CREATE EVENT TRIGGER edk_tenant_runtime_grants ON ddl_command_end
  WHEN TAG IN ('CREATE SCHEMA', 'CREATE TABLE', 'CREATE TABLE AS', 'ALTER TABLE')
  EXECUTE FUNCTION edk_provisioning.grant_created_tables();

SET LOCAL ROLE :"db_owner";
SELECT edk_provisioning.grant_tenant_schema(oid) FROM pg_namespace
WHERE nspowner = current_user::regrole AND starts_with(nspname, 'tenant_');
SELECT edk_provisioning.grant_table(oid) FROM pg_class
WHERE relkind IN ('r', 'p') AND relowner = current_user::regrole;
COMMIT;
SQL

[ -f "$marker" ] || : > "$marker"
