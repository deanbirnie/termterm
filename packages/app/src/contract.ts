import type { ReleaseNotes } from './release-notes.ts'
/** The colours a host can be given (`HostView.color`). */
export { HOST_COLORS } from '@termterm/core'
/**
 * The contract between the sandboxed renderer and the main process.
 * Nothing here ever carries a stored password, private key or passphrase
 * back to the renderer: secrets go in, only redacted views come out.
 */

export interface HostView {
  id: string
  label: string
  address: string
  port: number
  username: string
  tags: string[]
  hasPassword: boolean
  keyId?: string
  /** Connected through this host first (ProxyJump). */
  jumpHostId?: string
  /** Logs in with this identity's username, password and key instead of its own. */
  identityId?: string
  group?: string
  /** Seconds between keep-alives; 0 = off; unset = the default. */
  keepAlive?: number
  /** A snippet run each time a session to this host connects. */
  startupSnippetId?: string
  env?: Record<string, string>
  color?: string
  /** Connected through this proxy when it is the first server reached. */
  proxy?: ProxyView
  /** Lets the server use this vault's keys onward (ssh -A). */
  agentForward?: boolean
  /** Shared vault: each member logs in with their own personal login. */
  personalLogin?: boolean
}

export interface ProxyView {
  kind: 'socks5' | 'http'
  host: string
  port: number
  username?: string
  hasPassword: boolean
}

export interface ProxyInput {
  kind: 'socks5' | 'http'
  host: string
  port: number
  username?: string
  /** undefined = leave as is, null or '' = none */
  password?: string | null
}

export interface IdentityView {
  id: string
  label: string
  username: string
  hasPassword: boolean
  keyId?: string
  /** A personal login: the member (server username) it is for. */
  assignee?: string
}

export interface IdentityInput {
  label: string
  username: string
  keyId: string | null
  /** undefined = leave as is, null = remove, string = set */
  password?: string | null
  /**
   * Shared vault: makes it a personal login for this member, its password
   * readable only by them and the admins (and no key: they bring their own).
   */
  assignee?: string | null
}

export interface ForwardView {
  id: string
  label: string
  hostId: string
  kind: 'local' | 'remote' | 'dynamic'
  bindHost: string
  bindPort: number
  destHost?: string
  destPort?: number
  /** Starts by itself whenever the vault is opened. */
  autoStart?: boolean
}

export type ForwardInput = Omit<ForwardView, 'id'>

/** A running (or failed) port forward on this device. */
export interface ForwardState {
  state: 'starting' | 'active' | 'error' | 'stopped'
  error?: string
  /** Connections currently going through it. */
  connections?: number
}

/** A file or folder in the SFTP browser, on this computer or on a server. */
export interface FileEntry {
  name: string
  /** The full path, in the form its side uses (Windows paths on Windows, / on servers). */
  path: string
  type: 'file' | 'dir' | 'link' | 'other'
  size: number
  /** ms since 1970 */
  modified: number
  /** Permission bits (0o755 and so on), for the server's files. */
  mode?: number
}

/** A text file opened for editing, and what it was like when read (to notice changes before saving). */
export interface TextFile {
  text: string
  /** ms since 1970 */
  modified: number
  size: number
}

export interface FolderListing {
  path: string
  /** null at the top (/, or a drive on Windows). */
  parent: string | null
  entries: FileEntry[]
}

export interface TransferState {
  id: string
  sessionId: string
  direction: 'upload' | 'download'
  /** What is being copied, for display. */
  name: string
  done: number
  total: number
  state: 'running' | 'done' | 'error'
  error?: string
}

export interface KeyView {
  id: string
  label: string
  keyType: string
  publicKey: string
  fingerprint: string
  hasPassphrase: boolean
  /** Its OpenSSH certificate, if one was added. */
  certificate?: string
  /** The private key is in an SSH agent on a computer (such as Bitwarden), not in the vault. */
  agent?: boolean
}

/** A key an SSH agent on this computer offers. */
export interface AgentKeyView {
  /** OpenSSH public key line */
  publicKey: string
  keyType: string
  fingerprint: string
  /** What the agent calls it (Bitwarden: the item's name). */
  comment: string
}

