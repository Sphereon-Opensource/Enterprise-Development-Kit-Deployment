# Distributed EDK diagnostic evidence, 18 December 2026

This run exercised the customer kit on Docker Desktop with local diagnostic
JVM images and a protected QA licence. It used the real image entrypoints and
the service-JWT profile. The results are local engineering checks. Production
scale approval, public TLS, cross-node failover, SPIFFE and HPA acceptance
require their own evidence.

## Image identities

| Backend | Observed SHA-256 |
| --- | --- |
| Platform | `151cf57d971332dacba691f78db3b7661ce82f5e3cdaef049f37f51d26e216ba` |
| Tenant AS | `6f9da9e293646a48ed2c5d0b2c51f30b08dd4836791a1bd52a91b7b42f3dc03e` |
| Tenant KMS | `08ba22b0bd4ad776e7522cf95554ba8ef63e7ad09cc67e0176824cf7171d5544` |
| Issuer and verifier | `928177db8e8745b992c7f0f053482dd9bc71de789000851d029e61fca232f4a4` |
| DID and blob | `84cd94de96a543ac7624daabe52433eeedee99b5560c0fd40f54da91ed754b8c` |

Both installations used separate role processes, databases and fresh
secret-authority keys. Local image references replaced registry pulls.
The platform diagnostic build used a local alias with identical image ID.
The QA root was mounted read-only. Only the platform received its QA token.
The two consoles and shared gateway were outside these backend checks.

## Compose

Docker Compose 5.8.1 used the native base and verifier HA overlay plus a
private diagnostic overlay for the five image IDs, QA file mounts, JVM
limits and dynamic loopback-only probes. The project was
`vdx-cust-w1-01a279cd`. The two PostgreSQL volumes survived a Docker Desktop
interruption. The following describes the measured run after recovery.

- The same two onboarded test tenants remained active. An earlier onboarding
  attempt exposed a missing tenant-scoped platform client. Both tenants
  registered after adding that registration and aligning the caller and STS.
- At one verifier, both tenants produced signed authorization requests on
  container `3c00c8fa3310`. The native scale command added `e25c95dcc045`
  and `7f0197b7c993` without restarting the first.
- Three replicas served requests from both tenants. A controlled audience
  change and its restoration reached all three. The second tenant retained
  its original audience during each check.
- A targeted SIGKILL terminated `7f0197b7c993` with exit 137 at 04:26:34 UTC.
  Both survivors immediately served both tenants. Reapplying the same count
  restored all three. Downscaling returned to the original healthy verifier.
- The configuration contained 1,126 tenant property rows. The last update
  stayed at 04:24:42.543993 UTC across scale-up and 04:26:20.903587 UTC
  from the intentional restoration through replica loss and downscale.
  The dedicated projection-revision table was empty on these images.
- At 04:34:56 UTC the registry had one live instance, six prior identities
  explicitly stale, and four enabled verifier provider features. The stable
  logical feature hash was
  `4d431f3debdc8e11771b2d422c5b7002a99406271ec8eed076388cff569cd012`.
  This proves process-level availability and tenant-scoped request generation.
  It does not prove callback delivery or a complete presentation.

Equivalent native commands, with the original protected files present, were

~~~bash
dc=(docker compose --project-directory compose --env-file "$RUN/.env" -p vdx-cust-w1-01a279cd
    -f compose/docker-compose.yml -f compose/docker-compose.verifier-ha.yml -f "$RUN/test.json")
"${dc[@]}" up -d --no-deps --no-build --pull never --scale enterprise-verifier=3 enterprise-verifier
"${dc[@]}" up -d --no-deps --no-build --pull never --scale enterprise-verifier=1 enterprise-verifier
~~~

## Signed presentation and callback checks on fresh Compose data

A second run reused the project name and the five image IDs above after
the previous project and its volumes had been removed. The operator
registered two new disposable tenants. The status-only callback receiver
ran as an unprivileged user on the project's application network with a
read-only root filesystem, a read-only script and no published port.

