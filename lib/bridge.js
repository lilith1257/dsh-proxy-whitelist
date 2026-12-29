/**
 * The loopback bridge the settings card talks to.
 *
 * Why a bridge and not the card's own controls: the card must show things the
 * browser half cannot read — the live routing decision, the installed dispatcher,
 * whether the proxy address is actually accepting connections, and how many
 * requests each path has carried. A card that could only edit text fields would
 * make the reader test their own configuration by hand, one model call at a
 * time; this one answers "is it working?" from the same process that decides.
 *
 * Every route is gated on the request having come from this machine: the
 * harness serves this on the same loopback port as the GUI, and an endpoint that
 * reveals the proxy address (which may carry credentials) must not answer a
 * page from anywhere else.
 *
 * @module dsh-proxy-whitelist/bridge
 */

import { redactProxyUri } from './router.js'
import { publicPolicy } from './profile.js'
import { isLoopbackHost } from './rules.js'

/** The namespace every route lives under. */
export const BRIDGE_PREFIX = '/api/dsh-proxy-whitelist'

/** Largest request body accepted; every request here is a small JSON object. */
export const MAX_BODY_BYTES = 64 * 1024

/** Peer addresses that mean "this machine". */
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/** Host header names that mean "this machine". */
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * Whether one request came from the machine itself.
 *
 * @param req - the Node request.
 * @returns true only when the peer, the `Host` header and any `Origin` all
 *   agree on loopback.
 */
export function isLoopbackRequest(req) {
  const address = req?.socket?.remoteAddress
  if (typeof address !== 'string' || !LOOPBACK_ADDRESSES.has(address)) return false
  const host = req?.headers?.host
  if (typeof host !== 'string') return false
  let parsed
  try {
    parsed = new URL(`http://${host}`)
  } catch {
    return false
  }
  if (!LOOPBACK_HOSTNAMES.has(parsed.hostname)) return false
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === parsed.host
  } catch {
    return false
  }
}

/** Send one JSON response. */
export function sendJson(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

/**
 * Read a JSON request body, or `undefined` when it is absent, oversized or
 * unparseable — one answer for every way a request can fail to be well formed.
 */
export async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) return undefined
    chunks.push(chunk)
  }
  if (size === 0) return {}
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * Read the same settings paths as the rc.2 model editor. A provider may live
 * in a shared dictionary or in its own profile row. The directory also lists
 * dormant providers, which should never populate an empty whitelist.
 */
export function readChannels(settings, llm) {
  const sections = new Map((settings?.describe({ redactSecrets: true }) ?? []).map(d => [d.ns, d.value]))
  const profiles = new Map()
  for (const [key, profile] of Object.entries(sections.get('llm-pi-ai')?.providers ?? {})) {
    profiles.set(key, { profile })
  }
  for (const entry of llm?.listConfigurableProviders?.() ?? []) {
    const profile = entry.settingsPath.reduce((value, key) =>
      value && Object.hasOwn(value, key) ? value[key] : undefined, sections.get(entry.settingsNs))
    if (profile && typeof profile === 'object') profiles.set(entry.provider, { profile, entry })
  }

  // QQ Groupmate's independent API providers bypass the DSH model directory.
  // They still use this process's fetch dispatcher, so offer them for selection.
  const custom = sections.get('qq-groupmate')?.apiProviders
  for (const provider of Array.isArray(custom) ? custom : []) {
    if (typeof provider?.id !== 'string' || !provider.id.trim()) continue
    const key = 'qq-groupmate/' + provider.id.trim()
    profiles.set(key, { profile: { baseURL: provider.baseUrl, displayName: 'QQ · ' + provider.id.trim() } })
  }

  const byHost = new Map()
  for (const [key, { profile, entry }] of profiles) {
    const base = (typeof profile?.baseURL === 'string' && profile.baseURL.trim()) || entry?.defaultBaseURL
    if (typeof base !== 'string' || !URL.canParse(base)) continue
    const url = new URL(base)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
    const host = url.hostname.replace(/\.$/, '')
    if (isLoopbackHost(host)) continue
    const label = (typeof profile?.displayName === 'string' && profile.displayName.trim()) || entry?.displayName || key
    const models = Array.isArray(profile?.models) ? profile.models.length : 0
    const existing = byHost.get(host)
    if (existing) {
      existing.keys.push(key)
      if (!existing.origins.includes(url.origin)) existing.origins.push(url.origin)
      existing.models += models
      if (existing.label === existing.key && label !== key) existing.label = label
    } else {
      // The card only needs a host. Never return credentials or a provider's query string.
      byHost.set(host, { key, host, label, models, keys: [key], origins: [url.origin] })
    }
  }
  return [...byHost.values()].sort((a, b) => a.host.localeCompare(b.host))
}

