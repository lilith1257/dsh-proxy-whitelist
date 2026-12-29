import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createServer as createTCP } from 'node:net'
import test from 'node:test'
import { getGlobalDispatcher, setGlobalDispatcher, ProxyAgent } from 'undici'
import { compilePolicy, nodeUrl } from '../lib/policy.js'
import { createPolicyEditor, parseClash } from '../lib/profile.js'
import { installRouter } from '../lib/router.js'
import { createUpstreamProbe } from '../lib/probe.js'

const local = '127.0.0.1'
const sample = {
  mode: 'rule',
  nodes: [{ name: 'A', url: 'http://user:secret@127.0.0.1:7111' }, { name: 'B', url: 'http://localhost:7222' }],
  groups: [
    { name: '节点', proxies: ['A', 'B'], selected: 'B' },
    { name: '路由', proxies: ['节点', 'DIRECT'] },
  ],
  rules: ['DOMAIN,one.test,REJECT', 'DOMAIN-SUFFIX,one.test,路由', 'DOMAIN-KEYWORD,news,A',
    'DST-PORT,8443,B', 'IP-CIDR,198.51.100.0/24,A,no-resolve', 'MATCH,DSH'],
  bindings: [{ origin: 'https://api.one.test:8443', target: 'A' }],
}

test('exact model origin, channel precedence, nested selectors and ordered Clash rules', () => {
  const policy = compilePolicy(sample)
  for (const [url, node, reason] of [
    ['https://api.one.test:8443/v1', 'A', 'channel'],
    ['http://api.one.test:8443', 'B', 'rule'],
    ['https://ONE.TEST./', 'REJECT', 'rule'],
    ['https://foo.one.test', 'B', 'rule'],
    ['https://otherone.test', 'DSH', 'rule'],
    ['https://daily-news.other.test', 'A', 'rule'],
    ['https://two.test:8443', 'B', 'rule'],
    ['http://198.51.100.100', 'A', 'rule'],
    ['http://198.51.101.100', 'DSH', 'rule'],
    ['http://[::ffff:127.0.0.1]:8443', 'DIRECT', 'loopback'],
    ['http://169.254.169.254/', 'DIRECT', 'loopback'],
  ]) {
    const result = policy.test(url)
    assert.equal(result.node, node, url)
    assert.equal(result.reason, reason)
    assert.equal(result.proxied, ['A', 'B'].includes(node))
  }
  assert.equal(policy.test('https://foo.one.test').target, '路由')
  assert.equal(compilePolicy({ ...sample, rules: [] }).test('https://other.test').node, 'DIRECT')
  assert.doesNotMatch(JSON.stringify(policy.describe()), /user|secret/)
})

test('global and direct deliberately ignore channel and rule overrides and protect local addresses', () => {
  const global = compilePolicy({ ...sample, mode: 'global', selected: '节点' })
  const direct = compilePolicy({ ...sample, mode: 'direct' })
  for (const url of ['http://one.test', 'https://api.one.test:8443', 'http://public.test']) {
    assert.equal(global.test(url).node, 'B')
    assert.equal(direct.test(url).node, 'DIRECT')
  }
  for (const host of ['127.128.1.2', '0.0.0.0', '[::1]', '[fe80::1]', 'ui.localhost']) {
    assert.equal(global.test('http://' + host).node, 'DIRECT')
  }
})

test('invalid targets, shadowed rules, duplicate nodes and cycles cannot silently reroute', () => {
  for (const patch of [
    { nodes: [sample.nodes[0], sample.nodes[0]] },
    { nodes: [{ name: 'DSH', url: 'https://example.org' }] },
    { selected: 'oops' },
    { groups: [{ name: 'Cycle', proxies: ['DIRECT', 'Cycle'] }] },
    { groups: [{ name: 'Cycle', proxies: ['Parent'] }, { name: 'Parent', proxies: ['Cycle'] }] },
    { groups: [{ name: 'G', proxies: ['missing'] }] },
    { bindings: [{ origin: 'https://one.test/chat', target: 'A' }] },
    { bindings: [{ origin: 'http://127.0.0.1', target: 'A' }] },
    { bindings: [{ origin: 'https://one.test', target: 'C' }] },
    ...['DOMAIN,*,A','DOMAIN-SUFFIX,.one.test,A','IP-CIDR,10.0.0.0/,A','DST-PORT,65536,A',
      'DOMAIN,one.test,C', 'MATCH,A,bad', 'GEOIP,US,DIRECT', 'MATCH,A\nMATCH,B'].map(rule => ({ rules: [rule] })),
    { rules: ['MATCH,A', 'DOMAIN,b.test,B'] },
  ]) assert.throws(() => compilePolicy({ ...sample, ...patch }))
  for (const bad of ['socks4://local:1234', 'http://h:0', 'http://u:%ZZ@h', 'http://h/path',
    'socks5://u@host', 'https://user:secret@h:443/?dest=abc']) {
    assert.throws(() => nodeUrl(bad), { message: 'node-url' })
  }
})

