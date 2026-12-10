// End-to-end smoke test: drives the built app against a throwaway SSH server
// and sync server, covering vault creation, sync to a second device, host key
// trust, and a live terminal session.
//
//   npm run e2e            (Linux without a display: xvfb-run -a npm run e2e)
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, posix, resolve } from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { _electron: electron } = require('playwright')
const { Server, utils } = require('ssh2')
const { createApp } = await import('../../server/src/app.ts')

const here = dirname(fileURLToPath(import.meta.url))
const appDir = resolve(here, '..')
const shots = process.env.E2E_SHOTS ?? join(appDir, 'test-results')
mkdirSync(shots, { recursive: true })
const tmp = mkdtempSync(join(tmpdir(), 'termterm-e2e-'))
const MASTER = 'correct horse battery'
const NEW_MASTER = 'staple gun orchestra'
const SSH_PASSWORD = 'ssh-secret-pw'

// ---- fixtures ---------------------------------------------------------------
// ssh2 sometimes generates an Ed25519 key it cannot parse; retry until valid.
function hostKey() {
  for (;;) {
    const key = utils.generateKeyPairSync('ed25519').private
    if (!(utils.parseKey(key) instanceof Error)) return key
  }
}
const logins = []
let authorizedKey = null // public key line the server accepts, set once the app generates one
// The test box's files over SFTP: a folder standing in for the server's disk.
const sftpRoot = join(mkdtempSync(join(tmpdir(), 'termterm-sftp-')))
mkdirSync(join(sftpRoot, 'home/tester/logs'), { recursive: true })
writeFileSync(join(sftpRoot, 'home/tester/notes.txt'), 'remote notes\n')
writeFileSync(join(sftpRoot, 'home/tester/logs/app.log'), 'started\n')
function serveSftp(sftp) {
  const { STATUS_CODE: S, flagsToString } = utils.sftp
  const remotePath = (p) => posix.normalize(p.startsWith('/') ? p : `/home/tester/${p}`)
  const onDisk = (p) => join(sftpRoot, remotePath(p))
  const handles = new Map()
  let nextHandle = 0
  const handle = (value) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(nextHandle)
    handles.set(nextHandle++, value)
    return b
  }
  const get = (h) => handles.get(h.readUInt32BE(0))
  const attrs = (st) => ({ mode: st.mode, uid: 0, gid: 0, size: st.size, atime: st.atimeMs / 1000 | 0, mtime: st.mtimeMs / 1000 | 0 })
  const fail = (id, e) => sftp.status(id, e?.code === 'ENOENT' ? S.NO_SUCH_FILE : S.FAILURE, e?.message)
  const ok = (id, fn) => {
    try {
      fn()
      sftp.status(id, S.OK)
    } catch (e) {
      fail(id, e)
    }
  }
  sftp.on('REALPATH', (id, p) => sftp.name(id, [{ filename: remotePath(p), longname: remotePath(p), attrs: {} }]))
  sftp.on('STAT', (id, p) => { try { sftp.attrs(id, attrs(fs.statSync(onDisk(p)))) } catch (e) { fail(id, e) } })
  sftp.on('LSTAT', (id, p) => { try { sftp.attrs(id, attrs(fs.lstatSync(onDisk(p)))) } catch (e) { fail(id, e) } })
  sftp.on('FSTAT', (id, h) => { try { sftp.attrs(id, attrs(fs.fstatSync(get(h).fd))) } catch (e) { fail(id, e) } })
  sftp.on('OPENDIR', (id, p) => { try { sftp.handle(id, handle({ dir: onDisk(p), names: fs.readdirSync(onDisk(p)) })) } catch (e) { fail(id, e) } })
  sftp.on('READDIR', (id, h) => {
    const d = get(h)
    if (!d || d.done) return sftp.status(id, S.EOF)
    d.done = true
    sftp.name(id, d.names.map((n) => ({ filename: n, longname: n, attrs: attrs(fs.lstatSync(join(d.dir, n))) })))
  })
  sftp.on('OPEN', (id, p, flags) => { try { sftp.handle(id, handle({ fd: fs.openSync(onDisk(p), flagsToString(flags)) })) } catch (e) { fail(id, e) } })
  sftp.on('READ', (id, h, offset, length) => {
    const buf = Buffer.alloc(length)
    const n = fs.readSync(get(h).fd, buf, 0, length, offset)
    n ? sftp.data(id, buf.subarray(0, n)) : sftp.status(id, S.EOF)
  })
  sftp.on('WRITE', (id, h, offset, data) => ok(id, () => fs.writeSync(get(h).fd, data, 0, data.length, offset)))
  sftp.on('CLOSE', (id, h) => ok(id, () => {
    const v = get(h)
    if (v?.fd !== undefined) fs.closeSync(v.fd)
    handles.delete(h.readUInt32BE(0))
  }))
  sftp.on('MKDIR', (id, p) => ok(id, () => fs.mkdirSync(onDisk(p))))
  sftp.on('RMDIR', (id, p) => ok(id, () => fs.rmdirSync(onDisk(p))))
  sftp.on('REMOVE', (id, p) => ok(id, () => fs.unlinkSync(onDisk(p))))
  sftp.on('RENAME', (id, a, b) => ok(id, () => fs.renameSync(onDisk(a), onDisk(b))))
  sftp.on('SETSTAT', (id, p, a) => ok(id, () => a.mode !== undefined && fs.chmodSync(onDisk(p), a.mode & 0o7777)))
  sftp.on('FSETSTAT', (id) => sftp.status(id, S.OK))
}

const sshHostKey = hostKey()
const sshServer = new Server({ hostKeys: [sshHostKey] }, (client) => {
  client
    .on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'tester' && ctx.password === SSH_PASSWORD) {
        logins.push('password')
        return ctx.accept()
      }
      if (ctx.method === 'publickey' && ctx.username === 'tester' && authorizedKey) {
        const allowed = utils.parseKey(authorizedKey)
        const matches = ctx.key.algo === allowed.type && ctx.key.data.equals(allowed.getPublicSSH())
        if (matches && (!ctx.signature || allowed.verify(ctx.blob, ctx.signature, ctx.hashAlgo))) {
          if (ctx.signature) logins.push('publickey')
          return ctx.accept()
        }
      }
      ctx.reject(['publickey', 'password'])
    })
    .on('ready', () => {
      // Like sshd: open TCP connections for the client (jump hosts, local and SOCKS forwards)...
      client.on('tcpip', (accept, reject, info) => {
        const socket = net.connect(info.destPort, info.destIP)
        socket.once('connect', () => {
          const channel = accept()
          socket.pipe(channel).pipe(socket)
        })
        socket.once('error', () => reject())
      })
      // ...and listen on the server for remote forwards.
      const listeners = []
      client.on('request', (accept, reject, name, info) => {
        if (name !== 'tcpip-forward') return reject?.()
        const listener = net.createServer((socket) => {
          client.forwardOut(info.bindAddr, info.bindPort, socket.remoteAddress, socket.remotePort, (err, channel) => {
            if (err) return socket.destroy()
            socket.pipe(channel).pipe(socket)
          })
        })
        listeners.push(listener)
        // Like sshd, "localhost" means the loopback address on every family; this
        // listens on the IPv4 one, which the test connects to (Node alone may pick ::1).
        const host = info.bindAddr === 'localhost' ? '127.0.0.1' : info.bindAddr
        listener.listen(info.bindPort, host, () => accept?.(listener.address().port))
      })
      client.on('close', () => listeners.forEach((l) => l.close()))
      client.on('session', (accept) => {
        const session = accept()
        session.on('sftp', (accept) => serveSftp(accept()))
        session.on('pty', (accept) => accept())
        session.on('window-change', (accept) => accept?.())
        const env = []
        session.on('env', (accept, _reject, info) => {
          env.push(`${info.key}=${info.val}`)
          accept?.()
        })
        session.on('shell', (accept) => {
          const stream = accept()
          stream.write(`Welcome to the test box${env.length ? ` (env: ${env.join(' ')})` : ''}\r\n$ `)
          let line = ''
          stream.on('data', (chunk) => {
            for (const ch of chunk.toString()) {
              if (ch === '\r') {
                stream.write(`\r\nyou ran: ${line}\r\n$ `)
                // Like a real server: exit reports a status; drop cuts the connection.
                if (line === 'exit') {
                  stream.exit(0)
                  stream.end()
                }
                if (line === 'drop') client.end()
                line = ''
              } else {
                line += ch
                stream.write(ch)
              }
            }
          })
        })
      })
    })
    .on('error', () => {})
})
await new Promise((r) => sshServer.listen(0, '127.0.0.1', r))
const sshPort = sshServer.address().port

const sync = createApp({ dbPath: ':memory:' })
await new Promise((r) => sync.server.listen(0, '127.0.0.1', r))
const syncUrl = `http://127.0.0.1:${sync.server.address().port}`

// A fake release feed: version 9.9.9 with a small stand-in "installer".
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import net from 'node:net'
const fakeInstaller = Buffer.from('not a real installer, just bytes to download and verify')
const feedFiles = {
  '/latest-linux.yml': [
    'version: 9.9.9',
    'files:',
    '  - url: termterm-9.9.9-x86_64.AppImage',
    `    sha512: ${createHash('sha512').update(fakeInstaller).digest('base64')}`,
    `    size: ${fakeInstaller.length}`,
    'path: termterm-9.9.9-x86_64.AppImage',
    `sha512: ${createHash('sha512').update(fakeInstaller).digest('base64')}`,
    "releaseDate: '2026-01-01T00:00:00.000Z'",
    '',
  ].join('\n'),
  '/termterm-9.9.9-x86_64.AppImage': fakeInstaller,
  // The GitHub releases list the "New update" card reads its changelog from.
  '/releases': JSON.stringify([
    {
      tag_name: 'v9.9.9',
      html_url: 'https://github.com/deanbirnie/termterm/releases/tag/v9.9.9',
      body: "**Desktop app**\n- Windows: run the installer\n\n## What's Changed\n* Panes can be swapped by @dean in https://github.com/x/pull/9\n\n**Full Changelog**: https://x",
    },
    { tag_name: 'v9.9.10-beta.1', prerelease: true, body: "## What's Changed\n* Not released yet" },
    {
      tag_name: 'v9.8.0',
      html_url: 'https://github.com/deanbirnie/termterm/releases/tag/v9.8.0',
      body: "## What's Changed\n* Faster sync by @dean in https://github.com/x/pull/8",
    },
  ]),
}
const feed = createServer((req, res) => {
  const body = feedFiles[new URL(req.url, 'http://x').pathname]
  if (!body) return res.writeHead(404).end()
  res.writeHead(200, { 'content-length': Buffer.byteLength(body) }).end(body)
})
await new Promise((r) => feed.listen(0, '127.0.0.1', r))
const feedUrl = `http://127.0.0.1:${feed.address().port}`

async function launch(name, extraEnv = {}) {
  const dataDir = join(tmp, name)
  const app = await electron.launch({
    executablePath: require('electron'),
    // The basic password store stands in for a real OS keyring, which CI lacks.
    args: [appDir, '--no-sandbox', '--password-store=basic'],
    env: { ...process.env, TERMTERM_DATA_DIR: dataDir, TERMTERM_INSECURE_KEYSTORE: '1', ...extraEnv },
  })
  const page = await app.firstWindow()
  page.on('pageerror', (e) => { throw e })
  await page.setViewportSize({ width: 1180, height: 760 })
  return { app, page, dataDir }
}
const shot = (page, name) => page.screenshot({ path: join(shots, `${name}.png`) })
async function assertCount(locator, n) {
  for (let i = 0; i < 100 && (await locator.count()) !== n; i++) await new Promise((r) => setTimeout(r, 100))
  assert.equal(await locator.count(), n)
}
const step = (msg) => console.log(`  ✓ ${msg}`)

