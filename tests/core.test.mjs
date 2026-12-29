import assert from 'node:assert/strict'
import { credentials, hasOpenSSL } from './cert.mjs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { getGlobalDispatcher, request } from 'undici'
import { findMihomo, launchMihomo, validateCore } from '../lib/core.js'
import { parseClash } from '../lib/profile.js'
import { createUpstreamProbe } from '../lib/probe.js'
import { installRouter, proxyAlive } from '../lib/router.js'
import { protocolNode } from '../lib/protocol.js'

const exe = findMihomo()
const local = '127.0.0.1'
const skip = !exe || !hasOpenSSL
async function listen(server) {
  server.listen(0, local)
  await once(server, 'listening')
  return server.address().port
}

test('SS, VMess and verified TLS Trojan each forward requests via their own authenticated route', { skip, timeout: 20000 }, async t => {
  const tls = credentials()
  const uuid = randomUUID()
  const pass = randomUUID()
  const hits = []
  const service = createServer((req, res) => {
    hits.push([req.method, req.url, req.headers['proxy-authorization']])
    res.writeHead(req.method === 'HEAD' ? 401 : 200, { connection: 'close' })
    res.end('reached-local-model')
  })
  const port = await listen(service)
  t.after(() => service.close())
  const reservations = Array.from({length: 3}, () => createServer())
  const [ss, vm, tr] = await Promise.all(reservations.map(listen))
  await Promise.all(reservations.map(s => new Promise(resolve => s.close(resolve))))
  const listeners = [
    { name: 'local-ss', type: 'shadowsocks', port: ss, cipher: 'aes-256-gcm', password: pass, udp: false },
    { name: 'local-vm', type: 'vmess', port: vm, users: [{ username: 'test', uuid, alterId: 0 }], 'ws-path': '/socket' },
    { name: 'local-tr', type: 'trojan', port: tr, users: [{ username: 'test', password: pass }], ...tls },
  ].map(listener => ({ ...listener, listen: local }))
  const server = launchMihomo(exe, {
    mode: 'rule', 'allow-lan': false, listeners,
    hosts: { 'ss.invalid': local, 'vm.invalid': local, 'tr.invalid': local },
    rules: ['AND,((IN-NAME,local-ss),(DOMAIN,ss.invalid)),DIRECT',
      'AND,((IN-NAME,local-vm),(DOMAIN,vm.invalid)),DIRECT',
      'AND,((IN-NAME,local-tr),(DOMAIN,tr.invalid)),DIRECT', 'MATCH,REJECT'],
  }, { readyLine: 'Start initial compatible provider default' })
  t.after(() => server.close())
  await server.ready
  await delay(50)
  for (const n of [ss, vm, tr]) assert.equal(await proxyAlive('http://' + local + ':' + n), true)
  const { policy } = parseClash(JSON.stringify({
    proxies: [
      { name: 'SS', type: 'ss', server: local, port: ss, cipher: 'aes-256-gcm', password: pass },
      { name: 'VM', type: 'vmess', server: local, port: vm, uuid, network: 'ws', 'ws-opts': { path: '/socket' } },
      { name: 'TR', type: 'trojan', server: local, port: tr, password: pass, sni: 'proxy.invalid' },
    ],
    rules: ['DOMAIN,ss.invalid,SS', 'DOMAIN,vm.invalid,VM', 'DOMAIN,tr.invalid,TR', 'MATCH,REJECT'],
  }))
  policy.enabled = true
  await validateCore(policy)
  const previous = getGlobalDispatcher()
  const router = installRouter(() => policy, {}, { coreOptions: { trust: tls.certificate } })
  t.after(() => router.dispose())
  await router.ready
  const list = ['ss', 'vm', 'tr']
  const origins = list.map(name => 'http://' + name + '.invalid:' + port)
  const probe = createUpstreamProbe(() => policy, () => [{ origins }], router.coreEndpoint)
  assert.equal(router.status().core, 'idle')
  for (const [i, origin] of origins.entries()) {
    const response = await fetch(origin + '/v1/' + list[i], { signal: AbortSignal.timeout(4000) })
    assert.equal(await response.text(), 'reached-local-model', list[i])
    const check = await probe.run(origin)
    assert.equal(check.node, list[i].toUpperCase())
    assert.equal(check.upstreamStatus, 401)
  }
  assert.equal(router.status().core, 'running')
  assert.equal(router.status().stats.proxied, 3)
  assert.deepEqual(hits, list.flatMap(n => [['GET', '/v1/' + n, undefined], ['HEAD', '/', undefined]]))
  assert.equal(JSON.stringify(router.status()).includes(pass), false)
  assert.equal(JSON.stringify(router.status()).includes(uuid), false)
  const ownPort = new URL(await router.coreEndpoint('TR')).origin
  const wrong = await request(ownPort, { dispatcher: previous, signal: AbortSignal.timeout(1500) })
  await wrong.body.dump()
  assert.equal(wrong.statusCode, 407)
  await router.dispose()
  assert.equal(getGlobalDispatcher(), previous)
  assert.equal(await proxyAlive(ownPort), false)
})

test('an unavailable core refuses the selected route while leaving direct requests alone', async t => {
  const node = protocolNode({ name: 'offline', server: local, port: 1, type: 'ss', cipher: 'aes-128-gcm', password: 'test' })
  const router = installRouter(() => ({ mode: 'global', nodes: [node] }), {}, { coreOptions: { locate: () => undefined } })
  t.after(() => router.dispose())
  await router.ready
  await assert.rejects(fetch('http://target.invalid', { signal: AbortSignal.timeout(1000) }), e => e.cause?.code === 'core-missing')
  assert.equal(router.status().core, 'missing')
  assert.equal(router.decide('http://localhost').node, 'DIRECT')
})
