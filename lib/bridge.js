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
 * Build this plugin's route table.
 *
 * @param deps - `{ entryId, version, config, status, test(url), reload() }`:
 *   - `entryId` → the profile row id this plugin was composed under, which is
 *     also the settings namespace the card's form binds to.
 *   - `version` → the build's version, so the card can print what is loaded.
 *   - `config()` → the live, normalized plugin config.
 *   - `status()` → the router's own report (installed, note, rules, counters).
 *   - `test(url)` → the routing decision one URL would get.
 *   - `reload()` → re-run the reconcile now, so a just-saved proxy address is
 *     probed without waiting for the next 30 s tick.
 *   - `channels()` → the provider routes this deployment already has, so the
 *     card can offer them as checkboxes instead of asking the reader to type a
 *     host name. That is the difference between a card someone configures and
 *     one they open twice and give up on.
 * @returns the `{ kind, path, handler }` routes to hand to `webServer.register`.
 */
export function makeBridgeRoutes(deps) {
  const route = (path, handler) => ({
    kind: 'exact',
    path: `${BRIDGE_PREFIX}${path}`,
    handler: async (req, res) => {
      if (!isLoopbackRequest(req)) {
        sendJson(res, 403, { ok: false, code: 'loopback-only', message: 'this endpoint answers loopback requests only' })
        return
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, code: 'method-not-allowed', message: 'use POST' })
        return
      }
      try {
        const body = await readJsonBody(req)
        if (body === undefined) {
          sendJson(res, 400, { ok: false, code: 'malformed-request', message: 'expected a JSON object body' })
          return
        }
        const result = await handler(body)
        sendJson(res, 200, result.ok === false ? result : { ok: true, value: result })
      } catch (error) {
        sendJson(res, 200, {
          ok: false,
          code: typeof error?.code === 'string' ? error.code : 'internal',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    },
  })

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
        config: { ...config, proxy: redactProxyUri(config?.proxy) },
        status,
      }
    }),
    route('/test', async (body) => {
      const url = typeof body.url === 'string' ? body.url.trim() : ''
      if (url === '') return { ok: false, code: 'no-url', message: 'give a full URL, e.g. https://api.example.com/v1' }
      return deps.test(url)
    }),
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