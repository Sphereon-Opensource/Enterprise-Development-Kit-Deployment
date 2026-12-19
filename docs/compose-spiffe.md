# Compose workload identity and verifier placement

These opt-in profiles are for deployment verification. The default installation
uses the integrated verifier and service JWTs. Its inputs and routes stay the
same. No profile here approves HA, delegated production access or installation
of a SPIRE server.

| Placement | Protected backend | Internal receiver |
| --- | --- | --- |
| `integrated` | Existing verifier | Existing commands only |
| `compact` | Direct user bridge in `enterprise-verifier` | Existing commands only |
| `split` | `enterprise-verifier-api` on port 8080, using the verifier image at `/app/verifier-api` | `enterprise-verifier` in engine mode also serves `oid4vp.backend.create`, `oid4vp.backend.status` and `oid4vp.backend.delete` |

The verifier still owns wallet requests, responses, durable state and worker jobs.
The API has no gRPC listener. Its REST audience stays `enterprise-verifier`.
It can use only the tenant database, including the two tenant permit-ledger
accounts. It has no platform database credentials, platform network, workload
client password or KMS key. Neither the engine nor the API needs a public port.

## Prepare a site

Start with the [native installation inputs](native-deployment.md). Use one
approved release with the selected entrypoints and native SPIFFE support. For
split placement pin `EDK_CREDENTIALS_IMAGE_DIGEST` to the approved `sha256:`
digest matching the installed credentials family. Use the existing trusted TLS
gateway and set `EDK_PLATFORM_EXTERNAL_BASE_URL` to
`https://platform.<base-domain>`. Keep the tenant registry issuer checks enabled.

An operator-managed SPIRE deployment must supply current, attested X.509-SVIDs
and refresh them before expiry. Assign each workload its own registration and
private output directory. Set `EDK_SPIFFE_ROOT` to the absolute protected parent
on the host. The renderer never issues credentials or mounts that parent.

| Directory under that root | Required content |
| --- | --- |
| One each for `platform`, `tenant-as`, `tenant-kms`, `did`, `blob`, `issuer`, `verifier` and only in split mode `verifier-api` | A matching `svid.pem`, `svid_key.pem` and `svid_bundle.pem` delivered atomically by the operator's Workload API helper. The URI is `spiffe://<trust-domain>/ns/<namespace>/role/<role>`. |
| `sts` | Private `signing-key.pem` mounted only by platform and matching public `jwks.json` for verification. Set `SPIFFE_STS_SIGNING_KID` to the key ID in that JWKS. |

This layout is for a single instance of each role. Do not copy one SVID
private key across replicas. Require separate attestation and delivery before
scaling. Keep gRPC, STS, the Workload API socket and both databases private.
Retain existing per-role secret-authority mounts and separate console credentials.
Compose still interpolates the base file first and requires its generated inputs.
The identity overlay explicitly empties covered workload password values and
removes their static registrations from the runtime configuration.

## Render and check a profile

Work from `compose/`. The shell example uses the existing site environment,
gateway overlay and its materialized Traefik routing file. Supply a fresh
absolute `EDK_SPIFFE_PROFILE_DIR`, an installed, authorized `TENANT_UUID`,
`TRUST_DOMAIN`, `WORKLOAD_NAMESPACE`, `BASE_DOMAIN`, `GATEWAY_COMPOSE` and
`GATEWAY_ROUTES` as shell variables. The variables used by Compose must be
exported or set in the protected site environment. Never print the expanded
Compose model with real credentials.

```sh
export EDK_SPIFFE_PROFILE_DIR
export EDK_VERIFIER_GATEWAY_CONFIG="$EDK_SPIFFE_PROFILE_DIR/routes.yml"
node ../scripts/render-spiffe-site.mjs \
  --output "$EDK_SPIFFE_PROFILE_DIR" --placement split \
  --trust-domain "$TRUST_DOMAIN" --namespace "$WORKLOAD_NAMESPACE" \
  --tenant "$TENANT_UUID" --delegate-tenant "$TENANT_UUID"
node ../scripts/render-verifier-gateway.mjs --placement split \
  --base-domain "$BASE_DOMAIN" --input "$GATEWAY_ROUTES" \
  --output "$EDK_VERIFIER_GATEWAY_CONFIG"

docker compose --env-file .env --env-file "$EDK_SPIFFE_PROFILE_DIR/site.env" \
  -f docker-compose.yml -f "$GATEWAY_COMPOSE" \
  -f "$EDK_SPIFFE_PROFILE_DIR/docker-compose.spiffe.yml" \
  -f docker-compose.verifier-split.yml \
  -f docker-compose.verifier-split-gateway.yml config --quiet
```

For compact placement change both `--placement` arguments and both placement
filenames to `compact`, and omit `--delegate-tenant`. For integrated SPIFFE
use only the first renderer with `--placement integrated` and no delegation.
Omit the routes output, gateway renderer and both placement files. Apply only
one placement. Keep all other deployment files and the project name consistent.
Use the same file order for every Compose command. Re-render in a new directory
after a template, tenant authorization or placement change.

An operator-supplied SPIFFE site overlay can replace the generated site if it
supplies the same role pins, SVIDs, application policies, private STS bindings
and signing material. Split mode also requires the API identity and caller
mapping on both platform and verifier. Check the effective peer allowlist,
config-distribution actors, join policy and engine commands against the
generated model. A label alone cannot attest a workload.

## Verify the boundaries

- Repeat `--tenant` for each approved exact customer UUID. The platform join
  binding also includes the platform tenant and only the product's bootstrap
  commands plus each caller's listed additions. The API can list tenant
  endpoints but cannot enumerate tenant workloads. Split requires an explicit
  nonempty `--delegate-tenant` subset. Only the API can request that delegated
  verifier grant. The renderer grants no additional business commands for
  unrelated provisioning, KMS or issuance flows. Check those flows separately
  against an approved site policy.
- Route only tenant-host `POST /oid4vp/backend/auth/requests` and
  `GET` or `DELETE` on the same path with one correlation ID. Zero to two
  leading slug segments are supported. Keep Host and TLS settings, including
  existing upstream TLS termination for shared-edge deployments. A custom
  gateway must enforce the same path and method ownership. The renderer rejects
  a mismatched domain or modified tenant-verifier route.
- Require an authenticated direct user with the exact tenant, subject,
  audience and effective command permissions. Verify denial for missing
  credentials, other tenants, service tokens and nested actors. Confirm
  that an unapproved caller cannot invoke the engine directly.
- Check every workload becomes ready and registers with the expected identity.
  Exercise creation, signed request retrieval, status and deletion. Rotate
  an SVID, repeat the checks and test a replacement workload. Compose rendering
  alone does not demonstrate those runtime properties.
