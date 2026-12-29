import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const openssl = process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl'
export const hasOpenSSL = process.platform === 'win32' ? existsSync(openssl) : (() => {
  try { execFileSync(openssl, ['version'], { stdio: 'ignore' }); return true } catch { return false }
})()

export function credentials() {
  const pem = execFileSync(openssl, [
    'req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=proxy.invalid',
    '-addext', 'subjectAltName=DNS:proxy.invalid', '-days', '1', '-keyout', '-', '-out', '-',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  return { certificate: pem.slice(pem.indexOf('-----BEGIN CERTIFICATE')), 'private-key': pem.slice(0, pem.indexOf('-----BEGIN CERTIFICATE')) }
}
