import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { JSDOM, VirtualConsole } from 'jsdom'
import React, { act } from 'react'
import manifest from '../package.json' with { type: 'json' }

test('the rc.2 card renders real controls and saves all changes at one revision', async t => {
  const errors = []
  const consoleEvents = new VirtualConsole()
  consoleEvents.on('jsdomError', error => errors.push(error.message))
  const dom = new JSDOM('<!doctype html><main></main>', { url: 'http://localhost', virtualConsole: consoleEvents })
  globalThis.window = dom.window
  globalThis.document = window.document
  globalThis.Element = window.Element
  globalThis.HTMLElement = window.HTMLElement
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const originalFetch = globalThis.fetch
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  const disposers = []
  t.after(async () => {
    await act(async () => root.unmount())
    for (const dispose of disposers.reverse()) dispose?.()
    dom.window.close()
    globalThis.fetch = originalFetch
    for (const key of ['window', 'document', 'Element', 'HTMLElement', 'IS_REACT_ACT_ENVIRONMENT']) delete globalThis[key]
    assert.deepEqual(errors, [])
  })
  const require = createRequire(import.meta.url)
  const factories = new Map()
  const modules = new Map()
  window.__ModuleLoader__ = {
    load({ id, chunk, factory }) { factories.set(chunk ? './' + chunk : id, factory) },
  }
  await import('@deepseek-ai/dsh-client-ui-primitives/client')
  await import('@deepseek-ai/dsh-client-locale/client')
  await import('../lib/client.js')
  function load(spec) {
    const id = spec.replace(/\/client$/, '')
    if (!factories.has(id)) return require(spec)
    if (!modules.has(id)) modules.set(id, factories.get(id)(load))
    return modules.get(id)
  }
  const { LocaleRuntime } = load('@deepseek-ai/dsh-client-locale')
  const locale = new LocaleRuntime({ emit() {} }, undefined, { languages: ['zh'], preference: 'zh' })
  const client = load(manifest.name)
  const writes = []
  const handlers = new Set()
  const snapshot = {
    status: 'ready', writable: true, revision: 3, user: { include: ['old.test'] },
    value: { enabled: true, proxy: '', include: ['old.test'], exclude: [] },
  }
  let accept = true
  const form = {
    getSnapshot: () => snapshot,
    subscribe(fn) { handlers.add(fn); return () => handlers.delete(fn) },
    async mutate(ops, revision) {
      writes.push({ ops, revision })
      if (!accept || revision !== snapshot.revision) return false
      for (const op of ops) {
        const key = op.path[0]
        if (key !== 'proxy') snapshot.value[key] = op.value
      }
      snapshot.revision++
      for (const notify of handlers) notify()
      return true
    },
  }
  const status = { installed: true, reachable: true, proxy: 'http://***@127.0.0.1:7890/', proxyIsLocal: true }
  const probes = []
  let nextCheck = { outcome: 'response', proxyConnected: true, tunnelStatus: 200, upstreamStatus: 401, elapsedMs: 27 }
  globalThis.fetch = async (path, init) => {
    if (path.endsWith('/probe')) {
      probes.push({ body: JSON.parse(init.body), signal: init.signal })
      if (!nextCheck) return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
      return Response.json({ ok: true, value: nextCheck })
    }
    return Response.json({ ok: true, value: path.endsWith('/channels')
      ? { channels: [{ key: 'new', host: 'new.test', label: 'Sample', models: 2, origins: ['https://new.test'] }] }
      : { status, entryId: 'proxy-whitelist', version: manifest.version } })
  }
  let page, section
  client.apply({
    locale,
    effect(fn) { disposers.push(fn()) },
    configForms: { get() { return form } },
    slots: {
      inject(name, cb) { cb() },
      register(spec, component) {
        if (spec.name === 'settings.section') section = { spec, component }
        if (spec.name === 'plugins.bundle.config' && spec.key === manifest.name) page = { spec, component }
      },
    },
  })
  const props = page.spec.inject()
  await act(async () => root.render(React.createElement(page.component, { ...props, view: 'page', t: locale.bind('proxy-whitelist') })))
  assert.match(document.body.textContent, /代理端口可连接/)
  assert.match(document.body.textContent, /2 个模型/)
  const input = document.querySelector('#pw-proxy')
  assert.equal(input.type, 'password')
  const edit = value => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  const button = name => [...document.querySelectorAll('button')].find(b => b.textContent === name)
  await act(async () => {
    document.querySelector('input.pw-channelBox').click()
    edit('socks5://localhost:9000')
  })
  await act(async () => button('保存').click())
  assert.equal(writes.length, 0)
  await act(async () => edit('http://user:fixture-password@localhost:9000'))
  assert.doesNotMatch(document.body.textContent, /fixture-password/)
  await act(async () => button('保存').click())
  assert.equal(input.value, '')
  assert.equal(writes.length, 1)
  assert.equal(writes[0].revision, 3)
  assert.equal(probes.length, 0)
  const picker = document.querySelector('select[aria-label="选择模型地址"]')
  await act(async () => {
    picker.value = 'https://new.test'
    picker.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  assert.equal(probes.length, 0)
  await act(async () => button('检测上游').click())
  assert.deepEqual(probes[0].body, { origin: 'https://new.test' })
  assert.match(document.body.textContent, /代理已连接.*上游已响应 HTTP 401.*27 ms/)
  assert.match(document.body.textContent, /未发送模型密钥/)
  nextCheck = { outcome: 'proxy-auth', proxyConnected: true, tunnelStatus: 407, elapsedMs: 3 }
  await act(async () => button('检测上游').click())
  assert.match(document.body.textContent, /代理认证失败.*407/)
  assert.doesNotMatch(document.body.textContent, /上游已响应/)
  nextCheck = null
  await act(async () => button('检测上游').click())
  await act(async () => button('取消检测').click())
  assert.equal(probes[2].signal.aborted, true)
  assert.ok(button('检测上游'))
  assert.deepEqual(writes[0].ops, [
    { op: 'set', path: ['proxy'], value: 'http://user:fixture-password@localhost:9000' },
    { op: 'set', path: ['include'], value: ['old.test', 'new.test'] },
  ])
  await act(async () => props.actions.edit('include', ''))
  assert.equal(button('检测上游').disabled, true)
  await act(async () => button('保存').click())
  assert.deepEqual(writes[1].ops, [{ op: 'set', path: ['include'], value: [] }])
  accept = false
  await act(async () => props.actions.edit('exclude', 'private.test'))
  await act(async () => button('保存').click())
  assert.equal(props.store.getSnapshot().dirty, true)
  assert.match(document.body.textContent, /拒绝/)
  snapshot.revision++
  await act(async () => { for (const notify of handlers) notify() })
  await act(async () => button('保存').click())
  assert.equal(writes.length, 3)
  assert.match(document.body.textContent, /别处修改/)
  await act(async () => button('放弃修改').click())
  assert.equal(props.store.getSnapshot().error, null)
  await t.test('DSH proxy settings use masked preview, atomic saves and channel overrides without resending saved passwords', async () => {
    assert.equal(section.spec.label(), 'DSH 代理')
    await act(async () => root.render(React.createElement(section.component, { ...section.spec.inject() })))
    const yaml = [
      'proxies:',
      '  - {name: A, type: http, server: localhost, port: 8900, username: user, password: proxy-secret}',
      '  - {name: B, type: socks5, server: localhost, port: 1080}',
      'proxy-groups:', '  - {name: 模型, type: select, proxies: [A, B]}',
      'rules:', '  - DOMAIN,new.test,模型', '  - MATCH,DIRECT',
    ].join('\n')
    const { createPolicyEditor, publicPolicy } = await import('../lib/profile.js')
    const row = 'proxy-whitelist'
    const saved = []
    const requests = []
    const host = { ...snapshot.value, proxy: 'http://localhost:7890' }
    const settings = {
      describe() { return [{ ns: row, revision: snapshot.revision }] },
      async mutate(id, ops, revision) {
        assert.equal(id, row)
        assert.equal(revision, snapshot.revision)
        saved.push(ops)
        for (const op of ops) host[op.path[0]] = op.value
        snapshot.revision++
        Object.assign(snapshot.value, publicPolicy(host), { nodes: host.nodes.map(n => ({ name: n.name })) })
        for (const notify of handlers) notify()
      },
    }
    let subFetches = 0
    const editor = createPolicyEditor(() => settings, row, () => host, {
      getSubscription: () => host.subscription,
      download: async link => {
        assert.equal(link, 'https://example.invalid/sub?token=subscription-secret')
        subFetches++
        return 'proxies: [{name: Sub, type: http, server: proxy.invalid, port: 9999, username: user, password: remote-secret}, {name: nope, type: unsupported}]'
      },
    })
    t.after(editor.dispose)
    const previous = globalThis.fetch
    globalThis.fetch = async (path, init) => {
      if (path.endsWith('/node')) {
        assert.deepEqual(JSON.parse(init.body), { name: 'A' })
        return Response.json({ ok: true, value: { name: 'A', reachable: true, elapsedMs: 17 } })
      }
      if (path.endsWith('/policy')) {
        const body = JSON.parse(init.body)
        requests.push(body)
        const result = await editor(body)
        return Response.json(result.ok === false ? result : { ok: true, value: result })
      }
      if (path.endsWith('/describe')) return Response.json({ ok: true, value: { status, config: { ...publicPolicy(host), subscribed: !!host.subscription }, entryId: row } })
      return previous(path, init)
    }
    const setField = (label, value) => act(async () => {
      const field = document.querySelector('[aria-label="' + label + '"]')
      assert.ok(field, label)
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value)
      field.dispatchEvent(new window.Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
    })
    const click = label => act(async () => button(label).click())
    assert.equal(button('白名单').getAttribute('aria-pressed'), 'true')
    await setField('粘贴 YAML', 'proxies: [{type: unsupported}]')
    await click('预览配置')
    assert.match(document.body.textContent, /不支持这个节点协议.*#1/)
    assert.equal(saved.length, 0)
    await setField('粘贴 YAML', yaml)
    await click('预览配置')
    assert.equal(button('规则').getAttribute('aria-pressed'), 'true')
    assert.equal(saved.length, 0)
    assert.match(document.body.textContent, /这是导入预览/)
    assert.match(document.body.textContent, /socks5:\/\/localhost:1080/)
    assert.equal(document.querySelector('[aria-label="粘贴 YAML"]').value, '')
    assert.doesNotMatch(document.body.innerHTML, /proxy-secret/)
    await setField('当前成员 模型', 'B')
    await setField('https://new.test', 'A')
    await click('保存')
    assert.equal(saved.length, 1, document.body.textContent)
    assert.deepEqual(host.bindings, [{ origin: 'https://new.test', target: 'A' }])
    assert.equal(host.groups[0].selected, 'B')
    assert.equal(host.nodes[0].url, 'http://user:proxy-secret@localhost:8900/')
    assert.equal(host.mode, 'rule')
    assert.doesNotMatch(JSON.stringify(props.store.getSnapshot()), /proxy-secret/)
    await click('测延迟')
    assert.match(document.body.textContent, /17 ms/)
    await click('全局')
    assert.doesNotMatch(document.body.textContent, /17 ms/)
    await setField('全局出口', 'A')
    await click('保存')
    assert.equal(host.mode, 'global')
    assert.equal(host.selected, 'A')
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /proxy-secret/)
    await setField('节点名称 1', 'Renamed')
    await click('保存')
    assert.equal(host.nodes[0].name, 'Renamed')
    assert.equal(host.nodes[0].url, 'http://user:proxy-secret@localhost:8900/')
    assert.equal(host.groups[0].proxies[0], 'Renamed')
    assert.equal(host.bindings[0].target, 'Renamed')
    assert.equal(host.selected, 'Renamed')
    await click('添加节点')
    await setField('节点名称 3', 'DIRECT')
    await setField('节点名称 3', 'C')
    await setField('代理地址 3', 'https://c:some-pass@localhost:9443')
    await click('保存')
    assert.equal(host.nodes.length, 3)
    assert.equal(host.nodes[2].url, 'https://c:some-pass@localhost:9443/')
    assert.equal(host.rules.at(-1), 'MATCH,DIRECT', 'temporary reserved names cannot take over built-in routes')
    assert.doesNotMatch(document.body.innerHTML, /proxy-secret|some-pass/)
    await click('规则')
    await setField('https://new.test', '')
    await setField('分流规则', 'MATCH,missing')
    await click('保存')
    assert.match(document.body.textContent, /目标不存在/)
    assert.equal(host.mode, 'global')
    await click('放弃修改')
    assert.equal(button('全局').getAttribute('aria-pressed'), 'true')
    await click('直连')
    await click('保存')
    assert.equal(host.mode, 'direct')
    assert.equal(host.nodes.length, 3)
    await click('白名单')
    await click('保存')
    assert.equal(host.mode, 'whitelist')
    assert.ok(document.querySelector('#pw-include'))
    const field = document.querySelector('[aria-label="订阅链接"]')
    assert.equal(field.type, 'password')
    await setField('订阅链接', 'https://example.invalid/sub?token=subscription-secret')
    await click('导入订阅')
    assert.equal(field.value, '')
    assert.equal(subFetches, 1)
    assert.equal(host.nodes.length, 3)
    assert.match(document.body.textContent, /订阅预览.*导入 1 个节点.*跳过 1 个/)
    assert.doesNotMatch(document.body.innerHTML, /subscription-secret|remote-secret/)
    assert.equal(button('白名单').getAttribute('aria-pressed'), 'true')
    assert.match(document.body.textContent, /保留了当前模式/)
    await click('规则')
    await setField('https://new.test', 'Sub')
    await click('保存')
    assert.equal(host.nodes.length, 4)
    assert.equal(subFetches, 1)
    assert.equal(host.bindings[0].target, 'Sub')
    assert.ok(requests.at(-1).ticket)
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /subscription-secret|remote-secret/)
    await click('刷新订阅')
    assert.equal(subFetches, 2)
    await click('放弃修改')
    assert.equal(host.nodes.length, 4)
    await click('移除订阅链接')
    assert.match(document.body.textContent, /已导入节点保留/)
    await click('保存')
    assert.equal(host.subscription, '')
    assert.equal(host.nodes.length, 4)
    assert.ok(button('导入订阅'))
    assert.equal(button('刷新订阅'), undefined)
  })
})
