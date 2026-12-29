import assert from 'node:assert/strict'
import { once } from 'node:events'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { credentials, hasOpenSSL } from './cert.mjs'
import { findMihomo } from '../lib/core.js'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { boot, evaluatePluginCompatibility, getDshRuntimeVersion, initProfile, readProfilePatches } from '@deepseek-ai/dsh-app-boot'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import Editor from '@deepseek-ai/dsh-config-editor'
import { createRouteDispatcher } from '@deepseek-ai/dsh-http-proxy'
import Llm from '@deepseek-ai/dsh-llm'
import Settings from '@deepseek-ai/dsh-settings'
import Tools from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import { getGlobalDispatcher, setGlobalDispatcher } from 'undici'
import { parse } from 'yaml'
import manifest from '../package.json' with { type: 'json' }
import { BRIDGE_PREFIX } from '../lib/bridge.js'
import * as plugin from '../lib/index.js'

const [row] = parse(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8'))[0].insert
const host = '127.0.0.1'
const owner = { principal: { kind: 'owner' } }
const guest = { principal: { kind: 'guest' } }

test('DSH rc.2 accepts the packaged manifest and loader row', () => {
  assert.equal(getDshRuntimeVersion(), '0.4.0-rc.2')
  assert.equal(evaluatePluginCompatibility(manifest), undefined)
  assert.equal(row.name, manifest.name)
  assert.equal(row.id, plugin.name)
})

async function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-proxy-')))
  const dir = join(home, 'profiles', 'test')
  const originalHome = process.env.DSH_HOME
  const originalDispatcher = getGlobalDispatcher()
  const base = await createRouteDispatcher(new Map())
  const routes = new Map()
  const proxy = createServer()
  const tunnels = []
  proxy.on('connect', (req, socket) => {
    tunnels.push(req.url)
    socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n')
  })
  const api = createServer((req, res) => {
    const route = routes.get(req.url)
    if (!route) return res.writeHead(404).end()
    route.handler(req, res, req.headers['x-test-owner'] ? owner : guest)
  })
  let ctx
  t.after(async () => {
    api.close()
    proxy.close()
    try {
      await ctx?.fiber.dispose()
      assert.equal(getGlobalDispatcher(), base)
    } finally {
      setGlobalDispatcher(originalDispatcher)
      await base.close()
      if (originalHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = originalHome
      rmSync(home, { recursive: true, force: true })
    }
  })
  setGlobalDispatcher(base)
  process.env.DSH_HOME = home
  for (const s of [api, proxy]) {
    s.listen(0, host)
    await once(s, 'listening')
  }
  const config = { proxy: 'http://user:fixture-password@' + host + ':' + proxy.address().port, include: ['.sample.test'] }
  initProfile(dir, ['test-bundle'])
  const bundle = join(dir, 'node_modules', 'test-bundle')
  mkdirSync(bundle, { recursive: true })
  const profile = {
    name: 'test', startedBundles: ['test-bundle'], dir, patchPath: join(dir, 'cordis.patch.yml'),
    installAnchor: join(home, 'package.json'), cwd: home, home, overlayPaths: [],
  }
  writeFileSync(profile.installAnchor, '{"name":"proxy-test"}')
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({
    name: 'test-bundle', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } },
  }))
  const services = { editor: Editor, settings: Settings, llm: Llm, connection: Connection, tools: Tools }
  const provider = {
    Config: Schema.object({ baseURL: Schema.string(), displayName: Schema.string() }).volatile(),
    apply() {},
  }
  writeFileSync(join(bundle, 'cordis.patch.yml'), JSON.stringify([{ insert: [
    ...Object.keys(services).map(id => ({ id, name: 'cordis:' + id })),
    { id: 'custom', name: 'cordis:provider', config: { baseURL: 'https://api.sample.test/v1?token=fixture-key', displayName: 'Custom' } },
    { id: row.id, name: 'cordis:proxy', config },
  ] }]))
  async function start() {
    ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), root => {
      root.provide('profileContext', profile)
      root.provide('appReady', { onReady(fn) { fn(); return () => {} } })
      root.provide('systemPrompt', { tools() { return () => {} } })
      root.provide('webServer', {
        register(route) {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      })
      Object.assign(root.loader.builtins, services, { proxy: plugin, provider })
    })
    await ctx.fiber.await()
    ctx.llm.registerConfigurableProviders([{ provider: 'local', displayName: 'Local', settingsNs: 'custom', settingsPath: [] }])
  }
  await start()
  const endpoint = 'http://' + host + ':' + api.address().port + BRIDGE_PREFIX
  async function call(suffix, body = {}, peer = owner) {
    const response = await fetch(endpoint + suffix, {
      method: 'POST', headers: peer === owner ? { 'x-test-owner': '1' } : {},
      body: JSON.stringify(body), signal: AbortSignal.timeout(3000),
    })
    return response.json()
  }
  return {
    get ctx() { return ctx }, call, config, base, tunnels,
    shared: (suffix, peer, body = '{}') => ctx.connection.createSharedFetchHandler('/api').fetch(
      new Request(endpoint + suffix, { method: 'POST', body }), peer),
    form: (redactSecrets = true) => ctx.settings.describe({ redactSecrets }).find(d => d.ns === row.id),
    restart: async () => { await ctx.fiber.dispose(); await start() },
  }
}

