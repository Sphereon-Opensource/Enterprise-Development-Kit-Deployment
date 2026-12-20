# Operating the distributed EDK kit

Use the [installation instructions](../README.md) for registry credentials,
licence setup, generated key material and backups. These examples change the
capacity of an installed release without changing the product version.
Production release upgrades still require their release evidence and any
documented transitions.

## Choose the installation inputs

| Decision | Docker Compose | Kubernetes |
| --- | --- | --- |
| Release and tenant domain | `EDK_TAG` and `EDK_PLATFORM_BASE_DOMAIN` in the protected site environment | `global.imageTag` and `global.platformBaseDomain` in a copy of [customer-site.yaml](../helm/edk-enterprise/examples/customer-site.yaml) |
| Public routing | One gateway overlay matching DNS and TLS | Set the installed GatewayClass and reference the wildcard TLS Secret |
| Database and custody | Separate PostgreSQL servers and generated credentials, named volumes and per-role key directories | Separate PostgreSQL servers, matching policy selectors, existing Secrets and a stable installation ID |
| Capacity | Choose a single native scale flag or a persistent override | Choose static replicas or an HPA per eligible role |

Issuer and verifier share the credentials image. DID and blob share the
service-data image. Each starts its own role-specific executable with private
configuration, workload identity and role grants. The platform is the only
application on the platform database network. The tenant KMS stays private.
Publish only the selected tenant protocol and authenticated API routes. Keep
internal gRPC, STS, administration, metrics and readiness listeners out of
public DNS and ingress.

The verifier can resolve a hosted tenant's public `did:web` document through
the DID service on its REST port. Keep the original public host and DID when
routing internally. This uses the existing verifier to DID network policy
and grants no KMS access or new token audience. External issuers still need
their own reachable, trusted endpoints. Do not disable TLS validation.

The production profile here runs separate processes. A shared image by
itself does not colocate roles. Keep the legacy monolith out of this deployment.

### Compose secrets and external inputs

The two site decisions above remain necessary even when a secret manager
provides every value. Keep the default `EDK_SECRET_AUTHORITY_ROOT` pointing
at the generated authority directory or set the actual protected path.
Run the two generation steps in the [kit README](../README.md) once per
installation. The second step appends missing variables to `.env`. To supply
existing credentials, add one assignment per name before running it.

| Purpose | Generated secret variables |
| --- | --- |
| Database owners | `EDK_PLATFORM_DB_PASSWORD`, `EDK_TENANT_DB_PASSWORD` |
| Tenant runtime | `EDK_TENANT_RUNTIME_DB_PASSWORD` |
| Secret management | `EDK_SECRET_MANAGEMENT_ADMIN_DB_PASSWORD`, `EDK_SECRET_MANAGEMENT_TENANT_DB_PASSWORD`, `EDK_SECRET_MANAGEMENT_PLATFORM_SERVING_DB_PASSWORD`, `EDK_SECRET_MANAGEMENT_PLATFORM_RUNTIME_DB_PASSWORD`, `EDK_SECRET_MANAGEMENT_TENANT_RUNTIME_DB_PASSWORD` |
| Software keystores | `EDK_KEYSTORE_PASSWORD` |
| Platform STS client | `EDK_INTERNAL_CLIENT_SECRET_PLATFORM` |
| Tenant workload STS clients | `EDK_INTERNAL_CLIENT_SECRET_TENANT_KMS`, `EDK_INTERNAL_CLIENT_SECRET_TENANT_AS`, `EDK_INTERNAL_CLIENT_SECRET_DID`, `EDK_INTERNAL_CLIENT_SECRET_BLOB`, `EDK_INTERNAL_CLIENT_SECRET_ISSUER`, `EDK_INTERNAL_CLIENT_SECRET_VERIFIER` |
| Admin console | `EDK_ADMIN_CONSOLE_WORKLOAD_CLIENT_SECRET` |
| Issuer pipeline | `EDK_PIPELINE_MASTER_KEK`, `EDK_PIPELINE_BLIND_INDEX_KEY` |
| SCIM quarantine | `EDK_SCIM_QUARANTINE_ENCRYPTION_KEY` (independent 32-byte standard base64 key) |
| Federation sessions and database | `EDK_FEDERATION_SESSION_ENCRYPTION_KEY`, `EDK_OIDFED_DB_PASSWORD`, `EDK_OIDFED_RUNTIME_DB_PASSWORD` |

