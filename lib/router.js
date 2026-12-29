/** Own only this Host's undici slot. The original dispatcher belongs to DSH.
 * Whitelist mode has its original health fallback. Explicit named routes never fall back.
 */

import { createConnection } from 'node:net'

import { createRouteDispatcher } from '@deepseek-ai/dsh-http-proxy'
import { createPolicyDispatcher } from './dispatch.js'
import { POLICY_KEYS } from './policy.js'
import { compileRules } from './rules.js'

/** How long a liveness probe may take before the proxy counts as gone. */
const PROBE_TIMEOUT_MS = 1500

/** How often an installed router re-checks the proxy and its rules. */
export const REPROBE_INTERVAL_MS = 30_000

/**
 * Consecutive failed liveness probes before routing falls back to direct.
 *
 * Replacing the global dispatcher drops every in-flight request, so a single
 * dropped SYN must not be treated as an outage. Three intervals is roughly a
 * minute and a half: long enough to ride out a proxy client restart, short
 * enough that a proxy left stopped is still noticed.
 */
export const LIVENESS_FAILURES = 3

/**
 * Whether something accepts TCP connections at the proxy address.
 *
 * @param uri - the proxy URL.
 * @returns `true` only on a completed connection.
 */
export function proxyAlive(uri, signal) {
  let url
  try {
    url = new URL(uri)
  } catch {
    return Promise.resolve(false)
  }
  if (signal?.aborted || (!SUPPORTED_SCHEMES.has(url.protocol) && url.protocol !== 'socks5:') || url.port === '0') return Promise.resolve(false)
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : url.protocol === 'socks5:' ? 1080 : 80))
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1')
  return new Promise((resolve) => {
    const socket = createConnection({ host, port })
    let settled = false
    const done = (alive) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      socket.destroy()
      resolve(alive)
    }
    const cancel = () => done(false)
    const timer = setTimeout(cancel, PROBE_TIMEOUT_MS)
    signal?.addEventListener('abort', cancel, { once: true })
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/** Legacy whitelist endpoints. Named nodes also support SOCKS5. */
const SUPPORTED_SCHEMES = new Set(['http:', 'https:'])

/** Brand on every dispatcher this module installs. */
const ROUTING_MARK = Symbol.for('dsh-proxy-whitelist/routing')

/**
 * Walk past any dispatchers this plugin left in the chain.
 *
 * A new install records `getGlobalDispatcher()` as the path for hosts it does
 * not proxy. When the host mounts a replacement fibre before unloading the old
 * one — the order this plugin's own comments describe — that read lands on the
 * *previous install's* routing dispatcher, and the new install then inherits
 * the old rule set as its "direct" path: hosts the user deleted from the
 * whitelist keep going through the old proxy. Following the brand down to the
 * first foreign dispatcher is what makes "unlisted means direct" true again.
 *
 * @param candidate - whatever sits in the global slot.
 * @returns the first dispatcher that is not one of ours.
 */
export function resolveBaseDispatcher(candidate) {
  /**
   * Walk the chain, then answer "what comes after the last thing of ours".
   *
   * A plain "skip while branded" loop is not enough: another plugin may wrap
   * its dispatcher around ours (an interceptor chain, which is ordinary in the
   * undici ecosystem), and stopping at that unbranded wrapper would hand a
   * later install a base whose tail is still our routing dispatcher — the
   * deleted-rule-keeps-routing bug again, one level deeper. Finding the last
   * branded node and returning its successor handles both shapes.
   */
  const chain = []
  const seen = new Set()
  let node = candidate
  while (node !== undefined && node !== null && !seen.has(node) && chain.length < 32) {
    seen.add(node)
    chain.push(node)
    node = node.previous
  }
  let lastOurs = -1
  for (let index = 0; index < chain.length; index += 1) {
    if (chain[index][ROUTING_MARK] === true) lastOurs = index
  }
  // Nothing of ours in the chain: it is the host's, or another plugin's.
  if (lastOurs === -1) return candidate
  return chain[lastOurs + 1]
}

/**
 * Validate a proxy URL and say why it was refused.
 *
 * @returns `{ uri }` when usable, otherwise `{ error }`.
 */
export function checkProxyUrl(uri) {
  if (typeof uri !== 'string' || uri.trim() === '') return { error: 'no proxy URL is configured' }
  let parsed
  try {
    parsed = new URL(uri.trim())
  } catch {
    return { error: `"${redactProxyUri(uri)}" is not a URL; write http://host:port` }
  }
  if (!SUPPORTED_SCHEMES.has(parsed.protocol)) {
    return { error: 'proxy scheme not supported, use HTTP or HTTPS here, or add a SOCKS5 node in rule mode' }
  }
  if (!/^https?:\/\//i.test(uri.trim()) || parsed.port === '0') return { error: 'invalid proxy address; write http://host:port' }
  if (parsed.hostname === '') return { error: 'proxy URL names no host' }
  // undici's ProxyAgent takes a proxy *origin*, not a URL: a path, query or
  // fragment makes it throw "invalid url". That throw used to escape the
  // reconcile and reject `router.ready` with nobody listening — an unhandled
  // rejection, which kills the process on the next DSH start. Rejecting the
  // value here turns "the whole harness dies" into "the card says why".
  if (parsed.pathname !== '/' || /[?#]/.test(uri)) {
    return { error: `"${redactProxyUri(uri)}" carries a path/query; a proxy is just http://host:port` }
  }
  return { uri: parsed.toString() }
}

/**
 * The same URI with any userinfo replaced by `***`.
 *
 * Why: a proxy URL may carry credentials (`http://user:pass@host:port`), and
 * this module's status is surfaced three ways — the settings card, the
 * model-facing `proxy_status` tool, and `logger.warn` lines. All three are
 * readable by things that should never see a password: the model, the log
 * panel, and anyone looking over a shoulder. The agent still gets the full URI;
 * only what is *reported* is redacted.
 *
 * @param uri - any proxy URI (redacted or not).
 * @returns the URI safe to display.
 */
export function redactProxyUri(uri) {
  const text = String(uri ?? '')
  if (text === '') return text
  try {
    const parsed = new URL(text)
    if (!SUPPORTED_SCHEMES.has(parsed.protocol)) return '[invalid proxy]'
    const mask = parsed.username || parsed.password ? '***@' : ''
    return parsed.protocol + '//' + mask + parsed.host + '/'
  } catch {
    return '[invalid proxy]'
  }
}

/** Peer names that mean "this machine" for a proxy endpoint. */
const LOOPBACK_PROXY_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])

/**
 * Whether a usable proxy URI points at this machine.
 *
 * Remote proxies can read plaintext HTTP requests and CONNECT destinations.
 *
 * @param uri - a URI that already passed {@link checkProxyUrl}.
 * @returns true when the proxy is on this machine.
 */
export function isLocalProxy(uri) {
  try {
    const parsed = new URL(uri)
    const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1')
    if (LOOPBACK_PROXY_HOSTS.has(host)) return true
    // 127.0.0.0/8 — the whole loopback block, not just .0.1
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
    return ipv4 !== null && ipv4[1] === '127'
  } catch {
    return false
  }
}

/**
 * The object undici's `setGlobalDispatcher` accepts, built around a decision
 * function. Kept dependency-free so it can be unit-tested with a fake dispatch.
 *
 * @param deps - `{ previous, proxyAgent, directAgent, decide(url), onRoute }`.
 * @returns the dispatcher.
 */
export function createRoutingDispatcher(deps) {
  const { previous, decide, onRoute } = deps
  // A brand, not a name: a later install reads the global slot and must be able
  // to tell "the host's dispatcher" from "an earlier install of this plugin".
  // Without it, the new install adopts the old routing dispatcher as its
  // *direct* path, and the rules the user just deleted keep routing traffic
  // through a proxy address the user just changed.
  // A getter, not a value: the proxy endpoint can move while this dispatcher
  // stays installed, and the next request must use the new agent.
  const readProxy = typeof deps.proxyAgent === 'function' ? deps.proxyAgent : () => deps.proxyAgent
  const stats = { proxied: 0, direct: 0 }
  return {
    stats,
    [ROUTING_MARK]: true,
    /** The dispatcher this one hands unlisted traffic to; see `resolveBaseDispatcher`. */
    previous,
    dispatch(options, handler) {
      const origin = options?.origin
      const proxyAgent = readProxy()
      let decision
      try {
        decision = decide(origin)
      } catch {
        decision = { proxied: false, reason: 'error' }
      }
      // A whitelisted host normally takes the proxy agent. If that agent is
      // momentarily gone — a reconcile swapping the endpoint, or teardown
      // clearing it — fall back to the direct path rather than failing the
      // request: a model call dying because a health check ran is worse than
      // that one request skipping the proxy.
      let agent = decision.proxied ? proxyAgent : previous
      let fellBack = false
      if ((agent === undefined || typeof agent.dispatch !== 'function') && previous !== undefined
        && typeof previous.dispatch === 'function') {
        agent = previous
        fellBack = true
      }
      if (decision.proxied && !fellBack) stats.proxied += 1
      else stats.direct += 1
      onRoute?.(decision, origin, stats)
      if (agent === undefined || typeof agent.dispatch !== 'function') {
        throw new Error('dsh-proxy-whitelist: no dispatcher is available for this request')
      }
      return agent.dispatch(options, handler)
    },
    // The agent is read through the same getter `dispatch` uses: it may have
    // been swapped or cleared since this dispatcher was built, and a bare
    // identifier here would either be stale or — as it was — undefined.
    close() {
      const agent = readProxy()
      const closing = []
      if (typeof agent?.close === 'function') closing.push(agent.close())
      return Promise.allSettled(closing).then(() => undefined)
    },
    destroy(error) {
      const agent = readProxy()
      const closing = []
      if (typeof agent?.destroy === 'function') closing.push(agent.destroy(error))
      else if (typeof agent?.close === 'function') closing.push(agent.close())
      return Promise.allSettled(closing).then(() => undefined)
    },
  }
}

/**
 * Everything one install owns, so a dispose can undo exactly it.
 *
 * `generation` makes installs independent: a dispose, or a newer install, bumps
 * it, and an in-flight check from an older install drops its result instead of
 * resurrecting a dispatcher after unload.
 */
const state = { generation: 0, installed: undefined, owner: undefined }

/**
 * Resolve a config snapshot into plain values.
 *
 * A `volatile()` field does not arrive as its value: since dsh 0.1.7 the loader
 * hands the plugin a live reference and updates it in place, so the value must
 * be read through `get()` at the moment it is wanted — that read is also what
 * makes a settings edit reach the next request without a remount. Duck-typing
 * the reference keeps the plugin working on a host that hands the plain value.
 *
 * @param config - the resolved composition entry.
 * @returns the settings this module reads.
 */
export function normalizeConfig(config) {
  const live = (value) => (value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value)
  const read = (key) => {
    try {
      return live(config?.[key])
    } catch {
      return undefined
    }
  }
  const list = (value) =>
    Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : typeof value === 'string' && value.trim() !== '' ? value.split(/[\s,]+/) : []
  return {
    ...Object.fromEntries(POLICY_KEYS.map(key => [key, read(key)]).filter(([, value]) => value !== undefined)),
    enabled: read('enabled') !== false,
    proxy: typeof read('proxy') === 'string' ? read('proxy').trim() : '',
    include: list(read('include')),
    exclude: list(read('exclude')),
  }
}

/**
 * Install the routing override.
 *
 * @param configReader - returns the *current* config each time it is called, so
 *   a settings edit reaches the next request without a remount.
 * @param log - status sink (`ctx.logger.info` and friends).
 * @param overrides - test seams: `{ importUndici, probe, intervalMs, now }`.
 * @returns `{ ready, dispose, status() }`.
 */
export function installRouter(configReader, log, overrides = {}) {
  /**
   * Resolve undici from the host's installation when the plugin's own copy is
   * not resolvable.
   *
   * The global dispatcher lives in a process-global symbol, so any undici build
   * in this process can read and replace it — but the module has to be found
   * first. A plugin installed from a local path or a git checkout has no
   * `undici` of its own unless its dependencies are installed; the shipped copy
   * always sits beside the running harness, so probing the host's resolution
   * paths is the fallback that makes the plugin work either way.
   */
  const importUndici = overrides.importUndici ?? (async () => {
    try {
      return await import('undici')
    } catch (error) {
      if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error
    }
    const { createRequire } = await import('node:module')
    const { existsSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { pathToFileURL } = await import('node:url')
    // Two anchors cover both layouts: this module's own location (an installed
    // copy inside the profile, or a linked checkout) and the harness entry point
    // (the CLI/Desktop launcher, whose package tree always carries undici).
    const anchors = [
      import.meta.url,
      ...(process.argv[1] === undefined ? [] : [pathToFileURL(process.argv[1]).href]),
    ].filter((anchor) => anchor.startsWith('file:'))
    const errors = []
    for (const anchor of anchors) {
      let searchPaths
      try {
        searchPaths = createRequire(anchor).resolve.paths('undici') ?? []
      } catch (error) {
        errors.push(String(error?.message ?? error))
        continue
      }
      for (const searchPath of searchPaths) {
        const dir = join(searchPath, 'undici')
        if (!existsSync(join(dir, 'package.json'))) continue
        try {
          return await import(pathToFileURL(join(dir, 'index.js')).href)
        } catch (error) {
          errors.push(String(error?.message ?? error))
        }
      }
    }
    throw new Error(`undici is not resolvable from this plugin or the harness installation (${errors.join('; ') || 'no candidate path'})`)
  })
  const probe = overrides.probe ?? proxyAlive
  const intervalMs = overrides.intervalMs ?? REPROBE_INTERVAL_MS

  state.generation += 1
  const generation = state.generation
  // This install supersedes any earlier one. Recorded so an older install's
  // dispose — a stale fibre unloaded after its replacement mounted — can tell
  // that it no longer owns the global slot, and leaves the live install alone.
  state.owner = generation

  /** What the current install has decided; replaced wholesale on each reconcile. */
  const current = {
    undici: undefined,
    previous: undefined,
    proxyAgent: undefined,
    proxyUri: undefined,
    rules: undefined,
    note: 'not started',
  }

  let timer
  /** Rule rejections already logged, so a 30 s reconcile does not repeat them. */
  const reportedRejects = new Set()
  /** A reload before startup waits until the initial reconcile is available. */
  let reconcileNow

  /**
   * Stop watching and release the agents this install created.
   *
   * `current.undici` and `current.previous` are deliberately kept: the dispose
   * path needs them to put the host's dispatcher back, and a reconcile that is
   * still in flight must not find its own state torn out from under it.
   */
  const stopWatching = async () => {
    state.generation += 1
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
    const agent = current.proxyAgent
    current.proxyAgent = undefined
    current.proxyUri = undefined
    if (agent !== undefined && typeof agent.close === 'function') await Promise.allSettled([agent.close()])
  }

  const applyRules = config => {
    if (!config.enabled) {
      current.rules = undefined
      current.note = 'disabled in settings; using DSH routing'
      return config
    }
    const rejected = []
    try {
      current.rules = compileRules(config.include, config.exclude, {
        // A pasted subscription URL or node secret must never reach logs or status.
        onReject: ({ field, index }) => rejected.push({ field, index }),
      })
    } catch (error) {
      // compileRules no longer throws for one bad entry, but an unexpected
      // failure must still not take the process down.
      current.rules = undefined
      current.note = `rule error: ${error?.message ?? error}`
      log?.warn?.(`[dsh-proxy-whitelist] ${current.note}`)
      return config
    }
    // Report each rejected entry once, naming the text. The rules that parsed
    // stay in force: dropping the whole list over one typo would silently turn
    // off routing for hosts the card still shows as ticked.
    current.rejected = rejected
    for (const { field, index } of rejected) {
      const line = `${field} entry rejected at #${index + 1}, expected a host or network rule`
      if (!reportedRejects.has(line)) {
        reportedRejects.add(line)
        log?.warn?.(`[dsh-proxy-whitelist] ${line}`)
      }
    }
    return config
  }

  const ready = (async () => {
    let undici
    try {
      undici = await importUndici()
    } catch (error) {
      current.note = `undici unavailable (${error?.code ?? error?.name})`
      log?.warn?.(`[dsh-proxy-whitelist] ${current.note}`)
      return current.note
    }
    if (generation !== state.generation) return 'disposed before the proxy check finished'
    const { getGlobalDispatcher, setGlobalDispatcher, ProxyAgent } = undici
    if (typeof setGlobalDispatcher !== 'function' || typeof ProxyAgent !== 'function') {
      current.note = 'this undici build exposes no setGlobalDispatcher/ProxyAgent'
      log?.warn?.(`[dsh-proxy-whitelist] ${current.note}`)
      return current.note
    }

    current.undici = undici
    // Skip past this plugin's own earlier installs: their rules are not the
    // host's direct path, and adopting them would keep a deleted whitelist
    // entry routing through a proxy address the user has since changed.
    // The rc.2 factory uses the supplied environment, without writing proxy settings to the Host or children.
    const direct = await (overrides.createDirect ?? createRouteDispatcher)(new Map())
    if (generation !== state.generation) {
      await direct.close()
      return 'disposed before direct routing was ready'
    }
    current.direct = direct
    const initial = getGlobalDispatcher()
    current.previous = resolveBaseDispatcher(initial)
    // A replacement may start disabled or fail its first health check.
    if (initial?.[ROUTING_MARK] && current.previous) {
      setGlobalDispatcher(current.previous)
      if (state.installed === initial) state.installed = undefined
    }

    /**
     * Put the host's dispatcher back after a period of routing.
     *
     * Every path below that decides "nothing should be proxied" has to come
     * through here: a dispatcher installed earlier keeps deciding with the
     * rules of that earlier reconcile, so leaving it in place would keep
     * routing traffic the current configuration says should go direct.
     */
    const goDirect = () => {
      current.policyKey = undefined
      const agent = current.proxyAgent
      current.proxyAgent = undefined
      current.proxyUri = undefined
      if (agent) void Promise.resolve().then(() => agent.close?.()).catch(() => {})
      if (current.dispatcher === undefined) return
      try {
        // Only take the slot back when this plugin still owns it: another
        // plugin may have installed its own dispatcher since, and restoring
        // ours' predecessor would silently drop that plugin's routing.
        if (getGlobalDispatcher() === current.dispatcher) setGlobalDispatcher(current.previous)
      } catch { /* the host is already tearing down */ }
      if (state.installed === current.dispatcher) state.installed = undefined
      current.dispatcher = undefined
    }

    const reconcile = async () => {
      /**
       * Serial number for this reconcile, checked after the one await below.
       *
       * The generation guard only separates installations; it says nothing
       * about two reconciles of the *same* install racing. They do race — the
       * 30 s timer and a card save both run one, and a probe can take up to
       * 1.5 s. A probe started when the proxy was alive can land after a newer
       * reconcile has already declared it dead and gone direct, and would then
       * reinstall a proxy that is not listening: exactly what
       * LIVENESS_FAILURES exists to prevent.
       */
      const seq = (current.reconcileSeq = (current.reconcileSeq ?? 0) + 1)
      const superseded = () => generation !== state.generation || seq !== current.reconcileSeq
      if (generation !== state.generation) return
      const config = normalizeConfig(configReader())
      current.reachable = undefined
      if (config.enabled && config.mode && config.mode !== 'whitelist') {
        const signature = JSON.stringify(config)
        if (current.policyKey === signature && current.dispatcher === getGlobalDispatcher()) return
        goDirect()
        current.previous = resolveBaseDispatcher(getGlobalDispatcher()) ?? current.previous
        const dispatcher = createPolicyDispatcher({
          config, direct, previous: current.previous, ProxyAgent, mark: ROUTING_MARK, coreOptions: overrides.coreOptions,
        })
        current.rules = dispatcher.policy
        current.rejected = []
        current.failures = 0
        current.failuresUri = undefined
        current.note = dispatcher.error
          ? 'Invalid policy (' + dispatcher.error + '), nonlocal requests blocked'
          : 'DSH · ' + config.mode + ' · ' + (config.nodes?.length ?? 0) + ' node(s)'
        if (dispatcher.error) log?.warn?.('[dsh-proxy-whitelist] ' + current.note)
        setGlobalDispatcher(dispatcher)
        current.dispatcher = state.installed = current.proxyAgent = dispatcher
        current.policyKey = signature
        return
      }
      if (current.policyKey !== undefined) goDirect()
      applyRules(config)
      if (!config.enabled) {
        goDirect()
        // Re-enabling must not inherit the failure count of the session before
        // it was switched off.
        current.failures = 0
        current.failuresUri = undefined
        current.note = 'disabled in settings; using DSH routing'
        return
      }
      const usable = checkProxyUrl(config.proxy)
      if (usable.error !== undefined) {
        goDirect()
        current.note = `${usable.error}; using DSH routing`
        log?.warn?.(`[dsh-proxy-whitelist] ${current.note}`)
        return
      }
      if (config.include.length === 0) {
        goDirect()
        current.note = `no include rules; using DSH routing (proxy ${redactProxyUri(usable.uri)} is idle)`
        return
      }
      if (current.rules === undefined) {
        goDirect()
        // `applyRules` already reported the rule text; the note keeps the
        // status tool honest about which decision is in force.
        current.note = `no usable rules; using DSH routing`
        return
      }
      // Every entry was rejected: there are lines in the settings, but not one
      // rule that compiled. Installing a dispatcher here would route nothing
      // while the panel said "routing active" — go direct and say why instead.
      if (current.rules.describe().include.length === 0) {
        goDirect()
        current.note = `all ${config.include.length} include entry/entries rejected; using DSH routing`
        log?.warn?.(`[dsh-proxy-whitelist] ${current.note}`)
        return
      }
      /**
       * A rejected *exclude* entry is worse than a rejected include one, and the
       * asymmetry is the whole point of this branch.
       *
       * Exclude wins over include, so dropping a malformed exclude line turns a
       * host the user explicitly kept off the proxy into a proxied one — traffic
       * that was meant to stay local (an intranet API, a LAN mirror) leaves the
       * machine. A rejected include only means "that host stays direct", which
       * is the safe direction. Since there is no way to know which hosts the
       * broken line would have covered, routing nothing is the only honest
       * answer: the reader sees "using DSH routing" and fixes the typo.
       */
      const rejectedExclude = (current.rejected ?? []).filter((entry) => entry.field === 'exclude')
      if (rejectedExclude.length > 0) {
        goDirect()
        current.note = `${rejectedExclude.length} exclude entry/entries rejected; using DSH routing until they are fixed`
        log?.warn?.(`[dsh-proxy-whitelist] ${current.note}`)
        return
      }
      // Never send a newly selected host to the previous proxy while checking its replacement.
      if (current.proxyUri !== undefined && current.proxyUri !== usable.uri) goDirect()
      if (!current.dispatcher) current.note = 'checking proxy; using the host dispatcher'
      const alive = await probe(usable.uri)
      // A newer reconcile (or a dispose) has landed while this probe was out;
      // its decision is the current one. Acting on this stale answer would
      // reinstall a proxy that reconcile just took down, or drop a healthy
      // install that one just made.
      if (superseded()) return
      current.reachable = alive
      if (!alive) {
        /**
         * One failed probe is not an outage.
         *
         * A local proxy client restarts, a laptop sleeps, a firewall drops one
         * SYN — all of which answer "not listening" once and then recover.
         * What happens after `goDirect()` is not a quiet fallback: the global
         * dispatcher is replaced, so every request in flight at that moment —
         * a streaming model response included — loses its transport. Requiring
         * a few consecutive failures keeps a single blip from tearing down a
         * live stream, while a genuinely stopped proxy is still found within
         * about a minute and a half.
         */
        // Count against the endpoint being probed, not across all of them: two
        // failures on the proxy the user just replaced must not make the new
        // address look dead on its first probe — that would tear down routing
        // over a single blip, which is exactly what the tolerance is for.
        if (current.failuresUri !== usable.uri) {
          current.failuresUri = usable.uri
          current.failures = 0
        }
        current.failures = (current.failures ?? 0) + 1
        if (!current.dispatcher) {
          current.note = `proxy ${redactProxyUri(usable.uri)} did not answer; using the host dispatcher`
          return
        }
        if (current.failures < LIVENESS_FAILURES) {
          current.note = `proxy ${redactProxyUri(usable.uri)} did not answer; still routing (attempt ${current.failures}/${LIVENESS_FAILURES})`
          return
        }
        goDirect()
        current.note = `proxy ${redactProxyUri(usable.uri)} is not accepting connections; using DSH routing`
        log?.warn?.(`[dsh-proxy-whitelist] ${current.note}`)
        return
      }
      current.failures = 0
      current.failuresUri = usable.uri
      if (current.proxyAgent === undefined || current.proxyUri !== usable.uri) {
        // Constructing the agent is the one step here that can throw on a value
        // `checkProxyUrl` let through (an undici build with a stricter parser,
        // say). Letting that escape would reject `router.ready`, and the host
        // starts that promise with `void` — an unhandled rejection, which ends
        // the process. Degrading to direct keeps a bad setting a bad setting.
        let agent
        try {
          // Undici 8 defaults to forwarding plain HTTP. Preserve CONNECT for both protocols.
          agent = new ProxyAgent({ uri: usable.uri, proxyTunnel: true })
        } catch (error) {
          goDirect()
          current.proxyUri = undefined
          current.note = `proxy "${redactProxyUri(usable.uri)}" was rejected by undici (${error?.code ?? error?.name ?? 'invalid proxy'}); using DSH routing`
          log?.warn?.(`[dsh-proxy-whitelist] ${current.note}`)
          return
        }
        current.proxyUri = usable.uri
        current.proxyAgent = agent
      }
      // Install once per proxy endpoint and keep the decision reading the live
      // state: a re-check that finds nothing changed must not swap the
      // dispatcher out from under in-flight requests, and the proxy agent is
      // swappable on its own when the endpoint moves.
      const ensureDispatcher = () => {
        /**
         * Reuse only while the slot is still ours.
         *
         * The endpoint being unchanged says nothing about whether this
         * dispatcher is still installed: another plugin (\`dsh-http-proxy\` does
         * exactly this when its policy is "none") can call
         * \`setGlobalDispatcher\` with its own agent at any time. Reusing on the
         * URI alone left the plugin permanently unable to recover — every
         * reconcile took the early return, so the whitelist stayed silently
         * off and only an endpoint change brought it back. Checking the slot is
         * what makes the 30 s re-check able to heal that.
         */
        const stillOurs = (() => {
          try {
            return typeof getGlobalDispatcher === 'function' && getGlobalDispatcher() === current.dispatcher
          } catch {
            return false
          }
        })()
        if (current.dispatcher !== undefined && current.dispatcherProxy === usable.uri && stillOurs) {
          return current.dispatcher
        }
        // The host may have replaced its own network policy since our last check.
        if (!stillOurs) current.previous = resolveBaseDispatcher(getGlobalDispatcher()) ?? current.previous
        const created = createRoutingDispatcher({
          previous: current.previous,
          proxyAgent: () => current.proxyAgent,
          decide: (origin) => (current.rules === undefined ? { proxied: false, reason: 'no-rules' } : current.rules.test(origin)),
        })
        setGlobalDispatcher(created)
        state.installed = created
        current.dispatcher = created
        current.dispatcherProxy = usable.uri
        return created
      }
      ensureDispatcher()
      // Report the rules that actually compiled, not the lines that were typed:
      // with a bad entry among good ones the two counts differ, and "proxying 3
      // rule(s)" over an empty rule set is the kind of quiet lie that makes a
      // reader stop believing the panel.
      const active = current.rules.describe().include.length
      const dropped = current.rejected?.length ?? 0
      current.note = dropped === 0
        ? `proxying ${active} rule(s) via ${redactProxyUri(usable.uri)}`
        : `proxying ${active} rule(s) via ${redactProxyUri(usable.uri)}; ${dropped} entry rejected`
      // Say it once: whatever dispatcher the host had installed is now the
      // *direct* path for hosts outside the include rules.
      if (current.inheritedReported !== true) {
        current.inheritedReported = true
        log?.info?.(
          '[dsh-proxy-whitelist] hosts outside the include rules use the dispatcher DSH had installed before this plugin (direct, unless another plugin owns them)',
        )
      }
      /**
       * Only report a routing change, not every re-check.
       *
       * The reconcile runs on a 30 s timer and on every settings edit, but
       * almost every run finds exactly what the previous one did. Logging the
       * same line each time floods the log panel — which the reader is often
       * looking at *because* they are debugging this plugin — and makes the UI
       * redraw on a metronome for no information. The signature is what the
       * line would say; an unchanged signature prints nothing.
       */
      const describe = current.rules.describe()
      const signature = `${current.note}; include=${describe.include.join(', ') || '(none)'}; exclude=${describe.exclude.join(', ') || '(none)'}`
      if (current.reported !== signature) {
        current.reported = signature
        log?.info?.(`[dsh-proxy-whitelist] ${signature}`)
      }
    }

    reconcileNow = async () => {
      if (generation !== state.generation) return
      await reconcile()
    }
    await reconcile()
    if (generation !== state.generation) return current.note

    // Keep watching: the proxy client may be restarted onto another port, or
    // switched off, and the rules are editable at runtime.
    let busy = false
    timer = setInterval(() => {
      if (busy) return
      busy = true
      reconcile()
        .catch(() => { /* the next tick retries */ })
        .finally(() => { busy = false })
    }, intervalMs)
    // Never hold the process open for a health check.
    timer.unref?.()
    return current.note
  })()

  return {
    ready,
    /**
     * Re-run the reconcile now.
     *
     * The card calls this after a save so a proxy address the user just typed is
     * probed and installed immediately, instead of leaving the panel saying
     * "not accepting connections" for up to a re-check interval.
     */
    decide: (url) => current.rules?.test(url),
    coreEndpoint: name => current.dispatcher?.coreEndpoint?.(name),
    reload: () => reconcileNow ? reconcileNow() : ready.then(() => reconcileNow?.()),
    status: () => ({
      // "Installed" has to mean "the slot is still ours", not "we installed it
      // once". Another plugin may have taken the global dispatcher since (it
      // calls setGlobalDispatcher too); reporting installed then would make the
      // card promise routing that no longer happens. The read is guarded because
      // status() is also called from the dispose path, where undici is going.
      installed: current.dispatcher !== undefined && state.installed === current.dispatcher
        && (() => {
          try {
            return current.undici?.getGlobalDispatcher?.() === current.dispatcher
          } catch {
            return false
          }
        })(),
      note: current.note,
      reachable: current.reachable,
      core: current.dispatcher?.coreStatus?.(),
      proxy: current.proxyUri === undefined ? undefined : redactProxyUri(current.proxyUri),
      rules: current.rules?.describe?.(),
      rejected: current.rejected ?? [],
      stats: current.dispatcher?.stats,
    }),
    dispose: async () => {
      const direct = current.direct
      current.direct = undefined
      try {
        await detach()
      } finally {
        await direct?.close()
      }
    },
  }

  async function detach() {
    // A newer install already replaced this one (the host mounts the new
    // fibre before the old one unloads). Tearing down here would put the
    // *stale* predecessor back into the global slot and leave the live
    // install's dispatcher orphaned — the settings card would keep saying
    // "routing active" while every request went direct.
    if (state.owner !== generation) {
      // Not the live install — but still an install that owns a proxy agent
      // and possibly a dispatcher sitting in the chain the live one now uses
      // as its direct path. Stopping the timer alone used to leave both
      // behind: the agent stayed open forever and, because the live install's
      // `previous` pointed at this dispatcher, this generation's rules kept
      // routing requests the user had already removed. Release what is ours
      // and touch nothing that belongs to the live install.
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
      if (current.dispatcher !== undefined && state.installed === current.dispatcher && current.undici !== undefined
        && current.undici.getGlobalDispatcher?.() === current.dispatcher) {
        try {
          current.undici.setGlobalDispatcher(resolveBaseDispatcher(current.previous))
        } catch { /* the host is already tearing down */ }
        state.installed = undefined
      }
      // Release this generation's agent directly instead of through
      // `stopWatching`: that helper bumps the *shared* generation counter,
      // and doing so here would silently freeze the live install's reconcile
      // (its `generation !== state.generation` guard would match forever).
      const staleAgent = current.proxyAgent
      current.proxyAgent = undefined
      current.proxyUri = undefined
      if (staleAgent !== undefined && typeof staleAgent.close === 'function') {
        await Promise.allSettled([staleAgent.close()])
      }
      current.dispatcher = undefined
      current.rules = undefined
      return
    }
    const dispatcher = current.dispatcher
    const undici = current.undici
    const previous = current.previous
    // Detach first, then tear down. `stopWatching` clears the proxy agent, and
    // this dispatcher reads that agent on every request: leaving it installed
    // across the teardown would fail every whitelisted request with "no
    // dispatcher is available" for as long as `agent.close()` takes. Taking
    // the dispatcher out of the global slot first closes that window — after
    // it, every request goes to whatever `previous` was.
    if (dispatcher !== undefined && undici !== undefined && state.installed === dispatcher
      && undici.getGlobalDispatcher?.() === dispatcher) {
      try {
        undici.setGlobalDispatcher(resolveBaseDispatcher(previous))
      } catch { /* the host is already tearing down */ }
      state.installed = undefined
    }
    await stopWatching()
    current.dispatcher = undefined
    current.undici = undefined
    current.previous = undefined
    current.rules = undefined
  }
}