test('owner bridge and proxy_status use the live rc.2 router without exposing secrets', async t => {
  const f = await fixture(t)
  assert.equal((await f.call('/describe', {}, guest)).code, 'owner-only')
  assert.equal((await f.shared('/describe', guest)).status, 403)
  assert.equal((await f.shared('/describe', owner, 'null')).status, 400)
  const info = (await f.call('/reload')).value
  assert.equal(info.status.installed, true)
  assert.equal(info.status.reachable, true)
  assert.doesNotMatch(JSON.stringify(info), /fixture-password/)
  const status = await (await f.shared('/describe', owner)).json()
  assert.equal(status.value.version, manifest.version)
  assert.doesNotMatch(JSON.stringify(status), /fixture-password/)
  const url = 'https://api.sample.test/v1'
  const decision = await (await f.shared('/test', owner, JSON.stringify({ url }))).json()
  assert.equal(decision.value.proxied, true)
  const channels = (await f.call('/channels')).value.channels
  assert.deepEqual(channels.map(c => [c.label, c.host]), [['Custom', 'api.sample.test']])
  assert.doesNotMatch(JSON.stringify(channels), /fixture-key/)
  const tool = f.ctx.tools.getRegistration('proxy_status')
  assert.ok(tool)
  const report = await tool.execute({ url })
  assert.deepEqual(report.decision, decision.value)
  assert.doesNotMatch(JSON.stringify(report), /fixture-password/)
  assert.equal((await tool.execute({})).installed, true)
})

test('live edits restore DSH routing, reject stale updates and persist on restart', async t => {
  const f = await fixture(t)
  const form = f.form()
  assert.equal(form.autoGenerate, false)
  assert.equal(form.applies, 'live')
  assert.doesNotMatch(JSON.stringify(form), /fixture-password/)
  assert.equal((await f.call('/reload')).value.status.installed, true)
  await f.ctx.settings.mutate(row.id, [
    { op: 'set', path: ['include'], value: ['new.test'] },
    { op: 'set', path: ['exclude'], value: ['internal.new.test'] },
  ], form.revision)
  await assert.rejects(f.ctx.settings.update(row.id, { enabled: false }, form.revision), /revision/)
  assert.equal(f.form(false).value.proxy, f.config.proxy)
  assert.equal((await f.call('/test', { url: 'https://api.sample.test' })).value.proxied, false)
  assert.equal((await f.call('/test', { url: 'https://new.test' })).value.proxied, true)
  await f.ctx.settings.update(row.id, { enabled: false })
  for (let i = 0; i < 20 && getGlobalDispatcher() !== f.base; i++) await delay(15)
  assert.equal(getGlobalDispatcher(), f.base)
  await f.restart()
  assert.equal(f.form(false).value.enabled, false)
  assert.deepEqual(f.form(false).value.include, ['new.test'])
  assert.equal(f.form(false).value.proxy, f.config.proxy)
  assert.equal((await f.call('/describe')).value.status.installed, false)
})

