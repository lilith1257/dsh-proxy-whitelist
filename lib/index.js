/**
 * dsh-proxy-whitelist — route only the model channels you name through a proxy.
 *
 * ## What problem this solves
 *
 * DSH's own proxy support (`@deepseek-ai/dsh-http-proxy`) resolves
 * `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY` once at boot and installs a
 * process-wide undici dispatcher: every outbound request goes through the proxy
 * except the hosts in `NO_PROXY`. That is a *bypass* list, so it can only make
 * exceptions to "everything is proxied". The reverse setup — everything direct,
 * a few provider endpoints proxied — has no configuration in the harness, and a
 * `no_proxy` list cannot express it.
 *
 * This plugin inverts the direction. It keeps the harness's own dispatcher as
 * the *direct* path and adds a proxy for exactly the hosts the user lists, by
 * installing a dispatcher that decides per request from the URL's origin. The
 * granularity is therefore per channel (= per `baseURL`), which is the unit the
 * harness already uses to name a provider route.
 *
 * ## What it deliberately does not do
 *
 * - **No per-model routing.** A model id lives in the request body; a dispatcher
 *   sees only a URL. Routing by model name belongs in a gateway that owns the
 *   body, not in a transport override. The `proxy_status` tool says which
 *   decision a given URL gets so the difference is visible rather than guessed.
 * - **No environment mutation.** `process.env` is shared with every child
 *   process and library; writing `HTTPS_PROXY` there would reroute traffic this
 *   plugin does not own. Only undici's global dispatcher is touched, and it is
 *   restored on unload.
 * - **No proxy discovery.** The proxy URL is configuration, not magic. A value
 *   that is not listening degrades to direct instead of failing requests.
 *
 * @module dsh-proxy-whitelist
 */

import Schema from '@deepseek-ai/schemastery'

import { makeBridgeRoutes } from './bridge.js'
import { checkProxyUrl, installRouter, isLocalProxy, normalizeConfig, proxyAlive, redactProxyUri } from './router.js'
import { buildProxyStatus } from './status.js'
import { compileRule } from './rules.js'

export const name = 'proxy-whitelist'

/** This build's version, reported to the card so it can print what is loaded. */
const PLUGIN_VERSION = '0.6.3'

/** The settings entry id this bundle's patch inserts. */
const DEFAULT_ENTRY_ID = 'proxy-whitelist'

