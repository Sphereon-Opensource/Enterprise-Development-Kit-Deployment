# Configuration

This page covers the runtime inputs you set when deploying the enterprise
images from this deployment repository:
`nexus.sphereon.com/edk-docker/enterprise-platform`,
`nexus.sphereon.com/edk-docker/enterprise-tenant-kms`,
`nexus.sphereon.com/edk-docker/enterprise-did`,
`nexus.sphereon.com/edk-docker/enterprise-tenant-as`,
`nexus.sphereon.com/edk-docker/enterprise-issuer`,
`nexus.sphereon.com/edk-docker/enterprise-verifier`, and
`nexus.sphereon.com/edk-docker/admin-console`.

Each service reads an `application.yml` from its config mount and overlays
environment variables on top. The Helm chart in `helm/edk-enterprise` renders the
environment variables for you from `values.yaml`; the Docker Compose deployment
mounts the config templates under `compose/config/`. Both surfaces map to the
same underlying settings, so the table values below are the inputs you supply
once and apply through whichever surface you use.

The explicit WeBuild trust-domain command and its fail-closed operator inputs
are documented in [trust-domain-webuild.md](trust-domain-webuild.md). It is a
post-provision operation and is not an automatic Compose or Helm hook.

## Configuration mount and file layout

Configuration files are read from the config location the images set to
`/app/config`. The loader reads `application.yml` (and profile variants such as
`application-container.yml`). The platform service config template lives at
`compose/config/platform.application.yml` and shows the full shape of every
section described here. Use it as the reference for the YAML keys; the Helm
chart binds the same keys through environment variables.

The shipped config keeps REST on port `8080` with REST auth enabled for the
native service containers. The admin console listens on port `3000`. Platform
and tenant-KMS enable the inbound gRPC command receiver; DID, tenant-AS, issuer,
and verifier use routed outbound clients for their internal command hops. The
optional Helm wallet-unit and wallet-interaction workloads, disabled by default,
also receive gRPC when enabled. These are container/service ports only. The
customer-facing TLS connection terminates at the gateway or ingress front door,
which then routes internally by host and path.

```yaml
server:
  rest:
    port: 8080
    auth:
      enabled: true
transport:
  grpc:
    enabled: false
    port: 9090
```

Do not place database credentials, signing keys, or any other secret as a
literal value in a values file or config template. Supply secrets as references
(see [Secret management](secret-management.md)).

## The installation domain

`global.platformBaseDomain` is the base domain for the whole installation. It is
the domain you control in DNS and under which the platform and tenants are
published. Everything host-shaped derives from it.

![EDK base domain and subdomain model](assets/base-domain-model.svg)

For example, with `global.platformBaseDomain=example.com`:

| Host | Purpose |
| --- | --- |
| `platform.example.com` | Platform/operator host: setup, platform admin APIs, platform authorization server, and admin console. |
| `<tenant-slug>.example.com` | Tenant host: public protocol, resolver, and tenant-scoped authenticated API routes. For the default hosted issuer, the OID4VCI `credential_issuer` identifier is this tenant origin, for example `https://acme.example.com`. |
| Internal service DNS names | East-west calls between backing services. These names, ports, and probes are not customer URLs. Do not route internal gRPC or KMS command traffic through the public gateway. Operators manage typed KMS resources through tenant-scoped platform-config APIs. |

Tenant resolution is host-based. Tenants receive subdomains under the base
domain (`<slug>.<base-domain>`), and each service receives
`TENANT_RESOLUTION_PLATFORM_BASE_DOMAIN`. The platform config template binds the
same value as `tenant.resolution.platform.base-domain`. A gateway, ingress
controller, CDN, or load balancer must preserve the inbound public `Host` header;
rewriting it to a backend service name prevents tenant resolution from working.

The Helm default is `example.com`. Set it to the domain that resolves to
your public gateway or ingress. In Docker Compose, the matching input is
`EDK_PLATFORM_BASE_DOMAIN`.

### TLS coverage for the base domain

Terminate public TLS before traffic reaches the services. The recommended
certificate shape is one wildcard:

| Name on certificate | Why it is needed |
| --- | --- |
| `*.<base-domain>` | Covers the operator/platform host and every first-level tenant host, for example `platform.example.com` and `acme.example.com`. |

A wildcard certificate can be issued by any public CA, including Let's Encrypt.
For Kubernetes, use cert-manager with a DNS-01 issuer, or import an existing
wildcard certificate into a Kubernetes TLS Secret. HTTP-01 issuance is usually a
poor fit for tenant wildcards because the challenge cannot validate `*.<base-domain>`.
For Docker Compose, place the certificate and key where the Traefik gateway
expects them. See [TLS and gateway](tls-and-gateway.md) for the exact steps.

When the EDK base domain is itself a subdomain, such as `edk.example.com`, the
wildcard is `*.edk.example.com` and the DNS-01 challenge record is
`_acme-challenge.edk.example.com`. The DNS operator must be able to create or
delegate that challenge record in the authoritative DNS zone. This challenge
record is separate from traffic DNS such as `*.edk.example.com` pointing to the
gateway. For manual DNS-01, the normal setup is an explicit TXT record directly
at the challenge name. Remove only an explicit non-delegation CNAME at that same
challenge name; do not remove the traffic wildcard record.

A wildcard certificate for `*.example.com` does not cover the apex
`example.com` and does not cover nested names such as
`api.acme.example.com`. Keep tenant hosts one label below the base domain.

## Public hostnames

The recommended public model publishes one platform host and one tenant
wildcard, then routes by host and path. Customers do not call individual
workload containers or per-service host ports. In Docker Compose gateway mode,
the customer's only public hostname input is the base domain. The overlay
publishes the platform/operator origin as `https://platform.<base-domain>`, and
onboarding creates tenant public-endpoint bindings, normally all on
`https://<tenant-slug>.<base-domain>`. Direct container origins and internal
service DNS names are deployment mechanics, not the customer URL contract.

