import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {resolve, dirname} from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, '../../../..')
const edkChart = resolve(repoRoot, 'customer/edk/helm/edk-enterprise')
const vdxChart = resolve(repoRoot, 'deploy/helm/vdx-service')

const edkBaseArgs = [
  '--set', 'global.platformBaseDomain=edk.example.com',
  '--set', 'database.existingSecret=db-sec',
  '--set', 'serviceIdentity.internalClientExistingSecret=id-sec',
  '--set', 'keystore.existingSecret=ks-sec',
  '--set', 'portalBff.existingSecret=bff-sec',
  '--set', 'issuerPipeline.existingSecret=ip-sec',
  '--set', 'federationSessionEncryption.existingSecret=fed-sec',
  '--set', 'secretAuthority.existingSecrets.platform=sa-p',
  '--set', 'secretAuthority.existingSecrets.tenant-kms=sa-kms',
  '--set', 'secretAuthority.existingSecrets.tenant-as=sa-as',
  '--set', 'secretAuthority.existingSecrets.did=sa-did',
  '--set', 'secretAuthority.existingSecrets.blob=sa-blob',
  '--set', 'secretAuthority.existingSecrets.issuer=sa-iss',
  '--set', 'secretAuthority.existingSecrets.verifier=sa-ver',
  '--set', 'secretAuthority.existingSecrets.wallet-unit=sa-wu',
  '--set', 'secretAuthority.existingSecrets.wallet-interaction=sa-wi',
  '--set', 'secretAuthority.existingSecrets.wallet-onboarding=sa-wo',
]

function helmTemplate(chartPath, extraArgs = []) {
  try {
    const stdout = execFileSync('helm', ['template', 'test-rel', chartPath, ...extraArgs], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    return {ok: true, stdout, stderr: ''}
  } catch (err) {
    return {
      ok: false,
      stdout: err.stdout?.toString?.() ?? '',
      stderr: err.stderr?.toString?.() ?? err.message,
    }
  }
}

function extractDocuments(yamlText, kind) {
  return yamlText
    .replaceAll('\r\n', '\n')
    .split(/^---$/m)
    .filter(doc => new RegExp(`^kind:\\s*${kind}\\s*$`, 'm').test(doc))
}

test('D5 (edk-enterprise): default replicas=1 succeeds; verifier replicas=2 fails closed with default or explicit empty verifiedHaRoles', () => {
  const defaultRes = helmTemplate(edkChart, edkBaseArgs)
  assert.equal(defaultRes.ok, true, defaultRes.stderr)

  const defaultBlock = helmTemplate(edkChart, [...edkBaseArgs, '--set', 'services.verifier.replicas=2'])
  assert.equal(defaultBlock.ok, false, 'verifier replicas=2 should fail closed by default')
  assert.match(defaultBlock.stderr, /services\.verifier\.replicas=2 is blocked/)

  const explicitEmpty = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set', 'services.verifier.replicas=2',
    '--set-json', 'availability.verifiedHaRoles=[]',
  ])
  assert.equal(explicitEmpty.ok, false, 'verifier replicas=2 must fail closed when availability.verifiedHaRoles=[]')
  assert.match(explicitEmpty.stderr, /services\.verifier\.replicas=2 is blocked/)

  const cleared = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set', 'services.verifier.replicas=2',
    '--set-json', 'availability.verifiedHaRoles=["verifier"]',
  ])
  assert.equal(cleared.ok, true, cleared.stderr)
})

test('D5 (vdx-service): default replicaCount=1 succeeds; replicaCount=2 fails closed with default or explicit empty verifiedHaRoles', () => {
  const defaultRes = helmTemplate(vdxChart)
  assert.equal(defaultRes.ok, true, defaultRes.stderr)

  const defaultBlock = helmTemplate(vdxChart, ['--set', 'replicaCount=2', '--set', 'role=verifier'])
  assert.equal(defaultBlock.ok, false, 'replicaCount=2 should fail closed by default')
  assert.match(defaultBlock.stderr, /replicaCount=2 is blocked/)

  const explicitEmpty = helmTemplate(vdxChart, [
    '--set', 'replicaCount=2',
    '--set', 'role=verifier',
    '--set-json', 'availability.verifiedHaRoles=[]',
  ])
  assert.equal(explicitEmpty.ok, false, 'replicaCount=2 must fail closed when availability.verifiedHaRoles=[]')
  assert.match(explicitEmpty.stderr, /replicaCount=2 is blocked/)

  const cleared = helmTemplate(vdxChart, [
    '--set', 'replicaCount=2',
    '--set', 'role=verifier',
    '--set-json', 'availability.verifiedHaRoles=["verifier"]',
  ])
  assert.equal(cleared.ok, true, cleared.stderr)
})

test('B6 (edk-enterprise): bidirectional SPIFFE mode agreement rejects contradictions and accepts consistent configs', () => {
  const jwtWithSpiffe = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set', 'grpc.authMode=service-jwt',
    '--set', 'spiffe.enabled=true',
  ])
  assert.equal(jwtWithSpiffe.ok, false, 'service-jwt + spiffe.enabled=true must fail')
  assert.match(jwtWithSpiffe.stderr, /spiffe\.enabled=true requires grpc\.authMode=spiffe/)

  const spiffeDisabled = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set', 'grpc.authMode=spiffe',
    '--set', 'spiffe.enabled=false',
    '--set', 'spiffe.trustDomain=example.org',
  ])
  assert.equal(spiffeDisabled.ok, false, 'grpc.authMode=spiffe + spiffe.enabled=false must fail')
  assert.match(spiffeDisabled.stderr, /grpc\.authMode=spiffe cannot be combined with spiffe\.enabled=false/)

  const consistentSpiffe = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set', 'grpc.authMode=spiffe',
    '--set', 'spiffe.enabled=true',
    '--set', 'spiffe.trustDomain=example.org',
  ])
  assert.equal(consistentSpiffe.ok, true, consistentSpiffe.stderr)

  const consistentJwt = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set', 'grpc.authMode=service-jwt',
    '--set', 'spiffe.enabled=false',
  ])
  assert.equal(consistentJwt.ok, true, consistentJwt.stderr)
})