/** One operation per endpoint, shared by the local WebServer and the authenticated shell. */
export function makeBridgeRoutes(deps) {
  const route = (suffix, handler) => {
    const invoke = async (stream, signal) => {
      try {
        const body = await readJsonBody(stream ?? [], suffix === '/policy' ? 1024 * 1024 : MAX_BODY_BYTES)
        if (body === undefined) {
          return [400, { ok: false, code: 'malformed-request', message: 'expected a JSON object body' }]
        }
        const result = await handler(body, signal)
        return [200, result.ok === false ? result : { ok: true, value: result }]
      } catch (error) {
        return [200, {
          ok: false,
          code: typeof error?.code === 'string' ? error.code : 'internal',
          message: error instanceof Error ? error.message : String(error),
        }]
      }
    }
    return {
      kind: 'exact',
      path: BRIDGE_PREFIX + suffix,
      async handler(req, res, peer) {
        if (!isLoopbackRequest(req)) {
          sendJson(res, 403, { ok: false, code: 'loopback-only', message: 'this endpoint answers loopback requests only' })
          return
        }
        if (peer?.principal?.kind !== 'owner') {
          sendJson(res, 403, { ok: false, code: 'owner-only', message: 'owner access required' })
          return
        }
        if (req.method !== 'POST') {
          sendJson(res, 405, { ok: false, code: 'method-not-allowed', message: 'use POST' })
          return
        }
        const controller = new AbortController()
        const cancel = () => controller.abort()
        res.once?.('close', cancel)
        try {
          const answer = await invoke(req, controller.signal)
          if (!res.destroyed) sendJson(res, ...answer)
        } finally {
          res.off?.('close', cancel)
        }
      },
      async fetch(request) {
        // Connection.fetch enforces POST and owner access before dispatch.
        const [status, payload] = await invoke(request.body, request.signal)
        return Response.json(payload, { status, headers: { 'Cache-Control': 'no-store' } })
      },
    }
  }

  return [
    route('/describe', async () => {
      const status = deps.status()
      const config = deps.config()
      // The proxy URL may carry credentials, and this endpoint is the one place
      // the card reads it. `status.proxy` is redacted by the router; the raw
      // config value would have leaked the password around that.
      return {
        entryId: deps.entryId ?? '',
        version: deps.version ?? '',
        config: { ...config, ...publicPolicy(config), proxy: redactProxyUri(config?.proxy) },
        status,
      }
    }),
    route('/policy', (body, signal) => deps.policy(body, signal)),
    route('/node', (body, signal) => deps.checkNode(body.name, signal)),
    route('/test', async (body) => {
      const url = typeof body.url === 'string' ? body.url.trim() : ''
      if (url === '') return { ok: false, code: 'no-url', message: 'give a full URL, e.g. https://api.example.com/v1' }
      return deps.test(url)
    }),
    route('/probe', (body, signal) => deps.probe(body.origin, signal)),
    route('/reload', async () => {
      await deps.reload()
      return { status: deps.status() }
    }),
    route('/channels', async () => {
      const found = typeof deps.channels === 'function' ? await deps.channels() : []
      return { channels: Array.isArray(found) ? found : [] }
    }),
  ]
}
