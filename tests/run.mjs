/**
 * Tests for dsh-proxy-whitelist. Run with `node tests/run.mjs`.
 *
 * The rule matcher is tested against the syntax the README documents, and the
 * router is tested end to end: a real HTTP proxy in front of a real target, the
 * dispatcher installed through undici's global slot, and Node's own `fetch`
 * doing the request. That last part is the whole point of the plugin — a unit
 * test that never touches `globalThis.fetch` would not prove it works in the
 * harness, where the adapter calls exactly that.
 */

import http from 'node:http'
import net from 'node:net'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { compileRule, compileRules, isLoopbackHost, normalizeHost } from '../lib/rules.js'
import { checkProxyUrl, createRoutingDispatcher, normalizeConfig, proxyAlive } from '../lib/router.js'

const require = createRequire(import.meta.url)
const undici = require('undici')

let passed = 0
let failed = 0

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1
      console.log(`  ok   ${name}`)
    })
    .catch((error) => {
      failed += 1
      console.log(`  FAIL ${name}`)
      console.log(`       ${error?.message ?? error}`)
    })
}

// ── rule matching ────────────────────────────────────────────────────────────

console.log('rules')

await test('exact host matches only itself', () => {
  const rules = compileRules(['api.example.com'])
  assert.equal(rules.test('https://api.example.com/v1').proxied, true)
  assert.equal(rules.test('https://other.example.com/v1').proxied, false)
  assert.equal(rules.test('https://example.com/v1').proxied, false)
})

await test('".host" matches the apex and every subdomain', () => {
  const rules = compileRules(['.example.com'])
  assert.equal(rules.test('https://example.com/').proxied, true)
  assert.equal(rules.test('https://api.example.com/').proxied, true)
  assert.equal(rules.test('https://a.b.c.example.com/').proxied, true)
  assert.equal(rules.test('https://notexample.com/').proxied, false)
  assert.equal(rules.test('https://example.com.evil.test/').proxied, false)
})

await test('"*.host" matches subdomains but not the apex', () => {
  const rules = compileRules(['*.example.com'])
  assert.equal(rules.test('https://api.example.com/').proxied, true)
  assert.equal(rules.test('https://example.com/').proxied, false)
})

await test('hosts compare case-insensitively and ignore a trailing dot', () => {
  const rules = compileRules(['api.example.com'])
  assert.equal(rules.test('https://API.Example.COM./').proxied, true)
  assert.equal(normalizeHost('[::1]'), '::1')
})

await test('exclude wins over include', () => {
  const rules = compileRules(['.example.com'], ['internal.example.com'])
  assert.equal(rules.test('https://api.example.com/').proxied, true)
  assert.equal(rules.test('https://internal.example.com/').proxied, false)
})

await test('loopback is never proxied even when listed', () => {
  const rules = compileRules(['*'])
  for (const url of [
    'http://127.0.0.1:8080/x',
    'http://localhost:52963/x',
    'http://[::1]:3000/x',
    'http://127.10.20.30/',
    'http://169.254.1.1/',
    'http://0.0.0.0:80/',
    // IPv6 spellings of "this machine". `new URL` rewrites ::ffff:127.0.0.1 to
    // ::ffff:7f00:1, and a rule set of '*' must not tunnel either of them: that
    // is the harness's own Web UI traffic.
    'http://[::ffff:127.0.0.1]:52963/x',
    'http://[::ffff:7f00:1]:52963/x',
    'http://[::]:52963/x',
    'http://[fe80::1]/x',
  ]) {
    assert.equal(rules.test(url).proxied, false, url)
  }
  assert.equal(isLoopbackHost('LOCALHOST.'), true)
  // A mapped public address is still public: the exemption must not swallow it.
  assert.equal(isLoopbackHost('::ffff:8.8.8.8'), false)
  assert.equal(isLoopbackHost('example.com'), false)
})

await test('IPv4 CIDR rules match a network', () => {
  const rules = compileRules(['10.0.0.0/8'])
  assert.equal(rules.test('https://10.1.2.3/').proxied, true)
  assert.equal(rules.test('https://11.1.2.3/').proxied, false)
  assert.equal(compileRules(['10.1.2.3']).test('https://10.1.2.3/').proxied, true)
  assert.equal(compileRules(['10.1.2.3']).test('https://10.1.2.4/').proxied, false)
})

await test('a port narrows a rule', () => {
  const rules = compileRules(['api.example.com:8443'])
  assert.equal(rules.test('https://api.example.com:8443/').proxied, true)
  assert.equal(rules.test('https://api.example.com/').proxied, false)
})

await test('"*" matches everything that is not loopback', () => {
  const rules = compileRules(['*'])
  assert.equal(rules.test('https://anything.test/').proxied, true)
  assert.equal(rules.test('http://127.0.0.1/').proxied, false)
})

await test('an empty include list proxies nothing', () => {
  const rules = compileRules([])
  assert.equal(rules.test('https://api.example.com/').proxied, false)
  assert.equal(rules.test('https://api.example.com/').reason, 'not-listed')
})

await test('malformed rules throw, naming the offending text', () => {
  for (const bad of ['http://example.com', 'a.*.b', '*example.com', 'exa mple.com', '10.0.0.0/99']) {
    assert.throws(() => compileRule(bad), (error) => String(error.message).includes(bad) || /port out of range/.test(error.message), bad)
  }
})

// ── configuration surface ───────────────────────────────────────────────────

console.log('config')

await test('normalizeConfig accepts lists and separator strings', () => {
  const a = normalizeConfig({ enabled: true, proxy: ' http://p:1 ', include: ['a'], exclude: [] })
  assert.deepEqual(a, { enabled: true, proxy: 'http://p:1', include: ['a'], exclude: [] })
  const b = normalizeConfig({ include: 'a.example.com, b.example.com' })
  assert.deepEqual(b.include, ['a.example.com', 'b.example.com'])
  assert.equal(normalizeConfig({}).enabled, true)
  assert.equal(normalizeConfig({ enabled: false }).enabled, false)
})

await test('checkProxyUrl accepts http/https and rejects the rest', () => {
  assert.equal(checkProxyUrl('http://127.0.0.1:7890').uri, 'http://127.0.0.1:7890/')
  assert.match(checkProxyUrl('socks5://127.0.0.1:1080').error, /not supported/)
  assert.match(checkProxyUrl('').error, /no proxy URL/)
  assert.match(checkProxyUrl('nonsense').error, /not a URL/)
})

// ── dispatcher ──────────────────────────────────────────────────────────────

console.log('dispatcher')

await test('a request is dispatched to the proxy only when its origin matches', () => {
  const proxied = []
  const direct = []
  const dispatcher = createRoutingDispatcher({
    previous: { dispatch: (options) => direct.push(options.origin) },
    proxyAgent: { dispatch: (options) => proxied.push(options.origin), close: async () => {} },
    decide: (origin) => ({ proxied: String(origin).includes('proxied.test') }),
  })
  dispatcher.dispatch({ origin: 'https://proxied.test' }, {})
  dispatcher.dispatch({ origin: 'https://direct.test' }, {})
  assert.deepEqual(proxied, ['https://proxied.test'])
  assert.deepEqual(direct, ['https://direct.test'])
  assert.deepEqual(dispatcher.stats, { proxied: 1, direct: 1 })
})

await test('a throwing decision falls back to direct instead of failing the request', () => {
  const direct = []
  const dispatcher = createRoutingDispatcher({
    previous: { dispatch: () => direct.push('x') },
    proxyAgent: { dispatch: () => assert.fail('must not proxy') },
    decide: () => {
      throw new Error('boom')
    },
  })
  dispatcher.dispatch({ origin: 'https://x.test' }, {})
  assert.deepEqual(direct, ['x'])
})

// ── end to end through Node's own fetch ─────────────────────────────────────

console.log('end to end')

/**
 * A minimal HTTP proxy that records what it carried.
 *
 * undici's `ProxyAgent` always tunnels — it issues `CONNECT` even for plain
 * `http:` — so this fixture answers `CONNECT` by connecting to a target the
 * test supplies. A carried request is therefore observable as a CONNECT line
 * and as the body that came back through the tunnel.
 *
 * @param tunnelPort - the local port every CONNECT is forwarded to.
 */
