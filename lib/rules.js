/**
 * Which outbound host goes through the proxy, and which stays direct.
 *
 * The matcher is deliberately small and total: every URL either matches one of
 * the user's rules or it does not, and anything that is not explicitly listed
 * stays direct. A whitelist that fails open is not a whitelist, so every
 * ambiguous input below resolves to "direct" rather than to "proxy".
 *
 * ## Rule syntax
 *
 * | Written as          | Matches                                        |
 * | ------------------- | ---------------------------------------------- |
 * | `api.example.com`   | exactly that host                              |
 * | `.example.com`      | the apex and every subdomain, any depth        |
 * | `*.example.com`     | every subdomain, any depth, but not the apex   |
 * | `10.0.0.0/8`        | an IPv4 network (a bare IP is an exact match)  |
 * | `::1` / `::1/128`   | an IPv6 address or network                     |
 *
 * An optional `:port` suffix narrows a rule to one port; a rule without a port
 * matches every port. Matching is case-insensitive and ignores a trailing dot,
 * because DNS does: `API.Example.com.` and `api.example.com` are one host.
 *
 * @module dsh-proxy-whitelist/rules
 */

/** Hosts that must never be tunneled, whatever the rules say. */
const LOOPBACK = new Set(['localhost', 'localhost.localdomain', 'ip6-localhost'])

/**
 * Parse one IPv4 dotted-quad into a 32-bit unsigned integer.
 *
 * @returns the address, or undefined when the text is not a dotted quad.
 */
function ipv4ToInt(text) {
  const parts = String(text).split('.')
  if (parts.length !== 4) return undefined
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined
    const octet = Number(part)
    if (octet > 255) return undefined
    value = value * 256 + octet
  }
  return value >>> 0
}

/**
 * Whether a host is an IPv4 literal inside one of the ranges the OS reserves.
 * Such traffic is never routed, in either direction: it cannot leave the machine,
 * and a local proxy client is the most likely thing behind 127.0.0.1.
 */
function isReservedIpv4(value) {
  if (value === undefined) return false
  const first = value >>> 24
  const second = (value >>> 16) & 0xff
  if (first === 127) return true // loopback
  if (first === 0) return true // "this network"
  if (first === 169 && second === 254) return true // link-local
  return false
}

/**
 * The IPv4 address carried inside an IPv4-mapped IPv6 literal, or undefined.
 *
 * Why this exists: `new URL('http://[::ffff:127.0.0.1]/')` canonicalizes the
 * host to `[::ffff:7f00:1]`, and a socket to that address is a socket to
 * 127.0.0.1. Without this, the loopback exemption below — the one rule that
 * keeps the harness's own traffic off the proxy — has a spelling it does not
 * recognize, and a `*` include rule would tunnel it.
 */
function mappedIpv4(host) {
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
  if (hex !== null) return ((parseInt(hex[1], 16) * 65536) + parseInt(hex[2], 16)) >>> 0
  const dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(host)
  return dotted === null ? undefined : ipv4ToInt(dotted[1])
}

/**
 * Strip the brackets a URL keeps around an IPv6 literal and the trailing dot
 * DNS allows, then lowercase: after this, one host has one spelling.
 */
export function normalizeHost(host) {
  let value = String(host ?? '').trim().toLowerCase()
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1)
  if (value.endsWith('.')) value = value.slice(0, -1)
  return value
}

/**
 * Whether the host is loopback or otherwise unroutable, and therefore never
 * proxied — the harness talks to its own Web UI and MCP servers over these.
 */
export function isLoopbackHost(host) {
  const value = normalizeHost(host)
  if (value === '') return false
  if (LOOPBACK.has(value) || value.endsWith('.localhost')) return true
  if (value === '::1' || value === '0:0:0:0:0:0:0:1') return true
  // The unspecified address, IPv6's counterpart of 0.0.0.0: "this machine".
  if (value === '::' || value === '0:0:0:0:0:0:0:0') return true
  if (isReservedIpv4(ipv4ToInt(value))) return true
  // ::ffff:127.0.0.1 is 127.0.0.1 wearing IPv6 clothes, and it connects there.
  if (isReservedIpv4(mappedIpv4(value))) return true
  // IPv6 link-local (fe80::/10): the same "never leaves this link" property the
  // IPv4 branch above treats as unroutable.
  if (/^fe[89ab][0-9a-f]:/.test(value)) return true
  return false
}

