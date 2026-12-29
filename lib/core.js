import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { isCoreUri, PolicyError, protocolNode } from './protocol.js'

export function findMihomo() {
  // A downloaded subscription and a DSH profile must never choose an executable.
  const override = process.env.DSH_MIHOMO_PATH
  const candidates = override ? [override] : process.platform === 'win32'
    ? [join(process.env.ProgramFiles || 'C:\\Program Files', 'Clash Verge', 'verge-mihomo.exe')]
    : ['/usr/local/bin/mihomo', '/usr/bin/mihomo', '/opt/homebrew/bin/mihomo']
  return candidates.find(path => isAbsolute(path) && existsSync(path))
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

function coreConfig(nodes, port) {
  const endpoints = new Map()
  const proxies = []
  const authentication = []
  const rules = []
  for (const { name, url } of nodes) {
    if (!isCoreUri(url)) continue
    const i = proxies.length
    const user = 'u' + i
    const secret = randomBytes(24).toString('hex')
    const id = 'dsh' + i
    authentication.push(user + ':' + secret)
    proxies.push({ ...protocolNode(url).outbound, name: id })
    rules.push('IN-USER,' + user + ',' + id)
    endpoints.set(name, 'http://' + user + ':' + secret + '@127.0.0.1:' + port)
  }
  rules.push('MATCH,REJECT')
  return { endpoints, data: {
    port, mode: 'rule', 'allow-lan': false, 'bind-address': '127.0.0.1',
    'log-level': 'info', 'find-process-mode': 'off', profile: { 'store-selected': false },
    'geo-auto-update': false, authentication, proxies, rules,
  } }
}

// Keep DSH credentials, inherited proxy settings and CLASH_* hooks out of the child.
export function launchMihomo(exe, data, { validate = false, readyLine, timeout = 5000 } = {}) {
  if (!exe) throw new PolicyError('core-missing')
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mihomo-'))
  const env = { TEMP: dir, TMP: dir, TMPDIR: dir, HOME: dir, USERPROFILE: dir }
  for (const key of ['SystemRoot', 'WINDIR', 'SystemDrive', 'LANG', 'TZ']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const child = spawn(exe, ['-d', dir, '-f', '-', ...(validate ? ['-t'] : [])], {
    cwd: dir, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  })
  const ready = Promise.withResolvers()
  let log = ''
  let exited = false
  const kill = () => { if (!exited) child.kill() }
  process.once('exit', kill)
  const fail = () => {
    ready.reject(new PolicyError('core-failed'))
    kill()
  }
  const timer = setTimeout(fail, timeout)
  child.once('error', fail)
  child.stdin.on('error', fail)
  child.stdout.on('data', bytes => {
    if (validate || !readyLine || exited) return
    log = (log + bytes.toString()).slice(-8192)
    if (!log.includes(readyLine)) return
    readyLine = undefined
    log = ''
    clearTimeout(timer)
    child.unref()
    child.stdout.unref?.()
    ready.resolve()
  })
  const closed = new Promise(resolve => child.once('close', async code => {
    exited = true
    process.off('exit', kill)
    clearTimeout(timer)
    if (validate && code === 0) ready.resolve()
    else ready.reject(new PolicyError('core-failed'))
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
    resolve()
  }))
  child.stdin.end(JSON.stringify(data))
  return {
    ready: ready.promise, closed,
    get alive() { return !exited && !child.killed && child.exitCode === null && child.signalCode === null },
    async close() { child.ref(); child.stdout.ref?.(); kill(); await closed },
  }
}

export async function validateCore(policy) {
  if (!policy.nodes.some(n => isCoreUri(n.url)) || !['rule', 'global'].includes(policy.mode)) return
  const { data } = coreConfig(policy.nodes, 0)
  const process = launchMihomo(findMihomo(), data, { validate: true })
  try { await process.ready } finally { await process.closed }
}

/** One private authenticated HTTP listener per active policy, shared by all its named outbounds. */
export function createCore(nodes, options = {}) {
  let running, starting, closed = false
  let state = 'idle'
  async function start() {
    const exe = (options.locate ?? findMihomo)()
    if (!exe) throw new PolicyError('core-missing')
    const port = await freePort()
    if (closed) throw new PolicyError('core-closed')
    const { data, endpoints } = coreConfig(nodes, port)
    // Tests supply a temporary CA through this private seam. No imported configuration can set it.
    if (options.trust) data.tls = { 'custom-certifactes': [options.trust] }
    const instance = launchMihomo(exe, data, { readyLine: 'HTTP proxy listening at: 127.0.0.1:' + port })
    running = { instance, endpoints }
    instance.closed.then(() => {
      if (running?.instance !== instance) return
      running = undefined
      if (!closed) state = 'failed'
    })
    await instance.ready
    state = 'running'
  }
  return {
    status: () => state,
    async endpoint(name) {
      if (closed) throw new PolicyError('core-closed')
      if (!starting && !running?.instance.alive) {
        state = 'starting'
        starting = start().catch(error => {
          state = error.code === 'core-missing' ? 'missing' : 'failed'
          throw new PolicyError(state === 'missing' ? 'core-missing' : 'core-failed')
        }).finally(() => { starting = undefined })
      }
      if (starting) await starting
      const uri = running?.endpoints.get(name)
      if (closed || !running?.instance.alive || !uri) throw new PolicyError('core-failed')
      return uri
    },
    async close() {
      closed = true
      await running?.instance.close()
      await starting?.catch(() => {})
      state = 'closed'
    },
  }
}