The verifier first failed to resolve the issuer DID on the QA DNS domain.
Configuring `east-west.tenant-did.base-url` to the existing DID REST service
fixed that step. The mounted verifier settings matched the customer
configuration apart from comments and ordering of the top-level section.
Requests to `/.well-known/did.json` returned HTTP 200 and the exact public
DID for each enrolled Host. An unknown tenant under the same base domain
and the enrolled slug on an unrelated domain each returned HTTP 409.
No additional service token audience or network grant was required.
The Helm counterpart was rendered and checked against both NetworkPolicies
after the Kubernetes run.

The original status-bearing credential progressed to status lookup and
failed closed. The QA tenant did not have a DNS route or a trusted
certificate at the existing edge. No DNS, TLS or trust policy was changed.
The separately issued `BusinessHolderE2E20260824` profile completed a
signed presentation on verifier `ead17beada4c` with HTTP 200 and a callback.
This result leaves successful public status-list retrieval open.

The same native scale command added verifier `e87a2474c769` without
restarting the first. Both used the same credentials image listed above.

| Exercise | Result |
| --- | --- |
| Cross-replica presentation | The first verifier created the request, the second returned the signed request object and the first accepted the signed response with HTTP 200. Both replicas read the same terminal result. |
| Two concurrent submissions of one fresh signed presentation | One HTTP 200 and one HTTP 409, with one observed success callback and no further delivery during 22 seconds. |
| Receiver returns HTTP 503 once | The runtime retried and received HTTP 200 with the same delivery ID and update timestamp. Both replicas retained the verified result. |
| EuPid with an unreachable public status list | HTTP 400 with `validation_failed`, no verified data and one error callback accepted with HTTP 200. |

### Sender loss before callback acknowledgement

The receiver exclusively created and synced a file keyed by the SHA-256
digest of the delivery ID before withholding the HTTP reply. Its record
contained only a synthetic run digest and the update timestamp. The test
matched the expected run digest and callback peer against the two healthy
verifier container IDs, project, role, image ID and app network addresses.
A targeted SIGKILL stopped only sender `e87a2474c769` at 05:03:02.646951 UTC
with exit 137. The receiver observed the socket close 466 ms after the
first attempt. The caller saw a connection reset and did not resubmit.
After 30.914 seconds from that attempt, `ead17beada4c`
redelivered with the same delivery ID and update timestamp. The receiver
identified the existing record and returned HTTP 200. The surviving
verifier reported a verified presentation. After a further 22 seconds,
exactly one ledger file matched the run digest and original delivery ID. This demonstrates at-least-once delivery with a deduplicating
receiver. Consumers must enforce idempotency for their own effects.

## Kubernetes

Helm 4.1.1 targeted Kubernetes v1.36.1 in the Docker Desktop context.
The release was `enterprise` in the same-named diagnostic project namespace
with UID `c6120f9c-806f-4087-9e8d-16381d1d8883`. The run checked that
UID and ownership label before operating on namespace resources.

The diagnostic values inherited `examples/customer-site.yaml`. They selected
the private dev mode, explicitly disabled Gateway and consoles, selected
local images with pull policy Never, limited each JVM to two CPUs and a
1 GiB heap, and referenced existing Secrets. The platform and tenant AS
used ports 18080 and 18083. An independently provisioned tenant database
Service and a private platform PostgreSQL sidecar used separate claims.
See [native deployment](native-deployment.md) for the diagnostic profile.

~~~bash
chart=helm/edk-enterprise
target=(--kube-context docker-desktop --namespace vdx-cust-w1-01a279cd)
inputs=(-f "$chart/examples/customer-site.yaml" -f "$RUN/kube/site.json")
helm lint "$chart" "${inputs[@]}"
helm install enterprise "$chart" "${target[@]}" "${inputs[@]}" --dry-run=server
helm upgrade --install enterprise "$chart" "${target[@]}" "${inputs[@]}" --wait=hookOnly --timeout 90s
~~~

Readiness was checked separately from Helm completion. The first deployment
required first-run licence setup over a loopback port-forward with the
configured operator Host. Setup status changed from 200 to 404 and platform
readiness from 503 to 200. All seven roles became ready. The first tenant
creation compensated because the issuer lacked the durable correlated-offer
store. Revision 2 supplied `kv.stores.oid4vci.rest.sessions` from the tenant
database and switched startup checks to zero-byte TCP connections.

