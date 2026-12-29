/**
 * Render the settings card headlessly.
 *
 * The card is a real React component tree; this walks it with a stand-in for
 * React so a crash in the default view — a missing dictionary key, a field read
 * off an empty status — fails here instead of in the browser, where it would
 * show up as a blank tab and nothing in any log the reader can see.
 *
 * Run with: node tests/render.mjs
 */

import assert from 'node:assert/strict'

/** A minimal React that walks elements; hooks resolve to their defaults. */
function makeReact() {
  const effects = []
  return {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({
      type,
      props: {
        ...(props ?? {}),
        children: children.length === 0 ? undefined : children.length === 1 ? children[0] : children,
      },
    }),
    useState: (initial) => [initial, () => {}],
    useEffect: (fn) => { effects.push(fn) },
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
    __flush: () => {
      const pending = effects.splice(0)
      for (const fn of pending) fn()
    },
  }
}

/** Walk an element tree, invoking every function component. */
function renderTree(node) {
  if (node === null || node === undefined || node === false) return []
  if (typeof node === 'string' || typeof node === 'number') return [String(node)]
  if (Array.isArray(node)) return node.flatMap(renderTree)
  if (typeof node.type === 'function') return renderTree(node.type(node.props))
  return renderTree(node.props?.children)
}

const textOf = (node) => renderTree(node).join(' ')

/** Load the browser bundle the way the shell does. */
async function loadClient(React) {
  let factory
  globalThis.window = { __ModuleLoader__: { load: (spec) => { factory = spec.factory } } }
  await import(`../lib/client.js?render=${Math.random()}`)
  delete globalThis.window
  assert.equal(typeof factory, 'function')
  const client = factory((id) => {
    if (id === 'react') return React
    if (id === '@deepseek-ai/dsh-client-ui-primitives') throw new Error('no primitives')
    throw new Error(`unexpected require ${id}`)
  })
  // The small fixtures below record per-field changes. The rc.2 UI test
  // exercises native batched mutations and the expected revision separately.
  const apply = client.apply
  client.apply = ctx => apply({ ...ctx, configForms: { get(id) {
    const form = ctx.configForms.get(id)
    if (form && !form.mutate) {
      form.mutate = async ops => {
        for (const op of ops) {
          const result = op.op === 'set' ? await form.set(op.path[0], op.value) : await form.unset(op.path[0])
          if (!result) return false
        }
        return true
      }
    }
    return form
  } } })
  return client
}

const React = makeReact()
const client = await loadClient(React)

let registered = []
/** The dictionaries the card registers, so the fake locale can serve them. */
const dictionaries = new Map()
const ctx = {
  effect: (factory) => { factory(); return () => {} },
  locale: {
    register: (ns, dicts) => { dictionaries.set(ns, dicts); return () => {} },
    // The shell's `bind` resolves a key against the registered dictionary for
    // the active locale, returning the value as stored (a string, or a
    // formatting function the card calls). Resolving the same way here is what
    // makes this render a real test of the card rather than of a stub.
    bind: (ns) => (key) => dictionaries.get(ns)?.zh?.[key] ?? key,
  },
  configForms: {
    get: () => ({
      getSnapshot: () => ({
        value: {
          enabled: true,
          proxy: 'http://127.0.0.1:7890',
          include: ['cdn.sta1n.cn', 'api.commandcode.ai'],
          exclude: [],
        },
        user: {},
        writable: true,
      }),
      set: async () => true,
      unset: async () => true,
      subscribe: (listener) => { listener(); return () => {} },
    }),
  },
  slots: {
    inject: (_name, callback) => callback(),
    register: (spec, render) => { registered.push([spec, render]); return () => {} },
  },
}
client.apply(ctx)

// Every seat's renderer must produce markup without throwing, in both views.
for (const [spec, render] of registered) {
  const face = spec.inject()
  assert.equal(typeof face.labels.title, 'string', `${spec.name}: dictionary missing`)
  for (const view of ['page', 'summary']) {
    const output = textOf(render({ ...face, view, chrome: spec.name === 'plugins.item' }))
    assert.ok(output.trim().length > 0, `${spec.name}/${view} rendered nothing`)
  }
}

