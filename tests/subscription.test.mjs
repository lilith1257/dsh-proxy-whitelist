import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import { createPolicyEditor, parseClash, parseNode, publicPolicy } from '../lib/profile.js'
import { compilePolicy } from '../lib/policy.js'
import { protocolNode } from '../lib/protocol.js'
import { checkedLookup, downloadSubscription, mergeSubscription, publicAddress, subscriptionNodes, subscriptionUrl } from '../lib/subscription.js'

const secret = 'sub-secret'
const link = 'https://subscription.invalid/plan?key=' + secret
const b64 = value => Buffer.from(value).toString('base64')
const uuid = '43115adc-2387-49ea-bc70-b85a2625a45d'
const ss = 'ss://' + b64('aes-256-gcm:p@ss:word') + '@ss.invalid:8123#%E9%A6%99%E6%B8%AF'
const vm = 'vmess://' + b64(JSON.stringify({
  v: '2', ps: 'VM', add: 'vm.invalid', port: '443', id: uuid, scy: 'auto',
  net: 'ws', path: '/service', host: 'app.invalid', tls: 'tls', sni: 'sni.invalid',
}))
const tr = 'trojan://p%40ss%3Aword@tr.invalid:443?type=grpc&serviceName=test&sni=app.invalid#TR'
const lines = [ss, vm, tr].join('\r\n')

test('share links, traditional SS, whole-list Base64 and URL-safe Base64 preserve options', () => {
  for (const input of [lines, b64(lines), Buffer.from(lines).toString('base64url')]) {
    const { policy } = parseClash(input)
    assert.deepEqual(policy.nodes.map(n => n.name), ['香港', 'VM', 'TR'])
    const [a, b, c] = policy.nodes.map(n => protocolNode(n.url).outbound)
    assert.equal(a.password, 'p@ss:word')
    assert.equal(a.cipher, 'aes-256-gcm')
    assert.equal(b.uuid, uuid)
    assert.equal(b.servername, 'sni.invalid')
    assert.equal(b.tls, true)
    assert.deepEqual(b['ws-opts'], { path: '/service', headers: { Host: 'app.invalid' } })
    assert.equal(c.sni, 'app.invalid')
    assert.equal(c.password, 'p@ss:word')
    assert.equal(c['grpc-opts']['grpc-service-name'], 'test')
    const view = JSON.stringify(publicPolicy(policy))
    for (const field of [uuid, 'p@ss', 'p%40', 'app.invalid', 'service']) assert.ok(!view.includes(field))
  }
  const legacy = protocolNode('ss://' + b64('chacha20-ietf-poly1305:a@b@ss.invalid:443') + '#SS')
  assert.equal(legacy.outbound.password, 'a@b')
  assert.equal(legacy.endpoint, 'ss://ss.invalid:443')
  assert.equal(protocolNode('ss://aes-128-gcm:hello%3Aworld@host.invalid:1234').outbound.password, 'hello:world')
})

test('TLS downgrades, unsupported options and invalid links are refused without exposing credentials', () => {
  for (const uri of [
    tr.replace('#TR', '&allowInsecure=1#TR'), ss.replace('#', '?plugin=bad#'), 'vmess://bad-data',
    'ss://not-a-method:private@local:123', 'trojan://password@host.invalid:65536',
    tr.replace('grpc', 'unsupported'), 'vmess://' + b64('{"id":"bad","port":0}'),
  ]) assert.throws(() => protocolNode(uri), /^(Error: )?node-(options|url)$/)
  assert.throws(() => protocolNode({ type: 'trojan', password: 'test', server: 'example.test', port: 443,
    'skip-cert-verify': true }), /node-options/)
})

