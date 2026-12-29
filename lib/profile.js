import { randomUUID } from 'node:crypto'
import { downloadSubscription, linkList, mergeSubscription, subscriptionNodes, subscriptionUrl } from './subscription.js'
import { protocolNode } from './protocol.js'
import { validateCore } from './core.js'
import { parseDocument } from 'yaml'
import { compilePolicy, defaultTargetFor, nodeUrl, POLICY_KEYS, PolicyError, publicNode } from './policy.js'

const KEYS = ['mode', 'proxies', 'proxy-groups', 'rules']
const NODE_KEYS = ['name', 'server', 'port', 'type', 'username', 'password', 'tls', 'udp', 'skip-cert-verify']
const GROUP_KEYS = ['name', 'type', 'proxies', 'default-selected', 'icon', 'hidden']
const invalid = (code, index) => { throw new PolicyError(code, index) }

export function parseNode(row, index) {
  if (['ss','vmess','trojan'].includes(row?.type)) {
    const { name, url } = protocolNode(row, index)
    return { name, url }
  }
  if (!['http', 'https', 'socks5'].includes(row?.type)) invalid('node-unsupported', index)
  if (Object.keys(row).some(key => !NODE_KEYS.includes(key)) || row['skip-cert-verify']
    || (row.tls !== undefined && typeof row.tls !== 'boolean') || (row.type === 'socks5' && row.tls)) {
    invalid('node-options', index)
  }
  const { server, port, username = '', password = '' } = row
  if (typeof server !== 'string' || !server || /[\/\\@?#\s%]/.test(server)
    || !['number', 'string'].includes(typeof port) || !/^\d{1,5}$/.test(String(port))
    || Number(port) < 1 || Number(port) > 65535) invalid('node-url', index)
  if (![username, password].every(v => typeof v === 'string' || typeof v === 'number')) invalid('node-url', index)
  try {
    const scheme = row.tls ? 'https' : row.type
    const host = server.includes(':') && !server.startsWith('[') ? '[' + server + ']' : server
    if (host.startsWith('[') && !/^\[[a-f0-9:.]+\]$/i.test(host)) invalid('node-url', index)
    const url = new URL(scheme + '://' + host + ':' + port)
    url.username = encodeURIComponent(username)
    url.password = encodeURIComponent(password)
    return { name: row.name, url: nodeUrl(url.href, index) }
  } catch { invalid('node-url', index) }
}

/** Parse data only. Do not follow provider URLs, apply listener/DNS options, or surface raw parser errors. */
export function parseClash(text) {
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 256 * 1024) invalid('yaml-size')
  if (linkList(text)) {
    const { nodes, skipped } = subscriptionNodes(text, parseNode)
    if (skipped) invalid('node-unsupported')
    return { policy: { mode: 'rule', nodes, rules: [], groups: [], bindings: [], selected: nodes[0].name }, ignored: 0 }
  }
  let doc
  try {
    const parsed = parseDocument(text, { prettyErrors: false, strict: true, schema: 'core', logLevel: 'silent' })
    if (parsed.errors.length || parsed.warnings.length) invalid('yaml-invalid')
    doc = parsed.toJS({ maxAliasCount: 0 })
  } catch { invalid('yaml-invalid') }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !KEYS.some(key => Object.hasOwn(doc, key) && key !== 'mode')) invalid('yaml-invalid')
  if (doc['proxy-providers'] || doc['rule-providers'] || doc['sub-rules']) invalid('yaml-providers')
  const { proxies = [], 'proxy-groups': groups = [], rules = [] } = doc
  if (![proxies, groups, rules].every(Array.isArray)) invalid('yaml-invalid')
  const mode = typeof doc.mode === 'string' ? doc.mode.toLowerCase() : doc.mode ?? 'rule'
  if (!['rule', 'global', 'direct'].includes(mode)) invalid('mode-invalid')
  const policy = {
    mode,
    nodes: proxies.map(parseNode),
    groups: groups.map((g, i) => {
      if (g?.type !== 'select' || Object.keys(g).some(key => !GROUP_KEYS.includes(key))) invalid('group-unsupported', i)
      return { name: g.name, proxies: g.proxies, selected: g['default-selected'] ?? g.proxies?.[0] }
    }),
    rules, selected: groups[0]?.name || proxies[0]?.name || '', bindings: [],
  }
  if (!policy.nodes.length && !policy.rules.length && !policy.groups.length) invalid('yaml-invalid')
  compilePolicy(policy)
  return { policy, ignored: Object.keys(doc).filter(k => !KEYS.includes(k)).length }
}

export function publicPolicy(config) {
  return {
    mode: config.mode || 'whitelist', selected: config.selected || '',
    nodes: (config.nodes ?? []).map(publicNode),
    groups: (config.groups ?? []).map(({ name, proxies, selected }) => ({ name, proxies, selected })),
    rules: config.rules ?? [],
    bindings: (config.bindings ?? []).map(({ origin, target }) => ({ origin, target })),
  }
}

