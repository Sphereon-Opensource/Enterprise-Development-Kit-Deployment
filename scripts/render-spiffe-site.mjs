#!/usr/bin/env node
// Render deployment metadata only. Never read credentials, signing keys or SVIDs.
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = file => fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r', '')
const policy = JSON.parse(read('helm/edk-enterprise/files/platform-bootstrap-commands.json'))
const catalog = read('helm/edk-enterprise/files/service-identity-catalog.yaml')
const clients = {
  platform: 'platform-service', 'tenant-as': 'tenant-as-service', 'tenant-kms': 'kms-service',
  did: 'did-service', blob: 'blob-service', issuer: 'issuer-service', verifier: 'verifier-service',
}
const existing = 'invitation-handler.*,oid4vp.iae.*,oid4vp.universal.*'
const operations = ['oid4vp.backend.create', 'oid4vp.backend.status', 'oid4vp.backend.delete']
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

function requireSite(ok, reason) {
  if (!ok) throw new Error(reason)
}

function one(text, match, replacement) {
  requireSite(text.split(match).length === 2, 'Unexpected workload trust policy shape')
  return text.replace(match, replacement)
}

export function roleSettings(input, role, split) {
  // Reject template drift. Removing a covered registration must never silently
  // remove a new, unrelated OAuth client or leave a stale caller credential.
  const own = /^    client-secret: [$][{]env:EDK_INTERNAL_CLIENT_SECRET(?:_PLATFORM)?[}]\n/gm
  requireSite([...input.matchAll(own)].length === 1, 'Expected one workload password field')
  let text = input.replace(own, '')
  if (role === 'platform' || role === 'tenant-as') {
    const pattern = /^      internal-clients:\n(?:        .*\n|\n)+/gm
    const entries = [...text.matchAll(pattern)]
    requireSite(entries.length === 1, 'Unexpected internal client sections')
    const registered = [...entries[0][0].matchAll(/^          client-id: (\S+)$/gm)].map(m => m[1])
    const expected = role === 'platform' ? Object.values(clients) : [clients.issuer]
    requireSite(registered.sort().join() === expected.sort().join() &&
      [...entries[0][0].matchAll(/^        [a-z-]+:$/gm)].length === expected.length,
    'Refusing to remove unknown OAuth registrations')
    text = text.replace(pattern, '')
    if (role === 'tenant-as') {
      text = one(text, '  servers:\n    default:\nconfig:\n', 'config:\n')
    }
  }
  requireSite(!text.includes('env:EDK_INTERNAL_CLIENT_SECRET'), 'Uncovered workload credential')
  if (split && (role === 'platform' || role === 'verifier')) {
    text = one(text, '      - service-oid4vp\n', '      - service-oid4vp\n      - service-oid4vp-api\n')
    const mapping = '      "[service-oid4vp]": verifier-service\n'
    text = one(text, mapping, mapping + '      "[service-oid4vp-api]": verifier-api-service\n')
    if (role === 'verifier') {
      text = one(text, '  served-commands: "' + existing + '"\n',
        '  served-commands: "' + [existing, ...operations].join(',') + '"\n')
    }
    if (role === 'platform') {
      const allowed = '  config-distribution:\n    allowed-service-actors: tenant-as-service,issuer-service,kms-service,did-service,blob-service,verifier-service'
      text = one(text, allowed + '\n', allowed + ',verifier-api-service\n')
    }
  }
  return text
}

const mount = (source, target) => ({
  type: 'bind', source, target, read_only: true, bind: {create_host_path: false},
})