test('remote YAML imports supported nodes only and never installs remote policies or executable settings', () => {
  const input = [
    'mixed-port: 7890', 'external-controller: 0.0.0.0:99', 'proxy-providers: {untrusted: {type: http}}',
    'proxies:',
    '  - {name: A, type: http, server: a.invalid, port: 3128}',
    '  - {name: A, type: ss, server: b.invalid, port: 8123, password: testing, cipher: aes-128-gcm}',
    '  - {name: unsupported, type: vless, port: 443}',
    '  - {name: bad, type: ss, server: a.invalid, port: 80, password: test, cipher: aes-128-gcm, plugin: bad}',
    '  - {name: remote, type: trojan, server: tr.invalid, port: 443, password: test, certificate: ./file}',
    'proxy-groups: [{name: automatic, type: url-test}]', 'rules: ["MATCH,REJECT"]',
  ].join('\n')
  const { nodes, skipped } = subscriptionNodes(input, parseNode)
  assert.equal(skipped, 3)
  assert.deepEqual(nodes.map(n => n.name), ['A', 'A (2)'])
  assert.doesNotMatch(JSON.stringify(nodes), /mixed-port|REJECT|certificate|plugin|controller/)
  assert.throws(() => subscriptionNodes('proxies: [{type: unsupported}]', parseNode), /subscription-empty/)
  assert.throws(() => subscriptionNodes('x'.repeat(2097153), parseNode), /subscription-size/)
})

test('the downloader permits only public HTTPS origins and pins checked DNS responses', async () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '172.16.0.22', '169.254.169.254', '192.168.0.1',
    '0.0.0.0', '::', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', '2002:7f00:1::', '2001:db8::1']) {
    assert.equal(publicAddress(address), false, address)
  }
  for (const url of ['file:///tmp/test', 'http://host.invalid', 'https://localhost/sub', 'https://user:pass@host.invalid',
    'https://127.1', 'https://[::1]', 'https://[::ffff:192.168.1.1]', 'https://0x7f000001']) {
    assert.throws(() => subscriptionUrl(url), /subscription-/)
  }
  let calls = 0
  const lookup = checkedLookup(async () => {
    calls++
    return [{ address: '8.8.8.8', family: 4 }]
  })
  const record = await new Promise((resolve, reject) => lookup('unit.invalid', {}, (err, address, family) =>
    err ? reject(err) : resolve([address, family])))
  assert.deepEqual(record, ['8.8.8.8', 4])
  assert.equal(calls, 1)
  const mixed = checkedLookup(async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }])
  const err = await new Promise(resolve => mixed('unit.invalid', { all: true }, resolve))
  assert.equal(err.code, 'subscription-address')
})

function responses(...list) {
  return (url, options, callback) => {
    assert.equal(options.agent, false)
    assert.equal(options.rejectUnauthorized, true)
    assert.equal(options.headers.authorization, undefined)
    assert.equal(options.headers.cookie, undefined)
    const [statusCode, headers, body = ''] = list.shift()
    const stream = Readable.from([Buffer.from(body)])
    Object.assign(stream, { statusCode, headers })
    queueMicrotask(() => callback(stream))
    return new EventEmitter()
  }
}

test('bounded compressed download, same-origin redirect, error redaction, cancellation and timeout', async () => {
  const request = responses([302, { location: '/same' }], [200, { 'content-encoding': 'gzip' }, gzipSync(lines)])
  assert.equal(await downloadSubscription(link, undefined, { request }), lines)
  for (const [code, response] of [
    ['subscription-redirect', [302, { location: 'https://another.invalid/?token=' + secret }]],
    ['subscription-address', [302, { location: 'https://127.0.0.1/' }]],
    ['subscription-http', [401, {}, secret]],
    ['subscription-size', [200, { 'content-length': '2097153' }]],
    ['subscription-size', [200, {}, 'x'.repeat(2097153)]],
    ['subscription-size', [200, { 'content-encoding': 'gzip' }, gzipSync('x'.repeat(2097153))]],
  ]) await assert.rejects(downloadSubscription(link, undefined, { request: responses(response) }), { message: code })
  await assert.rejects(downloadSubscription(link, AbortSignal.abort(), { request }), { message: 'cancelled' })
  const wait = (url, { signal }) => {
    const emitter = new EventEmitter()
    const timer = setTimeout(() => emitter.emit('error', new Error(secret)), 500)
    signal.addEventListener('abort', () => { clearTimeout(timer); emitter.emit('error', new Error(secret)) })
    return emitter
  }
  await assert.rejects(downloadSubscription(link, undefined, { request: wait, timeout: 15 }), { message: 'subscription-timeout' })
})