try {
  // ---- device A: create vault, add data, set up sync, connect ------------------
  const a = await launch('device-a')
  await a.page.getByLabel('Master password', { exact: true }).fill(MASTER)
  await a.page.getByLabel('Confirm master password').fill(MASTER)
  {
    const confirm = a.page.getByLabel('Confirm master password')
    await a.page.getByRole('button', { name: 'Show password' }).nth(1).click()
    assert.equal(await confirm.getAttribute('type'), 'text')
    assert.equal(await a.page.getByLabel('Master password', { exact: true }).getAttribute('type'), 'password')
    await a.page.getByRole('button', { name: 'Hide password' }).click()
    assert.equal(await confirm.getAttribute('type'), 'password')
    step('each password field can be shown on its own')
  }
  await shot(a.page, '01-create-vault')
  await a.page.getByRole('button', { name: 'Create vault' }).click()
  await a.page.getByText('No hosts yet').waitFor()
  step('vault created')

  await a.page.getByRole('navigation').getByRole('button', { name: 'Keychain', exact: true }).click()
  await a.page.getByRole('button', { name: 'Generate key' }).click()
  await a.page.getByLabel('Label').fill('deploy key')
  await a.page.getByRole('button', { name: 'Generate', exact: true }).click()
  await a.page.getByText('SHA256:').waitFor()
  authorizedKey = await a.page.getByLabel('Public key').inputValue()
  assert.match(authorizedKey, /^ssh-ed25519 AAAA/)
  await shot(a.page, '02-keychain')
  step('key generated')

  await a.page.getByRole('navigation').getByRole('button', { name: 'Snippets', exact: true }).click()
  await a.page.getByRole('button', { name: 'New snippet' }).click()
  await a.page.getByLabel('Label').fill('uptime')
  await a.page.getByLabel('Script').fill('uptime')
  await a.page.getByRole('button', { name: 'Save', exact: true }).click()

  await a.page.getByRole('navigation').getByRole('button', { name: 'Hosts', exact: true }).click()
  await a.page.getByRole('button', { name: 'New host' }).click()
  await a.page.getByLabel('Address').fill('127.0.0.1')
  await a.page.getByLabel('Label').fill('Test box')
  await a.page.getByLabel('Tags').fill('vps, e2e')
  await a.page.getByLabel('Username').fill('tester')
  await a.page.getByLabel('Port').fill(String(sshPort))
  await a.page.getByLabel('Password', { exact: true }).fill(SSH_PASSWORD)
  await a.page.getByRole('button', { name: 'Save host' }).click()
  await a.page.getByText('A password is saved.').waitFor()
  await shot(a.page, '03-hosts')
  step('host saved')

  const vaultFile = readFileSync(join(a.dataDir, 'vault.json'), 'utf8')
  for (const secret of [SSH_PASSWORD, MASTER, 'Test box', 'tester', 'PRIVATE KEY']) {
    assert.ok(!vaultFile.includes(secret), `vault file leaks "${secret}"`)
  }
  step('vault file contains no plaintext')

  await a.page.getByRole('navigation').getByRole('button', { name: 'Sync', exact: true }).click()
  await a.page.getByLabel('Sync server').fill(syncUrl)
  await a.page.getByLabel('Username').fill('dean')
  await a.page.getByLabel('Master password').fill('not the password')
  await a.page.getByRole('button', { name: 'Create account and sync' }).click()
  await a.page.getByText('Incorrect master password').waitFor()
  await a.page.getByLabel('Master password').fill(MASTER)
  await a.page.getByRole('button', { name: 'Create account and sync' }).click()
  await a.page.getByText('Up to date').waitFor()
  await shot(a.page, '04-sync')
  step('sync account created and vault uploaded')

  await a.page.getByRole('navigation').getByRole('button', { name: 'Hosts', exact: true }).click()
  await a.page.getByRole('button', { name: 'Connect', exact: true }).last().click()
  await a.page.getByRole('dialog', { name: 'Trust this host?' }).waitFor()
  await shot(a.page, '05-trust-host')
  await a.page.getByRole('button', { name: 'Trust and connect' }).click()
  const termA = a.page.locator('.pane:not([hidden]) .xterm-rows')
  await termA.getByText('Welcome to the test box').waitFor()
  await a.page.keyboard.type('echo hello')
  await a.page.keyboard.press('Enter')
  await termA.getByText('you ran: echo hello').waitFor()
  await a.page.getByRole('button', { name: 'Run snippet' }).click()
  await a.page.getByRole('button', { name: 'uptime' }).click()
  await termA.getByText('you ran: uptime').waitFor()
  await shot(a.page, '06-terminal')
  step('terminal session works (stored password, host key trusted, snippet run)')

  // Suggestions: what was typed before (and echoed) comes back while typing.
  const suggestions = a.page.getByRole('listbox', { name: 'Suggested commands' })
  await a.page.keyboard.type('ec')
  await suggestions.getByRole('option', { name: /echo hello/ }).waitFor()
  await shot(a.page, '06b-suggestions')
  await a.page.keyboard.press('ArrowRight')
  assert.equal(await suggestions.count(), 0)
  await a.page.keyboard.press('Enter')
  await assertCount(termA.getByText('you ran: echo hello'), 2)
  await a.page.keyboard.type('zz')
  assert.equal(await suggestions.count(), 0)
  await a.page.keyboard.press('Enter') // (the test server does not handle Backspace)
  await a.page.waitForTimeout(3500) // history is saved a few seconds after typing
  assert.ok(!readFileSync(join(a.dataDir, 'vault.json'), 'utf8').includes('echo hello'), 'history is encrypted')
  step('earlier commands are suggested while typing; → completes one; history is kept encrypted')

  await a.page.keyboard.press('Control+Shift+F')
  const searchBox = a.page.getByRole('textbox', { name: 'Search the terminal' })
  await searchBox.fill('you ran')
  await a.page.locator('.search-count', { hasText: / of / }).waitFor()
  assert.match(await a.page.locator('.search-count').innerText(), /^\d+ of [3-9]$/)
  await searchBox.fill('nowhere-to-be-found')
  await a.page.locator('.search-count', { hasText: 'No matches' }).waitFor()
  await searchBox.press('Escape')
  assert.equal(await searchBox.count(), 0)
  step('Ctrl+Shift+F searches the scrollback and counts matches')

  // The server cuts the connection: the session comes back by itself.
  await a.page.keyboard.type('drop')
  await a.page.keyboard.press('Enter')
  await a.page.getByText(/Connection lost\. Reconnecting in [01]s \(attempt 1 of 6\)/).waitFor()
  await shot(a.page, '06c-reconnecting')
  await termA.getByText('[reconnected]').waitFor({ timeout: 15_000 })
  await a.page.keyboard.type('echo back again')
  await a.page.keyboard.press('Enter')
  await termA.getByText('you ran: echo back again').waitFor()
  step('a dropped connection reconnected by itself')

  // Leaving the shell is not a dropped connection: no reconnect, until asked.
  await a.page.keyboard.type('exit')
  await a.page.keyboard.press('Enter')
  await a.page.getByText('Session ended').waitFor()
  await a.page.waitForTimeout(2000)
  assert.equal(await a.page.getByText(/Reconnecting/).count(), 0)
  await a.page.getByRole('button', { name: 'Reconnect', exact: true }).click()
  await assertCount(termA.getByText('Welcome to the test box'), 3)
  step('exiting the shell ends the session without reconnecting; Reconnect brings it back')

  await a.page.getByRole('button', { name: 'Vault', exact: true }).click()
  await a.page.locator('.card', { hasText: 'Test box' }).click()
  await a.page.getByLabel('Key', { exact: true }).selectOption({ label: 'deploy key' })
  await a.page.getByRole('button', { name: 'Save and connect' }).click()
  await termA.getByText('Welcome to the test box').waitFor()
  assert.equal(logins.at(-1), 'publickey')
  assert.equal(await a.page.getByRole('dialog').count(), 0)
  step('second tab logged in with the vault key, no trust prompt this time')

  // ---- port forwarding through the test box -----------------------------------------
  {
    const page = a.page
    const loginsBefore = logins.length // each forward logs in on its own; later checks count only sessions
    const freePort = () =>
      new Promise((resolve) => {
        const probe = net.createServer().listen(0, '127.0.0.1', () => {
          const { port } = probe.address()
          probe.close(() => resolve(port))
        })
      })
    const echo = net.createServer((s) => s.on('data', (d) => s.write(`echo:${d}`)))
    await new Promise((r) => echo.listen(0, '127.0.0.1', r))
    const echoPort = echo.address().port
    /** Connects to a port, optionally does a SOCKS5 CONNECT first, sends "ping", returns the reply. */
    const ping = (port, socksTo) =>
      new Promise((resolve) => {
        const sock = net.connect(port, '127.0.0.1')
        let got = Buffer.alloc(0)
        let stage = socksTo ? 'greeting' : 'open'
        sock.on('connect', () => (socksTo ? sock.write(Buffer.from([5, 1, 0])) : sock.write('ping')))
        sock.on('data', (d) => {
          got = Buffer.concat([got, d])
          if (stage === 'greeting' && got.length >= 2) {
            const name = Buffer.from(socksTo.host)
            sock.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([socksTo.port >> 8, socksTo.port & 255])]))
            got = got.subarray(2)
            stage = 'request'
          }
          if (stage === 'request' && got.length >= 10) {
            got = got.subarray(10)
            stage = 'open'
            sock.write('ping')
          }
          if (stage === 'open' && got.toString().includes('echo:ping')) {
            sock.end()
            resolve(got.toString())
          }
        })
        sock.on('error', () => resolve('refused'))
        sock.on('close', () => resolve(got.toString() || 'closed'))
      })
    const [localPort, socksPort, remotePort] = [await freePort(), await freePort(), await freePort()]

    const addForward = async (kind, bindPort, dest) => {
      await page.getByRole('button', { name: 'New port forward' }).click()
      const panel = page.getByRole('complementary', { name: 'Port forward' })
      await panel.getByLabel('Through host').selectOption({ label: 'Test box' })
      await panel.getByLabel('Kind').selectOption(kind)
      await panel.getByLabel('Listening port').fill(String(bindPort))
      if (dest) {
        await panel.getByLabel('Destination host').fill('127.0.0.1')
        await panel.getByLabel('Destination port').fill(String(dest))
      }
      await panel.getByRole('button', { name: 'Save' }).click()
      await panel.getByRole('button', { name: 'Close' }).click()
    }
    await page.getByRole('button', { name: 'Vault', exact: true }).click()
    await page.getByRole('navigation').getByRole('button', { name: 'Forwarding', exact: true }).click()
    await addForward('local', localPort, echoPort)
    await addForward('dynamic', socksPort)
    await addForward('remote', remotePort, echoPort)
    const local = `${localPort} → 127.0.0.1:${echoPort}`
    const socks = `SOCKS on ${socksPort}`
    const remote = `${remotePort} → 127.0.0.1:${echoPort}`
    for (const label of [local, socks, remote]) {
      await page.getByRole('button', { name: `Start ${label}` }).click()
    }
    await assertCount(page.getByText(/^Running · 0 connections$/), 3)
    await shot(page, '11-forwarding')

    assert.match(await ping(localPort), /echo:ping/)
    assert.match(await ping(socksPort, { host: 'localhost', port: echoPort }), /echo:ping/)
    assert.match(await ping(remotePort), /echo:ping/) // the server's port, back to this computer
    step('local, SOCKS and remote port forwards carry traffic through the test box')

    // A connection held open shows in the count; stopping closes the port.
    const held = net.connect(localPort, '127.0.0.1')
    await page.locator('.forward-row', { hasText: local }).getByText('Running · 1 connection', { exact: true }).waitFor()
    held.destroy()
    await page.getByRole('button', { name: `Stop ${local}` }).click()
    await page.getByRole('button', { name: `Start ${local}` }).waitFor()
    assert.equal(await ping(localPort), 'refused')

    // Its port taken by something else: an error, not a silent failure.
    const squatter = net.createServer().listen(localPort, '127.0.0.1')
    await new Promise((r) => squatter.once('listening', r))
    await page.getByRole('button', { name: `Start ${local}` }).click()
    await page.getByText(`Port ${localPort} is already in use on this computer`).waitFor()
    squatter.close()
    for (const label of [socks, remote]) await page.getByRole('button', { name: `Stop ${label}` }).click()

    // Marked to start by itself: opening the vault starts it.
    const setAutoStart = async (on) => {
      await page.locator('.forward-row', { hasText: socks }).locator('.card').click()
      const panel = page.getByRole('complementary', { name: 'Port forward' })
      await panel.getByLabel('Start automatically when the vault is opened').setChecked(on)
      await panel.getByRole('button', { name: 'Save' }).click()
      await panel.getByRole('button', { name: 'Close' }).click()
    }
    await setAutoStart(true)
    await page.locator('.forward-row', { hasText: socks }).getByText('Starts automatically').waitFor()
    await page.getByRole('button', { name: `Start ${socks}` }).waitFor()
    await page.getByRole('button', { name: 'Lock vault' }).click()
    await page.getByLabel('Master password').fill(MASTER)
    await page.getByRole('button', { name: 'Unlock' }).click()
    await page.getByRole('navigation').getByRole('button', { name: 'Forwarding', exact: true }).click()
    await page.locator('.forward-row', { hasText: socks }).getByText(/^Running/).waitFor()
    assert.match(await ping(socksPort, { host: 'localhost', port: echoPort }), /echo:ping/)
    await page.getByRole('button', { name: `Stop ${socks}` }).click()
    await setAutoStart(false)
    echo.close()
    logins.splice(loginsBefore)
    await page.getByRole('navigation').getByRole('button', { name: 'Hosts', exact: true }).click()
    step('forwards show their connections, stop cleanly, and report a port already in use; one marked to start automatically started when the vault was opened')
  }

  // ---- browsing files over SFTP -------------------------------------------------------
  {
    const page = a.page
    const loginsBefore = logins.length // file browsing logs in on its own; later checks count only sessions
    const localDir = join(tmp, 'local-files')
    mkdirSync(join(localDir, 'bundle'), { recursive: true })
    writeFileSync(join(localDir, 'upload-me.txt'), 'from this computer\n')
    writeFileSync(join(localDir, 'bundle/inner.txt'), 'inside a folder\n')
    const remoteHome = join(sftpRoot, 'home/tester')

    await page.locator('.card', { hasText: 'Test box' }).click()
    await page.getByRole('button', { name: 'Files', exact: true }).click()
    const server = page.getByRole('region', { name: 'Server' })
    const local = page.getByRole('region', { name: 'This computer' })
    const row = (pane, name) => pane.getByRole('option', { name, exact: true })
    await row(server, 'notes.txt').waitFor()
    await row(server, 'logs').waitFor()
    await local.getByLabel('Folder on this computer').fill(localDir)
    await local.getByLabel('Folder on this computer').press('Enter')
    await row(local, 'upload-me.txt').waitFor()
    await shot(page, '12-files')

    await row(local, 'upload-me.txt').click()
    await local.getByRole('button', { name: /Upload/ }).click()
    await row(server, 'upload-me.txt').waitFor()
    assert.equal(readFileSync(join(remoteHome, 'upload-me.txt'), 'utf8'), 'from this computer\n')
    await row(local, 'bundle').dragTo(server.getByRole('listbox', { name: 'Files' }))
    await row(server, 'bundle').waitFor()
    assert.equal(readFileSync(join(remoteHome, 'bundle/inner.txt'), 'utf8'), 'inside a folder\n')
    await row(server, 'notes.txt').click()
    await server.getByRole('button', { name: /Download/ }).click()
    await row(local, 'notes.txt').waitFor()
    assert.equal(readFileSync(join(localDir, 'notes.txt'), 'utf8'), 'remote notes\n')
    step('files upload (by button and by dragging a folder across) and download, contents intact')

    // Copying over something that is already there is refused, not overwritten.
    writeFileSync(join(localDir, 'upload-me.txt'), 'changed here\n')
    await row(local, 'upload-me.txt').click()
    await local.getByRole('button', { name: /Upload/ }).click()
    await page.getByRole('list', { name: 'Transfers' }).getByText('"upload-me.txt" is already there. Rename or delete it first.').waitFor()
    // Finished transfers can be dismissed one at a time, or all at once.
    const transfers = page.getByRole('list', { name: 'Transfers' })
    const finished = await transfers.getByRole('button', { name: /^Dismiss / }).count()
    assert.ok(finished >= 3, `finished transfers: ${finished}`)
    await transfers.getByRole('button', { name: 'Dismiss notes.txt' }).click()
    await assertCount(transfers.getByRole('button', { name: /^Dismiss / }), finished - 1)
    await transfers.getByRole('button', { name: 'Clear finished' }).click()
    await assertCount(transfers, 0)
    step('finished transfers are dismissed one at a time, or all at once with Clear finished')
    assert.equal(readFileSync(join(remoteHome, 'upload-me.txt'), 'utf8'), 'from this computer\n')

    // Folders: open and go back up; new folder, rename, delete.
    await row(server, 'logs').dblclick()
    await row(server, 'app.log').waitFor()
    await server.getByRole('button', { name: 'Up one folder' }).click()
    await row(server, 'notes.txt').waitFor()
    assert.equal(await server.getByLabel('Folder on the server').inputValue(), '/home/tester')
    await server.getByRole('button', { name: 'New folder' }).click()
    await page.getByRole('dialog', { name: 'New folder' }).getByLabel('Name').fill('made-here')
    await page.getByRole('dialog', { name: 'New folder' }).getByRole('button', { name: 'Create' }).click()
    await row(server, 'made-here').click()
    await server.getByRole('button', { name: 'Rename' }).click()
    await page.getByRole('dialog', { name: 'Rename made-here' }).getByLabel('Name').fill('renamed')
    await page.getByRole('dialog', { name: 'Rename made-here' }).getByRole('button', { name: 'Rename' }).click()
    await row(server, 'renamed').waitFor()
    assert.ok(existsSync(join(remoteHome, 'renamed')))
    await row(server, 'renamed').click()
    await server.getByRole('button', { name: 'Delete' }).click()
    await page.getByRole('dialog', { name: 'Delete renamed?' }).getByRole('button', { name: 'Delete' }).click()
    await assertCount(row(server, 'renamed'), 0)
    assert.ok(!existsSync(join(remoteHome, 'renamed')))

    // Permissions: the dialog shows them and chmod applies them.
    chmodSync(join(remoteHome, 'notes.txt'), 0o644)
    await server.getByRole('button', { name: 'Refresh' }).click()
    await row(server, 'notes.txt').click()
    await server.getByRole('button', { name: 'Permissions' }).click()
    const perms = page.getByRole('dialog', { name: 'Permissions of notes.txt' })
    assert.equal(await perms.getByLabel('As a number (like chmod)').inputValue(), '644')
    await perms.getByLabel('Owner run').check()
    await perms.getByLabel('Others read').uncheck()
    assert.equal(await perms.getByLabel('As a number (like chmod)').inputValue(), '740')
    await shot(page, '12b-permissions')
    await perms.getByLabel('As a number (like chmod)').fill('750')
    assert.ok(await perms.getByLabel('Group run').isChecked())
    await perms.getByRole('button', { name: 'Apply' }).click()
    await assertCount(perms, 0)
    assert.equal(statSync(join(remoteHome, 'notes.txt')).mode & 0o777, 0o750)
    step('file permissions show as boxes and as a number, and are applied on the server')

    // Editing a server file in place: saved over the original, keeping its permissions.
    await row(server, 'notes.txt').dblclick()
    const editor = page.getByRole('dialog', { name: 'Edit notes.txt' })
    const text = editor.getByLabel('File text')
    await text.waitFor()
    assert.equal(await text.inputValue(), 'remote notes\n')
    await text.fill('remote notes\nedited here\n')
    await shot(page, '12c-editor')
    await text.press('Control+s')
    await editor.getByText('Saved', { exact: true }).waitFor()
    assert.equal(readFileSync(join(remoteHome, 'notes.txt'), 'utf8'), 'remote notes\nedited here\n')
    assert.equal(statSync(join(remoteHome, 'notes.txt')).mode & 0o777, 0o750)
    // Changed on the server meanwhile: saving asks, rather than losing the other change.
    writeFileSync(join(remoteHome, 'notes.txt'), 'someone else was here\n')
    await text.fill('mine\n')
    await editor.getByRole('button', { name: 'Save' }).click()
    await editor.getByText('The file changed on the server since you opened it.').waitFor()
    assert.equal(readFileSync(join(remoteHome, 'notes.txt'), 'utf8'), 'someone else was here\n')
    await editor.getByRole('button', { name: 'Overwrite' }).click()
    await editor.getByText('Saved', { exact: true }).waitFor()
    assert.equal(readFileSync(join(remoteHome, 'notes.txt'), 'utf8'), 'mine\n')
    writeFileSync(join(remoteHome, 'notes.txt'), 'theirs again\n')
    await text.fill('mine again\n')
    await editor.getByRole('button', { name: 'Save' }).click()
    await editor.getByRole('button', { name: /Reload/ }).click()
    await page.waitForFunction(() => document.querySelector('textarea.editor')?.value === 'theirs again\n')
    // Unsaved edits are not thrown away by accident.
    await text.fill('not saved\n')
    await editor.getByRole('button', { name: 'Close', exact: true }).click()
    await editor.getByRole('button', { name: 'Keep editing' }).click()
    await editor.getByRole('button', { name: 'Close', exact: true }).click()
    await editor.getByRole('button', { name: 'Discard changes' }).click()
    await assertCount(editor, 0)
    assert.equal(readFileSync(join(remoteHome, 'notes.txt'), 'utf8'), 'theirs again\n')
    // Binary files are refused rather than mangled.
    writeFileSync(join(remoteHome, 'blob.bin'), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1, 2]))
    await server.getByRole('button', { name: 'Refresh' }).click()
    await row(server, 'blob.bin').dblclick()
    const binary = page.getByRole('dialog', { name: 'Edit blob.bin' })
    await binary.getByText('This looks like a binary file, which cannot be edited here.').waitFor()
    await assertCount(binary.getByLabel('File text'), 0)
    await binary.getByRole('button', { name: 'Close', exact: true }).click()
    step('a server file is edited in place; changes made on the server meanwhile are not overwritten silently; binary files are refused')
    await page.getByRole('button', { name: 'Close Test box' }).last().click()

    // A terminal to a host opens its files too, in a tab of its own; Close
    // files goes back to that terminal.
    const terminalTab = page.getByRole('tab', { name: /Test box/ }).first()
    await terminalTab.click()
    const tabsBefore = await page.getByRole('tab').count()
    await page.getByRole('button', { name: 'Browse files' }).click()
    await row(server, 'notes.txt').waitFor()
    await page.getByText('in its own tab; your other tabs stay open').waitFor()
    await assertCount(page.getByRole('tab'), tabsBefore + 1)
    await page.getByRole('button', { name: 'Close files' }).click()
    await assertCount(page.getByRole('tab'), tabsBefore)
    assert.equal(await terminalTab.getAttribute('aria-selected'), 'true')
    await assertCount(server, 0)
    logins.splice(loginsBefore)
    step('folders open and go back up; new folder, rename and delete work; nothing is overwritten; a terminal opens its host\'s files')
  }

  // ---- a terminal on this computer -------------------------------------------------
  const activeRows = () => a.page.locator('.pane:not([hidden]) .xterm-rows')
  await a.page.getByRole('button', { name: 'Vault', exact: true }).click()
  await a.page.getByRole('button', { name: 'Terminal', exact: true }).click()
  await a.page.waitForTimeout(800) // let the shell print its prompt
  await a.page.keyboard.type('echo local-$((6*7))')
  await a.page.keyboard.press('Enter')
  await activeRows().getByText('local-42').waitFor()
  step('the Terminal button opened a shell on this computer, which ran a command')

  await a.page.getByRole('button', { name: 'Vault', exact: true }).click()
  await a.page.getByRole('button', { name: 'Choose a shell' }).click()
  await a.page.getByRole('menuitem', { name: /Bash/ }).waitFor()
  await shot(a.page, '07-shell-menu')
  await a.page.getByRole('menuitem', { name: /^sh$/ }).click()
  await a.page.getByRole('tab', { name: /^sh/ }).waitFor()
  await a.page.waitForTimeout(500)
  await a.page.keyboard.type('echo sh-$((2+2)); exit')
  await a.page.keyboard.press('Enter')
  await a.page.getByText('Session ended').waitFor()
  await a.page.getByRole('button', { name: 'Restart' }).click()
  await a.page.waitForTimeout(500)
  await a.page.keyboard.type('echo again-$((3+3))')
  await a.page.keyboard.press('Enter')
  await activeRows().getByText('again-6').waitFor()
  step('the shell menu opened another shell; it can exit and be restarted')

  // The default shell is a setting; Ctrl+Shift+T opens it.
  await a.page.getByRole('button', { name: 'Vault', exact: true }).click()
  await a.page.getByRole('navigation').getByRole('button', { name: 'Settings', exact: true }).click()
  await a.page.getByLabel('Terminal on this computer').selectOption('sh')
  await a.page.waitForTimeout(300)
  await a.page.keyboard.press('Control+Shift+T')
  await assertCount(a.page.getByRole('tab', { name: /^sh/ }), 2)
  await a.page.getByRole('button', { name: 'Vault', exact: true }).click() // the shortcut switched to the new tab
  await a.page.getByLabel('Terminal on this computer').selectOption('')
  for (const name of ['sh', 'sh', 'Bash']) {
    await a.page.getByRole('button', { name: `Close ${name}` }).first().click()
  }
  await a.page.getByRole('navigation').getByRole('button', { name: 'Hosts', exact: true }).click()
  step('a chosen default shell opens with Ctrl+Shift+T')

  // ---- panes: split, move around, resize, zoom, close, move between tabs -----------
  {
    const page = a.page
    const shown = page.locator('.terminal-pane:not([hidden])')
    const run = async (command) => {
      await page.keyboard.type(command)
      await page.keyboard.press('Enter')
    }
    // In screen order: left to right, then top to bottom.
    const boxes = () =>
      shown.evaluateAll((els) =>
        els.map((el) => el.getBoundingClientRect().toJSON()).sort((p, q) => p.x - q.x || p.y - q.y),
      )
    const near = (x, y, msg) => assert.ok(Math.abs(x - y) <= 3, `${msg}: ${x} vs ${y}`)

    await page.getByRole('button', { name: 'Vault', exact: true }).click()
    await page.getByRole('button', { name: 'Terminal', exact: true }).click()
    await page.waitForTimeout(800)
    await run('echo pane-$((40+2))-one')
    await shown.first().locator('.xterm-rows').getByText('pane-42-one').waitFor()

    await page.getByRole('button', { name: 'Split right' }).click()
    await assertCount(shown, 2)
    await page.waitForTimeout(800)
    await run('echo pane-$((40+2))-two') // the new pane has the keyboard
    await page.locator('.terminal-pane.focused .xterm-rows').getByText('pane-42-two').waitFor()
    let [left, right] = await boxes()
    near(right.x, left.x + left.width, 'side by side')
    near(left.width, right.width, 'equal widths')
    await shown.first().locator('.xterm-rows').getByText('pane-42-one').waitFor() // not restarted
    step('Split right opened a second shell beside the first, which kept running')

    await page.keyboard.press('Alt+Shift+Minus') // split the focused (right) pane down
    await assertCount(shown, 3)
    await page.getByLabel('3 panes').waitFor()
    const [, top, bottom] = await boxes()
    near(bottom.y, top.y + top.height, 'stacked')
    near(top.x, bottom.x, 'same column')
    await page.keyboard.press('Alt+ArrowLeft')
    await run('echo moved-$((40+2))-left')
    await shown.first().locator('.xterm-rows').getByText('moved-42-left').waitFor()
    step('Alt+Shift+- split a pane down; Alt+arrow keys move between panes')

    const divider = await page.locator('.divider-row').boundingBox()
    // A quarter of the way down: halfway is where the right column's own divider meets it.
    const grabY = divider.y + divider.height / 4
    await page.mouse.move(divider.x + divider.width / 2, grabY)
    await page.mouse.down()
    await page.mouse.move(divider.x + divider.width / 2 + 150, grabY, { steps: 5 })
    await page.mouse.up()
    ;[left] = await boxes()
    near(left.width, divider.x + divider.width / 2 + 150 - left.x, 'dragged divider')
    await page.locator('.divider-row').dblclick({ position: { x: 4, y: 40 } })
    ;[left, right] = await boxes()
    near(left.width, right.width, 'equal again')
    step('dividers resize panes; a double-click makes them equal')

    await page.keyboard.press('Alt+Shift+Z')
    await assertCount(shown, 1)
    await page.keyboard.press('Alt+Shift+Z')
    await assertCount(shown, 3)
    await page.keyboard.press('Control+Shift+W') // closes the focused (left) pane
    await assertCount(shown, 2)
    const [afterClose] = await boxes()
    near(afterClose.y, top.y, 'the right column now fills the tab')
    step('zoom shows one pane and back; Ctrl+Shift+W closes a pane')

    await page.getByRole('button', { name: /^Move .* to a new tab$/ }).first().click()
    await assertCount(page.getByRole('tab', { name: /^Bash/ }), 2)
    await assertCount(shown, 1)
    await page.waitForTimeout(500)
    await run('echo moved-$((40+2))-out')
    await shown.locator('.xterm-rows').getByText('moved-42-out').waitFor()
    step('a pane moved out into a tab of its own')

    // Drag the new tab back onto the right half of the other tab's terminal.
    const tabsList = page.getByRole('tab', { name: /^Bash/ })
    await tabsList.first().click()
    const source = await tabsList.nth(1).boundingBox()
    const target = await shown.first().boundingBox()
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
    await page.mouse.down()
    await page.mouse.move(source.x + source.width / 2 + 10, source.y + source.height / 2 + 10, { steps: 3 })
    await page.mouse.move(target.x + target.width - 20, target.y + target.height / 2, { steps: 10 })
    await page.locator('.drop-preview').waitFor()
    await shot(page, '08-pane-drop')
    await page.mouse.up()
    await assertCount(page.getByRole('tab', { name: /^Bash/ }), 1)
    await assertCount(shown, 2)
    ;[left, right] = await boxes()
    near(right.x, left.x + left.width, 'dropped on the right')
    await page.locator('.terminal-pane:not([hidden])').filter({ hasText: 'moved-42-out' }).waitFor()
    await shot(page, '09-panes')
    step('dragging a tab onto a terminal put it beside, still connected')

    await page.getByRole('button', { name: /^Close Bash$/ }).click()
    await assertCount(page.getByRole('tab', { name: /^Bash/ }), 0)
  }

  // ---- importing from ~/.ssh -------------------------------------------------------
  {
    const sshDir = join(tmp, 'dot-ssh')
    mkdirSync(sshDir)
    const usable = utils.generateKeyPairSync('ed25519')
    const locked = utils.generateKeyPairSync('ed25519', { passphrase: 'secret', cipher: 'aes256-ctr', rounds: 16 })
    writeFileSync(join(sshDir, 'deploy_key'), usable.private)
    writeFileSync(join(sshDir, 'locked_key'), locked.private)
    writeFileSync(
      join(sshDir, 'config'),
      [
        'Host imported-box',
        '  HostName 127.0.0.1',
        `  Port ${sshPort}`,
        '  User tester',
        '  IdentityFile deploy_key',
        'Host behind-bastion',
        '  HostName 127.0.0.1',
        `  Port ${sshPort}`,
        '  User tester',
        '  IdentityFile deploy_key',
        '  ProxyJump imported-box',
        'Host locked-box',
        '  HostName 10.9.9.10',
        '  IdentityFile locked_key',
        'Host *',
        '  User fallback',
      ].join('\n'),
    )
    const serverKey = utils.parseKey(sshHostKey).getPublicSSH().toString('base64')
    writeFileSync(join(sshDir, 'known_hosts'), `[127.0.0.1]:${sshPort} ssh-ed25519 ${serverKey}\n|1|hashed=|x= ssh-ed25519 ${serverKey}\n`)

    const c = await launch('device-c', { TERMTERM_SSH_DIR: sshDir })
    await c.page.getByLabel('Master password', { exact: true }).fill(MASTER)
    await c.page.getByLabel('Confirm master password').fill(MASTER)
    await c.page.getByRole('button', { name: 'Create vault' }).click()
    await c.page.getByText('No hosts yet').waitFor()
    await c.page.getByRole('button', { name: 'Import', exact: true }).click()
    const dialog = c.page.getByRole('dialog', { name: 'Import from SSH config' })
    const found = dialog.getByRole('list', { name: 'Hosts found' })
    await found.getByText('imported-box', { exact: true }).waitFor()
    assert.equal(await found.getByRole('checkbox').count(), 3)
    await assertCount(found.getByText(`tester@127.0.0.1:${sshPort} · key deploy_key`), 2)
    await found.getByText('fallback@10.9.9.10 · key locked_key').waitFor() // User from "Host *"
    assert.equal(await dialog.getByText(/ProxyJump/).count(), 0) // behind-bastion's jump host is in the config
    await dialog.getByText(/1 known_hosts entries are hashed/).waitFor()
    await shot(c.page, '10-import-preview')
    await dialog.getByRole('button', { name: 'Import 3 hosts' }).click()
    const done = c.page.getByRole('dialog', { name: 'Imported' })
    await done.getByText('3 hosts, 1 key and 1 known host key added to your vault.').waitFor()
    await done.getByText(/locked_key$/).waitFor()
    await done.getByRole('button', { name: 'Done' }).click()
    for (const label of ['imported-box', 'behind-bastion', 'locked-box']) {
      await c.page.locator('.card', { hasText: label }).waitFor()
    }
    step('Import read ~/.ssh: hosts (with Host * defaults), their key, and known_hosts; passphrase keys are listed')

    // The imported host logs in with the imported key, and its host key is already trusted.
    const before = authorizedKey
    authorizedKey = usable.public
    await c.page.locator('.card', { hasText: 'imported-box' }).click()
    await c.page.getByRole('complementary', { name: 'Host details' }).getByRole('button', { name: 'Connect', exact: true }).click()
    await c.page.locator('.pane:not([hidden]) .xterm-rows').getByText('Welcome to the test box').waitFor()
    assert.equal(await c.page.getByRole('dialog').count(), 0) // no "Trust this host?"
    assert.equal(logins.pop(), 'publickey') // (taken off: later checks count device A's and B's logins)

    // ProxyJump came across: behind-bastion goes through imported-box, logging in to each with the key.
    await c.page.getByRole('button', { name: 'Vault', exact: true }).click()
    await c.page.locator('.card', { hasText: 'behind-bastion' }).click()
    assert.equal(await c.page.getByLabel('Jump host').locator('option:checked').innerText(), 'imported-box')
    const loginsBefore = logins.length
    await c.page.getByRole('complementary', { name: 'Host details' }).getByRole('button', { name: 'Connect', exact: true }).click()
    await assertCount(c.page.getByRole('tab', { name: /behind-bastion/ }), 1)
    await c.page.locator('.pane:not([hidden]) .xterm-rows').getByText('Welcome to the test box').waitFor()
    assert.deepEqual(logins.splice(loginsBefore), ['publickey', 'publickey']) // the jump host, then the target
    assert.equal(await c.page.getByRole('dialog').count(), 0)
    authorizedKey = before

    // Importing again finds them already there.
    await c.page.getByRole('button', { name: 'Vault', exact: true }).click()
    await c.page.getByRole('button', { name: 'Import', exact: true }).click()
    await dialog.getByText(/already in your vault/).first().waitFor()
    assert.equal(await dialog.getByText(/already in your vault/).count(), 3)
    assert.equal(await dialog.getByRole('checkbox', { checked: true }).count(), 0)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await c.app.close()
    step('the imported host connected with its key and no trust prompt; one behind a jump host connected through it; importing again adds nothing')
  }

  // ---- device B: sign in, everything arrives, no trust prompt --------------------
  const b = await launch('device-b')
  await b.page.getByRole('tab', { name: 'I already have one' }).click()
  await b.page.getByLabel('Sync server').fill(syncUrl)
  await b.page.getByLabel('Username').fill('dean')
  await b.page.getByLabel('Master password').fill('wrong password')
  await b.page.getByRole('button', { name: 'Sign in' }).click()
  await b.page.getByText('Incorrect username or master password').waitFor()
  await b.page.getByLabel('Master password').fill(MASTER)
  await b.page.getByRole('button', { name: 'Sign in' }).click()
  await b.page.getByText('Test box').waitFor()
  step('second device signed in and received the host')

  await b.page.getByRole('navigation').getByRole('button', { name: 'Keychain', exact: true }).click()
  await b.page.getByText('deploy key').waitFor()
  await b.page.getByRole('navigation').getByRole('button', { name: 'Known Hosts', exact: true }).click()
  await b.page.getByText('ssh-ed25519').waitFor()
  await b.page.getByRole('navigation').getByRole('button', { name: 'Hosts', exact: true }).click()
  await b.page.locator('.card', { hasText: 'Test box' }).dblclick()
  const termB = b.page.locator('.pane:not([hidden]) .xterm-rows')
  await termB.getByText('Welcome to the test box').waitFor()
  assert.equal(await b.page.getByRole('dialog').count(), 0)
  assert.equal(logins.at(-1), 'publickey')
  assert.equal(logins.filter((l) => l === 'publickey').length, 2)
  await shot(b.page, '07-device-b-terminal')
  step('second device logged in with the synced private key and known host, no prompt')

  // ---- an edit on B reaches A ---------------------------------------------------
  await b.page.getByRole('button', { name: 'Vault', exact: true }).click()
  await b.page.locator('.card', { hasText: 'Test box' }).click()
  await b.page.getByLabel('Label').fill('Renamed on B')
  await b.page.getByRole('button', { name: 'Save changes' }).click()
  await b.page.getByRole('navigation').getByRole('button', { name: 'Sync', exact: true }).click()
  await b.page.getByText('Up to date').waitFor()
  await a.page.getByRole('button', { name: 'Vault', exact: true }).click()
  await a.page.getByRole('navigation').getByRole('button', { name: 'Sync', exact: true }).click()
  await a.page.getByRole('button', { name: 'Sync now' }).click()
  await a.page.getByRole('navigation').getByRole('button', { name: 'Hosts', exact: true }).click()
  await a.page.locator('.card', { hasText: 'Renamed on B' }).waitFor()
  step('edit on device B synced back to device A')

  // ---- turning sync off is not a dead end: sign back in to the same account ----------
  const navB = (name) => b.page.getByRole('navigation').getByRole('button', { name, exact: true })
  await b.page.getByRole('button', { name: 'Turn off sync' }).click()
  await b.page.getByRole('button', { name: 'Stop syncing this device' }).click()
  await b.page.getByRole('tab', { name: 'Sign in to existing account' }).click()
  await b.page.getByLabel('Sync server').fill(syncUrl)
  await b.page.getByLabel('Username').fill('dean')
  await b.page.getByLabel('Master password').fill('definitely wrong')
  await b.page.getByRole('button', { name: 'Sign in and sync' }).click()
  await b.page.getByText('Incorrect username or master password').waitFor()
  await b.page.getByLabel('Master password').fill(MASTER)
  await b.page.getByRole('button', { name: 'Sign in and sync' }).click()
  await b.page.getByText('Up to date').waitFor()
  await navB('Hosts').click()
  await assertCount(b.page.locator('.card'), 1)
  await b.page.locator('.card', { hasText: 'Renamed on B' }).waitFor()
  await a.page.getByRole('button', { name: 'Vault', exact: true }).click()
  await a.page.getByRole('navigation').getByRole('button', { name: 'Sync', exact: true }).click()
  await a.page.getByRole('button', { name: 'Sync now' }).click()
  await a.page.getByRole('navigation').getByRole('button', { name: 'Hosts', exact: true }).click()
  await assertCount(a.page.locator('.card'), 1)
  step('device B turned sync off and signed back in to the same account, no duplicates')

  // ---- device list and remote sign-out -----------------------------------------------
  const nav = (page, name) => page.getByRole('navigation').getByRole('button', { name, exact: true })
  await nav(a.page, 'Sync').click()
  await a.page.getByText('This device', { exact: true }).waitFor()
  await assertCount(a.page.locator('.devices li'), 2)
  await shot(a.page, '08-devices')
  await a.page.getByRole('button', { name: /^Sign out/ }).click()
  await a.page.getByRole('button', { name: 'Confirm sign out' }).click()
  await assertCount(a.page.locator('.devices li'), 1)
  await nav(b.page, 'Sync').click()
  await b.page.getByRole('button', { name: 'Sync now' }).click()
  await b.page.getByRole('button', { name: 'Sign in again' }).waitFor()
  await b.page.getByLabel('Master password').fill(MASTER)
  await b.page.getByRole('button', { name: 'Sign in again' }).click()
  await b.page.getByText('Up to date').waitFor()
  await nav(b.page, 'Hosts').click()
  step('device A signed device B out remotely; B signed back in')

  // ---- master password change on A propagates to B ---------------------------------
  await nav(a.page, 'Settings').click()
  // Row spacing: 40% by default, adjustable, and applied to sessions already open.
  const rowHeight = () =>
    a.page.evaluate(() => {
      const row = document.querySelector('.xterm-rows > div')
      return row ? parseFloat(getComputedStyle(row).height) : 0
    })
  assert.equal(await a.page.getByLabel('Line spacing').inputValue(), '1.4')
  await a.page.getByRole('tab', { name: /Test box/ }).first().click()
  const comfortable = await rowHeight()
  await a.page.getByRole('button', { name: 'Vault', exact: true }).click()
  await a.page.getByLabel('Line spacing').selectOption('1')
  await a.page.getByRole('tab', { name: /Test box/ }).first().click()
  const compact = await rowHeight()
  assert.ok(comfortable > compact * 1.25, `rows did not tighten: ${comfortable} -> ${compact}`)
  await a.page.getByRole('button', { name: 'Vault', exact: true }).click()
  await a.page.getByLabel('Line spacing').selectOption('1.4')
  step(`terminal row spacing is adjustable (${comfortable}px default, ${compact}px compact)`)
  await a.page.getByLabel('Current master password').fill('not it at all')
  await a.page.getByLabel('New master password', { exact: true }).fill(NEW_MASTER)
  await a.page.getByLabel('Confirm new master password').fill(NEW_MASTER)
  await a.page.getByRole('button', { name: 'Change master password' }).click()
  await a.page.getByText('Incorrect master password').waitFor()
  await a.page.getByLabel('Current master password').fill(MASTER)
  await a.page.getByRole('button', { name: 'Change master password' }).click()
  await a.page.getByText('Master password changed.').waitFor()
  await shot(a.page, '09-settings')
  await nav(a.page, 'Sync').click()
  await a.page.getByRole('button', { name: 'Sync now' }).click()
  await a.page.getByText('Up to date').waitFor()
  step('master password changed on device A, which stays signed in')

  await nav(b.page, 'Sync').click()
  await b.page.getByRole('button', { name: 'Sync now' }).click()
  await b.page.getByRole('button', { name: 'Sign in again' }).waitFor()
  await b.page.getByLabel('Master password').fill(MASTER)
  await b.page.getByRole('button', { name: 'Sign in again' }).click()
  await b.page.getByText('Incorrect username or master password').waitFor()
  await b.page.getByLabel('Master password').fill(NEW_MASTER)
  await b.page.getByRole('button', { name: 'Sign in again' }).click()
  await b.page.getByText('Up to date').waitFor()
  await b.page.getByRole('button', { name: 'Lock vault' }).click()
  await b.page.getByText('1 open session is still running').waitFor()
  await b.page.getByLabel('Master password').fill(MASTER)
  await b.page.getByRole('button', { name: 'Unlock' }).click()
  await b.page.getByText('Incorrect master password').waitFor()
  await b.page.getByLabel('Master password').fill(NEW_MASTER)
  await b.page.getByRole('button', { name: 'Unlock' }).click()
  await b.page.locator('.card', { hasText: 'Renamed on B' }).waitFor()
  step('device B was signed out, re-authenticated and now unlocks with the new password')

  // ---- locking keeps sessions alive ------------------------------------------------
  await b.page.getByRole('tab', { name: /Test box/ }).click()
  await b.page.keyboard.type('still here')
  await b.page.keyboard.press('Enter')
  await termB.getByText('you ran: still here').waitFor()
  step('session opened before the lock is still usable after unlocking')
  await b.app.close()

  await a.page.getByRole('button', { name: 'Lock vault' }).click()
  await a.page.getByText('Vault locked').waitFor()
  await shot(a.page, '10-locked')
  await a.page.getByLabel('Master password').fill(NEW_MASTER)
  await a.page.getByRole('button', { name: 'Unlock' }).click()
  await a.page.locator('.card', { hasText: 'Renamed on B' }).waitFor()

  // ---- identities, groups, export and import, deleting the account ------------------------
  {
    const d = await launch('device-d', { TERMTERM_TEST_FILE: join(tmp, 'backup.termterm'), TERMTERM_TEST_SAVE_DIR: join(tmp, 'logs') })
    const navD = (name) => d.page.getByRole('navigation').getByRole('button', { name, exact: true })
    await d.page.getByLabel('Master password', { exact: true }).fill(MASTER)
    await d.page.getByLabel('Confirm master password').fill(MASTER)
    await d.page.getByRole('button', { name: 'Create vault' }).click()
    await d.page.getByText('No hosts yet').waitFor()

    await navD('Keychain').click()
    await d.page.getByRole('button', { name: 'New identity' }).click()
    await d.page.getByLabel('Username').fill('tester')
    await d.page.getByLabel('Label').fill('Test login')
    await d.page.getByLabel('Password', { exact: true }).fill(SSH_PASSWORD)
    await d.page.getByRole('button', { name: 'Save identity' }).click()
    await d.page.getByText('A password is saved.').waitFor()

    await navD('Hosts').click()
    for (const [label, group] of [['Grouped box', 'Lab'], ['Second box', 'Lab'], ['Loose box', '']]) {
      await d.page.getByRole('button', { name: 'New host' }).click()
      await d.page.getByLabel('Address').fill('127.0.0.1')
      await d.page.getByLabel('Label').fill(label)
      await d.page.getByLabel('Port').fill(String(sshPort))
      await d.page.getByLabel('Group', { exact: true }).fill(group)
      await d.page.getByLabel('Login', { exact: true }).selectOption({ label: 'Test login' })
      assert.equal(await d.page.getByLabel('Username').count(), 0)
      await d.page.getByRole('button', { name: 'Save host' }).click()
      await d.page.getByRole('button', { name: 'Save changes' }).waitFor()
    }
    const lab = d.page.getByRole('region', { name: 'Lab' })
    await assertCount(lab.locator('.card'), 2)
    await assertCount(d.page.getByRole('region', { name: 'Hosts' }).locator('.card'), 1)
    await shot(d.page, '20-groups-identities')

    const loginsBefore = logins.length
    await lab.locator('.card', { hasText: 'Grouped box' }).dblclick()
    await d.page.getByRole('button', { name: 'Trust and connect' }).click()
    await d.page.locator('.pane:not([hidden]) .xterm-rows').getByText('Welcome to the test box').waitFor()
    assert.deepEqual(logins.splice(loginsBefore), ['password'])
    await d.page.getByRole('button', { name: 'Vault', exact: true }).click()

    await d.page.getByRole('button', { name: 'Rename group Lab' }).click()
    await d.page.getByLabel('Group name').fill('Workshop')
    await d.page.getByRole('button', { name: 'Rename', exact: true }).click()
    await assertCount(d.page.getByRole('region', { name: 'Workshop' }).locator('.card'), 2)
    step('an identity logged two grouped hosts in with its password; the group renamed across its hosts')

    // With the details closed, a double-click connects without opening them
    // (they would move the cards under the second click); one click opens them.
    const details = d.page.getByRole('complementary', { name: 'Host details' })
    if (await details.count()) await details.getByRole('button', { name: 'Close' }).click()
    const tabsNow = await d.page.getByRole('tab').count()
    await d.page.locator('.card', { hasText: 'Loose box' }).dblclick()
    await assertCount(d.page.getByRole('tab'), tabsNow + 1)
    await d.page.locator('.pane:not([hidden]) .xterm-rows').getByText('Welcome to the test box').waitFor()
    await d.page.getByRole('button', { name: 'Vault', exact: true }).click()
    await d.page.waitForTimeout(600)
    await assertCount(details, 0)
    // One click: the card shows as selected at once; the details slide in after the wait.
    await d.page.locator('.card', { hasText: 'Loose box' }).click()
    assert.match(await d.page.locator('.card', { hasText: 'Loose box' }).getAttribute('class'), /\bselected\b/)
    assert.equal(await details.count(), 0)
    await details.waitFor()
    assert.equal(await details.evaluate((el) => getComputedStyle(el).animationName), 'panel-open')
    await d.page.getByRole('button', { name: 'Close Loose box' }).click()
    await assertCount(d.page.getByRole('tab'), tabsNow)
    logins.splice(loginsBefore)
    step('a double-click on a host connects without opening its details; a single click opens them')

    // ---- per-host session settings, logs, broadcast, themes ----
    const saveDir = join(tmp, 'logs')
    mkdirSync(saveDir, { recursive: true })
    await navD('Snippets').click()
    await d.page.getByRole('button', { name: 'New snippet' }).click()
    await d.page.getByLabel('Label').fill('whoami')
    await d.page.getByLabel('Script').fill('whoami')
    await d.page.getByRole('button', { name: 'Save', exact: true }).click()
    await navD('Hosts').click()
    await d.page.locator('.card', { hasText: 'Second box' }).click()
    await d.page.getByRole('radio', { name: 'Red' }).click()
    await d.page.getByLabel('Startup snippet').selectOption({ label: 'whoami' })
    await d.page.getByLabel('Keep-alive').selectOption('0')
    await d.page.getByLabel('Environment variables').fill('LANG=en_GB.UTF-8\nAPP_ENV=staging')
    await d.page.getByRole('button', { name: 'Save changes' }).click()
    await d.page.locator('.card.host-red', { hasText: 'Second box' }).waitFor()
    await d.page.locator('.card', { hasText: 'Second box' }).dblclick()
    const second = d.page.locator('.pane:not([hidden]) .xterm-rows')
    await second.getByText('(env: LANG=en_GB.UTF-8 APP_ENV=staging)').waitFor()
    await second.getByText('you ran: whoami').waitFor()
    assert.equal(await d.page.locator('.tab.active .host-dot.host-red').count(), 1)
    step('a host’s colour marks its card and tab; its startup snippet ran and its environment variables reached the server')

    // Session logs: the output so far, and a recording of what follows.
    await d.page.getByRole('button', { name: 'Session log' }).click()
    await d.page.getByRole('button', { name: 'Save output so far…' }).click()
    await d.page.getByText('Output saved.').waitFor()
    await d.page.getByRole('button', { name: 'Session log' }).click()
    await d.page.getByRole('button', { name: 'Record from now on' }).click()
    await d.page.locator('.pane:not([hidden]) .xterm-helper-textarea').focus()
    await d.page.keyboard.type('echo recorded')
    await d.page.keyboard.press('Enter')
    await second.getByText('you ran: echo recorded').waitFor()
    await d.page.getByRole('button', { name: /Recording · Stop/ }).click()
    await d.page.getByText('Recording saved.').waitFor()
    const logFiles = readdirSync(saveDir)
    assert.equal(logFiles.length, 2)
    const logOf = (kind) => readFileSync(join(saveDir, logFiles.find((f) => f.includes(`-${kind}-`))), 'utf8')
    const outputLog = logOf('output')
    const recordLog = logOf('recording')
    assert.match(outputLog, /Welcome to the test box/)
    assert.match(outputLog, /you ran: whoami/)
    assert.match(recordLog, /you ran: echo recorded/)
    assert.doesNotMatch(recordLog, /Welcome/)
    assert.doesNotMatch(recordLog + outputLog, /\x1b/)
    step('a session’s output so far, and a recording of what followed, saved as plain text')

    // Broadcast: a second pane on the same tab, then type once into both.
    await d.page.keyboard.press('Alt+Shift+Equal')
    await assertCount(d.page.locator('.terminal-pane:not([hidden])'), 2)
    for (const pane of await d.page.locator('.terminal-pane:not([hidden]) .xterm-rows').all()) {
      await pane.getByText('you ran: whoami').waitFor()
    }
    await d.page.getByRole('button', { name: 'Broadcast input to all panes' }).click()
    await assertCount(d.page.locator('.pane-broadcast'), 2)
    await d.page.locator('.terminal-pane.focused .xterm-helper-textarea').focus()
    await d.page.keyboard.type('echo to both')
    await d.page.keyboard.press('Enter')
    for (const pane of await d.page.locator('.terminal-pane:not([hidden]) .xterm-rows').all()) {
      await pane.getByText('you ran: echo to both').waitFor()
    }
    await d.page.keyboard.press('Alt+Shift+KeyB')
    await assertCount(d.page.locator('.pane-broadcast'), 0)
    await d.page.keyboard.type('echo only here')
    await d.page.keyboard.press('Enter')
    await d.page.locator('.terminal-pane.focused .xterm-rows').getByText('you ran: echo only here').waitFor()
    assert.equal(await d.page.locator('.terminal-pane:not(.focused):not([hidden]) .xterm-rows').getByText('you ran: echo only here').count(), 0)
    await shot(d.page, '21-broadcast')
    step('broadcast sent one line to both panes of a tab; turned off, typing reached only the focused pane')

    // A colour theme applies to open terminals at once.
    await d.page.getByRole('button', { name: 'Vault', exact: true }).click()
    await navD('Settings').click()
    await d.page.getByLabel('Colours').selectOption({ label: 'Daylight' })
    await d.page.getByLabel('Preview').waitFor()
    await d.page.locator('.tab', { hasText: 'Second box' }).click()
    const bg = await d.page.locator('.terminal-pane:not([hidden]) .terminal-tab').first().evaluate((el) => getComputedStyle(el).backgroundColor)
    assert.equal(bg, 'rgb(251, 251, 248)')
    await shot(d.page, '22-daylight-theme')
    // Close both of Second box's panes; the Grouped box tab from earlier stays.
    for (let i = 0; i < 2; i++) await d.page.keyboard.press('Control+Shift+KeyW')
    await assertCount(d.page.locator('.terminal-pane'), 1)
    await d.page.getByRole('button', { name: 'Vault', exact: true }).click()
    logins.splice(loginsBefore)
    step('the Daylight theme applied to an open terminal straight away')

    await navD('Settings').click()
    const exportForm = d.page.getByRole('form', { name: 'Export' })
    await exportForm.getByLabel('Password for the file').fill('backup-password')
    await exportForm.getByLabel('Confirm password').fill('backup-password')
    await exportForm.getByRole('button', { name: 'Export vault…' }).click()
    await exportForm.getByText('Export saved.').waitFor()
    const exported = readFileSync(join(tmp, 'backup.termterm'), 'utf8')
    for (const secret of [SSH_PASSWORD, 'Grouped box', 'tester', 'Workshop']) {
      assert.ok(!exported.includes(secret), `export file leaks "${secret}"`)
    }

    // ---- deleting the sync account ----
    await navD('Sync').click()
    await d.page.getByLabel('Sync server').fill(syncUrl)
    await d.page.getByLabel('Username').fill('dean-d')
    await d.page.getByLabel('Master password').fill(MASTER)
    await d.page.getByRole('button', { name: 'Create account and sync' }).click()
    await d.page.getByText('Up to date').waitFor()
    await d.page.getByRole('button', { name: 'Delete sync account…' }).click()
    const del = d.page.getByRole('button', { name: 'Delete account' })
    await d.page.getByLabel('Master password').fill(MASTER)
    assert.ok(await del.isDisabled())
    await d.page.getByLabel(/Type the account name/).fill('dean-d')
    await d.page.getByLabel('Master password').fill('not it')
    await del.click()
    await d.page.getByText('Incorrect master password').waitFor()
    await d.page.getByLabel('Master password').fill(MASTER)
    await del.click()
    await d.page.getByRole('button', { name: 'Create account and sync' }).waitFor()
    const res = await fetch(`${syncUrl}/v1/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'dean-d', authKey: Buffer.alloc(32).toString('base64') }),
    })
    assert.equal(res.status, 401)
    await navD('Hosts').click()
    await assertCount(d.page.locator('.card'), 3)
    step('export file is encrypted; the sync account was deleted (password and name checked), the vault stays here')
    await d.app.close()

    const e = await launch('device-e', { TERMTERM_TEST_FILE: join(tmp, 'backup.termterm') })
    await e.page.getByLabel('Master password', { exact: true }).fill(NEW_MASTER)
    await e.page.getByLabel('Confirm master password').fill(NEW_MASTER)
    await e.page.getByRole('button', { name: 'Create vault' }).click()
    await e.page.getByText('No hosts yet').waitFor()
    await e.page.getByRole('navigation').getByRole('button', { name: 'Settings', exact: true }).click()
    const importForm = e.page.getByRole('form', { name: 'Import' })
    await importForm.getByRole('button', { name: 'Choose export file…' }).click()
    await importForm.getByText('backup.termterm').waitFor()
    await importForm.getByLabel('Password for the file').fill('wrong password')
    await importForm.getByRole('button', { name: 'Import', exact: true }).click()
    await importForm.getByText('Incorrect password for this export file').waitFor()
    await importForm.getByLabel('Password for the file').fill('backup-password')
    await importForm.getByRole('button', { name: 'Import', exact: true }).click()
    await importForm.getByText('6 items added.').waitFor()
    await e.page.getByRole('navigation').getByRole('button', { name: 'Hosts', exact: true }).click()
    await assertCount(e.page.getByRole('region', { name: 'Workshop' }).locator('.card'), 2)
    // The host key came in the file too, so there is nothing to confirm.
    await e.page.locator('.card', { hasText: 'Grouped box' }).dblclick()
    await e.page.locator('.pane:not([hidden]) .xterm-rows').getByText('Welcome to the test box').waitFor()
    assert.deepEqual(logins.splice(loginsBefore), ['password'])
    assert.equal(await e.page.getByRole('dialog').count(), 0)
    await e.app.close()
    step('another vault imported the file: hosts, group and identity arrived and logged in')
  }

  // ---- several vaults, one shown at a time ---------------------------------------------
  {
    const g = await launch('device-g')
    const page = g.page
    const navG = (name) => page.getByRole('navigation').getByRole('button', { name, exact: true })
    const vaultPick = page.getByRole('combobox', { name: 'Vault', exact: true })
    await page.getByLabel('Master password', { exact: true }).fill(MASTER)
    await page.getByLabel('Confirm master password').fill(MASTER)
    await page.getByRole('button', { name: 'Create vault' }).click()
    await page.getByText('No hosts yet').waitFor()
    assert.equal(await vaultPick.inputValue(), 'personal')

    const addHost = async (label) => {
      await page.getByRole('button', { name: 'New host' }).click()
      await page.getByLabel('Address', { exact: true }).fill('127.0.0.1')
      await page.getByLabel('Label').fill(label)
      await page.getByLabel('Username').fill('tester')
      await page.getByLabel('Port', { exact: true }).fill(String(sshPort))
      await page.getByLabel('Password', { exact: true }).fill(SSH_PASSWORD)
      await page.getByRole('button', { name: 'Save host' }).click()
      await page.getByRole('button', { name: 'Save changes' }).waitFor()
      await page.getByRole('complementary', { name: 'Host details' }).getByRole('button', { name: 'Close' }).click()
    }
    await addHost('home box')

    // A second vault, from the bar's Manage vaults.
    await page.getByRole('button', { name: 'Manage vaults' }).click()
    const vaults = page.getByRole('region', { name: 'Vaults' })
    await vaults.getByRole('button', { name: 'New vault' }).click()
    await page.getByRole('dialog', { name: 'New vault' }).getByLabel('Vault name').fill('Work')
    await page.getByRole('dialog', { name: 'New vault' }).getByRole('button', { name: 'Create vault' }).click()
    await vaults.getByText('Work', { exact: true }).waitFor()
    // Nothing open: switching needs no warning.
    await vaultPick.selectOption({ label: 'Work' })
    await navG('Hosts').click()
    await page.getByText('No hosts yet').waitFor()
    await addHost('work box')
    await assertCount(page.locator('.card'), 1)
    step('a second vault starts empty; each vault lists only its own hosts')

    // With a tab open, switching warns, then closes it.
    await page.locator('.card', { hasText: 'work box' }).dblclick()
    await page.getByRole('button', { name: 'Trust and connect' }).click()
    await page.locator('.pane:not([hidden]) .xterm-rows').getByText('Welcome to the test box').waitFor()
    await page.getByRole('button', { name: 'Vault', exact: true }).click()
    await vaultPick.selectOption({ label: 'Personal' })
    const warn = page.getByRole('dialog', { name: 'Switch to Personal?' })
    await warn.getByText('closes your 1 open tab').waitFor()
    await warn.getByText('Keep tabs open when switching vaults').waitFor()
    await shot(page, '26-switch-vault')
    await warn.getByRole('button', { name: 'Cancel' }).click()
    assert.notEqual(await vaultPick.inputValue(), 'personal')
    await assertCount(page.getByRole('tab', { name: /work box/ }), 1)
    await vaultPick.selectOption({ label: 'Personal' })
    await warn.getByRole('button', { name: 'Close and switch' }).click()
    await assertCount(page.getByRole('tab', { name: /work box/ }), 0)
    await page.locator('.card', { hasText: 'home box' }).waitFor()
    await assertCount(page.locator('.card', { hasText: 'work box' }), 0)
    step('switching vaults with a tab open warns (naming the setting), then closes it')

    // With the setting on, tabs stay open across a switch.
    await navG('Settings').click()
    await page.getByLabel('Keep tabs open when switching vaults').check()
    await navG('Hosts').click()
    await page.locator('.card', { hasText: 'home box' }).dblclick()
    await page.getByRole('button', { name: 'Trust and connect' }).click()
    await page.locator('.pane:not([hidden]) .xterm-rows').getByText('Welcome to the test box').waitFor()
    await page.getByRole('button', { name: 'Vault', exact: true }).click()
    await vaultPick.selectOption({ label: 'Work' })
    assert.equal(await page.getByRole('dialog').count(), 0)
    await page.locator('.card', { hasText: 'work box' }).waitFor()
    await assertCount(page.getByRole('tab', { name: /home box/ }), 1)
    step('with Keep tabs open on, a switch leaves tabs open')

    // The vault shown last is shown again after unlocking.
    await page.getByRole('button', { name: 'Lock vault' }).click()
    await page.getByLabel('Master password').fill(MASTER)
    await page.getByRole('button', { name: 'Unlock' }).click()
    await page.locator('.card', { hasText: 'work box' }).waitFor()
    assert.notEqual(await vaultPick.inputValue(), 'personal')
    step('after unlocking, the vault shown last is shown again')

    // A further sync server account, with its own password; the Work vault syncs through it.
    await navG('Sync').click()
    const servers = page.getByRole('region', { name: 'Servers and their vaults' })
    await servers.getByRole('button', { name: 'Add a sync server' }).click()
    const addServer = page.getByRole('dialog', { name: 'Add a sync server' })
    await addServer.getByRole('tab', { name: 'Create account' }).click()
    await addServer.getByLabel('Sync server').fill(syncUrl)
    await addServer.getByLabel('Username').fill('grace')
    await addServer.getByLabel('New password for this account').fill('team-password')
    await addServer.getByRole('button', { name: 'Create account' }).click()
    await servers.getByText('No vaults on this device sync here.').waitFor()
    await page.getByRole('button', { name: 'Manage vaults' }).click()
    await vaults.getByRole('button', { name: 'Sync Work' }).click()
    const connect = page.getByRole('dialog', { name: 'Sync Work' })
    await connect.getByText(/Every device signed in to the account/).waitFor()
    await shot(page, '27-sync-vault')
    await connect.getByRole('button', { name: 'Copy to server and sync' }).click()
    await vaults.getByText(/syncs with 127\.0\.0\.1/).waitFor()
    await navG('Sync').click()
    await servers.locator('.chip', { hasText: 'Work' }).waitFor()
    await shot(page, '28-sync-servers')
    step('a further sync server account added; the Work vault syncs through it and is listed under it')

    // Another person, with their own account on that server: grace shares the Work vault with them.
    {
      const h = await launch('device-h')
      const hp = h.page
      const navH = (name) => hp.getByRole('navigation').getByRole('button', { name, exact: true })
      await hp.getByLabel('Master password', { exact: true }).fill(MASTER)
      await hp.getByLabel('Confirm master password').fill(MASTER)
      await hp.getByRole('button', { name: 'Create vault' }).click()
      await hp.getByText('No hosts yet').waitFor()
      await navH('Sync').click()
      await hp.getByRole('button', { name: 'Add a sync server' }).click()
      const signIn = hp.getByRole('dialog', { name: 'Add a sync server' })
      await signIn.getByText(/lets this device add every vault the account holds/).waitFor()
      await signIn.getByRole('tab', { name: 'Create account' }).click()
      await signIn.getByLabel('Sync server').fill(syncUrl)
      await signIn.getByLabel('Username').fill('henry')
      await signIn.getByLabel('New password for this account').fill('henry-password')
      await signIn.getByRole('button', { name: 'Create account' }).click()
      // Its key pair is made with the account; others compare its fingerprint.
      const henryPrint = hp.getByText(/Your fingerprint here:/)
      const fingerprint = (await henryPrint.locator('.mono').textContent()).trim()

      // grace adds henry as a member, after comparing the fingerprint.
      await page.getByRole('button', { name: 'Manage vaults' }).click()
      await vaults.getByRole('button', { name: 'Members of Work' }).click()
      const members = page.getByRole('dialog', { name: 'Members of Work' })
      await members.getByLabel('Their username on this server').fill('henry')
      await members.getByRole('button', { name: 'Find' }).click()
      assert.equal((await members.getByLabel('Fingerprint').textContent()).trim(), fingerprint)
      await shot(page, '29-add-member')
      await members.getByRole('button', { name: 'It matches: add henry' }).click()
      await members.getByRole('listitem', { name: 'henry' }).waitFor()
      assert.equal(await members.getByLabel('Role of henry').inputValue(), 'member')
      await members.getByRole('button', { name: 'Done' }).click()
      await vaults.getByText(/shared, 2 members/).waitFor()
      step('grace added henry to the Work vault as a member, after the fingerprints matched')

      // henry adds it: he can connect, but not change it.
      await hp.getByRole('button', { name: 'Add vaults…' }).click()
      const remote = hp.getByRole('dialog', { name: /^Vaults of henry/ })
      await remote.getByRole('button', { name: 'Add Work' }).click()
      await remote.getByText('On this device', { exact: true }).waitFor()
      await remote.getByRole('button', { name: 'Done' }).click()
      await hp.getByRole('combobox', { name: 'Vault', exact: true }).selectOption({ label: 'Work' })
      await navH('Hosts').click()
      await hp.getByRole('note').getByText(/Only its admins can change them/).waitFor()
      await hp.locator('.card', { hasText: 'work box' }).waitFor()
      await assertCount(hp.getByRole('button', { name: 'New host' }), 0)
      await shot(hp, '30-member-view')
      await hp.locator('.card', { hasText: 'work box' }).dblclick()
      // grace trusted its host key already, in the vault: no question for henry.
      await hp.locator('.pane:not([hidden]) .xterm-rows').getByText('Welcome to the test box').waitFor()
      step('henry sees the shared hosts and their known host keys, cannot add hosts, and connects with them')

      // grace removes henry: the vault gets a new key, and henry's copy stops syncing.
      await page.getByRole('button', { name: 'Manage vaults' }).click()
      await vaults.getByRole('button', { name: 'Members of Work' }).click()
      await members.getByRole('button', { name: 'Remove henry' }).click()
      const removeDialog = page.getByRole('dialog', { name: 'Remove henry?' })
      await removeDialog.getByText(/Change the passwords and keys henry could use/).waitFor()
      await removeDialog.getByRole('button', { name: 'Remove and change the vault key' }).click()
      await assertCount(members.getByRole('listitem', { name: 'henry' }), 0)
      await members.getByRole('button', { name: 'Done' }).click()
      assert.equal(sync.db.prepare('SELECT epoch FROM vaults').get().epoch, 1)
      await hp.getByRole('button', { name: 'Vault', exact: true }).click()
      await navH('Sync').click()
      await hp.getByRole('button', { name: /^Sync henry on .* now$/ }).click()
      await hp.getByRole('button', { name: 'Manage vaults' }).click()
      await hp.getByRole('region', { name: 'Vaults' }).getByText(/no longer have access/).waitFor()
      step('removing henry gave the vault a new key; his copy says he no longer has access and stopped syncing')
      await h.app.close()
    }

    // Deleting a vault asks for its name; a synced one can go from the server too.
    await page.getByRole('button', { name: 'Manage vaults' }).click()
    await vaults.getByRole('button', { name: 'Delete Work' }).click()
    const del = page.getByRole('dialog', { name: 'Delete Work?' })
    assert.ok(await del.getByRole('button', { name: 'Delete vault' }).isDisabled())
    await del.getByLabel('Also delete it from the sync server, for every device').check()
    await del.getByLabel('Type Work to confirm').fill('Work')
    await del.getByRole('button', { name: 'Delete vault' }).click()
    await assertCount(vaults.locator('li'), 1)
    assert.equal(await vaultPick.inputValue(), 'personal')
    assert.equal(await vaults.getByRole('button', { name: 'Delete Personal' }).count(), 0)
    const files = readdirSync(g.dataDir)
    assert.ok(!files.some((f) => /^vault-.*\.json$/.test(f)), `vault files left: ${files}`)
    assert.equal(sync.db.prepare('SELECT COUNT(*) AS n FROM vaults').get().n, 0)
    step('a vault is deleted, file and all (and from its server when asked), after typing its name; the Personal vault cannot be')
    await g.app.close()
  }

  // ---- against a real OpenSSH: a certificate, a proxy, agent forwarding ------------
  // sshd trusts only a test CA; a SOCKS5 proxy beside it wants a login
  // (both from the Android SSH test's helper).
  {
    const opensshDir = join(tmp, 'openssh')
    mkdirSync(opensshDir, { recursive: true })
    const { spawn, execFileSync } = await import('node:child_process')
    const helper = spawn(process.execPath, [join(here, '../../mobile/ssh-test/openssh.cjs'), opensshDir], { stdio: ['ignore', 'ignore', 'inherit'] })
    let sshAgentProcess
    try {
      for (let i = 0; i < 200 && !existsSync(join(opensshDir, 'openssh.properties')); i++) await new Promise((r) => setTimeout(r, 100))
      const props = Object.fromEntries(readFileSync(join(opensshDir, 'openssh.properties'), 'utf8').trim().split('\n').map((l) => l.split('=')))
      const readKey = (f) => readFileSync(join(opensshDir, f), 'utf8').trim()

      const f = await launch('device-f')
      const page = f.page
      const navF = (name) => page.getByRole('navigation').getByRole('button', { name, exact: true })
      await page.getByLabel('Master password', { exact: true }).fill(MASTER)
      await page.getByLabel('Confirm master password').fill(MASTER)
      await page.getByRole('button', { name: 'Create vault' }).click()
      await page.getByText('No hosts yet').waitFor()

      // A key and its certificate.
      await navF('Keychain').click()
      await page.getByRole('button', { name: 'Import key' }).click()
      await page.getByLabel('Label').fill('CA-signed')
      await page.getByLabel('Private key').fill(readKey('ed'))
      await page.getByRole('button', { name: 'Import', exact: true }).click()
      const certSection = page.getByRole('region', { name: 'Certificate' })
      await certSection.getByLabel('Certificate').fill(readKey('rsa-cert.pub'))
      await certSection.getByRole('button', { name: 'Add certificate' }).click()
      await certSection.getByText('This certificate is for a different key.').waitFor()
      await certSection.getByLabel('Certificate').fill(readKey('ed-cert.pub'))
      await certSection.getByRole('button', { name: 'Add certificate' }).click()
      await certSection.getByText('ed-cert', { exact: true }).waitFor()
      await certSection.getByText(props.user, { exact: true }).waitFor()
      await shot(page, '23-certificate')
      step('a certificate is added to its key (and refused for another), showing its key ID and usernames')

      // A host behind a SOCKS5 proxy, with agent forwarding; the proxy password is wrong at first.
      await navF('Hosts').click()
      await page.getByRole('button', { name: 'New host' }).click()
      await page.getByLabel('Address', { exact: true }).fill('127.0.0.1')
      await page.getByLabel('Label').fill('CA box')
      await page.getByLabel('Username').fill(props.user)
      await page.getByLabel('Port', { exact: true }).fill(props.port)
      await page.getByLabel('Key', { exact: true }).selectOption({ label: 'CA-signed' })
      await page.getByLabel('Proxy', { exact: true }).selectOption('socks5')
      await page.getByLabel('Proxy address').fill('127.0.0.1')
      await page.getByLabel('Proxy port').fill(props.socksPort)
      await page.getByLabel('Proxy username').fill('proxy-user')
      await page.getByLabel('Proxy password').fill('not-it')
      await page.getByLabel('Agent forwarding').check()
      await shot(page, '24-proxy-agent')
      await page.getByRole('button', { name: 'Save host' }).click()
      await page.getByRole('button', { name: 'Save changes' }).waitFor()
      await page.getByRole('complementary', { name: 'Host details' }).getByRole('button', { name: 'Connect', exact: true }).click()
      await page.getByText(/refused the username or password/).waitFor()
      step('a wrong proxy password is reported as such')

      await page.getByRole('button', { name: 'Vault', exact: true }).click()
      await page.locator('.card', { hasText: 'CA box' }).click()
      await page.getByLabel('Proxy password').fill('proxy-pass')
      await page.getByRole('button', { name: 'Save changes' }).click()
      await page.getByRole('complementary', { name: 'Host details' }).getByRole('button', { name: 'Connect', exact: true }).click()
      await page.getByRole('button', { name: 'Trust and connect' }).click()
      const term = page.locator('.pane:not([hidden]) .xterm-rows')
      await page.waitForTimeout(800)
      await page.keyboard.type('echo in-as-$USER; ssh-add -L | grep -c cert-v01; echo agent-$((6*7))')
      await page.keyboard.press('Enter')
      await term.getByText(`in-as-${props.user}`, { exact: true }).waitFor()
      await term.getByText('agent-42', { exact: true }).waitFor()
      const rows = await term.innerText()
      assert.match(rows, /^1$/m, `the forwarded agent should list the certificate once:\n${rows}`)
      await shot(page, '25-openssh-terminal')
      step('logged in to OpenSSH with the certificate through the SOCKS5 proxy; the server sees the forwarded agent')

      // A key that stays in an SSH agent, as Bitwarden keeps it: only the
      // agent has the private key; termterm keeps the public key and the certificate.
      const agentSock = join(opensshDir, 'agent.sock')
      sshAgentProcess = spawn('ssh-agent', ['-D', '-a', agentSock], { stdio: 'ignore' })
      for (let i = 0; i < 50 && !existsSync(agentSock); i++) await new Promise((r) => setTimeout(r, 100))
      execFileSync('ssh-add', ['-q', join(opensshDir, 'rsa')], { env: { ...process.env, SSH_AUTH_SOCK: agentSock } })
      await page.getByRole('button', { name: 'Vault', exact: true }).click()
      await navF('Settings').click()
      const agentSettings = page.getByRole('form', { name: 'SSH agent' })
      await agentSettings.getByLabel('Agent location').fill(agentSock)
      await agentSettings.getByRole('button', { name: 'Save' }).click()
      await agentSettings.getByText('1 key', { exact: true }).waitFor()
      step('Settings finds the SSH agent at the location given, and how many keys it offers')

      await navF('Keychain').click()
      await page.getByRole('button', { name: 'Key from SSH agent' }).click()
      const fromAgent = page.getByRole('complementary', { name: 'Key from SSH agent' })
      await fromAgent.getByLabel('Label for rsa').fill('In the agent')
      await page.waitForTimeout(500) // the panel slides in
      await shot(page, '31-key-from-agent')
      await fromAgent.getByRole('button', { name: 'Add' }).click()
      await page.getByText(/In your SSH agent \(such as Bitwarden\)/).waitFor()
      await certSection.getByLabel('Certificate').fill(readKey('rsa-cert.pub'))
      await certSection.getByRole('button', { name: 'Add certificate' }).click()
      await certSection.getByText('rsa-cert', { exact: true }).waitFor()
      step('a key from the agent is added with only its public key, and given its certificate')

      await navF('Hosts').click()
      await page.locator('.card', { hasText: 'CA box' }).click()
      await page.getByLabel('Key', { exact: true }).selectOption({ label: 'In the agent' })
      await page.getByRole('button', { name: 'Save changes' }).click()
      await page.getByRole('complementary', { name: 'Host details' }).getByRole('button', { name: 'Connect', exact: true }).click()
      await page.waitForTimeout(800)
      await page.keyboard.type('echo via-agent-$((6*7))')
      await page.keyboard.press('Enter')
      await page.locator('.pane:not([hidden]) .xterm-rows').getByText('via-agent-42', { exact: true }).waitFor()
      step('logged in to OpenSSH with the agent key and its certificate, the agent signing (as Bitwarden would)')

      // The agent is stopped (Bitwarden closed or locked): a clear error, before any login.
      sshAgentProcess.kill()
      await page.getByRole('button', { name: 'Vault', exact: true }).click()
      await page.locator('.card', { hasText: 'CA box' }).click()
      await page.getByRole('complementary', { name: 'Host details' }).getByRole('button', { name: 'Connect', exact: true }).click()
      await page.getByText(/no SSH agent answered\. Open Bitwarden, unlock it/).waitFor()
      step('with the agent gone, connecting says to open and unlock Bitwarden')
      await f.app.close()
    } finally {
      helper.kill()
      sshAgentProcess?.kill()
    }
  }

  // ---- a changed host key is refused --------------------------------------------
  sshServer.close()
  const impostor = new Server({ hostKeys: [hostKey()] }, (c) => {
    c.on('authentication', (ctx) => { logins.push('impostor'); ctx.reject() }).on('error', () => {})
  })
  await new Promise((r) => impostor.listen(sshPort, '127.0.0.1', r))
  await a.page.locator('.card', { hasText: 'Renamed on B' }).dblclick()
  await a.page.getByRole('dialog', { name: 'Host key has changed' }).waitFor()
  await shot(a.page, '11-host-key-changed')
  await a.page.getByRole('button', { name: 'Disconnect' }).click()
  await a.page.getByText('Disconnected: Host key mismatch').waitFor()
  assert.ok(!logins.includes('impostor'), 'credentials were offered to an untrusted host')
  step('changed host key refused before any credentials were sent')

  // ---- open unlocked from the OS credential store; a lock forgets it ---------------
  await a.page.getByRole('button', { name: 'Vault', exact: true }).click()
  await nav(a.page, 'Settings').click()
  await a.page.getByLabel('Open unlocked on this device').check()
  // Wait for the key to reach the credential store before quitting.
  for (let i = 0; i < 100 && !existsSync(join(a.dataDir, 'device-key.bin')); i++) {
    await new Promise((r) => setTimeout(r, 100))
  }
  await a.app.close()
  const keyFile = readFileSync(join(a.dataDir, 'device-key.bin'))
  assert.ok(keyFile.length > 0)

  const a2 = await launch('device-a')
  await a2.page.locator('.card', { hasText: 'Renamed on B' }).waitFor()
  assert.equal(await a2.page.getByText('Vault locked').count(), 0)
  step('relaunch opened the vault from the OS credential store, no password asked')
  await a2.page.getByRole('button', { name: 'Lock vault' }).click()
  await a2.page.getByText('Vault locked').waitFor()
  await a2.app.close()
  assert.ok(!existsSync(join(a.dataDir, 'device-key.bin')), 'lock left the device key behind')

  const a3 = await launch('device-a')
  await a3.page.getByText('Vault locked').waitFor()
  await a3.page.getByLabel('Master password').fill(NEW_MASTER)
  await a3.page.getByRole('button', { name: 'Unlock' }).click()
  await a3.page.locator('.card', { hasText: 'Renamed on B' }).waitFor()
  await a3.app.close()
  assert.ok(existsSync(join(a.dataDir, 'device-key.bin')), 'unlock did not re-store the device key')
  step('locking forgot the stored key: the next launch needed the master password')

  // ---- version display and the updater -------------------------------------------------
  const appVersion = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')).version
  // (Device A opens unlocked from here on: the stored key was restored above.)
  // On Linux the updater replaces the AppImage it runs from, so give it one.
  const fakeAppImage = join(tmp, 'termterm-current.AppImage')
  writeFileSync(fakeAppImage, 'current version')
  const updateEnv = { TERMTERM_UPDATE_FEED: feedUrl, TERMTERM_RELEASES_API: `${feedUrl}/releases`, APPIMAGE: fakeAppImage }
  const u = await launch('device-a', updateEnv)
  await u.page.getByText(`v${appVersion}`, { exact: true }).waitFor()
  await nav(u.page, 'Settings').click()
  await u.page.getByText(`${appVersion} (development build)`).waitFor()
  assert.equal(
    await u.page.getByRole('link', { name: 'Release notes' }).getAttribute('href'),
    `https://github.com/deanbirnie/termterm/releases/tag/v${appVersion}`,
  )
  // The check runs by itself shortly after launch; the card lists every version since this one.
  const card = u.page.getByRole('dialog', { name: 'New update: version 9.9.9' })
  await card.waitFor({ timeout: 20_000 })
  await card.getByText('Panes can be swapped', { exact: true }).waitFor()
  await card.getByText('Faster sync', { exact: true }).waitFor()
  await card.getByRole('heading', { name: '9.8.0' }).waitFor()
  assert.equal(await card.getByText('Not released yet').count(), 0)
  await u.page.getByText('Version 9.9.9 is available.').waitFor()
  await shot(u.page, '12-update-available')
  await card.getByRole('button', { name: 'Update', exact: true }).click()
  await u.page.getByText('Version 9.9.9 is downloaded.').waitFor()
  await u.page.getByRole('banner').getByRole('button', { name: 'Restart to update' }).waitFor()
  assert.equal(await card.count(), 0)
  await u.app.close()
  step('after launch a New update card listed the changes since this version; Update downloaded it, ready to restart')

  const later = await launch('device-a', updateEnv)
  const again = later.page.getByRole('dialog', { name: 'New update: version 9.9.9' })
  await again.waitFor({ timeout: 20_000 })
  await again.getByRole('button', { name: 'Not now' }).click()
  assert.equal(await again.count(), 0)
  await later.page.getByRole('banner').getByRole('button', { name: 'Update to 9.9.9' }).waitFor()
  await later.app.close()
  const after = await launch('device-a', updateEnv)
  await after.page.getByRole('banner').getByRole('button', { name: 'Update to 9.9.9' }).waitFor({ timeout: 20_000 })
  assert.equal(await after.page.getByRole('dialog', { name: /New update/ }).count(), 0)
  await after.app.close()
  step('Not now hides the card for that version; the title bar still offers it')

  const noFeed = await launch('device-a')
  await nav(noFeed.page, 'Settings').click()
  await noFeed.page.getByText('Updates are only available in installed builds.').waitFor()
  assert.equal(await noFeed.page.getByRole('button', { name: 'Check for updates' }).count(), 0)
  await noFeed.app.close()
  step('a build run from source reports that it cannot update itself')

  // ---- Windows Hello: a choice of Hello or master password on the lock screen ------
  // (A stand-in for Windows Hello; the real one needs a Windows machine with it set up.)
  const fakeHello = { TERMTERM_FAKE_HELLO: '1' }
  const h = await launch('device-a', fakeHello)
  // Hello replaces "open unlocked": the silently usable key is gone, so this launch asks.
  await h.page.getByText('Vault locked').waitFor()
  assert.ok(!existsSync(join(a.dataDir, 'device-key.bin')), 'a silent key survived switching to Hello')
  await h.page.getByLabel('Master password').fill(NEW_MASTER)
  await h.page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await h.page.locator('.card', { hasText: 'Renamed on B' }).waitFor()
  for (let i = 0; i < 100 && !existsSync(join(a.dataDir, 'hello-key.json')); i++) {
    await new Promise((r) => setTimeout(r, 100))
  }
  assert.ok(existsSync(join(a.dataDir, 'hello-key.json')), 'Windows Hello was not set up after unlocking')
  await nav(h.page, 'Settings').click()
  await h.page.getByText('Unlock with Windows Hello', { exact: true }).waitFor()

  await h.page.getByRole('button', { name: 'Lock vault' }).click()
  await h.page.getByText('Choose how to unlock.').waitFor()
  await assertCount(h.page.getByLabel('Master password'), 0) // nothing happens until the user picks
  await shot(h.page, '13-unlock-choice')
  await h.page.getByRole('button', { name: 'Unlock with Windows Hello' }).click()
  await h.page.getByRole('button', { name: 'Lock vault' }).waitFor()
  step('lock screen offers Windows Hello or the master password; Hello unlocked')

  await h.page.getByRole('button', { name: 'Lock vault' }).click()
  await h.page.getByRole('button', { name: 'Use master password' }).click()
  await h.page.getByLabel('Master password').fill(NEW_MASTER)
  await h.page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await h.page.getByRole('button', { name: 'Lock vault' }).waitFor()
  step('choosing the master password unlocks with it')

  await h.page.getByRole('button', { name: 'Lock vault' }).click()
  writeFileSync(join(a.dataDir, 'fake-hello-cancel'), '')
  await h.page.getByRole('button', { name: 'Unlock with Windows Hello' }).click()
  await h.page.getByRole('button', { name: 'Unlock with Windows Hello' }).waitFor()
  assert.equal(await h.page.getByText('Vault locked').count(), 1)
  assert.equal(await h.page.locator('.error').count(), 0) // a cancel is not an error
  await h.page.getByRole('button', { name: 'Use master password' }).click()
  await h.page.getByRole('button', { name: 'Use Windows Hello instead' }).click()
  await h.page.getByRole('button', { name: 'Lock vault' }).waitFor()
  step('a cancelled Hello prompt leaves both choices; Hello is offered from the password form too')

  // After two weeks without the master password, the lock screen asks for it first.
  await nav(h.page, 'Settings').click()
  await h.page.getByText('does not replace your master password').waitFor()
  await h.page.evaluate(() =>
    localStorage.setItem('termterm.lastPasswordUse', String(Date.now() - 15 * 24 * 60 * 60 * 1000)),
  )
  await h.page.getByRole('button', { name: 'Lock vault' }).click()
  await h.page.getByText('for over 14 days').waitFor()
  await shot(h.page, '14-password-reminder')
  await h.page.getByLabel('Master password').fill(NEW_MASTER)
  await h.page.getByRole('button', { name: 'Unlock', exact: true }).click()
  await h.page.getByRole('button', { name: 'Lock vault' }).click()
  await h.page.getByText('Choose how to unlock.').waitFor() // using it reset the reminder
  await h.page.getByRole('button', { name: 'Unlock with Windows Hello' }).click()
  await h.page.getByRole('button', { name: 'Lock vault' }).waitFor()
  await h.app.close()
  step('Settings warns that Hello does not replace the password; a 14-day reminder asks for it')

  impostor.close()
  console.log('\nE2E smoke test passed')
} finally {
  sync.server.close()
  feed.close()
  sshServer.close()
  rmSync(tmp, { recursive: true, force: true })
  rmSync(sftpRoot, { recursive: true, force: true })
}
process.exit(0)
