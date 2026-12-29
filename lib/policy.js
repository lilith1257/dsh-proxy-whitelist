import { isIP } from 'node:net'
import { isCoreUri, PolicyError, protocolNode } from './protocol.js'
export { PolicyError } from './protocol.js'
import { compileRule, isLoopbackHost, normalizeHost, ruleMatches } from './rules.js'

// Only these values cross the settings boundary. In particular a decision never contains a URL with userinfo.
export const POLICY_KEYS = ['mode', 'nodes', 'groups', 'selected', 'rules', 'bindings']
const RESERVED = new Set(['DEFAULT', 'DIRECT', 'REJECT', 'DSH'])
const MODES = new Set(['whitelist', 'global', 'rule', 'direct'])

function requireValid(ok, code, index) {
  if (!ok) throw new PolicyError(code, index)
}
function list(value, limit, code) {
  requireValid(Array.isArray(value) && value.length <= limit, code)
  return value
}
function validName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 96 && name.trim() === name
    && !/[@,\\\x00-\x1f\x7f]|\:\/\/|\$\{/.test(name) && !['__proto__', 'constructor', 'prototype'].includes(name)
}

export function nodeUrl(value, index) {
  if (isCoreUri(value)) return protocolNode(value, index).url
  const fail = () => { throw new PolicyError('node-url', index) }
  if (typeof value !== 'string' || value.length > 4096 || !/^(?:https?|socks5):\/\/[^/\\?#\s]+\/?$/i.test(value.trim())) fail()
  try {
    const url = new URL(value.trim())
    if (!url.hostname || url.port === '0' || (url.password && !url.username)) fail()
    const user = decodeURIComponent(url.username)
    const pass = decodeURIComponent(url.password)
    if (/[\x00-\x1f\x7f]/.test(user + pass) || user.includes(':')) fail()
    if (url.protocol === 'socks5:') {
      if (!url.port) url.port = '1080'
      if (url.hostname.includes('%') || /[^\x21-\x7e]/.test(url.hostname) || url.hostname.includes('[')
        || Buffer.byteLength(user) > 255 || Buffer.byteLength(pass) > 255 || Boolean(user) !== Boolean(pass)) fail()
    }
    return url.href
  } catch { fail() }
}

export function publicNode({ name, url }) {
  try {
    if (isCoreUri(url)) return { name, endpoint: protocolNode(url).endpoint, authenticated: true }
    const parsed = new URL(nodeUrl(url))
    return { name, endpoint: parsed.protocol + '//' + parsed.host, authenticated: !!parsed.username }
  } catch {
    return { name, endpoint: '', authenticated: false }
  }
}

export function agentOptions(uri) {
  if (!uri.startsWith('socks5:')) return { uri, proxyTunnel: true }
  // Pass decoded credentials as SOCKS options. Never create an HTTP Proxy-Authorization header for SOCKS.
  const url = new URL(uri)
  const username = decodeURIComponent(url.username)
  const password = decodeURIComponent(url.password)
  url.username = url.password = ''
  return { uri: url.href, username, password }
}

function compileLine(line, index, lookup) {
  const check = ok => requireValid(ok, 'rule-invalid', index)
  check(typeof line === 'string' && line.length > 0 && line.length <= 512 && !/[\r\n]/.test(line))
  const parts = line.split(',').map(s => s.trim())
  const kind = parts[0].toUpperCase()
  const value = parts[1]
  if (kind === 'IP-CIDR' && parts.length === 4 && parts[3].toLowerCase() === 'no-resolve') parts.pop()
  check(parts.length === (kind === 'MATCH' ? 2 : 3) && value)
  let match
  switch (kind) {
    case 'MATCH': match = () => true; break
    case 'DOMAIN':
    case 'DOMAIN-SUFFIX': {
      check(/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?$/i.test(value))
      const domain = normalizeHost(value)
      match = host => host === domain || (kind === 'DOMAIN-SUFFIX' && host.endsWith('.' + domain))
      break
    }
    case 'DOMAIN-KEYWORD':
      check(/^[a-z0-9._-]+$/i.test(value))
      match = host => host.includes(value.toLowerCase())
      break
    case 'IP-CIDR': {
      const [base, bits, extra] = value.split('/')
      check(isIP(base) === 4 && /^\d{1,2}$/.test(bits) && Number(bits) <= 32 && extra === undefined)
      const rule = compileRule(value)
      match = (host, port) => ruleMatches(rule, host, port)
      break
    }
    case 'DST-PORT':
      check(/^\d{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65535)
      match = (_, port) => port === Number(value)
      break
    default: throw new PolicyError('rule-unsupported', index)
  }
  const target = parts.at(-1)
  requireValid(lookup(target), 'rule-target', index)
  return { line, kind, target, match }
}

export function defaultTargetFor({ selected, groups, nodes }) {
  return selected || groups?.[0]?.name || nodes?.[0]?.name || 'DEFAULT'
}

/** Compile once per change. No DNS, network access or request-body inspection in the matcher. */
export function compilePolicy(config) {
  const { mode = 'whitelist', nodes = [], groups = [], rules = [], bindings = [] } = config
  requireValid(MODES.has(mode), 'mode-invalid')
  const urls = new Map()
  const selectors = new Map()
  const known = name => RESERVED.has(name) || urls.has(name) || selectors.has(name)
  const checkName = (name, i) => requireValid(validName(name) && !known(name), 'name-invalid', i)
  for (const [i, node] of list(nodes, 256, 'node-limit').entries()) {
    checkName(node?.name, i)
    urls.set(node.name, nodeUrl(node.url, i))
  }
  for (const [i, group] of list(groups, 128, 'group-limit').entries()) {
    checkName(group?.name, i)
    const members = list(group.proxies, 512, 'group-members')
    const choice = group.selected || members[0]
    requireValid(members.length && members.includes(choice) && new Set(members).size === members.length, 'group-members', i)
    selectors.set(group.name, { members, choice, index: i })
  }
  const seen = new Set()
  const settled = new Set()
  function visit(name) {
    if (settled.has(name) || !selectors.has(name)) return
    const group = selectors.get(name)
    requireValid(!seen.has(name), 'group-cycle', group.index)
    seen.add(name)
    for (const member of group.members) {
      requireValid(known(member), 'group-members', group.index)
      visit(member)
    }
    seen.delete(name)
    settled.add(name)
  }
  for (const name of selectors.keys()) visit(name)
  const defaultTarget = defaultTargetFor(config)
  requireValid(known(defaultTarget), 'selection-invalid')
  const routes = new Map()
  for (const [i, binding] of list(bindings, 512, 'binding-limit').entries()) {
    const url = typeof binding?.origin === 'string' && URL.parse(binding.origin)
    requireValid(url && ['https:', 'http:'].includes(url.protocol) && url.origin === binding.origin
      && !isLoopbackHost(url.hostname) && !routes.has(url.origin) && known(binding.target), 'binding-invalid', i)
    routes.set(url.origin, binding.target)
  }
  const lines = list(rules, 4096, 'rule-limit').map((line, index) => {
    const compiled = compileLine(line, index, known)
    requireValid(compiled.kind !== 'MATCH' || index === rules.length - 1, 'match-last', index)
    return compiled
  })
  const resolve = target => {
    let node = target
    while (selectors.has(node)) node = selectors.get(node).choice
    return node
  }
  const decide = (target, reason, rule) => {
    const node = resolve(target)
    const proxied = node === 'DEFAULT' || urls.has(node)
    return { proxied, reason, target, node, ...(rule === undefined ? {} : { rule }) }
  }
  function test(input) {
    const url = typeof input === 'string' ? new URL(input) : input
    const host = normalizeHost(url.hostname)
    if (isLoopbackHost(host)) return decide('DIRECT', 'loopback')
    if (mode === 'direct') return decide('DIRECT', 'direct')
    if (mode === 'global') return decide(defaultTarget, 'global')
    const binding = routes.get(url.origin)
    if (binding) return decide(binding, 'channel', url.origin)
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    for (const entry of lines) if (entry.match(host, port)) return decide(entry.target, 'rule', entry.line)
    return decide('DIRECT', 'unmatched')
  }
  const endpoint = node => {
    if (node !== 'DEFAULT') return urls.get(node)
    requireValid(!isCoreUri(config.proxy), 'node-url')
    return nodeUrl(config.proxy)
  }
  const describe = () => ({
    mode, selected: defaultTarget, rules, nodes: nodes.map(publicNode),
    bindings: bindings.map(({ origin, target }) => ({ origin, target })),
    groups: groups.map(({ name, proxies, selected }) => ({ name, proxies, selected: selected || proxies[0] })),
  })
  return { test, endpoint, describe }
}