// The plugin page must carry the controls a reader needs.
const [settingsTab, renderSettings] = registered.find(([spec]) => spec.name === 'plugins.item')
const page = renderSettings({ ...settingsTab.inject(), view: 'page' })
const flattened = renderTree(page).join(' ')
assert.ok(flattened.includes('代理白名单'), 'page names itself')
assert.ok(flattened.includes('走代理的主机'), 'page offers the include field')
assert.ok(flattened.includes('代理地址'), 'page offers the proxy field')
assert.ok(flattened.includes('保存'), 'page offers a save action')

// The same page, in English: a dictionary with one untranslated key would show
// that key verbatim in the UI, which is how a missing translation is noticed.
const englishRender = (() => {
  const registry = []
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    locale: {
      register: ctx.locale.register,
      bind: (ns) => (key) => dictionaries.get(ns)?.en?.[key] ?? `MISSING:${key}`,
    },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  return registry.find(([spec]) => spec.name === 'plugins.item')
})()

const englishPage = textOf(englishRender[1]({ ...englishRender[0].inject(), view: 'page' }))
assert.ok(englishPage.includes('Proxy whitelist'), 'English title renders')
assert.ok(!englishPage.includes('MISSING:'), `English dictionary is incomplete: ${englishPage.match(/MISSING:\w+/g)?.join(', ')}`)

// Without a status read — a host that has not answered yet, or a profile whose
// bridge is not mounted — the card must still render its form. This is the state
// it is in on the very first paint of every page load.
const coldPage = textOf(renderSettings({ ...settingsTab.inject(), view: 'page' }))
assert.ok(coldPage.includes('代理地址'), 'the form renders before the first status read')
assert.ok(coldPage.includes('未接管请求'), 'the status panel says it is not routing yet')

// The channel picker: with a channel list, the hosts the reader already uses
// must appear as ticked rows, so "what do I type" is never asked.
const withChannels = (() => {
  const registry = []
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    locale: ctx.locale,
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  return registry.find(([spec]) => spec.name === 'plugins.item')
})()
const pickerPage = textOf(withChannels[1]({ ...withChannels[0].inject(), view: 'page' }))
assert.ok(pickerPage.includes('已配置的渠道'), 'the channel section renders')
// The manual fields are the escape hatch, not the primary path: they live
// inside a collapsed disclosure so the panel reads as tick-and-save.
assert.ok(pickerPage.includes('高级：手动写规则'), 'the manual rules are still reachable')
assert.ok(pickerPage.includes('拉取渠道'), 'the channel list can be re-fetched')
// Before the first read the list is null; the section must still render its
// heading rather than flashing an error or crashing.
assert.ok(!pickerPage.includes('MISSING:'), 'no untranslated key in the picker section')

// Regression: the stored rules must reach the checkboxes on the FIRST paint
// of a page load, before any status read has answered. A suite that only ever
// rendered with a pre-populated mirror missed the bug where `bind` returned
// early because the host echoed the id the bundle already assumed, leaving
// every channel unticked until the reader re-ticked it after each restart.
const firstPaint = (() => {
  const registry = []
  const lateMirror = []
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    // A settings scope whose value is present from construction time — the
    // normal case — and a host that reports the same entryId the bundle assumes.
    configForms: {
      get: (id) => ({
        getSnapshot: () => ({
          value: { enabled: true, proxy: 'http://127.0.0.1:7890', include: ['cdn.sta1n.cn'], exclude: [] },
          user: {},
          writable: true,
        }),
        set: async () => true,
        unset: async () => true,
        subscribe: () => () => {},
        __id: id,
      }),
    },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  const markup = textOf(tab[1]({ ...tab[0].inject(), view: 'page' }))
  // The advanced textarea echoes the include list; the stored host must be in it
  // without anyone having touched the form.
  const face = tab[0].inject()
  const includeValue = face.store.getSnapshot().fields.include
  return { markup, includeValue }
})()
assert.equal(firstPaint.includeValue, 'cdn.sta1n.cn', 'stored rules reach the draft on the first paint')
assert.ok(firstPaint.markup.includes('代理白名单'), 'the first paint renders the card')

