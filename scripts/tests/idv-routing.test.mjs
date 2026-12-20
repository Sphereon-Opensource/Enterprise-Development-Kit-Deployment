import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

// The hosted identity verification pages (/idv/{runId}, /callback, /done) are public pages served by the tenant AS.
// Account activation, step-up and credential invitations send the person there, so every gateway must route /idv/ on
// tenant hosts to the tenant AS, and the tenant AS (and the platform when it is the AS host) must serve it anonymously.
const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8').replaceAll('\r\n', '\n')

const GATEWAYS = [
  'dynamic.yml',
  'dynamic.federation.template.yml',
  'dynamic.letsencrypt.template.yml',
  'dynamic.public-cert.template.yml',
]

for (const file of GATEWAYS) {
  test(`${file} routes /idv/ on tenant hosts to the tenant AS`, () => {
    const source = read(`../../compose/gateway/traefik/${file}`)
    const router = source.match(/^ {4}tenant-as-idv:\n((?: {6,}.*\n|\n)+)/m)?.[1]
    assert.ok(router, 'No tenant-as-idv router')
    assert.match(router, /HostRegexp\(`\^\[a-z0-9-\]\+\\\./)
    assert.match(router, /PathPrefix\(`\/idv\/`\)/)
    assert.match(router, /^ {6}service: svc-as$/m)
    assert.match(router, /^ {6}priority: 310$/m)
  })
}

test('compose anonymous paths include /idv for the tenant AS and the platform', () => {
  for (const file of ['tenant-as.application.yml', 'platform.application.yml']) {
    const config = read(`../../compose/config/${file}`)
    const prefixes = config.match(/^\s+anonymous-path-prefixes: (.+)$/m)?.[1].split(',')
    assert.ok(prefixes, `${file} lists no anonymous path prefixes`)
    assert.ok(prefixes.includes('/idv'), `${file} does not serve /idv anonymously`)
  }
})

test('helm routes /idv to the tenant AS and serves it anonymously', () => {
  const helpers = read('../../helm/edk-enterprise/templates/_helpers.tpl')
  const tenantAs = helpers.match(/eq \$name "tenant-as" -}}\n([\s\S]*?)\{\{- else if/)?.[1]
  assert.ok(tenantAs, 'No tenant-as route list in _helpers.tpl')
  assert.match(tenantAs, /^- \/idv$/m)

  const values = read('../../helm/edk-enterprise/values.yaml')
  for (const service of ['platform', 'tenant-as']) {
    const prefixes = values.match(new RegExp(`^ {4}${service}: "([^"]+)"$`, 'm'))?.[1].split(',')
    assert.ok(prefixes, `values.yaml lists no anonymous paths for ${service}`)
    assert.ok(prefixes.includes('/idv'), `${service} does not serve /idv anonymously`)
  }
})
