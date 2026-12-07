import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    crypto: 'src/crypto.ts',
    math: 'src/math.ts',
    rpc: 'src/rpc.ts',
    errors: 'src/errors.ts',
    feeds: 'src/feeds.ts',
    forge: 'src/forge.ts',
    rc: 'src/rc.ts',
    wallet: 'src/wallet.ts'
  },
  format: ['esm', 'cjs'],
  dts: true,
  platform: 'neutral',
  fixedExtension: true,
  clean: true,
  outputOptions: {
    comments: {
      legal: true,
      annotation: true,
      jsdoc: false
    }
  },
  deps: {
    alwaysBundle: ['@noble/ciphers', '@noble/curves', '@noble/hashes'],
    onlyBundle: false
  }
})
