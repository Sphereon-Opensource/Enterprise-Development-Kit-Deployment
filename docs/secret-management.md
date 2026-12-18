# Secret management

Secrets are a first-class control-plane resource. They are not configuration
properties and are not selected through a deployment-wide backend switch.
Operators configure platform storage, publish isolated provider offerings, and
set tenant policy in the **Secrets** area of the admin console. Tenants can use
only the offerings and tenant-managed provider modes allowed by that policy.

The API returns opaque `secretId` handles. It never returns provider paths,
partitions, backend identifiers, environment-variable names, or plaintext.
Applications persist the handle, not a `${secret:...}` or `${env:...}`
expression.

## Deployment roots

The platform requires two deployment-owned roots before it starts:

1. An immutable, non-exportable cloud KMS key-encryption key (KEK), accessed
   only through the platform workload identity. The platform must have a
   dedicated identity; satellite service accounts cannot use the KEK.
2. The platform database owner credential for deployment-time migration, plus
   separate credentials for the secret-management admin and tenant-serving
   runtime pools.

The PostgreSQL roles have fixed names:

- `secret_management_admin` performs platform-admin DML after migration. It
  does not own the schema, cannot create objects, must not be a superuser, and
  must not have `BYPASSRLS`.
- `secret_management_tenant_serving` is subject to row-level security. It must
  not be a superuser and must not have `BYPASSRLS`.
- `secret_management_runtime` accesses the permit replay ledger.

The named `secret-management-migrator` route reuses the existing platform
database owner only during startup. It runs the greenfield legacy-state guard,
removes empty obsolete objects, applies SQLDelight migrations and hardening,
then grants the exact runtime privileges. HTTP request handling never uses that
route.

### Database credentials

Use independent PostgreSQL servers for the two role catalogs. Generate a
different password for every login in this table. Block network access from
tenant workloads to the platform server. The fixed names are used by EDK
grants and row-level policies.

| PostgreSQL role | Platform Secret key | Tenant Secret key |
| --- | --- | --- |
| `secret_management_admin` | `admin-password` | Create as `NOLOGIN` for the grant statements |
| `secret_management_tenant_serving` | `platform-serving-password` | `tenant-password` |
| `secret_management_runtime` | `platform-runtime-password` | `tenant-runtime-password` |

Helm reads the keys from `database.secretManagement.existingSecret`. Provision
each login with `CONNECT` to its database and `USAGE` on its schema. Use
`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`. Reserve
ownership and schema creation for provisioning.

For satellite data access, create a separate tenant login and store its
`runtime-username` and `runtime-password` in `database.tenant.runtimeSecret`.
The platform provisioner owns the tenant tables. Grant the runtime schema
usage, DML on workload tables, access to their sequences, and read-only access
to `_schema_version`. Leave protected secret tables to the dedicated pools.
Apply these grants whenever the provisioner creates a tenant schema or table.

The bundled Compose scripts in `compose/postgres-init` implement this on fresh
servers. Run `scripts/generate-compose-secrets.mjs` to fill the separate
passwords. The tenant script uses a PostgreSQL event trigger installed by the
bootstrap superuser. On a managed server without event triggers, apply the
equivalent grants as part of your provisioning process before workloads start.

## Storage tiers

- The bootstrap store contains only credentials that unlock platform storage
  and platform-wide offering provisioners. It is enveloped under the deployment
  KEK.
- The active platform store contains tenant-owned provider credentials and
  tenant-scoped capabilities.
- Each tenant's selected provider contains that tenant's application secrets.

A provider credential is never stored in the provider it unlocks.

Environment and Kubernetes-mounted sources are deployment-only and read-only.
They require an explicit startup manifest of managed opaque secret IDs. They
cannot be tenant offerings or writable defaults.

## Provider egress

Provider endpoints are HTTPS-only and resolve through the platform's central
egress policy. Loopback, link-local, metadata, and private destinations are
denied by default. DNS is re-resolved and the selected address is checked again
before credentials are released.

Private Vault and PrivateLink endpoints require a platform-owned hostname and
CIDR allowlist. For Compose, edit
`compose/config/secret-provider-private-endpoints.manifest`. For Helm, set
`secretManagement.egress.privateEndpointAllowlist`. Each entry uses a reviewed
hostname pattern with one or more exact CIDRs; both the hostname and the
resolved address must match. The allowlist is mounted only into the platform
workload and cannot be supplied through tenant APIs.

## Provider changes

Provider definitions are immutable after a revision becomes ready. Endpoint,
account, vault, mount, KMS binding, isolation, and credential changes create a
candidate revision. The platform performs credential staging, authenticated
write/read/delete connectivity probes, preflight, and a fenced migration before
changing an assignment.

Mutations use strong `ETag`/`If-Match` validators. Creates, rotations, and
migration starts also require an idempotency key. A missing validator returns
`428`; a stale validator returns `412`; policy or dependency conflicts return
`409`.

Blank credential fields retain their current value. Supplying a value rotates
it. Clearing an optional credential requires a separate explicit confirmation.
Plaintext is write-only and must not be placed in Helm values, ConfigMaps,
Docker Compose files, logs, or Postman environments.

## Greenfield migration

This schema does not dual-read or import legacy secret-provider configuration.
Startup aborts with an explicit reset diagnostic if legacy provider,
migration, or config-key state exists. The deployment owner performs this
check before any new schema change. Restore the pre-migration database snapshot
to run an older binary; otherwise reset the legacy state before starting this
release.
