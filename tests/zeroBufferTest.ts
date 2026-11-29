import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const distDir = join(dirname(fileURLToPath(import.meta.url)), '../dist')

async function collectMjsFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const out: string[] = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await collectMjsFiles(full)))
    } else if (entry.name.endsWith('.mjs')) {
      out.push(full)
    }
  }
  return out
}

/**
 * Asserts that none of the built ESM bundles or chunks in dist/ contain references
 * to Node.js's global Buffer (e.g. Buffer.from, Buffer.alloc, new Buffer),
 * ensuring 100% compatibility with browsers, Cloudflare Workers, and Chrome extensions.
 */
export async function zeroBufferTests(): Promise<void> {
  console.log('Testing zero-Buffer runtime guarantee...\n')

  const esmFiles = await collectMjsFiles(distDir)

  if (esmFiles.length === 0) {
    throw new Error('No .mjs bundles found in dist/ to test for zero-Buffer guarantee')
  }

  // Matches standalone references to global Buffer methods/constructors
  // Negative lookbehind ensures ByteBuffer and HexBuffer are not flagged
  const globalBufferPattern =
    /(?<![A-Za-z0-9_$])Buffer\s*(?:\.(?:from|alloc|concat|isBuffer|of)\b|\()/g

  let passed = 0
  for (const fullPath of esmFiles) {
    const relName = fullPath.slice(distDir.length + 1)
    const content = await readFile(fullPath, 'utf8')
    const matches = content.match(globalBufferPattern)
    if (matches && matches.length > 0) {
      console.log(
        `❌ ${relName} contains ${matches.length} reference(s) to global Buffer: ${matches.join(', ')}`
      )
      throw new Error(`Zero-Buffer violation in ${relName}`)
    }
    console.log(`✅ ${relName} has zero references to global Buffer`)
    passed++
  }

  console.log(`\nZero-Buffer tests: ${passed}/${esmFiles.length} passed\n`)
}
