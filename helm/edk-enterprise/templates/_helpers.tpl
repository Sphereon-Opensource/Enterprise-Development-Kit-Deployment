{{- define "edk-enterprise.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "edk-enterprise.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name (include "edk-enterprise.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{/*
Exact browser origins accepted by the public REST CORS policy. The platform
origin is always present; tenant wallet origins and optional docs origins are
merged without weakening the policy to a wildcard.
*/}}
{{- define "edk-enterprise.browserCorsOrigins" -}}
{{- $origins := list (include "edk-enterprise.platformOrigin" .) -}}
{{- range (.Values.platform.corsOrigins | default (list)) -}}
{{- $origins = append $origins . -}}
{{- end -}}
{{- if .Values.docsPlayground.enabled -}}
{{- range (.Values.docsPlayground.origins | default (list)) -}}
{{- $origins = append $origins . -}}
{{- end -}}
{{- end -}}
{{- join "," (uniq $origins) -}}
{{- end -}}

{{- define "edk-enterprise.serviceRoleName" -}}
{{- if eq . "verifierApi" -}}
verifier-api
{{- else -}}
{{- . -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.verifierBackendPlacement" -}}
{{- $verifier := default dict .Values.services.verifier -}}
{{- lower (trim (toString (default "integrated" $verifier.backendPlacement))) -}}
{{- end -}}

{{- define "edk-enterprise.verifierApiEnabled" -}}
{{- $api := default dict .Values.services.verifierApi -}}
{{- if default false $api.enabled }}true{{ else }}false{{ end -}}
{{- end -}}

{{- define "edk-enterprise.verifierCompactActive" -}}
{{- if and (eq (include "edk-enterprise.topologyMode" .) "distributed") .Values.services.verifier.enabled (eq (include "edk-enterprise.verifierBackendPlacement" .) "compact") }}true{{ else }}false{{ end -}}
{{- end -}}

{{- define "edk-enterprise.verifierSplitActive" -}}
{{- if and (eq (include "edk-enterprise.topologyMode" .) "distributed") .Values.services.verifier.enabled (eq (include "edk-enterprise.verifierBackendPlacement" .) "split") (eq (include "edk-enterprise.verifierApiEnabled" .) "true") }}true{{ else }}false{{ end -}}
{{- end -}}

{{- define "edk-enterprise.verifierServedCommands" -}}
{{- $commands := list "invitation-handler.*" -}}
{{- if .Values.integrations.workflow.enabled -}}
{{- $commands = concat $commands (list "oid4vp.verifier.template-execute" "oid4vp.universal.status") -}}
{{- end -}}
{{- if .Values.integrations.portal.enabled -}}
{{- $commands = concat $commands (list "oid4vp.verifier.template-get" "oid4vp.verifier.template-execute" "oid4vp.universal.create" "oid4vp.universal.status" "oid4vp.universal.delete") -}}
{{- end -}}
{{- if eq (include "edk-enterprise.verifierSplitActive" .) "true" -}}
{{- $commands = concat $commands (list "oid4vp.backend.create" "oid4vp.backend.status" "oid4vp.backend.delete") -}}
{{- end -}}
{{- join "," (uniq $commands) -}}
{{- end -}}

{{- define "edk-enterprise.serviceName" -}}
{{- $role := include "edk-enterprise.serviceRoleName" .name -}}
{{- printf "%s-%s" (include "edk-enterprise.fullname" .root) $role | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/* Identity-plane ClusterIP used before serving-ready. Tenant-KMS dials platform-identity; platform boot dials tenant-kms-identity. These Services publish not-ready addresses because kube Ready is /ready. */}}
{{- define "edk-enterprise.identityServiceName" -}}
{{- printf "%s-%s-identity" (include "edk-enterprise.fullname" .root) .name | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
The chart has one deployment model. `topology.mode` changes only the process
composition: distributed exposes the individual logical workloads; monolith
hosts the same logical services in one application process. Shared deployment
settings remain under their existing value names.
*/}}
{{- define "edk-enterprise.topologyMode" -}}
{{- lower (default "distributed" .Values.topology.mode) -}}
{{- end -}}

{{- define "edk-enterprise.monolithServiceName" -}}
{{- printf "%s-monolith" (include "edk-enterprise.fullname" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/* Map a logical service target to the actual in-cluster backend. */}}
{{- define "edk-enterprise.logicalServiceName" -}}
{{- if eq (include "edk-enterprise.topologyMode" .root) "monolith" -}}
{{- include "edk-enterprise.monolithServiceName" .root -}}
{{- else -}}
{{- include "edk-enterprise.serviceName" . -}}
{{- end -}}
{{- end -}}

{{/*
Product-neutral service-identity catalog. Receiver audiences, gRPC receiver
flags, and NetworkPolicy peers are catalog-owned. Callers must pass the chart
root so Helm can load files/service-identity-catalog.yaml.
*/}}
{{- define "edk-enterprise.serviceIdentity.catalogYaml" -}}
{{- $raw := .Files.Get "files/service-identity-catalog.yaml" -}}
{{- if not $raw -}}
{{- fail "files/service-identity-catalog.yaml is missing from the chart" -}}
{{- end -}}
{{- $raw -}}
{{- end -}}

{{- define "edk-enterprise.serviceIdentity.role" -}}
{{- $role := include "edk-enterprise.serviceRoleName" (.role | default .name) -}}
{{- $catalog := include "edk-enterprise.serviceIdentity.catalogYaml" .root | fromYaml -}}
{{- $row := index $catalog.roles $role -}}
{{- if not $row -}}
{{- fail (printf "unknown service-identity role %q" $role) -}}
{{- end -}}
{{- toYaml $row -}}
{{- end -}}

{{- define "edk-enterprise.serviceIdentity.receiverAudience" -}}
{{- $role := include "edk-enterprise.serviceRoleName" (.role | default .name) -}}
{{- $row := include "edk-enterprise.serviceIdentity.role" . | fromYaml -}}
{{- required (printf "service-identity role %q has no receiverAudience" $role) $row.receiverAudience -}}
{{- end -}}

{{- define "edk-enterprise.serviceIdentity.grpcReceiver" -}}
{{- $row := include "edk-enterprise.serviceIdentity.role" . | fromYaml -}}
{{- if $row.grpcReceiver }}true{{ else }}false{{ end -}}
{{- end -}}

{{- define "edk-enterprise.serviceIdentity.defaultStsAudience" -}}
{{- $role := include "edk-enterprise.serviceRoleName" (.role | default .name) -}}
{{- $catalog := include "edk-enterprise.serviceIdentity.catalogYaml" .root | fromYaml -}}
{{- $row := index $catalog.roles $role -}}
{{- if not $row -}}
{{- fail (printf "unknown service-identity role %q" $role) -}}
{{- end -}}
{{- if $row.defaultStsAudience -}}
{{- $stsRow := index $catalog.roles $row.defaultStsAudience -}}
{{- required (printf "service-identity role %q defaultStsAudience %q is unknown" $role $row.defaultStsAudience) $stsRow.receiverAudience -}}
{{- else -}}
{{- $row.receiverAudience -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.serviceIdentity.extraStsAudiencesCsv" -}}
{{- $role := include "edk-enterprise.serviceRoleName" (.role | default .name) -}}
{{- $catalog := include "edk-enterprise.serviceIdentity.catalogYaml" .root | fromYaml -}}
{{- $row := index $catalog.roles $role -}}
{{- if not $row -}}
{{- fail (printf "unknown service-identity role %q" $role) -}}
{{- end -}}
{{- $audiences := list -}}
{{- range ($row.extraStsAudiences | default list) -}}
{{- $extra := index $catalog.roles . -}}
{{- if not $extra -}}
{{- fail (printf "service-identity role %q extraStsAudiences entry %q is unknown" $role .) -}}
{{- end -}}
{{- /* A workload this chart neither deploys nor integrates (it has a client of its own but no services entry and no
       enabled integrations entry here, such as the business-wallet backend) cannot receive a call from this release,
       so no client may obtain its audience. */ -}}
{{- $integration := index (default dict $.root.Values.integrations) . -}}
{{- /* Tenant AS already names its mail receiver independently of how delivery
       authenticates as an outbound client. Never imply wallet-unit from a
       disabled services entry when the hosted login has no wallet owner. */ -}}
{{- $available := or (not $extra.clientId) (hasKey $.root.Values.services .) (and $integration $integration.enabled) (eq . "service-email") (and (eq . "business-wallet-runtime") $.root.Values.integrations.walletRuntime.enabled) -}}
{{- if and (eq $role "tenant-as") (eq . "wallet-unit") -}}
{{- $available = or $.root.Values.integrations.walletRuntime.enabled (index $.root.Values.services "wallet-unit").enabled -}}
{{- end -}}
{{- if $available -}}
{{- $audiences = append $audiences (required (printf "service-identity extra STS role %q has no receiverAudience" .) $extra.receiverAudience) -}}
{{- end -}}
{{- end -}}
{{- join "," $audiences -}}
{{- end -}}

{{- define "edk-enterprise.serviceIdentity.peersOutAudiencesCsv" -}}
{{- $role := .role | default .name -}}
{{- $catalog := include "edk-enterprise.serviceIdentity.catalogYaml" .root | fromYaml -}}
{{- $row := index $catalog.roles $role -}}
{{- if not $row -}}
{{- fail (printf "unknown service-identity role %q" $role) -}}
{{- end -}}
{{- $defaultAudience := include "edk-enterprise.serviceIdentity.defaultStsAudience" (dict "root" .root "role" $role) -}}
{{- $audiences := list -}}
{{- range ($row.peersOut | default list) -}}
{{- $peer := index $catalog.roles . -}}
{{- if not $peer -}}
{{- fail (printf "service-identity role %q peersOut entry %q is unknown" $role .) -}}
{{- end -}}
{{- $audience := trim (toString (default "" $peer.receiverAudience)) -}}
{{- if and $audience (ne $audience $defaultAudience) (not (has $audience $audiences)) -}}
{{- $audiences = append $audiences $audience -}}
{{- end -}}
{{- end -}}
{{- join "," $audiences -}}
{{- end -}}

{{- define "edk-enterprise.serviceIdentity.clientSecretEnvName" -}}
{{- printf "EDK_INTERNAL_CLIENT_SECRET_%s" (upper (replace "-" "_" .)) -}}
{{- end -}}

{{- define "edk-enterprise.serviceIdentity.clientSecretEnvInterpolation" -}}
${env:{{ include "edk-enterprise.serviceIdentity.clientSecretEnvName" . }}}
{{- end -}}

{{- define "edk-enterprise.serviceIdentity.clientSecretKey" -}}
{{- $keys := .root.Values.serviceIdentity.clientSecretKeys | default dict -}}
{{- $key := trim (toString (default "" (index $keys .role))) -}}
{{- if eq $key "" -}}
{{- fail (printf "serviceIdentity.clientSecretKeys.%s is required when the %s client is enabled. Set a distinct Kubernetes Secret key per satellite client; serviceIdentity.internalClientSecretKey is no longer supported." .role .role) -}}
{{- end -}}
{{- $key -}}
{{- end -}}

{{- define "edk-enterprise.walletOnboardingIntegrationEnabled" -}}
{{- $integrations := default dict .Values.integrations -}}
{{- $wo := default dict (index $integrations "walletOnboarding") -}}
{{- if default false $wo.enabled }}true{{ else }}false{{ end -}}
{{- end -}}

{{- define "edk-enterprise.walletOnboardingServiceEnabled" -}}
{{- $svc := default dict (index .Values.services "wallet-onboarding") -}}
{{- if default false $svc.enabled }}true{{ else }}false{{ end -}}
{{- end -}}

{{- define "edk-enterprise.walletOnboardingEnabled" -}}
{{- if or (eq (include "edk-enterprise.walletOnboardingServiceEnabled" .) "true") (eq (include "edk-enterprise.walletOnboardingIntegrationEnabled" .) "true") }}true{{ else }}false{{ end -}}
{{- end -}}

{{- define "edk-enterprise.walletOnboardingServiceName" -}}
{{- $integrations := default dict .Values.integrations -}}
{{- $wo := default dict (index $integrations "walletOnboarding") -}}
{{- $name := trim (default "" $wo.serviceName) -}}
{{- if and (eq (include "edk-enterprise.walletOnboardingIntegrationEnabled" .) "true") (eq $name "") -}}
{{- fail "integrations.walletOnboarding.serviceName is required when integrations.walletOnboarding.enabled=true; point it at the external wallet-onboarding Service in this namespace." -}}
{{- end -}}
{{- $name -}}
{{- end -}}

{{- define "edk-enterprise.walletOnboardingRestPort" -}}
{{- $integrations := default dict .Values.integrations -}}
{{- $wo := default dict (index $integrations "walletOnboarding") -}}
{{- default 8080 $wo.restPort -}}
{{- end -}}

{{/*
gRPC address of an optional journey workload (integrations.workflow|portal|inbox) deployed beside this release.
Requires dict root + role; fails when the integration is enabled without the Service it names.
*/}}
{{- define "edk-enterprise.journeyGrpcEndpoint" -}}
{{- $integration := index .root.Values.integrations .role -}}
{{- $name := trim (default "" $integration.serviceName) -}}
{{- if eq $name "" -}}
{{- fail (printf "integrations.%s.serviceName is required when integrations.%s.enabled=true; point it at the existing Service in this namespace." .role .role) -}}
{{- end -}}
{{- printf "grpc://%s:%v" $name $integration.grpcPort -}}
{{- end -}}

{{- define "edk-enterprise.walletOnboardingBackendServiceName" -}}
{{- if eq (include "edk-enterprise.walletOnboardingServiceEnabled" .) "true" -}}
{{- include "edk-enterprise.serviceName" (dict "root" . "name" "wallet-onboarding") -}}
{{- else -}}
{{- include "edk-enterprise.walletOnboardingServiceName" . -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.walletOnboardingBackendRestPort" -}}
{{- if eq (include "edk-enterprise.walletOnboardingServiceEnabled" .) "true" -}}
{{- (index .Values.services "wallet-onboarding").restPort -}}
{{- else -}}
{{- include "edk-enterprise.walletOnboardingRestPort" . -}}
{{- end -}}
{{- end -}}

{{/* Match the bootstrap provisioner's exact client IDs. A customer override is
     still a static OAuth client even when it occupies a first-party role. */}}
{{- define "edk-enterprise.serviceIdentity.skipStatic" -}}
{{- $roleName := include "edk-enterprise.serviceRoleName" .role -}}
{{- if eq $roleName "verifier-api" -}}
true
{{- else -}}
{{- $spiffe := default dict .root.Values.spiffe -}}
{{- $skip := true -}}
{{- if hasKey $spiffe "skipStaticFirstPartySecrets" -}}
{{- $skip = $spiffe.skipStaticFirstPartySecrets -}}
{{- end -}}
{{- $covered := list "platform-service" "kms-service" "tenant-as-service" "did-service" "blob-service" "issuer-service" "verifier-service" "inbox-service" "wallet-unit-service" "wallet-interaction-service" "wallet-onboarding-service" "business-wallet-service" -}}
{{- if and $skip (eq (include "edk-enterprise.spiffeActive" .root) "true") (eq (include "edk-enterprise.topologyMode" .root) "distributed") (has (index .root.Values.serviceIdentity.clientIds .role) $covered) -}}
true
{{- else -}}false{{- end -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.serviceIdentity.roleNeedsClientSecret" -}}
{{- $roleName := include "edk-enterprise.serviceRoleName" .role -}}
{{- $catalog := include "edk-enterprise.serviceIdentity.catalogYaml" .root | fromYaml -}}
{{- $row := index $catalog.roles $roleName -}}
{{- if eq $roleName "verifier-api" -}}
false
{{- else if eq (include "edk-enterprise.serviceIdentity.skipStatic" .) "true" -}}
false
{{- else if and $row $row.clientId -}}
{{- if eq $row.kind "satellite" -}}
{{- if eq .role "wallet-onboarding" -}}
{{- if eq (include "edk-enterprise.walletOnboardingEnabled" .root) "true" }}true{{ else }}false{{ end -}}
{{- else if and .root.Values.integrations.walletRuntime.enabled (has .role (list "wallet-unit" "wallet-interaction" "business-wallet-runtime" "service-email")) -}}
true
{{- else if has .role (list "workflow" "portal" "inbox") -}}
{{- /* Journey workloads run beside this release, but the platform STS registers their clients. */ -}}
{{- if (index .root.Values.integrations .role).enabled }}true{{ else }}false{{ end -}}
{{- else -}}
{{- $svc := index .root.Values.services .role -}}
{{- if and $svc $svc.enabled }}true{{ else }}false{{ end -}}
{{- end -}}
{{- else if and (eq $row.kind "auxiliary-client") (eq .role "federation-key-management") -}}
{{- /* The federation profile uses per-tenant AUTHORITY typed bindings, never a static chart secret. */ -}}
false
{{- else if eq $row.kind "auxiliary-client" -}}
{{- if (index .root.Values.services "tenant-as").enabled }}true{{ else }}false{{ end -}}
{{- else if eq $row.kind "workload" -}}
{{- /* The platform's own outgoing identity (platform-service). */ -}}
{{- if .root.Values.serviceIdentity.internalClientExistingSecret }}true{{ else }}false{{ end -}}
{{- else }}false{{ end -}}
{{- else }}false{{ end -}}
{{- end -}}

{{- define "edk-enterprise.serviceIdentity.platformClientSecretEnv" -}}
{{- $catalog := include "edk-enterprise.serviceIdentity.catalogYaml" . | fromYaml -}}
{{- $envs := list -}}
{{- $secret := .Values.serviceIdentity.internalClientExistingSecret -}}
{{- range $role, $row := $catalog.roles -}}
{{- if eq (include "edk-enterprise.serviceIdentity.roleNeedsClientSecret" (dict "root" $ "role" $role)) "true" -}}
{{- $key := include "edk-enterprise.serviceIdentity.clientSecretKey" (dict "root" $ "role" $role) -}}
{{- $envs = append $envs (dict "name" (include "edk-enterprise.serviceIdentity.clientSecretEnvName" $role) "valueFrom" (dict "secretKeyRef" (dict "name" $secret "key" $key))) -}}
{{- end -}}
{{- end -}}
{{- if $envs -}}
{{- toYaml $envs -}}
{{- end -}}
{{- end -}}

{{/*
Thin wrapper over catalog receiverAudience. Requires dict root+name (or role).
*/}}
{{- define "edk-enterprise.serviceAudience" -}}
{{- if kindIs "string" . -}}
{{- fail (printf "edk-enterprise.serviceAudience requires dict root+name; got string %q" .) -}}
{{- end -}}
{{- include "edk-enterprise.serviceIdentity.receiverAudience" (dict "root" .root "role" (.name | default .role)) -}}
{{- end -}}

{{- define "edk-enterprise.validateServiceIdentityCatalog" -}}
{{- $catalog := include "edk-enterprise.serviceIdentity.catalogYaml" . | fromYaml -}}
{{- if not $catalog.roles -}}
{{- fail "service-identity catalog has no roles" -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.labels" -}}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version | replace "+" "_" }}
app.kubernetes.io/name: {{ include "edk-enterprise.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{- define "edk-enterprise.selectorLabels" -}}
app.kubernetes.io/name: {{ include "edk-enterprise.name" .root }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/component: {{ include "edk-enterprise.serviceRoleName" .name }}
{{- end -}}

{{/* Canonical operator origin for AS metadata, validation, CORS and console URLs.
     Explicit URLs remain available for an external gateway or a local port forward. */}}
{{- define "edk-enterprise.platformOrigin" -}}
{{- $domain := include "edk-enterprise.gateway.baseDomain" . -}}
{{- $expected := printf "https://%s.%s" .Values.gateway.operatorHost $domain -}}
{{- $origin := default $expected .Values.platform.externalBaseUrl -}}
{{- with .Values.platform.bootstrap.issuer -}}
{{- if ne . $origin -}}
{{- fail "platform.bootstrap.issuer must equal platform.externalBaseUrl or the derived operator origin" -}}
{{- end -}}
{{- end -}}
{{- if and .Values.gateway.enabled (ne $origin $expected) -}}
{{- fail (printf "platform.externalBaseUrl must match the configured Gateway listener %s" $expected) -}}
{{- end -}}
{{- $origin -}}
{{- end -}}

{{- define "edk-enterprise.gateway.baseDomain" -}}
{{- $globalBase := required "global.platformBaseDomain is required; set it explicitly for every installation" .Values.global.platformBaseDomain -}}
{{- $base := .Values.gateway.baseDomain | default $globalBase -}}
{{- if and .Values.gateway.enabled (ne $base $globalBase) -}}
{{- fail "gateway.baseDomain must match global.platformBaseDomain for tenant routing" -}}
{{- end -}}
{{- $base -}}
{{- end -}}

{{- /*
Platform AS WebAuthn policy. Keep this topology-neutral: both the distributed
platform ConfigMap and the monolith container profile use this exact policy,
derived from the one customer-facing platform origin.
*/ -}}
{{- define "edk-enterprise.platformWebAuthnConfig" -}}
webauthn:
  enabled: true
  rp-id: {{ printf "%s.%s" .Values.gateway.operatorHost (include "edk-enterprise.gateway.baseDomain" .) | quote }}
  rp-id-policy: "${env:EDK_PLATFORM_WEBAUTHN_RP_ID_POLICY:exact-host}"
  allowed-origins: {{ include "edk-enterprise.platformOrigin" $ | quote }}
  attestation-policy: none
  user-verification: required
  allowed-transports: "internal,hybrid"
  backup-state-policy: allow-any
  challenge-ttl-seconds: 300
  level3-prf-enabled: false
{{- end -}}

{{/* DID hosting and resolution are GET operations. Allow header requests and
CORS preflight separately. DID management remains on its own API prefix. */}}
{{- define "edk-enterprise.gateway.pathMatches" -}}
{{- $path := . -}}
{{- if has $path (list "/.well-known/did.json" "/1.0/identifiers") -}}
{{- range $method := list "GET" "HEAD" "OPTIONS" }}
- path:
    type: {{ if eq $path "/.well-known/did.json" }}Exact{{ else }}PathPrefix{{ end }}
    value: {{ $path | quote }}
  method: {{ $method }}
{{- end }}
{{- else }}
- path:
    type: PathPrefix
    value: {{ $path | quote }}
{{- end }}
{{- end -}}

{{/*
Tenant-host path-prefix routing table per service, mirroring the single-port
gateway contract. Returns a YAML list of path prefixes for the given service
name, or an empty list for services that are not tenant-routed.
*/}}
{{- define "edk-enterprise.gateway.tenantPaths" -}}
{{- $name := .name -}}
{{- if eq $name "issuer" -}}
- /oid4vci
- /credential
- /deferredCredential
- /nonce
- /notification
- /public/statuslists
- /public/schema
- /.well-known/openid-credential-issuer
- /public/catalogs
- /api/oid4vci/v1
- /api/credential-design/v1
- /api/statuslist/v1
- /api/catalog/attestation/v1
- /api/catalog/attribute/v1
- /api/invitation/v1/jobs
- /api/invitation/v1/recipientsources
{{- else if eq $name "verifier" -}}
- /oid4vp
- /request_uri
- /direct_post
- /api/oid4vp/v1
- /api/dcql/v1
{{- else if eq $name "did" -}}
- /1.0/identifiers
- /.well-known/did.json
- /api/did/v1
{{- else if eq $name "blob" -}}
- /api/theme/v1
- /api/assets/v1
- /api/blob-store/v1
- /api/users/v1
- /api/access/v1
- /api/v1/schemas
- /api/claimmapping/v1
- /.well-known/oauth-protected-resource
- /.well-known/authzen-configuration
{{- else if eq $name "tenant-as" -}}
- /as
- /authorize
- /par
- /token
- /userinfo
- /oauth2
- /login
- /logout
- /account-action
- /api/account-actions
{{/* Hosted identity verification pages (/idv/{runId}, /callback, /done) on the tenant host, served by tenant-AS. */}}
- /idv
{{/* The invitation REST API (mint, resolve, redeem) is served by its owner, which on tenant hosts is tenant-AS. */}}
- /api/invitation/v1/invitations
- /api/invitation/v1/redeem
- /.well-known/oauth-authorization-server
- /.well-known/openid-configuration
- /.well-known/jwks.json
{{- else if eq $name "wallet-onboarding" -}}
- /api/wallet-entitlement/v1
- /api/wallet-onboarding/v1
{{- else if eq $name "admin-console-tenant" -}}
{{/* Direct public testing-console support paths on the tenant-mode runtime. */}}
- /admin-console/api/oid4vci/v1/catalog-console
- /admin-console/api/oid4vp/v1/catalog-console
- /admin-console/api/oid4vci/v1/testing
- /admin-console/api/oid4vp/v1/testing
- /admin-console/_next
- /admin-console/public/assets
{{- else if eq $name "business-wallet" -}}
- /wallets
- /_next
{{- end -}}
{{- end -}}

{{/*
Explicit allowlisted path prefixes served by the platform plane on the operator host.
Unclassified paths (e.g. /api/kms/v1, /api/commands, /internal/*, /introspect) are never routed.
*/}}
{{- define "edk-enterprise.gateway.platformPaths" -}}
- /api/platform/
- /api/tenants/
- /api/trust-domain/v1
- /api/vical/v1
- /public/trust-domain/v1
- /public/vical/v1
- /api/audit/v1
- /api/connector/v1
- /api/forms/v1
- /api/modeling/v1
- /api/organization/v1
- /api/services/v1
- /api/semantic/vocabulary/v1
- /api/semanticmapping/v1
- /api/v1/config
- /api/v1/schemas
- /api/claimmapping/v1
- /api/users/v1
- /api/blob-store/v1
- /api/wallet-entitlement/v1
- /api/wallet-onboarding/v1
- /api/identity/v1
- /api/identity-auth/v1/admin
- /api/oauth2/v1
- /api/account-actions
- /api/accounts/v1
- /api/invitation/v1
- /api/developer-console/v1
- /api/federation/v1
- /api/oidfed/v1
{{- if or (eq (include "edk-enterprise.topologyMode" .) "monolith") .Values.integrations.workflow.enabled }}
- /api/workflow/v1
- /api/lifecycle/v1
{{- end }}
{{- if eq (include "edk-enterprise.topologyMode" .) "monolith" }}
- /api/inbox/v1
- /api/did/v1
- /api/theme/v1
- /api/assets/v1
- /api/party/v1
- /api/catalog/attestation/v1
- /api/catalog/attribute/v1
- /public/catalogs
- /public/assets/
{{- end }}
- /as
- /authorize
- /par
- /token
- /userinfo
- /oauth2
- /login
- /logout
- /account-action
- /idv/
- /.well-known/oauth-authorization-server
- /.well-known/openid-configuration
- /.well-known/jwks.json
- /.well-known/openid-federation
- /federation_fetch
- /federation_list
- /federation_resolve
- /federation_trust_mark_status
- /federation_trust_mark_list
- /federation_trust_mark
- /federation_historical_keys
- /federation_registration
- /federation_enrollment
- /oidfed/entities/
- /1.0/identifiers
- /.well-known/did.json
- /.well-known/did-configuration.json
- /setup
- /setup-license
- /onboarding
{{- end -}}

{{/*
Explicit allowlisted path prefixes served by the monolith on tenant hosts (*.<base>).
Replaces the former catch-all / route so unclassified paths (e.g. /api/kms/v1, /api/commands,
/internal/*, /introspect) are never forwarded to the monolith backend.
*/}}
{{- define "edk-enterprise.gateway.monolithTenantPaths" -}}
- /oid4vci
- /credential
- /deferredCredential
- /nonce
- /notification
- /public/statuslists
- /public/schema
- /.well-known/openid-credential-issuer
- /public/catalogs
- /api/oid4vci/v1
- /api/credential-design/v1
- /api/statuslist/v1
- /api/catalog/attestation/v1
- /api/catalog/attribute/v1
- /api/invitation/v1
- /oid4vp
- /request_uri
- /direct_post
- /api/oid4vp/v1
- /api/dcql/v1
- /1.0/identifiers
- /.well-known/did.json
- /.well-known/did-configuration.json
- /api/did/v1
- /api/theme/v1
- /api/assets/v1
- /api/blob-store/v1
- /api/users/v1
- /api/v1/schemas
- /api/claimmapping/v1
- /public/assets/
- /as
- /authorize
- /par
- /token
- /userinfo
- /oauth2
- /login
- /logout
- /account-action
- /idv/
- /api/account-actions
- /api/accounts/v1
- /api/identity/v1
- /api/identity-auth/v1/admin
- /api/party/v1
- /api/oauth2/v1
- /.well-known/oauth-authorization-server
- /.well-known/openid-configuration
- /.well-known/jwks.json
- /api/wallet-entitlement/v1
- /api/wallet-onboarding/v1
- /api/platform/config/v1/tenants
- /api/platform/bootstrap/v1/runtime-config/admin-console
- /api/tenants/
- /api/trust-domain/v1
- /api/vical/v1
- /public/trust-domain/v1
- /public/vical/v1
- /api/audit/v1
- /api/connector/v1
- /api/forms/v1
- /api/modeling/v1
- /api/organization/v1
- /api/services/v1
- /api/v1/config
- /api/semantic/vocabulary/v1
- /api/semanticmapping/v1
- /api/workflow/v1
- /api/lifecycle/v1
- /portal
- /portal-assets/
- /api/portal/v1/
- /.well-known/openid-federation
- /federation_fetch
- /federation_list
- /federation_resolve
- /federation_trust_mark_status
- /federation_trust_mark_list
- /federation_trust_mark
- /federation_historical_keys
- /federation_registration
- /federation_enrollment
- /oidfed/entities/
{{- end -}}

{{- define "edk-enterprise.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
{{- default (include "edk-enterprise.fullname" .) .Values.serviceAccount.name -}}
{{- else -}}
{{- default "default" .Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.platformServiceAccountName" -}}
{{- if .Values.serviceAccount.platform.create -}}
{{- default (printf "%s-platform" (include "edk-enterprise.fullname" .)) .Values.serviceAccount.platform.name -}}
{{- else -}}
{{- required "serviceAccount.platform.name is required when serviceAccount.platform.create=false" .Values.serviceAccount.platform.name -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.roleServiceAccountConfig" -}}
{{- $roles := default dict .root.Values.serviceAccount.roles -}}
{{- $roleName := include "edk-enterprise.serviceRoleName" .name -}}
{{- $cfg := default (default dict (index $roles .name)) (index $roles $roleName) -}}
{{- toYaml $cfg -}}
{{- end -}}

{{- define "edk-enterprise.roleServiceAccountCreate" -}}
{{- if eq .name "platform" -}}
{{- if .root.Values.serviceAccount.platform.create }}true{{ else }}false{{ end -}}
{{- else -}}
{{- $cfg := include "edk-enterprise.roleServiceAccountConfig" . | fromYaml -}}
{{- if hasKey $cfg "create" -}}
{{- if $cfg.create }}true{{ else }}false{{ end -}}
{{- else if .root.Values.serviceAccount.create -}}
true
{{- else -}}
false
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.roleServiceAccountName" -}}
{{- if eq .name "platform" -}}
{{- include "edk-enterprise.platformServiceAccountName" .root -}}
{{- else -}}
{{- $roleName := include "edk-enterprise.serviceRoleName" .name -}}
{{- $cfg := include "edk-enterprise.roleServiceAccountConfig" . | fromYaml -}}
{{- $create := eq (include "edk-enterprise.roleServiceAccountCreate" .) "true" -}}
{{- if $create -}}
{{- default (printf "%s-%s" (include "edk-enterprise.fullname" .root) $roleName | trunc 63 | trimSuffix "-") $cfg.name -}}
{{- else if $cfg.name -}}
{{- $cfg.name -}}
{{- else -}}
{{- default "default" .root.Values.serviceAccount.name -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.roleAutomountServiceAccountToken" -}}
{{- $defaultAutomount := .root.Values.serviceAccount.automountServiceAccountToken | default false -}}
{{- if eq .name "platform" -}}
{{- if hasKey .root.Values.serviceAccount.platform "automountServiceAccountToken" -}}
{{- if .root.Values.serviceAccount.platform.automountServiceAccountToken }}true{{ else }}false{{ end -}}
{{- else if $defaultAutomount -}}
true
{{- else -}}
false
{{- end -}}
{{- else -}}
{{- $cfg := include "edk-enterprise.roleServiceAccountConfig" . | fromYaml -}}
{{- if hasKey $cfg "automountServiceAccountToken" -}}
{{- if $cfg.automountServiceAccountToken }}true{{ else }}false{{ end -}}
{{- else if $defaultAutomount -}}
true
{{- else -}}
false
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.spiffeActive" -}}
{{- $mode := lower (trim (toString (default "" .Values.grpc.authMode))) -}}
{{- $spiffe := default dict .Values.spiffe -}}
{{- $spiffeExplicitlyDisabled := and (hasKey $spiffe "enabled") (ne $spiffe.enabled nil) (not $spiffe.enabled) -}}
{{- if and (eq $mode "spiffe") (not $spiffeExplicitlyDisabled) -}}
true
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.spiffeSocketPath" -}}
{{- $spiffe := default dict .Values.spiffe -}}
{{- trim (toString (default "/run/spire/sockets/agent.sock" $spiffe.workloadApiSocketPath)) -}}
{{- end -}}

{{- define "edk-enterprise.spiffeEndpointSocket" -}}
{{- $socketPath := include "edk-enterprise.spiffeSocketPath" . -}}
{{- if hasPrefix "unix://" $socketPath -}}
{{- $socketPath -}}
{{- else -}}
{{- printf "unix://%s" $socketPath -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.serviceIdentity.spiffeRole" -}}
{{- $role := .role | default .name -}}
{{- $row := include "edk-enterprise.serviceIdentity.role" (dict "root" .root "role" $role) | fromYaml -}}
{{- required (printf "service-identity role %q has no spiffeRole declared in files/service-identity-catalog.yaml" $role) $row.spiffeRole -}}
{{- end -}}

{{- define "edk-enterprise.validateImageRegistry" -}}
{{- $registry := trimSuffix "/" (lower (default "" .Values.global.imageRegistry)) -}}
{{- if or (eq $registry "sphereon") (hasPrefix "sphereon/" $registry) (regexMatch "^(docker\\.io|index\\.docker\\.io|registry-1\\.docker\\.io)(/|$)" $registry) -}}
{{- fail "global.imageRegistry must not point at public Docker Hub. Use nexus.sphereon.com/edk-docker for EDK enterprise images." -}}
{{- end -}}
{{- if eq $registry "nexus.sphereon.com" -}}
{{- fail "global.imageRegistry must include the EDK Docker repository. Use nexus.sphereon.com/edk-docker, not host-only nexus.sphereon.com." -}}
{{- end -}}
{{- end -}}

{{/*
Image reference for one service key, called with (dict "root" $ "name" $name).
Wallet workloads (wallet-unit, wallet-interaction, wallet-onboarding and
business-wallet) run wallet images, which are not part of the EDK enterprise
image set. They resolve from global.walletImageRegistry, which must be set and
must not point at the EDK registry. Every other workload resolves from
global.imageRegistry.
*/}}
{{- define "edk-enterprise.image" -}}
{{- $root := .root -}}
{{- $name := .name -}}
{{- $svc := index $root.Values.services $name -}}
{{- $tag := $svc.imageTag | default $root.Values.global.imageTag | default $root.Chart.AppVersion -}}
{{- $registry := $root.Values.global.imageRegistry -}}
{{- if has $name (list "wallet-unit" "wallet-interaction" "wallet-onboarding" "business-wallet") -}}
{{- $registry = trimSuffix "/" (trim (toString (default "" $root.Values.global.walletImageRegistry))) -}}
{{- if eq $registry "" -}}
{{- fail (printf "global.walletImageRegistry is required because services.%s is enabled. Wallet images are not part of the EDK enterprise image set and are not distributed through the EDK registry; set global.walletImageRegistry to the registry that holds them." $name) -}}
{{- end -}}
{{- if contains "edk-docker" (lower $registry) -}}
{{- fail (printf "global.walletImageRegistry must not point at the EDK registry (got %q). Wallet images are not distributed through edk-docker; set it to the registry that holds them." $registry) -}}
{{- end -}}
{{- end -}}
{{- $digests := $root.Values.global.imageDigests | default dict -}}
{{- if hasKey $digests $svc.image -}}
{{- $digest := toString (index $digests $svc.image) -}}
{{- if not (regexMatch "^sha256:[a-f0-9]{64}$" $digest) -}}
{{- fail (printf "global.imageDigests.%s must be a sha256 digest with 64 lowercase hex characters" $svc.image) -}}
{{- end -}}
{{- printf "%s/%s@%s" $registry $svc.image $digest -}}
{{- else -}}
{{- printf "%s/%s:%s" $registry $svc.image $tag -}}
{{- end -}}
{{- end -}}

{{/*
Reject unsafe `latest` settings that can leave old enterprise images running
after a Helm upgrade. Production releases must use a versioned tag. Development
may use `latest`, but only with an Always pull policy.
*/}}
{{- define "edk-enterprise.validateImageReference" -}}
{{- $tag := lower (default .Chart.AppVersion .Values.global.imageTag) -}}
{{- $pullPolicy := lower (default "IfNotPresent" .Values.global.imagePullPolicy) -}}
{{- $deploymentMode := lower (default "dev" .Values.platform.bootstrap.deploymentMode) -}}
{{- if and (eq $tag "latest") (eq $deploymentMode "prod") -}}
{{- fail "global.imageTag=latest is not allowed when platform.bootstrap.deploymentMode=prod. Pin the approved enterprise release tag supplied through your EDK distribution channel." -}}
{{- end -}}
{{- if and (eq $tag "latest") (ne $pullPolicy "always") -}}
{{- fail "global.imageTag=latest requires global.imagePullPolicy=Always for non-production testing; preferably pin the approved enterprise release tag supplied through your EDK distribution channel." -}}
{{- end -}}
{{- end -}}

{{/* Fail closed on unknown gRPC auth aliases, insecure none, mtls without certs, or invalid SPIFFE config. */}}
{{- define "edk-enterprise.validateGrpcAuthMode" -}}
{{- $mode := lower (trim (toString (default "" .Values.grpc.authMode))) -}}
{{- $allowNone := .Values.grpc.allowInsecureNone | default false -}}
{{- $spiffe := default dict .Values.spiffe -}}
{{- $spiffeEnabled := $spiffe.enabled | default false -}}
{{- $spiffeExplicitlyDisabled := and (hasKey $spiffe "enabled") (ne $spiffe.enabled nil) (not $spiffe.enabled) -}}
{{- if eq $mode "none" -}}
{{- if $spiffeEnabled -}}
{{- fail "grpc.authMode=none cannot be combined with spiffe.enabled=true" -}}
{{- end -}}
{{- if not $allowNone -}}
{{- fail "grpc.authMode=none requires grpc.allowInsecureNone=true" -}}
{{- end -}}
{{- else if not (has $mode (list "service-jwt" "mtls" "mesh-mtls" "spiffe")) -}}
{{- fail (printf "grpc.authMode must be one of service-jwt, mtls, mesh-mtls, spiffe (or none with grpc.allowInsecureNone=true); got %q." .Values.grpc.authMode) -}}
{{- end -}}
{{- if and $spiffeEnabled (ne $mode "spiffe") -}}
{{- fail (printf "spiffe.enabled=true requires grpc.authMode=spiffe; got %q." .Values.grpc.authMode) -}}
{{- end -}}
{{- if and (eq $mode "spiffe") $spiffeExplicitlyDisabled -}}
{{- fail "grpc.authMode=spiffe cannot be combined with spiffe.enabled=false; set spiffe.enabled=true" -}}
{{- end -}}
{{- if eq $mode "mtls" -}}
{{- $tls := default dict .Values.grpc.tls -}}
{{- $cert := trim (toString (default "" $tls.cert)) -}}
{{- $key := trim (toString (default "" $tls.key)) -}}
{{- $ca := trim (toString (default "" $tls.clientCa)) -}}
{{- if $tls.secretPerWorkload -}}
{{- if ne (include "edk-enterprise.topologyMode" .) "distributed" -}}
{{- fail "grpc.tls.secretPerWorkload requires topology.mode=distributed" -}}
{{- end -}}
{{- if or $cert $key $ca -}}
{{- fail "grpc.tls.secretPerWorkload manages the inbound and outbound TLS files; remove explicit grpc.tls paths" -}}
{{- end -}}
{{- else if or (eq $cert "") (eq $key "") (eq $ca "") -}}
{{- fail "grpc.authMode=mtls requires grpc.tls.cert, grpc.tls.key, and grpc.tls.clientCa" -}}
{{- end -}}
{{- end -}}
{{- if or (eq $mode "spiffe") $spiffeEnabled -}}
{{- if ne (include "edk-enterprise.topologyMode" .) "distributed" -}}
{{- fail "SPIFFE requires topology.mode=distributed because the monolith has no per-role workloads" -}}
{{- end -}}
{{- $trustDomain := trim (toString (default "" $spiffe.trustDomain)) -}}
{{- $socketPath := trim (toString (default "" $spiffe.workloadApiSocketPath)) -}}
{{- if eq $trustDomain "" -}}
{{- fail "spiffe.trustDomain is required when grpc.authMode=spiffe or spiffe.enabled=true" -}}
{{- end -}}
{{- if or (contains "://" $trustDomain) (contains "/" $trustDomain) (contains " " $trustDomain) -}}
{{- fail (printf "spiffe.trustDomain must be a bare trust domain without scheme or path; got %q." $trustDomain) -}}
{{- end -}}
{{- if eq $socketPath "" -}}
{{- fail "spiffe.workloadApiSocketPath must be non-empty when grpc.authMode=spiffe or spiffe.enabled=true" -}}
{{- end -}}
{{- $mountMode := lower (trim (toString (default "csi" $spiffe.socketMountMode))) -}}
{{- if not (has $mountMode (list "csi" "hostpath")) -}}
{{- fail (printf "spiffe.socketMountMode must be csi or hostPath; got %q." $spiffe.socketMountMode) -}}
{{- end -}}
{{- if eq (include "edk-enterprise.topologyMode" .) "distributed" -}}
{{- $catalog := include "edk-enterprise.serviceIdentity.catalogYaml" . | fromYaml -}}
{{- $seenSas := dict -}}
{{- range $name, $svc := .Values.services -}}
{{- if $svc.enabled -}}
{{- $saName := include "edk-enterprise.roleServiceAccountName" (dict "root" $ "name" $name) -}}
{{- if eq $saName "default" -}}
{{- fail (printf "SPIFFE workloads require a dedicated non-default ServiceAccount for services.%s" $name) -}}
{{- end -}}
{{- if hasKey $seenSas $saName -}}
{{- fail (printf "SPIFFE workloads require distinct per-role ServiceAccounts; services.%s and services.%s share %q" (index $seenSas $saName) $name $saName) -}}
{{- end -}}
{{- $_ := set $seenSas $saName $name -}}
{{- if not (has $name (list "admin-console" "admin-console-tenant" "federation-console" "federation-console-tenant" "business-wallet")) -}}
{{- $roleName := include "edk-enterprise.serviceRoleName" $name -}}
{{- $row := index $catalog.roles $roleName -}}
{{- if not (and $row $row.spiffeRole) -}}
{{- fail (printf "SPIFFE requires a spiffeRole entry in files/service-identity-catalog.yaml for enabled workload %q" $roleName) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/* One effective HPA owner for the Deployment, HPA and disruption budget.
     An inherited opt-in applies only to approved roles. Explicit unsafe requests fail. */}}
{{- define "edk-enterprise.effectiveHpa" -}}
{{- $roleName := include "edk-enterprise.serviceRoleName" .name -}}
{{- $local := default dict .svc.hpa -}}
{{- $hpa := mergeOverwrite (deepCopy (.root.Values.hpa | default dict)) $local -}}
{{- $approved := has $roleName (.root.Values.availability.verifiedHaRoles | default list) -}}
{{- if and $local.enabled (not $approved) -}}
{{- fail (printf "services.%s.hpa.enabled=true is blocked: role %q is not in availability.verifiedHaRoles" .name $roleName) -}}
{{- end -}}
{{- $_ := set $hpa "enabled" (and $approved (default false $hpa.enabled)) -}}
{{- if $hpa.enabled -}}
{{- if and (hasKey .svc "replicas") (ne .svc.replicas nil) (ne (int .svc.replicas) 1) -}}
{{- fail (printf "services.%s.hpa.enabled owns scaling; remove the static replicas override" .name) -}}
{{- end -}}
{{- if or (lt (int $hpa.minReplicas) 1) (lt (int $hpa.maxReplicas) (int $hpa.minReplicas)) -}}
{{- fail (printf "services.%s.hpa requires 1 <= minReplicas <= maxReplicas" .name) -}}
{{- end -}}
{{- if not (or $hpa.targetCPUUtilizationPercentage $hpa.targetMemoryUtilizationPercentage) -}}
{{- fail (printf "services.%s.hpa requires a CPU or memory utilization target" .name) -}}
{{- end -}}
{{- $requests := dig "resources" "requests" (dict) .svc | default dict -}}
{{- range $resource, $key := dict "cpu" "targetCPUUtilizationPercentage" "memory" "targetMemoryUtilizationPercentage" -}}
{{- if and (get $hpa $key) (or (not (get $requests $resource)) (regexMatch "^0+(\\.0+)?[a-zA-Z]*$" (toString (get $requests $resource)))) -}}
{{- fail (printf "services.%s.hpa requires a positive resources.requests.%s" $.name $resource) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- toYaml $hpa -}}
{{- end -}}

{{/* Fail closed when an unverified role requests more than 1 replica without explicit HA clearance. */}}
{{- define "edk-enterprise.validateReplicaGuardrails" -}}
{{- $availability := default dict .Values.availability -}}
{{- $verifiedHaRoles := list -}}
{{- if and (hasKey $availability "verifiedHaRoles") (ne $availability.verifiedHaRoles nil) -}}
{{- if not (kindIs "slice" $availability.verifiedHaRoles) -}}
{{- fail "availability.verifiedHaRoles must be a list" -}}
{{- end -}}
{{- $verifiedHaRoles = $availability.verifiedHaRoles -}}
{{- end -}}
{{- range $role := $verifiedHaRoles -}}
{{- if has $role (list "platform" "tenant-kms" "blob" "wallet-interaction" "monolith") -}}
{{- fail (printf "availability.verifiedHaRoles cannot include %q: single-writer migrations or private ReadWriteOnce storage require a singleton" $role) -}}
{{- end -}}
{{- if and (not (hasKey $.Values.services $role)) (ne $role "verifier-api") -}}
{{- fail (printf "unknown role %q in availability.verifiedHaRoles" $role) -}}
{{- end -}}
{{- end -}}
{{- if eq (include "edk-enterprise.topologyMode" .) "distributed" -}}
{{- range $name, $svc := .Values.services -}}
{{- if $svc.enabled -}}
{{- if eq $name "verifier" -}}
{{- range $entry := $svc.env -}}
{{- if eq $entry.name "VERIFIER_HA_MODE" -}}
{{- fail "services.verifier.env must not override VERIFIER_HA_MODE; the chart derives concurrent execution from replica and rollout safety" -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- $replicas := 1 -}}
{{- if and (hasKey $svc "replicas") (ne $svc.replicas nil) -}}
{{- $replicas = int $svc.replicas -}}
{{- end -}}
{{- if lt $replicas 0 -}}
{{- fail (printf "services.%s.replicas must be >= 0; got %d" $name $replicas) -}}
{{- end -}}
{{- $roleName := include "edk-enterprise.serviceRoleName" $name -}}
{{- if and (gt $replicas 1) (not (has $roleName $verifiedHaRoles)) -}}
{{- fail (printf "services.%s.replicas=%d is blocked: role %q is unverified for multi-replica operation; keep replicas <= 1 or add %q to availability.verifiedHaRoles only after HA verification" $name $replicas $roleName $roleName) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- else -}}
{{- $monolithReplicas := 1 -}}
{{- if and (hasKey .Values.monolith "replicas") (ne .Values.monolith.replicas nil) -}}
{{- $monolithReplicas = int .Values.monolith.replicas -}}
{{- end -}}
{{- if lt $monolithReplicas 0 -}}
{{- fail (printf "monolith.replicas must be >= 0; got %d" $monolithReplicas) -}}
{{- end -}}
{{- if and (gt $monolithReplicas 1) (not (has "monolith" $verifiedHaRoles)) -}}
{{- fail (printf "monolith.replicas=%d is blocked: monolith is unverified for multi-replica operation; keep replicas <= 1 or add \"monolith\" to availability.verifiedHaRoles only after HA verification" $monolithReplicas) -}}
{{- end -}}
{{- range $name := list "admin-console" "admin-console-tenant" "business-wallet" -}}
{{- $svc := index $.Values.services $name -}}
{{- if and $svc $svc.enabled -}}
{{- $replicas := 1 -}}
{{- if and (hasKey $svc "replicas") (ne $svc.replicas nil) -}}
{{- $replicas = int $svc.replicas -}}
{{- end -}}
{{- if lt $replicas 0 -}}
{{- fail (printf "services.%s.replicas must be >= 0; got %d" $name $replicas) -}}
{{- end -}}
{{- $roleName := include "edk-enterprise.serviceRoleName" $name -}}
{{- if and (gt $replicas 1) (not (has $roleName $verifiedHaRoles)) -}}
{{- fail (printf "services.%s.replicas=%d is blocked: role %q is unverified for multi-replica operation; keep replicas <= 1 or add %q to availability.verifiedHaRoles only after HA verification" $name $replicas $roleName $roleName) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/* Validate the selected Gateway API TLS termination mode and its required inputs. */}}
{{- define "edk-enterprise.validateGatewayTls" -}}
{{- if .Values.gateway.enabled -}}
{{- $mode := .Values.gateway.tls.mode -}}
{{- if not (has $mode (list "secret" "certManager" "external")) -}}
{{- fail (printf "gateway.tls.mode must be one of secret, certManager, external (got %q)." $mode) -}}
{{- end -}}
{{- if and (eq $mode "secret") (eq (trim (default "" .Values.gateway.tls.secretName)) "") -}}
{{- fail "gateway.tls.mode=secret requires gateway.tls.secretName to reference an existing wildcard TLS Secret." -}}
{{- end -}}
{{- if and (eq $mode "certManager") (eq (trim (default "" .Values.gateway.tls.clusterIssuer)) "") -}}
{{- fail "gateway.tls.mode=certManager requires gateway.tls.clusterIssuer." -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Workload assertion public keys the platform mounts. The wallet workloads are
optional and disabled by default; did, blob, issuer and verifier are optional
too (the federation profile runs without them). An optional workload's key is
projected when the workload is enabled, or when the installed platform Secret
already holds it because its key set was generated with that workload.
Requires dict root + secretName.
*/}}
{{- define "edk-enterprise.secretAuthority.assertionPublicKeys" -}}
{{- $root := .root -}}
{{- $installed := dict -}}
{{- with lookup "v1" "Secret" $root.Release.Namespace .secretName -}}
{{- $installed = default dict .data -}}
{{- end -}}
{{- $optional := dict -}}
{{- range $role := list "did" "blob" "issuer" "verifier" "wallet-unit" "wallet-interaction" "wallet-onboarding" "workflow" "portal" "inbox" -}}
{{- $enabled := false -}}
{{- if eq $role "wallet-onboarding" -}}
{{- $enabled = eq (include "edk-enterprise.walletOnboardingEnabled" $root) "true" -}}
{{- else if and $root.Values.integrations.walletRuntime.enabled (has $role (list "wallet-unit" "wallet-interaction")) -}}
{{- $enabled = true -}}
{{- else if has $role (list "workflow" "portal" "inbox") -}}
{{- /* Journey workloads run beside this release; integrations.<role>.enabled says whether one is there. */ -}}
{{- $enabled = (index $root.Values.integrations $role).enabled -}}
{{- else -}}
{{- $enabled = (index $root.Values.services $role).enabled -}}
{{- end -}}
{{- $_ := set $optional (index $root.Values.serviceIdentity.serviceIds $role) $enabled -}}
{{- end -}}
{{- $keys := dict -}}
{{- if $root.Values.integrations.walletRuntime.enabled -}}
{{- range $role := list "business-wallet-runtime" "service-email" -}}
{{- $id := index $root.Values.serviceIdentity.serviceIds $role -}}
{{- $_ := set $keys $id (printf "%s-assertion.pub.pem" $id) -}}
{{- end -}}
{{- end -}}
{{- /* External journey workloads have role-specific public assertion files only
       while integrated. Their private signing material stays in their own releases. */ -}}
{{- range $role := list "workflow" "portal" "inbox" -}}
{{- if (index $root.Values.integrations $role).enabled -}}
{{- $id := index $root.Values.serviceIdentity.serviceIds $role -}}
{{- $_ := set $keys $id (printf "%s-assertion.pub.pem" $id) -}}
{{- end -}}
{{- end -}}
{{- range $workloadId, $key := $root.Values.secretAuthority.keys.assertionPublicKeys -}}
{{- if or (not (hasKey $optional $workloadId)) (index $optional $workloadId) (hasKey $installed $key) -}}
{{- $_ := set $keys $workloadId $key -}}
{{- end -}}
{{- end -}}
{{- toYaml $keys -}}
{{- end -}}

{{/*
The chart does not generate runtime credentials. Requiring existing Secret
references here prevents otherwise healthy-looking pods from starting without
east-west Authorization headers or software-keystore access.
*/}}
{{- define "edk-enterprise.validateRuntimeSecrets" -}}
{{- $mode := include "edk-enterprise.topologyMode" . -}}
{{- $satelliteEnabled := and (eq $mode "distributed") (or (index .Values.services "tenant-kms").enabled .Values.services.did.enabled .Values.services.blob.enabled (index .Values.services "tenant-as").enabled (index .Values.services "wallet-unit").enabled (index .Values.services "wallet-interaction").enabled (eq (include "edk-enterprise.walletOnboardingEnabled" .) "true") .Values.services.issuer.enabled .Values.services.verifier.enabled) -}}
{{- $identitySecret := trim (default "" .Values.serviceIdentity.internalClientExistingSecret) -}}
{{- $keystoreSecret := trim (default "" .Values.keystore.existingSecret) -}}
{{- $portalBffSecret := trim (default "" .Values.portalBff.existingSecret) -}}
{{- $issuerPipelineSecret := trim (default "" .Values.issuerPipeline.existingSecret) -}}
{{- $federationSessionSecret := trim (default "" .Values.federationSessionEncryption.existingSecret) -}}
{{- $tenantAsEnabled := index .Values.services "tenant-as" -}}
{{- if hasKey .Values.serviceIdentity "internalClientSecretKey" -}}
{{- fail "serviceIdentity.internalClientSecretKey is no longer supported. Set serviceIdentity.clientSecretKeys.<role> to a distinct Kubernetes Secret key for each satellite client." -}}
{{- end -}}
{{- $catalog := include "edk-enterprise.serviceIdentity.catalogYaml" . | fromYaml -}}
{{- $usedSecretKeys := dict -}}
{{- range $role, $row := $catalog.roles -}}
{{- $ctx := dict "root" $ "role" $role -}}
{{- $needsSecret := eq (include "edk-enterprise.serviceIdentity.roleNeedsClientSecret" $ctx) "true" -}}
{{- if and $satelliteEnabled (eq $identitySecret "") (or $needsSecret (and (eq $role "platform") (ne (include "edk-enterprise.serviceIdentity.skipStatic" $ctx) "true"))) -}}
{{- fail (printf "serviceIdentity.internalClientExistingSecret is required for the %s client. Create a Secret containing the distinct keys in serviceIdentity.clientSecretKeys." $role) -}}
{{- end -}}
{{- if $needsSecret -}}
{{- $key := include "edk-enterprise.serviceIdentity.clientSecretKey" (dict "root" $ "role" $role) -}}
{{- if hasKey $usedSecretKeys $key -}}
{{- fail (printf "serviceIdentity.clientSecretKeys values must be distinct; %s and %s both use %s" (index $usedSecretKeys $key) $role $key) -}}
{{- end -}}
{{- $_ := set $usedSecretKeys $key $role -}}
{{- end -}}
{{- end -}}
{{- if and (or .Values.services.platform.enabled (index .Values.services "tenant-kms").enabled) (eq $keystoreSecret "") -}}
{{- fail "keystore.existingSecret is required when platform or tenant-kms is enabled. Create a Kubernetes Secret (for example edk-runtime-secrets) containing the key configured by keystore.passwordKey (default: keystore-password), then reference that Secret by name." -}}
{{- end -}}
{{- if and .Values.services.platform.enabled (index .Values.services "admin-console").enabled (eq $portalBffSecret "") -}}
{{- fail "portalBff.existingSecret is required when platform and admin-console are enabled. Create a Kubernetes Secret containing the key configured by portalBff.clientSecretKey, then reference that Secret by name." -}}
{{- end -}}
{{- if and .Values.services.issuer.enabled (eq $issuerPipelineSecret "") -}}
{{- fail "issuerPipeline.existingSecret is required when the issuer service is enabled. Create a Kubernetes Secret containing independent 32-byte base64url values under issuerPipeline.masterKekKey and issuerPipeline.blindIndexKey, then reference that Secret by name." -}}
{{- end -}}
{{- if eq .Values.issuerPipeline.masterKekKey .Values.issuerPipeline.blindIndexKey -}}
{{- fail "issuerPipeline.masterKekKey and issuerPipeline.blindIndexKey must be distinct Secret keys." -}}
{{- end -}}
{{- if and (or (eq $mode "monolith") (and $tenantAsEnabled $tenantAsEnabled.enabled)) (eq $federationSessionSecret "") -}}
{{- fail "federationSessionEncryption.existingSecret is required when the monolith or tenant-as service is enabled. Create a Kubernetes Secret containing an independent 32-byte standard base64 value under federationSessionEncryption.key, then reference that Secret by name." -}}
{{- end -}}
{{- if eq .Values.portalBff.kms.encryptionKeyAlias .Values.portalBff.kms.handleHmacKeyAlias -}}
{{- fail "portalBff.kms.encryptionKeyAlias and portalBff.kms.handleHmacKeyAlias must be distinct." -}}
{{- end -}}
{{- $secretWorkloads := list "platform" -}}
{{- if eq $mode "distributed" -}}
{{- $secretWorkloads = list "platform" "tenant-kms" "tenant-as" "did" "blob" "issuer" "verifier" "wallet-unit" "wallet-interaction" "wallet-onboarding" -}}
{{- end -}}
{{- range $name := $secretWorkloads -}}
{{- $service := index $.Values.services $name -}}
{{- if and $service.enabled (eq (trim (default "" (index $.Values.secretAuthority.existingSecrets $name))) "") -}}
{{- fail (printf "secretAuthority.existingSecrets.%s is required when services.%s.enabled=true; reference a workload-isolated Secret containing the configured secret-authority coordinates and key files." $name $name) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/* Fail closed on invalid verifier backend placement (integrated | compact | split). */}}
{{- define "edk-enterprise.validateVerifierPlacement" -}}
{{- $placement := include "edk-enterprise.verifierBackendPlacement" . -}}
{{- $api := default dict .Values.services.verifierApi -}}
{{- $apiEnabled := default false $api.enabled -}}
{{- $delegated := default list .Values.services.verifier.delegatedTenants -}}
{{- if not (has $placement (list "integrated" "compact" "split")) -}}
{{- fail (printf "services.verifier.backendPlacement must be one of integrated, compact, split; got %q" $placement) -}}
{{- end -}}
{{- if and $apiEnabled (ne $placement "split") -}}
{{- fail (printf "services.verifierApi.enabled=true requires services.verifier.backendPlacement=split; got %q" $placement) -}}
{{- end -}}
{{- if and (gt (len $delegated) 0) (ne $placement "split") -}}
{{- fail (printf "services.verifier.delegatedTenants requires services.verifier.backendPlacement=split; got %q" $placement) -}}
{{- end -}}
{{- if or (eq $placement "compact") (eq $placement "split") -}}
{{- if ne (include "edk-enterprise.topologyMode" .) "distributed" -}}
{{- fail (printf "services.verifier.backendPlacement=%s requires topology.mode=distributed" $placement) -}}
{{- end -}}
{{- if not .Values.services.verifier.enabled -}}
{{- fail (printf "services.verifier.backendPlacement=%s requires services.verifier.enabled=true" $placement) -}}
{{- end -}}
{{- if not (and .Values.spiffe.enabled (eq (include "edk-enterprise.spiffeActive" .) "true")) -}}
{{- fail (printf "services.verifier.backendPlacement=%s requires spiffe.enabled=true and grpc.authMode=spiffe" $placement) -}}
{{- end -}}
{{- end -}}
{{- if eq $placement "split" -}}
{{- if not $apiEnabled -}}
{{- fail "services.verifier.backendPlacement=split requires services.verifierApi.enabled=true" -}}
{{- end -}}
{{- if not .Values.grpc.enabled -}}
{{- fail "services.verifier.backendPlacement=split requires grpc.enabled=true" -}}
{{- end -}}
{{- if default false $api.grpcEnabled -}}
{{- fail "services.verifierApi.grpcEnabled must be false; verifier-api is a REST-only adapter" -}}
{{- end -}}
{{- if not (kindIs "slice" $delegated) -}}
{{- fail "services.verifier.delegatedTenants must be a list of customer tenant UUIDs" -}}
{{- end -}}
{{- if eq (len $delegated) 0 -}}
{{- fail "services.verifier.backendPlacement=split requires a non-empty services.verifier.delegatedTenants list of customer tenant UUIDs" -}}
{{- end -}}
{{- if ne (len $delegated) (len (uniq $delegated)) -}}
{{- fail "services.verifier.delegatedTenants must not contain duplicate tenant IDs" -}}
{{- end -}}
{{- range $tenantId := $delegated -}}
{{- $tid := trim (toString $tenantId) -}}
{{- $lower := lower $tid -}}
{{- if or (eq $tid "") (contains "*" $tid) (eq $lower "platform") (eq $lower "default") (not (regexMatch "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$" $tid)) -}}
{{- fail (printf "services.verifier.delegatedTenants entry %q is invalid: must be an explicit customer tenant UUID (wildcards, platform, and default are forbidden)" $tid) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.validateTopology" -}}
{{- $mode := include "edk-enterprise.topologyMode" . -}}
{{- range $console := list "federation-console" "federation-console-tenant" -}}
{{- $consoleSvc := index $.Values.services $console -}}
{{- if and $consoleSvc $consoleSvc.enabled (ne $mode "distributed") -}}
{{- fail (printf "services.%s.enabled is supported only with topology.mode=distributed; the federation console cannot run in monolith mode." $console) -}}
{{- end -}}
{{- end -}}
{{- if not (has $mode (list "distributed" "monolith")) -}}
{{- fail (printf "topology.mode must be distributed or monolith (got %q)" $mode) -}}
{{- end -}}
{{- end -}}

{{/*
Email is optional in either topology. When present, render one shared account
configuration into the application process that owns EmailService. SMTP secrets
remain resource-bound secret-management data and never become Helm values.
*/}}
{{- define "edk-enterprise.validateEmail" -}}
{{- if .Values.email.enabled -}}
{{- $account := index .Values.email.accounts "default" -}}
{{- if ne $account.transportId "smtp" -}}
{{- fail "email.accounts.default.transportId must be smtp; the chart's deployment account renderer supports SMTP only" -}}
{{- end -}}
{{- if eq (trim $account.fromAddress) "" -}}
{{- fail "email.accounts.default.fromAddress is required when email.enabled=true" -}}
{{- end -}}
{{- if eq (trim $account.smtp.host) "" -}}
{{- fail "email.accounts.default.smtp.host is required when email.enabled=true" -}}
{{- end -}}
{{- if and $account.smtp.useStarttls $account.smtp.useSsl -}}
{{- fail "email.accounts.default.smtp.useStarttls and useSsl cannot both be true" -}}
{{- end -}}
{{- if and (ne (trim $account.smtp.username) "") (not (or $account.smtp.useStarttls $account.smtp.useSsl)) -}}
{{- fail "authenticated SMTP requires email.accounts.default.smtp.useStarttls or useSsl" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.emailEnv" -}}
{{- if .Values.email.enabled -}}
{{- $account := index .Values.email.accounts "default" -}}
- name: VDX_SERVICE_EMAIL_ROUTING_DEFAULT_ACCOUNT_ID
  value: {{ .Values.email.routing.defaultAccountId | quote }}
- name: VDX_SERVICE_EMAIL_ACCOUNTS_DEFAULT_TRANSPORT_ID
  value: {{ $account.transportId | quote }}
- name: VDX_SERVICE_EMAIL_ACCOUNTS_DEFAULT_FROM_ADDRESS
  value: {{ $account.fromAddress | quote }}
{{- with $account.fromName }}
- name: VDX_SERVICE_EMAIL_ACCOUNTS_DEFAULT_FROM_NAME
  value: {{ . | quote }}
{{- end }}
{{- with $account.replyTo }}
- name: VDX_SERVICE_EMAIL_ACCOUNTS_DEFAULT_REPLY_TO
  value: {{ . | quote }}
{{- end }}
- name: VDX_SERVICE_EMAIL_ACCOUNTS_DEFAULT_SMTP_HOST
  value: {{ $account.smtp.host | quote }}
- name: VDX_SERVICE_EMAIL_ACCOUNTS_DEFAULT_SMTP_PORT
  value: {{ $account.smtp.port | quote }}
{{- with $account.smtp.username }}
- name: VDX_SERVICE_EMAIL_ACCOUNTS_DEFAULT_SMTP_USERNAME
  value: {{ . | quote }}
{{- end }}
- name: VDX_SERVICE_EMAIL_ACCOUNTS_DEFAULT_SMTP_USE_STARTTLS
  value: {{ $account.smtp.useStarttls | quote }}
- name: VDX_SERVICE_EMAIL_ACCOUNTS_DEFAULT_SMTP_USE_SSL
  value: {{ $account.smtp.useSsl | quote }}
- name: VDX_SERVICE_EMAIL_ACCOUNTS_DEFAULT_SMTP_CONNECTION_TIMEOUT_MS
  value: {{ $account.smtp.connectionTimeoutMs | quote }}
- name: VDX_SERVICE_EMAIL_ACCOUNTS_DEFAULT_SMTP_READ_TIMEOUT_MS
  value: {{ $account.smtp.readTimeoutMs | quote }}
{{- with .Values.email.allowedPrivateDestinations }}
- name: VDX_SERVICE_EMAIL_SMTP_ALLOWED_PRIVATE_DESTINATIONS
  value: {{ . | quote }}
{{- end }}
{{- end -}}
{{- end -}}

{{/* Runtime configuration shared by every secret-consuming satellite. */}}
{{- define "edk-enterprise.secretAuthoritySatelliteConfig" -}}
# The local service identity is cryptographically bound into the execution
# assertion and must equal secret.authority.satellite.workload-id.
sphereon:
  service:
    id: {{ .workloadId | quote }}
secret:
  authority:
    allowed-clock-skew-millis: 5000
    satellite:
      workload-id: {{ .workloadId | quote }}
      workload-hosting-revision: 1
      assertion:
        issuer: sphereon-secret-workload
        audience: enterprise-platform
        ttl-millis: 30000
        signing-key: ${env:SECRET_AUTHORITY_SATELLITE_ASSERTION_SIGNING_KEY}
      permit:
        issuer: enterprise-platform
        audience: sphereon-secret-use
        verification-keys: ${env:SECRET_AUTHORITY_SATELLITE_PERMIT_VERIFICATION_KEYS}
{{- end -}}

{{/* Fixed runtime pools used by every tenant workload's local secret broker. */}}
{{- define "edk-enterprise.secretManagementSatelliteDatabaseConfig" -}}
{{- $tenantDb := .Values.database.tenant -}}
database:
  app:
    # The platform barrier owns DDL and authority persistence. Satellites receive
    # only the tenant-serving runtime role for their local persistence.
    secret-management-tenant:
      dialect: {{ .Values.database.dialect }}
      isolation: shared
      host: {{ $tenantDb.host }}
      port: {{ $tenantDb.port }}
      database: {{ $tenantDb.name }}
      username: secret_management_tenant_serving
      password: ${env:EDK_SECRET_MANAGEMENT_TENANT_DB_PASSWORD}
      pool:
        dedicated-pool: true
    secret-management-runtime:
      dialect: {{ .Values.database.dialect }}
      isolation: shared
      host: {{ $tenantDb.host }}
      port: {{ $tenantDb.port }}
      database: {{ $tenantDb.name }}
      username: secret_management_runtime
      password: ${env:EDK_SECRET_MANAGEMENT_RUNTIME_DB_PASSWORD}
      pool:
        dedicated-pool: true
{{- end -}}

{{/* Platform-owned command families every satellite resolves over gRPC. */}}
{{- define "edk-enterprise.remotePlatformRoutingModules" -}}
platform:
  target: SERVER
  transport: GRPC
  endpoint: {{ printf "grpc://%s:%v" (include "edk-enterprise.serviceName" (dict "root" . "name" "platform")) .Values.grpc.port | quote }}
  serviceTokenAudience: {{ include "edk-enterprise.serviceAudience" (dict "root" . "name" "platform") | quote }}
  services:
    config:
      target: SERVER
      transport: GRPC
      endpoint: {{ printf "grpc://%s:%v" (include "edk-enterprise.serviceName" (dict "root" . "name" "platform")) .Values.grpc.port | quote }}
      serviceTokenAudience: {{ include "edk-enterprise.serviceAudience" (dict "root" . "name" "platform") | quote }}
    # The tenant-AS managed-signing central read binds its own workload token and refuses a
    # route that would forward the inbound session bearer instead.
    "[authorization-server-signing-authority]":
      preferServiceTokenOverSessionBearer: true
application:
  target: SERVER
  transport: GRPC
  endpoint: {{ printf "grpc://%s:%v" (include "edk-enterprise.serviceName" (dict "root" . "name" "platform")) .Values.grpc.port | quote }}
  serviceTokenAudience: {{ include "edk-enterprise.serviceAudience" (dict "root" . "name" "platform") | quote }}
{{- end -}}

{{/* The platform is both the central permit issuer and a satellite consumer. */}}
{{- define "edk-enterprise.secretAuthorityPlatformConfig" -}}
sphereon:
  service:
    id: service-platform
secret:
  authority:
    allowed-clock-skew-millis: 5000
    central:
      permit:
        issuer: enterprise-platform
        audience: sphereon-secret-use
        signing-key: ${env:SECRET_AUTHORITY_CENTRAL_PERMIT_SIGNING_KEY}
      assertion:
        issuer: sphereon-secret-workload
        audience: enterprise-platform
        verification-keys: ${env:SECRET_AUTHORITY_CENTRAL_ASSERTION_VERIFICATION_KEYS}
    satellite:
      workload-id: service-platform
      workload-hosting-revision: 1
      assertion:
        issuer: sphereon-secret-workload
        audience: enterprise-platform
        ttl-millis: 30000
        signing-key: ${env:SECRET_AUTHORITY_SATELLITE_ASSERTION_SIGNING_KEY}
      permit:
        issuer: enterprise-platform
        audience: sphereon-secret-use
        verification-keys: ${env:SECRET_AUTHORITY_SATELLITE_PERMIT_VERIFICATION_KEYS}
{{- end -}}

{{/*
Route-only services have no local tenant keystore. The chart has no external
tenant-KMS target override, so rendering those services without tenant-kms
would create endpoints that can never provision or use tenant keys.
*/}}
{{- define "edk-enterprise.validateTenantKmsDependency" -}}
{{- if eq (include "edk-enterprise.topologyMode" .) "distributed" -}}
{{- $kmsConsumerEnabled := or .Values.services.did.enabled (index .Values.services "tenant-as").enabled .Values.services.issuer.enabled .Values.services.verifier.enabled -}}
{{- if and $kmsConsumerEnabled (not (index .Values.services "tenant-kms").enabled) -}}
{{- fail "services.tenant-kms.enabled must be true while did, tenant-as, issuer, or verifier is enabled: these route-only services send tenant key operations to the in-chart tenant-kms service." -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/* Validate the service graph represented by the service-specific routes. */}}
{{- define "edk-enterprise.validateRuntimeDependencies" -}}
{{- if eq (include "edk-enterprise.topologyMode" .) "distributed" -}}
{{- range $console := list "federation-console" "federation-console-tenant" -}}
{{- $consoleSvc := index $.Values.services $console -}}
{{- if and $consoleSvc $consoleSvc.enabled -}}
{{- if not $.Values.services.platform.enabled -}}
{{- fail (printf "services.platform.enabled must be true while %s is enabled: the console requires the platform management API." $console) -}}
{{- end -}}
{{- if not (index $.Values.services "tenant-as").enabled -}}
{{- fail (printf "services.tenant-as.enabled must be true while %s is enabled: tenant sign-in and Explicit Registration run on the tenant authorization server." $console) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if and .Values.services.issuer.enabled (not (index .Values.services "tenant-as").enabled) -}}
{{- fail "services.tenant-as.enabled must be true while issuer is enabled: the issuer routes OAuth2 commands to tenant-as." -}}
{{- end -}}
{{- if and .Values.services.verifier.enabled (not .Values.services.did.enabled) -}}
{{- fail "services.did.enabled must be true while verifier is enabled: the verifier routes DID resolution commands to did." -}}
{{- end -}}
{{- if and (index .Values.services "wallet-interaction").enabled (not (index .Values.services "wallet-unit").enabled) -}}
{{- fail "services.wallet-unit.enabled must be true while wallet-interaction is enabled: wallet interaction routes HSM policy authorization to wallet-unit." -}}
{{- end -}}
{{- if and (eq (include "edk-enterprise.walletOnboardingEnabled" .) "true") (not (index .Values.services "tenant-kms").enabled) -}}
{{- fail "services.tenant-kms.enabled must be true while wallet onboarding is enabled: wallet onboarding routes entitlement signing and key lifecycle to tenant-kms." -}}
{{- end -}}
{{- if and (eq (include "edk-enterprise.walletOnboardingServiceEnabled" .) "true") (not (index .Values.services "wallet-unit").enabled) -}}
{{- fail "services.wallet-unit.enabled must be true while services.wallet-onboarding.enabled=true: onboarding requires the wallet-unit activation and lifecycle boundary." -}}
{{- end -}}
{{- if eq (include "edk-enterprise.walletOnboardingIntegrationEnabled" .) "true" -}}
{{- $_ := include "edk-enterprise.walletOnboardingServiceName" . -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
The OpenAPI documents the enterprise services publish. A release without wallet workloads publishes the
operations of the EDK product only; with a wallet workload enabled the services publish the complete
documents, as the image carries them.
*/}}
{{- define "edk-enterprise.openapiPublishedProductConfig" -}}
{{- if or .Values.integrations.walletRuntime.enabled (index .Values.services "wallet-unit").enabled (index .Values.services "wallet-interaction").enabled (index .Values.services "wallet-onboarding").enabled (index .Values.services "business-wallet").enabled -}}
# A wallet workload is enabled: this service publishes the complete OpenAPI documents.
{{- else -}}
# No wallet workload is enabled: this service publishes the OpenAPI operations of the EDK product only.
openapi:
  published-product: edk
{{- end -}}
{{- end -}}

{{/* Shared with the default security profile in compose/config. Explicit profiles and command policy still apply. */}}
{{- define "edk-enterprise.authenticationAssuranceDefaults" -}}
"profiles.default-required-aal": "aal1"
"profiles.default-cross-border-policy": "allow"
"commands.default-required-aal": "aal1"
{{- end -}}

{{/* Issuer and verifier use platform semantic model elements and tenant AS invitations.
     Scope both routes to the specific service, never to the entire module. */}}
{{- define "edk-enterprise.credentialRoutingModules" -}}
{{- range $module, $route := dict "model" (dict "service" "element" "target" "platform") "invitation" (dict "service" "service" "target" "tenant-as") }}
{{ $module }}:
  services:
    {{ $route.service }}:
      target: SERVER
      transport: GRPC
      endpoint: {{ printf "grpc://%s:%v" (include "edk-enterprise.serviceName" (dict "root" $ "name" $route.target)) $.Values.grpc.port | quote }}
      serviceTokenAudience: {{ include "edk-enterprise.serviceAudience" (dict "root" $ "name" $route.target) | quote }}
      preferServiceTokenOverSessionBearer: true
      timeoutMs: 15000
{{- end }}
{{- end }}

{{- define "edk-enterprise.platformAudienceWithIdentityOwner" -}}
{{- $roles := .roles -}}
{{- if (index .root.Values.services "tenant-as").enabled -}}
{{- $roles = append $roles "tenant-as" -}}
{{- end -}}
{{- $audiences := list -}}
{{- range $role := $roles -}}
{{- $audiences = append $audiences (include "edk-enterprise.serviceAudience" (dict "root" $.root "name" $role)) -}}
{{- end -}}
{{- join "," $audiences -}}
{{- end -}}

{{- define "edk-enterprise.validateAuthz" -}}
{{- $authz := default dict .Values.authz -}}
{{- $pdp := default dict $authz.policyEngine -}}
{{- $pdpType := lower (trim (toString (default "" $pdp.type))) -}}
{{- $ra := default dict $authz.resourceAuthorization -}}
{{- if ne $pdpType "" -}}
{{- if not (has $pdpType (list "opa" "cedarling")) -}}
{{- fail (printf "authz.policyEngine.type must be opa or cedarling when set; got %q." (toString $pdp.type)) -}}
{{- end -}}
{{- if eq (trim (toString (default "" $pdp.endpoint))) "" -}}
{{- fail "authz.policyEngine.endpoint is required when authz.policyEngine.type is set" -}}
{{- end -}}
{{- end -}}
{{- if and (ne (trim (toString (default "" $ra.tenants))) "") (eq $pdpType "") -}}
{{- fail "authz.policyEngine.type (opa or cedarling) and endpoint are required when authz.resourceAuthorization.tenants is set" -}}
{{- end -}}
{{- end -}}

{{- define "edk-enterprise.resourceAuthorizationEnv" -}}
{{- $authz := default dict .Values.authz -}}
{{- $pdp := default dict $authz.policyEngine -}}
{{- $pdpType := lower (trim (toString (default "" $pdp.type))) -}}
{{- if eq $pdpType "opa" }}
- name: AUTHZ_POLICY_DEFAULT_ENGINE
  value: "pdp"
- name: AUTHZ_POLICY_ENGINES_PDP_TYPE
  value: "opa"
- name: AUTHZ_POLICY_ENGINES_PDP_ENDPOINT
  value: {{ $pdp.endpoint | quote }}
- name: AUTHZ_POLICY_ENGINES_PDP_POLICY_PATH
  value: {{ $pdp.policyPath | default "/v1/data/sphereon/authz" | quote }}
- name: AUTHZ_POLICY_ENGINES_PDP_HEALTH_PATH
  value: {{ $pdp.healthPath | default "/health" | quote }}
{{- else if eq $pdpType "cedarling" }}
- name: AUTHZ_POLICY_DEFAULT_ENGINE
  value: "pdp"
- name: AUTHZ_POLICY_ENGINES_PDP_TYPE
  value: "cedarling"
- name: AUTHZ_POLICY_ENGINES_PDP_BASE_URL
  value: {{ $pdp.endpoint | quote }}
- name: AUTHZ_POLICY_ENGINES_PDP_EVALUATION_PATH
  value: {{ $pdp.evaluationPath | default "/cedarling/validated-identity/evaluation" | quote }}
- name: AUTHZ_POLICY_ENGINES_PDP_HEALTH_PATH
  value: {{ $pdp.healthPath | default "/health" | quote }}
- name: AUTHZ_POLICY_ENGINES_PDP_ENTITY_NAMESPACE
  value: {{ $pdp.entityNamespace | default "VdxPolicy" | quote }}
{{- end }}
{{- $ra := default dict $authz.resourceAuthorization -}}
{{- with $ra.tenants }}
- name: AUTHZ_RESOURCE_AUTHORIZATION_TENANTS
  value: {{ . | quote }}
{{- end }}
{{- with $ra.domainModes }}
- name: AUTHZ_RESOURCE_AUTHORIZATION_DOMAIN_MODES
  value: {{ . | quote }}
{{- end }}
{{- with $ra.administratorParties }}
- name: AUTHZ_RESOURCE_AUTHORIZATION_ADMINISTRATOR_PARTIES
  value: {{ . | quote }}
{{- end }}
{{- with $ra.minimumEntitlementRevisions }}
- name: AUTHZ_RESOURCE_AUTHORIZATION_MINIMUM_ENTITLEMENT_REVISIONS
  value: {{ . | quote }}
{{- end }}
{{- if $ra.requirePolicyRevision }}
- name: AUTHZ_RESOURCE_AUTHORIZATION_REQUIRE_POLICY_REVISION
  value: "true"
{{- end }}
{{- with $ra.policyRevisions }}
- name: AUTHZ_RESOURCE_AUTHORIZATION_POLICY_REVISIONS
  value: {{ . | quote }}
{{- end }}
{{- end -}}