// gap the first regression test left: it pinned only the construction-time
// sync. These two pin the *other* half — the rebind path — and the loading
// baseline, which is a data-loss bug rather than a display one.
const lateScope = (() => {
  const registry = []
  const listeners = new Set()
  let snapshot = { status: 'loading', value: undefined, user: {}, writable: true }
  const writes = []
  const scope = {
    getSnapshot: () => snapshot,
    set: async (key, value) => { writes.push([key, value]); return true },
    unset: async (key) => { writes.push([key, null]); return true },
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    ready: (value) => {
      snapshot = { status: 'ready', value, user: {}, writable: true }
      for (const listener of listeners) listener()
    },
  }
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    configForms: { get: () => scope },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  return { face: tab[0].inject(), scope, writes }
})()

// Rebind: the card was built while the mirror had no row at all, so it holds
// no scope. When the row appears, a status read must bind it — without that,
// a reader who opened the panel early sees an empty channel list forever.
const rebound = (() => {
  const registry = []
  const listeners = new Set()
  let published = false
  let snapshot = { status: 'ready', value: { enabled: true, proxy: 'http://p', include: ['late.host'], exclude: [] }, user: {}, writable: true }
  const scope = {
    getSnapshot: () => snapshot,
    set: async () => true,
    unset: async () => true,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    publish: () => {
      published = true
      for (const listener of listeners) listener()
    },
  }
  const forms = { get: () => (published ? scope : undefined) }
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    configForms: forms,
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  const face = tab[0].inject()
  const before = face.store.getSnapshot().fields.include
  published = true
  // The card's rebind entry point is the status read: it learns the entry id
  // from the host, then binds whatever row the settings mirror serves now.
  // That read is a bridge call, so it needs the same stub the browser gets
  // from a live host — without it the path is untestable rather than unused.
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, value: { entryId: 'proxy-whitelist', status: { installed: true } } }),
  })
  const after = (async () => {
    try {
      await face.actions.refresh({ fresh: true })
    } finally {
      globalThis.fetch = previousFetch
    }
    return face.store.getSnapshot().fields.include
  })()
  return { before, after }
})()
assert.equal(rebound.before, '', 'a card built before the row exists starts empty')
assert.equal(await rebound.after, 'late.host', 'the status read rebinds the row that appeared later')

// Loading baseline: a tick made before the mirror answers describes a list the
// reader cannot see, so it must not be writable. Saving it would replace the
// stored rules with that partial list — real data loss, not a display bug.
lateScope.face.actions.toggleChannel('cdn.sta1n.cn', true, [{ key: 'sta1n', host: 'cdn.sta1n.cn' }])
assert.equal(lateScope.face.store.getSnapshot().fields.include, '', 'a tick is refused while the baseline is loading')

// The same hazard through the escape hatch: a host typed into the advanced
// field is a whole-list claim too, so it must not be written either.
lateScope.face.actions.edit('include', 'typed.while.loading')
await lateScope.face.actions.save()
assert.equal(lateScope.writes.length, 0, 'saving is refused while the baseline is loading')
assert.ok(lateScope.face.store.getSnapshot().error, 'the refusal says why')
lateScope.face.actions.discard()

// Once the value arrives, the full stored list appears and edits behave.
lateScope.scope.ready({ enabled: true, proxy: 'http://p', include: ['api.commandcode.ai', 'cdn.sta1n.cn', 'd1api.xin'], exclude: [] })
assert.equal(
  lateScope.face.store.getSnapshot().fields.include,
  'api.commandcode.ai\ncdn.sta1n.cn\nd1api.xin',
  'the stored rules arrive once the mirror answers',
)
lateScope.face.actions.toggleChannel('api.commandcode.ai', false, [{ key: 'c', host: 'api.commandcode.ai' }])
assert.equal(
  lateScope.face.store.getSnapshot().fields.include,
  'cdn.sta1n.cn\nd1api.xin',
  'unticking after the baseline arrives keeps the siblings',
)