function resolveDraft(draft, original, imported) {
  if (!draft || ![draft.nodes, draft.groups, draft.rules, draft.bindings].every(Array.isArray)
    || typeof draft.mode !== 'string' || typeof draft.selected !== 'string') invalid('policy-invalid')
  const source = imported ?? original
  const byName = new Map((source.nodes ?? []).map(node => [node.name, node]))
  const policy = {
    mode: draft.mode, selected: draft.selected,
    nodes: draft.nodes.map((node, index) => {
      // Unchanged credentials are resolved on the Host, even after renaming/reordering nodes.
      const saved = byName.get(node.source)
      const replacement = node.url?.trim()
      const url = nodeUrl(replacement || saved?.url, index)
      return { name: node.name, url, ...(!replacement && saved?.subscriptionName ? { subscriptionName: saved.subscriptionName } : {}) }
    }),
    groups: draft.groups.map(({ name, proxies, selected }) => ({ name, proxies, selected: selected || proxies?.[0] })),
    rules: draft.rules,
    bindings: draft.bindings.map(({ origin, target }) => ({ origin, target })),
  }
  if (policy.mode === 'global') policy.selected = defaultTargetFor(policy)
  compilePolicy({ ...policy, proxy: original.proxy })
  return policy
}

/** The existing rc.2 settings revision fences both the secret lookup and the atomic write. */
export function createPolicyEditor(getSettings, entryId, getConfig, options = {}) {
  const { getSubscription = () => '', download = downloadSubscription } = options
  const lifetime = new AbortController()
  const previews = new Map()
  let pending = false
  const editor = async (body, signal) => {
    try {
      if (body.action === 'preview') {
        const { policy, ignored } = parseClash(body.yaml)
        return { policy: publicPolicy(policy), ignored }
      }
      if (body.action === 'discard') {
        previews.delete(body.ticket)
        return { discarded: true }
      }
      if (!['subscribe', 'save'].includes(body.action) || !Number.isSafeInteger(body.revision) || body.revision < 0) invalid('revision')
      const settings = getSettings()
      const form = () => settings?.describe({ redactSecrets: true }).find(d => d.ns === entryId)
      if (!settings?.mutate || form()?.revision !== body.revision) invalid('revision')
      const original = getConfig()
      const stop = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
      if (stop.aborted) invalid('cancelled')
      if (body.action === 'subscribe') {
        if (pending) invalid('subscription-busy')
        const link = subscriptionUrl(body.link || getSubscription()).href
        pending = true
        try {
          const data = await download(link, stop)
          if (stop.aborted) invalid('cancelled')
          const { nodes, skipped } = subscriptionNodes(data, parseNode)
          const { policy, removed } = mergeSubscription(original, nodes)
          if (form()?.revision !== body.revision) invalid('revision')
          const ticket = randomUUID()
          if (previews.size >= 4) previews.delete(previews.keys().next().value)
          previews.set(ticket, { policy, link, revision: body.revision })
          setTimeout(() => previews.delete(ticket), 10 * 60 * 1000).unref()
          return { ticket, policy: publicPolicy(policy), imported: nodes.length, skipped, removed }
        } finally { pending = false }
      }
      const snapshot = previews.get(body.ticket)
      if (body.ticket !== undefined && (!snapshot || snapshot.revision !== body.revision)) invalid('subscription-expired')
      const imported = snapshot?.policy ?? (body.yaml === undefined ? undefined : parseClash(body.yaml).policy)
      const policy = resolveDraft(body.policy, original, imported)
      const patch = Object.fromEntries(POLICY_KEYS.map(key => [key, policy[key]]))
      if (snapshot) patch.subscription = snapshot.link
      else if (body.forget === true || imported) {
        patch.subscription = ''
        for (const node of policy.nodes) delete node.subscriptionName
      }
      if (typeof body.enabled === 'boolean') patch.enabled = body.enabled
      // Preserve a pending whitelist edit when the same save also changes modes.
      if (body.proxy !== undefined) {
        const uri = nodeUrl(body.proxy)
        if (!uri.startsWith('http')) invalid('node-url')
        patch.proxy = uri
      }
      for (const key of ['include', 'exclude']) {
        if (body[key] === undefined) continue
        if (!Array.isArray(body[key]) || body[key].some(v => typeof v !== 'string')) invalid('policy-invalid')
        patch[key] = body[key]
      }
      const ops = Object.entries(patch).map(([key, value]) => ({ op: 'set', path: [key], value }))
      await validateCore(policy)
      if (stop.aborted) invalid('cancelled')
      await settings.mutate(entryId, ops, body.revision)
      previews.clear()
      return { revision: form()?.revision, policy: publicPolicy(policy) }
    } catch (error) {
      if (error instanceof PolicyError) return { ok: false, code: error.code, message: error.message }
      const code = /revision/i.test(error?.message) ? 'revision' : body.action === 'subscribe' ? 'subscription-network' : 'policy-invalid'
      return { ok: false, code, message: code }
    }
  }
  editor.dispose = () => { lifetime.abort(); previews.clear() }
  return editor
}