/** The SSH agents found on this computer, and their keys. */
export interface AgentStatus {
  agents: Array<{ path: string; name: string; keys: AgentKeyView[]; error?: string }>
}

export interface SnippetView {
  id: string
  label: string
  script: string
}

export interface KnownHostView {
  id: string
  host: string
  port: number
  keyType: string
  fingerprint: string
}

export interface SyncStatus {
  configured: boolean
  serverUrl?: string
  username?: string
  lastSyncAt?: number
  state: 'idle' | 'syncing' | 'error'
  error?: string
  /** signed out by the server; needs the master password again */
  needsSignIn: boolean
  /** plain http to a non-local server */
  insecure: boolean
  pending: number
  /**
   * The server sent older copies than this device had already seen (a
   * rollback): restored from an old backup, or tampered with. This device kept
   * its own copies and sent them back. Shown until dismissed.
   */
  rollback?: { at: number; items: number; serverBehind: boolean }
}

export interface VaultView {
  id: string
  name: string
  /** The vault the master password opens; it cannot be deleted. */
  personal: boolean
  /** The sync server connection it syncs through (`ServerView.id`); none for a vault on this device only. */
  serverId?: string
  lastSyncAt?: number
  /** Changes not yet sent to its server. */
  pending?: number
  /** Synced vault: whether you can change it (admin) or only connect (member). */
  role?: 'admin' | 'member'
  /** Synced vault: how many accounts share it. */
  members?: number
  /** You were removed from it, or it was deleted on the server: it no longer syncs. */
  lost?: boolean
}

/** A member of a shared vault. */
export interface MemberView {
  username: string
  role: 'admin' | 'member'
  /** Of their account's public key; compare it with theirs before adding them. */
  fingerprint: string | null
  you: boolean
  /** Their own key for this vault, for admins to put on servers. */
  key?: { keyType: string; publicKey: string; certificate?: string }
}

/**
 * A sync server account this device is signed in to. The Personal vault's
 * account (id `personal`) is the one on the Sync page; further ones use
 * their own username and password, never the master password.
 */
export interface ServerView {
  id: string
  serverUrl: string
  username: string
  /** The Personal vault's account. */
  personal: boolean
  /** plain http to a non-local server */
  insecure: boolean
  /** signed out by the server; needs this account's password again */
  needsSignIn: boolean
  error?: string
  /** Of this account's public key: what others compare before adding you to a shared vault. */
  fingerprint?: string
  /** The vaults on this device that sync through it, Personal first. */
  vaultIds: string[]
}

/** A vault the account holds on its server, for adding to this device. */
export interface RemoteVaultView {
  id: string
  name: string
  /** Already on this device. */
  onDevice: boolean
}

export interface VaultSnapshot {
  /** Every vault on this device; one is shown at a time. */
  vaults: VaultView[]
  /** The vault shown, which the lists below are of. */
  activeVaultId: string
  /** Whether this device can hold more than one vault. */
  multiVault: boolean
  /** Every sync server account this device uses, the Personal vault's first. */
  servers: ServerView[]
  /** The vault shown is shared and you are a member there, not an admin: you can connect but not change it. */
  readOnly: boolean
  /** The vault shown is shared: your username there, and your own key for it, if you set one. */
  sharedAs?: { username: string; admin: boolean; key?: { keyType: string; publicKey: string; fingerprint: string; certificate?: string } }
  hosts: HostView[]
  keys: KeyView[]
  identities: IdentityView[]
  snippets: SnippetView[]
  knownHosts: KnownHostView[]
  forwards: ForwardView[]
  sync: SyncStatus
}

export interface Settings {
  /** Lock after this many minutes without input, and on sleep or screen lock. 0 = never. */
  autoLockMinutes: number
  /** Keep the vault key in the OS credential store so the app opens unlocked. */
  rememberDevice: boolean
  /** Look for a new release shortly after launch. Nothing is downloaded without asking. */
  autoCheckUpdates: boolean
  /** The local shell the Terminal button opens (a LocalShell id); unset for the system default. */
  defaultShell?: string
  /**
   * Keep tabs open (and forwards running) when switching to another vault.
   * Off: switching closes them, after saying so.
   */
  keepTabsOnVaultSwitch: boolean
  /**
   * Where the SSH agent is (a socket, or a Windows pipe); unset: look in the
   * usual places, Bitwarden's included. This computer only.
   */
  sshAgentPath?: string
}

