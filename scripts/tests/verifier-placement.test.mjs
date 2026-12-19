import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {secretKeys, secretAuthorityKeys} from '../generate-compose-secrets.mjs'
import {renderSite, roleSettings} from '../render-spiffe-site.mjs'
import {renderFederationGateway} from '../render-federation-gateway.mjs'
import {renderVerifierGateway} from '../render-verifier-gateway.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = file => readFileSync(join(root, file), 'utf8').replaceAll('\r', '')
const tenant = '4c6ff6f1-dc13-41c5-91ed-02747300a336'
const second = '08b92c37-c71e-4454-b05b-77291f6d8dfe'
const options = {domain:'test.example', namespace:'edk', tenants:[tenant, second]}
const prefix = 'spiffe://test.example/ns/edk/role/'
const commands = 'oid4vp.backend.create,oid4vp.backend.status,oid4vp.backend.delete'
const normal = 'invitation-handler.*,oid4vp.iae.*,oid4vp.universal.*'
const approved = { ...options, placement:'split', delegated:[tenant] }

function compose(t, placement) {
  const dir = mkdtempSync(join(tmpdir(), 'edk-site-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const generated = renderSite(placement === 'split' ? approved : {...options, placement})
  for (const [k,v] of Object.entries(generated)) writeFileSync(join(dir,k),v)
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(EDK_|COMPOSE_|SECRET_|SPHEREON_|SPIFFE_)/i.test(key)))
  for (const key of [...secretKeys,...secretAuthorityKeys]) env[key]='inert-' + key
  Object.assign(env,{
    EDK_TAG:'1.0.0', EDK_PLATFORM_BASE_DOMAIN:'edk.example', EDK_SPIFFE_ROOT:dir,
    EDK_SPIFFE_PROFILE_DIR:dir, EDK_CREDENTIALS_IMAGE_DIGEST:'sha256:'+'1'.repeat(64),
    EDK_PLATFORM_EXTERNAL_BASE_URL:'https://platform.edk.example', SPIFFE_STS_SIGNING_KID:'offline',
    EDK_VERIFIER_GATEWAY_CONFIG:join(dir,'gateway.yml'),
  })
  const files = ['compose/docker-compose.yml','compose/docker-compose.gateway.yml',join(dir,'docker-compose.spiffe.yml')]
  if (placement !== 'integrated') files.push('compose/docker-compose.verifier-' + placement + '.yml')
  if (placement !== 'integrated') files.push('compose/docker-compose.verifier-' + placement + '-gateway.yml')
  const result = spawnSync('docker',['compose','--project-directory','compose','--env-file','compose/.env.example',
    '--env-file',join(dir,'site.env'), ...files.flatMap(path=>['-f',path]), 'config','--format','json'],
  { windowsHide:true, cwd:root,env,encoding:'utf8',maxBuffer:8<<20 })
  assert.equal(result.status,0,result.stderr)
  return {services:JSON.parse(result.stdout).services, generated}
}

