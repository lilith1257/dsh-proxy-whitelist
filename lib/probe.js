import { Pool, ProxyAgent } from 'undici'
import { agentOptions, compilePolicy } from './policy.js'
import { isCoreUri } from './protocol.js'
import { checkProxyUrl } from './router.js'
import { compileRules } from './rules.js'

// Use an isolated CONNECT tunnel. A failed diagnostic must never fall back to
// direct traffic, replace the live dispatcher, or affect its health counters.
export async function probeUpstream(uri, origin, signal, timeoutMs = 8000) {
  const start = performance.now()
  const deadline = AbortSignal.timeout(timeoutMs)
  const stop = AbortSignal.any([signal, deadline])
  let proxyConnected = false
  let tunnelStatus = null
  let agent
  let tunnel
  const abort = () => {
    tunnel?.destroy()
    void agent?.destroy().catch(() => {})
  }
  const result = (outcome, upstreamStatus = null) => ({
    origin, outcome, proxyConnected, tunnelStatus, upstreamStatus,
    elapsedMs: Math.round(performance.now() - start),
  })
  // Record the actual CONNECT response, including 407, before ProxyAgent
  // translates a rejected tunnel into an exception.
  class DiagnosticPool extends Pool {
    async connect(options) {
      const response = await super.connect({ ...options, signal: stop, headersTimeout: timeoutMs })
      tunnel = response.socket
      tunnelStatus = response.statusCode
      return response
    }
  }
  try {
    stop.throwIfAborted()
    agent = new ProxyAgent({
      ...agentOptions(uri), connectTimeout: timeoutMs,
      clientFactory(url, options) {
        const pool = new DiagnosticPool(url, { ...options, connections: 1 })
        pool.on('connect', () => { proxyConnected = true })
        return pool
      },
    })
    stop.addEventListener('abort', abort, { once: true })
    // HEAD at the origin root carries no model credentials, query, or body.
    // Dispatcher.request does not follow redirects.
    const response = await agent.request({
      origin, path: '/', method: 'HEAD', signal: stop, headersTimeout: timeoutMs,
    })
    await response.body.dump()
    if (uri.startsWith('socks5:')) proxyConnected = true
    return result('response', response.statusCode)
  } catch (error) {
    if (signal.aborted) return result('cancelled')
    if (uri.startsWith('socks5:') && /authentication/i.test(error?.message)) return result('proxy-auth')
    if (tunnelStatus === 407) return result('proxy-auth')
    if (tunnelStatus !== null && tunnelStatus !== 200) return result('tunnel-refused')
    const code = String(error?.code ?? '')
    if (deadline.aborted || /TIMEOUT/.test(code)) return result('timeout')
    if (/TLS|CERT|SELF_SIGNED|UNABLE_TO_VERIFY|SSL/.test(code)) {
      return result(tunnelStatus === 200 || uri.startsWith('socks5:') ? 'upstream-tls' : 'proxy-tls')
    }
    return result(tunnelStatus === 200 ? 'upstream-error' : 'proxy-error')
  } finally {
    stop.removeEventListener('abort', abort)
    await agent?.destroy().catch(() => {})
  }
}

/** Owner-triggered checks may target only a saved, selected model origin. */
export function createUpstreamProbe(getConfig, channels, coreEndpoint) {
  let active
  const cancel = () => active?.abort()
  async function run(origin, signal) {
    const refuse = code => ({ ok: false, code, message: code })
    if (active) return refuse('probe-busy')
    if (typeof origin !== 'string' || !channels().some(channel => channel.origins.includes(origin))) {
      return refuse('unknown-channel')
    }
    const config = getConfig()
    let uri
    let node
    if (!config.enabled) return refuse('not-selected')
    if (config.mode && config.mode !== 'whitelist') {
      try {
        const policy = compilePolicy(config)
        const route = policy.test(origin)
        if (!route.proxied) return refuse('not-selected')
        node = route.node
        uri = policy.endpoint(node)
      } catch { return refuse('invalid-proxy') }
    } else {
      uri = checkProxyUrl(config.proxy).uri
      if (!uri) return refuse('invalid-proxy')
      let invalidExclude = false
      const rules = compileRules(config.include, config.exclude, {
        onReject({ field }) { if (field === 'exclude') invalidExclude = true },
      })
      if (invalidExclude || !rules.test(origin).proxied) return refuse('not-selected')
    }
    active = new AbortController()
    try {
      const stop = signal ? AbortSignal.any([signal, active.signal]) : active.signal
      if (isCoreUri(uri)) {
        try { uri = await coreEndpoint?.(node) } catch (error) {
          return refuse(error.code === 'core-missing' ? 'core-missing' : 'core-failed')
        }
        if (!uri) return refuse('core-failed')
      }
      const result = await probeUpstream(uri, origin, stop)
      return node ? { ...result, node } : result
    } finally {
      active = undefined
    }
  }
  return { run, cancel }
}