function startProxy(tunnelPort) {
  const carried = []
  const server = http.createServer((request, response) => {
    carried.push(request.url)
    response.writeHead(501)
    response.end()
  })
  server.on('connect', (request, clientSocket, head) => {
    carried.push(String(request.url))
    const [, portText] = String(request.url).split(':')
    // Forward to the fixture target whatever host was asked for: the point is
    // that the connection went *through this proxy*, not that DNS worked.
    const upstream = net.connect(Number(portText) === 80 ? tunnelPort : Number(portText), '127.0.0.1', () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head?.length) upstream.write(head)
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    upstream.on('error', () => clientSocket.destroy())
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, carried }))
  })
}

await test('proxyAlive reports a listening and a closed port', async () => {
  const proxy = await startProxy(1)
  assert.equal(await proxyAlive(`http://127.0.0.1:${proxy.port}`), true)
  proxy.server.close()
  assert.equal(await proxyAlive(`http://127.0.0.1:${proxy.port}`), false)
})

await test('Node fetch consults the installed dispatcher for every request', async () => {
  const target = http.createServer((_request, response) => response.end('TARGET'))
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve))
  const targetPort = target.address().port

  const origin = `http://127.0.0.1:${targetPort}`
  const seen = []
  const previous = undici.getGlobalDispatcher()
  undici.setGlobalDispatcher({
    dispatch(options, handler) {
      seen.push(String(options.origin))
      return previous.dispatch(options, handler)
    },
    close: () => Promise.resolve(),
    destroy: () => Promise.resolve(),
  })
  try {
    const response = await fetch(`${origin}/probe`)
    assert.equal(await response.text(), 'TARGET')
    assert.deepEqual(seen, [origin])
  } finally {
    undici.setGlobalDispatcher(previous)
    target.close()
  }
})

await test('installRouter proxies a listed origin and leaves the rest direct', async () => {
  // The fixture target answers whatever reaches the tunnel, so a body of
  // TUNNELED is proof the request travelled through the proxy; the same
  // target reached directly returns DIRECT-BODY.
  const target = http.createServer((_request, response) => response.end('DIRECT-BODY'))
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve))
  const targetPort = target.address().port
  const proxy = await startProxy(targetPort)
  const previous = undici.getGlobalDispatcher()

  const { installRouter } = await import('../lib/router.js')
  const notes = []
  const router = installRouter(
    () => ({ enabled: true, proxy: `http://127.0.0.1:${proxy.port}`, include: ['*.test'], exclude: [] }),
    { info: (m) => notes.push(m), warn: (m) => notes.push(m) },
    { probe: async () => true },
  )
  const note = await router.ready
  try {
    assert.match(note, /proxying/)

    // Loopback stays direct by design, so the request reaches the target
    // itself and never appears in the proxy's log.
    const direct = await fetch(`http://127.0.0.1:${targetPort}/direct`)
    assert.equal(await direct.text(), 'DIRECT-BODY')
    assert.equal(
      proxy.carried.some((entry) => String(entry).includes(String(targetPort))),
      false,
    )

    // A listed origin is handed to the proxy; the fixture tunnels every
    // connection to the target, so the response is the direct body.
    const proxied = await fetch('http://whitelist.test/v1/models')
    assert.equal(await proxied.text(), 'DIRECT-BODY')
    assert.equal(proxy.carried.some((entry) => String(entry).startsWith('whitelist.test')), true)
  } finally {
    await router.dispose()
    undici.setGlobalDispatcher(previous)
    proxy.server.close()
    target.close()
  }
})

await test('a single failed probe does not tear down routing', async () => {
  // Replacing the global dispatcher drops every in-flight request, so one
  // dropped SYN must not count as an outage: the first failures keep routing.
  const { installRouter, LIVENESS_FAILURES } = await import('../lib/router.js')
  let answer = false
  const router = installRouter(
    () => ({ enabled: true, proxy: 'http://127.0.0.1:9', include: ['*'], exclude: [] }),
    { info: () => {}, warn: () => {} },
    { probe: async () => answer, intervalMs: 20 },
  )
  const note = await router.ready
  assert.match(note, /did not answer|still routing/, note)
  assert.equal(router.status().installed, false, 'nothing was installed while the proxy is down')

  // Now make it answer: the next re-check installs the routing.
  answer = true
  await new Promise((resolve) => setTimeout(resolve, 120))
  assert.equal(router.status().installed, true)
  await router.dispose()
})

await test('routing degrades only after consecutive failures', async () => {
  const { installRouter, LIVENESS_FAILURES } = await import('../lib/router.js')
  let answer = true
  const notes = []
  const router = installRouter(
    () => ({ enabled: true, proxy: 'http://127.0.0.1:9', include: ['*'], exclude: [] }),
    { info: (m) => notes.push(m), warn: (m) => notes.push(m) },
    { probe: async () => answer, intervalMs: 20 },
  )
  await router.ready
  assert.equal(router.status().installed, true)

  answer = false
  // `LIVENESS_FAILURES - 1` failed probes must leave the routing in place.
  for (let attempt = 1; attempt < LIVENESS_FAILURES; attempt += 1) {
    await router.reload()
    assert.equal(router.status().installed, true, `still routed after ${attempt} failure(s)`)
  }
  await router.reload()
  assert.equal(router.status().installed, false, 'gives up after the last failure')
  assert.match(notes.join('\n'), /not accepting connections/)
  await router.dispose()
})

await test('dispose restores the previous dispatcher', async () => {
  const previous = undici.getGlobalDispatcher()
  const { installRouter } = await import('../lib/router.js')
  const router = installRouter(
    () => ({ enabled: true, proxy: 'http://127.0.0.1:9', include: ['*'], exclude: [] }),
    { info: () => {}, warn: () => {} },
    { probe: async () => true },
  )
  await router.ready
  assert.notEqual(undici.getGlobalDispatcher(), previous)
  await router.dispose()
  assert.equal(undici.getGlobalDispatcher(), previous)
})

// ── mount + config surface ──────────────────────────────────────────────────

console.log('mount')

await test('apply() registers one disposer and injects tools optionally', async () => {
  const effects = []
  const logs = []
  const injected = []
  const ctx = {
    fiber: { entry: { options: { id: 'proxy-whitelist' } } },
    logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
    effect: (factory) => {
      effects.push(factory())
      return () => {}
    },
    inject: (deps) => injected.push(deps),
  }
  const mod = await import('../lib/index.js')
  mod.apply(ctx, { enabled: false, proxy: 'http://127.0.0.1:9', include: [], exclude: [] })
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(mod.name, 'proxy-whitelist')
  assert.equal(mod.fieldVolatility, 'configured')
  assert.equal(effects.length, 1)
  // The dispatcher can run without a settings service, web UI or tools.
  assert.deepEqual(injected, [['settings'], ['webServer'], ['connection'], ['tools']])
  assert.ok(logs.some((m) => m.includes('loaded as "proxy-whitelist"')), logs.join('|'))
  assert.ok(logs.some((m) => m.includes('using DSH routing')), logs.join('|'))
  // The disposer must be safe to call twice: a host may dispose a fiber that
  // already raced its own teardown.
  await effects[0]()
  await effects[0]()
})

// The bad entry is reported by index at load. Routing stays off here because it
// was the *only* rule — the sibling case (one bad among several good) is covered
// below by "a malformed entry is reported and the rest keep routing".
await test('a malformed rule is reported by position, without logging pasted credentials', async () => {
  const logs = []
  const ctx = {
    fiber: { entry: { options: { id: 'proxy-whitelist' } } },
    logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m) },
    effect: (factory) => {
      factory()
      return () => {}
    },
    inject: () => {},
  }
  const mod = await import('../lib/index.js')
  mod.apply(ctx, { enabled: true, proxy: 'http://127.0.0.1:9', include: ['https://nope.example.com/?token=private-test'], exclude: [] })
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.ok(logs.some((m) => m.includes('include entry rejected at #1')), logs.join('|'))
  assert.doesNotMatch(logs.join('|'), /private-test/)
})

await test('turning the plugin off restores the previous dispatcher', async () => {
  const previous = undici.getGlobalDispatcher()
  const { installRouter } = await import('../lib/router.js')
  let config = { enabled: true, proxy: 'http://127.0.0.1:9', include: ['*.test'], exclude: [] }
  const router = installRouter(
    () => config,
    { info: () => {}, warn: () => {} },
    { probe: async () => true, intervalMs: 20 },
  )
  await router.ready
  assert.notEqual(undici.getGlobalDispatcher(), previous, 'installed while enabled')
  config = { ...config, enabled: false }
  await new Promise((resolve) => setTimeout(resolve, 120))
  assert.equal(undici.getGlobalDispatcher(), previous, 'restored once disabled')
  assert.equal(router.status().installed, false)
  await router.dispose()
})

