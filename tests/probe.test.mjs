import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import test from 'node:test'
import { getGlobalDispatcher } from 'undici'
import { createUpstreamProbe, probeUpstream } from '../lib/probe.js'

const origin = 'http://models.invalid:8080'
const host = '127.0.0.1'

async function fixture(t, { proxyCode = 200, status = 401, stalled = false } = {}) {
  const original = getGlobalDispatcher()
  const requests = []
  const tunnels = []
  const sockets = new Set()
  const connected = Promise.withResolvers()
  const target = createServer((req, res) => {
    requests.push({ method: req.method, path: req.url, headers: req.headers })
    res.writeHead(status, { location: 'http://redirect.invalid/', connection: 'close' })
    res.end()
  })
  const proxy = createServer()
  proxy.on('connect', (req, socket, head) => {
    tunnels.push({ host: req.url, auth: req.headers['proxy-authorization'] })
    connected.resolve()
    socket.on('error', () => socket.destroy())
    if (stalled === 'tunnel') {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      return
    }
    if (stalled) return
    if (proxyCode !== 200) {
      socket.end('HTTP/1.1 ' + proxyCode + ' Refused\r\nContent-Length: 0\r\n\r\n')
      return
    }
    const upstream = connect(target.address().port, host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    upstream.on('error', () => socket.destroy())
    socket.on('close', () => upstream.destroy())
  })
  for (const server of [target, proxy]) {
    server.on('connection', socket => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
    })
    server.listen(0, host)
    await once(server, 'listening')
  }
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    proxy.close()
    target.close()
    assert.equal(getGlobalDispatcher(), original)
  })
  const uri = 'http://user:dummy-password@127.0.0.1:' + proxy.address().port
  const config = { enabled: true, include: ['models.invalid'], exclude: [], proxy: uri }
  const probe = createUpstreamProbe(() => config, () => [{ origins: [origin] }])
  return { probe, config, requests, tunnels, uri, connected: connected.promise, proxy }
}

test('HEAD reaches the configured origin, upstream 401 is distinct from proxy authentication', async t => {
  const f = await fixture(t)
  const result = await f.probe.run(origin)
  assert.equal(result.outcome, 'response')
  assert.equal(result.proxyConnected, true)
  assert.equal(result.tunnelStatus, 200)
  assert.equal(result.upstreamStatus, 401)
  assert.ok(result.elapsedMs >= 0)
  assert.doesNotMatch(JSON.stringify(result), /dummy-password|Basic/)
  assert.deepEqual(f.tunnels, [{ host: 'models.invalid:8080', auth: 'Basic ' + Buffer.from('user:dummy-password').toString('base64') }])
  assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].method, 'HEAD')
  assert.equal(f.requests[0].path, '/')
  assert.equal(f.requests[0].headers.authorization, undefined)
  assert.equal(f.requests[0].headers['proxy-authorization'], undefined)
})

test('a redirect is reported without contacting its destination', async t => {
  const f = await fixture(t, { status: 302 })
  const result = await f.probe.run(origin)
  assert.equal(result.upstreamStatus, 302)
  assert.equal(f.tunnels.length, 1)
  assert.equal(f.requests.length, 1)
})

for (const [proxyCode, outcome] of [[407, 'proxy-auth'], [502, 'tunnel-refused']]) {
  test('CONNECT ' + proxyCode + ' is attributed to the proxy, with no direct fallback', async t => {
    const f = await fixture(t, { proxyCode })
    const result = await f.probe.run(origin)
    assert.equal(result.outcome, outcome)
    assert.equal(result.proxyConnected, true)
    assert.equal(result.tunnelStatus, proxyCode)
    assert.equal(result.upstreamStatus, null)
    assert.equal(f.requests.length, 0)
  })
}

test('unconfigured origins, unsaved paths, exclusions, malformed exclusions and disabled routing stay offline', async t => {
  const f = await fixture(t)
  for (const invalid of ['https://elsewhere.invalid', origin + '/secret', origin + '?key=secret', 'http://localhost']) {
    assert.equal((await f.probe.run(invalid)).code, 'unknown-channel')
  }
  for (const exclude of [['.invalid'], ['*'], ['bad rule']]) {
    f.config.exclude = exclude
    assert.equal((await f.probe.run(origin)).code, 'not-selected')
  }
  f.config.exclude = []
  f.config.enabled = false
  assert.equal((await f.probe.run(origin)).code, 'not-selected')
  f.config.enabled = true
  f.config.include = []
  assert.equal((await f.probe.run(origin)).code, 'not-selected')
  assert.equal(f.tunnels.length, 0)
})

test('timeout and cancellation release a pending check without changing the dispatcher', { timeout: 4000 }, async t => {
  const f = await fixture(t, { stalled: true })
  const pending = f.probe.run(origin)
  await f.connected
  assert.equal((await f.probe.run(origin)).code, 'probe-busy')
  f.probe.cancel()
  assert.equal((await pending).outcome, 'cancelled')
  const result = await probeUpstream(f.uri, origin, new AbortController().signal, 100)
  assert.equal(result.outcome, 'timeout')
  assert.equal(result.upstreamStatus, null)
  assert.equal((await f.probe.run(origin, AbortSignal.abort())).outcome, 'cancelled')
})

test('a closed proxy port is a connection error, not an upstream status', async t => {
  const f = await fixture(t)
  await new Promise(resolve => f.proxy.close(resolve))
  const result = await f.probe.run(origin)
  assert.equal(result.outcome, 'proxy-error')
  assert.equal(result.proxyConnected, false)
  assert.equal(result.tunnelStatus, null)
  assert.equal(result.upstreamStatus, null)
})

test('a TLS handshake stalled after CONNECT is bounded by the same deadline', { timeout: 3500 }, async t => {
  const f = await fixture(t, { stalled: 'tunnel' })
  const result = await probeUpstream(f.uri, 'https://models.invalid', new AbortController().signal, 250)
  assert.equal(result.outcome, 'timeout')
  assert.equal(result.tunnelStatus, 200)
  assert.equal(result.upstreamStatus, null)
})