| Revision 2 workload | Pod UID |
| --- | --- |
| Platform | `cbb11aae-d953-4666-bd0a-fc02ca64d0bc` |
| Tenant KMS | `87fa31d8-78fc-4b13-ba0d-f49e612eb9cc` |
| Tenant AS | `18bd7bd1-9acd-4bca-8462-59886d837fd1` |
| DID | `17600de5-c7f1-4e54-848b-d5a6158c7b37` |
| Blob | `7565f976-49dc-433c-9f0d-4f2f35466910` |
| Issuer | `300c21d0-a8ef-41d2-9f3b-263782e75813` |
| Verifier | `60ff9837-9968-4b06-81a9-ae522ef59f3a` |

All seven used dedicated ServiceAccounts with token automount disabled and
reported zero container restarts. No duplicate environment names were present.
Only the platform referenced the platform database Secret. Both revisions
reported `listen_addresses=127.0.0.1` for platform PostgreSQL. From each of
the six tenant roles, a TCP connection to the platform pod IP on 5432 failed
while the tenant database on 5432 accepted a connection. No Service exposed
the platform database. This result relies on the private loopback binding.

Both fresh tenants registered ACTIVE with their samples on revision 2.
The verifier emitted signed JARs before, during and after a temporary
tenant-scoped audience change. The control tenant was unchanged throughout.
The original verifier pod UID stayed fixed. Before the restart probe,
a read-only count showed three `oid4vp.authorization_session` entries
in each tenant's database KV store. No holder response was submitted.

Both controller restarts targeted only the verifier after checking the
namespace UID, Helm owner annotation, current pod UID, Recreate strategy
and singleton count. The command was

~~~bash
kubectl --context docker-desktop -n vdx-cust-w1-01a279cd rollout restart deployment/enterprise-verifier
~~~

The first restart was requested at 04:45:50 UTC. The replacement UID
`672207fe-351a-4ef6-9c7f-de301ca0b59b` became ready at 04:46:18 UTC
on the same image. During the transition the EndpointSlice reported both
ready and serving false. Each tenant retained four authorization-session
records. Attempting to retrieve an already fetched request returned 404.
A request URI is single-use. The test needed an unconsumed request to
measure continuation.

For the second restart each tenant supplied one consumed control URI and
one newly created, unfetched URI. Both tenants had six persisted records at
restart and after replacement. The restart was requested at 04:48:09 UTC.
The new pod UID `4e249641-078d-422d-9108-b482b715f398` became ready at
04:48:44 UTC on the same image, 35 seconds after the request. Each pending
URI returned 200 on its first fetch on the replacement and 404 on repeat.
Both consumed controls still returned 404. The registry showed only the new
instance active with unchanged logical features. A final network check from
that pod again showed platform PostgreSQL unreachable and tenant PostgreSQL
reachable. The test proves continuity of the pending request across bounded
singleton downtime. It does not cover holder submission or callback recovery.

The single-node cluster lacked Gateway API resources, a SPIFFE CSI driver,
SPIRE registrations and a metrics API. NetworkPolicy resources were present
without evidence of enforcement. Server-targeted upgrade dry runs correctly
rejected static three and the autoscaling overlay without verifier approval.
Only a single replica per role was deployed on Kubernetes.

## Separate portable1 image check

A fresh installation using the rebuilt JVMs reached first-run setup and
all seven roles reported healthy. This run stopped at the first disposable
tenant. The platform compensated the failed registration when the tenant
authorization server returned HTTP 500 for discovery. Its session-scoped
key manager eagerly requested `kms.encryption.wrap`, which had no server
implementation in the routed assembly. The tenant KMS route was present.
No local key fallback or wider workload grants were introduced.

At 05:31:08 UTC, before provisioning, verifier `4c8327775863` registered
with process nonce `a8759e73-08db-40b5-a93a-0fb3a03f7e91` and zero loaded
settings. This observation does not establish a settings revision. The
scale, signed callback and refresh results above belong to the earlier
image set. These portable1 images predate conditional KV deletion.

