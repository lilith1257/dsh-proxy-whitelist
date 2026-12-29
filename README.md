# DSH 代理 · dsh-proxy-whitelist

**0.9.1** 已用 [DeepSeek Harness v0.4.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.2) 和 Node.js **24.22.3** 验证。插件使用 DSH 的设置侧栏、配置服务和网络接口，不修改系统代理、环境变量或其他进程的设置。

## 安装与首次使用

将 `web` 换成实际使用的 profile。首次安装或从 GitHub 更新时，在终端执行以下命令，然后重启对应实例。

```bash
dsh plugin --profile web add github:lilith1257/dsh-proxy-whitelist
```

已有本地安装包时，可在包所在目录执行 `dsh plugin --profile web add ./dsh-proxy-whitelist-0.9.1.tgz`。

从 0.6.3 升级前请备份 profile。原来的代理地址、白名单和排除列表继续生效。仍在使用旧版 DSH 的用户可固定到 [0.6.3](https://github.com/lilith1257/dsh-proxy-whitelist/commit/b958fc102663a3479051a26dc85cfd61fddbb4ce)，在安装地址末尾加上 `#b958fc102663a3479051a26dc85cfd61fddbb4ce`。

1. 打开 **设置 → DSH 代理**。原入口 **插件 → 代理白名单** 仍然可用，两个入口共享同一份草稿。
2. 在 **订阅链接** 填入公网 HTTPS 地址，点 **导入订阅**。也可以选 **规则**，手动添加节点，或者打开 **导入 Clash YAML 或节点分享链接**。可以直接选择本地文件，也可以粘贴文本后点「预览配置」。[示例配置](./examples/dsh-clash.yaml) 使用本机示例端口，请按实际情况修改。
3. 选择 **规则**，在 **模型渠道单独代理** 里为一个渠道选择节点或策略组。也可以写规则，例如 `DOMAIN,api.deepseek.com,模型出口`。要统一出口，选择 **全局** 并指定节点。点击 **保存**，下一次请求使用新配置。
4. 在 **测试一条 URL** 检查命中的规则和最终节点。**测延迟** 只测已保存节点的 TCP 端口。**检测上游** 通过当前实际选中的代理向已配置的模型服务发送无密钥请求。

访问远程节点时可直接填写代理服务器地址，无需开启电脑的系统代理。填写 `127.0.0.1` 则要求 DSH 所在机器已经运行相应的代理服务。SS、VMess 与 Trojan 使用本机独立运行的 Mihomo 实例。

## 订阅导入和更新

- 支持一个已保存订阅，可手动刷新。订阅内容支持 Clash YAML 的 `proxies`、逐行分享链接或整段 Base64。链接中的查询令牌只在请求订阅时发送。导入和刷新都需要手动触发，没有后台定期下载。
- 点击 **导入订阅** 后先核对预览中新增、跳过、移除的节点数量。预览只保留在 Host 内存中，有效期 10 分钟。点击 **保存** 时使用相同的节点快照，保存后可直接点 **刷新订阅**。预览及下载失败不覆盖现有配置。
- 订阅只更新节点。保留手动节点、本地策略组、分流规则和渠道指定。刷新按订阅原名匹配，可保留已改的显示名称。修改节点地址会把它转为手动节点。被移除的节点若仍有引用，需要先重新指定出口。**移除订阅链接** 并保存会清除原地址，留下现有节点。
- 导入和刷新均保留当前模式。空白名单会继续沿用 DSH 原路由，首次使用请主动切换到 **规则** 或 **全局**。全局模式会保留原出口，即使原来只靠列表顺序选中了首项。若原出口被订阅移除，请重新指定后保存。
- 下载由 Host 直接完成，仅接受公网 HTTPS 和同源 HTTPS 跳转，最长 12 秒，压缩和解压后的内容均限 2 MiB。远程订阅的策略组、规则、监听端口、脚本、证书路径、DNS 和 TUN 设置不会生效。跳过不支持或不完整的节点，并在预览中显示数量。若没有可用节点则整次拒绝。
- 订阅地址、节点密码和 UUID 保存在本地 profile 中，属于敏感信息。设置界面和状态工具不会回显这些值。请勿分享原始配置、订阅链接或含凭据的截图。

## SS、VMess、Trojan 的运行方式

安装包不包含内核。Windows 自动识别 `C:\Program Files\Clash Verge\verge-mihomo.exe`。其他路径可在启动 DSH 前通过 `DSH_MIHOMO_PATH` 指定可信的 Mihomo 可执行文件绝对路径。Linux 和 macOS 还会检查 `/usr/local/bin/mihomo`、`/usr/bin/mihomo` 和 `/opt/homebrew/bin/mihomo`。本轮在 Windows 使用 Mihomo 1.19.35 验证。

规则和全局模式保存时先调用内核测试配置，首次使用相应节点时再启动独立实例。它只在 127.0.0.1 的随机端口提供带鉴权的内部 HTTP 入口，多个节点共用同一实例。配置从标准输入传入，节点密码不进入命令行。不会改动正常运行的 Clash、系统代理或原内核配置。内核启动失败时不会改为直连。

- **SS** 支持 SIP002、旧版 Base64 分享链接，以及常见的 AEAD 和 2022 系列密码套件。不支持带额外插件的 SS 链接。
- **VMess** 支持常见 Base64 JSON 分享链接，可使用 TCP、WebSocket 或 gRPC，支持 TLS。支持 auto、aes-128-gcm、chacha20-poly1305。
- **Trojan** 支持密码、SNI、TLS、TCP、WebSocket 和 gRPC。不会关闭服务器证书验证。
- 仅使用了 HTTP、HTTPS 或 SOCKS5 节点时无需安装 Mihomo。节点测速只测 TCP 端口，实际转发可用「检测上游」复核。

## 选择模式

| 模式 | 当前 DSH 进程中的默认 HTTP 请求 |
| --- | --- |
| 白名单（默认） | 支持勾选渠道、手写规则和故障回退。未匹配及被排除的请求沿用 DSH 原路由。新安装时列表为空。 |
| 规则 | 先匹配模型渠道指定，再从上到下执行第一条命中规则。未命中时直连。 |
| 全局 | 使用所选节点、策略组或指定出口，忽略渠道指定和规则。 |
| 直连 | 使用 DSH 的独立直连通道，跳过启动时的代理。 |
| 关闭分流 | 恢复插件加载前的 DSH 原路由，其中可能已有全局代理。 |

**规则和全局模式下，指定的节点连接失败会让对应请求失败。** 不会发送到别的代理或自动转成直连。手动改坏多节点配置时，非本地请求会被阻止，直到修复配置或关闭分流。回环和本地链路地址永远不会交给命名节点。

渠道从 DSH 模型设置和 QQ 群友的独立服务商列表读取。规则模式区分协议、主机与端口，例如同一主机的 `https://api.example.com` 和 `https://api.example.com:8443` 可以使用不同节点。相同地址下的不同路径和模型共享路由。插件不读取请求体。选择「按规则匹配」即可取消指定。

## Clash YAML 支持范围

本地文件和粘贴文本使用整份配置导入，**保存会替换原节点、组、规则和渠道指定，并清除订阅链接**。旧版白名单、排除列表和代理地址保留。其他窗口保存过配置时，当前草稿需要先放弃并重新核对。地址与凭据保存在 DSH 本机配置里，界面只回显协议、主机和端口。编辑节点时地址留空会保留已保存的值。删除前需要移除规则和组中对该节点的引用。

- `proxies` 支持 HTTP、HTTPS（含 `type: http` 配合 `tls: true`）和 SOCKS5。可填写 `username` 与 `password`。SOCKS5 在 undici 8.12.4 中仍为实验性功能，使用域名或 IPv4 作为代理地址，认证要求同时提供用户名和密码。
- `proxy-groups` 支持 `select`、`default-selected` 和嵌套组。可在界面选择当前成员，保存后保留。禁止循环引用、重名或引用不存在的节点。
- `rules` 支持 `DOMAIN`、`DOMAIN-SUFFIX`、`DOMAIN-KEYWORD`、`IP-CIDR`、`DST-PORT` 和末行 `MATCH`。`IP-CIDR` 只匹配 IPv4 字面量，可加 `no-resolve`，插件不会额外解析域名。
- 目标可填节点名、组名、`DIRECT`（直连）、`REJECT`（拒绝请求）、`DEFAULT`（使用白名单页的代理地址）或 `DSH`（沿用原路由）。名称区分大小写。
- 文件上限 256 KiB，最多 256 个节点、128 个策略组、4096 条规则和 512 个渠道指定。只导入分流设置。忽略监听端口、DNS、TUN 等顶层设置。遇到不支持的节点、跳过证书验证、外部提供器、未知规则和 YAML 别名时会拒绝预览，不会部分应用。其他支持的节点类型见上面的三种协议说明。暂不支持自动测速选路。

### 可直接用于 DSH 的配置示例

也可编辑 profile 的 `cordis.patch.yml`。下面是 DSH 插件配置格式。Clash 文件请从界面导入。

```yaml
- id: proxy-whitelist
  name: dsh-proxy-whitelist
  config:
    enabled: true
    mode: rule
    nodes:
      - { name: A, url: 'http://127.0.0.1:7890' }
      - { name: B, url: 'socks5://127.0.0.1:1080' }
    groups:
      - { name: 模型出口, proxies: [A, B], selected: A }
    selected: 模型出口
    bindings:
      - { origin: 'https://api.example.com:8443', target: B }
    rules:
      - DOMAIN,api.deepseek.com,模型出口
      - DOMAIN-SUFFIX,example.com,A
      - MATCH,DIRECT
```

## 白名单模式

勾选渠道会写入精确主机规则。若该主机已经被更宽的规则覆盖，就不会重复添加。取消勾选时，覆盖它的宽规则会展开为其他已知渠道的精确规则。高级设置可手工编辑 `include` 和 `exclude`，后者优先。两者都支持以下写法。

| 写法 | 含义 |
| --- | --- |
| `api.example.com` | 精确主机 |
| `.example.com` | 主域名与全部子域 |
| `*.example.com` | 仅子域 |
| `10.0.0.0/8`、`10.1.2.3` | IPv4 网段或单个地址 |
| `api.example.com:8443` | 限定端口 |

此模式的单一代理地址支持 HTTP 或 HTTPS。首次探测失败或切换地址时，先沿用 DSH 原路由。运行中每 30 秒复查一次 TCP 端口，连续 3 次失败后回到 DSH 原路由。

## 检测与隐私

`proxy_status` 工具和「测试一条 URL」显示保存后的路由决策。URL 测试不发起模型请求。「检测上游」只接受已配置且实际走代理的模型地址。它发送一次独立的 `HEAD /`，不携带模型 API 密钥、提示词、查询参数或额外请求头，不跟随重定向，最长等待 8 秒。检测可取消，不计入业务请求数。

- HTTP 代理返回 `407` 表示代理认证失败。CONNECT 返回 `502` 等表示隧道没有建立。
- 成功建立隧道后收到 `401`、`403` 或 `405` 表明收到了上游 HTTP 响应。检测无法确认模型密钥、额度或对话接口是否可用。
- 请只使用可信节点。代理可见目标主机和端口，明文 HTTP 内容也可能可见。代理凭据保存在本地配置中，勿共享含密钥的原文件。

## 覆盖范围与开发

插件只接管当前 DSH Host 进程通过 undici 默认 dispatcher 发出的请求。独立指定 dispatcher 的调用、Worker、浏览器、Git、命令行子进程和其他 DSH 实例各自沿用自己的设置。并发运行时只在当前实例内切换。卸载时恢复原 dispatcher。

在插件目录运行 `npm install`、`npm test`。本地加密隧道与 HTTPS 订阅测试需要可用的 Mihomo 和 OpenSSL，缺少这两个工具时会跳过相应测试。测试使用本地模拟服务、临时 profile、rc.2 的设置和工具服务、React 与 jsdom，覆盖规则匹配、导入校验、保存冲突、HTTP 与 SOCKS5 隧道、上游检测及界面交互。

## License

MIT © dsh-proxy-whitelist contributors。见 [LICENSE](LICENSE)。
