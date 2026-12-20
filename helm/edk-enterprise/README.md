# EDK Enterprise Helm Chart

This chart deploys the EDK enterprise backing workloads:

- Platform setup/admin/config and platform authorization server
- Tenant KMS backing workload
- DID resolver and `did:web` hosting backing workload
- Tenant OAuth2 authorization-server backing workload
- OID4VCI issuer backing workload
- OID4VP verifier backing workload
- Admin console (operator web UI served at `platform.<baseDomain>/admin-console`)

`topology.mode=distributed` is the established default and renders the backing
workloads individually. `topology.mode=monolith` renders one application
process, while retaining the same database, licence, origin, tenant, and email
value names. The two admin-console personas remain separate web deployments in
both modes.

### SPIFFE and verifier HA acceptance

Set `grpc.authMode=spiffe`, `spiffe.enabled=true` and the installation's
`spiffe.trustDomain` on a distributed release. Provide a SPIRE agent socket
through the configured mount, a platform-only Secret with `signing-key.pem`,
and a ConfigMap with the matching public `jwks.json`. Set their names in
`spiffe.stsSigningKeySecret` and `spiffe.stsPublicJwksConfigMap`. The built-in
bootstrap grants cover `platform.config.get`. Review the required command,
tenant and audience grants before configuring `spiffe.stsBindings`.

Workload registration is external by default. If the SPIRE controller manager
and its ClusterSPIFFEID CRD are installed, the cluster administrator can set
`spiffe.clusterSpiffeId.enabled=true` to manage registrations with this release.
Each enabled backend receives a registration bound to the release namespace,
pod selector and dedicated ServiceAccount. Use one registration owner and
check the controller's reconciliation status before running acceptance.

Pin both issuer and verifier with the same approved `sha256:` digest in
`global.imageDigests.edk-credentials`. The corresponding pin for DID and blob
is `global.imageDigests.service-data`. Apply `examples/verifier-ha-values.yaml`
only with the deployment's own values and an explicit, independently
reviewed role approval. See [native deployment](../../docs/native-deployment.md)
for the minimal site file, static capacity and HPA cutover. Check that the verifier
pods use the expected image ID, start on different nodes and become ready.
Validate cross-replica delivery and recovery before enabling production scaling.

### Verifier backend placement (`integrated` / `compact` / `split`)

`services.verifier.backendPlacement` defaults to `integrated` (preserving the
established single-workload behavior with `services.verifierApi.enabled=false`).
Two opt-in SPIFFE placements are available on `topology.mode=distributed`:

- **`compact`** (`examples/verifier-compact.yaml`): keeps a single `verifier`
  workload with `VERIFIER_BACKEND_PLACEMENT=compact` and
  `EDK_TRUST_TENANT_REGISTRY_ISSUERS=true`; no `verifier-api` workload is rendered.
- **`split`** (`examples/verifier-split.yaml`): sets
  `VERIFIER_BACKEND_PLACEMENT=engine` on `verifier` and enables the REST-only
  `services.verifierApi` adapter (`/app/verifier-api` in the shared
  `edk-credentials` image, honoring `global.imageDigests.edk-credentials`).
  Requires `spiffe.enabled=true`, `grpc.authMode=spiffe`,
  `services.verifierApi.grpcEnabled=false`, and an explicit list of customer
  tenant UUIDs in `services.verifier.delegatedTenants` (wildcards, `platform`,
  and `default` are rejected). `verifier-api` receives only tenant runtime DB
  credentials (zero platform DB, zero KMS grants, zero secret-authority mounts),
  isolated NetworkPolicies, and dedicated Gateway HTTPRoute rules for
  `POST`/`GET`/`DELETE /oid4vp/backend/auth/requests`. Scaling `verifierApi`
  above 1 replica requires listing `verifier-api` in `availability.verifiedHaRoles`.

```bash
helm template edk ./helm/edk-enterprise --namespace edk \
  -f ./helm/edk-enterprise/examples/customer-site.yaml \
  -f ./helm/edk-enterprise/examples/verifier-split.yaml \
  --set-string global.imageTag=1.0.0
```

These workload names are deployment components, not public service hosts. The
customer-facing contract is the Gateway route table: `platform.<baseDomain>`
for the operator/platform plane and `<tenant>.<baseDomain>` for tenant protocol
and authenticated API routes.