for (const placement of ['integrated','compact','split']) {
  test(placement + ' uses private per-role SPIFFE material and no inherited workload passwords', t=>{
    const {services,generated} = compose(t,placement)
    const split = placement === 'split'
    const platform = services['enterprise-platform']
    const verifier = services['enterprise-verifier']
    const api = services['enterprise-verifier-api']
    const roles = Object.keys(services).filter(k=>k.startsWith('enterprise-'))
    assert.equal(roles.length,split ? 8 : 7)
    for (const name of roles) {
      const role = name.slice('enterprise-'.length)
      const svc = services[name]
      const e = svc.environment
      assert.equal(e.GRPC_AUTH_MODE,'spiffe')
      assert.equal(e.SPIFFE_WORKLOAD_ROLE, role)
      assert.equal(e.SPIFFE_STS_ISSUER,prefix+'platform')
      for (const key of Object.keys(e).filter(k=>k.startsWith('EDK_INTERNAL_CLIENT_SECRET'))) {
        assert.equal(e[key], '', 'static client secret survived for ' + role)
      }
      const mounts = svc.volumes.filter(v=>v.target==='/run/spire/svids')
      assert.equal(mounts.length,1)
      assert.ok(mounts[0].read_only && mounts[0].source.replaceAll('\\','/').endsWith('/'+role))
      assert.equal(svc.volumes.some(v=>v.target.includes('signing-key.pem')),role==='platform')
      assert.ok(!svc.ports?.length)
      if (role !== 'verifier-api') assert.doesNotMatch(generated[role+'.application.yml'], /env:EDK_INTERNAL_CLIENT_SECRET/)
      if (role !== 'platform') {
        assert.ok(!('platform-db-net' in svc.networks))
        assert.ok(!Object.keys(e).some(k=>k.startsWith('EDK_PLATFORM_DB_')))
      }
    }
    const grants = platform.environment.SPIFFE_STS_BINDINGS.split(';').map(line=>line.split('|'))
    assert.equal(grants.length,split?8:6)
    assert.ok(grants.every(row=>row[6]==='true' && !row.join('|').includes('*')))
    assert.equal(grants.filter(row=>row[5]==='true').length,split?1:0)
    assert.equal(platform.environment.SPIFFE_ALLOWED_PEER_URIS.split(',').includes(prefix+'verifier-api'),split)
    assert.equal(verifier.environment.VERIFIER_BACKEND_PLACEMENT,split ? 'engine' : placement==='compact'?'compact':undefined)
    if (placement !== 'integrated') assert.equal(verifier.environment.TRANSPORT_SERVED_COMMANDS,split?normal+','+commands:normal)
    for(const role of ['platform','verifier']) {
      const config = generated[role+'.application.yml']
      assert.equal(config.includes('"[service-oid4vp-api]": verifier-api-service'),split)
      assert.equal(config.includes('- service-oid4vp-api\n'),split)
    }
    const served = generated['verifier.application.yml'].match(/^  served-commands: "(.+)"$/m)[1]
    assert.equal(served,split ? normal + ',' + commands : normal)
    assert.equal(Boolean(api),split)
    if (!split) return
    assert.deepEqual(grants.find(row=>row[5]==='true'),
      [prefix+'verifier-api','verifier-api-service','enterprise-verifier',commands,tenant,'true','true'])
    const join = grants.find(row=>row[1]==='verifier-api-service' && row[2]==='enterprise-platform')
    assert.ok(join[3].includes('platform.tenant-endpoint.list') && !join[3].includes('platform.tenant.list-workloads'))
    assert.equal(join[4],'platform,'+tenant+','+second)
    assert.equal(api.image, verifier.image)
    assert.deepEqual(api.entrypoint,['/app/verifier-api'])
    assert.equal(api.environment.GRPC_ENABLED,'false')
    assert.equal(api.environment.GRPC_CLIENT_EXPECTED_SERVER_SPIFFE_ID,prefix+'platform')
    assert.ok(api.environment.GRPC_CLIENT_EXPECTED_SERVER_SPIFFE_IDS.includes('enterprise-verifier='+prefix+'verifier'))
    assert.deepEqual(Object.keys(api.networks).sort(),['appnet','tenant-db-net'])
    assert.equal(api.environment.EDK_TENANT_DB_HOST,'tenant-postgres')
    assert.ok(!api.volumes.some(v=>v.target.includes('secret-authority')))
    assert.equal(services.traefik.volumes.filter(v=>v.target==='/etc/traefik/dynamic/dynamic.yml').length,1)
    assert.ok(services.traefik.volumes.some(v=>v.source.endsWith('gateway.yml') && v.read_only))
  })
}

test('API has only the four tenant database pools and requires the verifier audience',()=>{
  const text = read('compose/config/verifier-api.application.yml')
  assert.equal(text.match(/host: [$][{]env:EDK_TENANT_DB_HOST[}]/g)?.length,4)
  assert.equal(text.match(/database: [$][{]env:EDK_TENANT_DB_NAME[}]/g)?.length,4)
  assert.match(text,/expected-audience: enterprise-verifier\n/)
  assert.match(text,/anonymous-path-prefixes: \/health,\/ready\n/)
  assert.match(text,/client-id: verifier-api-service\n/)
  assert.match(text,/id: service-oid4vp-api\n/)
  assert.match(text,/allowed-audiences: enterprise-verifier\n/)
  assert.doesNotMatch(text,/EDK_PLATFORM_DB|client-secret:|api-key:|platform-postgres|kms:|oid4vp:/)
})

