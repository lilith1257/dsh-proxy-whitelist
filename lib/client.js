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
 *   - `plugins.item` — a page in the **Plugins sidebar panel** (dispatched twice
 *     per entry: `view: "summary"` for the one-liner, `view: "page"` for the
 *     page itself).
 *   - `plugins.bundle.config` / `plugins.row.config` — the seats opened from the
 *     bundle's card or the **配置** control on its row.
 *
 * The card writes one batch through ctx.configForms with the revision it read.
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
      '.pw-modes{display:flex;flex-wrap:wrap;gap:4px;padding:4px;border-radius:12px;background:var(--dsw-alias-fill-l1,rgba(127,127,127,.09))}',
      '.pw-modes button{flex:1 1 62px;font:inherit;font-size:13px;color:inherit;cursor:pointer;padding:7px 9px;border:1px solid transparent;background:transparent;border-radius:9px}',
      '.pw-modes button[aria-pressed=true]{background:var(--dsw-alias-accent-fill,#2f6fed);color:white;font-weight:600}',
      '.pw-modes button:disabled{cursor:default;opacity:.65}',
      '.pw-policy{display:grid;gap:10px;min-width:0;overflow-wrap:anywhere}',
      '.pw-policy .pw-fieldHead{flex-wrap:wrap}',
      '.pw-nodeList{display:grid;gap:8px;max-height:380px;overflow:auto;padding:1px}',
      '.pw-node{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:7px;padding:10px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.2));border-radius:12px}',
      '.pw-node>.pw-wide{grid-column:1/-1;min-width:0;overflow-wrap:anywhere}',
      '.pw-channelRoute{display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:6px 0}',
      '.pw-channelRoute>span{flex:1 1 160px;overflow-wrap:anywhere}',
      '.pw-channelRoute>select{flex:1 1 145px;min-width:0;max-width:100%}',
      '.pw-policy select option{color:CanvasText;background:Canvas}',
      '.pw-file{font:inherit;font-size:12px;width:100%;min-width:0}',
      '.pw-policy textarea,.pw-policy input{min-width:0}',
      '.pw-policy .pw-advancedSummary{font-size:13px;font-weight:500;color:inherit}',
      '.pw-hostPage{max-width:780px;margin:0 auto;min-width:0;padding-top:2px}',
      '.pw-card{min-width:0;overflow-wrap:anywhere}',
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
      subTitle: '订阅链接',
      subHelp: '粘贴公网 HTTPS 订阅地址。支持 Clash YAML、Base64 和逐行分享链接。只更新节点，保留本地规则和渠道指定。保存后链接存于本机配置，可手动刷新。',
      subPreview: '导入订阅',
      subRefresh: '刷新订阅',
      subForget: '移除订阅链接',
      subForgetHint: '保存后将移除订阅链接，已导入节点保留为手动节点。',
      subCancel: '取消下载',
      subPending: '请先保存或放弃当前修改，再导入订阅。',
      subReady: (n, skip, removed) => '订阅预览 · 导入 ' + n + ' 个节点，跳过 ' + skip + ' 个无效或不支持的节点，移除 ' + removed + ' 个旧节点。请核对出口，10 分钟内保存。',
      subInactive: '保留了当前模式。要使用这些节点，请切换到规则或全局模式。',
      subAssign: '当前规则没有指定出口。请给模型渠道选择节点、添加分流规则或切换到全局模式。',
      subAddress: '请填写公网 HTTPS 订阅地址，不支持内网、回环地址或跨站跳转。',
      subDownload: '订阅下载失败，请检查网络、证书和订阅有效期。',
      subTimeout: '下载超过 12 秒，请稍后再试。',
      subSize: '订阅内容超过 2 MiB，无法导入。',
      subEmpty: '订阅中没有可用的受支持节点，请检查订阅格式和节点参数。',
      subExpired: '订阅预览已过期，请放弃修改后重新导入。',
      subBusy: '已有订阅正在下载，请稍后再试。',
      coreMissing: '没有找到 Mihomo。请安装 Clash Verge，或在启动 DSH 前将 DSH_MIHOMO_PATH 设为 Mihomo 的绝对路径。',
      coreFailed: 'Mihomo 未能加载节点，请检查内核版本、节点参数与本地运行权限。',
      coreState: '独立内核',
      coreIdle: 'Mihomo · 首次使用时启动',
      coreRunning: 'Mihomo · 运行中',
      nav: 'DSH 代理',
      policyTitle: '代理模式',
      whitelist: '白名单',
      rule: '规则',
      global: '全局',
      direct: '直连',
      whitelistHint: '勾选的主机使用下方代理。其他请求沿用 DSH 原路由。',
      ruleHint: '先看模型渠道，再从上到下匹配第一条规则。没有匹配项时直连。',
      globalHint: '当前 DSH 进程的外部请求都发往所选出口。回环和本地链路始终直连。',
      directHint: '当前 DSH 进程的请求直连，忽略 DSH 启动时设置的代理。',
      independent: '只作用于当前 DSH 的默认网络请求，不改系统代理或子进程环境。指定节点连接失败时不会自动直连。',
      importTitle: '导入 Clash YAML 或节点分享链接',
      importHint: '选择本地文件，或粘贴 YAML、Base64 或节点分享链接。保存会替换当前多节点配置并清除已存订阅地址，保留旧白名单。',
      importFile: '选择 YAML 文件',
      importPaste: '粘贴 YAML',
      importPreview: '预览配置',
      importBusy: '正在解析…',
      previewed: '这是导入预览。保存将替换原节点、策略组、规则和渠道指定。请先核对节点和流量去向。',
      ignoredKeys: '已忽略与代理分流无关的顶层设置数量',
      nodesTitle: '代理节点',
      nodeName: '节点名称',
      nodeUrl: '代理地址',
      nodeKeep: '留空保留已保存的地址和凭据',
      nodeHelp: '支持 HTTP、HTTPS、SOCKS5 地址和 ss://、vmess://、trojan:// 分享链接。后三种由独立的 Mihomo 内核处理。只使用可信节点。',
      addNode: '添加节点',
      tcp: '测延迟',
      tcpHint: '仅测试已保存节点的 TCP 连接。SOCKS5 支持仍为实验性功能。',
      tcpFailed: '无法连接',
      newAddress: '待更换地址',
      remove: '删除',
      groupsTitle: '策略组',
      groupName: '组名',
      groupMembers: '成员名称，用英文逗号分隔',
      groupChoice: '当前成员',
      addGroup: '添加策略组',
      groupHelp: '按名称填写节点、其他策略组或 DIRECT，再选择当前成员。',
      defaultTarget: '全局出口',
      routeDefault: 'DEFAULT · 白名单代理地址',
      routeAuto: '按规则匹配',
      bindTitle: '模型渠道单独代理',
      bindHint: '按协议、主机和端口指定。共用同一地址的模型共享设置。选择「按规则匹配」可取消指定。',
      orderedRules: '分流规则',
      ruleHelp: '每行一条，支持 DOMAIN、DOMAIN-SUFFIX、DOMAIN-KEYWORD、IP-CIDR、DST-PORT 和 MATCH。目标可写节点、策略组、DEFAULT、DIRECT、REJECT 或 DSH。MATCH 放在末行。',
      ruleRoutes: 'DIRECT 直接连接，REJECT 拒绝请求，DSH 沿用原路由。IP-CIDR 仅匹配 IPv4 地址，不解析域名。',
      routeCounts: '节点请求数',
      rejected: '拒绝',
      errorPolicy: '配置无效，请核对节点、策略组和规则。',
      errorName: '名称不能为空、重复、包含逗号或使用保留字。',
      errorNode: '请核对节点地址、协议参数、端口和凭据。',
      errorUnsupported: '不支持这个节点协议或参数。支持 HTTP、HTTPS、SOCKS5、SS、VMess 和 Trojan，无法跳过证书验证。',
      errorGroup: '仅支持 select 组。成员须存在，不可重复或循环引用。',
      errorRule: '规则格式或类型不支持，请检查该行。',
      errorTarget: '目标不存在，请核对规则、全局出口或渠道指定。',
      errorMatch: 'MATCH 必须是最后一条规则。',
      errorYaml: '无法解析 YAML。请检查格式、重复键和别名。不会读取远程订阅或外部规则集。',
      errorSize: '请导入不超过 256 KiB 的非空 YAML 文件。',
      errorLimit: '配置数量超出上限。最多 256 个节点、128 个组、4096 条规则、512 个渠道指定。',
      savedRules: '此处按已保存的设置判定。',
      title: '代理白名单',
      tabLabel: '代理白名单',
      intro: '勾选需要走代理的主机。列表来自 DSH 模型设置和 QQ 群友的独立服务商，相同主机会合并。',
      enabled: '启用代理分流',
      enabledHint: '关掉后不接管任何请求，全部走 DSH 原本的路由。',
      proxy: '代理地址',
      proxyHint: '只支持 HTTP 或 HTTPS 代理，留空保留原地址。下方运行状态会隐藏账号和密码。',
      proxyInvalid: '请输入有效的 HTTP 或 HTTPS 代理地址，例如 http://127.0.0.1:7890。',
      conflict: '配置已在别处修改。请先放弃草稿，核对最新规则后重新编辑。',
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
      excludeLabel: '沿用 DSH 原路由的主机',
      excludeHint: '排除规则优先于白名单。需要强制直连时，请在规则模式下使用 DIRECT。',
      includePlaceholder: '.example.com\napi.example.com',
      excludePlaceholder: 'internal.example.com',
      status: '运行状态',
      statusInstalled: '分流已生效',
      statusIdle: '未接管请求',
      statusNote: '说明',
      statusProxy: '当前代理',
      remoteProxy: '这个代理不在本机。请确认你信任它，明文 HTTP 请求的内容和凭据对代理可见。',
      statusRules: '生效规则',
      statusRequests: '已分流请求',
      requestsLine: (proxied, direct) => '白名单代理 ' + proxied + ' · DSH 原路由 ' + direct,
      reachable: '端口可达',
      reachableYes: '代理端口可连接',
      reachableNo: '代理端口连不上',
      probeTitle: '上游连通性',
      probeHint: '选择已保存且走代理的模型地址。检测会通过代理向该主机发送 HEAD /，不携带模型密钥，不跟随跳转。',
      probeSelect: '选择模型地址',
      probeRun: '检测上游',
      probeCancel: '取消检测',
      probeSave: '请先保存修改，再检测上游。',
      probeConnected: '代理已连接',
      probeFailed: '无法连接代理',
      probeTunnel: '代理接受了隧道请求',
      probeAuth: '代理认证失败，请检查账号和密码',
      probeRefused: '代理拒绝建立隧道',
      probeResponse: '上游已响应',
      probeNoKey: '检测未发送模型密钥，无法据此判断密钥是否有效。',
      probeTimeout: '检测超时',
      probeTLS: '上游 TLS 握手失败',
      probeProxyTLS: '代理 TLS 握手失败',
      probeUpstream: '隧道已建立，上游未返回有效响应',
      probeProxy: '代理没有完成隧道握手',
      probeMissing: '模型地址已变化，请重新拉取渠道。',
      probeDisabled: '请启用分流并将此模型地址指向代理节点，然后保存。',
      probeBusy: '已有检测在运行，请稍后再试。',
      probeCancelled: '检测已取消',
      probeError: '检测未完成，请检查状态接口。',
      test: '测试一条 URL',
      testPlaceholder: 'https://api.example.com/v1/chat/completions',
      testAction: '判定',
      testResult: (url, verdict, rule) => (rule === undefined || rule === '' ? url + ' → ' + verdict : url + ' → ' + verdict + '（规则 ' + rule + '）'),
      verdictProxy: '走代理',
      verdictDirect: '沿用 DSH 路由',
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
        '未勾选的渠道沿用 DSH 原本的网络设置。如果 DSH 已配置全局代理，这些请求仍可能经过它。',
    }
    const en = {
      subTitle: 'Subscription URL',
      subHelp: 'Use a public HTTPS subscription with Clash YAML, Base64 or one share link per line. Only nodes are imported. Local rules and overrides stay in place. Saving stores the URL locally for manual refresh.',
      subPreview: 'Import subscription',
      subRefresh: 'Refresh subscription',
      subForget: 'Remove subscription URL',
      subForgetHint: 'Saving removes the subscription URL and keeps its nodes as manual entries.',
      subCancel: 'Cancel download',
      subPending: 'Save or discard your draft before importing a subscription.',
      subReady: (n, skip, removed) => 'Preview · ' + n + ' imported, ' + skip + ' invalid or unsupported, ' + removed + ' old nodes removed. Review and save within 10 minutes.',
      subInactive: 'Current mode preserved. Choose Rule or Global to use these nodes.',
      subAssign: 'No rule currently selects an exit. Assign a model channel, add a rule or select Global mode.',
      subAddress: 'Use a public HTTPS URL. Private addresses and cross-origin redirects are blocked.',
      subDownload: 'Check the network, certificate and subscription validity.',
      subTimeout: 'Download exceeded 12 seconds. Try again later.',
      subSize: 'Subscription exceeds 2 MiB.',
      subEmpty: 'No usable nodes found. Check subscription format and protocol options.',
      subExpired: 'Preview expired. Discard the draft and import again.',
      subBusy: 'A download is already in progress.',
      coreMissing: 'Install Mihomo and set DSH_MIHOMO_PATH to its absolute path before starting DSH.',
      coreFailed: 'Mihomo failed to load. Check the core version, permissions and node options.',
      coreState: 'Private core',
      coreIdle: 'Mihomo · Starts on demand',
      coreRunning: 'Mihomo · Running',
      nav: 'DSH proxy',
      policyTitle: 'Routing mode',
      whitelist: 'Whitelist',
      rule: 'Rule',
      global: 'Global',
      direct: 'Direct',
      whitelistHint: 'Selected hosts use the proxy below. All others follow DSH routing.',
      ruleHint: 'Model overrides take priority, followed by the first matching rule. Unmatched requests go direct.',
      globalHint: 'All default outbound requests in this DSH process use the selected route. Loopback and link-local stay direct.',
      directHint: 'Connect directly in this DSH process, ignoring the startup proxy.',
      independent: 'Only the default transport in this DSH process changes. System and child settings stay intact. A failed node never falls back to a direct connection.',
      importTitle: 'Import Clash YAML or share links',
      importHint: 'Select a file or paste YAML, Base64 or share links. Saving replaces the multi-node profile, removes the saved subscription URL and preserves the original whitelist.',
      importFile: 'Choose YAML file',
      importPaste: 'Paste YAML',
      importPreview: 'Preview configuration',
      importBusy: 'Parsing…',
      previewed: 'Preview only. Saving replaces nodes, groups, rules and channel overrides. Review the destinations before saving.',
      ignoredKeys: 'Unrelated top-level options ignored',
      nodesTitle: 'Proxy nodes',
      nodeName: 'Node name',
      nodeUrl: 'Node address',
      nodeKeep: 'Leave blank to retain the address and credentials',
      nodeHelp: 'Use HTTP, HTTPS, SOCKS5 or share links for SS, VMess and Trojan. The last three use a private Mihomo process. Only use trusted nodes.',
      addNode: 'Add node',
      tcp: 'Measure latency',
      tcpHint: 'Tests the saved TCP endpoint only. SOCKS5 support is experimental.',
      tcpFailed: 'Unreachable',
      newAddress: 'Pending address change',
      remove: 'Remove',
      groupsTitle: 'Policy groups',
      groupName: 'Group name',
      groupMembers: 'Comma-separated member names',
      groupChoice: 'Selected member',
      addGroup: 'Add group',
      groupHelp: 'List nodes, other groups or DIRECT by name and choose the selected member.',
      defaultTarget: 'Global route',
      routeDefault: 'DEFAULT · whitelist endpoint',
      routeAuto: 'Follow rules',
      bindTitle: 'Model channel overrides',
      bindHint: 'Models sharing the same scheme, host and port share a route. Choose Follow rules to remove an override.',
      orderedRules: 'Ordered rules',
      ruleHelp: 'One rule per line. Use DOMAIN, DOMAIN-SUFFIX, DOMAIN-KEYWORD, IP-CIDR, DST-PORT or MATCH. Target a node, group, DEFAULT, DIRECT, REJECT or DSH. Put MATCH last.',
      ruleRoutes: 'DIRECT connects directly, REJECT blocks, DSH follows the original route. IP-CIDR matches IPv4 literals without DNS.',
      routeCounts: 'Requests per node',
      rejected: 'Rejected',
      errorPolicy: 'Check the nodes, groups and rules.',
      errorName: 'Names must be unique, nonempty and free of commas and reserved words.',
      errorNode: 'Check the node address, protocol options, port and credentials.',
      errorUnsupported: 'Unsupported protocol or option. Use HTTP, HTTPS, SOCKS5, SS, VMess or Trojan with certificate verification enabled.',
      errorGroup: 'Use select groups with existing, unique members and no cycles.',
      errorRule: 'Check the rule syntax and type on this line.',
      errorTarget: 'Unknown route. Check rule targets, the global route and channel overrides.',
      errorMatch: 'MATCH must be the final rule.',
      errorYaml: 'Check YAML syntax, duplicates and aliases. Remote providers and rule sets are unsupported.',
      errorSize: 'Choose a nonempty YAML file up to 256 KiB.',
      errorLimit: 'Limits are 256 nodes, 128 groups, 4096 rules and 512 channel overrides.',
      savedRules: 'The preview uses saved settings.',
      title: 'Proxy whitelist',
      proxyInvalid: 'Enter an HTTP or HTTPS proxy address such as http://127.0.0.1:7890.',
      conflict: 'Settings changed elsewhere. Discard the draft and review the current rules before editing.',
      tabLabel: 'Proxy whitelist',
      intro: 'Select hosts from DSH or QQ Groupmate. Providers with the same host share one rule.',
      enabled: 'Enable proxy routing',
      enabledHint: "When off, nothing is taken over and every request uses DSH's own routing.",
      proxy: 'Proxy address',
      proxyHint: 'HTTP or HTTPS only. Leave blank to keep the existing address.',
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
      excludeLabel: 'Hosts following the original DSH route',
      excludeHint: 'Exclusions take priority. Use DIRECT in rule mode to force a direct connection.',
      includePlaceholder: '.example.com\napi.example.com',
      excludePlaceholder: 'internal.example.com',
      status: 'Live status',
      statusInstalled: 'Routing active',
      statusIdle: 'Not routing',
      statusNote: 'Note',
      statusProxy: 'Proxy',
      remoteProxy: 'This proxy is remote. Use a trusted server because it can read plain HTTP requests and credentials.',
      statusRules: 'Active rules',
      statusRequests: 'Requests routed',
      requestsLine: (proxied, direct) => proxied + ' proxied · ' + direct + ' via DSH',
      reachable: 'Port reachable',
      reachableYes: 'Proxy port answers',
      reachableNo: 'Proxy port does not answer',
      probeTitle: 'Upstream connectivity',
      probeHint: 'Select a model origin routed through a saved proxy. The proxy sends HEAD / without model credentials or redirects.',
      probeSelect: 'Select a model origin',
      probeRun: 'Check upstream',
      probeCancel: 'Cancel check',
      probeSave: 'Save your changes before checking connectivity.',
      probeConnected: 'Proxy connected',
      probeFailed: 'Cannot connect to the proxy',
      probeTunnel: 'Proxy accepted the tunnel',
      probeAuth: 'Proxy authentication failed. Check the username and password.',
      probeRefused: 'Proxy rejected the tunnel',
      probeResponse: 'Upstream responded',
      probeNoKey: 'This check omits the model API key and cannot verify it.',
      probeTimeout: 'Check timed out',
      probeTLS: 'Upstream TLS handshake failed',
      probeProxyTLS: 'Proxy TLS handshake failed',
      probeUpstream: 'The tunnel opened but the upstream sent no valid response',
      probeProxy: 'The proxy did not complete the tunnel handshake',
      probeMissing: 'The model origin changed. Refresh the channel list.',
      probeDisabled: 'Enable routing, assign this model origin to a proxy and save.',
      probeBusy: 'A check is already running. Try again shortly.',
      probeCancelled: 'Check cancelled',
      probeError: 'Check failed. Verify that the status service is available.',
      test: 'Test a URL',
      testPlaceholder: 'https://api.example.com/v1/chat/completions',
      testAction: 'Resolve',
      testResult: (url, verdict, rule) => (rule === undefined || rule === '' ? url + ' → ' + verdict : url + ' → ' + verdict + ' (rule ' + rule + ')'),
      verdictProxy: 'proxied',
      verdictDirect: 'DSH routing',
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
        'Other channels keep the original DSH routing policy, which may already use a proxy.',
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
      const raw = String(rule ?? '').trim().toLowerCase().replace(/\.$/, '')
      const target = String(host ?? '').trim().toLowerCase().replace(/\.$/, '')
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
    function draftPolicy(value = {}) {
      return {
        mode: value.mode || 'whitelist',
        selected: value.selected || (value.mode === 'global' ? value.groups?.[0]?.name || value.nodes?.[0]?.name || 'DEFAULT' : ''),
        nodes: (value.nodes ?? []).map(({ name, endpoint, authenticated }) =>
          ({ name, endpoint, authenticated, source: name, url: '' })),
        groups: (value.groups ?? []).map(g => ({
          name: g.name, members: (g.proxies ?? []).join(', '), selected: g.selected || g.proxies?.[0] || '',
        })),
        rules: (value.rules ?? []).join('\n'),
        bindings: value.bindings ?? [],
      }
    }

    const membersOf = group => group.members.split(',').map(v => v.trim()).filter(Boolean)
    function policyPayload(draft) {
      return {
        ...draft,
        nodes: draft.nodes.map(({ name, url, source }) => ({ name, url, source })),
        groups: draft.groups.map(g => ({ name: g.name, proxies: membersOf(g), selected: g.selected })),
        rules: draft.rules.split(/\r?\n/).map(v => v.trim()).filter(Boolean),
      }
    }

    function policyMessage(t, error) {
      const [code, index] = error.message.split(' #')
      const key = ({
        'subscription-url': 'subAddress', 'subscription-address': 'subAddress', 'subscription-redirect': 'subAddress',
        'subscription-network': 'subDownload', 'subscription-http': 'subDownload', 'subscription-timeout': 'subTimeout',
        'subscription-size': 'subSize', 'subscription-empty': 'subEmpty', 'subscription-format': 'subEmpty',
        'subscription-expired': 'subExpired', 'subscription-busy': 'subBusy', 'core-missing': 'coreMissing',
        'core-failed': 'coreFailed', 'name-invalid': 'errorName', 'node-url': 'errorNode', 'node-unsupported': 'errorUnsupported',
        'node-options': 'errorUnsupported', 'group-cycle': 'errorGroup', 'group-unsupported': 'errorGroup',
        'group-members': 'errorGroup', 'rule-invalid': 'errorRule', 'rule-unsupported': 'errorRule',
        'rule-target': 'errorTarget', 'binding-invalid': 'errorTarget', 'selection-invalid': 'errorTarget',
        'match-last': 'errorMatch', 'yaml-invalid': 'errorYaml', 'yaml-providers': 'errorYaml',
        'yaml-size': 'errorSize', 'group-limit': 'errorLimit', 'node-limit': 'errorLimit',
        'rule-limit': 'errorLimit', 'binding-limit': 'errorLimit', revision: 'conflict',
      })[code] ?? 'errorPolicy'
      return t[key] + (/^\d+$/.test(index) ? ' #' + index : '')
    }

    function createController(ctx, dictionary) {
      const lifetime = new AbortController()
      let savePending
      let reloadPending
      let pendingProbe
      let pendingNode
      let nodeRevision
      let probeRevision
      let savedTimer
      let unsubscribeScope
      let lastRefresh = 0
      let lastChannels = 0
      const dirtyKeys = new Set()
      let draftRevision
      let ticket
      let request
      let stagedYaml
      let committed
      // The Host's settings mirror may arrive one event after an owner-only policy write.
      const formSnapshot = () => {
        const snap = scope?.getSnapshot()
        if (!committed || !snap) return snap
        if (snap.revision >= committed.revision) {
          committed = undefined
          return snap
        }
        return { ...snap, revision: committed.revision, value: { ...snap.value, ...committed.value } }
      }
      const markDirty = (key) => {
        clearNodes()
        clearProbe()
        store.update({ testResult: null })
        if (dirtyKeys.size === 0) draftRevision = formSnapshot()?.revision
        dirtyKeys.add(key)
      }
      const stale = () => dirtyKeys.size > 0 && draftRevision !== undefined
        && draftRevision !== formSnapshot()?.revision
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
          if (next !== entryId) {
            ready = false
            committed = stagedYaml = ticket = undefined
            dirtyKeys.clear()
          }
          entryId = next
          scope = ctx.configForms?.get(next)
          if (scope?.subscribe) unsubscribeScope = scope.subscribe(() => sync())
        }
        sync()
      }

      const store = createStore({
        fields: { enabled: true, proxy: '', include: '', exclude: '', policy: draftPolicy() },
        imported: null,
        subscriptionPreview: null,
        fetchingSubscription: false,
        forget: false,
        checkingNode: null,
        nodeResults: {},
        overrides: {},
        dirty: false,
        phase: 'idle',
        error: null,
        status: null,
        statusError: null,
        testUrl: '',
        testResult: null,
        testing: false,
        probeOrigin: '',
        probeResult: null,
        probing: false,
        channels: null,
        channelsError: null,
        channelsLoading: false,
        reloading: false,
        baseline: 'pending',
      })

      function clearNodes() {
        pendingNode?.abort()
        pendingNode = undefined
        store.update({ checkingNode: null, nodeResults: {} })
      }

      const checkNode = async name => {
        if (pendingNode || store.getSnapshot().dirty || lifetime.signal.aborted) return
        const request = new AbortController()
        pendingNode = request
        nodeRevision = formSnapshot()?.revision
        store.update({ checkingNode: name })
        try {
          const result = await callBridge('/node', { name },
            AbortSignal.any([lifetime.signal, request.signal, AbortSignal.timeout(4000)]))
          if (pendingNode === request && !lifetime.signal.aborted) {
            store.update({ nodeResults: { ...store.getSnapshot().nodeResults, [name]: result } })
          }
        } catch {
          if (pendingNode === request && !lifetime.signal.aborted) {
            store.update({ nodeResults: { ...store.getSnapshot().nodeResults, [name]: { error: true } } })
          }
        } finally {
          if (pendingNode === request) {
            pendingNode = undefined
            store.update({ checkingNode: null })
          }
        }
      }

      function clearProbe() {
        pendingProbe?.abort()
        pendingProbe = undefined
        store.update({ probing: false, probeResult: null })
      }

      /** Only explicit user actions start network checks. */
      const probe = async () => {
        const { probeOrigin, dirty, phase } = store.getSnapshot()
        if (!probeOrigin || pendingProbe || dirty || phase === 'saving' || lifetime.signal.aborted) return
        const request = new AbortController()
        pendingProbe = request
        probeRevision = formSnapshot()?.revision
        store.update({ probing: true, probeResult: null })
        try {
          const result = await callBridge('/probe', { origin: probeOrigin },
            AbortSignal.any([lifetime.signal, request.signal, AbortSignal.timeout(11000)]))
          if (pendingProbe === request && !lifetime.signal.aborted) store.update({ probeResult: result })
        } catch (error) {
          if (pendingProbe !== request || lifetime.signal.aborted) return
          const key = ({
            'core-missing': 'coreMissing', 'core-failed': 'coreFailed', 'unknown-channel': 'probeMissing', 'probe-busy': 'probeBusy',
            'invalid-proxy': 'proxyInvalid', 'not-selected': 'probeDisabled',
          })[error.message] ?? 'probeError'
          store.update({ probeResult: { error: key } })
        } finally {
          if (pendingProbe === request) {
            pendingProbe = undefined
            store.update({ probing: false })
          }
        }
      }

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
        const snapshot = formSnapshot()
        if (snapshot?.revision !== nodeRevision && (pendingNode || Object.keys(store.getSnapshot().nodeResults).length)) clearNodes()
        if (snapshot?.revision !== probeRevision && (pendingProbe || store.getSnapshot().probeResult)) clearProbe()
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
          policy: draftPolicy(value),
          proxy: '',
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
        const snapshot = formSnapshot()
        const resolved = snapshot?.value?.[key]
        if (key === 'enabled') {
          return (staged === true) === (resolved !== false) ? undefined : { write: 'set', value: staged === true }
        }
        if (key === 'proxy') {
          const text = String(staged ?? '').trim()
          if (text === '') return undefined
          let url
          try { url = new URL(text) } catch { return { write: 'refuse', reason: 'proxyInvalid' } }
          if (!/^https?:\/\//i.test(text) || !url.hostname || url.port === '0') {
            return { write: 'refuse', reason: 'proxyInvalid' }
          }
          // Catch the one value that used to save fine and then keep DSH from
          // starting: undici's ProxyAgent takes an origin, not a URL, so a path
          // or query makes it throw at load time. Refusing it here means the
          // reader sees the problem while they can still edit the field.
          //
          // A bare trailing slash is the *same* origin and must pass: the card
          // itself renders the stored value as `http://host:port/`, so refusing
          // it would block re-saving an address the panel just showed.
          if (url.pathname !== '/' || /[?#]/.test(text)) {
            return { write: 'refuse', reason: 'proxyPath' }
          }
          return text === resolved ? undefined : { write: 'set', value: text }
        }
        const list = parseHosts(staged)
        return sameList(list, Array.isArray(resolved) ? resolved : []) ? undefined : { write: 'set', value: list }
      }

      const edit = (key, value) => {
        if (store.getSnapshot().phase === 'saving') return
        markDirty(key)
        store.update({ phase: 'idle', fields: { ...store.getSnapshot().fields, [key]: value }, dirty: true, error: null })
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
        if (blocked('include') || store.getSnapshot().phase === 'saving') return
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
        markDirty('include')
        store.update({
          phase: 'idle',
          fields: { ...snapshot.fields, include: next.join('\n') },
          dirty: true,
          error: null,
        })
      }

      const removeRule = (rule) => {
        const next = parseHosts(store.getSnapshot().fields.include).filter((entry) => entry.toLowerCase() !== String(rule).toLowerCase())
        markDirty('include')
        store.update({ phase: 'idle', fields: { ...store.getSnapshot().fields, include: next.join('\n') }, dirty: true, error: null })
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
          const channels = Array.isArray(value?.channels) ? value.channels : []
          const previous = store.getSnapshot().probeOrigin
          if (!channels.some(channel => channel.origins?.includes(previous))) {
            clearProbe()
            store.update({ probeOrigin: '' })
          }
          store.update({ channels, channelsError: null })
        } catch (error) {
          if (lifetime.signal.aborted) return
          store.update({ channelsError: String(error?.message ?? error) })
        } finally {
          if (!lifetime.signal.aborted) store.update({ channelsLoading: false })
        }
      }

      const dropTicket = () => {
        if (ticket) void callBridge('/policy', { action: 'discard', ticket }, lifetime.signal).catch(() => {})
        ticket = undefined
      }
      const subscribe = async link => {
        const { dirty, phase } = store.getSnapshot()
        if (dirty || request || phase === 'preview' || phase === 'saving' || !formSnapshot()?.value || formSnapshot().writable === false) return false
        const revision = formSnapshot().revision
        request = new AbortController()
        store.update({ phase: 'preview', error: null, fetchingSubscription: true })
        try {
          const response = await callBridge('/policy', { action: 'subscribe', revision, link },
            AbortSignal.any([lifetime.signal, request.signal, AbortSignal.timeout(16000)]))
          if (lifetime.signal.aborted || request.signal.aborted) return false
          if (revision !== formSnapshot().revision) throw new Error('revision')
          ticket = response.ticket
          stagedYaml = undefined
          edit('policy', draftPolicy(response.policy))
          const { imported, skipped, removed } = response
          store.update({ subscriptionPreview: { imported, skipped, removed }, imported: null, forget: false })
          return true
        } catch (error) {
          if (!lifetime.signal.aborted) store.update({ error: request.signal.aborted ? null : policyMessage(dictionary(), error) })
          return false
        } finally {
          request = undefined
          if (!lifetime.signal.aborted) store.update({ phase: 'idle', fetchingSubscription: false })
        }
      }
      const preview = async yaml => {
        if (store.getSnapshot().phase === 'saving' || !formSnapshot()?.value || formSnapshot().writable === false) return false
        if (stale()) {
          store.update({ error: dictionary().conflict })
          return false
        }
        const revision = formSnapshot().revision
        store.update({ phase: 'preview', error: null })
        try {
          const response = await callBridge('/policy', { action: 'preview', yaml }, lifetime.signal)
          if (lifetime.signal.aborted) return false
          if (revision !== formSnapshot().revision) throw new Error('revision')
          dropTicket()
          stagedYaml = yaml
          edit('policy', draftPolicy(response.policy))
          store.update({ imported: response.ignored, subscriptionPreview: null, forget: false })
          return true
        } catch (error) {
          if (!lifetime.signal.aborted) store.update({ phase: 'idle', error: policyMessage(dictionary(), error) })
          return false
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
        // One revision-fenced write prevents a partially updated routing policy.
        const { policy, ...staged } = pickDirty(store.getSnapshot().fields)
        const ops = []
        if (stale()) {
          store.update({ phase: 'idle', error: dictionary().conflict })
          return 1
        }
        for (const [key, value] of Object.entries(staged)) {
          const plan = planFor(key, value)
          if (!plan) continue
          if (plan.write === 'refuse') {
            store.update({ phase: 'idle', error: dictionary()[plan.reason] })
            return 1
          }
          ops.push({ op: 'set', path: [key], value: plan.value })
        }
        store.update({ phase: 'saving', error: null })
        try {
          if (policy) {
            const revision = draftRevision ?? formSnapshot().revision
            const changes = Object.fromEntries(ops.map(op => [op.path[0], op.value]))
            const result = await callBridge('/policy', {
              action: 'save', revision, ...changes, policy: policyPayload(policy), yaml: stagedYaml, ticket,
              forget: store.getSnapshot().forget,
            }, lifetime.signal)
            if (lifetime.signal.aborted) return 1
            delete changes.proxy
            committed = { revision: result.revision, value: { ...changes, ...result.policy } }
            ticket = stagedYaml = undefined
            store.update({ imported: null, subscriptionPreview: null, forget: false })
          } else if (ops.length && !await scope.mutate(ops, draftRevision ?? formSnapshot().revision)) {
            throw new Error(stale() ? dictionary().conflict : dictionary().writeRefused)
          }
        } catch (error) {
          store.update({ phase: 'idle', error: policy ? policyMessage(dictionary(), error) : error instanceof Error ? error.message : String(error) })
          return 1
        }
        if (lifetime.signal.aborted) return 1
        dirtyKeys.clear()
        sync()
        if (policy || ops.length) await reload(true)
        if (lifetime.signal.aborted) return 1
        store.update({ phase: 'saved', error: null })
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
        if (store.getSnapshot().phase === 'saving') return Promise.resolve(1)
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
        if (!scope || lifetime.signal.aborted || store.getSnapshot().phase === 'saving') return
        if (stale() || scope.getSnapshot().writable === false) {
          store.update({ error: stale() ? dictionary().conflict : dictionary().settingsReadOnly })
          return
        }
        if (blocked(key)) {
          store.update({ error: isUnreadable() ? dictionary().unreadable : dictionary().notReady })
          return
        }
        try {
          store.update({ phase: 'saving', error: null })
          if (!await scope.mutate([{ op: 'unset', path: [key] }], scope.getSnapshot().revision)) {
            throw new Error(dictionary().writeRefused)
          }
          dirtyKeys.delete(key)
          draftRevision = scope.getSnapshot().revision
          sync()
          await reload(true).catch(() => undefined)
        } catch (error) {
          store.update({ error: error instanceof Error ? error.message : String(error) })
        } finally {
          store.update({ phase: 'idle' })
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
          preview,
          subscribe,
          cancelDownload: () => request?.abort(),
          forget: () => { edit('policy', store.getSnapshot().fields.policy); store.update({ forget: true }) },
          save,
          reset: resetField,
          reload,
          discard: () => {
            dropTicket()
            dirtyKeys.clear()
            stagedYaml = undefined
            sync(true)
            store.update({ imported: null, subscriptionPreview: null, forget: false, error: null, phase: 'idle' })
          },
          refresh,
          test,
          probe,
          checkNode,
          cancelProbe: clearProbe,
          setProbeOrigin: (origin) => { clearProbe(); store.update({ probeOrigin: origin }) },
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
        rules.mode ? h('div', { className: 'pw-status' },
          row(t.policyTitle, t[rules.mode] ?? '—'),
          status.core ? row(t.coreState, ({ idle: t.coreIdle, missing: t.coreMissing, failed: t.coreFailed,
            running: t.coreRunning, starting: t.reloading })[status.core]) : null,
          rules.mode === 'global' ? row(t.defaultTarget, rules.selected) : null,
          rules.mode === 'rule' ? row(t.statusRules, (rules.rules?.length ?? 0) + ' · ' + t.bindTitle + ' ' + (rules.bindings?.length ?? 0)) : null,
          row(t.statusRequests, [t.verdictProxy + ' ' + (requests.proxied ?? 0), t.direct + ' ' + (requests.direct ?? 0),
            'DSH ' + (requests.inherited ?? 0), t.rejected + ' ' + (requests.rejected ?? 0)].join(' · ')),
          row(t.routeCounts, Object.entries(requests.byNode ?? {}).map(([node, n]) => node + ' × ' + n).join(' · ') || '—'),
          rules.error ? row(t.statusNote, policyMessage(t, new Error(rules.error))) : null)
          : h('div', { className: 'pw-status' },
          row(t.statusProxy, (status.proxy ?? '—')
            + (status.proxyIsLocal === false ? ' ⚠ ' + t.remoteProxy : '')),
          row(t.reachable, status.reachable === null || status.reachable === undefined
            ? '—'
            : status.reachable === true ? t.reachableYes : t.reachableNo),
          row(t.statusRules, include.length === 0 && exclude.length === 0
            ? '—'
            : (include.join(', ') || '—') + (exclude.length === 0 ? '' : ' · −' + exclude.join(', '))),
          row(t.statusRequests, t.requestsLine(Number(requests.proxied ?? 0), Number(requests.direct ?? 0))),
          row(t.statusNote, status.note ?? '—')))
    }

    function UpstreamCheck({ t, state, actions }) {
      const origins = (state.channels ?? []).flatMap(channel => channel.origins ?? [])
      if (!origins.length) return null
      const result = state.probeResult
      const outcome = result?.outcome
      const messages = {
        'proxy-auth': t.probeAuth, 'tunnel-refused': t.probeRefused, timeout: t.probeTimeout,
        'upstream-tls': t.probeTLS, 'proxy-tls': t.probeProxyTLS, 'upstream-error': t.probeUpstream,
        'proxy-error': result?.proxyConnected ? t.probeProxy : t.probeFailed, cancelled: t.probeCancelled,
      }
      const parts = []
      if (result?.node) parts.push(result.node)
      if (result?.proxyConnected) parts.push(t.probeConnected)
      if (result?.tunnelStatus === 200) parts.push(t.probeTunnel + ' (200)')
      if (outcome === 'response') parts.push(t.probeResponse + ' HTTP ' + result.upstreamStatus)
      else if (outcome) parts.push((messages[outcome] ?? t.probeError)
        + (result.tunnelStatus && result.tunnelStatus !== 200 ? ' (' + result.tunnelStatus + ')' : ''))
      if (Number.isFinite(result?.elapsedMs)) parts.push(result.elapsedMs + ' ms')
      return h('section', { className: 'pw-card' },
        h('div', { className: 'pw-head' }, h('h4', { className: 'pw-title' }, t.probeTitle)),
        h('p', { className: 'pw-fieldHint' }, state.dirty ? t.probeSave : t.probeHint),
        h('div', { className: 'pw-row' },
          h('select', {
            className: 'pw-input', style: { flex: '1 1 180px', minWidth: 0 },
            'aria-label': t.probeSelect, value: state.probeOrigin,
            onChange: event => actions.setProbeOrigin(event.target.value),
          }, h('option', { value: '' }, t.probeSelect),
          origins.map(origin => h('option', { key: origin, value: origin }, origin))),
          state.probing
            ? h(Button, { size: 'sm', onClick: actions.cancelProbe }, t.probeCancel)
            : h(Button, { size: 'sm', disabled: !state.probeOrigin || state.dirty || state.phase === 'saving',
                onClick: actions.probe }, t.probeRun)),
        result ? h(Notice, { kind: outcome === 'response' ? 'note' : 'error' },
          result.error ? t[result.error] : parts.join(' · ')) : null,
        [401, 403].includes(result?.upstreamStatus) ? h('p', { className: 'pw-fieldHint' }, t.probeNoKey) : null)
    }

    function PolicyPanel({ state, actions, t, disabled }) {
      const p = state.fields.policy
      const [link, setLink] = React.useState('')
      const [yaml, setYaml] = React.useState('')
      const [fileError, setFileError] = React.useState(false)
      const locked = disabled || state.baseline !== 'valued'
      const patch = changes => actions.edit('policy', { ...p, ...changes })
      const update = (key, i, change) => patch({ [key]: p[key].map((entry, j) => j === i ? { ...entry, ...change } : entry) })
      // Names are routing references. Keep them in sync when a node or group is renamed.
      const rename = (key, i, name) => {
        const item = p[key][i]
        const old = item.refName ?? item.name
        if (!name || name.includes(',') || name !== name.trim() || options.includes(name)) {
          update(key, i, { name, refName: old })
          return
        }
        if (!old) return update(key, i, { name, refName: name })
        const replace = value => value === old ? name : value
        patch({
          selected: replace(p.selected),
          nodes: p.nodes.map((n, j) => key === 'nodes' && j === i ? { ...n, name, refName: name } : n),
          groups: p.groups.map((g, j) => ({
            ...g, ...(key === 'groups' && j === i ? { name, refName: name } : {}),
            selected: replace(g.selected), members: membersOf(g).map(replace).join(', '),
          })),
          bindings: p.bindings.map(b => ({ ...b, target: replace(b.target) })),
          rules: p.rules.split('\n').map(line => {
            const parts = line.split(',')
            const target = parts[0].trim().toUpperCase() === 'MATCH' ? 1 : 2
            if (parts[target]?.trim() === old) parts[target] = name
            return parts.join(',')
          }).join('\n'),
        })
      }
      const remove = (key, i) => patch({
        [key]: p[key].filter((_, j) => j !== i),
        selected: p.mode !== 'global' && p[key][i].name === p.selected ? '' : p.selected,
      })
      const names = [...p.groups, ...p.nodes].map(row => row.name).filter(Boolean)
      const options = [...new Set([...names, 'DEFAULT', 'DIRECT', 'REJECT', 'DSH'])]
      const select = (label, value, items, set, automatic) => h('select', {
        className: 'pw-input', value, 'aria-label': label, disabled: locked,
        onChange: e => set(e.target.value),
      }, automatic ? h('option', { value: '' }, t.routeAuto) : null,
      value && !items.includes(value) ? h('option', { value }, '⚠ ' + value) : null,
      [...new Set(items)].map(name => h('option', { key: name, value: name }, name === 'DEFAULT' ? t.routeDefault : name)))
      const hint = text => h('p', { className: 'pw-fieldHint' }, text)
      const header = (title, add, action) => h('div', { className: 'pw-fieldHead' },
        h('span', { className: 'pw-fieldLabel' }, title),
        add ? h(Button, { size: 'sm', disabled: locked, onClick: action }, add) : null)
      const available = (state.channels ?? []).flatMap(c => (c.origins ?? []).map(origin => [origin, c.label]))
      const channels = new Map(available)
      for (const binding of p.bindings) if (!channels.has(binding.origin)) channels.set(binding.origin, binding.origin)
      const bind = (origin, target) => {
        const bindings = p.bindings.filter(b => b.origin !== origin)
        if (target) bindings.push({ origin, target })
        patch({ bindings })
      }
      const subscribed = state.status?.config?.subscribed === true
      const subscription = h('div', { className: 'pw-policy' },
        header(t.subTitle),
        hint(t.subHelp),
        h('input', { className: 'pw-input', 'aria-label': t.subTitle, placeholder: 'https://…',
          type: 'password', autoComplete: 'new-password', spellCheck: false, value: link,
          disabled: locked || state.dirty, onChange: e => setLink(e.target.value) }),
        h('div', { className: 'pw-row' },
          state.fetchingSubscription ? h(Button, { size: 'sm', onClick: actions.cancelDownload }, t.subCancel)
            : h(Button, { size: 'sm', disabled: locked || state.dirty || (!link.trim() && !subscribed),
              onClick: async () => { if (await actions.subscribe(link.trim())) setLink('') } },
              link.trim() || !subscribed ? t.subPreview : t.subRefresh),
          subscribed ? h(Button, { size: 'sm', disabled: locked || state.dirty, onClick: actions.forget }, t.subForget) : null),
        state.forget ? h(Notice, { kind: 'note' }, t.subForgetHint)
          : state.subscriptionPreview ? h(Notice, { kind: 'note' },
              t.subReady(state.subscriptionPreview.imported, state.subscriptionPreview.skipped, state.subscriptionPreview.removed))
          : state.dirty ? hint(t.subPending) : null,
        state.subscriptionPreview && ['whitelist', 'direct'].includes(p.mode)
          ? h(Notice, { kind: 'note' }, t.subInactive) : null,
        state.subscriptionPreview && p.mode === 'rule' && !p.rules.trim() && !p.bindings.length
          ? h(Notice, { kind: 'note' }, t.subAssign) : null)
      const importBox = h('details', { className: 'pw-advanced' },
        h('summary', { className: 'pw-advancedSummary' }, t.importTitle),
        h('div', { className: 'pw-policy' },
          hint(t.importHint),
          h('input', { type: 'file', className: 'pw-file', accept: '.yaml,.yml,.txt,text/plain,text/yaml,application/yaml',
            'aria-label': t.importFile, disabled: locked, onChange: async e => {
              const file = e.target.files?.[0]
              if (!file) return
              e.target.value = ''
              setYaml('')
              setFileError(false)
              try {
                if (file.size > 262144) throw new Error()
                const text = await file.text()
                if (!text) throw new Error()
                await actions.preview(text)
              } catch { setFileError(true) }
            } }),
          h('textarea', { className: 'pw-list', rows: 5, value: yaml, disabled: locked, autoComplete: 'off',
            spellCheck: false, 'aria-label': t.importPaste, placeholder: 'proxies:\n  - {name: Local, type: http, server: 127.0.0.1, port: 7890}\nrules:\n  - MATCH,Local',
            onChange: e => { setYaml(e.target.value); setFileError(false) } }),
          fileError ? h(Notice, null, t.errorSize) : null,
          h('div', { className: 'pw-row' }, h(Button, { size: 'sm', disabled: locked || !yaml.trim(),
            onClick: async () => { if (await actions.preview(yaml)) setYaml('') } },
          state.phase === 'preview' ? t.importBusy : t.importPreview))))
      const advanced = p.mode === 'rule' || p.mode === 'global'
      const nodes = (advanced || state.subscriptionPreview) && h('div', { className: 'pw-policy' },
        header(t.nodesTitle + ' · ' + p.nodes.length, t.addNode,
          () => patch({ nodes: [...p.nodes, { name: '', url: '' }] })),
        hint(t.nodeHelp + ' ' + t.tcpHint),
        h('div', { className: 'pw-nodeList' }, p.nodes.map((node, i) => {
          const measure = Object.hasOwn(state.nodeResults, node.name) ? state.nodeResults[node.name] : undefined
          const endpoint = node.endpoint ?? (state.imported === null
            ? state.status?.config?.nodes?.find(n => n.name === node.source)?.endpoint : undefined)
          return h('div', { className: 'pw-node', key: i },
            h('input', { className: 'pw-input', value: node.name, disabled: locked, placeholder: t.nodeName,
              'aria-label': t.nodeName + ' ' + (i + 1), onChange: e => rename('nodes', i, e.target.value) }),
            h(Button, { size: 'sm', disabled: locked, onClick: () => remove('nodes', i) }, t.remove),
            endpoint ? h('div', { className: 'pw-wide pw-row' },
              h('span', { className: 'pw-fieldHint pw-mono', style: { flex: 1 } }, node.url ? t.newAddress : endpoint),
              measure ? h(Tag, { tone: measure.reachable ? 'success' : 'danger' },
                measure.error ? t.probeError : measure.reachable ? measure.elapsedMs + ' ms' : t.tcpFailed) : null,
              h(Button, { size: 'sm', disabled: locked || state.dirty || !!state.checkingNode,
                onClick: () => actions.checkNode(node.name) }, state.checkingNode === node.name ? t.reloading : t.tcp)) : null,
            h('input', { className: 'pw-input pw-wide', type: 'password', autoComplete: 'new-password',
              placeholder: node.source ? t.nodeKeep : 'http://127.0.0.1:7890',
              'aria-label': t.nodeUrl + ' ' + (i + 1), value: node.url, disabled: locked,
              onChange: e => update('nodes', i, { url: e.target.value }) }))
        })))
      const groups = advanced && h('div', { className: 'pw-policy' },
        header(t.groupsTitle + ' · ' + p.groups.length, t.addGroup,
          () => patch({ groups: [...p.groups, { name: '', members: p.nodes.map(n => n.name).join(', '), selected: p.nodes[0]?.name || '' }] })),
        p.groups.length ? hint(t.groupHelp) : null,
        p.groups.map((group, i) => h('div', { key: i, className: 'pw-node' },
          h('input', { className: 'pw-input', disabled: locked, 'aria-label': t.groupName + ' ' + (i + 1), value: group.name,
            placeholder: t.groupName, onChange: e => rename('groups', i, e.target.value) }),
          h(Button, { size: 'sm', disabled: locked, onClick: () => remove('groups', i) }, t.remove),
          h('input', { className: 'pw-input pw-wide', disabled: locked, 'aria-label': t.groupMembers + ' ' + (i + 1),
            placeholder: t.groupMembers, value: group.members, onChange: e => {
              const members = e.target.value
              const choices = membersOf({ members })
              update('groups', i, { members, selected: choices.includes(group.selected) ? group.selected : choices[0] || '' })
            } }),
          h('label', { className: 'pw-wide pw-fieldHint' }, t.groupChoice,
            select(t.groupChoice + ' ' + group.name, group.selected, membersOf(group), selected => update('groups', i, { selected }))))))
      const routes = p.mode === 'rule' && h('div', { className: 'pw-policy' },
        header(t.bindTitle, t.channelsFetch, () => actions.listChannels({ fresh: true })),
        hint(t.bindHint),
        state.channelsError ? h(Notice, null, state.channelsError) : null,
        !channels.size ? hint(state.channels ? t.channelsEmpty : t.channelsLoading) : null,
        [...channels].map(([origin, label]) => h('div', { className: 'pw-channelRoute', key: origin },
          h('span', { className: 'pw-channelText' }, h('span', { className: 'pw-channelName' }, label),
            label !== origin ? h('span', { className: 'pw-channelHost pw-mono' }, origin) : null),
          select(origin, p.bindings.find(b => b.origin === origin)?.target || '', options, target => bind(origin, target), true))),
        header(t.orderedRules),
        hint(t.ruleHelp),
        h('textarea', { className: 'pw-list', rows: Math.max(4, Math.min(10, p.rules.split('\n').length)),
          'aria-label': t.orderedRules, spellCheck: false, disabled: locked, value: p.rules,
          placeholder: 'DOMAIN-SUFFIX,example.com,DEFAULT\nMATCH,DIRECT', onChange: e => patch({ rules: e.target.value }) }),
        hint(t.ruleRoutes))
      return h('div', { className: 'pw-policy' },
        header(t.policyTitle),
        h('div', { className: 'pw-modes', role: 'group', 'aria-label': t.policyTitle },
          ['whitelist', 'rule', 'global', 'direct'].map(mode => h('button', {
            type: 'button', key: mode, disabled: locked, 'aria-pressed': p.mode === mode,
            onClick: () => patch({ mode, selected: mode === 'global'
              ? p.selected || names[0] || 'DEFAULT'
              : options.includes(p.selected) ? p.selected : '' }),
          }, t[mode]))),
        hint(t[p.mode + 'Hint'] || t.errorPolicy),
        subscription,
        importBox,
        state.imported === null ? null : h(Notice, { kind: 'note' }, t.previewed
          + (state.imported ? ' ' + t.ignoredKeys + ' ' + state.imported : '')),
        p.mode === 'global' ? h('label', { className: 'pw-fieldLabel' }, t.defaultTarget,
          select(t.defaultTarget, p.selected || names[0] || 'DEFAULT', options, selected => patch({ selected }))) : null,
        nodes, groups, routes)
    }

    function ProxyCard(props) {
      const t = props.t
      const state = React.useSyncExternalStore(props.store.subscribe, props.store.getSnapshot)
      const actions = props.actions
      const fields = state.fields
      const saving = state.phase === 'saving' || state.phase === 'preview'
      const legacy = fields.policy.mode === 'whitelist'
      const readOnly = state.writable === false || state.baseline === 'settled'
      const status = state.status?.status ?? {}
      const chrome = props.chrome !== false

      React.useEffect(() => {
        // Two reads on mount: the host's routing status, and the provider routes
        // it already serves. Both describe the host, and neither can be derived
        // from the form's own state.
        actions.refresh()
        actions.listChannels()
      }, [])

      const verdict = result => result.node
        ? [result.target, result.node].filter((name, i, arr) => name && arr.indexOf(name) === i).join(' → ')
        : result.proxied === true ? t.verdictProxy : t.verdictDirect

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
                    disabled: saving || readOnly,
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
                  disabled: saving || readOnly,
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
          disabled: saving || readOnly,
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
          disabled: saving || readOnly,
          onChange: (event) => actions.edit('exclude', event.target.value),
        })))

      const testBox = h('section', { className: 'pw-card' },
        h('div', { className: 'pw-head' }, h('h4', { className: 'pw-title' }, t.test)),
        state.dirty ? h('p', { className: 'pw-fieldHint' }, t.savedRules) : null,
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
        readOnly ? h(Notice, { kind: 'note' }, state.baseline === 'settled' ? t.settingsUnavailable : t.settingsReadOnly) : null,
        state.error === null ? null : h(Notice, null, state.error),

        h('div', { className: 'pw-field' },
          h('div', { className: 'pw-fieldHead' },
            h('span', { className: 'pw-fieldLabel' }, t.enabled),
            h(Switch, {
              checked: fields.enabled === true,
              label: t.enabled,
              disabled: saving || readOnly,
              onChange: (next) => actions.edit('enabled', next),
            })),
          h('p', { className: 'pw-fieldHint' }, t.enabledHint)),

        h(PolicyPanel, { t, state, actions, disabled: saving || readOnly }),
        fields.policy.mode === 'direct' ? null : h(Field, {
          id: 'pw-proxy',
          label: legacy ? t.proxy : t.routeDefault,
          hint: t.proxyHint,
          t,
          overridden: state.overrides.proxy === true,
          onReset: () => actions.reset('proxy'),
        }, h(Input, {
          id: 'pw-proxy',
          'aria-describedby': 'pw-proxy-hint',
          type: 'password',
          autoComplete: 'new-password',
          value: fields.proxy ?? '',
          placeholder: status.proxy || state.status?.config?.proxy || 'http://127.0.0.1:7890',
          disabled: saving || readOnly,
          onChange: (event) => actions.edit('proxy', event.target.value),
        })),

        legacy ? channelPicker() : null,
        legacy ? advancedFields : null,

        h('div', { className: 'pw-foot' },
          h(Button, {
            variant: 'primary',
            disabled: saving || readOnly || state.dirty !== true,
            onClick: () => actions.save(),
          }, saving ? t.saving : t.save),
          state.phase === 'saved'
            ? h(Tag, { tone: 'success' }, IconCheck === undefined ? t.saved : h(React.Fragment, null, h(IconCheck, { size: 14 }), ' ', t.saved))
            : null,
          state.dirty === true ? h(Button, { size: 'sm', disabled: saving || readOnly, onClick: () => actions.discard() }, t.discard) : null,
          h(Button, { size: 'sm', disabled: saving || state.reloading === true, onClick: () => actions.reload(true) },
            IconRefresh === undefined ? null : h(IconRefresh, { size: 14 }),
            state.reloading === true ? t.reloading : t.reload)),

        h(StatusPanel, { t, status: state.status, version: state.status?.version }),
        h(UpstreamCheck, { t, state, actions }),
        testBox,
        legacy || t.title !== t.nav ? h(Notice, { kind: 'note' }, legacy ? t.relationNote : t.independent) : null)
    }

    function ProxySummary(props) {
      const t = props.t
      const state = React.useSyncExternalStore(props.store.subscribe, props.store.getSnapshot)
      const status = state.status?.status
      React.useEffect(() => { void props.actions.refresh() }, [props.actions])
      if (status === undefined || status === null) {
        return h('span', { className: 'pw-summary' }, t.statusIdle)
      }
      const rules = status.rules ?? {}
      const count = Array.isArray(rules.include) ? rules.include.length : 0
      return h('span', { className: 'pw-summary' },
        status.installed === true
          ? t.statusInstalled + ' · ' + (t[rules.mode] || count)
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
        const revision = ctx.locale.getSnapshot?.().revision ?? t.title
        if (faceCache === undefined || faceLocale !== revision) {
          faceCache = { store: controller.store, actions: controller.actions, labels: t }
          faceLocale = revision
        }
        return faceCache
      }

      /** The card with its own header, for the seat that has no title above it. */
      const page = (props) => h(ProxyCard, props)
      /** The same card under a shell that already printed the plugin's name. */
      const pageWithoutHeader = (props) => h(ProxyCard, { ...props, chrome: false })
      /** Every panel seat answers both views it dispatches with. */
      const view = (Card) => (props) => {
        // The shell owns the "t" prop and may supply a translation function.
        const cardProps = { ...props, t: props.labels }
        return props.view === 'page' ? Card(cardProps) : h(ProxySummary, cardProps)
      }

      ctx.slots.inject('plugins.item', () => ctx.slots.register({
        name: 'plugins.item',
        id: NS,
        order: 70,
        label: () => bound('title'),
        locale: NS,
        inject: face,
      }, view(page)))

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

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id: NS, order: 26,
        label: () => bound('nav'), locale: NS, inject: face,
      }, props => h('div', { className: 'pw-hostPage' },
        h(ProxyCard, { ...props, t: { ...props.labels, title: props.labels.nav, intro: props.labels.independent } }))))
    }

    /** Pure helpers, exposed so the test suite can pin them without React. */
    exports.__internals = { parseHosts, sameList, ruleFor, NS, PACKAGE_NAME, ROW_CONFIG_KEY }
    return module.exports
  },
})