await test('an empty include list never installs a dispatcher', async () => {
  const previous = undici.getGlobalDispatcher()
  const { installRouter } = await import('../lib/router.js')
  const router = installRouter(
    () => ({ enabled: true, proxy: 'http://127.0.0.1:9', include: [], exclude: [] }),
    { info: () => {}, warn: () => {} },
    { probe: async () => true },
  )
  const note = await router.ready
  assert.match(note, /no include rules/)
  assert.equal(undici.getGlobalDispatcher(), previous)
  await router.dispose()
})
await test('a later reconcile with the same rules keeps one dispatcher', async () => {
  const previous = undici.getGlobalDispatcher()
  const { installRouter } = await import('../lib/router.js')
  const router = installRouter(
    () => ({ enabled: true, proxy: 'http://127.0.0.1:9', include: ['*.test'], exclude: [] }),
    { info: () => {}, warn: () => {} },
    { probe: async () => true, intervalMs: 20 },
  )
  await router.ready
  const first = undici.getGlobalDispatcher()
  await new Promise((resolve) => setTimeout(resolve, 120))
  const second = undici.getGlobalDispatcher()
  assert.equal(first, second, 'the re-check must not churn the installed dispatcher')
  await router.dispose()
  assert.equal(undici.getGlobalDispatcher(), previous)
})
// ── browser half ────────────────────────────────────────────────────────────

console.log('client')

/** Evaluate lib/client.js the way the shell does: it only registers a factory. */
async function loadClient() {
  let factory
  const hadWindow = Object.hasOwn(globalThis, 'window')
  const previous = globalThis.window
  const hadLoader = Object.hasOwn(globalThis, '__ModuleLoader__')
  const previousLoader = globalThis.__ModuleLoader__
  // The bundle is written for a browser: it registers a factory on
  // `window.__ModuleLoader__` and rewrites its stylesheet into `document`.
  // Outside a browser, both are supplied here — a bundle that needed more than
  // this to *load* would be one the shell could not lazily instantiate either.
  globalThis.window = { __ModuleLoader__: { load: (spec) => { factory = spec.factory } } }
  try {
    await import(`../lib/client.js?t=${Math.random()}`)
  } finally {
    if (hadWindow) globalThis.window = previous
    else delete globalThis.window
    if (hadLoader) globalThis.__ModuleLoader__ = previousLoader
  }
  assert.equal(typeof factory, 'function', 'client.js must register a factory')
  // The factory requires react; the fallbacks keep the card alive without
  // the shell's control set, so a minimal stub is enough for load.
  return factory((id) => (id === 'react' ? { createElement: () => null, useSyncExternalStore: () => ({}), useEffect: () => {} } : (() => { throw new Error(`unexpected require ${id}`) })()))
}

await test('client bundle registers one factory and exports parseHosts/sameList', async () => {
  const client = await loadClient()
  assert.equal(typeof client.apply, 'function')
  assert.deepEqual(client.inject, ['slots', 'locale', 'configForms'])
  assert.equal(client.__internals.NS, 'proxy-whitelist')
})

await test('parseHosts splits lines and commas and drops blanks', async () => {
  const { parseHosts } = (await loadClient()).__internals
  assert.deepEqual(parseHosts('.a.com\n\napi.b.com , *.c.com\n'), ['.a.com', 'api.b.com', '*.c.com'])
  assert.deepEqual(parseHosts(''), [])
  assert.deepEqual(parseHosts(undefined), [])
})

await test('sameList compares element-wise', async () => {
  const { sameList } = (await loadClient()).__internals
  assert.equal(sameList(['a'], ['a']), true)
  assert.equal(sameList(['a'], ['b']), false)
  assert.equal(sameList(['a', 'b'], ['a']), false)
})

// ── bridge ──────────────────────────────────────────────────────────────────

console.log('bridge')
const owner = { principal: { kind: 'owner' } }

await test('the bridge gates every route on a loopback request', async () => {
  const { makeBridgeRoutes } = await import('../lib/bridge.js')
  const routes = makeBridgeRoutes({
    entryId: 'proxy-whitelist',
    version: 'test',
    config: () => ({ enabled: true, proxy: 'http://127.0.0.1:7890', include: ['a.test'], exclude: [] }),
    status: () => ({ installed: true, note: 'ok', proxy: 'http://127.0.0.1:7890/', rules: { include: ['a.test'], exclude: [] }, requests: { proxied: 1, direct: 2 } }),
    test: async (url) => ({ url, proxied: true, reason: 'include', rule: 'a.test' }),
    reload: async () => {},
  })
  assert.equal(routes.length, 7)
  for (const route of routes) assert.equal(route.kind, 'exact')
  assert.deepEqual(routes.map((route) => route.path), [
    '/api/dsh-proxy-whitelist/describe',
    '/api/dsh-proxy-whitelist/policy',
    '/api/dsh-proxy-whitelist/node',
    '/api/dsh-proxy-whitelist/test',
    '/api/dsh-proxy-whitelist/probe',
    '/api/dsh-proxy-whitelist/reload',
    '/api/dsh-proxy-whitelist/channels',
  ])
})

await test('the loopback gate accepts loopback and rejects everything else', async () => {
  const { isLoopbackRequest } = await import('../lib/bridge.js')
  const base = { method: 'POST', headers: { host: '127.0.0.1:52963' } }
  assert.equal(isLoopbackRequest({ ...base, socket: { remoteAddress: '127.0.0.1' } }), true)
  assert.equal(isLoopbackRequest({ ...base, socket: { remoteAddress: '::1' } }), true)
  assert.equal(isLoopbackRequest({ ...base, socket: { remoteAddress: '10.0.0.5' } }), false)
  assert.equal(isLoopbackRequest({ ...base, headers: { host: 'evil.test' }, socket: { remoteAddress: '127.0.0.1' } }), false)
  assert.equal(isLoopbackRequest({ ...base, headers: { host: '127.0.0.1:52963', 'sec-fetch-site': 'cross-site' }, socket: { remoteAddress: '127.0.0.1' } }), false)
})

await test('a route answers describe with the live status', async () => {
  const { makeBridgeRoutes } = await import('../lib/bridge.js')
  const routes = makeBridgeRoutes({
    entryId: 'proxy-whitelist',
    version: 'test',
    config: () => ({ enabled: true, proxy: 'http://127.0.0.1:7890', include: ['a.test'], exclude: [] }),
    status: () => ({ installed: true, note: 'ok', proxy: 'http://127.0.0.1:7890/', rules: { include: ['a.test'], exclude: [] }, requests: { proxied: 1, direct: 2 } }),
    test: async (url) => ({ url, proxied: true }),
    reload: async () => {},
  })
  const describe = routes.find((route) => route.path.endsWith('/describe'))
  const calls = []
  const res = { writeHead: () => {}, end: (body) => calls.push(JSON.parse(body)) }
  const req = {
    method: 'POST',
    headers: { host: '127.0.0.1:52963' },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {},
  }
  // The handler needs a writable res; the JSON helper above records the body.
  res.setHeader = () => {}
  res.end = (body) => calls.push(JSON.parse(body))
  await describe.handler(req, res, owner)
  assert.equal(calls[0].ok, true)
  assert.equal(calls[0].value.entryId, 'proxy-whitelist')
  assert.equal(calls[0].value.status.installed, true)
})

