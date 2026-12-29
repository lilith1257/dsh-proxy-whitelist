/** Host entry for whitelist and isolated DSH proxy policies. No system or child-process proxy changes. */

import Schema from '@deepseek-ai/schemastery'
import manifest from '../package.json' with { type: 'json' }

import { makeBridgeRoutes, readChannels } from './bridge.js'
import { checkProxyUrl, installRouter, isLocalProxy, normalizeConfig, proxyAlive, redactProxyUri } from './router.js'
import { buildProxyStatus } from './status.js'
import { createUpstreamProbe } from './probe.js'
import { isCoreUri, protocolNode } from './protocol.js'
import { nodeUrl } from './policy.js'
import { createPolicyEditor, publicPolicy } from './profile.js'

export const name = 'proxy-whitelist'

/** This build's version, reported to the card so it can print what is loaded. */
const PLUGIN_VERSION = manifest.version

/** The settings entry id this bundle's patch inserts. */
const DEFAULT_ENTRY_ID = 'proxy-whitelist'

const configSchema = Schema.object({
  enabled: Schema.boolean()
    .default(true)
    .description('When off, use the original DSH routing policy.'),
  mode: Schema.string().default('whitelist'),
  subscription: Schema.string().role('secret').default(''),
  nodes: Schema.array(Schema.object({
    name: Schema.string(),
    url: Schema.string().role('secret'),
    subscriptionName: Schema.string().default(''),
  })).default([]),
  groups: Schema.array(Schema.object({
    name: Schema.string(),
    proxies: Schema.array(Schema.string()),
    selected: Schema.string().default(''),
  })).default([]),
  selected: Schema.string().default(''),
  rules: Schema.array(Schema.string()).default([]),
  bindings: Schema.array(Schema.object({
    origin: Schema.string(), target: Schema.string(),
  })).default([]),
  proxy: Schema.string()
    .role('secret')
    .default('http://127.0.0.1:7890')
    .description(
      'HTTP or HTTPS proxy for whitelist mode and the DEFAULT target. Use a named node for SOCKS5.',
    ),
  include: Schema.array(Schema.string())
    .default([])
    .description(
      'Hosts that go through the proxy. ".example.com" matches the apex and all subdomains; "*.example.com" matches subdomains only; "api.example.com" is exact; "10.0.0.0/8" is a network. An empty list proxies nothing, which is what makes this plugin safe to mount before it is configured.',
    ),
  exclude: Schema.array(Schema.string())
    .default([])
    .description('Hosts that inherit the original DSH route even when an include rule matches.'),
})

/**
 * Every field is a user preference, so every field is `volatile()`: that marker
 * is what lets Settings project the field into a form and hands the running
 * plugin a live reference, so an edit reaches the next request without a
 * remount. The method arrived in schemastery 3.18.4, and a deployment resolves
 * this plugin's own range rather than the harness's copy, so an older version
 * must not take the entry down at import time.
 */
export const fieldVolatility = (() => {
  for (const [key, field] of Object.entries(configSchema.dict ?? {})) {
    if (typeof field?.volatile !== 'function') return 'unsupported'
    configSchema.dict[key] = field.volatile()
  }
  return 'configured'
})()

export const Config = configSchema

/** Fields the `proxy_status` tool exposes; kept out of the model's view. */
export function describeConfig(config) {
  const resolved = normalizeConfig(config)
  return { ...resolved, ...publicPolicy(resolved), proxy: redactProxyUri(resolved.proxy) }
}

/**
 * Mount the plugin.
 *
 * @param ctx - the plugin's cordis context.
 * @param config - the resolved composition entry (a live reference under
 *   `Schema.volatile()`).
 */
