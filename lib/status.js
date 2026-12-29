/**
 * The `proxy_status` tool's report, built without touching the harness.
 *
 * Why this lives in its own module: the tool body used to be inline in
 * `index.js`, where a local named `config` shadowed the composition entry and
 * made every call throw `ReferenceError: Cannot access 'config' before
 * initialization`. Nothing could test that — the tool is only registered when
 * the host resolves `@deepseek-ai/dsh-tools`, which a test run cannot do. A pure
 * function over plain values is testable, and the tool becomes a one-liner.
 *
 * @module dsh-proxy-whitelist/status
 */

import { redactProxyUri } from './router.js'
import { compileRules } from './rules.js'

/**
 * Build the model-facing routing report.
 *
 * @param args - `{ status, config, decisionFor(url) }`:
 *   - `status` → `router.status()`, the live routing facts.
 *   - `config` → the normalized plugin config (never the raw userinfo).
 *   - `proxyReachable` → whether the proxy port answered just now; the caller
 *     probes, because that is a network call and this function stays pure.
 *   - `decisionFor(url)` → where one URL would go.
 * @param input - the tool call's arguments; `{ url }` is optional.
 * @returns the report object the tool renders.
 */
export async function buildProxyStatus({ status, config, proxyReachable, decisionFor }, input = {}) {
  const resolved = config ?? {}
  const rules = status?.rules ?? compileRules(resolved.include, resolved.exclude).describe()
  const report = {
    enabled: resolved.enabled,
    // Model-visible: never the raw userinfo. `status.proxy` is already redacted
    // by the router; the config fallback is not.
    mode: resolved.mode || 'whitelist',
    core: status?.core,
    proxy: status?.rules?.mode ? undefined : status?.proxy ?? redactProxyUri(resolved.proxy),
    policy: status?.rules?.mode ? status.rules : undefined,
    installed: status?.installed,
    note: status?.note,
    include: rules.include,
    exclude: rules.exclude,
    requests: status?.stats,
    // Read from the argument, not from `config`: the caller probes and passes
    // the answer here. Reading it off `config` made this field permanently
    // undefined — the probe still ran, its result was just dropped.
    proxyReachable,
  }
  const url = typeof input?.url === 'string' ? input.url.trim() : ''
  if (url !== '') {
    try {
      const decision = await decisionFor(url)
      report.decision = { ...decision, url: new URL(url).origin }
    } catch (error) {
      report.decision = { error: String(error?.message ?? error) }
    }
  }
  return report
}