test('Clash import preserves credentials, TLS, selected members and literal ports, never listener settings', () => {
  const { policy, ignored } = parseClash([
    'mixed-port: 7890', 'allow-lan: true', 'mode: Global', 'proxies:',
    '  - { name: A, type: http, tls: true, server: "::1", port: 443, username: "u@host", password: "p:a%ss" }',
    '  - { name: B, type: socks5, server: 127.0.0.1, port: 1080 }',
    'proxy-groups:', '  - { name: Auto, type: select, proxies: [A, B], default-selected: B }',
  ].join('\n'))
  assert.equal(ignored, 2)
  assert.equal(policy.mode, 'global')
  assert.equal(policy.nodes[0].url, 'https://u%40host:p%3Aa%25ss@[::1]/')
  assert.equal(compilePolicy(policy).test('https://model.test').node, 'B')
  assert.equal(Object.hasOwn(policy, 'mixed-port'), false)
})

test('unsupported YAML is rejected without reflecting data or applying partial changes', async () => {
  const editor = createPolicyEditor(() => { assert.fail('no settings writes during preview') }, 'test', () => ({}))
  for (const yaml of [
    'bad: [private-secret', 'proxies: [{ type: vmess, name: private-secret }]',
    'proxies: [{ name: A, type: http, server: local, port: 80, skip-cert-verify: true }]',
    'proxy-providers: {url: https://private-secret.test}\nrules: [x]',
    'proxy-groups: [{ type: url-test, name: private-secret }]',
    'proxies: []\nrules: ["GEOIP,private-secret,DIRECT"]',
    'rules: ["MATCH,private-secret"]', 'rules: &rules ["MATCH,DIRECT"]\nextra: *rules',
    'rules: ["MATCH,DIRECT"]\nrules: ["MATCH,REJECT"]', 'a'.repeat(262145),
  ]) {
    const result = await editor({ action: 'preview', yaml })
    assert.equal(result.ok, false)
    assert.doesNotMatch(JSON.stringify(result), /private-secret/)
  }
})

async function listen(t, server) {
  server.listen(0, local)
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections?.(); server.close() })
  return server.address().port
}

async function httpProxy(t, label, hits) {
  const server = createServer()
  server.on('connect', (req, socket) => {
    hits.push([label, req.url, req.headers['proxy-authorization']])
    socket.on('error', () => {})
    socket.write('HTTP/1.1 200 OK\r\n\r\n')
    socket.once('data', data => {
      assert.doesNotMatch(data.toString(), /proxy-authorization/i)
      socket.end('HTTP/1.1 200 OK\r\nContent-Length: ' + label.length + '\r\nConnection: close\r\n\r\n' + label)
    })
  })
  return 'http://' + local + ':' + await listen(t, server)
}

async function read(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(2500) })
  return res.text()
}