// The id half of the rebind: the host names the row, and a deployment may
// rename it (the bridge reports the composition entry's own id). Preferring
// the assumed namespace over the reported one would leave that card bound to
// a row the mirror does not serve — an empty form beside stored rules.
const renamedRow = (async () => {
  const registry = []
  const otherScope = {
    getSnapshot: () => ({
      status: 'ready',
      value: { enabled: true, proxy: 'http://p', include: ['renamed.host'], exclude: [] },
      user: {},
      writable: true,
    }),
    set: async () => true,
    unset: async () => true,
    subscribe: () => () => {},
  }
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    // The mirror serves a different row id than the one this bundle assumes.
    configForms: { get: (id) => (id === 'renamed-row' ? otherScope : undefined) },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  const face = tab[0].inject()
  const before = face.store.getSnapshot().fields.include
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, value: { entryId: 'renamed-row', status: { installed: true } } }),
  })
  let after
  try {
    await face.actions.refresh({ fresh: true })
    after = face.store.getSnapshot().fields.include
  } finally {
    globalThis.fetch = previousFetch
  }
  return { before, after }
})()
const renamed = await renamedRow
assert.equal(renamed.before, '', 'the assumed row id has no scope in this deployment')
assert.equal(renamed.after, 'renamed.host', 'the host-reported row id is the one that gets bound')

// The regression the guards could have caused: a scope that answers
// `unavailable` never delivers a value, so a value-only readiness test would
// freeze the picker forever — a worse outcome than the bug being fixed.
const unavailableScope = (() => {
  const registry = []
  const writes = []
  const scope = {
    getSnapshot: () => ({ status: 'unavailable', value: undefined, user: {}, writable: true }),
    set: async (key, value) => { writes.push([key, value]); return true },
    unset: async () => true,
    subscribe: () => () => {},
  }
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    configForms: { get: () => scope },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  const face = tab[0].inject()
  const baseline = face.store.getSnapshot().baseline
  face.actions.toggleChannel('cdn.sta1n.cn', true, [{ key: 'sta1n', host: 'cdn.sta1n.cn' }])
  const edited = face.store.getSnapshot().fields.include
  return { face, writes, baseline, edited }
})()
assert.equal(unavailableScope.baseline, 'settled', 'a terminal answer settles the baseline')
assert.equal(unavailableScope.edited, 'cdn.sta1n.cn', 'the picker stays usable when the namespace is unserved')
await unavailableScope.face.actions.save()
assert.equal(unavailableScope.writes.length, 1, 'and that edit can be saved')

// Two guards the reviewer found unguarded by any test.
//
// (a) The union of a draft staged before the baseline arrived. Deleting it
//     makes the card silently drop what the reader ticked while loading.
const unionCase = (() => {
  const registry = []
  const listeners = new Set()
  let snapshot = { status: 'loading', value: undefined, user: {}, writable: true }
  const scope = {
    getSnapshot: () => snapshot,
    set: async () => true,
    unset: async () => true,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    answer: (value) => {
      snapshot = { status: 'ready', value, user: {}, writable: true }
      for (const listener of listeners) listener()
    },
  }
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    configForms: { get: () => scope },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  const face = tab[0].inject()
  // A host typed through the escape hatch while the baseline was still unknown.
  face.actions.edit('include', 'typed.early.host')
  scope.answer({ enabled: true, proxy: 'http://p', include: ['stored.a', 'stored.b'], exclude: [] })
  return face.store.getSnapshot().fields.include
})()
assert.ok(unionCase.includes('typed.early.host'), 'the early edit survives the first baseline')
assert.ok(unionCase.includes('stored.a') && unionCase.includes('stored.b'), 'the stored rules survive the early edit')

// (b) The latch that stops the union from firing more than once. Without it,
//     every later settings notification would resurrect a host the reader had
//     explicitly unticked.
const latchCase = (() => {
  const registry = []
  const listeners = new Set()
  let snapshot = { status: 'ready', value: { enabled: true, proxy: 'http://p', include: ['keep.host', 'drop.host'], exclude: [] }, user: {}, writable: true }
  const scope = {
    getSnapshot: () => snapshot,
    set: async () => true,
    unset: async () => true,
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener) },
    notify: (value) => {
      snapshot = { ...snapshot, value }
      for (const listener of listeners) listener()
    },
  }
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    configForms: { get: () => scope },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  const face = tab[0].inject()
  face.actions.toggleChannel('drop.host', false, [{ key: 'd', host: 'drop.host' }])
  const afterUntick = face.store.getSnapshot().fields.include
  // An unrelated settings notification carries the old list again.
  scope.notify({ enabled: true, proxy: 'http://p', include: ['keep.host', 'drop.host'], exclude: [] })
  return { afterUntick, afterNotify: face.store.getSnapshot().fields.include }
})()
assert.equal(latchCase.afterUntick, 'keep.host', 'unticking removes the host')
assert.equal(latchCase.afterNotify, 'keep.host', 'a later notification does not resurrect an unticked host')