test('B6 (edk-enterprise): skip only covered SPIFFE secrets and preserve explicit false and service-jwt', () => {
  const spiffe = ['--set', 'grpc.authMode=spiffe', '--set', 'spiffe.enabled=true', '--set', 'spiffe.trustDomain=example.org']
  const render = extra => {
    const result = helmTemplate(edkChart, [...edkBaseArgs, ...extra])
    assert.equal(result.ok, true, result.stderr)
    return result.stdout
  }
  const wallet = [
    '--set', 'global.walletImageRegistry=registry.example.org/wallet',
    '--set', 'services.wallet-unit.enabled=true',
    '--set', 'services.wallet-interaction.enabled=true',
    '--set', 'services.wallet-onboarding.enabled=true',
    '--set-json', 'secretManagement.internalResolution.allowedServiceActors=["blob-service","did-service","issuer-service","kms-service","tenant-as-service","verifier-service","wallet-onboarding-service","wallet-unit-service","wallet-interaction-service"]',
  ]
  const skipped = render([...spiffe, ...wallet, '--set', 'serviceIdentity.clientSecretKeys.blob=did-service-client-secret'])
  assert.doesNotMatch(skipped, /\b(?:SERVER_SERVICE_IDENTITY_CLIENT_SECRET|WALLET_ONBOARDING_SERVICE_CLIENT_SECRET|EDK_INTERNAL_CLIENT_SECRET(?:_(?:BLOB|DID|ISSUER|PLATFORM|TENANT_AS|TENANT_KMS|VERIFIER|WALLET_\w+))?)\b/)
  assert.match(skipped, /EDK_INTERNAL_CLIENT_SECRET_AS_SIGNING_MANAGEMENT/)
  assert.match(skipped, /EDK_INTERNAL_CLIENT_SECRET_TRUST_DOMAIN_IDENTIFIER/)
  assert.match(skipped, /ADMIN_CONSOLE_WORKLOAD_CLIENT_SECRET/)
  assert.match(skipped, /SERVER_SERVICE_IDENTITY_CLIENT_ID/)
  const explicitFalse = render([...spiffe, ...wallet, '--set', 'spiffe.skipStaticFirstPartySecrets=false'])
  assert.match(explicitFalse, /VDX_SPIFFE_SKIP_STATIC_FIRST_PARTY_SECRETS\s+value: "false"/)
  for (const legacy of [explicitFalse, render(wallet)]) {
    assert.match(legacy, /\bSERVER_SERVICE_IDENTITY_CLIENT_SECRET\b/)
    assert.match(legacy, /\bEDK_INTERNAL_CLIENT_SECRET_ISSUER\b/)
    assert.match(legacy, /\bWALLET_ONBOARDING_SERVICE_CLIENT_SECRET\b/)
    assert.match(legacy, /client-secret: \$\{env:EDK_INTERNAL_CLIENT_SECRET_BLOB\}/)
  }
  const custom = render([...spiffe, '--set', 'serviceIdentity.clientIds.blob=customer-blob',
    '--set-json', 'secretManagement.internalResolution.allowedServiceActors=["customer-blob","did-service","issuer-service","kms-service","tenant-as-service","verifier-service"]'])
  assert.match(custom, /client-secret: \$\{env:EDK_INTERNAL_CLIENT_SECRET_BLOB\}/)
  assert.match(custom, /name: EDK_INTERNAL_CLIENT_SECRET_BLOB/)
  assert.doesNotMatch(custom, /EDK_INTERNAL_CLIENT_SECRET_DID/)
  const noSecret = [...spiffe, '--set', 'serviceIdentity.internalClientExistingSecret=']
  const missingAuxiliary = helmTemplate(edkChart, [...edkBaseArgs, ...noSecret])
  assert.equal(missingAuxiliary.ok, false)
  assert.match(missingAuxiliary.stderr, /internalClientExistingSecret is required/)
  const coveredOnly = render([...noSecret, '--set', 'services.tenant-as.enabled=false', '--set', 'services.admin-console.enabled=false',
    '--set', 'services.federation-console.enabled=false', '--set', 'services.issuer.enabled=false',
    '--set-json', 'secretManagement.internalResolution.allowedServiceActors=["blob-service","did-service","kms-service","tenant-as-service","verifier-service"]'])
  assert.doesNotMatch(coveredOnly, /EDK_INTERNAL_CLIENT_SECRET|SERVER_SERVICE_IDENTITY_CLIENT_SECRET/)
  assert.match(coveredOnly, /SERVER_SERVICE_IDENTITY_CLIENT_ID/)
})

test('B6 (vdx-service): bidirectional SPIFFE mode agreement rejects contradictions and accepts consistent configs', () => {
  const jwtWithSpiffe = helmTemplate(vdxChart, [
    '--set', 'grpc.authMode=service-jwt',
    '--set', 'spiffe.enabled=true',
  ])
  assert.equal(jwtWithSpiffe.ok, false, 'service-jwt + spiffe.enabled=true must fail')
  assert.match(jwtWithSpiffe.stderr, /spiffe\.enabled=true requires grpc\.authMode=spiffe/)

  const spiffeDisabled = helmTemplate(vdxChart, [
    '--set', 'grpc.authMode=spiffe',
    '--set', 'spiffe.enabled=false',
    '--set', 'spiffe.trustDomain=example.org',
    '--set', 'spiffe.role=verifier',
  ])
  assert.equal(spiffeDisabled.ok, false, 'grpc.authMode=spiffe + spiffe.enabled=false must fail')
  assert.match(spiffeDisabled.stderr, /grpc\.authMode=spiffe cannot be combined with spiffe\.enabled=false/)

  const consistentSpiffe = helmTemplate(vdxChart, [
    '--set', 'grpc.authMode=spiffe',
    '--set', 'spiffe.enabled=true',
    '--set', 'spiffe.trustDomain=example.org',
    '--set', 'spiffe.role=verifier',
  ])
  assert.equal(consistentSpiffe.ok, true, consistentSpiffe.stderr)

  const consistentJwt = helmTemplate(vdxChart, [
    '--set', 'grpc.authMode=service-jwt',
    '--set', 'spiffe.enabled=false',
  ])
  assert.equal(consistentJwt.ok, true, consistentJwt.stderr)
})

