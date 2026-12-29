import { isIP } from 'node:net'
import { domainToASCII } from 'node:url'

// Only typed outbound fields reach the local core. No paths to local files, scripts,
// listeners, providers or resolver settings are accepted from a share link.
export class PolicyError extends Error {
  constructor(code, index) {
    super(index === undefined ? code : code + ' #' + (index + 1))
    this.code = code
  }
}
const check = (ok, code = 'node-url') => { if (!ok) throw new PolicyError(code) }
const bad = () => { throw new PolicyError('node-options') }
export const isCoreUri = value => typeof value === 'string' && /^(?:ss|vmess|trojan):\/\//i.test(value)
const b64 = value => Buffer.from(value).toString('base64url')
export function decodeBase64(text) {
  const value = text.replace(/\s/g, '')
  check(/^[0-9A-Za-z+/_-]+={0,2}$/.test(value) && value.replace(/=+$/, '').length % 4 !== 1)
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value, 'base64url'))
}
const scalar = (value, limit = 1024) => {
  check(typeof value === 'string' && value.length > 0 && value.length <= limit
    && !/[\x00-\x1f\x7f]|\$\{/.test(value))
  return value
}
function serverName(input) {
  const raw = scalar(input, 255)
  const host = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw
  if (isIP(host) && !host.includes('%')) return host
  check(!/[:/?%#@\\\s]/.test(host))
  const name = domainToASCII(host)
  check(/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?$/i.test(name))
  return name
}
const hostPort = ({ server, port }) => (isIP(server) === 6 ? '[' + server + ']' : server) + ':' + port
const noInsecure = value => [undefined, '', false, 'false', '0', 0].includes(value)
const supportedSS = new Set([
  'aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305',
  '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305',
])
const common = ['name', 'type', 'server', 'port', 'udp', 'tfo', 'mptcp', 'ip-version']
const transport = ['network', 'tls', 'sni', 'servername', 'skip-cert-verify', 'ws-opts', 'grpc-opts', 'alpn', 'client-fingerprint']
const allowed = {
  ss: [...common, 'cipher', 'password'],
  vmess: [...common, ...transport, 'cipher', 'uuid', 'alterId', 'alter-id'],
  trojan: [...common, ...transport, 'password'],
}

function normalize(row) {
  const { type } = row
  check(Object.hasOwn(allowed, type) && !Object.keys(row).some(k => !allowed[type].includes(k)), 'node-options')
  const server = serverName(row.server)
  check(['number','string'].includes(typeof row.port) && /^\d{1,5}$/.test(String(row.port))
    && +row.port >= 1 && +row.port <= 65535)
  const node = { type, server, port: Number(row.port) }
  if (type !== 'vmess') node.password = scalar(typeof row.password === 'number' ? String(row.password) : row.password)
  if (type === 'ss') {
    check(supportedSS.has(row.cipher), 'node-options')
    return { ...node, cipher: row.cipher }
  }
  if (!noInsecure(row['skip-cert-verify']) || (row.tls !== undefined && typeof row.tls !== 'boolean')) bad()
  if (type === 'vmess') {
    node.uuid = scalar(row.uuid)
    check(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(node.uuid))
    node.cipher = row.cipher || 'auto'
    check(['auto', 'aes-128-gcm', 'chacha20-poly1305'].includes(node.cipher), 'node-options')
    const aid = row.alterId ?? row['alter-id'] ?? 0
    check(/^\d{1,5}$/.test(String(aid)) && +aid <= 65535)
    node.alterId = +aid
    node.tls = row.tls === true
  } else if (row.tls === false) bad()
  const sni = row.sni || row.servername
  if (sni) node[type === 'vmess' ? 'servername' : 'sni'] = serverName(sni)
  if (row.alpn?.length) {
    check(Array.isArray(row.alpn) && row.alpn.length <= 4 && row.alpn.every(v => ['h2', 'http/1.1'].includes(v)), 'node-options')
    node.alpn = row.alpn
  }
  const fp = row['client-fingerprint']
  if (fp) {
    check(typeof fp === 'string' && /^[a-z0-9_-]{1,32}$/i.test(fp), 'node-options')
    node['client-fingerprint'] = fp
  }
  const network = row.network || 'tcp'
  check(['tcp', 'ws', 'grpc'].includes(network), 'node-options')
  node.network = network
  if (network === 'ws') {
    const opts = row['ws-opts'] ?? {}
    const headers = opts.headers ?? {}
    if (Object.keys(opts).some(k => !['path', 'headers'].includes(k))
      || Object.keys(headers).some(k => k.toLowerCase() !== 'host')) bad()
    const path = scalar(opts.path || '/', 2048)
    check(path.startsWith('/'))
    const host = headers.Host ?? headers.host
    const ws = { path }
    if (host) {
      check(/^[a-z0-9_.-]+(?::\d+)?$/i.test(scalar(host)))
      ws.headers = { Host: host }
    }
    node['ws-opts'] = ws
  } else if (network === 'grpc') {
    const service = row['grpc-opts']?.['grpc-service-name'] ?? ''
    node['grpc-opts'] = { 'grpc-service-name': service ? scalar(service) : '' }
  }
  return node
}

function fromLink(raw) {
  const [link, ...fragment] = raw.split('#')
  const label = fragment.length ? decodeURIComponent(fragment.join('#')) : ''
  if (/^vmess:\/\//i.test(link)) {
    const vm = JSON.parse(decodeBase64(link.slice(8)))
    check(vm && typeof vm === 'object')
    if (!noInsecure(vm.allowInsecure) || !noInsecure(vm['skip-cert-verify']) ||
      !['none', 'grpc', 'gun', '', undefined].includes(vm.type) || !['', 'none', 'tls', undefined].includes(vm.tls)) bad()
    const network = vm.net || 'tcp'
    return { name: label || vm.ps, type: 'vmess', server: vm.add, port: vm.port, uuid: vm.id,
      alterId: vm.aid || 0, cipher: vm.scy || 'auto', network, tls: vm.tls === 'tls', servername: vm.sni,
      alpn: vm.alpn ? vm.alpn.split(',') : [], 'client-fingerprint': vm.fp,
      'ws-opts': { path: vm.path, headers: { Host: vm.host } },
      'grpc-opts': { 'grpc-service-name': vm.path } }
  }
  if (/^ss:\/\//i.test(link)) {
    const [data, query] = link.slice(5).split('?')
    if (query && [...new URLSearchParams(query).keys()].some(k => k !== 'uot' || new URLSearchParams(query).get(k) !== '0')) bad()
    const payload = data.includes('@') ? data : decodeBase64(data)
    const sep = payload.lastIndexOf('@')
    check(sep > 0)
    const rawUser = payload.slice(0, sep)
    const user = !data.includes('@') ? rawUser : rawUser.includes(':') ? decodeURIComponent(rawUser) : decodeBase64(decodeURIComponent(rawUser))
    const split = user.indexOf(':')
    check(split > 0)
    const endpoint = new URL('ss://' + payload.slice(sep + 1))
    check(!endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash && ['', '/'].includes(endpoint.pathname))
    return { name: label, type: 'ss', server: endpoint.hostname, port: endpoint.port,
      cipher: user.slice(0, split), password: user.slice(split + 1) }
  }
  const url = new URL(link)
  check(url.protocol === 'trojan:' && !url.password && ['', '/'].includes(url.pathname))
  const params = url.searchParams
  const options = ['sni','peer','security','type','network','host','path','serviceName','alpn','fp','allowInsecure','skip-cert-verify','headerType']
  if ([...params.keys()].some(k => !options.includes(k) || params.getAll(k).length !== 1)
    || !noInsecure(params.get('allowInsecure') ?? undefined) || !noInsecure(params.get('skip-cert-verify') ?? undefined)
    || !['tls', null, ''].includes(params.get('security')) || !['none', null].includes(params.get('headerType'))) bad()
  return { name: label, type: 'trojan', server: url.hostname, port: url.port, password: decodeURIComponent(url.username),
    network: params.get('type') || params.get('network') || 'tcp', sni: params.get('sni') || params.get('peer'),
    alpn: params.get('alpn')?.split(','), 'client-fingerprint': params.get('fp'),
    'ws-opts': { path: params.get('path'), headers: { Host: params.get('host') } },
    'grpc-opts': { 'grpc-service-name': params.get('serviceName') } }
}

function encode(node) {
  if (node.type === 'ss') return 'ss://' + b64(node.cipher + ':' + node.password) + '@' + hostPort(node)
  const path = node['ws-opts']?.path || node['grpc-opts']?.['grpc-service-name']
  const host = node['ws-opts']?.headers?.Host
  const alpn = node.alpn?.join(',')
  const fp = node['client-fingerprint']
  if (node.type === 'vmess') {
    return 'vmess://' + Buffer.from(JSON.stringify({ v: '2', add: node.server, port: node.port, id: node.uuid,
      aid: node.alterId, scy: node.cipher, net: node.network, tls: node.tls ? 'tls' : '', sni: node.servername,
      path, host, alpn, fp })).toString('base64')
  }
  const query = new URLSearchParams({ type: node.network })
  for (const [key, value] of Object.entries({ sni: node.sni, host, alpn, fp })) if (value) query.set(key, value)
  if (path) query.set(node.network === 'grpc' ? 'serviceName' : 'path', path)
  return 'trojan://' + encodeURIComponent(node.password) + '@' + hostPort(node) + '?' + query
}

export function protocolNode(input, index) {
  try {
    if (typeof input === 'string') check(input.length <= 16384 && isCoreUri(input))
    const row = typeof input === 'string' ? fromLink(input) : input
    const outbound = normalize(row)
    const url = encode(outbound)
    check(url.length <= 16384)
    const endpoint = outbound.type + '://' + hostPort(outbound)
    return { name: row.name, url, outbound, endpoint }
  } catch (error) {
    throw new PolicyError(error instanceof PolicyError ? error.code : 'node-url', index)
  }
}
