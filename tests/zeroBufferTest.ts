import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const distDir = join(dirname(fileURLToPath(import.meta.url)), '../dist')

/**
 * Asserts that none of the built ESM bundles in dist/ contain references
 * to Node.js's global Buffer (e.g. Buffer.from, Buffer.alloc, new Buffer),
 * ensuring 100% compatibility with browsers, Cloudflare Workers, and Chrome extensions.
 */
export async function zeroBufferTests(): Promise<void> {
  console.log('Testing zero-Buffer runtime guarantee...\n')

  const files = await readdir(distDir)
  const esmFiles = files.filter((f) => f.endsWith('.mjs'))

  if (esmFiles.length === 0) {
    throw new Error('No .mjs bundles found in dist/ to test for zero-Buffer guarantee')
  }

  // Matches standalone references to global Buffer methods/constructors
  // Negative lookbehind ensures ByteBuffer and HexBuffer are not flagged
  const globalBufferPattern = /(?<![A-Za-z0-9_$])Buffer\s*(?:\.(?:from|alloc|concat|isBuffer|of)\b|\()/g

  let passed = 0
  for (const file of esmFiles) {
    const content = await readFile(join(distDir, file), 'utf8')
    const matches = content.match(globalBufferPattern)
    if (matches && matches.length > 0) {
      console.log(`❌ ${file} contains ${matches.length} reference(s) to global Buffer: ${matches.join(', ')}`)
      throw new Error(`Zero-Buffer violation in ${file}`)
    }
    console.log(`✅ ${file} has zero references to global Buffer`)
    passed++
  }

  console.log(`\nZero-Buffer tests: ${passed}/${esmFiles.length} passed\n`)
}
