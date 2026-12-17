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
    '--set', 'services.verifier.replicas=2',
    '--set', 'services.verifier.pdb.enabled=true',
    '--set', 'services.verifier.hpa.enabled=true',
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
  assert.doesNotMatch(verifierDeployment, /^\s*replicas:/m, 'verifier Deployment must omit spec.replicas when HPA is enabled')
  assert.match(platformDeployment, /^\s*replicas:\s*1\s*$/m, 'non-HPA Deployment must keep spec.replicas')
})

test('C3 (edk-enterprise HTTPRoutes): distributed and monolith modes have zero catch-all / routes and block unclassified paths', () => {
  const blockedPaths = ['/api/kms/v1', '/api/commands', '/internal/secret', '/introspect']
  const requiredPaths = ['/1.0/identifiers', '/.well-known/did.json', '/.well-known/openid-configuration', '/oid4vci', '/oid4vp', '/setup-license']

  for (const mode of ['distributed', 'monolith']) {
    const args = mode === 'monolith'
      ? [...edkBaseArgs, '--set', 'topology.mode=monolith', '--set', 'gateway.enabled=true']
      : [...edkBaseArgs, '--set', 'gateway.enabled=true']
    const res = helmTemplate(edkChart, args)
    assert.equal(res.ok, true, `${mode}: ${res.stderr}`)

    const routes = extractDocuments(res.stdout, 'HTTPRoute')
    assert.ok(routes.length > 0, `${mode} should render HTTPRoutes`)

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
  const blockedPaths = ['/api/kms/v1', '/api/commands', '/internal/health', '/introspect']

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
    assert.ok(prefixes.includes('/1.0/identifiers'), `${rel}: must preserve /1.0/identifiers`)
    assert.ok(prefixes.includes('/.well-known/did.json'), `${rel}: must preserve /.well-known/did.json`)
    assert.ok(prefixes.includes('/.well-known/openid-configuration'), `${rel}: must preserve /.well-known/openid-configuration`)

    const tenantAsMatch = text.match(/^    tenant-as:\n([\s\S]*?)(?=^    [a-zA-Z0-9_-]+:|^  [a-zA-Z0-9_-]+:|$(?![\s\S]))/m)
    assert.ok(tenantAsMatch, `${rel}: missing tenant-as router`)
    const tenantAsPrefixes = [...tenantAsMatch[1].matchAll(/PathPrefix\(`([^`]+)`\)/g)].map(m => m[1])
    for (const required of ['/authorize', '/token', '/login', '/userinfo', '/oauth2', '/account-action']) {
      assert.ok(tenantAsPrefixes.includes(required), `${rel}: tenant-as router must allowlist ${required}`)
    }
  }
})