| Diagnostic role | SHA-256 |
| --- | --- |
| Platform | `388a225346c70177e4ccdc57e9e32050ce2a99f51266f3e78caec7fc197c54f6` |
| Tenant AS | `19558b7e5c71db048890c05f1290ea87b2783fffecc65c4475fdc920198b7f0c` |
| Tenant KMS | `c96e4febfa069535b4137b03c4f76f4429fdb5c5ecdca701715a39a09aa1f2ac` |
| Issuer and verifier | `a9dc9234c4fc2252ba3a73ad361f9bbcfbf3040434d09821ca47f10239a7fb52` |
| DID and blob | `fb3fdf988e4b3898ea582ae327f80fa06e1b624fe6f4b1220defd937f8b97c29` |

## Portable2 issuer routing and database isolation

A new Compose project loaded a fresh QA licence with all seven JVM roles
healthy. A direct IP `pg_isready` from each service network namespace
reached the unpublished platform PostgreSQL from platform only (exit 0).
Tenant AS, tenant KMS, DID, blob, issuer and verifier all returned
exit 2. The internal platform database network had exactly two members.

The initial registration at 06:26 UTC and the issuer-only rerun with
just `oauth2.resource.verifyjwt` local at 06:31 both failed during
sample setup. Five issuer checks rejected bearer validation with HTTP 401.
The issuer also constructs a metadata-discovery client during validation.
Removing its blanket `oauth2` server route restored these checks. The
`oauth2-as-admin` route still sends pre-authorized code registration and
token introspection to tenant AS with that service's audience.

At 06:34 UTC the fresh registration completed the other sample artifacts.
Status-list creation returned HTTP 500 (`statuslist_did_public_key_unavailable`).
Tenant KMS refused the exact product binding at 06:34:21 and 06:34:24 UTC,
either side of provisioning the status-list signing configuration at 06:34:22.
The KMS configuration slice had received only its initial 51 entries. It
excluded both the per-list binding and delegated issuer handle/alias pairs.
All three failed registrations ran compensation. No key fallback, token
validation exception or alternate trust path was added.

| Diagnostic role | SHA-256 |
| --- | --- |
| enterprise-platform | `adf5a5e8d09f24406d9a7c074bb8cf40a01b6c2d1c2d4badb50eb4c9086b0b35` |
| enterprise-tenant-as | `745d8792fba1e02847a66417d62baff2d38cdb7ec91f3ac3819123675c09e50f` |
| enterprise-tenant-kms | `16c07d0c0b749ea178ef90a68302a673522ab6480379549b4425f0b405718119` |
| service-data | `80926b39650630a6e733a323993616e9e81c09da112bb1e261b2cb8f67002857` |
| edk-credentials | `a1c0b9081bce83ac3607824767a6e301e03a9ab92b236b34d2e5bd47f1491bfe` |

### Separate verifier-only trial

Both fresh organizations `ha-verify` and `ha-control` reached ACTIVE
using the normal registration endpoint with verifier, keys, DIDs and
sample data enabled and issuer disabled. This exercise cannot establish
the issuer or status-list gates. Authorization-request creation failed
before signing. The verifier constructed `VerifyJarmResponseCommandImpl`
and its JWE decryptor, which immediately requested `kms.ecdh.derive`.
The command registry reported no SERVER implementation. The KMS route
and trust policy were kept intact.

At 06:40:56 UTC the normal heartbeat of verifier `f26fd9709a83` reported two
loaded revisions with digest
`sha256:8cccbc4f3c6bd75698728b0393b9166c0bc1744f1a6988c0a7819f03322c6963`.
It also reported three incomplete observations after three compensated
registrations. The strict check rejected this result. A settings digest
alone does not demonstrate a complete observation or replica agreement.

## Cleanup of this run

The Kubernetes namespace and ownership label matched the recorded UID
before deletion. All five bound PersistentVolumes were confirmed absent
afterward. The private credential directory, both loopback forwards and
the temporary platform alias were removed. The original image tag was
kept. The initial Compose project and its five volumes were removed before
a separate clean callback run used the same project name.
The callback project was removed after the final check. The project-label
inventory then showed zero containers, volumes and networks. Its disposable
keys, environment file, test overlays and synthetic ledger were removed.
The portable1 project was also removed after its failed tenant registration.
No containers, networks, volumes or private fixture files remained.