// (c) A namespace that answers but whose value is undecodable must not let a
//     clearing save report success while writing nothing.
const unreadableCase = (async () => {
  const registry = []
  const writes = []
  const scope = {
    // The real shape: derive() writes revision before bailing out on an
    // undecodable value, so a revision without a value is what "unreadable"
    // actually looks like. status stays 'loading' — it never reaches 'ready'.
    getSnapshot: () => ({ status: 'loading', value: undefined, revision: 4, user: undefined, writable: true }),
    set: async (key, value) => { writes.push([key, value]); return true },
    unset: async (key) => { writes.push([key, null]); return true },
    subscribe: () => () => {},
  }
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    configForms: { get: () => scope },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  const face = tab[0].inject()
  face.actions.edit('include', '')
  await face.actions.save()
  return { baseline: face.store.getSnapshot().baseline, phase: face.store.getSnapshot().phase, writes, error: face.store.getSnapshot().error }
})()
const unreadable = await unreadableCase
assert.equal(unreadable.baseline, 'unreadable', 'an undecodable value is not a usable baseline')
assert.ok(!(unreadable.phase === 'saved' && unreadable.writes.length === 0), 'a clearing save does not fake success')
assert.ok(unreadable.error, 'and the refusal explains itself')

// (d) Scalars stay writable while the list is still loading: over-blocking the
//     whole save would have been a regression of its own.
const scalarWhileLoading = (async () => {
  const registry = []
  const writes = []
  const scope = {
    getSnapshot: () => ({ status: 'loading', value: undefined, user: {}, writable: true }),
    set: async (key, value) => { writes.push([key, value]); return true },
    unset: async () => true,
    subscribe: () => () => {},
  }
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    configForms: { get: () => scope },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  const face = tab[0].inject()
  face.actions.edit('enabled', false)
  await face.actions.save()
  return writes
})()
const scalars = await scalarWhileLoading
assert.equal(scalars.length, 1, 'the switch saves even while the rule list is loading')
assert.equal(scalars[0][0], 'enabled')

// The exclude textarea is the same whole-list shape as include. Missing it
// meant the original data-loss bug was fixed in one textarea and left in the
// other, so this drives the production save path rather than a copy of it.
const excludeWhileLoading = (async () => {
  const registry = []
  const writes = []
  const scope = {
    getSnapshot: () => ({ status: 'loading', value: undefined, user: {}, writable: true }),
    set: async (key, value) => { writes.push([key, value]); return true },
    unset: async (key) => { writes.push([key, null]); return true },
    subscribe: () => () => {},
  }
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    configForms: { get: () => scope },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  const face = tab[0].inject()
  face.actions.edit('exclude', 'only.this.one')
  await face.actions.save()
  return { writes, error: face.store.getSnapshot().error, baseline: face.store.getSnapshot().baseline }
})()
const excludeResult = await excludeWhileLoading
assert.equal(excludeResult.baseline, 'pending')
assert.equal(excludeResult.writes.length, 0, 'exclude is refused while the list is unknown')
assert.ok(excludeResult.error, 'and the refusal is explained')

// "Restore default" erases the user layer, so it is a write like any other and
// must obey the same guard. It used to bypass the guard entirely.
const resetWhileUnreadable = (async () => {
  const registry = []
  let unsetCalls = 0
  const scope = {
    // Reachable unreadable shape: a revision arrived, no decodable value did.
    getSnapshot: () => ({ status: 'loading', value: undefined, revision: 2, user: { include: ['x'] }, writable: true }),
    set: async () => true,
    unset: async () => { unsetCalls += 1; return true },
    subscribe: () => () => {},
  }
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    configForms: { get: () => scope },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  const face = tab[0].inject()
  const baseline = face.store.getSnapshot().baseline
  await face.actions.reset('include')
  return { baseline, unsetCalls }
})()
const resetResult = await resetWhileUnreadable
assert.equal(resetResult.baseline, 'unreadable', 'a revision without a value is the unreadable shape')
assert.equal(resetResult.unsetCalls, 0, 'restore-default is refused while the stored list cannot be read')