/**
 * Compile one written rule.
 *
 * @param raw - the rule text as the user typed it.
 * @returns the compiled rule, or undefined for an empty/ignorable entry.
 * @throws {TypeError} when the rule is non-empty and cannot be understood —
 *   a typo must be reported where it was written, not silently ignored.
 */
export function compileRule(raw) {
  let text = String(raw ?? '').trim()
  if (text === '') return undefined

  // A port narrows the rule; peel it before looking at the host so that
  // "[::1]:8080" and "example.com:443" both work.
  let port
  const bracket = /^\[(.+)\](?::(\d{1,5}))?$/.exec(text)
  if (bracket !== null) {
    text = bracket[1]
    port = bracket[2] === undefined ? undefined : Number(bracket[2])
  } else {
    const withPort = /^(.*):(\d{1,5})$/.exec(text)
    if (withPort !== null && !withPort[1].includes(':')) {
      text = withPort[1]
      port = Number(withPort[2])
    }
  }
  if (port !== undefined && (port < 1 || port > 65535)) {
    throw new TypeError(`port out of range in rule "${String(raw).trim()}"`)
  }
  text = text.toLowerCase()
  if (!text.includes('/') && !text.includes(':') && text.length > 1 && text !== '*.') text = text.replace(/\.$/, '')

  // `text` is what every report prints: describe().include, the note, the card's
  // "active rules" row. A rule without it shows up as `null` there, which reads
  // as a bug in the plugin rather than as "everything not loopback".
  if (text === '*') return { kind: 'any', port, text: String(raw).trim() }
  if (text.includes('://')) throw new TypeError(`rule "${String(raw).trim()}" must name a host, not a URL`)

  // IPv4 network, "10.0.0.0/8" or a bare address.
  const slash = text.lastIndexOf('/')
  if (slash !== -1 && !text.includes(':')) {
    const base = ipv4ToInt(text.slice(0, slash))
    const prefix = text.slice(slash + 1)
    const bits = /^\d{1,2}$/.test(prefix) ? Number(prefix) : NaN
    if (base !== undefined && Number.isInteger(bits) && bits >= 0 && bits <= 32) {
      return { kind: 'cidr', base, bits, port, text: String(raw).trim() }
    }
    throw new TypeError(`rule "${String(raw).trim()}" is neither a host nor an IPv4 network`)
  }
  const bareIpv4 = ipv4ToInt(text)
  if (bareIpv4 === undefined && /^\d+(?:\.\d+){3}$/.test(text)) {
    throw new TypeError(`rule "${String(raw).trim()}" is not a valid IPv4 address`)
  }
  if (bareIpv4 !== undefined) return { kind: 'cidr', base: bareIpv4, bits: 32, port, text: String(raw).trim() }

  // IPv6 literal. Only a single address is supported: a prefix rule would need
  // full expansion to match, and one that compiles but can never match is the
  // kind of silent nothing this module exists to avoid.
  if (text.includes(':')) {
    const [addr, bitsText, extra] = text.split('/')
    const bits = bitsText === undefined ? 128 : extra === undefined && /^\d{1,3}$/.test(bitsText) ? Number(bitsText) : NaN
    if (!/^[0-9a-f:.]+$/.test(addr) || !Number.isInteger(bits) || bits < 0 || bits > 128) {
      throw new TypeError(`rule "${String(raw).trim()}" is not a valid IPv6 address`)
    }
    if (bits !== 128) {
      throw new TypeError(`rule "${String(raw).trim()}" is an IPv6 prefix; only a single IPv6 address is supported`)
    }
    /**
     * Store the address the way a URL spells it, not the way it was typed.
     *
     * The matcher compares host strings, and `new URL` canonicalizes:
     * `2001:0db8::1` becomes `2001:db8::1`, `::ffff:127.0.0.1` becomes
     * `::ffff:7f00:1`. Keeping the typed form meant the rule compiled, showed
     * up in the card's "active rules", and then matched nothing at all. Round
     * -tripping through URL both canonicalizes and rejects text that is not an
     * address (`1:2:3`, `::::`).
     */
    let canonical
    try {
      canonical = new URL(`http://[${addr}]/`).hostname.replace(/^\[(.*)\]$/, '$1')
    } catch {
      throw new TypeError(`rule "${String(raw).trim()}" is not a valid IPv6 address`)
    }
    return { kind: 'ipv6', addr: canonical, bits, port, text: String(raw).trim() }
  }

  const validHost = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/
  if (text.startsWith('*.')) {
    const suffix = text.slice(2)
    if (!validHost.test(suffix)) throw new TypeError(`rule "${String(raw).trim()}" has an invalid wildcard`)
    return { kind: 'subdomain', suffix, port, text: String(raw).trim() }
  }
  if (text.startsWith('.')) {
    const suffix = text.slice(1)
    if (!validHost.test(suffix)) throw new TypeError(`rule "${String(raw).trim()}" names no host`)
    return { kind: 'suffix', suffix, port, text: String(raw).trim() }
  }
  if (text.includes('*')) throw new TypeError(`rule "${String(raw).trim()}" may only use "*." as a leading wildcard`)
  if (!validHost.test(text)) {
    throw new TypeError(`rule "${String(raw).trim()}" is not a valid host name`)
  }
  return { kind: 'exact', host: text, port, text: String(raw).trim() }
}