test('only an owner can start a manual check against a saved model origin on either carrier', async t => {
  const f = await fixture(t)
  const payload = { origin: 'https://api.sample.test' }
  assert.equal((await f.call('/probe', payload, guest)).code, 'owner-only')
  assert.equal((await f.shared('/probe', guest, JSON.stringify(payload))).status, 403)
  assert.equal((await f.call('/probe', { origin: 'https://other.sample.test' })).code, 'unknown-channel')
  await f.call('/test', { url: payload.origin + '/v1' })
  const channels = (await f.call('/channels')).value.channels
  assert.deepEqual(channels[0].origins, [payload.origin])
  assert.deepEqual(f.tunnels, [])
  const first = (await f.call('/probe', payload)).value
  assert.equal(first.outcome, 'proxy-auth')
  const second = await (await f.shared('/probe', owner, JSON.stringify(payload))).json()
  assert.equal(second.value.tunnelStatus, 407)
  assert.doesNotMatch(JSON.stringify([first, second]), /fixture-password|fixture-key/)
  assert.deepEqual(f.tunnels, ['api.sample.test:443', 'api.sample.test:443'])
  const status = (await f.call('/describe')).value.status
  assert.equal(status.installed, true)
  assert.equal(status.requests.proxied, 0)
})

test('owner imports a masked profile, uses saved credentials, changes groups and persists a DSH-only route', async t => {
  const f = await fixture(t)
  const port = new URL(f.config.proxy).port
  const yaml = [
    'mode: rule', 'mixed-port: 7890', 'proxies:',
    '  - { name: 节点甲, type: http, server: 127.0.0.1, port: ' + port + ', username: hello, password: named-secret }',
    'proxy-groups:', '  - { name: 模型, type: select, proxies: [节点甲, DIRECT] }',
    'rules:', '  - DOMAIN-SUFFIX,sample.test,模型', '  - MATCH,REJECT',
  ].join('\n')
  const revision = f.form().revision
  const preview = { action: 'preview', yaml }
  assert.equal((await f.call('/policy', preview, guest)).code, 'owner-only')
  assert.equal((await f.shared('/policy', guest, JSON.stringify(preview))).status, 403)
  const response = await (await f.shared('/policy', owner, JSON.stringify(preview))).json()
  assert.equal(response.ok, true, JSON.stringify(response))
  assert.equal(response.value.ignored, 1)
  assert.equal(f.form().revision, revision)
  const draft = response.value.policy
  assert.equal(draft.nodes[0].authenticated, true)
  draft.nodes[0].source = draft.nodes[0].name
  const save = { action: 'save', yaml, policy: draft, revision }
  const saved = await f.call('/policy', save)
  assert.equal(saved.ok, true, JSON.stringify(saved))
  const url = 'https://api.sample.test'
  const desc = await f.call('/describe')
  const tool = await f.ctx.tools.getRegistration('proxy_status').execute({ url })
  assert.doesNotMatch(JSON.stringify([response, saved, f.form(), desc, tool]), /named-secret|fixture-password|fixture-key/)
  assert.equal(f.form(false).value.nodes[0].url, 'http://hello:named-secret@127.0.0.1:' + port + '/')
  assert.equal(tool.decision.node, '节点甲')
  assert.equal((await f.call('/node', { name: '节点甲' }, guest)).code, 'owner-only')
  assert.equal((await f.shared('/node', guest, '{}')).status, 403)
  assert.equal((await f.call('/node', { name: 'missing', url: f.config.proxy })).code, 'unknown-node')
  const latency = await f.call('/node', { name: '节点甲' })
  assert.equal(latency.value.reachable, true)
  assert.ok(latency.value.elapsedMs >= 1)
  assert.doesNotMatch(JSON.stringify(latency), /secret|password|127.0.0.1/)
  assert.equal((await f.call('/describe')).value.status.requests.proxied, 0)
  assert.equal((await f.call('/test', { url })).value.target, '模型')
  const check = (await f.call('/probe', { origin: url })).value
  assert.equal(check.node, '节点甲')
  assert.equal(check.tunnelStatus, 407)
  assert.equal((await f.call('/policy', save)).code, 'revision')
  draft.groups[0].selected = 'DIRECT'
  const changed = await f.call('/policy', { action: 'save', revision: f.form().revision, policy: draft })
  assert.equal(changed.ok, true)
  assert.equal((await f.call('/test', { url })).value.node, 'DIRECT')
  assert.equal((await f.call('/probe', { origin: url })).code, 'not-selected')
  assert.deepEqual(f.tunnels, ['api.sample.test:443'])
  await f.restart()
  await f.call('/reload')
  assert.equal(f.form(false).value.nodes[0].url, 'http://hello:named-secret@127.0.0.1:' + port + '/')
  assert.equal((await f.call('/test', { url })).value.node, 'DIRECT')
  assert.equal((await f.call('/test', { url: 'https://example.test' })).value.node, 'REJECT')
  assert.equal((await f.call('/test', { url: 'http://localhost' })).value.node, 'DIRECT')
  const prior = f.form().revision
  draft.rules = ['MATCH,missing']
  const failed = await f.call('/policy', { action: 'save', revision: prior, policy: draft })
  assert.equal(failed.code, 'rule-target')
  assert.equal(f.form().revision, prior)
  assert.equal((await f.call('/test', { url })).value.node, 'DIRECT')
})