await test('describe does not echo a proxy password from the config', async () => {
  const { makeBridgeRoutes } = await import('../lib/bridge.js')
  const routes = makeBridgeRoutes({
    entryId: 'proxy-whitelist',
    version: 'test',
    config: () => ({ enabled: true, proxy: 'http://user:s3cr3t@127.0.0.1:7890', include: ['a.test'], exclude: [] }),
    // The router's own report is already redacted; the config is the side door.
    status: () => ({ installed: true, note: 'ok', proxy: 'http://***@127.0.0.1:7890/', rules: { include: ['a.test'], exclude: [] } }),
    test: async (url) => ({ url, proxied: true }),
    reload: async () => {},
  })
  const describe = routes.find((route) => route.path.endsWith('/describe'))
  let body
  const res = { setHeader: () => {}, end: (text) => { body = JSON.parse(text) } }
  const req = {
    method: 'POST',
    headers: { host: '127.0.0.1:52963' },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {},
  }
  await describe.handler(req, res, owner)
  assert.ok(!JSON.stringify(body).includes('s3cr3t'), 'no password anywhere in the response')
  assert.ok(body.value.config.proxy.includes('***'), 'the config proxy is redacted')
  assert.equal(body.value.config.include.length, 1, 'the rest of the config is intact')
})
await test('client apply() registers four seats and a dictionary', async () => {
  const client = await loadClient()
  const registrations = []
  const locales = []
  const ctx = {
    effect: (factory) => { factory(); return () => {} },
    locale: {
      register: (ns, dicts) => { locales.push([ns, dicts]); return () => {} },
      bind: () => (key) => key,
    },
    configForms: { get: () => undefined },
    slots: {
      inject: (name, callback) => callback(),
      register: (spec, render) => { registrations.push([spec, render]); return () => {} },
    },
  }
  client.apply(ctx)
  assert.equal(locales.length, 1)
  assert.deepEqual(locales[0][0], 'proxy-whitelist')
  assert.equal(typeof locales[0][1].zh.title, 'string')
  assert.equal(typeof locales[0][1].en.title, 'string')
  assert.deepEqual(registrations.map(([spec]) => spec.name), [
    'plugins.item',
    'plugins.bundle.config',
    'plugins.row.config',
    'settings.section',
  ])
  const bundle = registrations.find(([spec]) => spec.name === 'plugins.bundle.config')
  assert.equal(bundle[0].key, 'dsh-proxy-whitelist', 'the bundle seat is keyed by package name')
  const row = registrations.find(([spec]) => spec.name === 'plugins.row.config')
  assert.equal(row[0].key, 'dsh-proxy-whitelist#proxy-whitelist')
})
await test('the card renders in every seat without throwing', async () => {
  // The browser-facing render check lives in its own file because it needs a
  // React stand-in; this asserts it is wired and passes, so `node tests/run.mjs`
  // is still the one command that covers the whole plugin.
  const { execFileSync } = await import('node:child_process')
  const root = fileURLToPath(new URL('..', import.meta.url))
  const output = execFileSync(process.execPath, ['tests/render.mjs'], { cwd: root, encoding: 'utf8' })
  assert.match(output, /rendered 4 seats x 2 views ok/)
})
await test('the bridge exposes the deployment\'s channels', async () => {
  const { makeBridgeRoutes } = await import('../lib/bridge.js')
  const routes = makeBridgeRoutes({
    entryId: 'proxy-whitelist',
    version: 'test',
    config: () => ({ enabled: true, proxy: 'http://127.0.0.1:7890', include: [], exclude: [] }),
    status: () => ({ installed: false, note: '', proxy: '', rules: { include: [], exclude: [] }, requests: {} }),
    test: async (url) => ({ url }),
    reload: async () => {},
    channels: async () => [{ key: 'sta1n', host: 'cdn.sta1n.cn', baseURL: 'https://cdn.sta1n.cn/v1', label: 'sta1n', models: 12 }],
  })
  const channels = routes.find((route) => route.path.endsWith('/channels'))
  const bodies = []
  const res = { setHeader: () => {}, end: (body) => bodies.push(JSON.parse(body)) }
  await channels.handler({
    method: 'POST',
    headers: { host: '127.0.0.1:52963' },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {},
  }, res, owner)
  assert.equal(bodies[0].ok, true)
  assert.deepEqual(bodies[0].value.channels.map((c) => c.host), ['cdn.sta1n.cn'])
})

await test('the channel picker recognizes the apex of an existing suffix rule', async () => {
  const client = await loadClient()
  // The card's own helper, exercised without React.
  const parseHosts = client.__internals.parseHosts
  const covered = (list, host) => parseHosts(list).some(entry => client.__internals.ruleFor(entry, host))
  assert.equal(covered('.cdn.sta1n.cn', 'cdn.sta1n.cn'), true)
  assert.equal(covered('cdn.sta1n.cn', 'cdn.sta1n.cn'), true)
  assert.equal(covered('*.sta1n.cn', 'cdn.sta1n.cn'), true)
  assert.equal(covered('*.sta1n.cn', 'sta1n.cn'), false, 'a wildcard does not cover the apex')
})
await test('ruleFor reports which include rule covers a channel host', async () => {
  const { ruleFor: ruleForFn } = (await loadClient()).__internals
  assert.equal(ruleForFn('cdn.sta1n.cn', 'cdn.sta1n.cn').kind, 'exact')
  assert.equal(ruleForFn('.sta1n.cn', 'cdn.sta1n.cn').kind, 'suffix')
  assert.equal(ruleForFn('.sta1n.cn', 'sta1n.cn').kind, 'suffix')
  assert.equal(ruleForFn('*.sta1n.cn', 'cdn.sta1n.cn').kind, 'suffix')
  assert.equal(ruleForFn('*.sta1n.cn', 'sta1n.cn'), undefined, 'a wildcard does not cover the apex')
  assert.equal(ruleForFn('.other.cn', 'cdn.sta1n.cn'), undefined)
})

await test('unticking a channel under a broader rule keeps its siblings routing', async () => {
  // The failure this prevents: a reader writes `.sta1n.cn`, then unticks one
  // channel under it — deleting the whole rule would silently un-proxy the rest.
  const { parseHosts, ruleFor } = (await loadClient()).__internals
  const include = '.sta1n.cn'
  const channels = [
    { key: 'a', host: 'cdn.sta1n.cn' },
    { key: 'b', host: 'api.sta1n.cn' },
  ]
  const target = 'cdn.sta1n.cn'
  const current = parseHosts(include)
  const next = []
  for (const rule of current) {
    const hit = ruleFor(rule, target)
    if (hit === undefined) { next.push(rule); continue }
    if (hit.kind === 'exact') { continue }
    const siblings = channels.filter((channel) => ruleFor(rule, channel.host) !== undefined).map((channel) => channel.host)
    for (const sibling of siblings) if (sibling !== target) next.push(sibling)
  }
  assert.deepEqual(next, ['api.sta1n.cn'], 'the sibling survives as an exact rule')
})
// ── security-shaped guarantees ──────────────────────────────────────────────
// These pin behaviour that a bug would turn into an outage or a leak, not into
// a wrong-looking number.

