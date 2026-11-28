import { defineConfig } from 'tsdown'

/**
 * Rolldown extracts its ESM runtime helper (`__exportAll`) into a hashed
 * sibling chunk. Serverless bundlers, CDNs, and a single-file `import` then
 * miss that chunk. Inline leftover ESM chunks into the entry.
 */
function inlineEsmChunks() {
  return {
    name: 'inline-esm-chunks',
    generateBundle(
      _options: unknown,
      bundle: Record<string, { type: string; isEntry?: boolean; code?: string }>
    ) {
      const esmChunks = Object.entries(bundle).filter(
        ([name, item]) => item.type === 'chunk' && name.endsWith('.mjs')
      )
      const entry = esmChunks.find(([, item]) => item.isEntry)
      if (!entry) return
      const [entryName, entryChunk] = entry
      if (typeof entryChunk.code !== 'string') return
      let code: string = entryChunk.code

      for (const [name, item] of esmChunks) {
        if (name === entryName || item.isEntry || !item.code) continue
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const importRe = new RegExp(
          `import\\s*\\{[^}]*\\}\\s*from\\s*["']\\./${escaped}["']\\s*;\\n?`
        )
        const next = code.replace(
          importRe,
          item.code.replace(/export\s*\{[^}]+\}\s*;?\s*$/, '')
        )
        if (next === code) continue
        code = next
        delete bundle[name]
      }
      entryChunk.code = code
    }
  }
}

function createConfig(entry: string, clean: boolean) {
  return {
    entry,
    format: ['esm', 'cjs'] as ('esm' | 'cjs')[],
    platform: 'neutral' as const,
    fixedExtension: true,
    clean,
    plugins: [inlineEsmChunks()],
    outputOptions: {
      comments: {
        legal: true,
        annotation: true,
        jsdoc: false
      }
    },
    deps: {
      alwaysBundle: ['@noble/ciphers', '@noble/curves', '@noble/hashes'],
      onlyBundle: false as const
    }
  }
}

export default defineConfig([
  createConfig('src/index.ts', true),
  createConfig('src/crypto.ts', false),
  createConfig('src/math.ts', false),
  createConfig('src/rpc.ts', false),
  createConfig('src/errors.ts', false),
  createConfig('src/feeds.ts', false)
])