For a production install, provide two existing PostgreSQL servers.
The [private loopback option](../../docs/native-deployment.md#optional-isolated-kubernetes-evaluation)
is limited to isolated development clusters. Production requires
one platform/control-plane database and one tenant workload database, each with
its own credentials Secret. Never point the platform and tenant database values
at the same database in an enterprise deployment. Separate schemas inside one
database are not sufficient; tenant schemas belong inside the tenant workload
database, while platform state must live in its own logical database.

## Federation profile

Apply `examples/federation-values.yaml` after your customer values to run the
standalone OpenID Federation product: platform, tenant-KMS, tenant-AS and the
federation console. External issuers and verifiers are registered in the console.
This profile supports `topology.mode=distributed` only.

Create the usual platform, tenant-KMS and tenant-AS database, runtime, keystore,
federation-session and workload-isolated secret-authority Secrets. Also create
`edk-oidfed-postgres` for the federation database owner and
`edk-oidfed-runtime-postgres` for its data-only runtime credentials. The console
needs no Secret: each runtime keeps its own process-local session store.

The console runs as two runtimes from one image, split like the admin console.
`federation-console` (`FEDERATION_CONSOLE_MODE=PLATFORM`) is routed only on the
operator host and holds the operator sign-in coordinates: platform AS issuer,
authorization base, token URL, audience and the `federation-console` public PKCE
client. `federation-console-tenant` (`FEDERATION_CONSOLE_MODE=TENANT`) is routed
only on tenant hosts and holds none of those: it resolves the tenant from the
validated request host through the platform bootstrap API and signs in at that
tenant's authorization server. Neither runtime receives the platform root URL;
the management API upstream is `/api/platform/config/v1`. Both keep the
`/federation-console` prefix intact. The existing `tenant-oidfed` route serves federation
discovery and authority endpoints through platform and explicit registration
through tenant-AS. The console image must be built with
`NEXT_PUBLIC_BASE_PATH=/federation-console`,
`NEXT_PUBLIC_FEDERATION_API_MODE=live` and
`NEXT_PUBLIC_FEDERATION_API_BASE_URL=/federation-console/api/federation`.

Onboard tenants with `provisioning.issuer=false`, `provisioning.verifier=false`
and `provisioning.sampleData=false`. Otherwise onboarding provisions an issuer
and verifier and tries to publish their DID documents through the absent DID
service, which fails. To restore the admin consoles, enable `admin-console` and
`admin-console-tenant` and set `portalBff.existingSecret`.

```bash
helm template edk ./helm/edk-enterprise --namespace edk \
  -f customer-values.yaml -f ./helm/edk-enterprise/examples/federation-values.yaml
```

## Install

### One-shot install or upgrade

The deployment repository includes a Bash wrapper for Linux and macOS that
creates only missing Secret prerequisites, preserves existing keystore and
pipeline keys, backs up an installed release, lints and renders the chart,
rolls back a failed upgrade, waits for every Deployment, and can verify the
tenant DID document. It is not tied to a particular version transition:

```bash
export TARGET_IMAGE_TAG='<approved-release-tag>'

bash ./scripts/upgrade-helm.sh \
  --release sphereon-edk-enterprise \
  --namespace edk \
  --values ./customer-values.yaml \
  --image-tag "$TARGET_IMAGE_TAG" \
  --tenant-host abc.example.com
```

`--release` and `--namespace` are operator choices. `sphereon-edk-enterprise`
and `edk` are only the wrapper defaults; pass the release name and namespace this
install uses. For an upgrade, they must match the existing release.

The wrapper reads the installed `global.imageTag` and selects known migration
overlays automatically. RC1 to RC3 is performed as two ordered Helm revisions:
first RC2 with the RC1-to-RC2 overlay, then RC3 with both cumulative overlays.
The overlays are applied after site values so an old values export cannot restore
obsolete public path lists. The same cumulative set is reapplied on an RC2 or RC3
rerun, making the wrapper idempotent even when the original values file is reused.
`--migration-values` is only needed for an additional
overlay not already known to the wrapper. The direct procedure is in
[quickstart-kubernetes.md](../../docs/quickstart-kubernetes.md#upgrading-directly-from-0250-rc1-to-0250-rc3).

Secret management is a greenfield cutover. It does not import, adopt, backfill,
or dual-read provider state from an earlier release. Take a database snapshot
and remove obsolete secret-provider and secret-migration state before upgrading.
If live legacy state is detected, platform startup stops with a reset diagnostic.
The wrapper leaves the release stopped and never rolls application pods back
automatically. Restore the pre-upgrade database snapshots before an explicit
binary rollback.

Existing per-client STS keys, `keystore-password`, BFF credentials, and
issuer-pipeline keys are preserved. If an existing Secret is missing a key that
cannot be regenerated safely, the wrapper stops instead of rotating it.

### Direct Helm command

Create the registry credential and runtime Secrets described below before
running the example installation:

```bash
helm upgrade --install edk-enterprise ./helm/edk-enterprise \
  --namespace edk --create-namespace \
  -f ./helm/edk-enterprise/examples/shared-postgres-values.yaml
```

Customer deployments install this chart from the public Enterprise Development Kit
Deployment repository: <https://github.com/Sphereon-Opensource/Enterprise-Development-Kit-Deployment>.

Create a registry pull Secret (the examples use `edk-registry-credentials`) and
reference its name with `global.imagePullSecrets`.
Leave `global.imageRegistry` at `nexus.sphereon.com/edk-docker` unless your OEM,
MSP, or EDK distributor provides a private mirror. Do not set it to `sphereon`
or `docker.io/sphereon`; that points
Kubernetes at public Docker Hub, not the EDK enterprise registry.

Before installing, create the runtime Secret in the same namespace as the Helm
release. `edk-runtime-secrets` is an example Secret **name**, not an image or a
prepackaged file. It holds independently generated per-client STS keys, the
portal-BFF secret, and the keystore password:

```powershell
kubectl --namespace edk create secret generic edk-runtime-secrets `
  --from-literal=platform-service-client-secret='<independent-secret>' `
  --from-literal=kms-service-client-secret='<independent-secret>' `
  --from-literal=tenant-as-service-client-secret='<independent-secret>' `
  --from-literal=did-service-client-secret='<independent-secret>' `
  --from-literal=blob-service-client-secret='<independent-secret>' `
  --from-literal=issuer-service-client-secret='<independent-secret>' `
  --from-literal=verifier-service-client-secret='<independent-secret>' `
  --from-literal=trust-domain-service-client-secret='<independent-secret>' `
  --from-literal=as-signing-service-client-secret='<independent-secret>' `
  --from-literal=admin-console-portal-bff-secret='<independent-long-random-portal-bff-secret>' `
  --from-literal=keystore-password='<long-random-pkcs12-password>' `
  --from-literal=scim-quarantine-encryption-key='<independent-32-byte-standard-base64-value>'
```

The command is suitable for an evaluation namespace. For production, have the
cluster's secret-management mechanism create the same Kubernetes Secret and
keys; do not commit a rendered Secret or plaintext values to Git. Use at least
32 random bytes for each value. The optional wallet-unit, wallet-interaction
and wallet-onboarding workloads are disabled by default; add their
`*-service-client-secret` keys only when you enable them.

Create the issuer-pipeline Secret separately. Its master KEK and blind-index
key must be distinct, independently generated 32-byte base64url values:

```powershell
kubectl --namespace edk create secret generic edk-issuer-pipeline-secrets `
  --from-literal=master-kek='<independent-32-byte-base64url-value>' `
  --from-literal=blind-index-key='<independent-32-byte-base64url-value>'

kubectl --namespace edk create secret generic edk-federation-session `
  --from-literal=federation-session-encryption-key='<independent-32-byte-standard-base64-value>'
```

The SCIM quarantine key protects failed directory writes. When a SCIM push from
a directory such as Entra ID or Okta cannot be applied, the platform keeps the
write, encrypted, so an administrator can retry or discard it. That payload is
always encrypted under key id `scim.quarantine.v1`
(`app.security.encryption.keys.scim.quarantine.v1`, or per tenant
`tenants.<tenantId>.security.encryption.keys.scim.quarantine.v1`). It is never
encrypted under the federation session key or any active key, and there is no
fallback to another key. The key is optional at start-up; quarantine refuses
until it is set. Without it, SCIM provisioning still runs, but a failed write is
not kept and the platform reports `SCIM_ENCRYPTION_KEY_MISSING`.
`scripts/upgrade-helm.sh` generates `scim-quarantine-encryption-key` in the
runtime Secret when it is missing, never rotates an existing value, and sets
`scimQuarantineEncryption.existingSecret` to that Secret. Do not reuse the
federation session value.

Then configure all Secret references:

```yaml
serviceIdentity:
  internalClientExistingSecret: edk-runtime-secrets
  clientSecretKeys:
    platform: platform-service-client-secret
    tenant-kms: kms-service-client-secret
    tenant-as: tenant-as-service-client-secret
    did: did-service-client-secret
    blob: blob-service-client-secret
    issuer: issuer-service-client-secret
    verifier: verifier-service-client-secret
    trust-domain-identifier: trust-domain-service-client-secret
    as-signing-management: as-signing-service-client-secret
keystore:
  existingSecret: edk-runtime-secrets
  passwordKey: keystore-password

issuerPipeline:
  existingSecret: edk-issuer-pipeline-secrets
  masterKekKey: master-kek
  blindIndexKey: blind-index-key
federationSessionEncryption:
  existingSecret: edk-federation-session
scimQuarantineEncryption:
  existingSecret: edk-runtime-secrets
portalBff:
  existingSecret: edk-runtime-secrets
  clientSecretKey: admin-console-portal-bff-secret
```

Each `clientSecretKeys.<role>` entry is a distinct key in that Secret. The
platform authorization server registers every enabled satellite client with its
own value. Satellites still read `EDK_INTERNAL_CLIENT_SECRET` /
`SERVER_SERVICE_IDENTITY_CLIENT_SECRET`, but each pod mounts only that role's
key. `keystore-password` protects the platform and tenant-KMS software PKCS#12
stores and is rendered as `EDK_KEYSTORE_PASSWORD`. `admin-console-portal-bff-secret`
is a separate credential used only by the dedicated `admin-console-portal-bff`
client and the admin-console server; do not point the console at a satellite
STS key. Generate every value independently, keep them out of values files and
Git, and rotate them as credentials. The Secret name and key names may be
changed, but the referenced Secret and keys must already exist in the release
namespace. A Helm value change rolls the affected Deployments; when only Secret
data changes under the same name, restart the platform and the satellite whose
key changed because environment-variable Secret values are read only when a
container starts. `serviceIdentity.internalClientSecretKey` is retired and
fails chart render.

## Main Values

| Value | Default | Purpose |
| --- | --- | --- |
| `global.imageRegistry` | `nexus.sphereon.com/edk-docker` | Registry root for the EDK enterprise service images. Must not be `sphereon` or `docker.io/sphereon`. |
| `global.walletImageRegistry` | `""` | Registry root for the wallet workloads (`wallet-unit`, `wallet-interaction`, `wallet-onboarding`, `business-wallet`). Wallet images are not part of the EDK enterprise image set and are not distributed through the EDK registry. Required when a wallet workload is enabled; must not contain `edk-docker`. |
| `global.imageTag` | `0.25.0-SNAPSHOT` | Image tag used for all enterprise services. Production rejects `latest`; pin the approved tag supplied through your EDK distribution channel. |
| `global.imagePullPolicy` | `IfNotPresent` | Kubernetes image pull policy. Non-production `latest` requires `Always` to avoid silently reusing a stale node-local image. |
| `global.imagePullSecrets` | `[]` | Pull secrets rendered into every service pod. |
| `global.platformBaseDomain` | `example.com` | Customer-controlled base domain. The platform is `platform.<baseDomain>` and tenants are `<tenant-slug>.<baseDomain>`. |
| `topology.mode` | `distributed` | `distributed` renders the established backing workloads. `monolith` renders one application workload with local implementations and no gRPC receiver. |
| `monolith.image` | `sphereon/vdx-svc-monolith` | Monolith application image. The tag defaults to `global.imageTag`; use only an immutable, release-approved image. |
| `database.enabled` | `true` | Enables database environment wiring. |
| `database.platform.existingSecret` | `edk-platform-postgres` | Secret with credentials for the control-plane (platform) database. |
| `database.secretManagement.existingSecret` | `edk-secret-management-database` | Secret with distinct passwords for the fixed non-superuser secret-management admin, tenant-serving, and narrow replay-ledger runtime roles. Schema migration uses the platform database owner from `database.platform.existingSecret` only during startup. |
| `database.tenant.existingSecret` | `edk-tenant-postgres` | Tenant owner credentials for the platform provisioner. |
| `database.tenant.runtimeSecret` | `edk-tenant-runtime-postgres` | Satellite login with `runtime-username` and `runtime-password`. See [database credentials](../../docs/secret-management.md#database-credentials) for required grants and separate platform and tenant passwords. |
| `secretManagement.bootstrap.kek.mode` | `SOFTWARE_KMS` | Self-contained baseline backed by the persisted platform software KMS. External providers are configured explicitly and are not startup dependencies. |
| `secretManagement.bootstrap.kek.identity` | `secret-management-bootstrap-kek` | Server-owned software-KMS binding name; it is not a physical path or public API field. |
| `secretManagement.bootstrap.kek.kmsProviderId` | `software` | Persisted platform software KMS provider that owns the bootstrap key. |
| `secretManagement.authority.platformStorageKmsProviderId` | `software` | Persisted software KMS provider used by the active platform secret store. |
| `secretManagement.authority.platformStorageKmsBindingKey` | `platform-secret-storage` | Server-owned KMS capability binding for the active platform secret store. |
| `secretManagement.authority.allowPlatformOfferings` | `true` | Publishes the isolated per-tenant software-KMS offering. Vault and cloud offerings require explicit platform setup. |
| `secretManagement.egress.allowedHttpsPorts` | `[443]` | Platform-owned HTTPS ports permitted for provider traffic. |
| `secretManagement.egress.privateEndpointAllowlist` | `{}` | Reviewed hostname-pattern to CIDR-list map. Both DNS name and resolved address must match before private Vault or PrivateLink traffic is permitted. |
| `secretManagement.authority.defaultTenantOfferingKmsBindingTemplate` | `isolated-tenant-secret-storage` | Server-owned provisioner template; onboarding derives a distinct capability-bound KEK for every tenant binding. |
| `secretManagement.authority.allowTenantManagedProviders` | `false` | Cloud-provider offerings are absent by default. Enable only for an explicitly configured integration; tenant APIs cannot change the deployment bootstrap itself. |
| `secretManagement.authority.retentionDays` | `30` | Global migration retention period before an explicitly fenced purge. |
| `secretManagement.authority.platformProviders` | `{}` | Platform-owned Azure Key Vault or AWS KMS providers declared by the deployment, keyed by the permanent runtime provider id. Requires the distributed topology, `allowTenantManagedProviders=true`, and a `credentialSecretId` listed in `secretManagement.kubernetesMount.manifest`. The provider is created in the platform tenant at startup, is read-only through the API, and is offered to tenants according to its `sharing` block. |
| `email.enabled` | `false` | Enables the optional shared deployment SMTP account. It is rendered into the distributed platform process or the monolith process, never into a topology-specific configuration branch. |
| `email.accounts.default.*` | see `values.yaml` | Non-secret default SMTP account metadata. When enabled, `fromAddress` and `smtp.host` are required. |
| `email.allowedPrivateDestinations` | `""` | Comma-separated reviewed private SMTP relay `host:port` pairs. Empty retains the public-unicast-only runtime default; loopback is always rejected. |
| `auth.enabled` | `true` | Enables REST auth. |
| `auth.jwt.enabled` | `true` | Enables JWT auth environment wiring. |
| `grpc.enabled` | `true` | Renders inbound gRPC for platform, tenant-KMS, wallet-unit, and wallet-interaction, plus the optional in-chart wallet-onboarding service, and renders gRPC peer endpoints for routed calls to those receivers. |
| `config.providers.platformConfigRemote.enabled` | `true` | Enables platform-owned remote config reads for every satellite/workload service. |
| `config.providers.tenantConfigDb.enabled` | `false` | Disables direct tenant-config DB reads on satellites so platform remains the config authority. |
| `issuerPipeline.existingSecret` | `""` | Required Secret name for issuer pipeline encryption and blind-index keys. |
| `services.federation-console.enabled` | `false` | Enables the operator (PLATFORM) Federation Console runtime on the operator host. |
| `services.federation-console-tenant.enabled` | `false` | Enables the tenant (TENANT) Federation Console runtime on tenant hosts. |
| `federationConsole.clientId` | `federation-console` | Public authorization-code client with required PKCE. It exchanges the operator's token for an `enterprise-platform` token (operator delegation, `platform-admin`, no provisioning). |
| `license.installationId` | `""` | Optional explicit runtime pin to a known installation id. Leave empty for first-run setup; the protected bundle supplies the installation id. If set, it must match the installed license claims. |
| `networkPolicy.enabled` | `true` | Renders service ingress/egress NetworkPolicies. |
| `networkPolicy.secretProviderEgress.enabled` | `true` | Enables platform-only egress to the mandatory Tier-0 KMS and provider endpoints. Pin in-cluster providers with selectors or external services with CIDRs where possible; an empty peer set permits only the configured ports and still relies on the runtime HTTPS/DNS/IP policy. |
| `networkPolicy.secretProviderEgress.ports` | `[443]` | TCP ports available to provider clients when provider egress is enabled. |
| `gateway.enabled` | `true` | Renders the single-port customer Gateway and HTTPRoutes. |
| `ingress.legacy.enabled` | `false` | Keeps legacy per-service Ingress off by default. |
| `serviceMonitor.enabled` | `false` | Renders Prometheus Operator ServiceMonitors. |
| `opentelemetry.enabled` | `false` | Renders OTLP exporter environment variables. |

## Optional Email

Email is disabled unless `email.enabled=true`. When enabled, configure the
shared default account once, independently of topology:

```yaml
email:
  enabled: true
  routing:
    defaultAccountId: default
  accounts:
    default:
      transportId: smtp
      fromAddress: notifications@example.com
      fromName: VDX Notifications
      smtp:
        host: smtp.example.com
        port: 587
        username: mailer
        useStarttls: true
        useSsl: false
```

The chart never accepts or renders an SMTP password. If `username` is set,
the password is a resource-bound `smtp-password` secret managed through the
email account and secret-management APIs. For an internal relay, add its exact
`host:port` to `email.allowedPrivateDestinations`; this is an explicit security
exception and does not permit loopback, link-local, or arbitrary private
destinations. The chart does not deploy or assume Mailpit. Any Mailpit test
must be installed and configured as an explicit email environment choice, in
either topology.

## Service Values

Each service is configured under `services.<name>` where `<name>` is `platform`, `tenant-kms`, `did`, `tenant-as`, `wallet-unit`, `wallet-interaction`, `wallet-onboarding`, `issuer`, `verifier`, `admin-console`, or `business-wallet`.

| Value | Purpose |
| --- | --- |
| `enabled` | Enable or disable the service. |
| `image` | Image repository name under `global.imageRegistry`, or under `global.walletImageRegistry` for the wallet workloads. |
| `replicas` | Deployment replica count. |
| `restPort` | Internal container and Kubernetes Service REST port. Leave the default unless your OEM, MSP, or EDK distributor supplies an override; it is not a customer endpoint. |
| `publicIngress` | Legacy per-service ingress settings. Disabled by default; customer deployments use the Gateway. |
| `internalIngress` | Legacy internal ingress settings for private administrative/API endpoints. Disabled by default. |
| `resources` | Container requests and limits. |
| `env` | Extra container environment variables. |

Default backing components:

| Component | enabled | image | Backing responsibility |
| --- | --- | --- | --- |
| `platform` | `true` | `enterprise-platform` | Setup, license activation, platform admin/config, and platform authorization server |
| `tenant-kms` | `true` | `enterprise-tenant-kms` | Tenant key material and KMS command handling |
| `did` | `true` | `enterprise-did` | DID resolver and `did:web` hosting behind the tenant gateway |
| `tenant-as` | `true` | `enterprise-tenant-as` | Tenant OAuth2 authorization server behind the tenant gateway |
| `blob` | `true` | `service-data` | Tenant blob and theme data behind the tenant gateway |
| `wallet-unit` | `false` | `vdx-wallet-unit` | Server-side wallet-unit lifecycle and policy-gated wallet-key commands |
| `wallet-interaction` | `false` | `vdx-wallet-interaction` | Headless wallet interaction runtime for issuer/verifier wallet protocol flows |
| `wallet-onboarding` | `false` | `vdx-wallet-onboarding` | Managed wallet IDV, profile activation, readiness, and wallet-unit provisioning |
| `issuer` | `true` | `enterprise-issuer` | OID4VCI issuer routes behind the tenant gateway |
| `verifier` | `true` | `enterprise-verifier` | OID4VP verifier routes behind the tenant gateway |
| `admin-console` | `true` | `admin-console` | Platform operator UI on the platform host |
| `admin-console-tenant` | `true` | `admin-console` | Tenant-only UI and testing console on registered tenant hosts |
| `federation-console` | `false` | `federation-console` | Operator Federation UI and BFF at `/federation-console` on the operator host |
| `federation-console-tenant` | `false` | `federation-console` | Tenant Federation UI and BFF at `/federation-console` on tenant hosts |
| `business-wallet` | `false` | `vdx-business-wallet-web` | Business wallet web frontend on tenant hosts at `/wallets` |

The wallet workloads (`wallet-unit`, `wallet-interaction`, `wallet-onboarding`
and `business-wallet`) resolve their images from `global.walletImageRegistry`.
Set it to the registry that holds the wallet images before you enable one of
them. Rendering fails when a wallet workload is enabled and the value is empty
or contains `edk-docker`.

Customer deployments use one public Gateway. Tenant KMS, DID, tenant-AS,
wallet-unit, wallet-interaction, wallet-onboarding, issuer, and verifier remain
backing workloads behind `platform.<baseDomain>` and `<tenant>.<baseDomain>`
host/path routes. Enable `wallet-onboarding` together with wallet-unit and
wallet-interaction when the managed-wallet profile is hosted in this release;
the default keeps it disabled for installations that use an external onboarding
provider. The edge browser frontend remains a separately deployed client.
Kubernetes uses the workload health endpoints inside the cluster. Do not
publish those endpoints as customer routes.

## East-West Service Identity

The chart renders internal service identity from one `serviceIdentity` contract
plus the product-neutral service-identity catalog in
`files/service-identity-catalog.yaml`. That catalog owns receiver audiences,
default/extra STS audiences, and peer edges; the same file is vendored into VDX
Helm and the frontend BFF. There is no `eastWest.*` audience helper family and
no customer-editable `serviceIdentity.audiences` object.

| Value | Purpose |
| --- | --- |
| `serviceIdentity.internalClientExistingSecret` | Secret containing the distinct confidential-client secrets used by internal service clients. |
| `serviceIdentity.clientSecretKeys.<role>` | Key in that Secret for one satellite client. Defaults match `<client-id>-client-secret`. Satellites still read the env name `EDK_INTERNAL_CLIENT_SECRET`. |
| `serviceIdentity.clientIds.<service>` | OAuth client id each satellite presents to the platform AS for client-credentials service tokens. |
| `serviceIdentity.serviceIds.<service>` | Local workload label used to select and configure the service credential. It is not transmitted as identity metadata. |

These values drive platform internal OAuth clients, platform and receiver
validated-workload bindings, and satellite service-token credentials. Catalog
audiences are protocol identifiers shared with source-level STS and
tenant-registration contracts; the chart does not expose audience overrides.

Distributed installs also split **identity-ready** from **serving-ready**.
`*-platform-identity` / `*-tenant-kms-identity` publish not-ready addresses
because Kubernetes has one Ready bit gated on `/ready`; serving Services do not.
Tenant-KMS dials `*-platform-identity` for token, JWKS, and gRPC. Issuer,
verifier, DID, tenant-AS, wallets, and the admin console keep the serving
`*-platform` Service.

`grpc.authMode` defaults to `service-jwt`: application JWT on plaintext gRPC, not
mTLS. SPIFFE is a later identity root and is not required for this chart.

The receiver expected audience, route-requested audience, client default, and
additional allowlist are different controls. The receiver validates its
canonical `enterprise-<role>` audience. A caller route requests that value with
`serviceTokenAudience`. The platform AS uses the internal registration key
`default-access-token-audience` when a `client_credentials` request omits an
audience and permits a non-default explicit target only through
`allowed-access-token-audiences`. The validated JWT client id is also bound to
the configured local workload label.

The chart renders this fixed registration matrix:

| Caller | Client/service binding | Default | Allowed additional audiences |
| --- | --- | --- | --- |
| tenant-KMS | `clientIds.tenant-kms` / `serviceIds.tenant-kms` | `enterprise-platform` | none |
| wallet-unit | `clientIds.wallet-unit` / `serviceIds.wallet-unit` | `enterprise-platform` | none |
| tenant-AS | `clientIds.tenant-as` / `serviceIds.tenant-as` | `enterprise-platform` | `enterprise-tenant-kms` |
| DID | `clientIds.did` / `serviceIds.did` | `enterprise-platform` | `enterprise-tenant-kms` |
| issuer | `clientIds.issuer` / `serviceIds.issuer` | `enterprise-platform` | `enterprise-tenant-kms`, `enterprise-tenant-as` |
| verifier | `clientIds.verifier` / `serviceIds.verifier` | `enterprise-platform` | `enterprise-tenant-kms`, `enterprise-wallet-interaction` |
| wallet-interaction | `clientIds.wallet-interaction` / `serviceIds.wallet-interaction` | `enterprise-platform` | `enterprise-wallet-unit` |
| wallet-onboarding | `clientIds.wallet-onboarding` / `serviceIds.wallet-onboarding` | `enterprise-platform` | `enterprise-tenant-kms`, `enterprise-wallet-unit`, `service-email` |

An audience-free client-credentials request is valid only when its default is
nonblank. Exactly one requested audience is valid only when it equals the
default or is in the explicit additional allowlist. Missing defaults, multiple
or duplicate targets, and unregistered targets return HTTP 400
`invalid_target`. Do not repeat the default in the additional allowlist.

The chart now rejects a deployment with enabled satellite services when
`serviceIdentity.internalClientExistingSecret` is empty. It also rejects
platform/tenant-KMS deployments without `keystore.existingSecret`, and rejects
KMS-consuming services when `services.tenant-kms.enabled=false`. These are
render-time errors so an incomplete release cannot reach the tenant-registration
path with missing service Authorization headers.

Render-time validation cannot query the target namespace. When a configured
Secret name does not exist, Kubernetes leaves affected pods in
`CreateContainerConfigError` with `secret "<name>" not found`. When the Secret
exists without the configured key, events report `couldn't find key
<client-secret-key>` or `couldn't find key keystore-password`. Inspect events
with `kubectl get events --namespace <namespace>
--sort-by=.metadata.creationTimestamp`; do not print Secret values into
diagnostic logs. Correct the Secret through the cluster's secret-management
mechanism and restart affected Deployments after changing data under an existing
Secret name.

Internal identity headers are never authority. A receiver derives tenant,
principal, and workload identity exclusively from a cryptographically validated
JWT. Legacy `X-Tenant-Id`, `X-Principal-Id`, and `X-Service-Id` metadata is
discarded and cannot override or supplement token claims.

DID, tenant-AS, issuer, and verifier use this contract for routed KMS commands.
Issuer and verifier use it for wallet-interaction calls, and wallet-interaction
uses it for wallet-unit calls. Their inbound bearer is addressed to the
route-only service, so the route asks the platform STS for a fresh workload JWT
addressed to the peer receiver audience instead of forwarding that inbound
bearer. During tenant-AS signing-key provisioning, the inbound platform JWT is
addressed to the tenant-AS provisioning endpoint and is terminated there; the
AS-to-KMS hop uses the `tenant-as-service` confidential client to mint the
tenant-KMS audience token.

A route-level `serviceTokenAudience` or
`preferServiceTokenOverSessionBearer=true` is an explicit workload-auth
requirement. A missing provider or token fails closed; the caller cannot fall
back to a session bearer, delegation, or anonymous transport. Likewise, setting
only some of `server.service-identity.token-endpoint`,
`server.service-identity.client-id`, and
`server.service-identity.client-secret` is an invalid partial identity, not a
disabled identity.

`platform.externalBaseUrl` is the canonical platform public origin and token
issuer. The chart renders platform `EXTERNAL_BASE_URL` and
`EDK_PLATFORM_PUBLIC_URL` from that value and fails rendering if
`platform.bootstrap.issuer` differs.

## Database Boundary

The platform database and tenant workload database are separate trust
boundaries. The platform database contains tenant registry, routing, public
endpoint, license/setup, platform configuration, and platform-AS state. The
tenant database contains runtime tenant workload state, with the default chart
using one schema per tenant inside that tenant database.

It is acceptable for both databases to run on the same managed PostgreSQL server
or database operator, but only as two database names with separate Secrets and
separately constrained access. Do not configure `database.platform.name` and
`database.tenant.name` to the same value. Do not mount platform database
credentials into tenant-KMS, DID, tenant-AS, issuer, or verifier pods. Do not
mount tenant database credentials into the platform pod.

Trust-domain persistence uses the shared AppScope `DatabaseRouter` and the
explicit tenant id on each repository operation. Its physical placement and
isolation therefore follow the existing `database.tenants.*` configuration;
there is no trust-domain-specific database value or fallback. Keep the tenant
database credentials and isolation settings available to every service that
owns tenant-scoped persistence.

## Domain, Gateway, and TLS

The chart assumes one base domain for the installation. Set
`global.platformBaseDomain` to that base domain, then publish:

- `platform.<baseDomain>` for the platform/operator host.
- `*.<baseDomain>` for tenant hosts.

Tenant resolution is based on the inbound Host header. Gateway controllers,
Ingress controllers, ALBs, CDNs, and service meshes in front of the chart must
preserve the public Host header when forwarding to the services.

For TLS, use a wildcard certificate for `*.<baseDomain>` plus the platform host,
or individual certificates for every host. Wildcard TLS is the recommended
production model because onboarding a tenant only requires DNS and tenant
registration, not per-tenant certificate issuance. Public CAs such as Let's
Encrypt can be used; for cert-manager and Let's Encrypt wildcard certificates,
configure DNS-01 validation.

`gateway.tls.mode` selects where the certificate lives: `secret` references an
existing wildcard TLS Secret, `certManager` delegates issuance to a
cert-manager ClusterIssuer, and `external` is for installations where TLS
terminates outside the cluster (a corporate load balancer or edge proxy that
owns the wildcard certificate). With `external` the Gateway serves plain HTTP
on port 80, needs no in-cluster certificate, and `httpRedirect` is ignored
because the external front owns the redirect; that front must preserve the
Host header and set `X-Forwarded-Proto: https`. See
`examples/gateway-external-tls-values.yaml`.

The single-port Gateway API model is enabled by default with
`gateway.enabled=true` and `ingress.legacy.enabled=false`. Customer-visible
ingress is limited to platform and tenant host/path routes; admin REST and
workload health endpoints must stay private or protected.

The Gateway has an exact `https-platform` listener for the operator host and a
separate wildcard `https` listener for tenant/satellite hosts. Platform routes
attach only to the exact listener; instance testing-console routes attach only
to the wildcard listener. The listener names are a stable contract across all
TLS modes (with `external` they carry HTTP), so HTTPRoutes attached by
`sectionName` keep working regardless of where TLS terminates.

### Admin console

The chart runs the same Next.js image twice under `/admin-console`.
`admin-console` is the platform persona and receives the platform BFF
credential; `admin-console-tenant` is the tenant persona and deliberately
receives no platform client id or secret. Exact platform-host and wildcard
tenant-host HTTPRoutes always target different Services.

Tenant hosts also retain the canonical public page
`/testing-console/{kind}/{instanceId}`. A page-only `URLRewrite` maps
`/testing-console` to `/admin-console/testing-console`; a separate rule forwards
only `/admin-console/api/oid4vci/v1/testing`,
`/admin-console/api/oid4vp/v1/testing`, `/admin-console/api/portal-oauth`,
required Next/public assets, and health. Both the Gateway route and
the application host guard enforce the allowlist; the backend endpoint registry
then validates the exact instance origin and disabled/public/AS-protected mode.
The tenant runtime validates the exact registered host before OAuth and rejects
platform-management routes even though the complete tenant UI now uses the
same `/admin-console` path.

The server obtains a dedicated `admin-console-portal-bff` client_credentials
token with the single `bff.oauth` scope and
`application-bff-oauth-client` audience. Its client secret comes from
`portalBff.existingSecret`; it is never included in browser configuration. The
platform backend provisions and startup-validates distinct A256GCM and HMAC key
aliases under `portalBff.kms`. The exact internal platform HTTP origin is passed
through the server-only allowlist; arbitrary insecure HTTP destinations remain
rejected.

On the Gateway API path the platform `/admin-console` PathPrefix route is more
specific than the platform service's `/` catch-all, so `/admin-console/*` routes
to the operator console while everything else falls through to the platform.
The wildcard listener sends the same prefix to `admin-console-tenant`. Its
HTTPRoute keeps the public-page rewrite in its own rule so it cannot alter the
direct support paths described above. There is no
`/admin-console/testing` compatibility alias.

Use `gateway.platformAccess.routeAnnotations` to attach a controller-specific
IP-allowlist/WAF policy to every exact-platform HTTPRoute without affecting the
public wildcard tenant listener.

See `examples/admin-console-values.yaml`.

## Security Defaults

The chart defaults to:

- non-root UID/GID `10001`
- `readOnlyRootFilesystem: true`
- dropped Linux capabilities
- runtime default seccomp profile
- `/tmp` backed by an `emptyDir`
- REST auth enabled
- JWT auth environment wiring enabled
- NetworkPolicies enabled

Production values should set non-empty JWT issuer, JWKS URI, and audience values.

## Render Tests

Run from the deployment repository:

```powershell
helm template edk-enterprise .\helm\edk-enterprise `
  -f .\helm\edk-enterprise\examples\shared-postgres-values.yaml
```

The render suite covers default REST deployment, pull secrets, single-port
Gateway/HTTPRoute rendering, no legacy public service hosts, KMS internal-only
behavior, platform/KMS-only gRPC receiver rendering, external Postgres secret
wiring, resource/security defaults, NetworkPolicies, ServiceMonitor, and
OpenTelemetry values.

## WeBuild TS 119 612 trust-domain configuration

The chart exposes `trustDomainBootstrap` as operator metadata and secret
wiring only. It does not run an install hook or Job that mutates the
platform-owned Trust Domain API. This is intentional because an authenticated
credential and current ETags are not safely available during every Helm
install or upgrade.

Copy `examples/webuild-trust-domain-values.yaml`, fill it with the real
operator-supplied values, and provide the credential through the referenced
existing Secret or a protected runtime file. Then run the shared command from
the deployment checkout:

```bash
node customer/edk/scripts/configure-webuild-trust-domain.mjs
```

The canonical API is version `0.1.0` at `/api/trust-domain/v1`. The EU source
accepts only its explicit enabled flag. The WeBuild source is a custom ETSI TS
119 612 XML LoTL with an HTTPS URL, matching allowed host, scheme identity, and
pinned signer-anchor IDs. The command creates, validates, and activates in
three separate requests and never activates a candidate whose validation did
not succeed. TS 119 602 LoTE profiles are not accepted by this path.
