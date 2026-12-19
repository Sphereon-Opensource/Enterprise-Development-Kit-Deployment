#!/usr/bin/env node
// Transform an existing materialized tenant route; the source certificate and hostname policy stay intact.
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

function single(source, pattern, message) {
  const values = [...source.matchAll(pattern)]
  if (values.length !== 1) throw new Error(message)
  return values[0]
}

export function renderVerifierGateway(base, domain, placement) {
  if (!['split','compact'].includes(placement)) throw new Error('Specify --placement compact or split')
  const split = placement === 'split'
  if (!domain || domain.length > 253 || !domain.includes('.') ||
      !domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error('Provide the existing lowercase gateway DNS base domain')
  }
  const input = base.replaceAll('\r', '')
  if (input.includes('__BASE_DOMAIN') || /verifier-api|oid4vp\/backend/.test(input)) {
    throw new Error('Use an already materialized gateway without a backend override')
  }
  const [router] = single(input, /^    tenant-verifier:\n(?:      .*\n)+/gm, 'Expected one tenant-verifier route')
  const host = 'HostRegexp(`^[a-z0-9-]+\\.' + domain.replaceAll('.', '\\.') + '$`)'
  const [settings] = single(router,
    /^      entryPoints: \["(?:websecure|web)"\]\n      service: svc-verifier\n      priority: 200\n(?:      tls: \{\}\n|      tls:\n        certResolver: le\n)?$/gm,
    'Unrecognized verifier TLS, priority or entrypoint settings')
  if (settings.includes('"websecure"') !== settings.includes('tls:')) throw new Error('Invalid gateway TLS settings')
  const expected = [
    '    tenant-verifier:',
    '      rule: >-',
    '        ' + host + ' &&',
    '        (PathPrefix(`/oid4vp`) || PathPrefix(`/api/oid4vp/v1`) ||',
    '         PathPrefix(`/api/dcql/v1`))',
    settings,
  ].join('\n')
  if (router !== expected) throw new Error('Unrecognized tenant hostname, route or middleware')
  const [owner] = single(input, /^    svc-verifier:\n      loadBalancer:\n        passHostHeader: true\n        servers:\n          - url: "http:\/\/enterprise-verifier:8080"\n/gm, 'Expected the original protocol verifier')
  // Both placements expose the same protected routes, with distinct owners.
  const path = '^(/[a-z0-9][a-z0-9-]*){0,2}/oid4vp/backend/auth/requests'
  const api = [
    '    tenant-verifier-backend:',
    '      rule: >-',
    '        ' + host + ' && !Host(`platform.' + domain + '`) &&',
    '        ((Method(`POST`) && PathRegexp(`' + path + '$`)) ||',
    '         ((Method(`GET`) || Method(`DELETE`)) && PathRegexp(`' + path + '/[^/]+$`)))',
    settings.replace('svc-verifier', split ? 'svc-verifier-api' : 'svc-verifier').replace('priority: 200', 'priority: 240'),
  ].join('\n')
  const engine = router.replace(host + ' &&', host + ' && !PathRegexp(`^/oid4vp/backend(/|$)`) &&')
  const routed = input.replace(router, () => api + '\n' + engine)
  if (!split) return routed
  return routed.replace(owner, () => owner + owner.replace('svc-verifier:', 'svc-verifier-api:')
      .replace('enterprise-verifier:', 'enterprise-verifier-api:'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: {
      placement: {type: 'string'}, input: {type: 'string'}, output: {type: 'string'}, 'base-domain': {type: 'string'},
    } })
    if (!values.input || !values.output) throw new Error('Specify --input and a fresh --output path')
    const result = renderVerifierGateway(fs.readFileSync(values.input, 'utf8'), values['base-domain'], values.placement)
    fs.writeFileSync(values.output, result, { flag: 'wx' })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
