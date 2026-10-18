/**
 * dsh-proxy-whitelist — browser half.
 *
 * A settings card for the proxy whitelist. Its shape follows the one
 * Settings → Models already teaches: a provider is configured once there, and
 * this page only asks *which* of them should go through the proxy. So the host
 * input is not the primary path — the channel list is fetched from the host,
 * each row is a checkbox, and Save commits the selection.
 *
 * Registered into the same seats the shipped plugin pages use, so it is
 * reachable wherever a reader looks for it:
 *
 *   - `settings.plugins.tab` — a tab inside **Settings → Plugins**.
 *   - `plugins.item` — a page in the **Plugins sidebar panel** (dispatched twice
 *     per entry: `view: "summary"` for the one-liner, `view: "page"` for the
 *     page itself).
 *   - `plugins.bundle.config` / `plugins.row.config` — the seats opened from the
 *     bundle's card or the **配置** control on its row.
 *
 * What the card edits goes through `ctx.configForms`, which is revision-fenced
 * and writes only the user layer — a hand-edited `cordis.patch.yml` still wins.
 * What it *reports* comes from the host's loopback bridge, because "is this
 * actually routing?" is not a question a form's own state can answer.
 *
 * The module output is the loader's lazy-CJS factory shape
 * (`window.__ModuleLoader__.load({ id, factory })`): executing the file only
 * registers the factory, and every side effect runs when it materializes.
 */