test('owner HTTPS subscription imports three protocols, persists privately and refreshes after restart',
  { skip: !hasOpenSSL || !findMihomo() }, async t => {
  const f = await fixture(t)
  const { certificate: cert, 'private-key': key } = credentials()
  const uuid = '43115adc-2387-49ea-bc70-b85a2625a45d'
  const b64 = value => Buffer.from(value).toString('base64')
  const lines = [
    'ss://' + b64('aes-256-gcm:ss-fixture') + '@ss.invalid:12345#SS',
    'vmess://' + b64(JSON.stringify({ ps: 'VM', add: 'vm.invalid', port: '443', id: uuid, net: 'tcp' })),
    'trojan://tr-fixture@tr.invalid:443?sni=tr.invalid#TR', 'unsupported://skip',
  ]
  let count = 0
  let refuse = false
  const tls = https.createServer({ cert, key }, (req, res) => {
    count++
    assert.equal(req.url, '/plan?token=only-in-profile')
    assert.equal(req.headers.authorization, undefined)
    if (refuse) res.writeHead(403).end('private failure')
    else res.end(b64(lines.join('\n')))
  })
  tls.listen(0, host)
  await once(tls, 'listening')
  // Use a local TLS server for the public test name. Production DNS checks are tested separately.
  const original = https.get
  const link = 'https://proxy.invalid:' + tls.address().port + '/plan?token=only-in-profile'
  https.get = (url, opts, cb) => {
    assert.equal(url.href, link)
    return original(url, { ...opts, ca: cert, autoSelectFamily: false,
      lookup: (_host, _options, callback) => callback(null, host, 4) }, cb)
  }
  syncBuiltinESMExports()
  t.after(() => { https.get = original; syncBuiltinESMExports(); tls.close() })
  const revision = f.form().revision
  const sub = { revision, link, action: 'subscribe' }
  assert.equal((await f.call('/policy', sub, guest)).code, 'owner-only')
  assert.equal((await f.shared('/policy', guest, JSON.stringify(sub))).status, 403)
  assert.equal(count, 0)
  const preview = await f.call('/policy', sub)
  assert.equal(preview.ok, true, JSON.stringify(preview))
  assert.equal(f.form().revision, revision)
  assert.equal(preview.value.imported, 3)
  assert.equal(preview.value.skipped, 1)
  const { policy, ticket } = preview.value
  assert.equal(policy.mode, 'whitelist', 'existing nonempty whitelist remains active until the owner switches modes')
  policy.mode = 'rule'
  for (const node of policy.nodes) node.source = node.name
  policy.bindings = [{ origin: 'https://api.sample.test', target: 'VM' }]
  const saved = await f.call('/policy', { action: 'save', revision, ticket, policy })
  assert.equal(saved.ok, true, JSON.stringify(saved))
  assert.equal(f.form(false).value.subscription, link)
  assert.equal(count, 1)
  await f.restart()
  await f.call('/reload')
  const describe = await f.call('/describe')
  assert.equal(describe.value.config.subscribed, true)
  const status = await f.ctx.tools.getRegistration('proxy_status').execute({ url: 'https://api.sample.test/v1' })
  assert.equal(status.decision.node, 'VM')
  assert.deepEqual(f.form(false).value.nodes.map(n => n.subscriptionName), ['SS','VM','TR'])
  const refresh = { action: 'subscribe', revision: f.form().revision }
  const next = await (await f.shared('/policy', owner, JSON.stringify(refresh))).json()
  assert.equal(next.ok, true)
  assert.equal(next.value.policy.bindings[0].target, 'VM')
  assert.equal(count, 2)
  refuse = true
  const error = await f.call('/policy', refresh)
  assert.equal(error.code, 'subscription-http')
  assert.equal(f.form().revision, refresh.revision)
  assert.equal((await f.call('/test', { url: 'https://api.sample.test' })).value.node, 'VM')
  const publicData = JSON.stringify([preview, saved, describe, status, next, f.form(), error])
  for (const secret of ['only-in-profile', 'private failure', uuid, 'ss-fixture', 'tr-fixture', b64('aes-256-gcm:ss-fixture')]) {
    assert.equal(publicData.includes(secret), false)
  }
})