const configSchema = Schema.object({
  enabled: Schema.boolean()
    .default(true)
    .description('Master switch. Off installs nothing and every request stays direct.'),
  proxy: Schema.string()
    .default('http://127.0.0.1:7890')
    .description(
      'HTTP proxy endpoint, e.g. http://127.0.0.1:7890. Only http:// and https:// proxies are supported; a SOCKS URL is reported and ignored. The address is probed before use, so a stopped proxy client degrades to direct instead of breaking every model call.',
    ),
  include: Schema.array(Schema.string())
    .default([])
    .description(
      'Hosts that go through the proxy. ".example.com" matches the apex and all subdomains; "*.example.com" matches subdomains only; "api.example.com" is exact; "10.0.0.0/8" is a network. An empty list proxies nothing, which is what makes this plugin safe to mount before it is configured.',
    ),
  exclude: Schema.array(Schema.string())
    .default([])
    .description('Hosts that stay direct even when an include rule would match them. Same syntax as include; this list wins.'),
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
  return normalizeConfig(config)
}

/**
 * Mount the plugin.
 *
 * @param ctx - the plugin's cordis context.
 * @param config - the resolved composition entry (a live reference under
 *   `Schema.volatile()`).
 */
export function apply(ctx, config) {
  const entryId = ctx.fiber?.entry?.options.id ?? DEFAULT_ENTRY_ID
  const log = {
    info: (message) => ctx.logger?.info?.(message),
    warn: (message) => ctx.logger?.warn?.(message),
  }

  // A malformed rule is a configuration mistake: say so once, at load, naming
  // the offending text. It is not fatal — the router refuses to install a rule
  // set it cannot parse, and every request stays direct — because a plugin that
  // takes the whole harness down over a typo is worse than one that reports it.
  const validateRules = () => {
    const resolved = normalizeConfig(config)
    for (const [field, list] of [['include', resolved.include], ['exclude', resolved.exclude]]) {
      for (const raw of list) {
        try {
          compileRule(raw)
        } catch (error) {
          log.warn(`[dsh-proxy-whitelist] ${field} entry rejected: ${error?.message ?? error}`)
        }
      }
    }
    const usable = checkProxyUrl(resolved.proxy)
    if (usable.error !== undefined) log.warn(`[dsh-proxy-whitelist] ${usable.error}`)
    return resolved
  }

  const resolvedAtLoad = validateRules()
  const router = installRouter(() => config, log)
  ctx.effect(() => () => router.dispose(), 'dsh-proxy-whitelist: dispatcher')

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
      log.warn?.(`[dsh-proxy-whitelist] router failed to start: ${error?.message ?? error}; every request is direct`)
    })

  /**
   * Where one URL would go, for the status tool and the settings card alike.
   *
   * The two must agree: a card that says "proxied" beside a tool that says
   * "direct" teaches the reader to trust neither. Both go through this.
   */
  const decisionFor = async (url) => {
    // The local must not be named `config`: that shadows the composition entry
    // above it, and `normalizeConfig(config)` then reads the uninitialized
    // local — "Cannot access 'config' before initialization". This is why the
    // card's "test a URL" box and `proxy_status({url})` answered an error for
    // every input instead of a routing decision.
    const resolved = normalizeConfig(config)
    const { compileRules } = await import('./rules.js')
    // The question this answers is "where would this request actually go", not
    // "what would the rule list say in isolation". When the router is not
    // routing — disabled, proxy refused, a rule set it declined to install —
    // the honest answer is "direct", and the card must not print "proxied"
    // underneath a badge that says "not routing".
    const live = router.status()
    if (live.installed !== true) {
      return { proxied: false, reason: 'not-routing', note: live.note }
    }
    const rules = compileRules(resolved.include, resolved.exclude)
    const decision = rules.test(url)
    return decision
  }

  // ── settings card bridge ────────────────────────────────────────────────────
  // Optional, like every other service above: a headless profile gets no card
  // and simply does not register the routes. The card needs a host-side read of
  // facts the browser cannot see — whether the override is installed, whether
  // the proxy answers, how many requests each path carried — so it talks here
  // rather than guessing from its own form state.
  ctx.inject?.(['webServer'], (webCtx) => {
    const routes = makeBridgeRoutes({
      entryId,
      version: PLUGIN_VERSION,
      config: () => normalizeConfig(config),
      status: () => {
        const status = router.status()
        // `proxyIsLocal` is the card's warning light: a remote proxy means the
        // provider API keys of every whitelisted host travel to that machine.
        // Reported, not forbidden — a LAN or tunnel endpoint is a real setup.
        const proxy = status.proxy ?? redactProxyUri(normalizeConfig(config).proxy)
        return {
          installed: status.installed,
          note: status.note,
          proxy,
          proxyIsLocal: isLocalProxy(String(proxy ?? '')),
          rules: status.rules,
          requests: status.stats,
        }
      },
      test: async (url) => {
        try {
          return { url, ...(await decisionFor(url)) }
        } catch (error) {
          return { ok: false, code: 'bad-url', message: String(error?.message ?? error) }
        }
      },
      reload: () => router.reload(),
      /**
       * The provider routes this deployment already serves, as `{ key, host, baseURL, label }`.
       *
       * Why read another plugin's section instead of keeping our own list: the
       * channel is exactly the `baseURL` a provider route carries, and the
       * llm-pi-ai section is where the user (or a sibling plugin like the
       * Command Code one) already wrote it. Asking the reader to retype a host
       * name the harness can look up is how a whitelist ends up with a typo and
       * silently routes nothing.
       */
      channels: async () => {
        const settings = ctx.get?.('settings')
        const descriptors = settings?.describe?.({ redactSecrets: true })
        if (!Array.isArray(descriptors)) return []
        const llm = descriptors.find((descriptor) => String(descriptor?.ns) === 'llm-pi-ai')
          ?? descriptors.find((descriptor) => descriptor?.schema?.dict?.providers !== undefined)
        const providers = llm?.value?.providers
        if (providers === null || typeof providers !== 'object') return []
        /**
         * One entry per host, not per provider route.
         *
         * A single subscription can publish several routes over one endpoint —
         * Command Code does exactly that, with an OpenAI-shaped and an
         * Anthropic-shaped provider on the same `baseURL` — and the routing
         * decision is per host, so listing the host twice would offer the reader
         * two checkboxes that write one rule. Routes that share a host are
         * merged, and the entry keeps every key it came from so a reader can
         * tell which providers a rule covers.
         */
        const byHost = new Map()
        for (const [key, profile] of Object.entries(providers)) {
          const baseURL = typeof profile?.baseURL === 'string' ? profile.baseURL.trim() : ''
          if (baseURL === '') continue
          let host
          try {
            host = new URL(baseURL).hostname
          } catch {
            continue
          }
          if (host === '') continue
          const label = typeof profile?.displayName === 'string' && profile.displayName !== '' ? profile.displayName : key
          const models = Array.isArray(profile?.models) ? profile.models.length : 0
          const existing = byHost.get(host)
          if (existing === undefined) {
            byHost.set(host, { key, host, baseURL, label, models, keys: [key] })
          } else {
            existing.keys.push(key)
            existing.models += models
            // Keep the friendliest label: a display name beats a route id.
            if (existing.label === existing.key && label !== key) existing.label = label
          }
        }
        return [...byHost.values()].sort((a, b) => a.host.localeCompare(b.host) || a.key.localeCompare(b.key))
      },
    })
    const disposers = routes.map((route) => webCtx.webServer.register(route))
    webCtx.effect(() => () => {
      for (const dispose of disposers) dispose()
    }, 'dsh-proxy-whitelist: settings bridge')
  })

  // ── model-facing status tool ────────────────────────────────────────────────
  // Optional: a headless or tool-less composition simply does not get it. The
  // tool exists so "why did this channel go direct?" is answerable from inside
  // the conversation instead of from a log file.
  ctx.inject?.(['tools'], (toolsCtx) => {
    const register = async () => {
      const { defineTool } = await import('@deepseek-ai/dsh-tools').catch(() => ({}))
      if (defineTool === undefined) return
      const dispose = toolsCtx.tools.register(
        defineTool({
          name: 'proxy_status',
          description:
            'Report the outbound proxy routing this DSH process is using: the configured proxy, the include/exclude host rules, whether the override is installed, and where a given URL would go. Call it before concluding that a provider endpoint is unreachable.',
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
            return buildProxyStatus({
              status: router.status(),
              config: normalizeConfig(config),
              proxyReachable: await proxyAlive(normalizeConfig(config).proxy).catch(() => false),
              decisionFor,
            }, args)
          },
        }),
      )
      toolsCtx.effect(() => dispose, 'dsh-proxy-whitelist: proxy_status tool')
    }
    void register()
  })

  log.info?.(
    `[dsh-proxy-whitelist] loaded as "${entryId}"; ${resolvedAtLoad.include.length} include rule(s), ${resolvedAtLoad.exclude.length} exclude rule(s)`,
  )
}