Public exposure is limited to host/path routes through the gateway: public
protocol metadata and interaction paths on the tenant host, the operator admin
console on the platform host, and selected operator/admin API routes that are
authenticated before use. Backing-service health/readiness probes are not
published customer routes. Administrative REST under `/api/.../v1` must sit
behind JWT auth or a service mesh. See
[TLS and gateway](tls-and-gateway.md) for the public/internal split and how the
single-port gateway routes by host and path.

## Platform-owned service configuration

The platform is the configuration authority for tenant and service-instance
business settings. During onboarding and administration, the platform stores
issuer, verifier, tenant-AS, public-endpoint, KMS, secret-provider, and related
settings in its control-plane configuration backend. Satellite workloads read
that materialized tenant/service slice from the platform over the internal
command route.

For bootstrap and discovery, the platform also exposes a small runtime
projection:

- satellite workloads use the internal `platform.bootstrap.get` command, or the
  protected `GET /api/platform/bootstrap/v1/consumer-config/{consumerId}` REST
  endpoint, before fetching detailed platform config slices. This internal
  bootstrap response may include Kubernetes or Docker service DNS names, ports,
  namespaces, and gRPC URLs;
- browser applications read
  `GET /api/platform/bootstrap/v1/runtime-config/{applicationId}` for
  browser-safe URLs, OAuth metadata, client id/scope, service audiences, and
  feature/capability hints. The REST response is an envelope with `metadata`
  for revision/cache diagnostics and `data.services` for service objects. Each
  service object owns its browser-facing `baseUrl`, optional token `audience`,
  and named `endpoints`.

Browser runtime config derives the platform public base URL from the incoming
request origin unless an explicit platform external base URL is configured.
Platform APIs remain on the platform origin, for example
`https://platform.<base-domain>/api/platform/admin/v1`. The browser projection
does not expose tenant-KMS as a public service; typed KMS resources are managed
through tenant-scoped platform-config APIs. DID resolves to a tenant origin such
as `https://<tenant>.<base-domain>/api/did/v1`, or is omitted until a tenant
selector/public base is known. Protocol metadata is the exception: OAuth/OIDC,
OID4VCI, OID4VP, DID, and other `.well-known` documents must keep advertising
the canonical public endpoint binding for the resolved tenant/service.

### Documentation site playground

Interactive Sphereon (or customer-hosted) documentation can connect to a
deployment, discover runtime-config, sign in, and run REST examples. That uses a
dedicated public OAuth client `docs-playground` with **required PKCE (S256)** and
**required PAR** (RFC 9126). No client secret is issued.

| Control | Compose / env | Helm |
| --- | --- | --- |
| Enable platform-wide | `docs.playground.enabled` / `EDK_DOCS_PLAYGROUND_ENABLED` | `docsPlayground.enabled` |
| Docs site origins | `docs.playground.origins` / `EDK_DOCS_SITE_ORIGINS` (comma-separated) | `docsPlayground.origins` |
| Client id | `docs.playground.client-id` (default `docs-playground`) | `docsPlayground.clientId` |
| Redirect URIs | One `{origin}/docs-env/callback` per origin | derived from origins |
| CORS | Origins are merged into `cors.origins` with the onboarding UI base | same when enabled |

When **enabled**, the platform AS registers the client and every **new tenant AS**
receives the same client at bootstrap. When tenant onboarding selects **sample
data**, the client is also provisioned for that tenant even if the platform-wide
flag is off (so sample-data seeds stay usable from interactive docs if desired).

Local compose defaults enable the client for lab origins
(`https://docs.sphereon.com`, `http://127.0.0.1:3000`, `http://localhost:3000`).
Production Helm defaults leave `docsPlayground.enabled: false`; turn it on only
for deployments that intentionally allow docs-origin OAuth and CORS.

This bootstrap projection is not a general configuration API. It must not carry
secrets, database settings, secret-provider coordinates, KMS credentials, or
business-authored artifact bodies. Service definitions and service settings stay
in platform config. Credential designs, issuer/verifier designs, DCQL query
bodies, render assets, and other operational artifacts stay in their dedicated
credential-design, issuer, verifier, and DCQL APIs, with platform config
referencing them by id/version where required.

Local `application.yml`, Helm values, and Docker Compose environment variables
remain part of the deployment, but they are bootstrap and override inputs. Use
them for process mechanics such as the platform endpoint, service identity,
tenant workload database connection, ports, probes, telemetry, trust mounts, and
emergency overrides. Do not treat satellite-local YAML as the normal place to
author tenant issuer/verifier/AS behavior.

The customer deployment defaults enforce this split:

```yaml
config:
  providers:
    platform-config-remote:
      enabled: true
    tenant-config-db:
      enabled: false
```

In Helm the same defaults are rendered as
`CONFIG_PROVIDERS_PLATFORM_CONFIG_REMOTE_ENABLED=true` and
`CONFIG_PROVIDERS_TENANT_CONFIG_DB_ENABLED=false` for every non-platform
service. The platform service still owns the control-plane configuration
repository; satellites do not connect to the platform database.

## Database

The deployment uses two PostgreSQL databases. This is a hard enterprise
boundary, not just a sizing recommendation:

- The **platform** (control-plane) database holds the tenant registry, routing and
  public-endpoint bindings, platform configuration, the platform tenant, and the
  platform authorization server. Only the platform service connects to it.
- The **tenant** (workload) database holds per-tenant runtime data. The default
  enterprise deployment uses one schema per tenant inside this tenant database.

Enterprise deployments must keep these as two separate logical databases. Do not
point `database.platform.*` and `database.tenant.*` at the same database name.
Do not emulate the split by putting platform tables and tenant schemas in one
database. Schemas are the tenant isolation mechanism inside the tenant workload
database only; they are not an acceptable boundary between platform state and
tenant workload state.
They may be hosted by the same managed PostgreSQL server or operator only when
the platform database and tenant database are separate databases with separate
credentials and network access can still be constrained by role.

