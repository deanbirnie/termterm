/**
 * Keys that stay in an SSH agent on this computer: Bitwarden's (the case
 * this is built for), 1Password's, KeePassXC's, or OpenSSH's own. termterm
 * keeps only the public key and asks the agent to sign; the agent may ask the
 * user to approve each use.
 *
 * Bitwarden's agent (its help page "SSH agent", read 2026-12-09) listens on
 * a socket in the home folder on Linux and macOS, at a few places depending
 * on how it was installed, and on Windows on the OpenSSH agent's pipe (with
 * the Windows OpenSSH Authentication Agent service turned off). An app opened
 * from the desktop does not get SSH_AUTH_SOCK from shell start-up files, so
 * the known places are looked at as well.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import type { AgentKeyView, AgentStatus } from '@termterm/app'
import { createRequire } from 'node:module'
import type { BaseAgent as BaseAgentType, OpenSSHAgent as OpenSSHAgentType, ParsedKey } from 'ssh2'

// Loaded the way ssh-auth.ts loads it, so this also runs outside the bundle (in the OpenSSH check).
const { BaseAgent, OpenSSHAgent, utils } = createRequire(import.meta.url)('ssh2') as typeof import('ssh2')
type OpenSSHAgent = OpenSSHAgentType

export const WINDOWS_PIPE = '\\\\.\\pipe\\openssh-ssh-agent'
/** An agent that does not answer listing its keys within this long is taken as not there. */
const LIST_TIMEOUT_MS = 5_000

interface Candidate {
  path: string
  name: string
}

/** Where to look for an agent, most specific first. `configured` (Settings) replaces the search. */
export function agentCandidates(configured?: string, env = process.env, platform = process.platform, home = homedir()): Candidate[] {
  if (configured) return [{ path: configured, name: 'Set in Settings' }]
  if (platform === 'win32') return [{ path: WINDOWS_PIPE, name: 'SSH agent (Bitwarden or OpenSSH)' }]
  const out: Candidate[] = []
  const add = (path: string | undefined, name: string) => {
    if (path && !out.some((c) => c.path === path)) out.push({ path, name })
  }
  add(env.SSH_AUTH_SOCK, 'SSH_AUTH_SOCK')
  add(join(home, '.bitwarden-ssh-agent.sock'), 'Bitwarden')
  add(join(home, 'snap/bitwarden/current/.bitwarden-ssh-agent.sock'), 'Bitwarden (Snap)')
  add(join(home, '.var/app/com.bitwarden.desktop/data/.bitwarden-ssh-agent.sock'), 'Bitwarden (Flatpak)')
  if (platform === 'darwin') {
    add(join(home, 'Library/Containers/com.bitwarden.desktop/Data/.bitwarden-ssh-agent.sock'), 'Bitwarden (App Store)')
  }
  return out
}

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    work.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e: unknown) => {
        clearTimeout(timer)
        reject(e instanceof Error ? e : new Error(String(e)))
      },
    )
  })
}

function listKeys(agent: OpenSSHAgent): Promise<ParsedKey[]> {
  return withTimeout(
    new Promise((resolve, reject) =>
      agent.getIdentities((err, keys) => (err ? reject(err) : resolve(((keys ?? []) as unknown[]).filter(isParsed)))),
    ),
    LIST_TIMEOUT_MS,
    'The SSH agent did not answer',
  )
}

// As OpenSSH shows it (and the vault does): SHA256:<base64 without padding>.
const fingerprintOf = (blob: Buffer) => `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`

const isParsed = (k: unknown): k is ParsedKey => !!k && typeof (k as ParsedKey).getPublicSSH === 'function'

const blobOf = (publicKeyLine: string): Buffer => Buffer.from(publicKeyLine.trim().split(/\s+/)[1] ?? '', 'base64')

function view(key: ParsedKey): AgentKeyView {
  const blob = key.getPublicSSH()
  const type = key.type
  const comment = key.comment || ''
  return { publicKey: `${type} ${blob.toString('base64')}${comment ? ` ${comment}` : ''}`, keyType: type, fingerprint: fingerprintOf(blob), comment }
}

/** What an agent that is not reachable says, in words a person can act on. */
function agentError(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e)
  if (/did not answer/.test(message)) return message
  return 'Not running, or refused (is Bitwarden open and unlocked, with its SSH agent turned on?)'
}

/** The agents on this computer, and the keys each offers. Places with nothing there are left out. */
export async function agentStatus(configured?: string): Promise<AgentStatus> {
  const agents: AgentStatus['agents'] = []
  for (const c of agentCandidates(configured)) {
    // A Windows pipe cannot be checked for with existsSync; a socket file can.
    if (!configured && process.platform !== 'win32' && !existsSync(c.path)) continue
    try {
      const keys = await listKeys(new OpenSSHAgent(c.path))
      agents.push({ path: c.path, name: c.name, keys: keys.map(view) })
    } catch (e) {
      agents.push({ path: c.path, name: c.name, keys: [], error: agentError(e) })
    }
  }
  return { agents }
}