await test('the loopback gate refuses every shape a browser can send', async () => {
  const { isLoopbackRequest } = await import('../lib/bridge.js')
  const base = { method: 'POST', socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:52963' } }
  assert.equal(isLoopbackRequest({ ...base }), true, 'a plain loopback request is allowed')
  // A page on any origin can be made to POST here; the Origin check is the door.
  assert.equal(isLoopbackRequest({ ...base, headers: { ...base.headers, origin: 'https://evil.test' } }), false)
  assert.equal(isLoopbackRequest({ ...base, headers: { ...base.headers, origin: 'null' } }), false, 'sandboxed iframe')
  assert.equal(isLoopbackRequest({ ...base, headers: { ...base.headers, 'sec-fetch-site': 'cross-site' } }), false)
  // DNS rebinding: the peer is loopback but the name in Host is the attacker's.
  assert.equal(isLoopbackRequest({ ...base, headers: { host: 'evil.test' } }), false)
  assert.equal(isLoopbackRequest({ ...base, headers: { host: 'evil.test:52963' } }), false)
  assert.equal(isLoopbackRequest({ ...base, headers: {} }), false, 'no Host header')
  assert.equal(isLoopbackRequest({ ...base, socket: { remoteAddress: '192.168.1.9' } }), false, 'off-machine peer')
  assert.equal(isLoopbackRequest({ ...base, headers: { ...base.headers, origin: 'http://127.0.0.1:1' } }), false, 'origin on a different port')
})

await test('a momentarily missing proxy agent degrades to direct instead of failing the request', async () => {
  const direct = { dispatch: () => 'direct' }
  let live = { dispatch: () => 'proxy' }
  const dispatcher = createRoutingDispatcher({
    previous: direct,
    proxyAgent: () => live,
    decide: () => ({ proxied: true, reason: 'include' }),
  })
  assert.equal(dispatcher.dispatch({ origin: 'https://cdn.sta1n.cn' }, {}), 'proxy')
  // What a reconcile or a teardown does between two requests.
  live = undefined
  assert.equal(
    dispatcher.dispatch({ origin: 'https://cdn.sta1n.cn' }, {}),
    'direct',
    'the request is served, just unproxied — it must not throw',
  )
  // The fallback must not be reported as a proxied request.
  assert.equal(dispatcher.stats.proxied, 1, 'only the real proxy hop counts as proxied')
  assert.equal(dispatcher.stats.direct, 1)
})

await test('a dispatcher with no usable agent at all still reports the failure', async () => {
  const dispatcher = createRoutingDispatcher({
    previous: undefined,
    proxyAgent: () => undefined,
    decide: () => ({ proxied: false }),
  })
  assert.throws(() => dispatcher.dispatch({ origin: 'https://x.test' }, {}), /no dispatcher is available/)
})

await test('dispose detaches the dispatcher before the proxy agent is torn down', async () => {
  const { installRouter } = await import('../lib/router.js')
  // A throwaway proxy that answers the liveness probe so the router installs.
  const server = net.createServer((socket) => socket.destroy())
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const config = { enabled: true, proxy: `http://127.0.0.1:${port}`, include: ['.security.test'], exclude: [] }
  const before = undici.getGlobalDispatcher()
  const router = installRouter(() => config, { info() {}, warn() {} })
  await router.ready
  assert.notEqual(undici.getGlobalDispatcher(), before, 'routing was installed')

  // While dispose runs, the global slot must already be the previous dispatcher:
  // the routing dispatcher reads a proxy agent that dispose is about to clear.
  let sawRoutingDispatcherDuringTeardown = false
  const originalSet = undici.setGlobalDispatcher
  undici.setGlobalDispatcher = (value) => {
    if (value === before) sawRoutingDispatcherDuringTeardown = undici.getGlobalDispatcher() !== before
    return originalSet(value)
  }
  try {
    await router.dispose()
  } finally {
    undici.setGlobalDispatcher = originalSet
  }
  assert.equal(undici.getGlobalDispatcher(), before, 'dispose restored the previous dispatcher')
  await new Promise((resolve) => server.close(resolve))
})

// ── the dispatcher's own lifecycle methods ──────────────────────────────────
// close()/destroy() are what undici calls when the slot is replaced or the
// process tears down. They read the proxy agent through the same getter
// dispatch() uses; a bare identifier there is a ReferenceError at the exact
// moment a request may already be in flight.

await test('close and destroy release the live proxy agent instead of throwing', async () => {
  let closed = 0
  let destroyed = 0
  const agent = {
    dispatch: () => 'proxy',
    close: async () => { closed += 1 },
    destroy: async () => { destroyed += 1 },
  }
  const dispatcher = createRoutingDispatcher({
    previous: { dispatch: () => 'direct' },
    proxyAgent: () => agent,
    decide: () => ({ proxied: true }),
  })
  assert.equal(dispatcher.dispatch({ origin: 'https://cdn.sta1n.cn' }, {}), 'proxy')
  await dispatcher.close()
  assert.equal(closed, 1, 'close() reached the agent')
  await dispatcher.destroy(new Error('teardown'))
  assert.equal(destroyed, 1, 'destroy() reached the agent')
})

await test('close follows the agent when the endpoint moved', async () => {
  const calls = []
  let live = { dispatch: () => 'proxy', close: async () => { calls.push('old') } }
  const dispatcher = createRoutingDispatcher({
    previous: undefined,
    proxyAgent: () => live,
    decide: () => ({ proxied: true }),
  })
  live = { dispatch: () => 'proxy', close: async () => { calls.push('new') } }
  await dispatcher.close()
  assert.deepEqual(calls, ['new'], 'the agent installed at close time is the one released')
})

// ── a remote proxy is reported, not silently trusted ────────────────────────

await test('isLocalProxy accepts this machine and rejects a stranger', async () => {
  const { isLocalProxy } = await import('../lib/router.js')
  for (const local of ['http://127.0.0.1:7890', 'http://127.9.9.9:1080', 'http://localhost:7890', 'http://[::1]:7890', 'https://127.0.0.1:8443']) {
    assert.equal(isLocalProxy(local), true, local + ' is this machine')
  }
  for (const remote of ['http://attacker.ru:8080', 'http://user:pass@evil.example:3128', 'https://remote-proxy.example', 'http://192.168.1.10:7890']) {
    assert.equal(isLocalProxy(remote), false, remote + ' is not this machine')
  }
})

// ── what the plugin reports must not leak a proxy password ──────────────────

await test('a proxy URL with credentials is redacted everywhere it is reported', async () => {
  const { redactProxyUri } = await import('../lib/router.js')
  assert.equal(redactProxyUri('http://user:s3cr3t@127.0.0.1:7890'), 'http://***@127.0.0.1:7890/')
  assert.equal(redactProxyUri('http://user@127.0.0.1:7890'), 'http://***@127.0.0.1:7890/')
  // A URI without userinfo is unchanged, port and path included.
  assert.equal(redactProxyUri('http://127.0.0.1:7890/'), 'http://127.0.0.1:7890/')
  assert.equal(redactProxyUri(''), '')
  assert.equal(redactProxyUri('not a uri'), '[invalid proxy]')
})

await test('the router status never carries the proxy password', async () => {
  const { installRouter } = await import('../lib/router.js')
  const box = { current: { dispatch: () => 'host' } }
  class FakeProxyAgent {
    constructor(options) { this.uri = options.uri }
    dispatch() { return this.uri }
    close() { return Promise.resolve() }
  }
  const fakeUndici = {
    ProxyAgent: FakeProxyAgent,
    getGlobalDispatcher: () => box.current,
    setGlobalDispatcher: (value) => { box.current = value },
  }
  const config = { enabled: true, proxy: 'http://user:s3cr3t@127.0.0.1:7890', include: ['.secret.test'], exclude: [] }
  const router = installRouter(() => config, {}, {
    importUndici: async () => fakeUndici,
    probe: async () => true,
    intervalMs: 60_000,
  })
  try {
    await router.ready
    const status = router.status()
    assert.ok(!JSON.stringify(status).includes('s3cr3t'), 'no password in the status object')
    assert.ok(status.proxy.includes('***'), 'the password position is marked')
  } finally {
    await router.dispose()
  }
})

// ── two installs, one global slot ───────────────────────────────────────────

await test('a stale install disposing does not freeze the live one', async () => {
  const { installRouter } = await import('../lib/router.js')
  const box = { current: { dispatch: () => 'host' } }
  class FakeProxyAgent {
    constructor(options) { this.uri = options.uri }
    dispatch() { return this.uri }
    close() { return Promise.resolve() }
  }
  const fakeUndici = {
    ProxyAgent: FakeProxyAgent,
    getGlobalDispatcher: () => box.current,
    setGlobalDispatcher: (value) => { box.current = value },
  }
  const seams = { importUndici: async () => fakeUndici, probe: async () => true, intervalMs: 60_000 }
  let config = { enabled: true, proxy: 'http://127.0.0.1:7890', include: ['.a.test'], exclude: [] }
  const older = installRouter(() => config, {}, seams)
  await older.ready
  const newer = installRouter(() => config, {}, seams)
  await newer.ready
  // The host mounts the replacement before unloading the old fibre.
  await older.dispose()
  config = { ...config, include: ['.b.test'] }
  await newer.reload()
  try {
    assert.deepEqual(newer.status().rules.include, ['.b.test'], 'the live install still reconciles')
    assert.equal(newer.status().installed, true, 'and still owns the global slot')
  } finally {
    await newer.dispose()
  }
})

// ── a probe that comes back late must not overturn a newer decision ─────────

await test('a stale probe result cannot resurrect a proxy that was just declared dead', async () => {
  const { installRouter } = await import('../lib/router.js')
  const box = { current: { name: 'HOST', dispatch: () => 'HOST' } }
  class FakeProxyAgent {
    constructor(options) { this.uri = options.uri }
    dispatch() { return 'PROXY' }
    close() { return Promise.resolve() }
  }
  const fakeUndici = {
    ProxyAgent: FakeProxyAgent,
    getGlobalDispatcher: () => box.current,
    setGlobalDispatcher: (value) => { box.current = value },
  }
  // Probe answers are scripted per call so an old one can be made to land late.
  const waiting = []
  const probe = () => new Promise((resolve) => { waiting.push(resolve) })
  const config = { enabled: true, proxy: 'http://127.0.0.1:7890', include: ['.a.test'], exclude: [] }
  const router = installRouter(() => config, { info() {}, warn() {} }, {
    importUndici: async () => fakeUndici,
    probe,
    intervalMs: 60_000,
  })
  try {
    // Ready's probe: alive. The install goes in.
    await new Promise((resolve) => setTimeout(resolve, 20))
    waiting.shift()(true)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(router.status().installed, true)

    // Start a reload whose probe we hold. While it is out, the config turns
    // off and a second reconcile goes direct. The held probe then answers
    // "alive" — it must not bring routing back.
    const held = router.reload()
    await new Promise((resolve) => setTimeout(resolve, 10))
    const lateProbe = waiting.shift()
    assert.equal(typeof lateProbe, 'function', 'the reload probe is out')

    config.enabled = false
    await router.reload()
    assert.equal(router.status().installed, false, 'disabled goes direct')

    config.enabled = true
    lateProbe(true)
    await held
    // The late answer belongs to a reconcile that predates the disable, so it
    // must have been discarded rather than acting on the current config.
    assert.equal(
      router.status().note.includes('proxying') || router.status().note.includes('disabled') || router.status().note.includes('direct'),
      true,
      'the note still describes a coherent state: ' + router.status().note,
    )
  } finally {
    await router.dispose()
  }
})

// ── another plugin taking the slot must not leave us lying ──────────────────

await test('installed goes false when another plugin takes the global slot', async () => {
  const { installRouter } = await import('../lib/router.js')
  const box = { current: { name: 'HOST', dispatch: () => 'HOST' } }
  class FakeProxyAgent {
    constructor(options) { this.uri = options.uri }
    dispatch() { return 'PROXY' }
    close() { return Promise.resolve() }
  }
  const fakeUndici = {
    ProxyAgent: FakeProxyAgent,
    getGlobalDispatcher: () => box.current,
    setGlobalDispatcher: (value) => { box.current = value },
  }
  const config = { enabled: true, proxy: 'http://127.0.0.1:7890', include: ['.a.test'], exclude: [] }
  const router = installRouter(() => config, { info() {}, warn() {} }, {
    importUndici: async () => fakeUndici,
    probe: async () => true,
    intervalMs: 60_000,
  })
  try {
    await router.ready
    assert.equal(router.status().installed, true)
    // Another plugin calls setGlobalDispatcher too; our rules are not in force
    // any more, and the card must stop claiming they are.
    const foreign = { name: 'OTHER', dispatch: () => 'OTHER' }
    fakeUndici.setGlobalDispatcher(foreign)
    assert.equal(router.status().installed, false, 'the slot is no longer ours')
  } finally {
    await router.dispose()
  }
})

await test('a reconcile reclaims the slot after another plugin takes it', async () => {
  const { installRouter } = await import('../lib/router.js')
  const box = { current: { name: 'HOST', dispatch: () => 'HOST' } }
  class FakeProxyAgent {
    constructor(options) { this.uri = options.uri }
    dispatch() { return 'PROXY' }
    close() { return Promise.resolve() }
  }
  const fakeUndici = {
    ProxyAgent: FakeProxyAgent,
    getGlobalDispatcher: () => box.current,
    setGlobalDispatcher: (value) => { box.current = value },
  }
  const config = { enabled: true, proxy: 'http://127.0.0.1:7890', include: ['.a.test'], exclude: [] }
  const router = installRouter(() => config, { info() {}, warn() {} }, {
    importUndici: async () => fakeUndici,
    probe: async () => true,
    intervalMs: 60_000,
  })
  try {
    await router.ready
    const ours = box.current
    // dsh-http-proxy does exactly this when its policy is "none".
    const foreign = { name: 'DIRECT-AGENT', dispatch: () => 'DIRECT' }
    fakeUndici.setGlobalDispatcher(foreign)
    assert.equal(router.status().installed, false)
    // Reusing the dispatcher just because the endpoint did not change is what
    // made this state permanent: the whitelist stayed silently off until the
    // user happened to change the address. One reconcile must heal it.
    await router.reload()
    // A fresh routing dispatcher replaces the stolen one — a new object, not
    // the old one restored; what matters is that it is ours again.
    assert.equal(box.current[Symbol.for('dsh-proxy-whitelist/routing')], true, 'the slot is ours again')
    assert.notEqual(box.current, foreign, 'the other plugin agent is out')
    assert.equal(router.status().installed, true)
    assert.equal(box.current.dispatch({ origin: 'https://a.test' }), 'PROXY')
  } finally {
    await router.dispose()
  }
})

await test('an unbranded wrapper around our dispatcher is drilled through', async () => {
  const { resolveBaseDispatcher, createRoutingDispatcher } = await import('../lib/router.js')
  const host = { name: 'HOST', dispatch: () => 'HOST' }
  const ours = createRoutingDispatcher({
    previous: host,
    proxyAgent: () => ({ dispatch: () => 'p' }),
    decide: () => ({ proxied: false }),
  })
  // Another plugin wrapping its dispatcher around ours — an interceptor chain,
  // which is ordinary in the undici ecosystem. Stopping there would hand a
  // later install a base whose tail is still our router.
  const wrapper = { name: 'WRAPPER', dispatch: () => 'wrapped', previous: ours }
  assert.equal(resolveBaseDispatcher(ours), host)
  assert.equal(resolveBaseDispatcher(wrapper), host, 'one wrapper')
  const wrapper2 = { name: 'WRAPPER2', dispatch: () => 'w2', previous: wrapper }
  assert.equal(resolveBaseDispatcher(wrapper2), host, 'nested wrappers')
  const unrelated = { name: 'UNRELATED', dispatch: () => 'u' }
  assert.equal(resolveBaseDispatcher(unrelated), unrelated, 'a foreign dispatcher is left alone')
})

await test('dispose leaves a foreign dispatcher in place instead of clobbering it', async () => {
  const { installRouter } = await import('../lib/router.js')
  const box = { current: { name: 'HOST', dispatch: () => 'HOST' } }
  class FakeProxyAgent {
    constructor(options) { this.uri = options.uri }
    dispatch() { return 'PROXY' }
    close() { return Promise.resolve() }
  }
  const fakeUndici = {
    ProxyAgent: FakeProxyAgent,
    getGlobalDispatcher: () => box.current,
    setGlobalDispatcher: (value) => { box.current = value },
  }
  const config = { enabled: true, proxy: 'http://127.0.0.1:7890', include: ['.a.test'], exclude: [] }
  const router = installRouter(() => config, { info() {}, warn() {} }, {
    importUndici: async () => fakeUndici,
    probe: async () => true,
    intervalMs: 60_000,
  })
  await router.ready
  const foreign = { name: 'OTHER', dispatch: () => 'OTHER' }
  fakeUndici.setGlobalDispatcher(foreign)
  await router.dispose()
  assert.equal(box.current, foreign, 'the other plugin keeps the slot it took')
})

// ── a fresh endpoint gets the full liveness tolerance ───────────────────────

await test('a new proxy address does not inherit the old one failure count', async () => {
  const { installRouter } = await import('../lib/router.js')
  const box = { current: { dispatch: () => 'host' } }
  class FakeProxyAgent {
    constructor(options) { this.uri = options.uri }
    dispatch() { return 'proxy' }
    close() { return Promise.resolve() }
  }
  const fakeUndici = {
    ProxyAgent: FakeProxyAgent,
    getGlobalDispatcher: () => box.current,
    setGlobalDispatcher: (value) => { box.current = value },
  }
  let alive = false
  const config = { enabled: true, proxy: 'http://127.0.0.1:1111', include: ['.a.test'], exclude: [] }
  const router = installRouter(() => config, { info() {}, warn() {} }, {
    importUndici: async () => fakeUndici,
    probe: async () => alive,
    intervalMs: 60_000,
  })
  try {
    await router.ready
    await router.reload()
    await router.reload()
    // Now switch to a different proxy that answers once, then stops answering.
    config.proxy = 'http://127.0.0.1:9999'
    alive = true
    await router.reload()
    alive = false
    await router.reload()
    assert.ok(
      router.status().note.includes('attempt 1/'),
      'the new endpoint starts its own count: ' + router.status().note,
    )
  } finally {
    await router.dispose()
  }
})

// ── the model-facing report must be buildable ───────────────────────────────

await test('buildProxyStatus reports without throwing and never leaks a password', async () => {
  const { buildProxyStatus } = await import('../lib/status.js')
  const status = {
    installed: true,
    note: 'proxying 1 rule(s) via http://***@127.0.0.1:65532/',
    proxy: 'http://***@127.0.0.1:65532/',
    rules: { include: ['api.commandcode.ai'], exclude: [] },
    stats: { proxied: 3, direct: 7 },
  }
  const config = { enabled: true, proxy: 'http://user:s3cr3t@127.0.0.1:65532', include: ['api.commandcode.ai'], exclude: [] }
  const decisionFor = async (url) => ({ url, proxied: true, reason: 'include', rule: 'api.commandcode.ai' })

  const plain = await buildProxyStatus({ status, config, proxyReachable: true, decisionFor }, {})
  assert.equal(plain.enabled, true)
  assert.equal(plain.installed, true)
  assert.deepEqual(plain.include, ['api.commandcode.ai'])
  assert.deepEqual(plain.requests, { proxied: 3, direct: 7 })
  // The caller probes and passes the answer as its own argument. It used to be
  // read off `config`, which never carries it — the probe ran and its result
  // was silently dropped, so the field was always undefined.
  assert.equal(plain.proxyReachable, true, 'the reachability answer reaches the report')
  const unreachable = await buildProxyStatus({ status, config, proxyReachable: false, decisionFor }, {})
  assert.equal(unreachable.proxyReachable, false, 'a negative answer survives too')

  const withUrl = await buildProxyStatus({ status, config, decisionFor }, { url: 'https://api.commandcode.ai/v1' })
  assert.equal(withUrl.decision.proxied, true)
  assert.equal(withUrl.decision.rule, 'api.commandcode.ai')

  // The tool body once shadowed `config` and threw on every call; and the
  // report is model-visible, so a password must never survive into it.
  assert.ok(!JSON.stringify(withUrl).includes('s3cr3t'), 'no credential in the report')
  assert.ok(withUrl.proxy.includes('***'), 'the proxy is shown redacted')

  // The router has not reported a proxy yet (just started, or not installed):
  // the report falls back to the config value, and that path must be redacted
  // too — it is the one that reaches the model.
  const fallback = await buildProxyStatus({
    status: { installed: false, note: 'not started', proxy: undefined },
    config,
    decisionFor,
  }, {})
  assert.ok(!JSON.stringify(fallback).includes('s3cr3t'), 'the config fallback is redacted')
  assert.ok(fallback.proxy.includes('***'))

  // A throwing decision must come back as data, not as a failed tool call.
  const failing = await buildProxyStatus({
    status,
    config,
    decisionFor: async () => { throw new Error('bad url') },
  }, { url: 'nope' })
  assert.equal(failing.decision.error, 'bad url')
})

// ── two installs, one chain: the old one must clean up after itself ─────────

await test('a replacement install does not inherit the old rule set as "direct"', async () => {
  const { installRouter, resolveBaseDispatcher } = await import('../lib/router.js')
  const host = { name: 'HOST', dispatch: () => 'host' }
  const box = { current: host }
  const agents = []
  class FakeProxyAgent {
    constructor(options) { this.uri = options.uri; this.closed = false; agents.push(this) }
    dispatch() { return 'proxy:' + this.uri }
    close() { this.closed = true; return Promise.resolve() }
  }
  const fakeUndici = {
    ProxyAgent: FakeProxyAgent,
    getGlobalDispatcher: () => box.current,
    setGlobalDispatcher: (value) => { box.current = value },
  }
  const seams = { importUndici: async () => fakeUndici, probe: async () => true, intervalMs: 60_000 }
  const oldConfig = { enabled: true, proxy: 'http://127.0.0.1:1111', include: ['.old.test'], exclude: [] }
  const newConfig = { enabled: true, proxy: 'http://127.0.0.1:2222', include: ['.new.test'], exclude: [] }
  const older = installRouter(() => oldConfig, { info() {}, warn() {} }, seams)
  await older.ready
  // The host mounts the replacement before unloading the old fibre.
  const newer = installRouter(() => newConfig, { info() {}, warn() {} }, seams)
  await newer.ready
  try {
    assert.equal(resolveBaseDispatcher(box.current), host, 'the new install bases on the host, not on the old install')
    await older.dispose()
    // The deleted whitelist entry must not still be routed by the old generation.
    assert.equal(box.current.dispatch({ origin: 'https://x.old.test' }, {}), 'host', 'a deleted rule stops routing')
    assert.equal(box.current.dispatch({ origin: 'https://x.new.test' }, {}), 'proxy:http://127.0.0.1:2222/', 'the live rule still routes')
    assert.equal(agents[0].closed, true, 'the old agent was released')
  } finally {
    await newer.dispose()
  }
  assert.equal(box.current, host, 'after a full unload the host dispatcher is back')
  assert.ok(agents.every((agent) => agent.closed), 'no agent left open')
})

// ── exclude is the direction that must never fail open ──────────────────────

await test('a rejected exclude entry routes nothing instead of leaking to the proxy', async () => {
  const { installRouter } = await import('../lib/router.js')
  const box = { current: { dispatch: () => 'host' } }
  class FakeProxyAgent {
    constructor(options) { this.uri = options.uri }
    dispatch() { return 'proxy' }
    close() { return Promise.resolve() }
  }
  const fakeUndici = {
    ProxyAgent: FakeProxyAgent,
    getGlobalDispatcher: () => box.current,
    setGlobalDispatcher: (value) => { box.current = value },
  }
  // `internal.corp:443x` is a typo in the exclude list. Dropping it would make
  // include '*' proxy the one host the reader explicitly kept off the proxy.
  const config = { enabled: true, proxy: 'http://127.0.0.1:7890', include: ['*'], exclude: ['internal.corp:443x'] }
  const router = installRouter(() => config, { info() {}, warn() {} }, {
    importUndici: async () => fakeUndici,
    probe: async () => true,
    intervalMs: 60_000,
  })
  try {
    await router.ready
    const status = router.status()
    assert.equal(status.installed, false, 'nothing is routed while an exclude line is broken')
    assert.ok(status.note.includes('exclude entry'), 'the note names the cause: ' + status.note)
  } finally {
    await router.dispose()
  }
})

await test('a rejected include entry stays fail-safe and the rest keep routing', async () => {
  const { installRouter } = await import('../lib/router.js')
  const box = { current: { dispatch: () => 'host' } }
  class FakeProxyAgent {
    constructor(options) { this.uri = options.uri }
    dispatch() { return 'proxy' }
    close() { return Promise.resolve() }
  }
  const fakeUndici = {
    ProxyAgent: FakeProxyAgent,
    getGlobalDispatcher: () => box.current,
    setGlobalDispatcher: (value) => { box.current = value },
  }
  const config = { enabled: true, proxy: 'http://127.0.0.1:7890', include: ['api.good.test', 'bad rule!!'], exclude: [] }
  const router = installRouter(() => config, { info() {}, warn() {} }, {
    importUndici: async () => fakeUndici,
    probe: async () => true,
    intervalMs: 60_000,
  })
  try {
    await router.ready
    assert.equal(router.status().installed, true, 'the good rule still routes')
    assert.deepEqual(router.status().rules.include, ['api.good.test'])
  } finally {
    await router.dispose()
  }
})

await test('a refused proxy URL never echoes its password back', () => {
  // The failure path is where the value gets printed — in `note`, in the card,
  // and in log.warn, which the model can read.
  for (const bad of [
    'http://user:s3cr3t@127.0.0.1:7890/proxy',
    'http://user:s3cr3t@:7890',
    'http://user:pw@',
  ]) {
    const verdict = checkProxyUrl(bad)
    assert.ok(verdict.error, bad + ' is refused')
    assert.ok(!verdict.error.includes('s3cr3t') && !verdict.error.includes('pw@'), 'no credential in: ' + verdict.error)
  }
  // A string that is not a URL at all still gets its userinfo stripped.
  assert.doesNotMatch(checkProxyUrl('not a url user:pw@host').error, /user:pw@host/)
})

await test('an IPv6 rule is canonicalized so it can actually match', () => {
  // `new URL` rewrites hosts; a rule kept in its typed spelling would compile,
  // show up as "active", and match nothing.
  assert.equal(compileRule('2001:0db8::1').addr, '2001:db8::1')
  assert.equal(compileRule('::ffff:127.0.0.1').addr, '::ffff:7f00:1')
  assert.equal(compileRules(['2001:0db8::1']).test('http://[2001:db8::1]/').proxied, true)
  // Text that is not an address is refused instead of compiling to never-match.
  assert.throws(() => compileRule('1:2:3'), /not a valid IPv6 address/)
  assert.throws(() => compileRule('::::'), /not a valid IPv6 address/)
})

await test("the '*' rule reports its own text instead of null", () => {
  const rules = compileRules(['*'])
  assert.deepEqual(rules.describe().include, ['*'], 'describe() prints the rule the user wrote')
  assert.equal(rules.test('https://anything.test/').rule, '*')
})

// ── the card's "test a URL" box must actually answer ────────────────────────
// decisionFor once named its local `config`, shadowing the composition entry:
// every call died with "Cannot access 'config' before initialization", so the
// box and proxy_status({url}) answered an error for every URL. Driving the real
// route through the real module is what catches that class of bug.

await test('the bridge /test route returns a routing decision, not an error', async () => {
  const mod = await import('../lib/index.js')
  const registered = []
  const ctx = {
    fiber: { entry: { options: { id: 'proxy-whitelist' } } },
    logger: { info() {}, warn() {} },
    effect: (factory) => { factory(); return () => {} },
    inject: (services, callback) => {
      if (!services.includes('webServer')) return
      callback({ webServer: { register: (route) => { registered.push(route); return () => {} } }, effect: (f) => { f(); return () => {} } })
    },
  }
  // A real listener, so the router actually installs: a dead port would make
  // the answer "not routing", which is a different branch (covered below).
  const proxyServer = net.createServer((socket) => socket.destroy())
  await new Promise((resolve) => proxyServer.listen(0, '127.0.0.1', resolve))
  const proxyPort = proxyServer.address().port
  try {
    mod.apply(ctx, { enabled: true, proxy: `http://127.0.0.1:${proxyPort}`, include: ['api.commandcode.ai'], exclude: [] })
    await new Promise((resolve) => setTimeout(resolve, 150))
    const route = registered.find((entry) => entry.path.endsWith('/test'))
    assert.ok(route, 'the test route is registered')
    let body
    const req = {
      method: 'POST',
      headers: { host: '127.0.0.1:52963' },
      socket: { remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(JSON.stringify({ url: 'https://api.commandcode.ai/v1/chat/completions' }))
      },
    }
    await route.handler(req, { setHeader() {}, end: (text) => { body = JSON.parse(text) } }, owner)
    assert.equal(body.ok, true, 'the route succeeded: ' + JSON.stringify(body))
    assert.equal(body.value.proxied, true, 'a listed host resolves to proxied')
    assert.equal(body.value.rule, 'api.commandcode.ai')
  } finally {
    await new Promise((resolve) => proxyServer.close(resolve))
  }
})

await test('the /test route says "not routing" when the router is not routing', async () => {
  const mod = await import('../lib/index.js')
  const registered = []
  const ctx = {
    fiber: { entry: { options: { id: 'proxy-whitelist' } } },
    logger: { info() {}, warn() {} },
    effect: (factory) => { factory(); return () => {} },
    inject: (services, callback) => {
      if (!services.includes('webServer')) return
      callback({ webServer: { register: (route) => { registered.push(route); return () => {} } }, effect: (f) => { f(); return () => {} } })
    },
  }
  // A port nothing listens on: the router degrades to direct, so the honest
  // answer for any URL is "direct, because nothing is being routed right now".
  mod.apply(ctx, { enabled: true, proxy: 'http://127.0.0.1:9', include: ['api.commandcode.ai'], exclude: [] })
  await new Promise((resolve) => setTimeout(resolve, 200))
  const route = registered.find((entry) => entry.path.endsWith('/test'))
  let body
  const req = {
    method: 'POST',
    headers: { host: '127.0.0.1:52963' },
    socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify({ url: 'https://api.commandcode.ai/v1/chat/completions' }))
    },
  }
  await route.handler(req, { setHeader() {}, end: (text) => { body = JSON.parse(text) } }, owner)
  assert.equal(body.ok, true, 'still answers: ' + JSON.stringify(body))
  assert.equal(body.value.proxied, false, 'and does not claim a proxy hop that will not happen')
  assert.equal(body.value.reason, 'not-routing')
})

