import { lookup } from 'node:dns/promises'
import { get } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { promisify } from 'node:util'
import { brotliDecompress, gunzip, inflate } from 'node:zlib'
import { parseDocument } from 'yaml'
import { defaultTargetFor } from './policy.js'
import { decodeBase64, isCoreUri, PolicyError, protocolNode } from './protocol.js'
import { isLoopbackHost } from './rules.js'

const LIMIT = 2 * 1024 * 1024
const decoders = new Map([['gzip', promisify(gunzip)], ['br', promisify(brotliDecompress)], ['deflate', promisify(inflate)]])
const refuse = code => { throw new PolicyError(code) }
const blocked = new BlockList()
for (const [ip, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(ip, prefix)
for (const [ip, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]]) blocked.addSubnet(ip, prefix, 'ipv6')
const public6 = new BlockList()
public6.addSubnet('2000::', 3, 'ipv6')

export function publicAddress(ip) {
  if (isIP(ip) === 4) return !blocked.check(ip)
  return isIP(ip) === 6 && public6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6')
}
export function subscriptionUrl(value) {
  if (typeof value !== 'string' || !/^https:\/\//i.test(value) || value.length > 8192 ||
    /[\x00-\x20\\#]|\$\{/.test(value)) refuse('subscription-url')
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.port === '0') refuse('subscription-url')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isLoopbackHost(host) || (isIP(host) && !publicAddress(host))) refuse('subscription-address')
  return url
}

export function checkedLookup(resolve = lookup) {
  return (host, opts, done) => {
    resolve(host, { all: true }).then(records => {
      if (!records.length || records.some(r => !publicAddress(r.address))) {
        done(new PolicyError('subscription-address'))
      } else if (opts.all) done(null, records)
      else done(null, records[0].address, records[0].family)
    }, () => done(new PolicyError('subscription-network')))
  }
}

async function collect(res) {
  if (+res.headers['content-length'] > LIMIT) refuse('subscription-size')
  const chunks = []
  let size = 0
  for await (const chunk of res) {
    size += chunk.length
    if (size > LIMIT) refuse('subscription-size')
    chunks.push(chunk)
  }
  let bytes = Buffer.concat(chunks)
  const encoding = res.headers['content-encoding']?.toLowerCase()
  if (encoding && encoding !== 'identity') {
    if (!decoders.has(encoding)) refuse('subscription-format')
    try { bytes = await decoders.get(encoding)(bytes, { maxOutputLength: LIMIT }) }
    catch (error) { refuse(error.code === 'ERR_BUFFER_TOO_LARGE' ? 'subscription-size' : 'subscription-format') }
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

/** Direct HTTPS only. Validate the DNS answers used by the socket and never forward a token across origins. */
export async function downloadSubscription(link, signal, { request = get, timeout = 12000 } = {}) {
  let url = subscriptionUrl(link)
  const deadline = AbortSignal.timeout(timeout)
  const stop = signal ? AbortSignal.any([deadline, signal]) : deadline
  try {
    for (let i = 0; i <= 3; i++) {
      stop.throwIfAborted()
      const res = await new Promise((resolve, reject) => {
        request(url, {
          agent: false, signal: stop, lookup: checkedLookup(), rejectUnauthorized: true,
          headers: { 'User-Agent': 'Clash.Meta DSH-Proxy', Accept: 'text/yaml, text/plain, */*', 'Accept-Encoding': 'gzip, br, deflate' },
        }, resolve).once('error', reject)
      })
      try {
        if (res.statusCode === 200) return await collect(res)
        if (![301, 302, 303, 307, 308].includes(res.statusCode) || !res.headers.location) refuse('subscription-http')
        const next = subscriptionUrl(new URL(res.headers.location, url).href)
        if (next.origin !== url.origin) refuse('subscription-redirect')
        url = next
      } finally { res.destroy() }
    }
    refuse('subscription-redirect')
  } catch (error) {
    if (stop.aborted) refuse(signal?.aborted ? 'cancelled' : 'subscription-timeout')
    if (error instanceof PolicyError) throw error
    refuse('subscription-network')
  }
}

function labelFor(name, i) {
  if (typeof name !== 'string' || !name.trim() || name.includes('://')) return 'Node ' + (i + 1)
  const clean = name.replace(/[@,\\\x00-\x1f\x7f]|\$\{/g, ' ').slice(0, 78).trim()
  return !clean || ['DEFAULT', 'DIRECT', 'DSH', 'REJECT', 'constructor', '__proto__', 'prototype'].includes(clean)
    ? 'Node ' + (i + 1) : clean
}
function unique(name, taken) {
  let candidate = name
  for (let i = 2; taken.has(candidate); i++) candidate = name + ' (' + i + ')'
  taken.add(candidate)
  return candidate
}
export function linkList(input) {
  let text = input.trim()
  if (/^[a-z0-9=+/_\s-]+$/i.test(text)) {
    try { text = decodeBase64(text).trim() } catch { return undefined }
  }
  const lines = text.split(/\r?\n/).map(v => v.trim()).filter(v => v && !v.startsWith('#'))
  return lines.some(v => /^[a-z][a-z0-9+.-]*:\/\//i.test(v)) ? lines : undefined
}

/** Import outbounds only. Remote groups, rules, DNS, listener and provider options have no authority over DSH. */
export function subscriptionNodes(input, parseNode) {
  if (typeof input !== 'string' || Buffer.byteLength(input) > LIMIT) refuse('subscription-size')
  const links = linkList(input)
  let rows = links
  if (!rows) {
    try {
      const doc = parseDocument(input, { prettyErrors: false, logLevel: 'silent', strict: true, schema: 'core' })
      if (doc.errors.length || doc.warnings.length) refuse('subscription-format')
      rows = doc.get('proxies')?.toJS(doc, { maxAliasCount: 0 })
    } catch { refuse('subscription-format') }
  }
  if (!Array.isArray(rows) || !rows.length || rows.length > 4096) refuse('subscription-format')
  const nodes = []
  const names = new Set()
  let skipped = 0
  for (const [i, row] of rows.entries()) {
    let node
    try {
      if (links && !isCoreUri(row)) throw new PolicyError('node-unsupported')
      node = links ? protocolNode(row, i) : parseNode(row, i)
    } catch { skipped++; continue }
    const name = unique(labelFor(node.name, i), names)
    nodes.push({ name, url: node.url })
    if (nodes.length > 256) refuse('node-limit')
  }
  if (!nodes.length) refuse('subscription-empty')
  return { nodes, skipped }
}

// Keep local nodes, rules, group choices and renamed subscription entries across a manual refresh.
export function mergeSubscription(config, incoming) {
  const existing = config.nodes ?? []
  const manual = existing.filter(n => !n.subscriptionName)
  const managed = new Map(existing.filter(n => n.subscriptionName).map(n => [n.subscriptionName, n.name]))
  const labels = new Set([...manual.map(n => n.name), ...(config.groups ?? []).map(g => g.name), ...managed.values()])
  const nodes = [...manual]
  for (const { name: key, url } of incoming) {
    const name = managed.get(key) ?? unique(key, labels)
    managed.delete(key)
    nodes.push({ name, url, subscriptionName: key })
  }
  if (nodes.length > 256) refuse('node-limit')
  // Keep the active route even when the previous selection was implicit. A removed global
  // target remains visible as a missing reference so saving requires an explicit replacement.
  const mode = config.mode || 'whitelist'
  const removedSelection = [...managed.values()].includes(config.selected)
  const policy = {
    mode,
    selected: mode === 'global' ? defaultTargetFor(config) : removedSelection ? '' : config.selected || '',
    groups: config.groups ?? [], rules: config.rules ?? [], bindings: config.bindings ?? [], nodes,
  }
  return { policy, removed: managed.size }
}