export function apply(ctx, config) {
  const entryId = ctx.fiber?.entry?.options?.id ?? DEFAULT_ENTRY_ID
  const log = {
    info: (message) => ctx.logger?.info?.(message),
    warn: (message) => ctx.logger?.warn?.(message),
  }

  // The router validates the initial configuration and every live edit.
  const resolvedAtLoad = normalizeConfig(config)
  const router = installRouter(() => config, log)
  const channels = () => readChannels(ctx.get?.('settings'), ctx.get?.('llm'))
  const probe = createUpstreamProbe(() => normalizeConfig(config), channels, router.coreEndpoint)
  const getSubscription = () => typeof config.subscription?.get === 'function' ? config.subscription.get() : config.subscription
  const editor = createPolicyEditor(() => ctx.get?.('settings'), entryId, () => normalizeConfig(config), { getSubscription })
  let checkingNode
  ctx.effect(() => () => {
    editor.dispose()
    checkingNode?.abort()
    probe.cancel()
    return router.dispose()
  }, 'dsh-proxy-whitelist: dispatcher')
  // Also reconcile edits made through the profile editor or a different client.
  ctx.on?.('loader/volatile-update', () => {
    checkingNode?.abort()
    probe.cancel()
    void router.reload().catch(error => log.warn(`[dsh-proxy-whitelist] reload: ${error.message}`))
  })
  ctx.inject?.(['settings'], (scope) => {
    scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber))
  })

  // The host starts this promise with `void`; an unhandled rejection here ends
  // the process. The router is written not to reject, but a bad proxy URL once
  // reached an unguarded `new ProxyAgent` and did exactly that — on the *next
  // start*, after the value was saved, leaving the user with no UI to undo it.
  // A catch turns "DSH will not boot" into a warning in the log panel.
  void router.ready
    .then((note) => {
      log.info?.(`[dsh-proxy-whitelist] ${note}`)
    })
    .catch((error) => {
      log.warn?.(`[dsh-proxy-whitelist] router failed to start: ${error?.message ?? error}; using DSH routing`)
    })

  /**
   * Where one URL would go, for the status tool and the settings card alike.
   *
   * The two must agree: a card that says "proxied" beside a tool that says
   * "direct" teaches the reader to trust neither. Both go through this.
   */
  const decisionFor = async (url) => {
    const target = new URL(url)
    if (!['http:', 'https:'].includes(target.protocol)) throw new Error('Expected an HTTP or HTTPS URL')
    const live = router.status()
    if (live.installed !== true) {
      return { proxied: false, reason: 'not-routing', note: live.note }
    }
    return router.decide(target)
  }

  // ── settings card bridge ────────────────────────────────────────────────────
  // Optional, like every other service above: a headless profile gets no card
  // and simply does not register the routes. The card needs a host-side read of
  // facts the browser cannot see — whether the override is installed, whether
  // the proxy answers, how many requests each path carried — so it talks here
  // rather than guessing from its own form state.
  const routes = makeBridgeRoutes({
    entryId,
    version: PLUGIN_VERSION,
    config: () => ({ ...normalizeConfig(config), subscribed: !!getSubscription() }),
    policy: editor,
    status: () => {
      const status = router.status()
      const proxy = status.rules?.mode ? undefined : status.proxy ?? redactProxyUri(normalizeConfig(config).proxy)
      return {
        installed: status.installed,
        note: status.note,
        proxy,
        reachable: status.reachable,
        core: status.core,
        proxyIsLocal: proxy ? isLocalProxy(proxy) : undefined,
        rules: status.rules,
        requests: status.stats,
      }
    },
    test: async (url) => {
      try {
        return { url: new URL(url).origin, ...(await decisionFor(url)) }
      } catch (error) {
        return { ok: false, code: 'bad-url', message: String(error?.message ?? error) }
      }
    },
    reload: () => router.reload(),
    channels,
    probe: probe.run,
    async checkNode(name, signal) {
      const refuse = code => ({ ok: false, code, message: code })
      if (checkingNode) return refuse('probe-busy')
      const node = normalizeConfig(config).nodes?.find(item => item.name === name)
      if (!node) return refuse('unknown-node')
      let uri
      try {
        uri = isCoreUri(node.url) ? protocolNode(node.url).endpoint.replace(/^[^:]+:/, 'http:') : nodeUrl(node.url)
      } catch { return refuse('node-url') }
      const start = performance.now()
      checkingNode = new AbortController()
      const stop = signal ? AbortSignal.any([signal, checkingNode.signal]) : checkingNode.signal
      try {
        const reachable = await proxyAlive(uri, stop)
        if (stop.aborted) return refuse('cancelled')
        return { name, reachable, elapsedMs: Math.max(1, Math.round(performance.now() - start)) }
      } finally {
        checkingNode = undefined
      }
    },
  })

  // The HTTP carrier supplies the socket and an authenticated Peer. A shell
  // can instead use Connection's owner-only Fetch registry without a WebServer.
  ctx.inject?.(['webServer'], (scope) => {
    for (const { kind, path, handler } of routes) {
      scope.effect(() => scope.webServer.register({ kind, path, auth: 'required', handler }))
    }
  })
  ctx.inject?.(['connection'], (scope) => {
    for (const { path, fetch } of routes) {
      scope.connection.fetch.register({ path, methods: ['POST'], requestBody: 'buffered', fetch })
    }
  })

  // ── model-facing status tool ────────────────────────────────────────────────
  // Optional: a headless or tool-less composition simply does not get it. The
  // tool exists so "why did this channel go direct?" is answerable from inside
  // the conversation instead of from a log file.
  ctx.inject?.(['tools'], async (toolsCtx) => {
    const tools = await import('@deepseek-ai/dsh-tools').catch(error => {
      if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error
      log.warn('[dsh-proxy-whitelist] dsh-tools is unavailable, skipping proxy_status')
    })
    if (!tools) return
    const { defineTool } = tools
    // Registration already belongs to this injection's lifetime in Cordis 4.3.
    toolsCtx.tools.register(
      defineTool({
        name: 'proxy_status',
        description:
          'Report the outbound proxy routing this DSH process is using: the current mode, named routes, whitelist and where a given URL would go. Call it before concluding that a provider endpoint is unreachable.',
        parameters: {
          url: {
            type: 'string',
            description: 'Optional absolute URL to test, e.g. https://api.example.com/v1/chat/completions.',
          },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        },
        async execute(args) {
          // The body lives in ./status.js so it can be tested without the
          // host: inline, a local shadowing `config` made every call throw
          // ReferenceError and no test could reach it.
          const resolved = normalizeConfig(config)
          const endpoint = checkProxyUrl(resolved.proxy).uri
          const reachable = resolved.enabled && (!resolved.mode || resolved.mode === 'whitelist') && endpoint ? await proxyAlive(endpoint).catch(() => false) : undefined
          return buildProxyStatus({
            status: router.status(),
            config: resolved,
            proxyReachable: reachable,
            decisionFor,
          }, args)
        },
      }),
    )
  })

  log.info?.(
    `[dsh-proxy-whitelist] loaded as "${entryId}"; ${resolvedAtLoad.include.length} include rule(s), ${resolvedAtLoad.exclude.length} exclude rule(s)`,
  )
}
