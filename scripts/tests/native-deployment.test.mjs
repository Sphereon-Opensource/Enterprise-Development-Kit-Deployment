import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { completeComposeEnv, secretKeys, secretAuthorityKeys } from '../generate-compose-secrets.mjs'

const cwd = fileURLToPath(new URL('../..', import.meta.url))
const chart = 'helm/edk-enterprise'
const examples = chart + '/examples/'
const approved = ['--set', 'availability.verifiedHaRoles[0]=verifier']
const staticThree = ['-f', examples + 'verifier-three.yaml']
const autoscale = ['-f', examples + 'verifier-ha-values.yaml']
const credentialsDigest = 'sha256:' + 'd'.repeat(64)

function native(command, args, env = process.env, rejected) {
  const result = spawnSync(command, args, {cwd, env, encoding: 'utf8', windowsHide: true, maxBuffer: 8 << 20})
  if (result.error) throw result.error
  if (rejected) {
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, rejected)
    return
  }
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.replaceAll('\r', '')
}

function compose(overlays, rejected) {
  // Render offline using explicit inert fixtures, never the operator's .env.
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(EDK_|COMPOSE_|SECRET_|SPHEREON_)/i.test(key)))
  for (const key of [...secretKeys, ...secretAuthorityKeys]) env[key] = 'offline-' + key
  env.EDK_TAG = env.EDK_FEDERATION_CONSOLE_TAG = '1.0.0'
  env.EDK_PLATFORM_BASE_DOMAIN = 'example.test'
  if (!rejected) env.EDK_CREDENTIALS_IMAGE_DIGEST = credentialsDigest
  const files = ['compose/docker-compose.yml', ...overlays.map(name => 'compose/docker-compose.' + name + '.yml')]
  const manifest = native('docker', ['compose', '--project-directory', 'compose', '--env-file', 'compose/.env.example',
    ...files.flatMap(path => ['-f', path]), 'config', '--format', 'json'], env, rejected)
  if (manifest) return JSON.parse(manifest)
}

function render(extra = [], rejected) {
  return native('helm', ['template', 'edk', chart, '-f', examples + 'customer-site.yaml', '--set-string',
    'global.imageTag=1.0.0', ...extra], process.env, rejected)
}

function verifier(manifest) {
  const documents = manifest.split(/^---$/m).filter(doc =>
    /^kind: Deployment$/m.test(doc) && /^    app.kubernetes.io\/component: verifier$/m.test(doc))
  assert.equal(documents.length, 1)
  return documents[0]
}