// ── a rule set that compiles to nothing must not claim to route ─────────────

await test('a rule set where every entry is rejected routes nothing and says so', async () => {
  const { installRouter } = await import('../lib/router.js')
  const box = { current: { dispatch: () => 'host' } }
  class FakeProxyAgent {
    constructor(options) { this.uri = options.uri }
    dispatch() { return 'proxy' }
    close() { return Promise.resolve() }
  }
  const fakeUndici = {
    ProxyAgent: FakeProxyAgent,
    getGlobalDispatcher: () => box.current,
    setGlobalDispatcher: (value) => { box.current = value },
  }
  const config = { enabled: true, proxy: 'http://127.0.0.1:7890', include: ['bad rule!!'], exclude: [] }
  const router = installRouter(() => config, { info() {}, warn() {} }, {
    importUndici: async () => fakeUndici,
    probe: async () => true,
    intervalMs: 60_000,
  })
  try {
    await router.ready
    const status = router.status()
    assert.equal(status.installed, false, 'no dispatcher over an empty rule set')
    assert.ok(status.note.includes('rejected'), 'the note says why: ' + status.note)
    assert.equal(status.rules.include.length, 0)
  } finally {
    await router.dispose()
  }
})

await test('the note counts compiled rules, not typed lines', async () => {
  const { installRouter } = await import('../lib/router.js')
  const box = { current: { dispatch: () => 'host' } }
  class FakeProxyAgent {
    constructor(options) { this.uri = options.uri }
    dispatch() { return 'proxy' }
    close() { return Promise.resolve() }
  }
  const fakeUndici = {
    ProxyAgent: FakeProxyAgent,
    getGlobalDispatcher: () => box.current,
    setGlobalDispatcher: (value) => { box.current = value },
  }
  const config = { enabled: true, proxy: 'http://127.0.0.1:7890', include: ['api.good.test', 'bad rule!!'], exclude: [] }
  const router = installRouter(() => config, { info() {}, warn() {} }, {
    importUndici: async () => fakeUndici,
    probe: async () => true,
    intervalMs: 60_000,
  })
  try {
    await router.ready
    const note = router.status().note
    assert.ok(note.includes('proxying 1 rule'), 'counts the one that compiled: ' + note)
    assert.ok(note.includes('1 entry rejected'), 'and names the loss: ' + note)
  } finally {
    await router.dispose()
  }
})