test('delegated placement requires an explicit narrow allowlist and rejects unrelated clients',()=>{
  for (const opts of [{delegated:[]},{delegated:['platform']},{delegated:['*']},{tenants:[second]},
    {delegated:[tenant,tenant]},{namespace:'test|x'},{domain:'a..test'},{placement:'compact'}]) {
    assert.throws(()=>renderSite({...approved,...opts}))
  }
  const input = read('compose/config/platform.application.yml')
  assert.throws(()=>roleSettings(input.replace('      internal-clients:\n',
    '      internal-clients:\n        extra:\n          client-id: operator\n'),'platform',true))
})

test('gateway owns only POST collection and GET/DELETE item, preserving TLS, Host and protocol service',()=>{
  for (const placement of ['compact','split']) for (const [file,domain] of [['dynamic.yml','saas.localtest.me'],['dynamic.public-cert.template.yml','example.test'],
    ['dynamic.letsencrypt.template.yml','example.test']]) {
    const input=read('compose/gateway/traefik/'+file).replaceAll('__BASE_DOMAIN_REGEX__','example\\.test')
      .replaceAll('__BASE_DOMAIN__',domain)
    assert.throws(()=>renderVerifierGateway(input,domain))
    assert.throws(()=>renderVerifierGateway(input.replace('    tenant-verifier:\n','    tenant-verifier:\n      middlewares: [required]\n'),domain,placement))
    const output=renderVerifierGateway(input,domain,placement)
    const api=output.split('    tenant-verifier-backend:\n')[1].split('    tenant-verifier:\n')[0]
    assert.ok(api.includes('!Host(`platform.'+domain+'`)'))
    assert.deepEqual([...api.matchAll(/Method\(`([A-Z]+)`\)/g)].map(m=>m[1]),['POST','GET','DELETE'])
    const [post,item]=[...api.matchAll(/PathRegexp\(`([^`]+)`\)/g)].map(m=>new RegExp(m[1]))
    for(const prefix of ['', '/org', '/org/app']) {
      const path=prefix+'/oid4vp/backend/auth/requests'
      assert.ok(post.test(path) && !item.test(path))
      assert.ok(!post.test(path+'/id') && item.test(path+'/id'))
      assert.ok(!item.test(path+'/id/secret'))
    }
    for (const path of ['/oid4vp/request-uri/id','/oid4vp/auth/response','/oid4vp/backend/auth/requestsevil',
      '/a/b/c/oid4vp/backend/auth/requests','/oid4vp/backend/auth/requests/']) assert.ok(!post.test(path)&&!item.test(path))
    assert.ok(output.includes('!PathRegexp(`^/oid4vp/backend(/|$)`)'))
    assert.ok(output.includes('http://enterprise-verifier:8080'))
    assert.equal(output.includes('http://enterprise-verifier-api:8080'),placement === 'split')
    assert.ok(api.includes(placement === 'split' ? 'service: svc-verifier-api\n' : 'service: svc-verifier\n'))
    assert.ok(api.includes(file.includes('letsencrypt')?'certResolver: le':'tls: {}'))
    assert.throws(()=>renderVerifierGateway(output,domain,placement))
    assert.throws(()=>renderVerifierGateway(input,'different.test',placement))
  }
})

test('shared edge keeps the inner gateway private and cleartext only behind existing TLS termination',()=>{
  const domain='edk.example'
  const input=renderFederationGateway({baseDomain:domain,withVdxServices:true,behindEdge:true})
  const routed=renderVerifierGateway(input,domain,'split')
  assert.match(routed,/entryPoints: \["web"\]\n      service: svc-verifier-api/)
  assert.doesNotMatch(routed,/websecure|^\s*tls:/m)
  assert.throws(()=>renderVerifierGateway(input.replace('entryPoints: ["web"]\n      service: svc-verifier',
    'entryPoints: ["websecure"]\n      service: svc-verifier'), domain, 'split'))
})

const helmChart = 'helm/edk-enterprise'
const helmBase = ['-f', helmChart + '/examples/customer-site.yaml', '--set-string', 'global.imageTag=1.0.0']

function helm(args) {
  const result = spawnSync('helm', args, {cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 16 << 20})
  if (result.error) throw result.error
  return {ok: result.status === 0, stdout: result.stdout.replaceAll('\r', ''), stderr: result.stderr.replaceAll('\r', '')}
}

function helmDocs(stdout, kind) {
  return stdout.split(/^---$/m).filter(doc => new RegExp(`^kind:\\s*${kind}\\s*$`, 'm').test(doc))
}

test('Helm chart lints cleanly for integrated (default), compact, and split overlays', () => {
  for (const extra of [
    [],
    ['-f', helmChart + '/examples/verifier-compact.yaml'],
    ['-f', helmChart + '/examples/verifier-split.yaml'],
  ]) {
    const res = helm(['lint', helmChart, ...helmBase, ...extra])
    assert.equal(res.ok, true, res.stderr)
  }
})

test('Helm integrated (default) and compact placements keep zero verifier-api resources and set compact envs', () => {
  const integrated = helm(['template', 'rel', helmChart, '--namespace', 'edk', ...helmBase,
    '--set', 'grpc.authMode=spiffe,spiffe.enabled=true,spiffe.trustDomain=test.example,spiffe.clusterSpiffeId.enabled=true'])
  assert.equal(integrated.ok, true, integrated.stderr)
  assert.doesNotMatch(integrated.stdout, /verifier-api/)
  const integratedVerifier = helmDocs(integrated.stdout, 'Deployment').find(d => /app\.kubernetes\.io\/component:\s*verifier\b/.test(d))
  assert.ok(integratedVerifier)
  assert.doesNotMatch(integratedVerifier, /VERIFIER_BACKEND_PLACEMENT/)

  const compact = helm(['template', 'rel', helmChart, '--namespace', 'edk', ...helmBase,
    '-f', helmChart + '/examples/verifier-compact.yaml',
    '--set', 'spiffe.trustDomain=test.example,spiffe.clusterSpiffeId.enabled=true'])
  assert.equal(compact.ok, true, compact.stderr)
  assert.doesNotMatch(compact.stdout, /verifier-api/)
  const compactVerifier = helmDocs(compact.stdout, 'Deployment').find(d => /app\.kubernetes\.io\/component:\s*verifier\b/.test(d))
  assert.ok(compactVerifier)
  assert.match(compactVerifier, /name:\s*VERIFIER_BACKEND_PLACEMENT\s*\n\s*value:\s*"compact"/)
  assert.match(compactVerifier, /name:\s*EDK_TRUST_TENANT_REGISTRY_ISSUERS\s*\n\s*value:\s*"true"/)
  assert.equal(helmDocs(compact.stdout, 'ClusterSPIFFEID').length, 7)
})

test('Helm split placement renders isolated verifier-api, narrow STS bindings, NetworkPolicies, HTTPRoutes, and ClusterSPIFFEID', () => {
  const digest = 'sha256:' + 'c'.repeat(64)
  const res = helm(['template', 'rel', helmChart, '--namespace', 'edk', ...helmBase,
    '-f', helmChart + '/examples/verifier-split.yaml',
    '--set', 'spiffe.trustDomain=test.example,spiffe.clusterSpiffeId.enabled=true',
    '--set-string', 'global.imageDigests.edk-credentials=' + digest,
    '--set-json', `services.verifier.delegatedTenants=["${tenant}","${second}"]`,
  ])
  assert.equal(res.ok, true, res.stderr)

  const deployments = helmDocs(res.stdout, 'Deployment')
  const verifierDep = deployments.find(d => /app\.kubernetes\.io\/component:\s*verifier\n/.test(d))
  const apiDep = deployments.find(d => /app\.kubernetes\.io\/component:\s*verifier-api\n/.test(d))
  const platformDep = deployments.find(d => /app\.kubernetes\.io\/component:\s*platform\n/.test(d))
  assert.ok(verifierDep && apiDep && platformDep)

  // Verifier deployment in engine mode
  assert.match(verifierDep, /name:\s*VERIFIER_BACKEND_PLACEMENT\s*\n\s*value:\s*"engine"/)
  assert.match(verifierDep, /name:\s*GRPC_ENABLED\s*\n\s*value:\s*"true"/)
  assert.match(verifierDep, /name:\s*EDK_TRUST_TENANT_REGISTRY_ISSUERS\s*\n\s*value:\s*"true"/)
  assert.match(verifierDep, /name:\s*TRANSPORT_SERVED_COMMANDS\s*\n\s*value:\s*"invitation-handler\.\*,oid4vp\.backend\.create,oid4vp\.backend\.status,oid4vp\.backend\.delete"/)
  assert.match(verifierDep, /name:\s*SPIFFE_ALLOWED_PEER_URIS\s*\n\s*value:\s*"[^"]*spiffe:\/\/test\.example\/ns\/edk\/role\/verifier-api/)

  // Verifier-API deployment: digest-pinned shared image, /app/verifier-api, SPIFFE sidecar, least-privilege secrets
  assert.ok(apiDep.includes('edk-credentials@' + digest + '"'))
  assert.match(apiDep, /command:\s*\n\s*-\s*\/app\/verifier-api\b/)
  assert.match(apiDep, /name:\s*SPHEREON_CONFIG_LOCATION\s*\n\s*value:\s*"\/app\/config\/verifier-api"/)
  assert.match(apiDep, /name:\s*VERIFIER_OWNER_GRPC_HOST\s*\n\s*value:\s*"rel-edk-enterprise-verifier"/)
  assert.match(apiDep, /name:\s*VERIFIER_OWNER_GRPC_PORT\s*\n\s*value:\s*"9090"/)
  assert.match(apiDep, /name:\s*GRPC_AUTH_MODE\s*\n\s*value:\s*"spiffe"/)
  assert.match(apiDep, /name:\s*SPIFFE_WORKLOAD_ROLE\s*\n\s*value:\s*"verifier-api"/)
  assert.match(apiDep, /name:\s*GRPC_ENABLED\s*\n\s*value:\s*"false"/)
  assert.match(apiDep, /name:\s*GRPC_CLIENT_EXPECTED_SERVER_SPIFFE_ID\s*\n\s*value:\s*"spiffe:\/\/test\.example\/ns\/edk\/role\/platform"/)
  assert.match(apiDep, /serviceAccountName:\s*rel-edk-enterprise-verifier-api\n\s*automountServiceAccountToken:\s*false/)
  assert.match(apiDep, /runAsUser:\s*10001/)
  assert.match(apiDep, /- name:\s*spiffe-helper\b/)
  assert.match(apiDep, /name:\s*spiffe-svids\s*\n\s*mountPath:\s*\/run\/spire\/svids\s*\n\s*readOnly:\s*true/)
  assert.match(apiDep, /livenessProbe:\s*\n\s*httpGet:\s*\n\s*path:\s*\/health/)
  assert.match(apiDep, /readinessProbe:\s*\n\s*httpGet:\s*\n\s*path:\s*\/ready/)
  assert.match(apiDep, /limits:\s*\n\s*cpu:\s*"1"\s*\n\s*memory:\s*1Gi/)
  assert.match(apiDep, /name:\s*edk-tenant-runtime-postgres/)
  assert.match(apiDep, /name:\s*edk-secret-management-database/)
  // Zero platform DB, zero KMS, zero secret-authority, zero issuer pipeline, zero static client secrets
  assert.doesNotMatch(apiDep, /edk-platform-postgres|EDK_PLATFORM_DB_|EDK_SECRET_MANAGEMENT_ADMIN_DB_PASSWORD/)
  assert.doesNotMatch(apiDep, /TRANSPORT_ROUTING_MODULES_KMS|EDK_KEYSTORE_PASSWORD|tenant-kms/)
  assert.doesNotMatch(apiDep, /secret-authority|SECRET_AUTHORITY_/)
  assert.doesNotMatch(apiDep, /EDK_PIPELINE_|EDK_INTERNAL_CLIENT_SECRET|SERVER_SERVICE_IDENTITY_CLIENT_SECRET/)

  // Platform deployment: SPIFFE_ALLOWED_PEER_URIS + exact two narrow STS bindings
  assert.match(platformDep, /name:\s*SPIFFE_ALLOWED_PEER_URIS\s*\n\s*value:\s*"[^"]*spiffe:\/\/test\.example\/ns\/edk\/role\/verifier-api/)
  const [, stsRaw] = platformDep.match(/name:\s*SPIFFE_STS_BINDINGS\s*\n\s*value:\s*"([^"]+)"/)
  const grants = stsRaw.split(';').map(row => row.split('|'))
  const apiGrants = grants.filter(row => row[0] === prefix + 'verifier-api')
  assert.equal(apiGrants.length, 2)
  const joinGrant = apiGrants.find(row => row[2] === 'enterprise-platform')
  const verifierGrant = apiGrants.find(row => row[2] === 'enterprise-verifier')
  assert.ok(joinGrant && verifierGrant)
  assert.equal(joinGrant[1], 'verifier-api-service')
  assert.ok(joinGrant[3].includes('platform.tenant-endpoint.list') && !joinGrant[3].includes('platform.tenant.list-workloads'))
  assert.equal(joinGrant[4], `platform,${tenant},${second}`)
  assert.deepEqual([joinGrant[5], joinGrant[6]], ['false', 'true'])
  assert.deepEqual(verifierGrant, [
    prefix + 'verifier-api', 'verifier-api-service', 'enterprise-verifier',
    commands, `${tenant},${second}`, 'true', 'true',
  ])

  // Platform ConfigMap: verifier-api-service in config-distribution only, not secret-management internal-resolution
  const platformCm = helmDocs(res.stdout, 'ConfigMap').find(d => /name:\s*rel-edk-enterprise-platform-db-override\b/.test(d))
  assert.ok(platformCm)
  const configDistMatch = platformCm.match(/config-distribution:\s*\n\s*allowed-service-actors:\s*"([^"]+)"/)
  assert.ok(configDistMatch && configDistMatch[1].split(',').includes('verifier-api-service'))
  const secretResMatch = platformCm.match(/internal-resolution:\s*\n\s*expected-audience:[^\n]+\n\s*allowed-service-actors:\s*"([^"]+)"/)
  assert.ok(secretResMatch && !secretResMatch[1].split(',').includes('verifier-api-service'))

  // Verifier-API ConfigMap: targets release platform/tenant-as, four tenant DB pools, verifier gate role
  const apiCm = helmDocs(res.stdout, 'ConfigMap').find(d => /name:\s*rel-edk-enterprise-verifier-api-config\b/.test(d))
  assert.ok(apiCm)
  assert.ok(apiCm.includes('http://rel-edk-enterprise-platform:8080/.well-known/jwks.json'))
  assert.ok(apiCm.includes('http://rel-edk-enterprise-tenant-as:8080'))
  assert.ok(apiCm.includes('grpc://rel-edk-enterprise-platform:9090'))
  assert.ok(apiCm.includes('service-role: "enterprise-verifier"'))
  assert.equal(apiCm.match(/host:\s*edk-tenant-postgres/g)?.length, 4)
  assert.doesNotMatch(apiCm, /edk-platform-postgres|tenant-kms|client-secret:/)

  // Service: ClusterIP on REST 8080 only (no gRPC port)
  const apiSvc = helmDocs(res.stdout, 'Service').find(d => /name:\s*rel-edk-enterprise-verifier-api\b/.test(d))
  assert.ok(apiSvc)
  assert.match(apiSvc, /type:\s*ClusterIP/)
  assert.match(apiSvc, /name:\s*rest\s*\n\s*port:\s*8080/)
  assert.doesNotMatch(apiSvc, /name:\s*grpc\b|port:\s*9090/)

  // ServiceAccount
  const apiSa = helmDocs(res.stdout, 'ServiceAccount').find(d => /name:\s*rel-edk-enterprise-verifier-api\b/.test(d))
  assert.ok(apiSa)
  assert.match(apiSa, /automountServiceAccountToken:\s*false/)

  // ClusterSPIFFEID
  const apiSpiffeId = helmDocs(res.stdout, 'ClusterSPIFFEID').find(d => /spiffeIDTemplate:\s*"spiffe:\/\/test\.example\/ns\/edk\/role\/verifier-api"/.test(d))
  assert.ok(apiSpiffeId)
  assert.ok(apiSpiffeId.includes('"k8s:sa:rel-edk-enterprise-verifier-api"'))

  // NetworkPolicies: strict isolation for verifier-api + gRPC ingress on verifier
  const policies = helmDocs(res.stdout, 'NetworkPolicy')
  const apiNp = policies.find(d => /name:\s*rel-edk-enterprise-verifier-api\b/.test(d))
  const verifierNp = policies.find(d => /name:\s*rel-edk-enterprise-verifier\b/.test(d))
  assert.ok(apiNp && verifierNp)
  assert.doesNotMatch(apiNp, /edk-platform-postgres|tenant-kms/)
  const [apiIngress, apiEgress] = apiNp.split(/\n  egress:/)
  assert.match(apiIngress, /port:\s*rest/)
  assert.doesNotMatch(apiIngress, /port:\s*grpc/)
  assert.match(apiEgress, /port:\s*53/)
  assert.match(apiEgress, /edk-tenant-postgres/)
  assert.match(apiEgress, /app\.kubernetes\.io\/component:\s*platform[\s\S]*?port:\s*rest[\s\S]*?port:\s*private-sts[\s\S]*?port:\s*grpc/)
  assert.match(apiEgress, /app\.kubernetes\.io\/component:\s*verifier\s*\n\s*ports:\s*\n\s*-\s*protocol:\s*TCP\s*\n\s*port:\s*grpc\s*\n/)
  assert.match(apiEgress, /app\.kubernetes\.io\/component:\s*tenant-as\s*\n\s*ports:\s*\n\s*-\s*protocol:\s*TCP\s*\n\s*port:\s*rest\s*$/)
  assert.match(verifierNp, /app\.kubernetes\.io\/component:\s*verifier-api\s*\n\s*ports:\s*\n\s*-\s*protocol:\s*TCP\s*\n\s*port:\s*grpc/)

  // HTTPRoutes: split backend requests to verifier-api without catch-all /, protocol stays on verifier
  const routes = helmDocs(res.stdout, 'HTTPRoute')
  const apiRoute = routes.find(d => /name:\s*rel-edk-enterprise-verifier-api\b/.test(d))
  const verifierRoute = routes.find(d => /name:\s*rel-edk-enterprise-verifier\b/.test(d))
  assert.ok(apiRoute && verifierRoute)
  assert.doesNotMatch(apiRoute, /type:\s*PathPrefix\s*\n\s*value:\s*["']?\/["']?\s*$/m)
  assert.match(apiRoute, /type:\s*Exact\s*\n\s*value:\s*"\/oid4vp\/backend\/auth\/requests"\s*\n\s*method:\s*POST/)
  assert.match(apiRoute, /type:\s*PathPrefix\s*\n\s*value:\s*"\/oid4vp\/backend\/auth\/requests\/"\s*\n\s*method:\s*GET/)
  assert.match(apiRoute, /type:\s*PathPrefix\s*\n\s*value:\s*"\/oid4vp\/backend\/auth\/requests\/"\s*\n\s*method:\s*DELETE/)
  assert.match(apiRoute, /name:\s*rel-edk-enterprise-verifier-api\s*\n\s*port:\s*8080/)
  assert.match(verifierRoute, /value:\s*"\/oid4vp"/)
  assert.match(verifierRoute, /name:\s*rel-edk-enterprise-verifier\s*\n\s*port:\s*8080/)
})

test('Helm verifier placement fails closed on invalid combinations and HA guardrails', () => {
  const splitBase = [
    ...helmBase,
    '-f', helmChart + '/examples/verifier-split.yaml',
    '--set', 'spiffe.trustDomain=test.example',
  ]
  const cases = [
    [
      'compact without spiffe',
      [...helmBase, '--set', 'services.verifier.backendPlacement=compact'],
      /requires spiffe\.enabled=true/,
    ],
    [
      'split without spiffe',
      [...helmBase, '--set', 'services.verifier.backendPlacement=split,services.verifierApi.enabled=true',
        '--set-json', `services.verifier.delegatedTenants=["${tenant}"]`],
      /requires spiffe\.enabled=true/,
    ],
    [
      'split in monolith topology',
      [...splitBase, '--set', 'topology.mode=monolith'],
      /topology\.mode=distributed/,
    ],
    [
      'split with verifier disabled',
      [...splitBase, '--set', 'services.verifier.enabled=false'],
      /services\.verifier\.enabled=true/,
    ],
    [
      'split without verifierApi enabled',
      [...splitBase, '--set', 'services.verifierApi.enabled=false'],
      /services\.verifierApi\.enabled=true/,
    ],
    [
      'split with empty delegatedTenants',
      [...splitBase, '--set-json', 'services.verifier.delegatedTenants=[]'],
      /non-empty services\.verifier\.delegatedTenants/,
    ],
    [
      'split with wildcard delegatedTenants',
      [...splitBase, '--set-json', 'services.verifier.delegatedTenants=["*"]'],
      /delegatedTenants/,
    ],
    [
      'split with platform delegatedTenants',
      [...splitBase, '--set-json', 'services.verifier.delegatedTenants=["platform"]'],
      /delegatedTenants/,
    ],
    [
      'split with default delegatedTenants',
      [...splitBase, '--set-json', 'services.verifier.delegatedTenants=["default"]'],
      /delegatedTenants/,
    ],
    [
      'split with grpcEnabled=true on verifierApi',
      [...splitBase, '--set', 'services.verifierApi.grpcEnabled=true'],
      /services\.verifierApi\.grpcEnabled must be false/,
    ],
    [
      'verifierApi enabled without split (integrated)',
      [...helmBase, '--set', 'grpc.authMode=spiffe,spiffe.enabled=true,spiffe.trustDomain=test.example,services.verifierApi.enabled=true'],
      /services\.verifierApi\.enabled=true requires services\.verifier\.backendPlacement=split/,
    ],
    [
      'verifierApi enabled in compact',
      [...helmBase, '-f', helmChart + '/examples/verifier-compact.yaml', '--set', 'services.verifierApi.enabled=true'],
      /services\.verifierApi\.enabled=true requires services\.verifier\.backendPlacement=split/,
    ],
    [
      'verifierApi replicas=2 without HA clearance',
      [...splitBase, '--set', 'services.verifierApi.replicas=2'],
      /services\.verifierApi\.replicas=2 is blocked: role "verifier-api" is unverified/,
    ],
  ]

  for (const [label, args, pattern] of cases) {
    const res = helm(['template', 'rel', helmChart, '--namespace', 'edk', ...args])
    assert.equal(res.ok, false, `expected failure for: ${label}`)
    assert.match(res.stderr, pattern, `unexpected error for: ${label}\n${res.stderr}`)
  }

  // Cleared HA scaling for verifier-api succeeds
  const clearedHa = helm(['template', 'rel', helmChart, '--namespace', 'edk', ...splitBase,
    '--set', 'services.verifierApi.replicas=2',
    '--set-json', 'availability.verifiedHaRoles=["verifier-api"]'])
  assert.equal(clearedHa.ok, true, clearedHa.stderr)
  const apiDep = helmDocs(clearedHa.stdout, 'Deployment').find(d => /app\.kubernetes\.io\/component:\s*verifier-api\n/.test(d))
  assert.match(apiDep, /^  replicas:\s*2$/m)
  assert.match(apiDep, /type:\s*RollingUpdate/)
})
