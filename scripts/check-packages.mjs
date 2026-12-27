// Exercise the published files without access to workspace symlinks or npm.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saigai-install-'))
const cwd = path.join(dir, 'consumer')
const npm = process.env.npm_execpath
function run(args) {
  return execFileSync(process.execPath, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
}
try {
  fs.mkdirSync(cwd)
  fs.writeFileSync(path.join(cwd, 'package.json'), '{"name":"offline-test","private":true,"type":"module"}')
  const archives = ['bot-core', 'bot-daemon'].map(name => {
    const folder = path.join(root, 'packages', name)
    const filename = run([npm, 'pack', folder, '--silent', '--offline', '--ignore-scripts']).trim()
    return path.join(cwd, filename)
  })
  run([npm, 'install', '--offline', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', ...archives])
  const installed = path.join(cwd, 'node_modules', 'kuoluosaigai-bot-daemon')
  assert(!fs.lstatSync(installed).isSymbolicLink())
  fs.writeFileSync(path.join(cwd, 'config.mjs'), `export default {
    name:'test', serverUrl:'ws://127.0.0.1:9999',
    provider:{apiKey:'offline-test', model:'stub', baseUrl:'https://example.invalid/v1'},
    sharedBudget:{input:2,output:8,dailyLimit:1},
    bots:[{id:'nova', name:'Nova', room:'nebula', persona:'向导',
      generation:{protocol:'responses', stream:true, maxTokens:128, advancedModel:'reasoner', knowledge:'local references'},
      budget:{requests:3, limit:0.02, dailyLimit:0.03, input:2, output:8, autoResume:true}}]
  }`)
  const result = run([path.join(installed, 'bin/saigai-bot.js'), 'validate', path.join(cwd, 'config.mjs')])
  assert.match(result, /配置合法/)
  run(['--input-type=module', '-e', `
    import './node_modules/kuoluosaigai-bot-daemon/rpc.js'
    import './node_modules/kuoluosaigai-bot-daemon/usage.js'
    import './node_modules/kuoluosaigai-bot-daemon/host.js'
  `])
  console.log('Offline package install, budget validation, daemon, RPC and usage imports passed')
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
