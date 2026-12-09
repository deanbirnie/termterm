// Checks that termterm finds this computer's SSH agent where Bitwarden's
// would be, lists its keys and gets a signature from it. On Windows that is
// the OpenSSH agent pipe, which Bitwarden takes over once the Windows
// OpenSSH Authentication Agent service is off; here the Windows service
// itself stands in for Bitwarden (it speaks the same protocol on the same
// pipe). Expects one ed25519 key loaded into the agent (ssh-add).
//
//   node --experimental-strip-types apps/desktop/scripts/check-ssh-agent.mjs
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { agentHolding, agentStatus } from '../src/main/ssh-agent.ts'

const { utils } = createRequire(import.meta.url)('ssh2')
const status = await agentStatus()
console.log(JSON.stringify(status, null, 2))
const found = status.agents.find((a) => !a.error && a.keys.length)
assert.ok(found, 'an SSH agent with a key was found')
const [key] = found.keys
const agent = await agentHolding(key.publicKey, 'check')
const parsed = utils.parseKey(key.publicKey)
const data = Buffer.from('termterm agent check')
const signature = await new Promise((resolve, reject) => agent.sign(parsed, data, {}, (err, sig) => (err ? reject(err) : resolve(sig))))
assert.ok(parsed.verify(data, signature), 'the signature verifies with the public key')
console.log(`ok   ${found.path} signed with ${key.keyType}`)