The four additional coordinates in `window.env` are
`SECRET_AUTHORITY_CENTRAL_PERMIT_SIGNING_KEY`,
`SECRET_AUTHORITY_CENTRAL_ASSERTION_VERIFICATION_KEYS`,
`SECRET_AUTHORITY_SATELLITE_ASSERTION_SIGNING_KEY` and
`SECRET_AUTHORITY_SATELLITE_PERMIT_VERIFICATION_KEYS`. Keep the corresponding
key files under the protected directory. Do not mount another role's private
assertion key. Keep registry access, TLS certificates and signing keys, the
licence bundle, optional cloud credentials and backups outside version control.
The generator supplies none of those external inputs.

## Before admitting concurrent verifiers

Use an isolated installation first. Match the exact image digest, shared
PostgreSQL storage, tenant policy and callback configuration to the target.
Check that a pending presentation can finish on a different replica, that
only one terminal state and one logical callback are recorded, and that
delivery recovers after a worker stops. Check tenant isolation and live
configuration changes on every replica. Record evidence with the approval
for that release. A green health check alone cannot establish these properties.

Keep the platform, tenant KMS and volume-backed single writers at one.
Never add a role to the approval list just to make a render pass.

## Compose capacity

From the `compose` directory, keep the same project, environment and gateway
as the original installation. Set `EDK_CREDENTIALS_IMAGE_DIGEST` in the
protected environment to the approved `sha256:` digest. Use the same value
for issuer and verifier. This example uses a previously rendered public
certificate overlay. Adapt that one filename for your installed gateway.

~~~bash
base=(-f docker-compose.yml -f docker-compose.public-cert.yml)
ha=("${base[@]}" -f docker-compose.verifier-ha.yml)
docker compose "${ha[@]}" config --quiet
docker compose "${ha[@]}" up -d --wait --no-deps enterprise-issuer enterprise-verifier
docker compose "${ha[@]}" up -d --wait --no-deps --scale enterprise-verifier=3 enterprise-verifier
docker compose "${ha[@]}" ps enterprise-verifier
~~~

The first step may replace the original verifier. Schedule that change before
serving traffic. The overlay selects the HA runtime at one replica already,
checks `/ready` and allows 60 seconds for shutdown. To keep capacity in files
instead, use `docker-compose.verifier-three.yml` in place of
`docker-compose.verifier-ha.yml` and omit the scale flag. Check the resolved
replica count with the installed Compose CLI before applying. Avoid the
single-instance `docker-compose.loopback-probes.yml` overlay when scaling.

Verify three different container IDs, each ready on the internal service
port. Exercise the gateway with independent sessions and check backend
observations for each ID. Compose DNS and the file-provider gateway address
the logical service. Health-aware balancing, draining and host failover must
be demonstrated separately for the selected gateway. A single Compose host
cannot survive loss of that host.

To return to one, drain pending work, remove any persistent three-replica
override and run the following with the HA overlay still active.

~~~bash
docker compose "${ha[@]}" up -d --wait --no-deps --scale enterprise-verifier=1 enterprise-verifier
docker compose "${ha[@]}" ps enterprise-verifier
~~~

## Kubernetes network prerequisites

Select a CNI that enforces both ingress and egress NetworkPolicy on the
target nodes. The presence of NetworkPolicy objects in the API proves only
that the objects were accepted. Validate enforcement on the actual cluster
before exposing a tenant. Keep the two PostgreSQL servers on separate
addresses. Standard network policies cannot distinguish two database names
behind the same IP and port.

- Match the actual gateway controller namespace and pod labels. Check the
  controller's route status, TLS chain and hostname preservation. Verify
  internal gRPC, STS, tenant KMS and metrics remain private.
- Match the actual DNS resolver destinations, tenant database endpoints,
  platform database endpoints and approved external integrations. Use
  destination selectors or tightly scoped private CIDRs appropriate to
  the installed CNI's Service translation behavior.
- Independently restrict platform database ingress at the database network
  or firewall. Permit the platform only. Check for additive policies that
  could grant unintended access. Database roles and separate credentials
  remain necessary alongside network enforcement.
- From the platform verify both required database paths. From every tenant
  workload verify the tenant database path succeeds and the platform path
  fails at TCP connection time. Test both the Service address and direct
  destination IPs, including after a rollout. A failed hostname lookup or
  database password check alone does not establish isolation.

If these checks fail, keep production traffic off the cluster. The private
development option below uses a loopback-only listener and cannot validate
CNI behavior.

