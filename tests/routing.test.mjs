import assert from 'node:assert/strict'
import test from 'node:test'
import { compileRule, compileRules } from '../lib/rules.js'
import { checkProxyUrl, installRouter, redactProxyUri } from '../lib/router.js'
import { readChannels } from '../lib/bridge.js'
import { buildProxyStatus } from '../lib/status.js'

function setup(t, probe = async () => true) {
  const base = { dispatch: () => 'base' }
  const slot = { current: base }
  const closed = []
  const undici = {
    getGlobalDispatcher: () => slot.current,
    setGlobalDispatcher: value => { slot.current = value },
    ProxyAgent: class {
      constructor({ uri }) { this.uri = uri }
      dispatch() { return this.uri }
      async close() { closed.push(this.uri) }
    },
  }
  const config = { include: ['one.test'], proxy: 'http://localhost:1111' }
  function install() {
    const router = installRouter(() => config, {}, { importUndici: async () => undici, probe })
    t.after(() => router.dispose())
    return router
  }
  return { slot, config, base, closed, install }
}

test('reject malformed wildcard, address and CIDR rules, including an accidental /0', () => {
  for (const rule of ['10.0.0.0/', '10.0.0.0/1e1', '*.bad host', '.bad..host', '..invalid', '::1/128/0', '999.1.1.1']) {
    assert.throws(() => compileRule(rule), TypeError, rule)
  }
  assert.equal(compileRules(['10.0.0.0/0']).test('https://192.0.2.1').proxied, true)
  assert.equal(compileRules(['.Sample.Test.']).test('https://api.sample.test').proxied, true)
})

test('invalid proxy and URL diagnostics do not reveal credentials, query or fragment', () => {
  for (const bad of ['http://user:secret@host/path-secret?key=secret#secret', 'user:secret@host', 'http://host:0', 'host?key=secret', 'http://host?']) {
    assert.ok(checkProxyUrl(bad).error)
    assert.doesNotMatch(checkProxyUrl(bad).error + redactProxyUri(bad), /secret/)
  }
})

test('the unmounted status fallback never echoes a link pasted into a whitelist', async () => {
  const report = await buildProxyStatus({ config: {
    enabled: false, include: ['model.test', 'https://sub.invalid/?key=secret'],
    exclude: ['ss://secret@proxy.invalid:9000'], proxy: 'secret:value',
  } })
  assert.deepEqual(report.include, ['model.test'])
  assert.deepEqual(report.exclude, [])
  assert.doesNotMatch(JSON.stringify(report), /secret/)
})

test('a changed proxy never sends a newly selected channel to the previous endpoint', async t => {
  let resolve
  const { slot, config, base, closed, install } = setup(t, uri => uri.includes('2222')
    ? new Promise(done => { resolve = done }) : Promise.resolve(true))
  const router = install()
  await router.ready
  config.proxy = 'http://localhost:2222'
  config.include = ['two.test']
  const pending = router.reload()
  assert.equal(slot.current, base)
  resolve(false)
  await pending
  assert.equal(router.status().installed, false)
  assert.equal(router.status().reachable, false)
  assert.deepEqual(closed, ['http://localhost:1111/'])
})

test('reacquiring routing preserves the latest DSH dispatcher on bypass and unload', async t => {
  const { slot, install } = setup(t)
  const router = install()
  await router.ready
  const replacement = { dispatch: () => 'new base' }
  slot.current = replacement
  await router.reload()
  assert.equal(slot.current.dispatch({ origin: 'https://other.test' }), 'new base')
  await router.dispose()
  assert.equal(slot.current, replacement)
})

test('a disabled replacement takes obsolete routes out of service immediately', async t => {
  const { slot, config, base, install } = setup(t)
  const first = install()
  await first.ready
  config.enabled = false
  const second = install()
  await second.ready
  assert.equal(slot.current, base)
  assert.equal(first.status().installed, false)
})

test('configured hosts merge across rc.2 providers without returning keys or endpoint secrets', () => {
  const settings = { describe({ redactSecrets }) {
    assert.equal(redactSecrets, true)
    return [
      { ns: 'llm-pi-ai', value: { providers: {
        one: { baseURL: 'https://user:secret@api.example.test/?key=secret', models: ['chat'] },
        two: { models: ['other'] }, broken: { baseURL: 123 }, local: { baseURL: 'http://127.0.0.1:9001' },
      } } },
      { ns: 'custom', value: { baseURL: 'https://api.example.test/v2', models: ['third'] } },
      { ns: 'qq-groupmate', value: { apiProviders: [
        { id: 'qq', baseUrl: 'https://qq.example.test/v1?token=secret', apiKey: 'secret' },
      ] } },
    ]
  } }
  const llm = { listConfigurableProviders: () => [
    { provider: 'two', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'two'], defaultBaseURL: 'https://api.example.test/' },
    { provider: 'unused', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'unused'], defaultBaseURL: 'https://missing.test' },
    { provider: 'three', settingsNs: 'custom', settingsPath: [] },
  ] }
  const channels = readChannels(settings, llm)
  assert.deepEqual(channels.map(c => [c.host, c.models]), [['api.example.test', 3], ['qq.example.test', 0]])
  assert.doesNotMatch(JSON.stringify(channels), /secret|missing\.test/)
})
