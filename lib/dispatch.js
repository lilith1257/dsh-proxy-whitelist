import { agentOptions, compilePolicy, PolicyError } from './policy.js'
import { createCore } from './core.js'
import { isCoreUri } from './protocol.js'
import { isLoopbackHost } from './rules.js'

/** Named routes are strict. Only an explicit DSH directive may reuse the Host's upstream policy. */
export function createPolicyDispatcher({ config, previous, direct, ProxyAgent, mark, coreOptions }) {
  let policy
  let error
  try {
    policy = compilePolicy(config)
  } catch (cause) {
    // An invalid hand-edited profile must not silently send requests to a different network.
    error = cause instanceof PolicyError ? cause.message : 'policy-invalid'
    policy = {
      test(input) {
        const url = typeof input === 'string' ? new URL(input) : input
        const node = isLoopbackHost(url.hostname) ? 'DIRECT' : 'REJECT'
        return { proxied: false, node, target: node, reason: 'invalid-policy' }
      },
      describe: () => ({ mode: config.mode, error }),
    }
  }
  const stats = { proxied: 0, direct: 0, inherited: 0, rejected: 0, byNode: Object.create(null) }
  const agents = new Map()
  const core = !error && config.nodes?.some(n => isCoreUri(n.url)) ? createCore(config.nodes, coreOptions) : undefined
  const coreUris = new Map()
  let closed = false
  const release = async (destroy, cause) => {
    closed = true
    const owned = [...agents.values()]
    agents.clear()
    await Promise.allSettled(owned.map(agent => destroy ? agent.destroy(cause) : agent.close()))
    await core?.close()
    coreUris.clear()
  }
  return {
    [mark]: true, previous, stats, policy, error,
    coreStatus: () => core?.status(),
    coreEndpoint: name => core?.endpoint(name),
    dispatch(options, handler) {
      if (closed) throw new Error('DSH proxy policy is closed')
      const { node } = policy.test(options.origin)
      if (node === 'REJECT') {
        stats.rejected++
        throw new Error('Request rejected by DSH proxy policy')
      }
      if (node === 'DIRECT') {
        stats.direct++
        return direct.dispatch(options, handler)
      }
      if (node === 'DSH') {
        stats.inherited++
        return previous.dispatch(options, handler)
      }
      const uri = policy.endpoint(node)
      stats.proxied++
      stats.byNode[node] = (stats.byNode[node] ?? 0) + 1
      if (!isCoreUri(uri)) {
        if (!agents.has(node)) agents.set(node, new ProxyAgent(agentOptions(uri)))
        return agents.get(node).dispatch(options, handler)
      }
      // The first request waits for the authenticated loopback listener. Never fall back to the Host.
      core.endpoint(node).then(endpoint => {
        if (closed) throw new Error('DSH proxy policy is closed')
        if (endpoint !== coreUris.get(node)) {
          void agents.get(node)?.close().catch(() => {})
          agents.set(node, new ProxyAgent(agentOptions(endpoint)))
          coreUris.set(node, endpoint)
        }
        agents.get(node).dispatch(options, handler)
      }).catch(error => {
        if (handler.onResponseError) handler.onResponseError(null, error)
        else handler.onError?.(error)
      })
      return true
    },
    close: () => release(false),
    destroy: cause => release(true, cause),
  }
}