/** The agent that holds this public key; throws with what to do when none does. */
export async function agentHolding(publicKeyLine: string, label: string, configured?: string): Promise<OpenSSHAgent> {
  const blob = blobOf(publicKeyLine)
  const { agents } = await agentStatus(configured)
  for (const a of agents) {
    if (a.keys.some((k) => blobOf(k.publicKey).equals(blob))) return new OpenSSHAgent(a.path)
  }
  if (!agents.length || agents.every((a) => a.error)) {
    throw new Error(`"${label}" is a key in an SSH agent, and no SSH agent answered. Open Bitwarden, unlock it, and turn on its SSH agent (Settings → Enable SSH agent).`)
  }
  throw new Error(`"${label}" is not among the keys your SSH agent offers. Is it still in Bitwarden, and is Bitwarden unlocked?`)
}

/** The key to log in with, as the agent signs for it: its certificate (if it has one) first, then the plain key. */
export function agentLoginKeys(publicKeyLine: string, certificate: string | undefined, toCertificate: (key: ParsedKey, cert: string) => ParsedKey | null): { key: ParsedKey; keys: ParsedKey[] } {
  const parsed = utils.parseKey(publicKeyLine)
  if (parsed instanceof Error) throw parsed
  const key = Array.isArray(parsed) ? parsed[0]! : parsed
  const cert = certificate ? toCertificate(key, certificate) : null
  return { key, keys: cert ? [cert, key] : [key] }
}

/**
 * The agent a connection uses: for logging in, only the chosen key (and its
 * certificate), signed by the real agent; for agent forwarding (ssh -A), the
 * stream the forwarded channel is joined to.
 */
export class ConnectionAgent extends BaseAgent {
  private readonly login: { agent: OpenSSHAgent; key: ParsedKey; keys: ParsedKey[] } | null
  private readonly forward: BaseAgentType | null

  constructor(login: { agent: OpenSSHAgent; key: ParsedKey; keys: ParsedKey[] } | null, forward: BaseAgentType | null) {
    super()
    this.login = login
    this.forward = forward
  }

  getIdentities(cb: (err: Error | null, keys?: ParsedKey[]) => void): void {
    cb(null, this.login?.keys ?? [])
  }

  sign(_key: ParsedKey, data: Buffer, options: unknown, cb?: (err: Error | null, signature?: Buffer) => void): void {
    const done = (typeof options === 'function' ? options : cb) as (err: Error | null, signature?: Buffer) => void
    const login = this.login
    if (!login) return done(new Error('No key to sign with'))
    // The agent knows the key, not its certificate: it always signs with the key.
    const asked = options && typeof options === 'object' ? (options as { hash?: string }).hash : undefined
    // OpenSSH no longer accepts SHA-1 signatures from RSA keys.
    const hash = login.key.type === 'ssh-rsa' ? ((asked as 'sha256' | 'sha512' | undefined) ?? 'sha512') : undefined
    login.agent.sign(login.key, data, hash ? { hash } : {}, (err, signature) => {
      if (err) return done(new Error('Your SSH agent did not sign: it refused, or the use was not approved in time.'))
      done(null, signature)
    })
  }

  getStream(cb: (err: Error | null, stream?: Duplex) => void): void {
    const forward = this.forward as { getStream?: (cb: (err: Error | null, stream?: Duplex) => void) => void } | null
    if (!forward?.getStream) return cb(new Error('Agent forwarding is off'))
    forward.getStream(cb)
  }
}

// ---- where the agent is: from Settings, read when needed ---------------------

let configuredPath: () => string | undefined = () => undefined

/** Tells this module how to read the agent path set in Settings. */
export function useAgentPathFrom(read: () => string | undefined): void {
  configuredPath = read
}

export const agentPath = (): string | undefined => configuredPath()

const SSH_AGENT_SIGN_RESPONSE = 14
const RSA_SHA2_256 = 2
const RSA_SHA2_512 = 4

const sshString = (value: Buffer | string): Buffer => {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(bytes.length)
  return Buffer.concat([length, bytes])
}

/**
 * For agent forwarding: signs a forwarded request with a key held by this
 * computer's agent, and answers in the agent protocol (a sign response).
 */
export async function relayToAgent(blob: Buffer, data: Buffer, flags: number): Promise<Buffer> {
  const parsed = utils.parseKey(blob)
  if (parsed instanceof Error) throw parsed
  const key = Array.isArray(parsed) ? parsed[0]! : parsed
  const agent = await agentHolding(`${key.type} ${blob.toString('base64')}`, 'A forwarded key', agentPath())
  let algo = key.type
  let hash: 'sha256' | 'sha512' | undefined
  if (key.type === 'ssh-rsa') {
    if (flags & RSA_SHA2_512) [algo, hash] = ['rsa-sha2-512', 'sha512']
    else if (flags & RSA_SHA2_256) [algo, hash] = ['rsa-sha2-256', 'sha256']
  }
  const signature = await new Promise<Buffer>((resolve, reject) =>
    agent.sign(key, data, hash ? { hash } : {}, (err, sig) => (err || !sig ? reject(err ?? new Error('No signature')) : resolve(sig))),
  )
  return Buffer.concat([Buffer.from([SSH_AGENT_SIGN_RESPONSE]), sshString(Buffer.concat([sshString(algo), sshString(signature)]))])
}