For schema-per-tenant, runtime services select the tenant schema through their
tenant DB routing configuration and set `search_path` at request time. The
platform service is the sole schema-migration owner and therefore receives
owner-level routes to both logical databases. Satellite services receive only
runtime tenant-database access and validate the schema version before opening
their transports; they never issue DDL. The system platform tenant remains
control-plane state in the platform database, while customer workload state is
written only to the tenant database.

In Helm, set these under `database`:

| Key | Purpose |
| --- | --- |
| `database.enabled` | Render database configuration. Keep `true`. |
| `database.dialect` | Database dialect. Use `postgresql`. |
| `database.platform.host` | Control-plane PostgreSQL host. |
| `database.platform.port` | Control-plane PostgreSQL port (typically `5432`). |
| `database.platform.name` | Control-plane database name. |
| `database.platform.existingSecret` | Secret holding the control-plane database credentials. |
| `database.platform.usernameKey` / `passwordKey` | Keys in the platform Secret. |
| `database.tenant.host` | Tenant workload PostgreSQL host. |
| `database.tenant.port` | Tenant workload PostgreSQL port (typically `5432`). |
| `database.tenant.name` | Tenant workload database name. |
| `database.tenant.existingSecret` | Secret holding the tenant database credentials. |
| `database.tenant.usernameKey` / `passwordKey` | Keys in the tenant Secret. |
| `database.tenant.isolation` | Tenant isolation strategy. Keep `schema` for the enterprise deployment. |
| `database.tenant.schemaPattern` | Schema name template used when `isolation=schema`, for example `tenant_{id}`. |

The platform service binds its control-plane datasource to the platform database
only. The runtime services bind both app-scope and tenant-scope datasources to
the tenant database, so the platform database is reachable only by the platform
service and the tenant database is reachable only by tenant workload services.
The chart never renders a database password as a literal value; the username and
password are always read from the named Secret.
`examples/external-managed-postgres-values.yaml` shows managed Postgres hosts with
egress NetworkPolicies, and `examples/shared-postgres-values.yaml` shows in-cluster
Postgres with selector-based policies. In that example, "shared" means the chart
targets environment-owned in-cluster Postgres endpoints; it does not mean the
platform and tenant state share one database.

Under Docker Compose the default stack starts two local PostgreSQL services:
`platform-postgres` for the control plane and `tenant-postgres` for tenant
workload state. The service configuration reads:

- `EDK_PLATFORM_DB_NAME`, `EDK_PLATFORM_DB_USERNAME`,
  `EDK_PLATFORM_DB_PASSWORD`
- `EDK_TENANT_DB_NAME`, `EDK_TENANT_DB_USERNAME`, `EDK_TENANT_DB_PASSWORD`

Override the corresponding host/name/credential values only when you
intentionally replace the bundled evaluation databases with external PostgreSQL
databases. Keep the platform database and tenant database separate in every
enterprise deployment.

Operationally, treat the two database credentials as separate trust boundaries:
platform credentials must not be mounted into satellite workloads, and tenant
workload credentials must not grant access to the platform database. The platform
service must not receive or use the tenant workload database connection; tenant
schema or database lifecycle is handled by the workload data plane. Tenant
workloads obtain platform-owned configuration through the platform service
rather than by connecting to the platform database.

The issuer also configures `kv.stores.oid4vci.credential-request-identities`
with `backendId: database` and `scopeBinding: TENANT`. This small versioned KV
stream pins wallet-initiated, token-derived OID4VCI protocol sessions to the
first routed issuer instance. The database KV backend performs the optimistic
append atomically across replicas; a retry on another issuer instance is
rejected instead of silently re-attributing the session. Keep this store on the
tenant database and do not change its scope.

## Issuer trust and REST auth

Administrative REST endpoints require a valid operator or service bearer token.
Enable JWT verification and point it at the authorization server that issues
those tokens.

In Helm, set these under `auth`:

| Key | Purpose |
| --- | --- |
| `auth.enabled` | Enable REST auth in the application server. Keep `true` for production. |
| `auth.jwt.enabled` | Enable JWT bearer verification. |
| `auth.jwt.issuer` | Expected token issuer (`iss`). |
| `auth.jwt.jwksUri` | JWKS endpoint the service fetches verification keys from. |
| `auth.jwt.audience` | Expected token audience (`aud`). |

These render to `SPHEREON_APP_SERVER_REST_JWT_*` variables. For production set
`auth.enabled=true`, `auth.jwt.enabled=true`, and non-empty issuer, JWKS, and
audience values. `examples/service-jwt-auth-values.yaml` shows the full block
together with per-service `SPHEREON_APP_SERVER_REST_ADMIN_AUTH_REQUIRED=true`
overrides that force admin REST to require a bearer on every service.

A subset of paths is intentionally anonymous: first-run setup, the browser-safe
runtime bootstrap API (`/api/platform/bootstrap/v1`), the OAuth protocol
surface, discovery and JWKS, and the in-network command transport. The platform
config template lists them under
`server.rest.auth.anonymous-path-prefixes`. Everything else requires a bearer.

## Wallet login through your own Keycloak

The kit does not ship an identity provider. When wallet users must sign in
before a credential is issued, the tenant runs a second hosted authorization
server, the wallet proxy, that federates the login to an OpenID Connect
provider you operate. The examples use Keycloak; any provider with OpenID
Connect discovery and the authorization code flow works the same way.

Your Keycloak must be reachable from the EDK services over HTTPS at its issuer
URL, because the tenant authorization server reads its discovery document and
exchanges codes at its token endpoint. Keycloak itself needs no OID4VCI support.

In the realm you use, create:

| Item | Setting |
| --- | --- |
| Client | OpenID Connect, client authentication on (confidential), standard flow enabled. Other flows can stay off. |
| Valid redirect URI | `https://<tenant>.<baseDomain>/as/wallet-proxy/federation/callback`, where `wallet-proxy` is the wallet proxy's slug. |
| Client scopes | `openid`, `profile` and `email` available to the client. |
| Test user | A user with a password, an email address and a name. The wallet proxy maps `sub`, `email` and `name` into its own session. |