test('D7 (edk-enterprise): PDB and HPA are disabled by default and strictly gated on availability.verifiedHaRoles', () => {
  const defaultRes = helmTemplate(edkChart, edkBaseArgs)
  assert.equal(defaultRes.ok, true, defaultRes.stderr)
  assert.equal(extractDocuments(defaultRes.stdout, 'PodDisruptionBudget').length, 0)
  assert.equal(extractDocuments(defaultRes.stdout, 'HorizontalPodAutoscaler').length, 0)

  const globalOptInUnverified = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set', 'pdb.enabled=true',
    '--set', 'hpa.enabled=true',
  ])
  assert.equal(globalOptInUnverified.ok, true, globalOptInUnverified.stderr)
  assert.equal(extractDocuments(globalOptInUnverified.stdout, 'PodDisruptionBudget').length, 0)
  assert.equal(extractDocuments(globalOptInUnverified.stdout, 'HorizontalPodAutoscaler').length, 0)

  const explicitPdbUnverified = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set', 'services.verifier.pdb.enabled=true',
  ])
  assert.equal(explicitPdbUnverified.ok, false)
  assert.match(explicitPdbUnverified.stderr, /services\.verifier\.pdb\.enabled=true is blocked/)

  const explicitHpaUnverified = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set', 'services.verifier.hpa.enabled=true',
  ])
  assert.equal(explicitHpaUnverified.ok, false)
  assert.match(explicitHpaUnverified.stderr, /services\.verifier\.hpa\.enabled=true is blocked/)

  const clearedOptIn = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set-json', 'availability.verifiedHaRoles=["verifier"]',
    '-f', resolve(edkChart, 'examples/verifier-ha-values.yaml'),
  ])
  assert.equal(clearedOptIn.ok, true, clearedOptIn.stderr)
  const pdbs = extractDocuments(clearedOptIn.stdout, 'PodDisruptionBudget')
  const hpas = extractDocuments(clearedOptIn.stdout, 'HorizontalPodAutoscaler')
  assert.equal(pdbs.length, 1)
  assert.equal(hpas.length, 1)
  assert.match(pdbs[0], /app\.kubernetes\.io\/component:\s*verifier/)
  assert.match(hpas[0], /app\.kubernetes\.io\/component:\s*verifier/)

  const deployments = extractDocuments(clearedOptIn.stdout, 'Deployment')
  const verifierDeployment = deployments.find(d => /app\.kubernetes\.io\/component:\s*verifier/.test(d))
  const platformDeployment = deployments.find(d => /app\.kubernetes\.io\/component:\s*platform/.test(d))
  assert.ok(verifierDeployment, 'expected verifier Deployment to be rendered')
  assert.ok(platformDeployment, 'expected platform Deployment to be rendered')
  assert.match(verifierDeployment, /topologyKey: kubernetes.io\/hostname/)
  assert.match(verifierDeployment, /minDomains: 2/)
  assert.match(verifierDeployment, /whenUnsatisfiable: DoNotSchedule/)
  assert.doesNotMatch(platformDeployment, /topologySpreadConstraints:/)
  assert.doesNotMatch(verifierDeployment, /^\s*replicas:/m, 'verifier Deployment must omit spec.replicas when HPA is enabled')
  assert.match(platformDeployment, /^\s*replicas:\s*1\s*$/m, 'non-HPA Deployment must keep spec.replicas')
})