export interface AppInfo {
  version: string
  /** false when running from source */
  packaged: boolean
  platform: 'desktop' | 'mobile'
  /** What this build can do; the interface hides what is not available. */
  capabilities: {
    /** Can open SSH sessions. */
    ssh: boolean
    /** Can generate and import SSH keys. */
    keys: boolean
    /** Can use keys in an SSH agent on this computer (desktop). */
    sshAgent?: boolean
    /** Unlocks with a fingerprint, face or PIN check, rather than opening unlocked at launch. */
    biometricUnlock: boolean
    /** What the check is called on this device, for example "Windows Hello". */
    biometricName?: string
    /** Can open a terminal running a shell on this computer. */
    localTerminal?: boolean
    /** Can read ~/.ssh on this device to import hosts. */
    sshFiles?: boolean
    /** Can run port forwards (desktop). */
    forwards?: boolean
    /** Has the SFTP file browser. */
    sftp?: boolean
    /**
     * The file browser shows this device's files beside the server's (desktop).
     * Without it (Android), files are copied through the system file picker.
     */
    localFiles?: boolean
  }
}

export type UpdateState =
  | { status: 'unsupported'; reason: string }
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'current'; checkedAt: number }
  /**
   * `notes`: what changed since the installed version, newest first.
   * `downloadUrl`: the update cannot be downloaded in the app; open this link.
   */
  | { status: 'available'; version: string; notes?: ReleaseNotes[]; downloadUrl?: string }
  | { status: 'downloading'; version: string; percent: number }
  /** Downloaded. `install`: it is handed to the system installer instead of restarting (Android). */
  | { status: 'ready'; version: string; install?: boolean }
  | { status: 'error'; message: string }

export interface DeviceView {
  id: string
  name: string
  createdAt: number
  lastUsedAt: number
  current: boolean
}

export type AppPhase = 'new' | 'locked' | 'unlocked'

/** Files from OpenSSH to import: text of ~/.ssh/config and known_hosts, and private keys. */
export interface SshImportFiles {
  /** Where they came from, to show ("~/.ssh on this computer", "pasted text"). */
  source: string
  config?: string
  knownHosts?: string
  /** Private keys by the IdentityFile path as written in the config. */
  keys?: Record<string, string>
  /** For hosts that name no IdentityFile: the default key ssh would use, if found. */
  defaultKey?: string
}

export interface SshImportPreview {
  source: string
  hosts: {
    alias: string
    address: string
    port: number
    username: string
    /** The key file it will use, if any. */
    key?: string
    /** Already in the vault (same address, port and user): not imported again. */
    exists: boolean
  }[]
  knownHosts: { add: number; already: number; conflicting: number; skipped: number }
  /** Things that are not imported, to say so rather than drop them silently. */
  notes: string[]
}

export interface SshImportResult {
  hosts: number
  knownHosts: number
  keys: number
  /** Key files that are protected by a passphrase: add them under Keychain. */
  keysNeedingPassphrase: string[]
}

export interface HostInput {
  label: string
  address: string
  port: number
  username: string
  tags: string[]
  keyId: string | null
  /** undefined = leave as is, null = remove, string = set */
  password?: string | null
  /** undefined = leave as is, null = connect directly, string = the host to go through */
  jumpHostId?: string | null
  /** undefined = leave as is, null = its own login, string = the identity to log in with */
  identityId?: string | null
  /** undefined = leave as is; empty = no group */
  group?: string
  /** undefined = leave as is, null = the default, number = seconds (0 = off) */
  keepAlive?: number | null
  /** undefined = leave as is, null = none */
  startupSnippetId?: string | null
  /** undefined = leave as is; replaces all of them otherwise */
  env?: Record<string, string>
  /** undefined = leave as is, null or '' = none */
  color?: string | null
  /** undefined = leave as is, null = connect directly */
  proxy?: ProxyInput | null
  /** undefined = leave as is */
  agentForward?: boolean
  /** undefined = leave as is */
  personalLogin?: boolean
}

/** What importing an export file did. */
export interface ImportResult {
  added: number
  /** Already in this vault, so not added again. */
  existing: number
  /** Incomplete or unknown entries that were left out. */
  skipped: number
}