test('refresh preserves manual entries and names, rejects stale tickets and never fetches on save', async t => {
  const config = {
    mode: 'rule', groups: [], bindings: [], rules: ['MATCH,DIRECT'],
    nodes: [{ name: 'A', url: 'http://localhost:8000' }], selected: 'A',
  }
  let revision = 0
  let count = 0
  let port = 8080
  const settings = {
    describe: () => [{ ns: 'test', revision }],
    async mutate(id, ops, expected) {
      assert.equal(expected, revision)
      for (const op of ops) config[op.path[0]] = op.value
      revision++
    },
  }
  const editor = createPolicyEditor(() => settings, 'test', () => config, {
    getSubscription: () => config.subscription, download: async url => {
      count++
      assert.equal(url, link)
      return 'proxies: [{name: A, type: http, server: host.invalid, port: ' + port + ', username: user, password: secret}]'
    },
  })
  t.after(editor.dispose)
  const preview = await editor({ action: 'subscribe', revision, link })
  assert.doesNotMatch(JSON.stringify(preview), /secret|subscription\.invalid/)
  assert.deepEqual(preview.policy.nodes.map(n => n.name), ['A', 'A (2)'])
  assert.equal(revision, 0)
  assert.equal(config.subscription, undefined)
  const save = ({ ticket, policy }) => {
    policy.nodes.forEach(node => { node.source = node.name })
    policy.nodes[1].name = 'Mine'
    return editor({ action: 'save', revision, ticket, policy })
  }
  assert.equal((await save(preview)).revision, 1)
  assert.equal(config.subscription, link)
  assert.equal(count, 1)
  assert.equal((await save(preview)).code, 'subscription-expired')
  port++
  const refresh = await editor({ action: 'subscribe', revision })
  assert.equal(refresh.policy.nodes[1].name, 'Mine')
  assert.equal((await save(refresh)).revision, 2)
  assert.equal(count, 2)
  assert.equal(config.nodes[1].url, 'http://user:secret@host.invalid:8081/')
  assert.equal(config.nodes[0].url, 'http://localhost:8000/')
  const expired = await editor({ action: 'subscribe', revision })
  await editor({ action: 'discard', ticket: expired.ticket })
  assert.equal((await save(expired)).code, 'subscription-expired')
  assert.equal((await editor({ action: 'subscribe', revision: 1 })).code, 'revision')
  assert.equal(mergeSubscription(config, [{ name: 'new', url: 'http://host.invalid:1' }]).removed, 1)
  const policy = publicPolicy(config)
  for (const node of policy.nodes) node.source = node.name
  await editor({ action: 'save', policy, revision, forget: true })
  assert.equal(config.subscription, '')
  assert.deepEqual(config.nodes.map(n => n.name), ['A', 'Mine'])
  assert.ok(config.nodes.every(n => !n.subscriptionName))
})

test('subscription previews preserve existing routing modes and do not silently replace a removed global node', () => {
  const old = { selected: 'Old', nodes: [{ name: 'Old', url: 'http://localhost:80', subscriptionName: 'Old' }] }
  const incoming = [{ name: 'New', url: 'http://localhost:8080' }]
  const refresh = mode => mergeSubscription({ ...old, mode, include: ['example.org'] }, incoming).policy
  assert.equal(refresh('whitelist').mode, 'whitelist')
  assert.equal(refresh('direct').mode, 'direct')
  assert.equal(refresh('global').selected, 'Old')
  assert.equal(refresh('rule').selected, '')
})

test('a global exit chosen by default survives a first import, list reordering and removal', () => {
  const node = name => ({ name, url: 'http://node.invalid:3128', subscriptionName: name })
  const global = { mode: 'global', selected: '', nodes: [node('A'), node('B')] }
  const target = config => compilePolicy(config).test('https://model.invalid').node
  const preview = (config, nodes) => mergeSubscription(config, nodes).policy
  assert.equal(target(preview({ ...global, nodes: [] }, [node('B')])), 'DEFAULT')
  assert.equal(target(preview(global, [node('B'), node('A')])), 'A')
  assert.throws(() => compilePolicy(preview(global, [node('B')])), /selection-invalid/)
})

test('importing a subscription alone never activates dormant rules or bypasses inherited DSH routes', () => {
  const incoming = [{ name: 'A', url: 'http://node.invalid:3128' }]
  for (const rules of [[], ['MATCH,DIRECT'], ['MATCH,A']]) {
    const config = { mode: 'whitelist', include: [], rules }
    assert.equal(mergeSubscription(config, incoming).policy.mode, 'whitelist')
  }
})