## Kubernetes capacity

Use the same namespace and release as the original installation. Pin the
shared family in `global.imageDigests.edk-credentials`. Keep the site's
reviewed `availability.verifiedHaRoles` list separate from the examples.
It must include `verifier` before using either capacity overlay. Once
approved, even a one-replica rollout can run two processes temporarily.
The chart derives `VERIFIER_HA_MODE` and uses a rolling update with one
surge pod and zero unavailable pods. Reserve surge capacity before starting.

For static capacity choose `verifier-three.yaml`. For autoscaling choose
`verifier-ha-values.yaml` instead. The latter requires a working metrics
API, positive resource requests and at least two eligible nodes. It sets
two to four replicas, a 75 percent CPU target, a disruption budget and
hostname spread. Check cluster support for `minDomains`. The HPA owns
replicas, so its Deployment omits `spec.replicas`. Remove any static count
when switching ownership. Exclude that field from competing GitOps drift
correction. Watch the live count during the initial handover.

~~~bash
chart=./helm/edk-enterprise
release=sphereon-edk-enterprise
capacity=verifier-three.yaml
values=(-f ./customer-values.yaml -f "$chart/examples/$capacity")
helm lint "$chart" "${values[@]}"
helm template "$release" "$chart" -n edk "${values[@]}" | kubectl apply --dry-run=server -f -
helm upgrade "$release" "$chart" -n edk "${values[@]}" --wait --timeout 15m
selector="app.kubernetes.io/instance=$release,app.kubernetes.io/component=verifier"
kubectl -n edk get deploy,pod,svc -l "$selector" -o wide
kubectl -n edk get hpa,pdb
~~~

Check the Service's ready EndpointSlices and the Gateway's accepted route
status. Verify the selected replicas use one image digest, distinct pod
UIDs and the expected role ServiceAccount. A disruption budget governs
voluntary eviction. It cannot provide readiness or restore a failed node.
After a loss, repeat the pending-request and callback checks before calling
the rollout healthy. To downscale, remove the HPA overlay and choose a static
count in the same Helm release. Keep the approval until all overlapping pods
have drained. Restore the last reviewed site and capacity inputs if readiness
or business checks fail. Never reverse an incompatible database transition.

## Optional isolated Kubernetes evaluation

Prefer an external private platform database with enforced network controls.
On a single-node diagnostic cluster without policy enforcement, the chart
can instead run PostgreSQL on the platform pod's loopback interface. This
option requires a distributed dev installation, private port-forwarded
access with Gateway and legacy Ingress disabled, and Kubernetes 1.29 or later
with native sidecars. Keep the tenant PostgreSQL server separate.

Prepare a **dedicated, initially empty** writable ReadWriteOnce claim named
`platform-pgdata`. The volume must support the pod's filesystem group.
Use a trusted ConfigMap containing the supplied role initializer. Create it
in the release namespace from the kit root.

~~~bash
kubectl -n edk create configmap platform-roles --from-file=compose/postgres-init/10-secret-management-roles.sh
~~~

Apply these values after the [local example](../helm/edk-enterprise/examples/local-docker-desktop-values.yaml).
Keep the existing platform database Secret and scoped role passwords.

~~~yaml
database:
  platform:
    host: 127.0.0.1
    port: 5432
  localPlatformPostgres:
    enabled: true
    existingClaim: platform-pgdata
    initConfigMap: platform-roles
~~~

The platform pod starts PostgreSQL before the application. No Kubernetes
Service exposes that database. Check `SHOW listen_addresses` on the platform
database, then verify the platform pod IP rejects port 5432 from a tenant
workload while the tenant database accepts that workload's connection.
The dedicated claim remains outside the release. Preserve it until the
diagnostic data can be discarded. This profile cannot prove network policy,
high availability, multi-node placement, or automatic database failover.

## Workload identity

For Kubernetes use the [chart instructions](../helm/edk-enterprise/README.md).
For the optional Compose profile see [SPIFFE and verifier placement](compose-spiffe.md).
Verify the trust domain, namespace, role-specific ServiceAccounts, registration
owner, Workload API socket and platform-only STS signing key. Test a valid
role and a denied cross-role call, rotate an SVID and repeat on a replacement
pod. Keep explicit authorization for each tenant, command and audience.
Turning on workload identity does not remove independent OAuth client,
database or secret-authority requirements. The standard Compose files use
service JWTs. Do not label such a run SPIFFE acceptance.