export interface KeyImportInput {
  label: string
  privateKey: string
  passphrase?: string
}

export interface AccountInput {
  serverUrl: string
  username: string
  password: string
}

/**
 * What to connect to. `vaultId`: the vault it was opened from (whose hosts,
 * keys and known hosts it uses); unset means the vault on screen.
 */
export type ConnectTarget =
  | { hostId: string; vaultId?: string }
  | { address: string; port: number; username: string; vaultId?: string }
  /** A shell on this computer: a shell id from localShells(), or null for the default. */
  | { local: string | null }

export interface LocalShell {
  id: string
  name: string
}

export type SessionStatus =
  | { state: 'connecting' }
  | { state: 'connected' }
  | { state: 'closed'; error?: string }

export type SshPrompt = { promptId: string; sessionId: string; host: string } & (
  | { kind: 'hostkey-new'; keyType: string; fingerprint: string }
  | { kind: 'hostkey-changed'; keyType: string; fingerprint: string; known: string[] }
  | { kind: 'password'; username: string; retry: boolean }
  | {
      kind: 'keyboard'
      name: string
      instructions: string
      prompts: Array<{ prompt: string; echo: boolean }>
    }
)

/** boolean for host-key prompts, string for password, string[] for keyboard; null = cancelled */
export type SshPromptReply = boolean | string | string[] | null

export interface TermtermApi {
  phase(): Promise<AppPhase>
  onPhase(cb: (phase: AppPhase) => void): () => void

  createVault(password: string): Promise<void>
  /** New device: fetch the account's vault from a sync server. */
  signIn(input: AccountInput): Promise<void>
  unlock(password: string): Promise<void>
  /** Whether the locked vault can be opened right now with a fingerprint or face. */
  biometricUnlockAvailable(): Promise<boolean>
  /** Shows the system prompt and unlocks. Rejects if it is cancelled or fails. */
  biometricUnlock(): Promise<void>
  /** Wipes the vault key from memory. Open SSH sessions keep running. */
  lock(): Promise<void>
  /** With sync on, this also signs out your other devices until they enter the new password. */
  changePassword(current: string, next: string): Promise<void>

  settings(): Promise<Settings>
  /** Changes only the fields given and returns the full, saved settings. */
  saveSettings(patch: Partial<Settings>): Promise<Settings>
  /** Whether this device has a credential store safe enough for `rememberDevice`. */
  deviceUnlockAvailable(): Promise<boolean>

  snapshot(): Promise<VaultSnapshot>
  onSnapshot(cb: (snapshot: VaultSnapshot) => void): () => void