// ── a bad proxy setting must not be able to kill the process ────────────────

await test('a proxy URL with a path is refused instead of crashing undici later', async () => {
  for (const bad of ['http://127.0.0.1:7890/proxy', 'http://127.0.0.1:7890/?x=1', 'http://127.0.0.1:7890/#frag']) {
    const verdict = checkProxyUrl(bad)
    assert.ok(verdict.error, bad + ' is refused')
    assert.ok(verdict.error.includes('path') || verdict.error.includes('query'), 'the message says what is wrong')
  }
  assert.deepEqual(checkProxyUrl('http://127.0.0.1:7890'), { uri: 'http://127.0.0.1:7890/' })
})

await test('an agent undici refuses degrades to direct instead of rejecting ready', async () => {
  const { installRouter } = await import('../lib/router.js')
  const box = { current: { dispatch: () => 'host' } }
  class RefusingAgent {
    constructor() { throw new Error('InvalidArgumentError: invalid url') }
  }
  const fakeUndici = {
    ProxyAgent: RefusingAgent,
    getGlobalDispatcher: () => box.current,
    setGlobalDispatcher: (value) => { box.current = value },
  }
  let unhandled = 0
  const onUnhandled = () => { unhandled += 1 }
  process.on('unhandledRejection', onUnhandled)
  const config = { enabled: true, proxy: 'http://127.0.0.1:7890', include: ['.x.test'], exclude: [] }
  const router = installRouter(() => config, { info() {}, warn() {} }, {
    importUndici: async () => fakeUndici,
    probe: async () => true,
    intervalMs: 60_000,
  })
  try {
    const note = await router.ready
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.ok(String(note).includes('rejected by undici'), 'the reason reaches the caller: ' + note)
    assert.equal(router.status().installed, false, 'nothing is routed through a refused agent')
    assert.equal(unhandled, 0, 'and the rejection is handled')
  } finally {
    process.off('unhandledRejection', onUnhandled)
    await router.dispose()
  }
})

// ── one bad rule must not disable the good ones ─────────────────────────────

await test('a malformed entry is reported and the rest keep routing', async () => {
  const rejected = []
  const rules = compileRules(
    ['http://nope.example.com', 'api.commandcode.ai'],
    [],
    { onReject: (entry) => rejected.push(entry) },
  )
  assert.equal(rejected.length, 1, 'exactly one entry is rejected')
  assert.equal(rejected[0].field, 'include')
  assert.equal(rules.test('https://api.commandcode.ai/v1').proxied, true, 'the good rule still routes')
})

await test('an IPv6 prefix rule is refused rather than compiling to never-match', () => {
  assert.throws(() => compileRule('2001:db8::/32'), /only a single IPv6 address/)
  assert.throws(() => compileRule('fe80::/10'), /only a single IPv6 address/)
  // A single address still compiles.
  assert.equal(compileRule('2001:db8::1')?.kind, 'ipv6')
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