test('the site template keeps two decisions, supplies every secret and preserves an existing installation', t => {
  const template = readFileSync(join(cwd, 'compose/.env.example'), 'utf8')
  assert.deepEqual([...template.matchAll(/^(\w+)=/gm)].map(m => m[1]),
    ['EDK_TAG', 'EDK_PLATFORM_BASE_DOMAIN', 'EDK_SECRET_AUTHORITY_ROOT'])
  const inventory = readFileSync(join(cwd, 'docs/native-deployment.md'), 'utf8')
  const root = mkdtempSync(join(tmpdir(), 'edk-offline-env-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const folder = join(root, '.secret-authority/current')
  mkdirSync(folder, {recursive: true})
  writeFileSync(join(folder, 'window.env'), secretAuthorityKeys.map(k => k + '=test-' + k).join('\n'))
  const env = join(root, '.env')
  writeFileSync(env, template.replace('EDK_TAG=', 'EDK_TAG=1.0.0')
    .replace('EDK_PLATFORM_BASE_DOMAIN=', 'EDK_PLATFORM_BASE_DOMAIN=example.test'), {mode: 0o600})
  const result = completeComposeEnv(env)
  assert.deepEqual(result.warnings, [])
  assert.deepEqual(result.generated, secretKeys)
  assert.deepEqual(result.copied, secretAuthorityKeys)
  const original = readFileSync(env, 'utf8')
  for (const key of [...secretKeys, ...secretAuthorityKeys]) {
    assert.ok(inventory.includes(key), key + ' missing from the operator guide')
    assert.ok(new RegExp('^' + key + '=.+$', 'm').test(original), key + ' missing from environment')
  }
  assert.equal(completeComposeEnv(env).generated.length, 0)
  assert.ok(original === readFileSync(env, 'utf8'), 'second run changed generated credentials')
})

test('native Compose isolates platform data, owner and service credentials and selects each family role', () => {
  const {services, networks} = compose([])
  assert.equal(networks['platform-db-net'].internal, true)
  assert.deepEqual(Object.keys(services).filter(k => services[k].networks?.['platform-db-net'] !== undefined).sort(),
    ['enterprise-platform', 'platform-postgres'])
  for (const [service, spec] of Object.entries(services)) {
    assert.equal(spec.ports?.length ?? 0, 0, service)
    if (service !== 'enterprise-platform') {
      for (const name of ['EDK_OWNER_INITIAL_CREDENTIAL', 'EDK_INTERNAL_CLIENT_SECRET_PLATFORM', 'EDK_PLATFORM_DB_PASSWORD']) {
        assert.equal(spec.environment?.[name], undefined, service + ' received ' + name)
      }
    }
  }
  const platform = services['enterprise-platform'].environment
  assert.equal(platform.EDK_INTERNAL_CLIENT_SECRET_PLATFORM, 'offline-EDK_INTERNAL_CLIENT_SECRET_PLATFORM')
  assert.notEqual(platform.EDK_INTERNAL_CLIENT_SECRET_PLATFORM, platform.EDK_INTERNAL_CLIENT_SECRET_TENANT_KMS)
  for (const role of ['issuer', 'verifier', 'did', 'blob']) {
    const svc = services['enterprise-' + role]
    assert.deepEqual(svc.entrypoint, ['/app/' + role])
    assert.equal(svc.environment.SPHEREON_CONFIG_LOCATION, '/app/config/' + role)
    assert.ok(svc.volumes.some(v => v.target === '/app/config/' + role + '/application.yml' && v.read_only))
    assert.equal(svc.environment.EDK_INTERNAL_CLIENT_SECRET, 'offline-EDK_INTERNAL_CLIENT_SECRET_' + role.toUpperCase())
  }
  assert.equal(services['enterprise-issuer'].image, services['enterprise-verifier'].image)
  assert.equal(services['enterprise-did'].image, services['enterprise-blob'].image)
})

test('gateway and HA overlays preserve private scalable roles and isolate local CA trust', () => {
  compose(['gateway', 'verifier-ha'], /EDK_CREDENTIALS_IMAGE_DIGEST/)
  const {services} = compose(['gateway', 'verifier-three'])
  const svc = services['enterprise-verifier']
  assert.equal(svc.scale, 3)
  assert.equal(services['enterprise-issuer'].image, svc.image)
  assert.equal(svc.environment.VERIFIER_HA_MODE, 'true')
  assert.equal(svc.container_name, undefined)
  assert.ok(svc.image.endsWith('edk-credentials@' + credentialsDigest))
  assert.match(svc.healthcheck.test.join(' '), /GET \/ready /)
  assert.equal(svc.stop_grace_period, '1m0s')
  for (const [name, service] of Object.entries(services)) {
    if (!name.startsWith('enterprise-')) continue
    assert.equal(service.ports?.length ?? 0, 0, name)
    assert.equal(service.volumes?.some(v => v.target.startsWith('/app/certs')) ?? false, false, name)
    assert.doesNotMatch(service.environment?.JAVA_TOOL_OPTIONS ?? '', /changeit/)
  }
  const local = compose(['gateway', 'gateway-local-trust']).services['enterprise-verifier']
  assert.deepEqual(local.volumes.filter(v => v.target.startsWith('/app/certs')).map(v => [v.target, v.read_only]),
    [['/app/certs/local-truststore.p12', true]])
  const federation = compose(['gateway', 'federation', 'gateway-local-trust']).services['enterprise-tenant-as']
  assert.equal(federation.environment.EDK_OWNER_INITIAL_CREDENTIAL, undefined)
  assert.match(federation.environment.JAVA_TOOL_OPTIONS, /local-truststore/)
  const diagnostics = compose(['loopback-probes']).services
  for (const name of ['platform-postgres', 'enterprise-tenant-kms']) assert.equal(diagnostics[name].ports, undefined)
  for (const svc of Object.values(diagnostics)) {
    for (const port of svc.ports ?? []) assert.equal(port.host_ip, '127.0.0.1')
  }
})

test('platform client has matching outbound, STS and tenant-registration audiences on both substrates', () => {
  const destinations = 'enterprise-tenant-as,enterprise-tenant-kms,enterprise-tenant-did,enterprise-verifier,enterprise-blob'
  for (const dir of ['config', 'federation-publication-pdp']) {
    const config = readFileSync(new URL('../../compose/' + dir + '/platform.application.yml', import.meta.url), 'utf8').replaceAll('\r', '')
    assert.ok(config.includes('allowed-audiences: &platformCallAudiences ' + destinations))
    assert.match(config, /registration:\n[\s\S]*?internal-clients:\n +additional:\n(?: +#.*\n)* +platform:\n +client-id: platform-service\n +allowed-audiences: \*platformCallAudiences/)
    assert.match(config, /client-id: platform-service\n +client-secret: .*EDK_INTERNAL_CLIENT_SECRET_PLATFORM.*\n(?: +.*\n){0,3} +allowed-access-token-audiences: \*platformCallAudiences/)
  }
  assert.equal(render().split('audiences: "' + destinations + '"').length - 1, 3)
})

test('native Helm switches a single approved verifier between static and autoscaled capacity', () => {
  const baseline = render()
  assert.match(verifier(baseline), /^  replicas: 1$/m)
  assert.match(verifier(baseline), /type: Recreate/)
  assert.doesNotMatch(baseline, /^kind: HorizontalPodAutoscaler$/m)
  const fixed = render([...approved, ...staticThree])
  assert.match(verifier(fixed), /^  replicas: 3$/m)
  assert.doesNotMatch(fixed, /^kind: HorizontalPodAutoscaler$/m)
  const elastic = render([...approved, ...autoscale])
  assert.doesNotMatch(verifier(elastic), /^  replicas:/m)
  assert.equal(elastic.match(/^kind: HorizontalPodAutoscaler$/gm)?.length, 1)
  assert.match(elastic, /^  minReplicas: 2\n  maxReplicas: 4$/m)
  assert.match(elastic, /^kind: PodDisruptionBudget$/m)
  for (const result of [fixed, elastic, render(approved)]) {
    const workload = verifier(result)
    assert.match(workload, /type: RollingUpdate\n +rollingUpdate:\n +maxUnavailable: 0\n +maxSurge: 1/)
    assert.match(workload, /terminationGracePeriodSeconds: 60/)
    assert.match(workload, /name: VERIFIER_HA_MODE\n +value: "true"/)
    assert.match(workload, /readinessProbe:\s+httpGet:\s+path: \/ready/)
    assert.match(workload, /automountServiceAccountToken: false/)
  }
})

test('static verifier 1 to 3 to 1 changes only the desired count and its disruption budget', () => {
  // Synthetic template check. No chart default or operator example carries this approval.
  const input = [...approved, '-f', examples + 'local-docker-desktop-values.yaml',
    '--set', 'services.verifier.pdb.enabled=true,services.verifier.pdb.maxUnavailable=1',
    '--set', 'database.localPlatformPostgres.enabled=true,database.localPlatformPostgres.existingClaim=platform-pgdata,database.localPlatformPostgres.initConfigMap=platform-roles',
    '--set-string', 'database.platform.host=127.0.0.1,fullnameOverride=enterprise,global.imageDigests.edk-credentials=' + credentialsDigest]
  const stages = [render(input), render([...input, ...staticThree]), render(input)]
  const normalized = stages.map((manifest,index) => {
    const count = index === 1 ? 3 : 1
    assert.doesNotMatch(manifest, /^kind: (HorizontalPodAutoscaler|Gateway|HTTPRoute|Ingress)$/m)
    const docs = manifest.split(/^---$/m)
    const budgets = docs.filter(d => /^kind: PodDisruptionBudget$/m.test(d))
    assert.equal(budgets.length,count === 3 ? 1 : 0)
    if (count === 3) {
      assert.match(budgets[0],/^  name: enterprise-verifier$/m)
      assert.match(budgets[0],/^  maxUnavailable: 1$/m)
    }
    const role = verifier(manifest)
    assert.match(role,new RegExp('^  replicas: ' + count + '$','m'))
    assert.match(role,/serviceAccountName: enterprise-verifier\n +automountServiceAccountToken: false/)
    assert.match(role,/name: VERIFIER_HA_MODE\n +value: "true"/)
    assert.ok(role.includes('edk-credentials@' + credentialsDigest))
    assert.doesNotMatch(role,/platform-pgdata|platform-postgres|topologySpreadConstraints/)
    return docs.filter(d => !/^kind: PodDisruptionBudget$/m.test(d))
      .map(d => d === role ? d.replace(/^  replicas: \d+$/m,'  replicas: static') : d).join('---')
  })
  assert.equal(normalized[0], normalized[1])
  assert.equal(normalized[0], normalized[2])
})

test('unsafe owners, unapproved roles and invalid scaling requests fail at render time', () => {
  render(staticThree, /replicas=3 is blocked/)
  render(autoscale, /(?:pdb|hpa).enabled=true is blocked/)
  render(['--set', 'services.verifier.hpa.enabled=true'], /hpa.enabled=true is blocked/)
  render([...approved, ...staticThree, ...autoscale], /remove the static replicas override/)
  render([...approved, ...autoscale, '--set', 'services.verifier.hpa.maxReplicas=1'], /minReplicas <= maxReplicas/)
  render([...approved, ...autoscale, '--set', 'services.verifier.resources.requests.cpu=0'], /positive resources.requests.cpu/)
  render([...approved, '--set-string', 'services.verifier.env[0].name=VERIFIER_HA_MODE,services.verifier.env[0].value=false'], /must not override VERIFIER_HA_MODE/)
  for (const role of ['platform', 'tenant-kms', 'blob', 'monolith']) {
    render(['--set', 'availability.verifiedHaRoles[0]=' + role], /require a singleton/)
  }
})

test('operator origin derives from the site and conflicting gateway overrides fail closed', () => {
  const site = render(['--set', 'global.platformBaseDomain=site.example.org'])
  assert.match(site, /https:\/\/platform\.site\.example\.org/)
  assert.doesNotMatch(site, /https:\/\/platform\.example\.com/)
  render(['--set', 'platform.externalBaseUrl=https://other.example.com'], /must match the configured Gateway listener/)
  render(['--set', 'platform.bootstrap.issuer=https://other.example.com'], /must equal platform.externalBaseUrl/)
  render(['--set', 'gateway.baseDomain=other.example.com'], /must match global.platformBaseDomain/)
  const external = render(['--set', 'gateway.enabled=false,platform.externalBaseUrl=https://other.example.org'])
  assert.match(external, /https:\/\/other\.example\.org/)
})

test('local Kubernetes evaluation inherits the deployed role set and private boundaries', () => {
  const local = render(['-f', examples + 'local-docker-desktop-values.yaml'])
  assert.match(local, /http:\/\/localhost:18080/)
  assert.doesNotMatch(local, /^kind: (Gateway|Ingress|HTTPRoute)$/m)
  assert.doesNotMatch(local, /name: EDK_OWNER_INITIAL_CREDENTIAL/)
  assert.equal(local.match(/^kind: NetworkPolicy$/gm)?.length, local.match(/^kind: Deployment$/gm)?.length)
  assert.match(verifier(local), /type: Recreate/)
})

test('local database is a private platform-only sidecar, never a production or shared service', () => {
  const local = ['-f', examples + 'local-docker-desktop-values.yaml']
  const pg = ['--set', 'database.localPlatformPostgres.enabled=true,database.localPlatformPostgres.existingClaim=platform-pgdata,database.localPlatformPostgres.initConfigMap=platform-roles']
  const endpoint = ['--set-string', 'database.platform.host=127.0.0.1']
  render([...pg, ...endpoint], /private distributed dev installation/)
  render([...local, ...pg], /platform.host=127.0.0.1/)
  render([...local, ...pg, ...endpoint, '--set', 'gateway.enabled=true,platform.externalBaseUrl=https://platform.example.com'], /private distributed dev installation/)
  render([...local, ...pg, ...endpoint, '--set', 'platform.bootstrap.deploymentMode=prod'], /private distributed dev installation/)
  render([...local, ...pg, ...endpoint, '--kube-version', '1.28.0'], /Kubernetes 1.29/)
  const docs = render([...local, ...pg, ...endpoint]).split(/^---$/m)
  const db = docs.filter(doc => doc.includes('platform-pgdata') || doc.includes('local-platform-pg-data'))
  assert.equal(db.length, 1)
  assert.match(db[0], /^kind: Deployment$/m)
  assert.match(db[0], /app.kubernetes.io\/component: platform\n/)
  assert.match(db[0], /name: platform-postgres\n +restartPolicy: Always/)
  assert.match(db[0], /listen_addresses=127\.0\.0\.1/)
  assert.doesNotMatch(db[0], /containerPort: 5432/)
  const pod = verifier(docs.join('---\n'))
  assert.match(pod, /until \(exec 3<>\/dev\/tcp\//)
  assert.doesNotMatch(pod, /echo > \/dev\/tcp|edk-platform-postgres|platform-pgdata/)
})

test('issuer keeps OAuth client and resource validation local and routes the AS bridge to tenant-AS', () => {
  const local = readFileSync(join(cwd, 'compose/config/issuer.application.yml'), 'utf8').replaceAll('\r', '')
  const chart = render().split(/^---$/m).find(doc =>
    /^kind: ConfigMap$/m.test(doc) && doc.includes('&issuerTenantKmsGrpcRoute'))
  assert.ok(chart)
  for (const [source, endpoint] of [[local, 'http://enterprise-tenant-as:18083'],
    [chart, '"http://edk-edk-enterprise-tenant-as:8080"']]) {
    assert.doesNotMatch(source, /^\s*(?:oauth2|"\[oauth2\]"):\s*$/m)
    const route = source.match(/^([ ]+)"\[oauth2-as-admin\]":\n((?:\1  .*\n)*)/m)
    assert.ok(route)
    assert.deepEqual(route[2].trimEnd().split('\n').map(line => line.trim().replaceAll('"', '')), [
      'target: SERVER', 'transport: HTTP', 'endpoint: ' + endpoint.replaceAll('"', ''),
      'serviceTokenAudience: enterprise-tenant-as', 'preferServiceTokenOverSessionBearer: true',
    ])
  }
})

test('distributed and monolith issuer persist correlated offer idempotency in the tenant database', () => {
  for (const [mode, anchor] of [['distributed', 'tenantDatabaseKv'], ['monolith', 'oid4vciTenantDatabaseKv']]) {
    const resources = render(['--set', 'topology.mode=' + mode])
    const material = resources.split(/^---$/m).find(doc =>
      /^kind: ConfigMap$/m.test(doc) && doc.includes('&' + anchor))
    assert.ok(material, mode)
    assert.match(material, new RegExp('&' + anchor + '\\s+type: KvStoreConfig\\s+backendId: database\\s+scopeBinding: TENANT'))
    assert.match(material, new RegExp('^        oid4vci:\\n(?:          .*\\n)*?          rest:\\n            sessions: \\*' + anchor + '$', 'm'))
  }
})

test('Bash key generator refuses a retry without changing the existing window', t => {
  const root = mkdtempSync(join(tmpdir(), 'edk-owned-authority-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  mkdirSync(join(root, 'scripts'))
  mkdirSync(join(root, 'compose'))
  const script = 'scripts/generate-secret-authority-keys.sh'
  copyFileSync(join(cwd, script), join(root, script))
  const bash = process.platform === 'win32' ? join(process.env.ProgramFiles, 'Git/bin/bash.exe') : 'bash'
  const output = 'compose/.secret-authority/current'
  const run = () => spawnSync(bash, [script, output, 'service-platform'], {
    cwd: root, encoding: 'utf8', windowsHide: true
  })
  const created = run()
  assert.equal(created.status, 0, created.error?.message ?? created.stderr)
  const pub = () => readFileSync(join(root, output, 'public/central-permit.pub.pem'), 'utf8')
  const original = pub()
  const retry = run()
  assert.notEqual(retry.status, 0)
  assert.match(retry.stderr, /fresh nonexistent destination/)
  assert.equal(pub(), original)
})

test('verifier resolves hosted did:web only through the dedicated DID service REST port', () => {
  const config = readFileSync(join(cwd, 'compose/config/verifier.application.yml'), 'utf8')
  assert.match(config, /^east-west:\r?\n  tenant-did:\r?\n    base-url: http:\/\/enterprise-did:8080\r?$/m)
  const resources = render(['--set', 'services.did.restPort=8189']).split(/^---$/m)
  const component = (kind, name) => resources.find(doc => doc.includes('kind: ' + kind + '\n') &&
    doc.includes('\n    app.kubernetes.io/component: ' + name + '\n'))
  const app = component('ConfigMap', 'verifier')
  assert.match(app, /east-west:\s+tenant-did:\s+base-url: "http:\/\/edk-edk-enterprise-did:8189"/)
  assert.doesNotMatch(app, /allowed-audiences: .*enterprise-tenant-did/)
  const egress = component('NetworkPolicy', 'verifier').split('\n    - to:').find(rule =>
    rule.includes('app.kubernetes.io/component: did\n'))
  assert.match(egress, /app.kubernetes.io\/instance: edk\s+app.kubernetes.io\/component: did\s+ports:\s+- protocol: TCP\s+port: rest\s*$/)
  const ingress = component('NetworkPolicy', 'did').split('\n  egress:')[0].split('\n    - from:').find(rule =>
    rule.includes('- verifier\n'))
  assert.match(ingress, /ports:\s+- protocol: TCP\s+port: rest\s*$/)
})
