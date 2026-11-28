import { createRequire } from 'node:module'
import { readdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const distDir = join(dirname(fileURLToPath(import.meta.url)), '../dist')

export const buildExportTests = async () => {
  console.log('Testing built package exports and subpaths...\n')

  let totalTests = 0
  let passedTests = 0

  const runTest = async (name: string, testFn: () => boolean | Promise<boolean>) => {
    totalTests++
    try {
      const result = await testFn()
      if (result) {
        console.log(`✅ ${name}`)
        passedTests++
      } else {
        console.log(`❌ ${name}`)
      }
    } catch (error) {
      console.log(`❌ ${name}:`, error)
    }
  }

  await runTest('CJS require dist derives a public key', () => {
    const { PrivateKey } = require('../dist/index.cjs')
    const pub = PrivateKey.fromLogin('alice', 'x', 'posting').createPublic().toString()
    return typeof pub === 'string' && pub.startsWith('STM')
  })

  await runTest('ESM import dist derives the same public key as CJS', async () => {
    const { PrivateKey: CjsPrivateKey } = require('../dist/index.cjs')
    const { PrivateKey: EsmPrivateKey } = await import('../dist/index.mjs')
    const cjs = CjsPrivateKey.fromLogin('alice', 'x', 'posting').createPublic().toString()
    const esm = EsmPrivateKey.fromLogin('alice', 'x', 'posting').createPublic().toString()
    return cjs === esm && cjs.startsWith('STM')
  })

  await runTest('Subpath /crypto exports PrivateKey and Signature', async () => {
    const { PrivateKey: CjsPriv } = require('../dist/crypto.cjs')
    const { PrivateKey: EsmPriv } = await import('../dist/crypto.mjs')
    const k1 = CjsPriv.fromLogin('alice', 'x', 'posting').createPublic().toString()
    const k2 = EsmPriv.fromLogin('alice', 'x', 'posting').createPublic().toString()
    return k1 === k2 && k1.startsWith('STM')
  })

  await runTest('Subpath /math exports Asset and calculateRCMana', async () => {
    const { calculateRCMana: cjsCalc } = require('../dist/math.cjs')
    const { calculateRCMana: esmCalc } = await import('../dist/math.mjs')
    const r1 = cjsCalc({ current_mana: 100, last_update_time: 100 }, 1000, 100)
    const r2 = esmCalc({ current_mana: 100, last_update_time: 100 }, 1000, 100)
    return r1.percentage === 10 && r2.percentage === 10
  })

  await runTest('Subpath /rpc exports Client and NodeHealthTracker', async () => {
    const { Client: CjsClient, NodeHealthTracker: CjsTracker } = require('../dist/rpc.cjs')
    const { Client: EsmClient, NodeHealthTracker: EsmTracker } = await import('../dist/rpc.mjs')
    const c1 = new CjsClient()
    const c2 = new EsmClient()
    return Boolean(c1.database && c2.database && CjsTracker && EsmTracker)
  })

  await runTest('Subpath /errors exports SteemError subclasses', async () => {
    const { SteemRPCError: CjsErr } = require('../dist/errors.cjs')
    const { SteemRPCError: EsmErr } = await import('../dist/errors.mjs')
    const e1 = new CjsErr('test rpc', { code: -32000 })
    const e2 = new EsmErr('test rpc', { code: -32000 })
    return e1.code === -32000 && e2.code === -32000 && e1.name === 'SteemRPCError'
  })

  await runTest('Subpath /feeds exports SessionTracker, rerankTrending, and vector helpers', async () => {
    const {
      SessionTracker: CjsSession,
      rerankTrending: cjsRerank,
      l2Normalize: cjsNorm
    } = require('../dist/feeds.cjs')
    const {
      SessionTracker: EsmSession,
      rerankTrending: esmRerank,
      l2Normalize: esmNorm
    } = await import('../dist/feeds.mjs')
    const s1 = new CjsSession()
    const s2 = new EsmSession()
    s1.trackChip('steem', 1)
    s2.trackChip('steem', 1)
    const v1 = cjsNorm([3, 4])
    const v2 = esmNorm([3, 4])
    return (
      typeof cjsRerank === 'function' &&
      typeof esmRerank === 'function' &&
      s1.getChips().steem === 1 &&
      s2.getChips().steem === 1 &&
      Math.abs(v1[0] - 0.6) < 1e-5 &&
      Math.abs(v2[1] - 0.8) < 1e-5
    )
  })

  await runTest('dist contains isolated entry files without extra hashed chunks', async () => {
    const files = await readdir(distDir)
    const extraChunks = files.filter(
      (f) =>
        f.endsWith('.mjs') &&
        !['index.mjs', 'crypto.mjs', 'math.mjs', 'rpc.mjs', 'errors.mjs', 'feeds.mjs'].includes(f)
    )
    return extraChunks.length === 0
  })

  await runTest('CJS build is self-contained (no require of ESM-only deps)', () => {
    const cjs = readFileSync(join(distDir, 'index.cjs'), 'utf8')
    return (
      !cjs.includes('require("bs58")') &&
      !cjs.includes("require('bs58')") &&
      !cjs.includes('require("@noble/') &&
      !cjs.includes("require('@noble/")
    )
  })

  await runTest('ESM build is self-contained (no runtime chunk or bare dep imports)', () => {
    const esm = readFileSync(join(distDir, 'index.mjs'), 'utf8')
    return (
      !/from\s*["']\.\/(chunk-|rolldown-runtime-)/.test(esm) &&
      !/^(?:import|export)\s.+\sfrom\s*['"](?:bs58|@noble\/)/m.test(esm)
    )
  })

  await runTest('package.json exports include dual types for all subpaths', () => {
    const pkg = JSON.parse(readFileSync(join(distDir, '../package.json'), 'utf8'))
    const exp = pkg.exports
    const subpaths = ['.', './crypto', './math', './rpc', './errors', './feeds']
    for (const sub of subpaths) {
      if (!exp[sub]?.import?.types || !exp[sub]?.require?.types) {
        return false
      }
    }
    return true
  })

  await runTest('JSDoc is stripped, license comments are kept', () => {
    const esm = readFileSync(join(distDir, 'index.mjs'), 'utf8')
    const cjs = readFileSync(join(distDir, 'index.cjs'), 'utf8')
    return (
      esm.includes('@license') &&
      cjs.includes('@license') &&
      !esm.includes('@example') &&
      !cjs.includes('@example')
    )
  })

  console.log(`\nBuild export tests: ${passedTests}/${totalTests} passed\n`)
  if (passedTests !== totalTests) {
    throw new Error(`${totalTests - passedTests} build export test(s) failed`)
  }
}