  saveHost(id: string | null, input: HostInput): Promise<string>
  generateKey(label: string, type: 'ed25519' | 'rsa'): Promise<string>
  importKey(input: KeyImportInput): Promise<string>
  /** The SSH agents on this computer (Bitwarden's among them) and the keys they offer. Desktop only. */
  agentStatus(): Promise<AgentStatus>
  /** Adds a key that stays in an SSH agent: only its public key is kept in the vault. */
  addAgentKey(label: string, publicKey: string): Promise<string>
  renameKey(id: string, label: string): Promise<void>
  /** A new, empty vault on this device; returns its id. */
  addVault(name: string): Promise<string>
  renameVault(id: string, name: string): Promise<void>
  /**
   * Deletes a vault and everything in it from this device (not the Personal
   * vault). With `fromServer`, also from its sync server, and so from every
   * device that syncs it.
   */
  deleteVault(id: string, options?: { fromServer?: boolean }): Promise<void>
  /**
   * Signs in to (or with `create`, makes) an account on a further sync server,
   * with its own username and password. Returns the connection's id.
   */
  addServer(input: AccountInput & { create: boolean }): Promise<string>
  /** Signs out of a further server. Its vaults stay on this device, unsynced. */
  removeServer(id: string): Promise<void>
  /** Signs in again after the server signed this device out (`ServerView.needsSignIn`). */
  serverSignIn(id: string, password: string): Promise<void>
  /** The vaults the account holds on that server. */
  serverVaults(id: string): Promise<RemoteVaultView[]>
  /** Adds a vault from the server to this device, and syncs it. Returns its id. */
  addServerVault(serverId: string, vaultId: string): Promise<string>
  /** Starts syncing a vault through a server account: it is copied there. */
  connectVault(vaultId: string, serverId: string): Promise<void>
  /** Stops syncing a vault. With `fromServer`, also deletes the server's copy. */
  disconnectVault(vaultId: string, options?: { fromServer?: boolean }): Promise<void>
  /** A synced vault's members. */
  vaultMembers(vaultId: string): Promise<MemberView[]>
  /** Finds an account on the vault's server to add: its fingerprint, to compare with theirs. */
  lookupMember(vaultId: string, username: string): Promise<{ username: string; fingerprint: string }>
  /** Adds a member; `fingerprint` is the one compared, refused if the key changed since. Admins only. */
  addMember(vaultId: string, input: { username: string; role: 'admin' | 'member'; fingerprint: string }): Promise<void>
  /** A new admin is given every personal login too. Admins only. */
  setMemberRole(vaultId: string, username: string, role: 'admin' | 'member'): Promise<void>
  /**
   * Removes a member, then replaces the vault key so what they take with them
   * goes no further. The passwords they could see should still be changed.
   */
  removeMember(vaultId: string, username: string): Promise<void>
  /** Your own key for the shared vault shown: made here, or imported (with its certificate, if any). */
  generateMemberKey(type: 'ed25519' | 'rsa'): Promise<void>
  importMemberKey(input: KeyImportInput): Promise<void>
  /** Your own key for the shared vault shown, kept in your SSH agent: only its public key goes into the vault. */
  useAgentMemberKey(publicKey: string): Promise<void>
  setMemberKeyCertificate(certificate: string | null): Promise<void>
  removeMemberKey(): Promise<void>
  /** Shows another vault; every page then lists that vault's items. */
  switchVault(id: string): Promise<void>
  /** Adds (or with null removes) the OpenSSH certificate a key logs in with. */
  setKeyCertificate(id: string, certificate: string | null): Promise<void>
  saveSnippet(id: string | null, input: { label: string; script: string }): Promise<string>
  saveIdentity(id: string | null, input: IdentityInput): Promise<string>
  /** Renames a group of hosts, or (with an empty name) ungroups them. */
  renameGroup(from: string, to: string): Promise<void>
  saveForward(id: string | null, input: ForwardInput): Promise<string>
  /**
   * Runs a saved port forward on this device until stopped or the app quits.
   * Locking the vault leaves it running, as it does open terminals.
   */
  forwardStart(id: string): Promise<void>
  forwardStop(id: string): Promise<void>
  forwardStates(): Promise<Record<string, ForwardState>>
  onForwardState(cb: (id: string, state: ForwardState) => void): () => void

  /** Opens an SFTP connection for a Files tab. Prompts arrive like a terminal's, with this session id. */
  sftpOpen(sessionId: string, target: ConnectTarget): Promise<{ home: string }>
  sftpList(sessionId: string, path: string): Promise<FolderListing>
  sftpMkdir(sessionId: string, path: string): Promise<void>
  sftpRename(sessionId: string, from: string, to: string): Promise<void>
  /** Removes a file, or a folder with everything in it. */
  sftpDelete(sessionId: string, path: string): Promise<void>
  sftpClose(sessionId: string): void
  /** Sets a server file's permission bits (as chmod does). */
  sftpChmod(sessionId: string, path: string, mode: number): Promise<void>
  /**
   * Reads a server file to edit. Refuses files over 1 MB and ones that are not
   * UTF-8 text, rather than mangling them.
   */
  sftpReadText(sessionId: string, path: string): Promise<TextFile>
  /**
   * Saves an edited file over the original, keeping its permissions. With
   * `expected`, refuses (an error mentioning "changed on the server") if the
   * file is no longer as it was when read; without, overwrites regardless.
   */
  sftpWriteText(
    sessionId: string,
    path: string,
    text: string,
    expected?: { modified: number; size: number },
  ): Promise<{ modified: number; size: number }>
  /** Without `localFiles`: saves a server file where the user picks. False if they cancel. */
  sftpDownloadPicked?(sessionId: string, path: string, name: string, size: number): Promise<boolean>
  /** Without `localFiles`: copies files the user picks into a server folder; how many. */
  sftpUploadPicked?(sessionId: string, folder: string): Promise<number>
  /** The same operations on this computer's files. */
  localList(path: string | null): Promise<FolderListing>
  localMkdir(path: string): Promise<void>
  localRename(from: string, to: string): Promise<void>
  localDelete(path: string): Promise<void>
  /** Copies files and folders (with their contents) into a folder on the other side. */
  transfer(sessionId: string, direction: 'upload' | 'download', paths: string[], toFolder: string): Promise<void>
  onTransfer(cb: (t: TransferState) => void): () => void
  /** The path of a file dropped onto the window from the system's file manager. */
  pathForFile(file: File): string