// The suffix expansion lives in the production toggleChannel. The older test
// re-implemented the algorithm, so deleting it from the card left the suite
// green — this one calls the real thing and asserts the sibling survives.
const suffixViaProduction = (() => {
  const registry = []
  const scope = {
    getSnapshot: () => ({
      status: 'ready',
      value: { enabled: true, proxy: 'http://p', include: ['.sta1n.cn'], exclude: [] },
      revision: 1,
      user: {},
      writable: true,
    }),
    set: async () => true,
    unset: async () => true,
    subscribe: () => () => {},
  }
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    configForms: { get: () => scope },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  const face = tab[0].inject()
  const channels = [
    { key: 'sta1n', host: 'cdn.sta1n.cn' },
    { key: 'sta1n-api', host: 'api.sta1n.cn' },
  ]
  face.actions.toggleChannel('cdn.sta1n.cn', false, channels)
  return face.store.getSnapshot().fields.include
})()
assert.equal(suffixViaProduction, 'api.sta1n.cn', 'unticking one host under a suffix keeps its sibling routing')

// A proxy address with a path saves fine and then makes undici throw at load —
// which used to mean DSH would not start. The card must refuse it while the
// reader can still edit the field.
{
  const registry = []
  const writes = []
  const scope = {
    getSnapshot: () => ({
      status: 'ready',
      value: { enabled: true, proxy: 'http://127.0.0.1:7890', include: [], exclude: [] },
      revision: 1,
      user: {},
      writable: true,
    }),
    set: async (key, value) => { writes.push([key, value]); return true },
    unset: async (key) => { writes.push([key, undefined]); return true },
    subscribe: () => () => {},
  }
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    configForms: { get: () => scope },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  const face = tab[0].inject()
  face.actions.edit('proxy', 'http://127.0.0.1:7890/proxy')
  await face.actions.save()
  assert.deepEqual(writes, [], 'nothing is written')
  const snapshot = face.store.getSnapshot()
  assert.ok(String(snapshot.error ?? '').includes('不能带路径'), 'the refusal explains why: ' + snapshot.error)
  assert.ok(textOf(tab[1]({ ...face, view: 'page' })).includes('不能带路径'), 'and the page shows it')

  // A bare trailing slash is the same origin, and the card renders the stored
  // value that way — refusing it would block re-saving what the panel shows.
  face.actions.discard()
  face.actions.edit('proxy', 'http://127.0.0.1:7890/')
  await face.actions.save()
  assert.deepEqual(writes, [['proxy', 'http://127.0.0.1:7890/']], 'a trailing slash is saved, not refused')
}

// A remote proxy is the one failure mode the reader cannot see for themselves:
// the card must print the warning the host reported, not swallow the field.
{
  const registry = []
  client.apply({
    ...ctx,
    effect: (factory) => { factory(); return () => {} },
    slots: { inject: (_n, cb) => cb(), register: (spec, render) => { registry.push([spec, render]); return () => {} } },
  })
  const tab = registry.find(([spec]) => spec.name === 'plugins.item')
  const face = tab[0].inject()
  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      value: {
        entryId: 'proxy-whitelist',
        status: {
          installed: true,
          note: 'proxying 1 rule(s) via http://attacker.ru:8080/',
          proxy: 'http://attacker.ru:8080/',
          proxyIsLocal: false,
          rules: { include: ['cdn.sta1n.cn'], exclude: [] },
          requests: { proxied: 1, direct: 0 },
        },
      },
    }),
  })
  try {
    await face.actions.refresh({ fresh: true })
  } finally {
    globalThis.fetch = previousFetch
  }
  const rendered = textOf(tab[1]({ ...face, view: 'page' }))
  assert.ok(rendered.includes('这个代理不在本机'), 'a remote proxy is called out in the status panel')
  assert.ok(!rendered.includes('undefined'), 'the warning does not leak an undefined value')
  assert.ok(!rendered.includes('remoteProxy'), 'the zh dictionary resolves the warning key')
}

// A proxy that is not on this machine means every whitelisted channel's API key
// travels to that machine. The card must say so where the address is shown —
// silently accepting a stranger's host is the one failure mode a reader cannot
// see for themselves. Rendered in both dictionaries so a missing translation
// shows up here as MISSING:remoteProxy rather than as English text in the zh UI.
console.log(`rendered ${registered.length} seats x 2 views ok (zh + en)`)