test('C3 (edk-enterprise HTTPRoutes): distributed and monolith modes have zero catch-all / routes and block unclassified paths', () => {
  const blockedPaths = ['/api/kms/v1', '/api/commands', '/internal/secret', '/introspect', '/health', '/ready', '/internal/spiffe/sts/token']
  const requiredPaths = ['/1.0/identifiers', '/.well-known/did.json', '/.well-known/openid-configuration', '/oid4vci', '/oid4vp', '/setup-license']

  for (const mode of ['distributed', 'monolith']) {
    const args = mode === 'monolith'
      ? [...edkBaseArgs, '--set', 'topology.mode=monolith', '--set', 'gateway.enabled=true']
      : [...edkBaseArgs, '--set', 'gateway.enabled=true']
    const res = helmTemplate(edkChart, args)
    assert.equal(res.ok, true, `${mode}: ${res.stderr}`)

    const routes = extractDocuments(res.stdout, 'HTTPRoute')
    assert.ok(routes.length > 0, `${mode} should render HTTPRoutes`)

    for (const [prefix, kind] of [['/.well-known/did.json', 'Exact'], ['/1.0/identifiers', 'PathPrefix']]) {
      const projections = routes.filter(r => r.includes('value: "' + prefix + '"'))
      assert.equal(projections.length, 2, mode + ' expects operator and tenant DID routes')
      for (const route of projections) {
        const matches = [...route.matchAll(/- path:\s+type: (\w+)\s+value: "([^"]+)"(?:\s+method: (\w+))?/g)]
          .filter(m => m[2] === prefix)
        assert.deepEqual(matches.map(m => [m[1], m[3]]), [[kind, 'GET'], [kind, 'HEAD'], [kind, 'OPTIONS']])
      }
    }
    const matchedPrefixes = []
    for (const route of routes) {
      assert.doesNotMatch(route, /type:\s*PathPrefix\s*\n\s*value:\s*["']?\/["']?\s*$/m, `${mode} must not have PathPrefix: / catch-all`)
      assert.doesNotMatch(route, /\{\s*type:\s*PathPrefix,\s*value:\s*["']?\/["']?\s*\}/m, `${mode} must not have inline PathPrefix: / catch-all`)
      for (const m of route.matchAll(/value:\s*["']?([^"'\s}]+)["']?/g)) {
        matchedPrefixes.push(m[1])
      }
    }

    for (const blocked of blockedPaths) {
      const hit = matchedPrefixes.find(p => p === '/' || blocked === p || blocked.startsWith(p.endsWith('/') ? p : `${p}/`))
      assert.equal(hit, undefined, `${mode}: blocked path ${blocked} must not match any HTTPRoute (matched ${hit})`)
    }
    for (const required of requiredPaths) {
      assert.ok(matchedPrefixes.includes(required), `${mode}: required path ${required} must remain allowlisted`)
    }
  }
})

test('C3 (Traefik dynamic configs): no host-only platform catch-all and zero forwarding of unclassified paths to backends', () => {
  const files = [
    'deploy/edk/gateway/traefik/dynamic.yml',
    'deploy/edk/gateway/traefik/dynamic.behind-edge.template.yml',
    'deploy/edk/gateway/traefik/dynamic.letsencrypt.template.yml',
    'customer/edk/compose/gateway/traefik/dynamic.yml',
    'customer/edk/compose/gateway/traefik/dynamic.federation.template.yml',
    'customer/edk/compose/gateway/traefik/dynamic.letsencrypt.template.yml',
    'customer/edk/compose/gateway/traefik/dynamic.public-cert.template.yml',
  ]
  const blockedPaths = ['/api/kms/v1', '/api/commands', '/internal/health', '/introspect', '/health', '/ready', '/internal/spiffe/sts/token']

  for (const rel of files) {
    const text = readFileSync(resolve(repoRoot, rel), 'utf8').replaceAll('\r\n', '\n')
    const platformMatch = text.match(/^    platform:\n([\s\S]*?)(?=^    [a-zA-Z0-9_-]+:|^  [a-zA-Z0-9_-]+:|$(?![\s\S]))/m)
    assert.ok(platformMatch, `${rel}: missing platform router`)
    const platformBlock = platformMatch[1]
    assert.match(platformBlock, /service:\s*svc-platform/)
    assert.match(platformBlock, /PathPrefix\(`\/api\/platform\/`\)/, `${rel}: platform router must use explicit path allowlist`)
    assert.doesNotMatch(platformBlock, /rule:\s*"Host\(`platform\.[^`]+`\)"/, `${rel}: platform router must not be host-only`)

    const denyMatch = text.match(/^    platform-unclassified-deny:\n([\s\S]*?)(?=^    [a-zA-Z0-9_-]+:|^  [a-zA-Z0-9_-]+:|$(?![\s\S]))/m)
    assert.ok(denyMatch, `${rel}: missing platform-unclassified-deny router`)
    assert.match(denyMatch[1], /service:\s*noop@internal/)

    const prefixes = [...platformBlock.matchAll(/PathPrefix\(`([^`]+)`\)/g)].map(m => m[1])
    for (const blocked of blockedPaths) {
      const hit = prefixes.find(p => p === '/' || blocked === p || blocked.startsWith(p.endsWith('/') ? p : `${p}/`))
      assert.equal(hit, undefined, `${rel}: blocked path ${blocked} matched platform prefix ${hit}`)
    }
    const tenantDid = text.match(/^    tenant-did:\n([\s\S]*?)(?=^    [a-zA-Z0-9_-]+:|^  [a-zA-Z0-9_-]+:|$(?![\s\S]))/m)
    assert.ok(tenantDid, rel)
    for (const router of [platformBlock, tenantDid[1]]) {
      assert.ok(router.includes('((Method(`GET`) || Method(`HEAD`) || Method(`OPTIONS`)) &&'), rel)
      assert.ok(router.includes('(PathPrefix(`/1.0/identifiers/`) || Path(`/.well-known/did.json`))'), rel)
      assert.doesNotMatch(router, /PathPrefix\(`\/\.well-known\/did\.json`\)/)
    }
    assert.ok(tenantDid[1].includes('||\n         PathPrefix(`/api/did/v1`)'), 'DID management must stay separate from read-only hosting')
    assert.ok(prefixes.includes('/.well-known/openid-configuration'), `${rel}: must preserve /.well-known/openid-configuration`)

    const tenantAsMatch = text.match(/^    tenant-as:\n([\s\S]*?)(?=^    [a-zA-Z0-9_-]+:|^  [a-zA-Z0-9_-]+:|$(?![\s\S]))/m)
    assert.ok(tenantAsMatch, `${rel}: missing tenant-as router`)
    const tenantAsPrefixes = [...tenantAsMatch[1].matchAll(/PathPrefix\(`([^`]+)`\)/g)].map(m => m[1])
    for (const required of ['/authorize', '/token', '/login', '/userinfo', '/oauth2', '/account-action']) {
      assert.ok(tenantAsPrefixes.includes(required), `${rel}: tenant-as router must allowlist ${required}`)
    }
  }
})

function extractEnvSecretKeyRef(deploymentYaml, envName) {
  const re = new RegExp(
    `- name:\\s*${envName}\\s*\\n\\s*valueFrom:\\s*\\n\\s*secretKeyRef:\\s*\\n\\s*name:\\s*["']?([^"'\\n]+)["']?\\s*\\n\\s*key:\\s*["']?([^"'\\n]+)["']?`,
  )
  const m = deploymentYaml.match(re)
  return m ? `${m[1]}/${m[2]}` : null
}

test('C2 (edk-enterprise): distinct Secret keys across platform admin, tenant migrator, tenant runtime, secret-management runtimes, and wallet onboarding', () => {
  const res = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set', 'global.walletImageRegistry=nexus.sphereon.com/wallet-docker',
    '--set', 'services.wallet-unit.enabled=true',
    '--set', 'services.wallet-onboarding.enabled=true',
    '--set-json', 'secretManagement.internalResolution.allowedServiceActors=["blob-service","did-service","issuer-service","kms-service","tenant-as-service","verifier-service","wallet-onboarding-service","wallet-unit-service"]',
  ])
  assert.equal(res.ok, true, res.stderr)

  const deployments = extractDocuments(res.stdout, 'Deployment')
  const byComponent = new Map()
  for (const doc of deployments) {
    const comp = doc.match(/app\.kubernetes\.io\/component:\s*([^\s\n]+)/)?.[1]
    if (comp) byComponent.set(comp, doc)
  }

  const platform = byComponent.get('platform')
  const onboarding = byComponent.get('wallet-onboarding')
  assert.ok(platform, 'expected platform Deployment')
  assert.ok(onboarding, 'expected wallet-onboarding Deployment')

  const platformAdminDb = extractEnvSecretKeyRef(platform, 'DATABASE_APP_DEFAULT_PASSWORD')
  const platformSmAdmin = extractEnvSecretKeyRef(platform, 'EDK_SECRET_MANAGEMENT_ADMIN_DB_PASSWORD')
  const platformTenantMigrator = extractEnvSecretKeyRef(platform, 'DATABASE_APP_TENANT_MIGRATOR_PASSWORD')
  const platformSmServing = extractEnvSecretKeyRef(platform, 'EDK_SECRET_MANAGEMENT_TENANT_DB_PASSWORD')
  const platformSmRuntime = extractEnvSecretKeyRef(platform, 'EDK_SECRET_MANAGEMENT_RUNTIME_DB_PASSWORD')
  assert.ok(platformSmServing)
  const onboardingSmAdmin = extractEnvSecretKeyRef(onboarding, 'EDK_SECRET_MANAGEMENT_ADMIN_DB_PASSWORD')

  assert.ok(platformAdminDb, 'platform must have DATABASE_APP_DEFAULT_PASSWORD secretKeyRef')
  assert.ok(platformSmAdmin, 'platform must have EDK_SECRET_MANAGEMENT_ADMIN_DB_PASSWORD secretKeyRef')
  assert.ok(platformTenantMigrator, 'platform must have DATABASE_APP_TENANT_MIGRATOR_PASSWORD secretKeyRef')
  assert.ok(platformSmRuntime, 'platform must have EDK_SECRET_MANAGEMENT_RUNTIME_DB_PASSWORD secretKeyRef')
  assert.ok(onboardingSmAdmin, 'wallet-onboarding must have EDK_SECRET_MANAGEMENT_ADMIN_DB_PASSWORD secretKeyRef')

  const satellites = ['tenant-kms', 'tenant-as', 'did', 'blob', 'issuer', 'verifier']
  for (const role of satellites) {
    const dep = byComponent.get(role)
    assert.ok(dep, `expected ${role} Deployment`)
    const tenantRuntimePw = extractEnvSecretKeyRef(dep, 'DATABASE_TENANTS_DEFAULT_PASSWORD')
    const tenantAppPw = extractEnvSecretKeyRef(dep, 'DATABASE_APP_DEFAULT_PASSWORD')
    const tenantSmServing = extractEnvSecretKeyRef(dep, 'EDK_SECRET_MANAGEMENT_TENANT_DB_PASSWORD')
    assert.ok(tenantSmServing)
    assert.notEqual(tenantSmServing, platformSmServing)
    const tenantSmRuntime = extractEnvSecretKeyRef(dep, 'EDK_SECRET_MANAGEMENT_RUNTIME_DB_PASSWORD')

    assert.ok(tenantRuntimePw, `${role} must have DATABASE_TENANTS_DEFAULT_PASSWORD secretKeyRef`)
    assert.equal(tenantAppPw, tenantRuntimePw, `${role} app-scope DB must use tenant runtime secretKeyRef`)
    assert.notEqual(tenantRuntimePw, platformTenantMigrator, `${role} must NOT share platform tenant migrator Secret/key`)
    assert.notEqual(tenantRuntimePw, platformAdminDb, `${role} must NOT share platform admin DB Secret/key`)
    assert.ok(tenantSmRuntime, `${role} must have EDK_SECRET_MANAGEMENT_RUNTIME_DB_PASSWORD secretKeyRef`)
    assert.notEqual(tenantSmRuntime, platformSmRuntime, `${role} must NOT share platform secret-management runtime password key`)
    assert.equal(extractEnvSecretKeyRef(dep, 'EDK_SECRET_MANAGEMENT_ADMIN_DB_PASSWORD'), null, `${role} must NOT receive EDK_SECRET_MANAGEMENT_ADMIN_DB_PASSWORD`)
  }

  const tenantRuntimeRef = extractEnvSecretKeyRef(byComponent.get('verifier'), 'DATABASE_TENANTS_DEFAULT_PASSWORD')
  const tenantSmRuntimeRef = extractEnvSecretKeyRef(byComponent.get('verifier'), 'EDK_SECRET_MANAGEMENT_RUNTIME_DB_PASSWORD')

  assert.notEqual(onboardingSmAdmin, platformSmAdmin, 'wallet-onboarding must NOT share platform admin password key')

  const distinctRefs = new Set([
    platformAdminDb,
    platformSmAdmin,
    platformTenantMigrator,
    tenantRuntimeRef,
    platformSmServing,
    platformSmRuntime,
    extractEnvSecretKeyRef(byComponent.get('verifier'), 'EDK_SECRET_MANAGEMENT_TENANT_DB_PASSWORD'),
    tenantSmRuntimeRef,
    onboardingSmAdmin,
  ])
  assert.equal(distinctRefs.size, 9, `expected 9 distinct Secret/key refs, got: ${[...distinctRefs].join(', ')}`)
})

test('C2 (edk-enterprise): reject shared database credentials and shared PostgreSQL role catalogs', () => {
  for (const override of [
    'database.secretManagement.platformServingPasswordKey=tenant-password',
    'database.secretManagement.platformRuntimePasswordKey=tenant-runtime-password',
    'database.secretManagement.onboardingAdminPasswordKey=admin-password',
    'database.tenant.runtimeSecret=edk-tenant-postgres,database.tenant.runtimePasswordKey=password',
  ]) {
    const res = helmTemplate(edkChart, [...edkBaseArgs, '--set', override])
    assert.equal(res.ok, false, override)
    assert.match(res.stderr, /distinct Secret\/password key references/)
  }
  const sameServer = helmTemplate(edkChart, [...edkBaseArgs, '--set', 'database.platform.host=edk-tenant-postgres'])
  assert.equal(sameServer.ok, false)
  assert.match(sameServer.stderr, /separate PostgreSQL role catalogs/)
})

function assertBootstrapGrants(dep) {
  const [, value] = dep.match(/name:\s*SPIFFE_STS_BINDINGS\s*\n\s*value:\s*"([^"]+)"/)
  const rows = value.split(';').map(row => row.split('|'))
  assert.equal(rows.length, 6)
  assert.deepEqual(rows.map(([uri]) => uri.split('/').at(-1)).sort(), ['blob', 'did', 'issuer', 'tenant-as', 'tenant-kms', 'verifier'])
  for (const [uri, client, audience, commands, tenants, delegated, subject] of rows) {
    const role = uri.split('/').at(-1)
    assert.equal(client, (role === 'tenant-kms' ? 'kms' : role) + '-service')
    assert.deepEqual([audience, tenants, delegated, subject], ['enterprise-platform', 'platform,default', 'false', 'true'])
    const approved = ['platform.config.get', 'platform.tenant.resolve', 'application.license.get-effective',
      'application.license.get-envelope', 'platform.service-registration.register',
      'platform.installation-features.get', 'platform.tenant.watch-invalidations', 'platform.tenant-endpoint.list']
    if (['blob','issuer','tenant-as','verifier'].includes(role)) approved.push('platform.tenant.list-workloads')
    assert.deepEqual(commands.split(',').sort(), approved.sort())
  }
}

test('B2 (edk-enterprise & vdx-service): SPIFFE mode renders spiffe-helper sidecar, read-only /run/spire/svids mount, SPIFFE_STS_URL, and platform SPIFFE_STS_BINDINGS', () => {
  const edkSpiffe = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set', 'grpc.authMode=spiffe',
    '--set', 'spiffe.enabled=true',
    '--set', 'spiffe.trustDomain=example.org',
  ])
  assert.equal(edkSpiffe.ok, true, edkSpiffe.stderr)
  const edkDeps = extractDocuments(edkSpiffe.stdout, 'Deployment')
  for (const role of ['platform', 'tenant-kms', 'tenant-as', 'did', 'blob', 'issuer', 'verifier']) {
    const dep = edkDeps.find(d => new RegExp(`app\\.kubernetes\\.io/component:\\s*${role}\\b`).test(d))
    assert.ok(dep, `expected ${role} Deployment`)
    assert.match(dep, /- name:\s*spiffe-helper\b/, `${role} must include spiffe-helper sidecar`)
    assert.match(dep, /name:\s*spiffe-svids\s*\n\s*mountPath:\s*\/run\/spire\/svids\s*\n\s*readOnly:\s*true/, `${role} must mount /run/spire/svids readOnly`)
    assert.match(dep, /- name:\s*spiffe-svids\s*\n\s*emptyDir:\s*\{\}/, `${role} must define spiffe-svids emptyDir volume`)
    assert.match(dep, /name:\s*SPIFFE_STS_URL\s*\n\s*value:\s*"https:\/\//, `${role} must emit SPIFFE_STS_URL`)
    if (role === 'platform') {
      assertBootstrapGrants(dep)
      assert.ok(!dep.includes('|platform.config.read|'))
      assert.match(dep, /name:\s*SPIFFE_STS_BINDINGS\s*\n\s*value:\s*"spiffe:\/\/example\.org\//, 'platform must emit SPIFFE_STS_BINDINGS')
    }
  }

  for (const role of ['platform', 'verifier']) {
    const vdxSpiffe = helmTemplate(vdxChart, [
      '--set', `role=${role}`,
      '--set', 'grpc.authMode=spiffe',
      '--set', 'spiffe.enabled=true',
      '--set', 'spiffe.trustDomain=example.org',
      '--set', `spiffe.role=${role}`,
    ])
    assert.equal(vdxSpiffe.ok, true, vdxSpiffe.stderr)
    const dep = extractDocuments(vdxSpiffe.stdout, 'Deployment')[0]
    assert.ok(dep, `expected vdx-service Deployment for ${role}`)
    assert.match(dep, /- name:\s*spiffe-helper\b/, `vdx-service ${role} must include spiffe-helper sidecar`)
    assert.match(dep, /name:\s*spiffe-svids\s*\n\s*mountPath:\s*\/run\/spire\/svids\s*\n\s*readOnly:\s*true/, `vdx-service ${role} must mount /run/spire/svids readOnly`)
    assert.match(dep, /- name:\s*spiffe-svids\s*\n\s*emptyDir:\s*\{\}/, `vdx-service ${role} must define spiffe-svids emptyDir volume`)
    assert.match(dep, /name:\s*SPIFFE_STS_URL\s*\n\s*value:\s*"https:\/\//, `vdx-service ${role} must emit SPIFFE_STS_URL`)
    if (role === 'platform') {
      assertBootstrapGrants(dep)
      assert.ok(!dep.includes('|platform.config.read|'))
      assert.match(dep, /name:\s*SPIFFE_STS_BINDINGS\s*\n\s*value:\s*"spiffe:\/\/example\.org\//, 'vdx-service platform must emit SPIFFE_STS_BINDINGS')
    }
  }
})

test('D5 (edk-enterprise & vdx-service): never render RollingUpdate maxSurge>0 without VERIFIER_HA_MODE=true at 1 or 2 replicas', () => {
  // 1. Customer chart: 1 replica without HA clearance -> Recreate, no surge, no VERIFIER_HA_MODE
  const edk1NoHa = helmTemplate(edkChart, edkBaseArgs)
  assert.equal(edk1NoHa.ok, true, edk1NoHa.stderr)
  const edkVer1NoHa = extractDocuments(edk1NoHa.stdout, 'Deployment').find(d => /app\.kubernetes\.io\/component:\s*verifier\b/.test(d))
  assert.match(edkVer1NoHa, /strategy:\s*\n\s*type:\s*Recreate/, 'edk 1-replica without HA must use Recreate')
  assert.doesNotMatch(edkVer1NoHa, /maxSurge:/, 'edk 1-replica without HA must not set maxSurge')
  assert.doesNotMatch(edkVer1NoHa, /VERIFIER_HA_MODE/, 'edk 1-replica without HA must not emit VERIFIER_HA_MODE')

  // 2. Customer chart: 1 replica WITH HA clearance -> RollingUpdate + maxSurge: 1 + VERIFIER_HA_MODE=true
  const edk1WithHa = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set-json', 'availability.verifiedHaRoles=["verifier"]',
  ])
  assert.equal(edk1WithHa.ok, true, edk1WithHa.stderr)
  const edkVer1WithHa = extractDocuments(edk1WithHa.stdout, 'Deployment').find(d => /app\.kubernetes\.io\/component:\s*verifier\b/.test(d))
  assert.match(edkVer1WithHa, /type:\s*RollingUpdate/, 'edk 1-replica with HA clearance uses RollingUpdate')
  assert.match(edkVer1WithHa, /maxSurge:\s*1/, 'edk 1-replica with HA clearance sets maxSurge: 1')
  assert.match(edkVer1WithHa, /name:\s*VERIFIER_HA_MODE\s*\n\s*value:\s*"true"/, 'edk 1-replica with RollingUpdate surge MUST emit VERIFIER_HA_MODE=true')

  // 3. Customer chart: 2 replicas WITH HA clearance -> RollingUpdate + VERIFIER_HA_MODE=true
  const edk2WithHa = helmTemplate(edkChart, [
    ...edkBaseArgs,
    '--set', 'services.verifier.replicas=2',
    '--set-json', 'availability.verifiedHaRoles=["verifier"]',
  ])
  assert.equal(edk2WithHa.ok, true, edk2WithHa.stderr)
  const edkVer2WithHa = extractDocuments(edk2WithHa.stdout, 'Deployment').find(d => /app\.kubernetes\.io\/component:\s*verifier\b/.test(d))
  assert.match(edkVer2WithHa, /type:\s*RollingUpdate/)
  assert.match(edkVer2WithHa, /name:\s*VERIFIER_HA_MODE\s*\n\s*value:\s*"true"/)

  // 4. Generic chart: 1 replica without HA -> Recreate, no VERIFIER_HA_MODE
  const vdx1NoHa = helmTemplate(vdxChart, ['--set', 'role=verifier', '--set', 'replicaCount=1'])
  assert.equal(vdx1NoHa.ok, true, vdx1NoHa.stderr)
  const vdxDep1NoHa = extractDocuments(vdx1NoHa.stdout, 'Deployment')[0]
  assert.match(vdxDep1NoHa, /strategy:\s*\n\s*type:\s*Recreate/, 'vdx 1-replica without HA must use Recreate')
  assert.doesNotMatch(vdxDep1NoHa, /VERIFIER_HA_MODE/, 'vdx 1-replica without HA must not emit VERIFIER_HA_MODE')

  // 5. Generic chart: 1 replica WITH HA clearance -> RollingUpdate + VERIFIER_HA_MODE=true
  const vdx1WithHa = helmTemplate(vdxChart, [
    '--set', 'role=verifier',
    '--set', 'replicaCount=1',
    '--set-json', 'availability.verifiedHaRoles=["verifier"]',
  ])
  assert.equal(vdx1WithHa.ok, true, vdx1WithHa.stderr)
  const vdxDep1WithHa = extractDocuments(vdx1WithHa.stdout, 'Deployment')[0]
  assert.match(vdxDep1WithHa, /type:\s*RollingUpdate/)
  assert.match(vdxDep1WithHa, /maxSurge:\s*1/)
  assert.match(vdxDep1WithHa, /name:\s*VERIFIER_HA_MODE\s*\n\s*value:\s*"true"/, 'vdx 1-replica with RollingUpdate surge MUST emit VERIFIER_HA_MODE=true')

  // 6. Generic chart: 2 replicas WITH HA clearance -> RollingUpdate + VERIFIER_HA_MODE=true
  const vdx2WithHa = helmTemplate(vdxChart, [
    '--set', 'role=verifier',
    '--set', 'replicaCount=2',
    '--set-json', 'availability.verifiedHaRoles=["verifier"]',
  ])
  assert.equal(vdx2WithHa.ok, true, vdx2WithHa.stderr)
  const vdxDep2WithHa = extractDocuments(vdx2WithHa.stdout, 'Deployment')[0]
  assert.match(vdxDep2WithHa, /type:\s*RollingUpdate/)
  assert.match(vdxDep2WithHa, /name:\s*VERIFIER_HA_MODE\s*\n\s*value:\s*"true"/)
})

test('Shared images can be pinned to immutable SHA-256 digests with role-specific entrypoints', () => {
  const digest = 'sha256:' + 'b'.repeat(64)
  const edk = helmTemplate(edkChart, [...edkBaseArgs,
    '--set-json', 'availability.verifiedHaRoles=["verifier"]',
    '--values', resolve(edkChart, 'examples/verifier-ha-values.yaml'),
    '--set-string', 'global.imageDigests.edk-credentials=' + digest,
    '--set-string', 'global.imageDigests.service-data=' + digest,
  ])
  assert.equal(edk.ok, true, edk.stderr)
  for (const [image, role] of [['edk-credentials', 'issuer'], ['edk-credentials', 'verifier'], ['service-data', 'did'], ['service-data', 'blob']]) {
    const pod = extractDocuments(edk.stdout, 'Deployment').find(d => d.includes('app.kubernetes.io/component: ' + role + '\n'))
    assert.ok(pod?.includes('/' + image + '@' + digest + '"'), role)
    assert.ok(pod.includes('/app/' + role), role)
  }
  const vdx = helmTemplate(vdxChart, ['--set', 'image.repository=example.com/edk-credentials', '--set-string', 'image.digest=' + digest])
  assert.equal(vdx.ok, true, vdx.stderr)
  assert.ok(vdx.stdout.includes('image: "example.com/edk-credentials@' + digest + '"'))
  for (const [chart, args, key] of [[edkChart, edkBaseArgs, 'global.imageDigests.edk-credentials'], [vdxChart, [], 'image.digest']]) {
    const invalid = helmTemplate(chart, [...args, '--set-string', key + '=sha256:abcd'])
    assert.equal(invalid.ok, false)
    assert.match(invalid.stderr, /sha256/)
  }
})

test('VDX SPIFFE role drives pod labels, private peer rules, HPA and verifier readiness even when role is omitted', () => {
  const base = ['--set', 'grpc.authMode=spiffe,spiffe.enabled=true,spiffe.trustDomain=example.org,networkPolicy.enabled=true']
  const verifier = helmTemplate(vdxChart, [...base, '--set', 'spiffe.role=verifier,availability.verifiedHaRoles[0]=verifier,autoscaling.enabled=true'])
  assert.equal(verifier.ok, true, verifier.stderr)
  assert.match(extractDocuments(verifier.stdout, 'Deployment')[0], /vdx\.sphereon\.com\/role: "verifier"/)
  assert.match(verifier.stdout, /VERIFIER_HA_MODE\s+value: "true"/)
  assert.match(extractDocuments(verifier.stdout, 'NetworkPolicy')[0], /port: 9443/)
  for (const field of ['role', 'availability.role', 'serviceIdentity.role']) {
    const conflict = helmTemplate(vdxChart, [...base, '--set', 'spiffe.role=issuer,' + field + '=verifier'])
    assert.equal(conflict.ok, false)
    assert.match(conflict.stderr, /spiffe.role.*must agree/)
  }
  for (const [role, peer] of [['business-wallet', 'wallet-unit'], ['delivery', 'tenant-as'], ['tenant-as', 'delivery'], ['wallet-unit', 'business-wallet']]) {
    const res = helmTemplate(vdxChart, [...base, '--set', 'spiffe.role=' + role])
    assert.equal(res.ok, true, res.stderr)
    const policy = extractDocuments(res.stdout, 'NetworkPolicy')[0]
    assert.ok(policy.includes('vdx.sphereon.com/role: "' + peer + '"'), role + ' should reference ' + peer)
    if (role === 'delivery') assert.match(policy, /private-role: "true"/)
  }
})

test('EDK SPIRE controller registration is optional and binds each backend to its namespace, pod and dedicated account', () => {
  const args = [...edkBaseArgs, '--namespace', 'production', '--set', 'grpc.authMode=spiffe,spiffe.enabled=true,spiffe.trustDomain=example.org']
  const unmanaged = helmTemplate(edkChart, args)
  assert.equal(unmanaged.ok, true, unmanaged.stderr)
  assert.equal(extractDocuments(unmanaged.stdout, 'ClusterSPIFFEID').length, 0)
  const managed = helmTemplate(edkChart, [...args, '--set', 'spiffe.clusterSpiffeId.enabled=true'])
  assert.equal(managed.ok, true, managed.stderr)
  const registrations = extractDocuments(managed.stdout, 'ClusterSPIFFEID')
  const deployments = extractDocuments(managed.stdout, 'Deployment')
  assert.equal(registrations.length, 7)
  const names = new Set()
  for (const role of ['platform', 'tenant-kms', 'tenant-as', 'did', 'blob', 'issuer', 'verifier']) {
    const pod = deployments.find(doc => doc.includes('app.kubernetes.io/component: ' + role + '\n'))
    const account = pod.match(/serviceAccountName:\s*(\S+)/)[1]
    const registration = registrations.find(doc => doc.includes('spiffeIDTemplate: "spiffe://example.org/ns/production/role/' + role + '"'))
    assert.ok(registration, role)
    names.add(registration.match(/^  name: (\S+)/m)[1])
    assert.match(registration, /kubernetes.io\/metadata.name: "production"/)
    assert.match(registration, /k8s:ns:production/)
    assert.ok(registration.includes('k8s:sa:' + account + '"'))
    assert.ok(registration.split('podSelector:')[1].includes('app.kubernetes.io/component: ' + role + '\n'))
  }
  assert.equal(names.size, 7)
  const monolith = helmTemplate(edkChart, [...args, '--set', 'topology.mode=monolith'])
  assert.equal(monolith.ok, false)
  assert.match(monolith.stderr, /SPIFFE requires topology.mode=distributed/)
})