Note the realm's issuer URL (for example
`https://idp.example.com/realms/acme`), the client id, and the client secret
from the client's **Credentials** tab.

The tenant then connects the two through the tenant configuration API under
`/api/platform/config/v1/tenants/{tenantId}/authorization-servers`:

1. Create a hosted authorization server with slug `wallet-proxy`,
   authentication mode `FEDERATED_ONLY` and the purposes
   `CREDENTIAL_ISSUANCE` and `WALLET_LOGIN`.
2. Register the wallet clients that may use it.
3. Register Keycloak as an `EXTERNAL` authorization server with its issuer
   URL, the purpose `WALLET_LOGIN` and the usage `HOSTED_LOGIN_UPSTREAM`,
   validate its discovery, and activate it.
4. Create a federation binding on the wallet proxy that points at the
   registered Keycloak, with the scopes, the claim mapping, and the client id and
   secret using `client_secret_basic`. Validate the binding, then enable it.
5. Bind the wallet proxy to the credential issuer for the
   `authorization_code` grant, and select it for each credential
   configuration that requires a login.

The tenant's default authorization server is not changed. The Postman
collection performs these steps in its *Keycloak wallet login* folder; see the
[Postman guide](../postman/README.md#keycloak-wallet-login).

## KMS provider

The KMS service holds signing key material and serves signing operations to the
other services. Select the provider that backs key storage:

- Software keystore. Keys live in a PKCS#12 keystore managed by tenant-KMS. The
  platform writes the tenant-specific provider config during tenant registration
  (`kms.providers.default`, `type: software`,
  `autoCreateCertificate: true`), and tenant-KMS reads it through
  platform-config-remote. Use it for evaluation and for deployments where a
  software keystore meets your key custody requirements.
- A managed vault or cloud KMS. Configure it as a candidate in the Secrets
  control-plane resource, stage credentials through write-only fields, and
  preflight a fenced migration before assignment.

### Platform-shared Azure Key Vault and AWS KMS

The platform can declare an Azure Key Vault, an AWS KMS, or both from its
environment and offer them to every tenant. A tenant then enables one by its
provider id (`azure-shared-signing` or `aws-shared-signing`) and creates keys in
it; it never sees or supplies the cloud credentials. With Docker Compose, set
these variables in `.env` and rerun `generate-compose-secrets.mjs`, which writes
`EDK_SECRET_MANAGEMENT_ENVIRONMENT_MANIFEST_SHA256` for the selected manifest.

| Cloud | Variables | `EDK_SECRET_MANAGEMENT_ENVIRONMENT_MANIFEST` |
|---|---|---|
| Azure | `EDK_PLATFORM_KMS_AZURE_KIND=AZURE_KEY_VAULT`, `EDK_PLATFORM_KMS_AZURE_VAULT_URI`, `EDK_PLATFORM_KMS_AZURE_TENANT_ID`, `EDK_PLATFORM_KMS_AZURE_CLIENT_ID`, `EDK_PLATFORM_KMS_AZURE_CLIENT_SECRET` | `./config/secret-management-environment.azure.manifest` |
| AWS | `EDK_PLATFORM_KMS_AWS_KIND=AWS_KMS`, `EDK_PLATFORM_KMS_AWS_REGION`, `EDK_PLATFORM_KMS_AWS_ACCESS_KEY_ID`, `EDK_PLATFORM_KMS_AWS_SECRET_ACCESS_KEY` | `./config/secret-management-environment.aws.manifest` |
| Both | all variables of both rows | `./config/secret-management-environment.azure-aws.manifest` |

The Azure client id and secret belong to an Entra app registration with key and
certificate permissions on the vault. The AWS access key belongs to an IAM
identity that may create, describe, tag, sign with, and schedule deletion of KMS
keys in the region. `EDK_PLATFORM_KMS_AZURE_SHARED_TENANTS` and
`EDK_PLATFORM_KMS_AWS_SHARED_TENANTS` limit the offer to a comma-separated list
of tenant ids; the default `*` offers it to all tenants. Leaving a `*_KIND`
variable empty turns that declaration off.

The platform refuses to start when the selected manifest names a variable that
is empty, so select the manifest that matches the clouds you configured. The
secrets stay in the environment and are never written to the database.

To register an existing cloud object through a shared provider (an Azure key or
certificate, or an AWS key), tag it with `sphereon-tenant-id` set to the tenant
id first. Deleting such a registration removes only the VDX
reference; the key or certificate stays in the vault.

See [Secret management](secret-management.md) for storage tiers, database-role
prerequisites, provider offerings, opaque handles, and migration behavior.

## East-west service identity and STS

Internal service-to-service calls use platform-issued JWTs, not public gateway
routes and not trusted headers alone. The platform authorization server is the
STS for these workload tokens. Each satellite has a confidential client id, a
distinct per-client STS secret, an asserted workload service id, and a receiver
audience. These values must move as one contract.

The product-neutral **service-identity catalog**
(`helm/edk-enterprise/files/service-identity-catalog.yaml`) is the source of
truth for receiver audiences, default/extra STS audiences, and peer edges. The
same catalog is vendored into VDX Helm and the frontend BFF; there is no
`eastWest.*` audience helper family and no customer-editable
`serviceIdentity.audiences` object. Helm credential bindings stay under
`serviceIdentity.clientIds`, `serviceIdentity.serviceIds`, and
`serviceIdentity.clientSecretKeys`.

| Service | STS client id | Asserted service id | Receiver audience |
| --- | --- | --- | --- |
| platform | n/a | n/a | `enterprise-platform` |
| tenant-KMS | `kms-service` | `service-crypto` | `enterprise-tenant-kms` |
| DID | `did-service` | `service-data` | `enterprise-tenant-did` |
| issuer | `issuer-service` | `service-oid4vci` | `enterprise-issuer` |
| verifier | `verifier-service` | `service-oid4vp` | `enterprise-verifier` |
| wallet-unit | `wallet-unit-service` | `service-wallet-unit` | `enterprise-wallet-unit` |
| wallet-interaction | `wallet-interaction-service` | `service-wallet-interaction` | `enterprise-wallet-interaction` |
| tenant-AS | `tenant-as-service` | `service-tenant-as` | `enterprise-tenant-as` |

The chart renders the
platform internal OAuth clients, validated-workload bindings, service token
endpoints, catalog receiver audiences, and NetworkPolicy peer edges. Docker
Compose uses the same fixed names in the mounted `compose/config/*.yml` files
and admin-console environment. Compose and Helm both give each satellite its
own confidential-client secret. Satellites still read the env name
`EDK_INTERNAL_CLIENT_SECRET`; Compose sources that value from
`EDK_INTERNAL_CLIENT_SECRET_<ROLE>` and the platform interpolates every
role-specific env into `internal-clients`.

Helm distinguishes **identity-ready** from **serving-ready**. `/health/identity`
is 200 when gRPC is listening and the platform can serve `/token` and
`/.well-known/jwks.json`; it does not wait for tenant ceremony. `/ready` stays
the boot-ceremony gate. Kubernetes has one pod Ready bit, so identity Services
publish not-ready addresses while serving `*-platform` / `*-tenant-kms`
Services do not. Distributed installs render `*-platform-identity` and
`*-tenant-kms-identity` ClusterIP Services for that identity plane.
Tenant-KMS is the only caller of `*-platform-identity` (token, JWKS, and gRPC).
The platform boot ceremony is the only caller of `*-tenant-kms-identity`.
Issuer, verifier, DID, tenant-AS, wallets, and the admin console keep using the
serving `*-platform` Service, whose readiness is `/ready`. Compose shares
`appnet` and keeps `enterprise-platform:9090`; it does not add identity aliases.

Keep these four audience concepts distinct:

- The **receiver expected audience** is the fixed protocol value a receiving
  service validates in the JWT `aud` claim.
- The **route-requested audience** is the one audience the caller asks the STS
  to mint for a downstream route, for example
  `transport.routing.modules.kms.serviceTokenAudience`.
- The **default audience** is the internal client registration key
  `default-access-token-audience`. It is used only when the
  `client_credentials` request does not include an audience.
- **Allowed additional audiences** are the non-default explicit targets in
  `allowed-access-token-audiences`. They are not receiver defaults and the
  default does not need to be repeated in this allowlist.

The platform AS enforces a strict one-target model. An audience-free
`client_credentials` request succeeds only when the client has a nonblank
`default-access-token-audience`. A request containing an audience must contain
exactly one value, and that value must equal the default or appear in
`allowed-access-token-audiences`. A missing default, multiple values (including
duplicate values), or an unregistered value is rejected with `invalid_target`.

The chart renders the fixed registrations below; audience strings are not Helm
values:

| Caller | Client/service binding | `default-access-token-audience` | `allowed-access-token-audiences` | Explicit downstream route |
| --- | --- | --- | --- | --- |
| tenant-KMS | `serviceIdentity.clientIds.tenant-kms` / `serviceIdentity.serviceIds.tenant-kms` | `enterprise-platform` | none | platform |
| wallet-unit | `serviceIdentity.clientIds.wallet-unit` / `serviceIdentity.serviceIds.wallet-unit` | `enterprise-platform` | none | platform |
| tenant-AS | `serviceIdentity.clientIds.tenant-as` / `serviceIdentity.serviceIds.tenant-as` | `enterprise-platform` | `enterprise-tenant-kms` | tenant-KMS |
| DID | `serviceIdentity.clientIds.did` / `serviceIdentity.serviceIds.did` | `enterprise-platform` | `enterprise-tenant-kms` | tenant-KMS |
| issuer | `serviceIdentity.clientIds.issuer` / `serviceIdentity.serviceIds.issuer` | `enterprise-platform` | `enterprise-tenant-kms`, `enterprise-tenant-as` | tenant-KMS, tenant-AS, platform trust-domain |
| verifier | `serviceIdentity.clientIds.verifier` / `serviceIdentity.serviceIds.verifier` | `enterprise-platform` | `enterprise-tenant-kms` | tenant-KMS, platform trust-domain |
| wallet-interaction | `serviceIdentity.clientIds.wallet-interaction` / `serviceIdentity.serviceIds.wallet-interaction` | `enterprise-platform` | `enterprise-wallet-unit` | wallet-unit |

The service-identity credentials, portal-BFF credential, and software-keystore password are
deployment bootstrap Secrets. In Kubernetes, create a Secret in the Helm release
namespace with independently generated per-client STS keys and reference it by name:

```yaml
serviceIdentity:
  internalClientExistingSecret: edk-runtime-secrets
  clientSecretKeys:
    tenant-kms: kms-service-client-secret
    tenant-as: tenant-as-service-client-secret
    did: did-service-client-secret
    blob: blob-service-client-secret
    issuer: issuer-service-client-secret
    verifier: verifier-service-client-secret
    wallet-unit: wallet-unit-service-client-secret
    wallet-interaction: wallet-interaction-service-client-secret
    trust-domain-identifier: trust-domain-service-client-secret
    as-signing-management: as-signing-service-client-secret
keystore:
  existingSecret: edk-runtime-secrets
  passwordKey: keystore-password
portalBff:
  existingSecret: edk-runtime-secrets
  clientSecretKey: admin-console-portal-bff-secret
```

| Kubernetes Secret key | Runtime input | Purpose |
| --- | --- | --- |
| `serviceIdentity.clientSecretKeys.<role>` | Satellite `EDK_INTERNAL_CLIENT_SECRET` / `SERVER_SERVICE_IDENTITY_CLIENT_SECRET`; platform `EDK_INTERNAL_CLIENT_SECRET_<ROLE>` | Distinct confidential-client secret for one registered satellite STS client. |
| `admin-console-portal-bff-secret` | `ADMIN_CONSOLE_WORKLOAD_CLIENT_SECRET` | Dedicated confidential client secret used only by the admin-console server and platform AS registration. |
| `keystore-password` | `EDK_KEYSTORE_PASSWORD` | Password protecting the platform and tenant-KMS software PKCS#12 keystores. |

`edk-runtime-secrets` is only an example Secret name. The chart requires the
Secret references at render time but Kubernetes verifies the Secret object and
keys when it creates containers. Secret data changes under the same name do not
automatically restart pods; roll the platform and the satellite whose key
changed after rotation. `serviceIdentity.internalClientSecretKey` is retired.

The binary/gRPC path is security-sensitive. Tenant, principal, and workload
identity come only from validated JWT claims. The following checks are required:

- the bearer JWT validates cryptographically;
- the token is a workload token, not a human/operator token;
- the JWT client id or subject is bound to a configured workload identity;
- the JWT `aud` contains the receiving service audience;
- the receiver's workload trust policy allows that authenticated client.

If any check fails, the request fails closed. `X-Tenant-Id`, `X-Principal-Id`,
and `X-Service-Id` are discarded legacy metadata; they are never credentials,
context hints, consistency inputs, or identity overrides.

KMS and wallet routing are intentionally two-token trust flows whenever the
inbound bearer is addressed to a route-only service. DID, tenant-AS, issuer, and
verifier validate and terminate the inbound JWT addressed to their own receiver
audience, then call tenant-KMS with their own workload JWT for the
`enterprise-tenant-kms` audience. When the optional Helm wallet workloads are
enabled, issuer and verifier use the same pattern to call wallet-interaction
with an `enterprise-wallet-interaction` token, and wallet-interaction calls
wallet-unit with an `enterprise-wallet-unit` token. Tenant-AS signing-key provisioning is the
strictest example: the platform calls tenant-AS with a short-lived provisioning
JWT whose audience is the tenant provisioning endpoint, and that provisioning
JWT must not be forwarded to tenant-KMS.

Caller configuration is also strict. Setting a route
`serviceTokenAudience` or `preferServiceTokenOverSessionBearer=true` makes a
service token mandatory for that route. Failure to configure or mint it cannot
fall back to the session bearer, delegation, or an anonymous request. A wholly
absent service identity remains optional only for routes that declare neither
requirement; a partially configured identity is always a configuration error.

## gRPC routing between services

DID, tenant-AS, issuer, verifier, and tenant-KMS call the platform service for
platform configuration and control-plane data. DID, tenant-AS, issuer, and
verifier call the KMS service for key generation, signing, verification, and
public-key lookup. Platform and tenant-KMS run the inbound gRPC command
receiver; the other runtime services use a routing-aware command client for
outbound calls and do not listen on an inbound gRPC port. When the optional
Helm wallet workloads are enabled, issuer and verifier also call
wallet-interaction for headless wallet protocol operations, wallet-interaction
calls wallet-unit for policy-gated wallet-key commands, and both run the inbound
gRPC receiver.

Set the transport globally in Helm under `grpc`:

| Key | Purpose |
| --- | --- |
| `grpc.enabled` | Whether internal command routing uses gRPC. The shipped default is `true`: platform, tenant-KMS, wallet-unit, and wallet-interaction expose internal gRPC receivers and the chart renders `grpc://` peer endpoints for routes to those services. |
| `grpc.port` | gRPC port (default `9090`). |
| `grpc.authMode` | Auth mode for peer gRPC traffic. `service-jwt` is application JWT on plaintext gRPC; it is not mTLS. `mtls` is application-terminated mutual TLS and requires `grpc.tls` cert paths. `mesh-mtls` means a sidecar provides TLS while the app still uses JWT. `none` is rejected unless `grpc.allowInsecureNone` is true. |

Internal gRPC is plaintext plus application JWT when `grpc.authMode=service-jwt`.
Use `mtls` only with application-terminated cert paths, or `mesh-mtls` when a
sidecar terminates TLS while the app still presents JWT on the local socket.
The platform issuer satellites use to mint those JWTs (`iss`) must be `https://`.
Loopback HTTP is rejected at STS client start (`Deployment platform issuer is invalid`).
SPIFFE is the planned later identity root for this transport and is not required
for this release.

With `grpc.enabled=true` the chart renders platform, tenant-KMS, wallet-unit,
and wallet-interaction gRPC receivers and points internal routes at those
services. Tenant operators and automation manage KMS offerings and resources
through tenant-scoped platform-config APIs. Runtime DID, tenant-AS, issuer, and
verifier services route KMS commands over the internal east-west gRPC route to
tenant-KMS with a workload token for the `enterprise-tenant-kms` audience.

The underlying routing settings follow the pattern below, which you can set as
per-service environment overrides when a deployment must route an additional
module or narrow a route:

```text
TRANSPORT_ROUTING_MODULES_<MODULE>_TARGET=SERVER
TRANSPORT_ROUTING_MODULES_<MODULE>_TRANSPORT=<transport>
TRANSPORT_ROUTING_MODULES_<MODULE>_ENDPOINT=<scheme>://<service-host>:<port>
TRANSPORT_ROUTING_MODULES_<MODULE>_SERVICE_TOKEN_AUDIENCE=<receiver-audience>
TRANSPORT_ROUTING_MODULES_<MODULE>_PREFER_SERVICE_TOKEN_OVER_SESSION_BEARER=true|false
```

For the KMS module on DID, tenant-AS, issuer, and verifier, the deployment sets
`TRANSPORT_ROUTING_MODULES_KMS_SERVICE_TOKEN_AUDIENCE=enterprise-tenant-kms`
and `TRANSPORT_ROUTING_MODULES_KMS_PREFER_SERVICE_TOKEN_OVER_SESSION_BEARER=true`.
That keeps user/provisioning tokens scoped to their original receiver while the
KMS hop receives a token addressed to tenant-KMS.

For the wallet module on issuer and verifier, the deployment sets
`TRANSPORT_ROUTING_MODULES_WALLET_SERVICE_TOKEN_AUDIENCE=enterprise-wallet-interaction`
and routes `WALLET_INTERACTION_GRPC_ENDPOINT` to wallet-interaction. The
wallet-interaction service sets the same wallet module audience to
`enterprise-wallet-unit` for its wallet-unit hop.

The intended peer call graph:

| Calling service | Peer | Module key | Endpoint |
| --- | --- | --- | --- |
| tenant-KMS | platform | `PLATFORM` / platform config | Platform service over internal gRPC |
| DID | KMS | `KMS` | Tenant-KMS service over internal gRPC |
| DID | platform | `PLATFORM` / platform config | Platform service over internal gRPC |
| tenant-AS | KMS | `KMS` | Tenant-KMS service over internal gRPC |
| tenant-AS | platform | `PLATFORM` / platform config | Platform service over internal gRPC |
| issuer | KMS | `KMS` | Tenant-KMS service over internal gRPC |
| issuer | platform | `PLATFORM` / platform config | Platform service over internal gRPC |
| issuer | tenant-AS | `OAUTH2` | tenant-AS service over HTTP |
| issuer | wallet-interaction | `WALLET` | Wallet interaction service over gRPC |
| verifier | KMS | `KMS` | Tenant-KMS service over internal gRPC |
| verifier | platform | `PLATFORM` / platform config | Platform service over internal gRPC |
| verifier | DID | `DID` | DID service over HTTP |
| verifier | wallet-interaction | `WALLET` | Wallet interaction service over gRPC |
| wallet-interaction | wallet-unit | `WALLET` | Wallet unit service over gRPC |
| wallet-unit | platform | `PLATFORM` / platform config | Platform service over internal gRPC |
| wallet-interaction | platform | `PLATFORM` / platform config | Platform service over internal gRPC |

For mesh-provided TLS between peers, set `grpc.authMode=mesh-mtls` and inject
your mesh sidecar through `podAnnotations`; `examples/mesh-mtls-values.yaml`
shows the Istio form. That combination is sidecar TLS plus application JWT, not
application mTLS.

## Per-service overrides

Each service accepts `services.<name>.env`, rendered verbatim into the
container. Use it for deployment-specific settings, extra routes, or secret
references:

```yaml
services:
  issuer:
    env:
      - name: EXAMPLE_SETTING
        valueFrom:
          secretKeyRef:
            name: issuer-settings
            key: example-setting
```

## License binding

The non-platform services declare a service role and validate the protected
license bundle imported during first-run setup. The installation id comes from
the signed license claims in that bundle; customers do not need to know it before
starting the platform. The platform itself is the local licensing authority and
is exempt.

In Helm these are under `license`:

| Key | Purpose |
| --- | --- |
| `license.installationId` | Optional explicit runtime pin to a known installation id. Leave empty for first-run setup. If set, it must match the installed license claims or the non-platform services fail closed. |
| `license.serviceRoles.<service>` | Per-service gate role advertised by each service. |

By default the platform starts with the setup gate open. The operator imports a
protected license bundle through `/setup-license`. When the operator generates a
license request, the setup service creates the license recipient key in the
platform system KMS (`license.recipient.kms.*`, provider `license`) and copies
only the public JWK into the request artifact. The setup UI also creates the
platform CSR key and CSR at that point; the recipient key is separate and is used
only by the platform licensing authority to decrypt the issued license material
inside the protected bundle.

Submit the generated license request to the license issuer provided through your
EDK distribution channel. The issuer returns a protected bundle. The customer
deployment imports only that protected
bundle. Non-platform services do not mount
recipient private keys or license material; they fetch the platform-evaluated
license status and entitlement projection over the internal command route and
fail closed when that projection is missing, expired, or unreachable. If an
operator explicitly pins `license.installationId`, a pin mismatch also fails
closed. Do not set that value during normal first-run setup; the protected
bundle supplies the installation id.

Evaluation bundles that carry non-production trust material are accepted only in
dev/test-license mode. Production and on-prem deployments reject file-based test
trust material.

## Observability

Set `opentelemetry.enabled=true` and supply `opentelemetry.endpoint` (and
optionally `opentelemetry.protocol`, `opentelemetry.headers`,
`opentelemetry.resourceAttributes`) to export OTLP traces and metrics. A
`serviceMonitor` block enables Prometheus scraping of `/metrics`. See
`examples/opentelemetry-values.yaml`.

### Log level

The services log at INFO in normal operation, and chatty third-party libraries
(the connection pool, HTTP and gRPC transports) are capped at WARN. One setting
raises the level for every service: `SPHEREON_LOG_LEVEL` (one of `TRACE`,
`DEBUG`, `INFO`, `WARN`, `ERROR`, `OFF`). In Docker Compose set
`SPHEREON_LOG_LEVEL` in `.env`; in Helm set `logging.level`. Restart the
services afterwards, and set it back to `INFO` when you are done because DEBUG
output is large and can contain request details. WARN and ERROR lines are
always written unless you choose `OFF`.

## Admin Console

The optional admin console is a separately published Next.js app, image
`nexus.sphereon.com/edk-docker/admin-console`. It is not built by this kit. The
console is served under the `/admin-console` path prefix and
listens on port `3000`.

The admin console loads most browser runtime values from
`/api/platform/bootstrap/v1/runtime-config/admin-console` at startup. The
response body is shaped as `{ metadata, data }`; the console reads API wiring
from `data.services.<service>.baseUrl` and `data.services.<service>.endpoints`.
The browser signs in through same-origin BFF auth endpoints and receives only an
HttpOnly SameSite session cookie. OAuth access and refresh tokens stay server-side
in the BFF, which performs token exchange and tenant STS exchange. The platform
public-endpoints API remains the source for tenant issuer/verifier/authorization-
server public origins. Browser resource API calls stay same-origin through
`/admin-console/api/*` to avoid exposing internal service URLs or relying on CORS.

| Variable | Value | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_BASE_PATH` | `/admin-console` | The path prefix the app is served under. The app owns the prefix and emits assets at `/admin-console/_next/...`. |
| `ADMIN_CONSOLE_PLATFORM_BASE_URL` | Internal platform upstream URL | Server-side platform base used by the BFF for setup-status, runtime-config bootstrap lookups, platform-admin, platform-config, and token exchange. Platform console only; the tenant console receives the narrow `ADMIN_CONSOLE_PLATFORM_BOOTSTRAP_BASE_URL` instead and resolves the rest from runtime bootstrap. |
| `ADMIN_CONSOLE_PUBLIC_ORIGIN` | `https://platform.<base-domain>` | Canonical operator host; the complete console is served only for this origin. |
| `ADMIN_CONSOLE_TRUSTED_INGRESS_MODE` / `ADMIN_CONSOLE_TRUSTED_INGRESS_HOPS` | `X_FORWARDED` / `1` | Select exactly one trusted gateway hop for the untrusted instance-origin candidate. |
| `ADMIN_CONSOLE_BFF_OAUTH_TRUSTED_INTERNAL_HTTP_ORIGINS` | Exact internal platform origin | Server-only exception for the configured in-cluster HTTP platform service; wildcards, paths, credentials, and arbitrary HTTP origins are rejected. |
| `ADMIN_CONSOLE_WORKLOAD_CLIENT_ID` / `ADMIN_CONSOLE_WORKLOAD_CLIENT_SECRET` | Dedicated client id / Secret ref | Server-only client_credentials identity for the workload-protected OAuth-client facade. |
| `ADMIN_CONSOLE_TENANT_DID_BASE_URL` | Internal DID upstream URL | Server-side DID API upstream for BFF resource calls. |
| `ADMIN_CONSOLE_ISSUER_BASE_URL` | Internal issuer upstream URL | Server-side issuer-owned API upstream for status-list, credential-design, and OID4VCI BFF calls. |
| `ADMIN_CONSOLE_VERIFIER_BASE_URL` | Internal verifier upstream URL | Server-side verifier-owned API upstream for DCQL and OID4VP BFF calls. |
| `NEXT_PUBLIC_PLATFORM_AUDIENCE` | `enterprise-platform` | Fallback STS audience if runtime bootstrap is unavailable. |
| `NEXT_PUBLIC_TENANT_DID_AUDIENCE` | `enterprise-tenant-did` | Fallback DID audience if runtime bootstrap is unavailable. |
| `NEXT_PUBLIC_TENANT_ISSUER_AUDIENCE` | `enterprise-issuer` | Fallback issuer audience for status-list and credential-design APIs if runtime bootstrap is unavailable. |
| `NEXT_PUBLIC_TENANT_VERIFIER_AUDIENCE` | `enterprise-verifier` | Fallback verifier audience for DCQL APIs if runtime bootstrap is unavailable. |
| `PORT` | `3000` | The port the app listens on. |

The license portal and first-run onboarding UI use the same runtime bootstrap
surface with application ids `license-portal` and `platform-onboarding`. In a
normal deployment, public OAuth URLs, browser API base paths, service audiences,
and license-portal API URLs should come from the platform projection rather than
from build-time `NEXT_PUBLIC_*` values.

The platform service also has internal east-west upstreams under
`east-west.tenant-as.base-url`, `east-west.tenant-kms.base-url`,
and `east-west.tenant-did.base-url`. Tenant activation uses these service URLs
with the public tenant host in the HTTP `Host` header. The tenant-KMS upstream is
internal only and is not projected into browser runtime config. Other
runtime-config service URLs exposed to browser applications and customer tooling
remain public tenant URLs. The DID upstream is required for platform-driven tenant DID provisioning and hosted verification at
`https://<tenant>.<base-domain>/.well-known/did.json`; the platform does not
connect to the tenant database or write DID rows directly.

In Helm this is the `services.admin-console` block plus `portalBff` for the
dedicated workload client, secret reference, KMS aliases, and trusted ingress.
In Docker Compose it is the `admin-console` service, reached through the gateway
overlay. The gateway routes the complete
`https://platform.<base-domain>/admin-console` surface. On instance hosts it
rewrites only `/testing-console/{kind}/{instanceId}` to Next's internal
`/admin-console/testing-console/{kind}/{instanceId}` route and forwards only the
narrow testing API, portal OAuth, static asset, and health support paths under
`/admin-console`. Routing does not enable a disabled instance;
see [TLS and gateway](tls-and-gateway.md).

The console uses runtime bootstrap and the platform public-endpoints API to
resolve topology and service audiences. Browser-facing admin API calls go through
the same-origin `/admin-console/api/*` BFF route. The BFF keeps OAuth tokens
server-side, uses the `ADMIN_CONSOLE_*_BASE_URL` values for server-side platform
and tenant service API calls, and attaches the appropriate operator or tenant
service bearer. For tenant-owned internal calls, it still preserves the public
tenant Host and forwarded scheme so tenant resolution and generated links remain
tenant-bound. Runtime-config service `baseUrl` values stay public and are not
used as container-internal BFF hops when a matching server-side upstream is
configured.
External automation may still call tenant gateway API roots directly, but the
browser console should not assume `issuer.<base-domain>` or
`verifier.<base-domain>` hosts.

Platform-admin and platform-config calls use the operator bearer. DID calls use
RFC 8693 token exchange against the platform AS with the configured tenant
service audience; the console must not send tenant identity through
`X-Tenant-Id` headers. KMS authoring stays on the typed platform-config surface.

### Platform auth and instance portal grants

The platform host uses the platform authorization server for operator sign-in;
IAM sessions remain entirely AS-owned. Instance hosts do not expose the normal
console auth routes. Their testing console asks the platform BFF to perform a
resource-specific OAuth transaction against the authorization-server binding
selected by the exact issuer/verifier endpoint registry entry. The browser never
submits a tenant id, receives the confidential client secret, or chooses a BFF
network destination.