test('two real HTTP nodes, prior Host proxy, live switches, strict rejection and true direct are isolated', async t => {
  const env = { ...process.env }
  const hits = []
  const [a, b, parent] = await Promise.all(['A', 'B', 'Host'].map(label => httpProxy(t, label, hits)))
  const host = new ProxyAgent({ uri: parent, proxyTunnel: true })
  const original = getGlobalDispatcher()
  setGlobalDispatcher(host)
  const port = await listen(t, createServer((req, res) => res.end('local')))
  const config = { ...sample, nodes: [{ name: 'A', url: a.replace('http://', 'http://u:p@') }, { name: 'B', url: b }] }
  const router = installRouter(() => config)
  t.after(async () => { await router.dispose(); setGlobalDispatcher(original); await host.close() })
  await router.ready
  const url = 'http://api.one.test/v1'
  assert.equal(await read(url), 'B')
  assert.equal(await read('http://news.test'), 'A')
  assert.equal(await read('http://public.test'), 'Host')
  assert.equal(await read('http://127.0.0.1:' + port), 'local')
  await assert.rejects(read('http://one.test'))
  assert.deepEqual(router.status().stats.byNode, Object.assign(Object.create(null), { A: 1, B: 1 }))
  assert.equal(router.status().stats.rejected, 1)
  config.groups = [{ ...sample.groups[0], selected: 'A' }, sample.groups[1]]
  await router.reload()
  assert.equal(await read(url), 'A')
  config.bindings = [{ origin: 'http://api.one.test', target: 'B' }]
  await router.reload()
  assert.equal(await read(url), 'B')
  config.mode = 'global'
  config.selected = 'A'
  await router.reload()
  assert.equal(await read(url), 'A')
  config.mode = 'direct'
  await router.reload()
  assert.equal(await read('http://127.0.0.1:' + port), 'local')
  assert.equal(router.status().stats.direct, 1)
  config.enabled = false
  await router.reload()
  assert.equal(getGlobalDispatcher(), host)
  assert.equal(await read(url), 'Host')
  assert.deepEqual(hits.map(h => h[0]), ['B', 'A', 'Host', 'A', 'B', 'A', 'Host'])
  for (const [name, , auth] of hits) assert.equal(auth, name === 'A' ? 'Basic dTpw' : undefined)
  for (const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','NODE_USE_ENV_PROXY']) assert.equal(process.env[key], env[key])
})

test('a closed named node and invalid hand-edited profile never fall back to the previous proxy', async t => {
  const unused = createServer()
  unused.listen(0, local)
  await once(unused, 'listening')
  const url = 'http://' + local + ':' + unused.address().port
  await new Promise(resolve => unused.close(resolve))
  const config = { mode: 'global', nodes: [{ name: 'Offline', url }] }
  const original = getGlobalDispatcher()
  let fallbacks = 0
  setGlobalDispatcher({ dispatch() { fallbacks++; throw new Error('unexpected') } })
  const router = installRouter(() => config)
  t.after(async () => { await router.dispose(); setGlobalDispatcher(original) })
  await router.ready
  await assert.rejects(read('http://public.test'))
  config.selected = 'missing'
  await router.reload()
  assert.equal(router.decide('https://one.test').node, 'REJECT')
  assert.equal(router.decide('http://localhost').node, 'DIRECT')
  await assert.rejects(read('http://public.test'))
  assert.equal(fallbacks, 0)
})

test('SOCKS5 carries remote hostnames and decoded credentials for model requests and anonymous probes', async t => {
  const requests = []
  const server = createTCP(socket => {
    socket.on('error', () => {})
    socket.once('data', hello => {
      assert.equal(hello[0], 5)
      assert.ok(hello.subarray(2).includes(2))
      socket.write(Buffer.from([5, 2]))
      socket.once('data', auth => {
        assert.equal(auth[0], 1)
        assert.equal(auth.subarray(2, 2 + auth[1]).toString(), 'u@name')
        assert.equal(auth.subarray(3 + auth[1]).toString(), 'p:a%ss')
        socket.write(Buffer.from([1, 0]))
        socket.once('data', cmd => {
          assert.deepEqual([...cmd.subarray(0, 4)], [5, 1, 0, 3])
          assert.equal(cmd.subarray(5, 5 + cmd[4]).toString(), 'model.test')
          assert.equal(cmd.readUInt16BE(5 + cmd[4]), 8080)
          socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 80]))
          socket.once('data', data => {
            const http = data.toString()
            assert.doesNotMatch(http, /proxy-authorization|p:a%ss|u@name/i)
            requests.push(http.split('\r\n')[0])
            socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
          })
        })
      })
    })
  })
  const port = await listen(t, server)
  const config = { enabled: true, mode: 'global', nodes: [{ name: 'S', url: 'socks5://u%40name:p%3Aa%25ss@127.0.0.1:' + port }] }
  const router = installRouter(() => config)
  t.after(() => router.dispose())
  await router.ready
  const origin = 'http://model.test:8080'
  assert.equal(await read(origin + '/v1'), '')
  const probe = createUpstreamProbe(() => config, () => [{ origins: [origin] }])
  const check = await probe.run(origin, AbortSignal.timeout(2600))
  assert.equal(check.outcome, 'response')
  assert.equal(check.node, 'S')
  assert.equal(check.upstreamStatus, 200)
  assert.equal(check.tunnelStatus, null)
  assert.deepEqual(requests, ['GET /v1 HTTP/1.1', 'HEAD / HTTP/1.1'])
  assert.equal(router.status().stats.proxied, 1)
})