  /**
   * Reads OpenSSH's files for import: this computer's ~/.ssh when nothing is
   * given (desktop only), or pasted text. Remembers the result for sshImportApply.
   */
  sshImportScan(paste?: { config?: string; knownHosts?: string }): Promise<SshImportPreview>
  /** Imports the chosen hosts (by alias) from the last scan, and optionally its known host keys. */
  sshImportApply(aliases: string[], knownHosts: boolean): Promise<SshImportResult>
  /** Commands typed in sessions to one host or shell, oldest first, for suggestions. Kept in the vault. */
  commandHistory(key: string): Promise<string[]>
  recordCommands(key: string, commands: string[]): Promise<void>
  clearCommandHistory(): Promise<void>
  deleteItem(id: string): Promise<void>

  /**
   * Saves an encrypted copy of the vault (everything but command history) to
   * a file the user picks. Resolves false if they cancel the file picker.
   */
  vaultExport(password: string): Promise<boolean>
  /** Saves text to a file the user picks (a session log). Resolves false if they cancel. */
  saveTextFile(suggestedName: string, text: string): Promise<boolean>
  /** Lets the user pick an export file. Its text, or null if they cancel. */
  pickExportFile(): Promise<{ name: string; text: string } | null>
  /** Adds the items in an export file to this vault. */
  vaultImport(text: string, password: string): Promise<ImportResult>

  syncRegister(input: AccountInput): Promise<void>
  /**
   * Connects the open vault to an account that already exists, for example
   * after sync was turned off. Items on this device are kept and merged in.
   */
  syncSignIn(input: AccountInput): Promise<void>
  syncReauth(password: string): Promise<void>
  syncNow(): Promise<void>
  /** Hides the rollback warning (`SyncStatus.rollback`). */
  syncDismissRollback(): Promise<void>
  syncDisconnect(): Promise<void>
  /**
   * Deletes the account and everything stored for it on the sync server, after
   * checking the master password. This device keeps its vault, unsynced.
   */
  syncDeleteAccount(password: string): Promise<void>
  syncDevices(): Promise<DeviceView[]>
  /** What the account stores on the sync server; null if the server does not report it. */
  syncUsage(): Promise<{ items: number; bytes: number; maxItems: number } | null>
  /** Signs another device out of sync. Its local vault copy is not erased. */
  syncRevokeDevice(id: string): Promise<void>

  sshConnect(sessionId: string, target: ConnectTarget, cols: number, rows: number): Promise<void>
  sshWrite(sessionId: string, data: string): void
  sshResize(sessionId: string, cols: number, rows: number): void
  sshClose(sessionId: string): void
  sshPromptReply(promptId: string, reply: SshPromptReply): void
  /**
   * Tells the platform whether the terminal has keyboard focus, so a phone
   * can switch its on-screen keyboard to plain typing (no autocorrect).
   */
  terminalFocus(active: boolean): void
  onSshData(cb: (sessionId: string, data: Uint8Array) => void): () => void
  onSshStatus(cb: (sessionId: string, status: SessionStatus) => void): () => void
  onSshPrompt(cb: (prompt: SshPrompt) => void): () => void

  appInfo(): Promise<AppInfo>
  /** Shells on this computer, the one the Terminal button opens by default first. */
  localShells(): Promise<LocalShell[]>
  updateState(): Promise<UpdateState>
  onUpdateState(cb: (state: UpdateState) => void): () => void
  updateCheck(): Promise<UpdateState>
  updateDownload(): Promise<void>
  /** Closes all sessions, quits and installs the downloaded update. */
  updateInstall(): Promise<void>

  clipboardWrite(text: string): void
  clipboardRead(): Promise<string>
}