export function renderSite({domain, namespace, tenants = [], delegated = [], placement = 'integrated'}) {
  const split = placement === 'split'
  requireSite(['integrated', 'compact', 'split'].includes(placement), 'Invalid placement')
  requireSite(domain && domain.length <= 253 && domain.split('.').every(part => label.test(part)) &&
    namespace && label.test(namespace), 'Require a trust domain and a namespace')
  for (const list of [tenants, delegated]) {
    requireSite(list.every(id => uuid.test(id)) && new Set(list).size === list.length, 'Use distinct exact tenant UUIDs')
  }
  requireSite(split ? delegated.length > 0 && delegated.every(id => tenants.includes(id)) : delegated.length === 0,
    'Split requires explicit delegation for selected, authorized customer tenant IDs only')
  const ids = {...clients}
  if (split) ids['verifier-api'] = 'verifier-api-service'
  const peer = role => 'spiffe://' + domain + '/ns/' + namespace + '/role/' + role
  const allowed = Object.keys(ids).filter(role => role !== 'platform')
  const binding = (role, audience, commands, scopes, delegate) => [
    peer(role), ids[role], audience, commands.join(','), scopes.join(','), delegate, true,
  ].join('|')
  const grants = allowed.map(role => {
    const additions = role === 'verifier-api' ? ['platform.tenant-endpoint.list'] : policy.callers[ids[role]]
    requireSite(Array.isArray(additions), 'No product join policy for ' + role)
    return binding(role, 'enterprise-platform', [...policy.join, ...additions], ['platform', ...tenants], false)
  })
  if (split) grants.push(binding('verifier-api', 'enterprise-verifier', operations, delegated, true))
  const files = {
    'site.env': 'SPIFFE_TRUST_DOMAIN=' + domain + '\nSPIFFE_NAMESPACE=' + namespace + '\n',
    'service-identity-catalog.yaml': catalog,
  }
  const lines = ['# Generated SPIFFE site profile. Re-render when the source templates change.', 'services:']
  const material = '${EDK_SPIFFE_ROOT:?Supply the operator managed directory}'
  const site = '${EDK_SPIFFE_PROFILE_DIR:?Supply the rendered site directory}'
  for (const [role, client] of Object.entries(clients)) {
    const platform = role === 'platform'
    const config = role + '.application.yml'
    const application = roleSettings(read('compose/config/' + config), role, split)
    if (role === 'verifier' && placement === 'compact') {
      requireSite(application.includes('  served-commands: "' + existing + '"\n'),
        'Unexpected compact verifier transport commands')
    }
    files[config] = application
    const peers = [...new Set([...application.matchAll(/grpc:\/\/enterprise-([a-z-]+):\d+/g)].map(m => m[1]))]
    requireSite(peers.every(name => name in clients), 'Unrecognized service peer on ' + role)
    const env = {
      GRPC_AUTH_MODE: 'spiffe', SPIFFE_TRUST_DOMAIN: domain, SPIFFE_NAMESPACE: namespace,
      SPIFFE_WORKLOAD_ROLE: role, SPIFFE_EXPECTED_PLATFORM_SPIFFE_ID: peer('platform'),
      SPIFFE_STS_ISSUER: peer('platform'), SPIFFE_STS_JWKS_PATH: '/etc/spiffe-sts/jwks.json',
      SPIFFE_STS_URL: 'https://enterprise-platform:9443/internal/spiffe/sts/token',
      SPIFFE_SVID_CERT_PATH: '/run/spire/svids/svid.pem',
      SPIFFE_SVID_KEY_PATH: '/run/spire/svids/svid_key.pem',
      SPIFFE_TRUST_BUNDLE_PATH: '/run/spire/svids/svid_bundle.pem',
      VDX_SPIFFE_SKIP_STATIC_FIRST_PARTY_SECRETS: 'true',
      GRPC_CLIENT_EXPECTED_SERVER_SPIFFE_ID: peer(platform ? 'tenant-kms' : 'platform'),
      GRPC_CLIENT_EXPECTED_SERVER_SPIFFE_IDS: peers.map(p => 'enterprise-' + p + '=' + peer(p)).join(','),
    }
    const subdir = ['platform', 'tenant-as', 'tenant-kms'].includes(role) ? '' : role + '/'
    const volumes = [
      mount(site + '/' + config, '/app/config/' + subdir + 'application.yml'),
      mount(material + '/' + role, '/run/spire/svids'),
      mount(material + '/sts/jwks.json', '/etc/spiffe-sts/jwks.json'),
    ]
    if (platform) {
      Object.assign(env, {
        SPIFFE_STS_PORT: '9443', SPIFFE_STS_SIGNING_KEY_PATH: '/run/secrets/spiffe-sts/signing-key.pem',
        SPIFFE_STS_SIGNING_KID: '${SPIFFE_STS_SIGNING_KID:?Supply the matching STS key ID}',
        SPIFFE_ALLOWED_PEER_URIS: allowed.map(peer).join(','), SPIFFE_STS_BINDINGS: grants.join(';'),
        SPIFFE_STS_CATALOG_PATH: '/etc/spiffe-sts/service-identity-catalog.yaml',
      })
      volumes.push(mount(material + '/sts/signing-key.pem', env.SPIFFE_STS_SIGNING_KEY_PATH))
      volumes.push(mount(site + '/service-identity-catalog.yaml', env.SPIFFE_STS_CATALOG_PATH))
    }
    lines.push('  enterprise-' + role + ':', '    labels:', '      com.sphereon.spiffe.role: ' + role, '    environment:')
    for (const [key, value] of Object.entries(env)) lines.push('      ' + key + ': ' + JSON.stringify(value))
    const clear = platform ? Object.keys(clients).map(key => '_' + key.replaceAll('-', '_').toUpperCase())
      : role === 'tenant-as' ? ['', '_ISSUER'] : ['']
    for (const suffix of clear) lines.push('      EDK_INTERNAL_CLIENT_SECRET' + suffix + ': ""')
    lines.push('    volumes:')
    for (const volume of volumes) lines.push('      - ' + JSON.stringify(volume))
  }
  files['docker-compose.spiffe.yml'] = lines.join('\n') + '\n'
  return files
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({options: {
      output: {type: 'string'}, 'trust-domain': {type: 'string'}, namespace: {type: 'string'},
      placement: {type: 'string'}, tenant: {type: 'string', multiple: true},
      'delegate-tenant': {type: 'string', multiple: true},
    }})
    requireSite(values.output, 'Choose a fresh --output directory')
    const files = renderSite({domain: values['trust-domain'], namespace: values.namespace, tenants: values.tenant,
      placement: values.placement, delegated: values['delegate-tenant']})
    const output = path.resolve(values.output)
    fs.mkdirSync(output, {mode: 0o700})
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(output, name), text, {flag: 'wx'})
    console.log('Use --env-file with the base environment followed by ' + path.join(output, 'site.env'))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