window.__ModuleLoader__.load({
  id: 'dsh-proxy-whitelist',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')

    /** The row id this bundle's patch declares; also the settings namespace. */
    const NS = 'proxy-whitelist'
    /** The bundle's package name, which is how the panel keys its bundle seat. */
    const PACKAGE_NAME = 'dsh-proxy-whitelist'
    const ROW_CONFIG_KEY = `${PACKAGE_NAME}#${NS}`
    const BRIDGE = '/api/dsh-proxy-whitelist'
    /** How long a status read is reused before another mount re-requests it. */
    const REFRESH_TTL_MS = 5_000
    /** How long the "saved" confirmation stays up before it stops being news. */
    const SAVED_BADGE_MS = 4_000

    const h = React.createElement

    /**
     * The harness's own control set. A lazy bundle may require it because the
     * shell pre-registers it as a seed instance, the same way `react` arrives.
     * The guard is for a shell that does not serve it: the card then falls back
     * to plain controls with the same accessible names rather than failing to
     * materialize at all.
     */
    const ui = (() => {
      try {
        return require('@deepseek-ai/dsh-client-ui-primitives') ?? {}
      } catch {
        return {}
      }
    })()

    /**
     * Fallbacks that take the same props as the shell's controls. `size`,
     * `icon` and `variant` are not DOM attributes, so each fallback has to
     * consume them instead of spreading them onto the element.
     */
    const Button = ui.Button ?? (({ variant, size, icon, className, children, disabled, ...rest }) =>
      h('button', {
        type: 'button',
        disabled,
        className: ['pw-btn', variant === 'primary' ? 'pw-btnPrimary' : '', size === 'sm' ? 'pw-btnSm' : '', className ?? '']
          .filter((name) => name !== '')
          .join(' '),
        ...rest,
      }, icon === undefined || icon === null ? null : h('span', { className: 'pw-btnIcon' }, icon), children))
    const Tag = ui.Tag ?? (({ tone = 'outline', className, children }) =>
      h('span', { className: 'pw-tag ' + (className ?? ''), 'data-tone': tone }, children))
    const Switch = ui.Switch ?? (({ checked, onChange, label, disabled, title }) =>
      h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked,
        'aria-label': label,
        title,
        disabled,
        className: 'pw-switch' + (checked ? ' pw-switchOn' : ''),
        onClick: () => onChange(!checked),
      }, h('span', null)))
    const Input = ui.Input ?? (({ className, ...rest }) => h('input', { className: 'pw-input ' + (className ?? ''), ...rest }))

    /** Resolve one of the shell's icons by the names a shipped build exports. */
    const iconOf = (...names) => {
      for (const name of names) {
        const found = ui[name]
        if (found !== undefined && found !== null) return found
      }
      return undefined
    }
    const IconRefresh = iconOf('IconRefreshOutlineRegular', 'IconRefreshOutlineMedium')
    const IconWarning = iconOf('IconWarningOutlineRegular', 'IconWarningOutlineMedium')
    const IconCheck = iconOf('IconCheckOutlineRegular', 'IconCheckOutlineMedium')

    // ── styles ───────────────────────────────────────────────────────────────
    const CSS = [
      '.pw-card{display:flex;flex-direction:column;gap:12px;padding:12px 14px;border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2,rgba(127,127,127,.22)));border-radius:var(--dsw-radius-xl,20px);background:var(--dsw-alias-settings-card-fill,transparent)}',
      '.pw-head{display:flex;align-items:center;gap:8px;min-height:22px}',
      '.pw-title{margin:0;font-size:13px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary,inherit)}',
      '.pw-intro{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary,inherit)}',
      '.pw-body{display:flex;flex-direction:column;gap:12px}',
      '.pw-field{display:flex;flex-direction:column;gap:6px;padding:12px 0}',
      '.pw-field+.pw-field{border-top:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.18))}',
      '.pw-fieldHead{display:flex;align-items:center;gap:8px;min-width:0}',
      '.pw-fieldLabel{flex:1;min-width:0;font-size:13px;font-weight:500;line-height:1.5;color:var(--dsw-alias-label-primary,inherit)}',
      '.pw-fieldHint{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary,inherit)}',
      '.pw-fieldReset{border:0;background:none;padding:0;font:inherit;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,inherit);cursor:pointer}',
      '.pw-fieldReset:hover{color:var(--dsw-alias-label-primary,inherit)}',
      '.pw-btnIcon{display:inline-flex;align-items:center}',
      '.pw-input{width:100%;box-sizing:border-box;padding:6px 10px;font:inherit;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary,inherit);background:var(--dsw-alias-input-fill,transparent);border:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));border-radius:var(--dsw-radius-m,8px)}',
      '.pw-input:disabled{opacity:.6}',
      '.pw-list{width:100%;box-sizing:border-box;min-height:66px;padding:6px 10px;font:inherit;font-size:13px;line-height:1.7;font-family:var(--dsw-font-mono,ui-monospace,monospace);color:var(--dsw-alias-label-primary,inherit);background:var(--dsw-alias-input-fill,transparent);border:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));border-radius:var(--dsw-radius-m,8px);resize:vertical}',
      '.pw-switch{position:relative;flex:none;width:34px;height:20px;padding:0;border:0;border-radius:10px;background:var(--dsw-alias-fill-l3,rgba(127,127,127,.35));cursor:pointer;transition:background .16s}',
      '.pw-switch span{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .16s}',
      '.pw-switchOn{background:var(--dsw-alias-accent-fill,#2f6fed)}',
      '.pw-switchOn span{transform:translateX(14px)}',
      '.pw-switch:disabled{opacity:.6;cursor:default}',
      '.pw-btn{display:inline-flex;align-items:center;gap:6px;padding:5px 12px;font:inherit;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary,inherit);background:var(--dsw-alias-fill-l2,rgba(127,127,127,.12));border:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));border-radius:var(--dsw-radius-m,8px);cursor:pointer}',
      '.pw-btn:disabled{opacity:.6;cursor:default}',
      '.pw-btnPrimary{color:#fff;background:var(--dsw-alias-accent-fill,#2f6fed);border-color:transparent}',
      '.pw-btnSm{padding:3px 9px;font-size:12px}',
      '.pw-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.pw-tag{display:inline-flex;align-items:center;gap:4px;padding:1px 8px;font-size:11px;line-height:1.6;border-radius:999px;border:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));color:var(--dsw-alias-label-secondary,inherit)}',
      '.pw-tag[data-tone=success]{color:var(--dsw-alias-success-fill,#1a7f37);border-color:currentColor}',
      '.pw-tag[data-tone=danger]{color:var(--dsw-alias-danger-fill,#c62828);border-color:currentColor}',
      '.pw-tag[data-tone=neutral]{color:var(--dsw-alias-label-tertiary,inherit)}',
      '.pw-notice{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;font-size:12px;line-height:1.6;border-radius:var(--dsw-radius-m,8px);color:var(--dsw-alias-danger-fill,#c62828);background:var(--dsw-alias-danger-fill-a,rgba(198,40,40,.08))}',
      '.pw-note{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;font-size:12px;line-height:1.6;border-radius:var(--dsw-radius-m,8px);color:var(--dsw-alias-label-secondary,inherit);background:var(--dsw-alias-fill-l1,rgba(127,127,127,.08))}',
      '.pw-status{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;font-size:12px;line-height:1.7}',
      '.pw-statusKey{color:var(--dsw-alias-label-tertiary,inherit)}',
      '.pw-statusValue{color:var(--dsw-alias-label-primary,inherit);word-break:break-all}',
      '.pw-mono{font-family:var(--dsw-font-mono,ui-monospace,monospace)}',
      '.pw-foot{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:4px}',
      '.pw-summary{font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}',
      '.pw-channels{display:flex;flex-direction:column;gap:2px;margin-top:2px}',
      '.pw-channel{display:flex;align-items:flex-start;gap:8px;padding:6px 8px;border-radius:var(--dsw-radius-m,8px);cursor:pointer}',
      '.pw-channel:hover{background:var(--dsw-alias-fill-l1,rgba(127,127,127,.08))}',
      '.pw-channelBox{margin:3px 0 0;flex:none;accent-color:var(--dsw-alias-accent-fill,#2f6fed)}',
      '.pw-channelText{display:flex;flex-direction:column;gap:1px;min-width:0}',
      '.pw-channelName{font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary,inherit)}',
      '.pw-channelOn .pw-channelName{font-weight:500}',
      '.pw-channelHost{font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary,inherit)}',
      '.pw-channelModels{font-size:11px;line-height:1.5;color:var(--dsw-alias-label-tertiary,inherit)}',
      '.pw-channelCount{font-size:12px;color:var(--dsw-alias-label-tertiary,inherit);margin-left:auto;margin-right:4px}',
      '.pw-empty{display:flex;flex-direction:column;gap:4px}',
      '.pw-extras{margin-top:8px;padding-top:8px;border-top:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.18))}',
      '.pw-advanced{margin:4px 0;padding-top:8px;border-top:.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.18))}',
      '.pw-advancedSummary{cursor:pointer;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary,inherit);user-select:none}',
      '.pw-advancedSummary:hover{color:var(--dsw-alias-label-primary,inherit)}',
      '.pw-advanced[open] .pw-advancedSummary{margin-bottom:4px}',
    ].join('')
    const TAG_ID = NS + '/client.css'
    if (typeof document !== 'undefined' && document.querySelector('style[data-plugin-css=' + JSON.stringify(TAG_ID) + ']') === null) {
      const tag = document.createElement('style')
      tag.dataset.plugin = NS
      tag.dataset.pluginCss = TAG_ID
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    // ── copy ─────────────────────────────────────────────────────────────────
    const zh = {
      title: '代理白名单',
      tabLabel: '代理白名单',
      intro: '勾选要走代理的渠道，其余请求直连。渠道来自 设置 → 模型 里已配置的供应商。',
      enabled: '启用代理分流',
      enabledHint: '关掉后不接管任何请求，全部走 DSH 原本的路由。',
      proxy: '代理地址',
      proxyHint: '本地代理客户端的 HTTP 端口，例如 http://127.0.0.1:7890。只支持 http:// 与 https://；SOCKS 会被说明并忽略。',
      proxyPath: '代理地址只能写到端口：不能带路径、问号参数或 # 片段。写成 http://127.0.0.1:7890 这样。',
      channels: '已配置的渠道',
      channelsHint: '勾选要走代理的渠道，然后点保存。',
      channelsEmpty: '没有读到已配置的模型供应商。',
      channelsEmptyHint: '先去 设置 → 模型 添加一个供应商，填好 baseURL，再回到这里。',
      channelsLoading: '读取中…',
      notReady: '渠道列表还没读出来，先点「拉取渠道」。',
      unreadable: '这个插件的设置读不出来（结构不匹配），规则暂不能改。请检查 cordis.patch.yml 里的 config。',
      channelsFetch: '拉取渠道',
      channelsFetching: '拉取中…',
      channelsSelected: (on, total) => '已选 ' + on + ' / ' + total,
      channelsModels: (n) => n + ' 个模型',
      channelsExtras: '另外还有你手写的规则（不对应上面任何供应商）：',
      channelsExtraHint: '取消勾选即删除这条',
      advanced: '高级：手动写规则',
      advancedHint: '上面的勾选已经覆盖了已配置的渠道。这里用于上面列不出来、或不想跟着供应商走的主机。',
      includeLabel: '走代理的主机',
      includeHint: '每行一条。.example.com 含所有子域；api.example.com 精确匹配；*.example.com 只匹配子域；10.0.0.0/8 是网段。',
      excludeLabel: '强制直连的主机',
      excludeHint: '命中这里的请求即使匹配上面的规则也直连，优先级更高。语法相同。',
      includePlaceholder: '.example.com\napi.example.com',
      excludePlaceholder: 'internal.example.com',
      status: '运行状态',
      statusInstalled: '分流已生效',
      statusIdle: '未接管请求',
      statusNote: '说明',
      statusProxy: '当前代理',
      remoteProxy: '这个代理不在本机：走代理的渠道会把 API Key 发给它。如果这不是你自己的服务器，请改回 127.0.0.1。',
      statusRules: '生效规则',
      statusRequests: '已分流请求',
      requestsLine: (proxied, direct) => '走代理 ' + proxied + ' · 直连 ' + direct,
      reachable: '端口可达',
      reachableYes: '代理端口可连接',
      reachableNo: '代理端口连不上',
      test: '测试一条 URL',
      testPlaceholder: 'https://api.example.com/v1/chat/completions',
      testAction: '判定',
      testResult: (url, verdict, rule) => (rule === undefined || rule === '' ? url + ' → ' + verdict : url + ' → ' + verdict + '（规则 ' + rule + '）'),
      verdictProxy: '走代理',
      verdictDirect: '直连',
      reload: '重新探测',
      reloading: '探测中…',
      save: '保存',
      saving: '保存中…',
      saved: '已保存',
      discard: '放弃修改',
      reset: '恢复默认',
      overridden: '已覆盖',
      writeRefused: 'Host 拒绝了这次写入',
      settingsUnavailable: '这个部署没有可写的设置服务，请在 cordis.patch.yml 里配置本插件。',
      settingsReadOnly: '设置服务是只读的。',
      bridgeDown: '没有连上 Host 的状态接口，下面的运行状态暂时读不到。',
      version: '版本',
      relationNote:
        'DSH 自带的代理（HTTPS_PROXY）是「全部走代理，NO_PROXY 例外」。这个插件反过来：默认直连，只有勾选的渠道走代理。如果启动时已经设了 HTTPS_PROXY，本插件会把那部分路由收窄成只走勾选的渠道。',
    }
    const en = {
      title: 'Proxy whitelist',
      tabLabel: 'Proxy whitelist',
      intro: 'Tick the channels that should use the proxy; everything else stays direct. The channels come from the providers configured in Settings → Models.',
      enabled: 'Enable proxy routing',
      enabledHint: "When off, nothing is taken over and every request uses DSH's own routing.",
      proxy: 'Proxy address',
      proxyHint: 'The HTTP port of your local proxy client, e.g. http://127.0.0.1:7890. Only http:// and https:// proxies are supported; a SOCKS URL is reported and ignored.',
      proxyPath: 'A proxy address is just host and port: no path, no query string, no #fragment. Write it as http://127.0.0.1:7890.',
      channels: 'Configured channels',
      channelsHint: 'Tick the channels that should use the proxy, then save.',
      channelsEmpty: 'No configured model providers were found.',
      channelsEmptyHint: 'Add a provider with a baseURL in Settings → Models first, then come back here.',
      channelsLoading: 'Loading…',
      notReady: 'The channel list has not arrived yet — fetch it first.',
      unreadable: 'This plugin’s settings could not be read (shape mismatch), so the rules cannot be edited. Check the config block in cordis.patch.yml.',
      channelsFetch: 'Fetch channels',
      channelsFetching: 'Fetching…',
      channelsSelected: (on, total) => on + ' of ' + total + ' selected',
      channelsModels: (n) => n + (n === 1 ? ' model' : ' models'),
      channelsExtras: 'Extra rules you wrote by hand (not tied to a provider above):',
      channelsExtraHint: 'un-tick to delete this rule',
      advanced: 'Advanced: write rules by hand',
      advancedHint: 'The checkboxes above already cover your configured channels. Use this for hosts that list cannot express, or that should not follow a provider.',
      includeLabel: 'Hosts that use the proxy',
      includeHint: 'One per line. .example.com includes every subdomain; api.example.com is exact; *.example.com matches subdomains only; 10.0.0.0/8 is a network.',
      excludeLabel: 'Hosts that stay direct',
      excludeHint: 'A match here goes direct even when an include rule matched. Same syntax, and it wins.',
      includePlaceholder: '.example.com\napi.example.com',
      excludePlaceholder: 'internal.example.com',
      status: 'Live status',
      statusInstalled: 'Routing active',
      statusIdle: 'Not routing',
      statusNote: 'Note',
      statusProxy: 'Proxy',
      remoteProxy: 'This proxy is not on this machine: every proxied channel sends its API key there. If it is not your own server, point this back at 127.0.0.1.',
      statusRules: 'Active rules',
      statusRequests: 'Requests routed',
      requestsLine: (proxied, direct) => proxied + ' proxied · ' + direct + ' direct',
      reachable: 'Port reachable',
      reachableYes: 'Proxy port answers',
      reachableNo: 'Proxy port does not answer',
      test: 'Test a URL',
      testPlaceholder: 'https://api.example.com/v1/chat/completions',
      testAction: 'Resolve',
      testResult: (url, verdict, rule) => (rule === undefined || rule === '' ? url + ' → ' + verdict : url + ' → ' + verdict + ' (rule ' + rule + ')'),
      verdictProxy: 'proxied',
      verdictDirect: 'direct',
      reload: 'Re-check',
      reloading: 'Checking…',
      save: 'Save',
      saving: 'Saving…',
      saved: 'Saved',
      discard: 'Discard',
      reset: 'Reset',
      overridden: 'overridden',
      writeRefused: 'The host refused this write',
      settingsUnavailable: 'This deployment serves no writable settings; configure the plugin in cordis.patch.yml.',
      settingsReadOnly: 'The settings service is read-only.',
      bridgeDown: "The host's status bridge did not answer, so the live panel below is unavailable.",
      version: 'Version',
      relationNote:
        "DSH's own proxy (HTTPS_PROXY) is \"proxy everything, NO_PROXY excepted\". This plugin is the opposite: direct by default, proxied only for the ticked channels. If HTTPS_PROXY was already set at boot, this plugin narrows that routing to the ticked channels.",
    }

    // ── store ────────────────────────────────────────────────────────────────
    /**
     * A minimal `useSyncExternalStore`-compatible store.
     *
     * `update` compares before it notifies. A patch that changes nothing is
     * common here — `refresh` re-reads the same status on every mount, and a
     * settings subscription fires on unrelated edits — and every notification
     * re-renders the whole card. Returning the previous identity when nothing
     * moved is what keeps `useSyncExternalStore` from tearing the tree down for
     * no reason.
     */
    function createStore(initial) {
      let value = initial
      const listeners = new Set()
      const same = (next) => {
        const keys = Object.keys(next)
        if (keys.length !== Object.keys(value).length) return false
        for (const key of keys) if (!Object.is(next[key], value[key])) return false
        return true
      }
      return {
        getSnapshot: () => value,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        update: (patch) => {
          const next = { ...value, ...patch }
          if (same(next)) return
          value = next
          for (const listener of listeners) listener()
        },
      }
    }

    /** Split the textarea/line input into the list the host stores. */
    function parseHosts(text) {
      return String(text ?? '')
        .split(/[\n,]+/)
        .map((entry) => entry.trim())
        .filter((entry) => entry !== '')
    }

    /**
     * Union two newline lists of hosts, keeping the first list's order.
     *
     * Used when the first real settings value arrives after the reader has
     * already ticked something against an empty loading baseline.
     */
    function unionHosts(a, b) {
      const out = []
      const seen = new Set()
      for (const entry of [...parseHosts(a), ...parseHosts(b)]) {
        const key = entry.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        out.push(entry)
      }
      return out.join('\n')
    }

    function sameList(a, b) {
      if (a.length !== b.length) return false
      for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return false
      return true
    }

    /**
     * Which rule (if any) covers one configured channel host.
     *
     * Three rule shapes can cover a host, and they are not interchangeable: an
     * exact rule is that host, `.suffix` is the apex and everything under it,
     * and `*.suffix` is the subdomains only. A channel's `baseURL` names one
     * host (`cdn.sta1n.cn`), while the rule its reader wrote may be the broader
     * one (`.sta1n.cn`) — so a tick box that only compared the bare host would
     * show a configured channel as unticked, which reads as "the plugin forgot
     * my setting".
     *
     * @returns `{ kind: 'exact' | 'suffix', rule, suffix }`, or undefined.
     */
    function ruleFor(rule, host) {
      const raw = String(rule ?? '').trim().toLowerCase()
      const target = String(host ?? '').trim().toLowerCase()
      if (raw === '' || target === '') return undefined
      if (raw === target) return { kind: 'exact', rule: raw }
      if (raw.startsWith('*.')) {
        const suffix = raw.slice(2)
        return suffix !== '' && target.endsWith('.' + suffix) ? { kind: 'suffix', rule: raw, suffix } : undefined
      }
      if (raw.startsWith('.')) {
        const suffix = raw.slice(1)
        return suffix !== '' && (target === suffix || target.endsWith('.' + suffix))
          ? { kind: 'suffix', rule: raw, suffix }
          : undefined
      }
      return undefined
    }

    /** Call one bridge endpoint; the bridge answers `{ok:false}` for expected failures. */
    async function callBridge(path, body, signal) {
      const response = await fetch(BRIDGE + path, {
        signal,
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new Error('HTTP ' + response.status)
      }
      if (!response.ok || payload?.ok === false) throw new Error(payload?.message ?? ('HTTP ' + response.status))
      return payload.value
    }

    // ── controller ───────────────────────────────────────────────────────────
    /**
     * Owns the staged draft, the writes through the client settings scope, and
     * the host facts the status panel mirrors.
     */
    function createController(ctx, dictionary) {
      const lifetime = new AbortController()
      let savePending
      let reloadPending
      let savedTimer
      let unsubscribeScope
      let lastRefresh = 0
      let lastChannels = 0
      const dirtyKeys = new Set()
      ctx.effect(() => () => {
        lifetime.abort()
        clearTimeout(savedTimer)
        unsubscribeScope?.()
      }, 'dsh-proxy-whitelist: card lifetime')

      let entryId = NS
      let scope = ctx.configForms?.get(entryId)
      /**
       * Whether a resolved value has ever arrived for this scope.
       *
       * The settings mirror starts every form in `status: 'loading'` with no
       * `value`. A tick made against that empty baseline describes a *partial*
       * list — the rules already stored are invisible — so saving it would
       * overwrite the stored list with just the one host. Until this flips,
       * the channel picker refuses to write.
       */
      let ready = false

      /**
       * Point the draft at one settings namespace and read it now.
       *
       * Called on mount and again whenever the host reports a different
       * `entryId`, so a card opened before the host answered still ends up
       * showing the stored rules. The id guard is `!==`, never `===`: the
       * host usually echoes the id this bundle already assumes, and treating
       * that echo as "nothing changed" is what used to leave the checkboxes
       * empty after every restart until the reader re-ticked them.
       */
      const bind = (id) => {
        const next = typeof id === 'string' && id !== '' ? id : entryId
        // Re-bind when the host names a different row, and also when the
        // settings mirror had not published this row yet at construction
        // time (`scope` undefined): the mount-time refresh is what retries.
        if (next !== entryId || scope === undefined) {
          unsubscribeScope?.()
          unsubscribeScope = undefined
          entryId = next
          scope = ctx.configForms?.get(next)
          if (scope?.subscribe) unsubscribeScope = scope.subscribe(() => sync())
        }
        sync()
      }

      const store = createStore({
        fields: { enabled: true, proxy: '', include: '', exclude: '' },
        overrides: {},
        dirty: false,
        phase: 'idle',
        error: null,
        status: null,
        statusError: null,
        testUrl: '',
        testResult: null,
        testing: false,
        channels: null,
        channelsError: null,
        channelsLoading: false,
        reloading: false,
        baseline: 'pending',
      })

      /** The staged values the reader actually edited. */
      const pickDirty = (fields) => Object.fromEntries(Object.entries(fields).filter(([key]) => dirtyKeys.has(key)))

      /** Fields staged as a whole list, where a blind write replaces the set. */
      const LIST_FIELDS = ['include', 'exclude']

      /** Whether this field is one of the whole-list fields. */
      const isListField = (key) => LIST_FIELDS.includes(key)

      /**
       * Pull the resolved section back into the staged draft.
       *
       * While the mirror is still loading there is no baseline to merge over,
       * so a draft staged from the empty fallback is *added to* the first real
       * value instead of replacing it. Replacing is what silently dropped the
       * rules a reader could not see yet.
       */
      const sync = (discardDraft = false) => {
        if (!scope || typeof scope.getSnapshot !== 'function') return
        const snapshot = scope.getSnapshot()
        const hasValue = snapshot?.value !== undefined && snapshot?.value !== null
        const wasReady = ready
        if (hasValue) ready = true
        // What the mirror has told us, in the only three shapes its controller
        // can produce (see dsh-client-ui-settings ConfigFormController.derive):
        //
        //   value present            -> 'valued'     the stored rules are known
        //   status 'unavailable'     -> 'settled'    no such namespace, ever
        //   revision but no value    -> 'unreadable' the row exists, its shape
        //                                           did not survive validation
        //   neither                  -> 'pending'    still waiting for an answer
        //
        // `revision` is the tell for `unreadable`: derive() always writes the
        // revision before it can bail out on an undecodable value, so a
        // revision with no value means the row was seen and rejected — not
        // that the answer is still on its way.
        const answered = snapshot?.revision !== undefined
        const servesNothing = snapshot?.status === 'unavailable'
        const value = snapshot?.value ?? {}
        const user = snapshot?.user ?? {}
        const next = {
          enabled: value.enabled !== false,
          proxy: typeof value.proxy === 'string' ? value.proxy : '',
          include: Array.isArray(value.include) ? value.include.join('\n') : '',
          exclude: Array.isArray(value.exclude) ? value.exclude.join('\n') : '',
        }
        const overrides = {}
        for (const key of Object.keys(next)) overrides[key] = Object.hasOwn(user, key)
        const staged = store.getSnapshot().fields
        const merged = { ...next, ...pickDirty(staged) }
        // First real value after a loading baseline: the draft's `include` was
        // staged against a list the reader could not see, so union the two
        // instead of letting the draft stand in for the whole set.
        // Both list fields are staged whole, so both merge the same way.
        if (!discardDraft && !wasReady && hasValue) {
          for (const key of LIST_FIELDS) {
            if (dirtyKeys.has(key)) merged[key] = unionHosts(staged[key], next[key])
          }
        }
        store.update({
          fields: discardDraft ? next : merged,
          overrides,
          dirty: discardDraft ? false : dirtyKeys.size > 0,
          writable: snapshot?.writable !== false,
          // Exposed so the guards below and the picker can tell a card that is
          // still waiting for its baseline from one whose baseline is settled.
          baseline: hasValue ? 'valued' : servesNothing ? 'settled' : answered ? 'unreadable' : 'pending',
        })
      }

      // Read the stored rules as soon as the controller exists. `bind` is
      // safe to call before the settings mirror publishes the row: it then
      // only subscribes to whatever the mount-time refresh binds later.
      if (scope?.subscribe) unsubscribeScope = scope.subscribe(() => sync())
      sync()

      /**
       * What a save would do for one field: nothing, a write, or a clear.
       *
       * Comparing against the *resolved* value rather than the user layer keeps
       * a save from writing an override that merely restates what the
       * composition already said.
       */
      const planFor = (key, staged) => {
        const snapshot = scope?.getSnapshot()
        const resolved = snapshot?.value?.[key]
        const user = snapshot?.user
        const overridden = user !== undefined && Object.hasOwn(user, key)
        if (key === 'enabled') {
          return (staged === true) === (resolved !== false) ? undefined : { write: 'set', value: staged === true }
        }
        if (key === 'proxy') {
          const text = String(staged ?? '').trim()
          if (text === '') return overridden ? { write: 'unset' } : undefined
          // Catch the one value that used to save fine and then keep DSH from
          // starting: undici's ProxyAgent takes an origin, not a URL, so a path
          // or query makes it throw at load time. Refusing it here means the
          // reader sees the problem while they can still edit the field.
          //
          // A bare trailing slash is the *same* origin and must pass: the card
          // itself renders the stored value as `http://host:port/`, so refusing
          // it would block re-saving an address the panel just showed.
          if (/[?#]/.test(text) || /^[a-z][a-z0-9+.-]*:\/\/[^/?#]+\/.+/.test(text)) {
            return { write: 'refuse', reason: 'proxyPath' }
          }
          return text === resolved ? undefined : { write: 'set', value: text }
        }
        const list = parseHosts(staged)
        if (list.length === 0) return overridden ? { write: 'unset' } : undefined
        return sameList(list, Array.isArray(resolved) ? resolved : []) ? undefined : { write: 'set', value: list }
      }

      const edit = (key, value) => {
        dirtyKeys.add(key)
        store.update({ fields: { ...store.getSnapshot().fields, [key]: value }, dirty: true, error: null })
      }


      /**
       * Whether writing this field would still be unsafe.
       *
       * A whole-list field is the only shape that loses data here: the card
       * stages it as a complete list, so writing it before the stored list is
       * known replaces that list with whatever the reader could see. Both
       * `include` and `exclude` are that shape — missing `exclude` was the
       * same bug in the other textarea.
       *
       * Scalars (`enabled`, `proxy`) carry no such risk and stay writable.
       */
      const blocked = (key) => {
        if (!isListField(key)) return false
        const state = store.getSnapshot().baseline
        return state === 'pending' || state === 'unreadable'
      }

      /** Whether the row exists but its stored shape could not be read. */
      const isUnreadable = () => store.getSnapshot().baseline === 'unreadable'

      /** Whether one configured channel host is currently covered by an include rule. */
      const hasHost = (host) => parseHosts(store.getSnapshot().fields.include).some((rule) => ruleFor(rule, host) !== undefined)

      /**
       * Tick or untick one configured channel.
       *
       * Ticking writes an exact rule for that host. Unticking has to be careful:
       * when the covering rule is a broader `.suffix` the reader wrote by hand,
       * deleting it would silently un-proxy every other channel under that
       * domain. So the suffix is *expanded* into one exact rule per channel it
       * currently covers, minus the one being unticked — the other channels keep
       * routing, and the one that was turned off stops.
       *
       * @param channels - every channel the host reported, so the expansion
       *   knows which siblings the suffix was covering.
       */
      const toggleChannel = (host, on, channels) => {
        // A tick against an unseen baseline cannot be expressed safely: the
        // list it would produce omits every rule the mirror has not delivered
        // yet. Refuse rather than let the save drop them.
        if (blocked('include')) return
        const snapshot = store.getSnapshot()
        const current = parseHosts(snapshot.fields.include)
        const target = String(host).toLowerCase()
        const next = []
        for (const rule of current) {
          const hit = ruleFor(rule, target)
          if (hit === undefined) {
            next.push(rule)
            continue
          }
          if (hit.kind === 'exact') {
            if (on) next.push(rule)
            continue
          }
          // A broader rule covers this host: expand it to the channels it serves,
          // so unticking one of them leaves the rest routing.
          const siblings = (channels ?? [])
            .filter((channel) => ruleFor(rule, channel.host) !== undefined)
            .map((channel) => channel.host.toLowerCase())
          const keep = [...new Set(siblings)].filter((sibling) => sibling !== target)
          for (const sibling of keep) next.push(sibling)
          if (on && !keep.includes(target)) next.push(target)
        }
        if (on && !next.some((rule) => ruleFor(rule, target)?.kind === 'exact')) next.push(target)
        dirtyKeys.add('include')
        store.update({
          fields: { ...snapshot.fields, include: next.join('\n') },
          dirty: true,
          error: null,
        })
      }

      const removeRule = (rule) => {
        const next = parseHosts(store.getSnapshot().fields.include).filter((entry) => entry.toLowerCase() !== String(rule).toLowerCase())
        dirtyKeys.add('include')
        store.update({ fields: { ...store.getSnapshot().fields, include: next.join('\n') }, dirty: true, error: null })
      }

      /**
       * Re-read the host's status.
       *
       * Throttled: the panel mounts this card on every visit, and a reader who
       * flips between the Plugins page and Settings would otherwise fire a
       * request each time. `fresh` skips the throttle for the one caller that
       * has just changed something and must not be served a stale answer.
       */
      const refresh = async (options = {}) => {
        const now = Date.now()
        if (options.fresh !== true && now - lastRefresh < REFRESH_TTL_MS) return
        lastRefresh = now
        try {
          const value = await callBridge('/describe', {}, lifetime.signal)
          if (lifetime.signal.aborted) return
          store.update({ status: value, statusError: null })
          bind(value?.entryId)
        } catch (error) {
          if (lifetime.signal.aborted) return
          store.update({ statusError: String(error?.message ?? error) })
        }
      }

      /**
       * Read the provider routes this deployment already serves.
       *
       * Kept separate from `refresh`: the channel list changes when a provider
       * is added, not on every reconcile, and a card that re-read it on each
       * status poll would fight a reader who is halfway through ticking boxes.
       */
      const listChannels = async (options = {}) => {
        const now = Date.now()
        if (options.fresh !== true && now - lastChannels < REFRESH_TTL_MS) return
        lastChannels = now
        store.update({ channelsLoading: true })
        try {
          const value = await callBridge('/channels', {}, lifetime.signal)
          if (lifetime.signal.aborted) return
          store.update({ channels: Array.isArray(value?.channels) ? value.channels : [], channelsError: null })
        } catch (error) {
          if (lifetime.signal.aborted) return
          store.update({ channelsError: String(error?.message ?? error) })
        } finally {
          if (!lifetime.signal.aborted) store.update({ channelsLoading: false })
        }
      }

      const saveOnce = async () => {
        if (!scope) {
          store.update({ error: dictionary().settingsUnavailable })
          return 1
        }
        if (scope.getSnapshot?.()?.writable === false) {
          store.update({ error: dictionary().settingsReadOnly })
          return 1
        }
        // Any whole-list field staged blind is refused; scalars are not. A
        // whole list is the only shape that can lose data here — writing it
        // before the stored list is known replaces that list with whatever the
        // reader could see. `enabled` and `proxy` carry no such risk.
        const blind = LIST_FIELDS.filter((key) => dirtyKeys.has(key)).find((key) => blocked(key))
        if (blind !== undefined) {
          store.update({ error: isUnreadable() ? dictionary().unreadable : dictionary().notReady })
          return 1
        }
        store.update({ phase: 'saving', error: null })
        const staged = pickDirty(store.getSnapshot().fields)
        const failures = []
        for (const [key, value] of Object.entries(staged)) {
          if (lifetime.signal.aborted) return 1
          const plan = planFor(key, value)
          if (plan === undefined) {
            dirtyKeys.delete(key)
            continue
          }
          if (plan.write === 'refuse') {
            failures.push(dictionary()[plan.reason] ?? String(plan.reason))
            continue
          }
          try {
            const accepted = plan.write === 'unset' ? await scope.unset(key) : await scope.set(key, plan.value)
            if (accepted !== true) throw new Error(dictionary().writeRefused)
            dirtyKeys.delete(key)
          } catch (error) {
            failures.push(key + ': ' + (error instanceof Error ? error.message : String(error)))
          }
        }
        sync()
        // The router re-probes on its own timer, but a reader who just ticked a
        // channel should not wait for the next tick to see it take effect.
        await reload(true).catch(() => undefined)
        if (failures.length > 0) {
          store.update({ phase: 'idle', error: failures.join('\n') })
          return failures.length
        }
        store.update({ phase: dirtyKeys.size > 0 ? 'idle' : 'saved', error: null })
        clearTimeout(savedTimer)
        savedTimer = setTimeout(() => {
          if (store.getSnapshot().phase === 'saved') store.update({ phase: 'idle' })
        }, SAVED_BADGE_MS)
        if (typeof savedTimer?.unref === 'function') savedTimer.unref()
        return 0
      }

      // Repeated clicks share the current commit instead of racing two writes.
      const save = () => {
        if (lifetime.signal.aborted) return Promise.resolve(1)
        if (savePending) return savePending
        savePending = saveOnce().finally(() => { savePending = undefined })
        return savePending
      }

      /**
       * Drop this field's user override so the stored value comes back.
       *
       * Guarded like every other write: `unset` erases whatever the user layer
       * holds, so doing it while the stored list is unreadable deletes rules
       * the reader cannot see. Returning early is the safe failure.
       */
      const resetField = async (key) => {
        if (!scope || lifetime.signal.aborted) return
        if (blocked(key)) {
          store.update({ error: isUnreadable() ? dictionary().unreadable : dictionary().notReady })
          return
        }
        try {
          await scope.unset(key)
          dirtyKeys.delete(key)
          sync()
          await reload(true).catch(() => undefined)
        } catch (error) {
          store.update({ error: error instanceof Error ? error.message : String(error) })
        }
      }

      /** Ask the host to re-run its reconcile now (probe + install). */
      const reload = (fresh = false) => {
        if (lifetime.signal.aborted) return Promise.resolve()
        if (reloadPending) return reloadPending
        reloadPending = (async () => {
          store.update({ reloading: true })
          try {
            const value = await callBridge('/reload', {}, lifetime.signal)
            if (lifetime.signal.aborted) return
            store.update({ status: { ...(store.getSnapshot().status ?? {}), status: value?.status } })
            await refresh({ fresh: fresh === true })
          } catch (error) {
            if (lifetime.signal.aborted) return
            store.update({ statusError: String(error?.message ?? error) })
          } finally {
            store.update({ reloading: false })
          }
        })().finally(() => { reloadPending = undefined })
        return reloadPending
      }

      /** Resolve one URL through the same matcher the dispatcher uses. */
      const test = async () => {
        const url = String(store.getSnapshot().testUrl ?? '').trim()
        if (url === '') return
        store.update({ testing: true, testResult: null })
        try {
          const value = await callBridge('/test', { url }, lifetime.signal)
          if (lifetime.signal.aborted) return
          store.update({ testResult: value })
        } catch (error) {
          if (lifetime.signal.aborted) return
          store.update({ testResult: { ok: false, message: String(error?.message ?? error) } })
        } finally {
          store.update({ testing: false })
        }
      }

      return {
        store,
        actions: {
          edit,
          save,
          reset: resetField,
          reload,
          discard: () => { dirtyKeys.clear(); sync(true) },
          refresh,
          test,
          setTestUrl: (value) => store.update({ testUrl: value }),
          toggleChannel,
          hasHost,
          removeRule,
          listChannels,
        },
      }
    }

    // ── components ───────────────────────────────────────────────────────────
    function Field(props) {
      const overridden = props.overridden === true
      const hintId = props.id === undefined ? undefined : props.id + '-hint'
      return h('div', { className: 'pw-field' },
        h('div', { className: 'pw-fieldHead' },
          props.id === undefined
            ? h('span', { className: 'pw-fieldLabel' }, props.label)
            : h('label', { className: 'pw-fieldLabel', htmlFor: props.id }, props.label),
          overridden ? h(Tag, { tone: 'neutral' }, props.t.overridden) : null,
          overridden
            ? h('button', { type: 'button', className: 'pw-fieldReset', onClick: props.onReset }, props.t.reset)
            : null),
        props.children,
        props.hint === undefined ? null : h('p', { className: 'pw-fieldHint', id: hintId }, props.hint))
    }

    function Notice(props) {
      return h('div', { className: props.kind === 'note' ? 'pw-note' : 'pw-notice', role: 'status' },
        props.kind === 'note' || IconWarning === undefined ? null : h(IconWarning, { size: 16 }),
        h('span', null, props.children))
    }

    function StatusPanel(props) {
      const t = props.t
      const status = props.status?.status ?? {}
      const rules = status.rules ?? {}
      const include = Array.isArray(rules.include) ? rules.include : []
      const exclude = Array.isArray(rules.exclude) ? rules.exclude : []
      const requests = status.requests ?? {}
      const row = (key, value) => [
        h('span', { className: 'pw-statusKey', key: key + '-k' }, key),
        h('span', { className: 'pw-statusValue', key: key + '-v' }, value),
      ]
      return h('section', { className: 'pw-card' },
        h('div', { className: 'pw-head' },
          h('h4', { className: 'pw-title' }, t.status),
          h(Tag, { tone: status.installed === true ? 'success' : 'neutral' },
            status.installed === true ? t.statusInstalled : t.statusIdle),
          props.version === undefined || props.version === '' ? null : h(Tag, null, t.version + ' ' + props.version)),
        h('div', { className: 'pw-status' },
          row(t.statusProxy, (status.proxy ?? props.proxy ?? '—')
            + (status.proxyIsLocal === false ? ' ⚠ ' + t.remoteProxy : '')),
          row(t.reachable, props.reachable === null || props.reachable === undefined
            ? '—'
            : props.reachable === true ? t.reachableYes : t.reachableNo),
          row(t.statusRules, include.length === 0 && exclude.length === 0
            ? '—'
            : (include.join(', ') || '—') + (exclude.length === 0 ? '' : ' · −' + exclude.join(', '))),
          row(t.statusRequests, t.requestsLine(Number(requests.proxied ?? 0), Number(requests.direct ?? 0))),
          row(t.statusNote, status.note ?? '—')))
    }

    function ProxyCard(props) {
      const t = props.t
      const state = React.useSyncExternalStore(props.store.subscribe, props.store.getSnapshot)
      const actions = props.actions
      const fields = state.fields
      const saving = state.phase === 'saving'
      const status = state.status?.status ?? {}
      const chrome = props.chrome !== false

      React.useEffect(() => {
        // Two reads on mount: the host's routing status, and the provider routes
        // it already serves. Both describe the host, and neither can be derived
        // from the form's own state.
        actions.refresh()
        actions.listChannels()
      }, [])

      const verdict = (result) => (result?.proxied === true ? t.verdictProxy : t.verdictDirect)

      /**
       * The channels, fetched rather than typed.
       *
       * This is the shape Settings → Models already teaches: a provider is
       * configured once there, and this page only asks *which* of them should go
       * through the proxy. A row is ticked when an include rule covers it. An
       * include rule with no matching channel is shown underneath as an extra,
       * because deleting a rule the reader wrote by hand from a checkbox they
       * never touched would be the worst thing this panel could do.
       */
      const channelPicker = () => {
        const channels = state.channels
        const loading = channels === null
        const configured = Array.isArray(channels) ? channels : []
        const extras = parseHosts(fields.include).filter((rule) => {
          return !configured.some((channel) => ruleFor(rule, channel.host) !== undefined)
        })
        const tickedCount = configured.filter((channel) => actions.hasHost(channel.host)).length

        const rows = loading
          ? h('p', { className: 'pw-fieldHint' }, t.channelsLoading)
          : configured.length === 0
            ? h('div', { className: 'pw-empty' },
                h('p', { className: 'pw-fieldHint' }, t.channelsEmpty),
                h('p', { className: 'pw-fieldHint' }, t.channelsEmptyHint))
            : h('div', { className: 'pw-channels' },
                configured.map((channel) => {
                  const on = actions.hasHost(channel.host)
                  return h('label', {
                    className: on ? 'pw-channel pw-channelOn' : 'pw-channel',
                    key: channel.key + '@' + channel.host,
                  },
                  h('input', {
                    type: 'checkbox',
                    className: 'pw-channelBox',
                    checked: on,
                    disabled: saving,
                    onChange: (event) => actions.toggleChannel(channel.host, event.target.checked, configured),
                  }),
                  h('span', { className: 'pw-channelText' },
                    h('span', { className: 'pw-channelName' }, channel.label ?? channel.key),
                    h('span', { className: 'pw-channelHost pw-mono' }, channel.host),
                    Number.isFinite(channel.models) && channel.models > 0
                      ? h('span', { className: 'pw-channelModels' }, t.channelsModels(channel.models))
                      : null))
                }))

        const refreshButton = h(Button, {
          size: 'sm',
          disabled: state.channelsLoading === true,
          onClick: () => actions.listChannels({ fresh: true }),
        }, IconRefresh === undefined ? null : h(IconRefresh, { size: 12 }),
        state.channelsLoading === true ? t.channelsFetching : t.channelsFetch)

        return h('div', { className: 'pw-field pw-channelPicker' },
          h('div', { className: 'pw-fieldHead' },
            h('span', { className: 'pw-fieldLabel' }, t.channels),
            h('span', { className: 'pw-channelCount' },
              loading ? '' : t.channelsSelected(tickedCount, configured.length)),
            refreshButton),
          h('p', { className: 'pw-fieldHint' }, t.channelsHint),
          rows,
          extras.length === 0 ? null : h('div', { className: 'pw-extras' },
            h('p', { className: 'pw-fieldHint' }, t.channelsExtras),
            h('div', { className: 'pw-channels' },
              extras.map((rule) => h('label', { className: 'pw-channel pw-channelOn', key: 'extra:' + rule },
                h('input', {
                  type: 'checkbox',
                  className: 'pw-channelBox',
                  checked: true,
                  disabled: saving,
                  onChange: () => actions.removeRule(rule),
                }),
                h('span', { className: 'pw-channelText' },
                  h('span', { className: 'pw-channelHost pw-mono' }, rule),
                  h('span', { className: 'pw-channelModels' }, t.channelsExtraHint)))))),
          state.channelsError === null ? null : h(Notice, { kind: 'note' }, state.channelsError))
      }

      /**
       * The manual rule fields.
       *
       * The checkbox list is the primary path; these two text fields are the
       * escape hatch. Collapsed by default so the panel reads as tick-and-save
       * rather than as a config file with a form on top — but still reachable,
       * because a host the provider list cannot express (a webhook, a mirror, a
       * sibling API) has to be expressible somewhere.
       */
      const advancedFields = h('details', { className: 'pw-advanced' },
        h('summary', { className: 'pw-advancedSummary' }, t.advanced),
        h('p', { className: 'pw-fieldHint' }, t.advancedHint),

        h(Field, {
          id: 'pw-include',
          label: t.includeLabel,
          hint: t.includeHint,
          t,
          overridden: state.overrides.include === true,
          onReset: () => actions.reset('include'),
        }, h('textarea', {
          id: 'pw-include',
          className: 'pw-list',
          'aria-describedby': 'pw-include-hint',
          rows: 3,
          placeholder: t.includePlaceholder,
          value: fields.include ?? '',
          disabled: saving,
          onChange: (event) => actions.edit('include', event.target.value),
        })),

        h(Field, {
          id: 'pw-exclude',
          label: t.excludeLabel,
          hint: t.excludeHint,
          t,
          overridden: state.overrides.exclude === true,
          onReset: () => actions.reset('exclude'),
        }, h('textarea', {
          id: 'pw-exclude',
          className: 'pw-list',
          'aria-describedby': 'pw-exclude-hint',
          rows: 2,
          placeholder: t.excludePlaceholder,
          value: fields.exclude ?? '',
          disabled: saving,
          onChange: (event) => actions.edit('exclude', event.target.value),
        })))

      const testBox = h('section', { className: 'pw-card' },
        h('div', { className: 'pw-head' }, h('h4', { className: 'pw-title' }, t.test)),
        h('div', { className: 'pw-body' },
          h('div', { className: 'pw-row' },
            h(Input, {
              'aria-label': t.test,
              placeholder: t.testPlaceholder,
              value: state.testUrl,
              disabled: state.testing,
              onChange: (event) => actions.setTestUrl(event.target.value),
              onKeyDown: (event) => { if (event.key === 'Enter') actions.test() },
            }),
            h(Button, { size: 'sm', disabled: state.testing || String(state.testUrl ?? '').trim() === '', onClick: () => actions.test() }, t.testAction)),
          state.testResult === null
            ? null
            : state.testResult.ok === false
              ? h(Notice, null, state.testResult.message ?? '')
              : h('p', { className: 'pw-fieldHint pw-mono' },
                t.testResult(state.testResult.url, verdict(state.testResult), state.testResult.rule))))

      return h('section', { className: 'pw-card' },
        chrome ? h('div', { className: 'pw-head' },
          h('h4', { className: 'pw-title' }, t.title),
          h(Tag, { tone: status.installed === true ? 'success' : 'neutral' },
            status.installed === true ? t.statusInstalled : t.statusIdle)) : null,
        chrome ? h('p', { className: 'pw-intro' }, t.intro) : null,
        state.statusError === null ? null : h(Notice, { kind: 'note' }, t.bridgeDown),
        state.error === null ? null : h(Notice, null, state.error),

        h('div', { className: 'pw-field' },
          h('div', { className: 'pw-fieldHead' },
            h('span', { className: 'pw-fieldLabel' }, t.enabled),
            h(Switch, {
              checked: fields.enabled === true,
              label: t.enabled,
              disabled: saving,
              onChange: (next) => actions.edit('enabled', next),
            })),
          h('p', { className: 'pw-fieldHint' }, t.enabledHint)),

        h(Field, {
          id: 'pw-proxy',
          label: t.proxy,
          hint: t.proxyHint,
          t,
          overridden: state.overrides.proxy === true,
          onReset: () => actions.reset('proxy'),
        }, h(Input, {
          id: 'pw-proxy',
          'aria-describedby': 'pw-proxy-hint',
          value: fields.proxy ?? '',
          placeholder: 'http://127.0.0.1:7890',
          disabled: saving,
          onChange: (event) => actions.edit('proxy', event.target.value),
        })),

        channelPicker(),
        advancedFields,

        h('div', { className: 'pw-foot' },
          h(Button, {
            variant: 'primary',
            disabled: saving || state.dirty !== true,
            onClick: () => actions.save(),
          }, saving ? t.saving : t.save),
          state.phase === 'saved'
            ? h(Tag, { tone: 'success' }, IconCheck === undefined ? t.saved : h(React.Fragment, null, h(IconCheck, { size: 14 }), ' ', t.saved))
            : null,
          state.dirty === true ? h(Button, { size: 'sm', disabled: saving, onClick: () => actions.discard() }, t.discard) : null,
          h(Button, { size: 'sm', disabled: saving || state.reloading === true, onClick: () => actions.reload(true) },
            IconRefresh === undefined ? null : h(IconRefresh, { size: 14 }),
            state.reloading === true ? t.reloading : t.reload)),

        h(StatusPanel, { t, status: state.status, proxy: fields.proxy, version: state.status?.version }),
        testBox,
        h(Notice, { kind: 'note' }, t.relationNote))
    }

    function ProxySummary(props) {
      const t = props.t
      const state = React.useSyncExternalStore(props.store.subscribe, props.store.getSnapshot)
      const status = state.status?.status
      if (status === undefined || status === null) {
        return h('span', { className: 'pw-summary' }, t.statusIdle)
      }
      const rules = status.rules ?? {}
      const count = Array.isArray(rules.include) ? rules.include.length : 0
      return h('span', { className: 'pw-summary' },
        status.installed === true
          ? t.statusInstalled + ' · ' + count
          : t.statusIdle)
    }

    // ── registration ─────────────────────────────────────────────────────────
    exports.inject = ['slots', 'locale', 'configForms']

    exports.apply = function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-proxy-whitelist: dictionaries')
      const bound = ctx.locale.bind(NS)
      /** The active locale's dictionary as a plain object, resolved per read. */
      const dictionary = () => {
        const entries = {}
        for (const key of Object.keys(zh)) {
          const value = bound(key)
          entries[key] = value === undefined || value === null ? key : value
        }
        return entries
      }
      const controller = createController(ctx, dictionary)
      /**
       * The face handed to every seat.
       *
       * Memoized on the locale revision rather than rebuilt per render: the slot
       * ledger calls `inject` whenever it re-reads its entry, and a fresh `t`
       * object each time makes every card in the panel look changed to React.
       */
      let faceCache
      let faceLocale
      const face = () => {
        const t = dictionary()
        const revision = ctx.locale?.revision ?? t.title
        if (faceCache === undefined || faceLocale !== revision) {
          faceCache = { store: controller.store, actions: controller.actions, t }
          faceLocale = revision
        }
        return faceCache
      }

      /** The card with its own header, for the seat that has no title above it. */
      const page = (props) => h(ProxyCard, props)
      /** The same card under a shell that already printed the plugin's name. */
      const pageWithoutHeader = (props) => h(ProxyCard, { ...props, chrome: false })
      /** Every panel seat answers both views it dispatches with. */
      const view = (Card) => (props) => (props.view === 'page' ? Card(props) : h(ProxySummary, props))

      ctx.slots.inject('settings.plugins.tab', () => ctx.slots.register({
        name: 'settings.plugins.tab',
        id: NS,
        order: 70,
        label: () => bound('tabLabel'),
        locale: NS,
        inject: face,
      }, page))

      ctx.slots.inject('plugins.item', () => ctx.slots.register({
        name: 'plugins.item',
        id: NS,
        order: 70,
        label: () => bound('title'),
        locale: NS,
        inject: face,
      }, view(pageWithoutHeader)))

      // The bundle seat is keyed by the package name, not by an id: the ledger
      // reads `key` here, and an `id` would be a second name for one page.
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config',
        key: PACKAGE_NAME,
        order: 70,
        label: () => bound('title'),
        locale: NS,
        inject: face,
      }, view(pageWithoutHeader)))

      ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
        name: 'plugins.row.config',
        key: ROW_CONFIG_KEY,
        order: 70,
        label: () => bound('title'),
        locale: NS,
        inject: face,
      }, view(pageWithoutHeader)))
    }

    /** Pure helpers, exposed so the test suite can pin them without React. */
    exports.__internals = { parseHosts, sameList, ruleFor, NS, PACKAGE_NAME, ROW_CONFIG_KEY }
    return module.exports
  },
})