/** Whether one compiled rule matches one host (and, when the rule has one, port). */
export function ruleMatches(rule, host, port) {
  if (rule.port !== undefined && port !== undefined && rule.port !== port) return false
  switch (rule.kind) {
    case 'any':
      return true
    case 'exact':
      return host === rule.host
    case 'suffix':
      return host === rule.suffix || host.endsWith(`.${rule.suffix}`)
    case 'subdomain':
      return host.endsWith(`.${rule.suffix}`)
    case 'cidr': {
      const value = ipv4ToInt(host)
      if (value === undefined) return false
      const mask = rule.bits === 0 ? 0 : (0xffffffff << (32 - rule.bits)) >>> 0
      return (value & mask) >>> 0 === (rule.base & mask) >>> 0
    }
    case 'ipv6':
      // IPv6 rules are exact-address matches. Prefix matching over compressed
      // literals needs full expansion, and a wrong answer here would route
      // traffic the user did not list, so a wider rule is reported at startup
      // instead of being guessed at request time.
      return normalizeHost(host) === rule.addr && rule.bits === 128
    default:
      return false
  }
}

/**
 * Build the decision function for one configuration.
 *
 * @param include - host rules that should be proxied.
 * @param exclude - host rules that must stay direct; they win over include.
 * @returns `{ test(url), describe() }` where `test` answers  *   `{ proxied, reason, rule }`.
 * @throws {TypeError} for an unparseable rule, naming the offending text.
 */
export function compileRules(include = [], exclude = [], options = {}) {
  const { loopbackDirect = true, onReject } = options
  const includeRules = []
  const excludeRules = []
  /**
   * One typo must not throw away the rules that do parse.
   *
   * The alternative — letting the first bad entry abort the whole compile — is
   * what this used to do, and its effect was that a single malformed line
   * silently disabled routing for every *other* host the user had listed, with
   * the card still showing them ticked. A rejected entry is reported through
   * `onReject` (the caller logs it and the card shows the reason); the rest
   * keep working.
   */
  const collect = (list, field, into) => {
    for (const [index, raw] of list.entries()) {
      try {
        const rule = compileRule(raw)
        if (rule !== undefined) into.push(rule)
      } catch (error) {
        if (typeof onReject === 'function') onReject({ field, index, raw, error })
      }
    }
  }
  collect(include, 'include', includeRules)
  collect(exclude, 'exclude', excludeRules)

  const test = (url) => {
    const parsed = typeof url === 'string' ? new URL(url) : url
    const host = normalizeHost(parsed.hostname)
    const port = parsed.port === '' ? (parsed.protocol === 'https:' ? 443 : 80) : Number(parsed.port)
    if (host === '') return { proxied: false, reason: 'no-host' }
    if (loopbackDirect && isLoopbackHost(host)) return { proxied: false, reason: 'loopback' }
    for (const rule of excludeRules) {
      if (ruleMatches(rule, host, port)) return { proxied: false, reason: 'exclude', rule: rule.text }
    }
    for (const rule of includeRules) {
      if (ruleMatches(rule, host, port)) return { proxied: true, reason: 'include', rule: rule.text }
    }
    return { proxied: false, reason: 'not-listed' }
  }

  return {
    test,
    describe: () => ({
      include: includeRules.map((rule) => rule.text),
      exclude: excludeRules.map((rule) => rule.text),
      loopbackDirect,
    }),
  }
}
