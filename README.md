# @substeem/steem-sdk

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-blue.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-green.svg)](https://nodejs.org/)

Lightweight and complete modern TypeScript SDK for the **Steem** blockchain, maintained by [Substeem](https://substeem.org) ([@substeem.app](https://steemit.com/@substeem.app)).
Zero runtime dependencies, ~54 KB gzipped (with tree-shakable subpaths down to 0.4 KB). Works in Node.js, modern browsers, Chrome Manifest V3 extensions, workers, and serverless runtimes.

- **Zero Runtime Dependencies**: Noble cryptography (`@noble/curves`, `@noble/hashes`, `@noble/ciphers`) is compiled and inlined.
- **Native Fetch Transport**: No `axios` overhead or Node polyfills required. Built-in `AbortSignal.timeout` support.
- **Steem Native**: Configured with Steem Chain ID (`0000...`), `STM` address prefix, and live Steem RPC nodes.
- **Synchronous & Asynchronous Broadcast**: Native support for `condenser_api.broadcast_transaction_synchronous`.
- **Steem Keychain Ready**: Drop-in compatible with `steem-keychain-extension`.
- **Chain Math & Helpers**: Full calculations for STEEM Power (`vestsToSP`), mana, voting value, APR, reputation, and social operations.

---

## Installation

```bash
npm install @substeem/steem-sdk
```

---

## Quick Start

### 1. Simple RPC Call
```typescript
import { call } from '@substeem/steem-sdk'

const props = await call('condenser_api.get_dynamic_global_properties')
console.log('Head block:', props.head_block_number)
```

### 2. Create, Sign & Broadcast a Transaction
```typescript
import { Transaction, PrivateKey } from '@substeem/steem-sdk'

const tx = new Transaction()

// Compatible with both Keychain array syntax:
await tx.create([
  [
    'vote',
    {
      voter: 'substeem.app',
      author: 'steemit',
      permlink: 'firstpost',
      weight: 10000
    }
  ]
])

// Or fluent addOperation syntax:
// await tx.addOperation('vote', { ... })

// Sign transaction
const key = PrivateKey.from('5J...')
tx.sign(key)

// Broadcast synchronously to Steem
const result = await tx.broadcast()
console.log('Transaction confirmed! ID:', result.tx_id, 'Block:', result.block_num)
```

### 3. Steem Power and Mana Utilities
```typescript
import { utils } from '@substeem/steem-sdk'

// Convert VESTS to STEEM Power
const sp = await utils.vestsToSP(1_000_000)
console.log('SP:', sp)

// Calculate Voting Mana
const mana = await utils.getVotingMana('substeem.app')
console.log('Voting Power %:', mana.percentage)
```

### 4. Message Signing & Authority Management
```typescript
import { utils, authority, PrivateKey } from '@substeem/steem-sdk'

// Sign & verify messages (Steem Keychain requestSignBuffer compatible)
const priv = PrivateKey.from('5J...')
const msg = 'Login at ' + Date.now()
const sig = utils.signMessage(msg, priv)
const isValid = await utils.verifyMessage(msg, sig, 'substeem.app', 'posting')

// Build comment_options with automatic alphabetical beneficiary sorting
const [, commentOp] = utils.commentOptions('author', 'permlink', {
  beneficiaries: [
    { account: 'substeem.app', weight: 1000 },
    { account: 'alice', weight: 500 }
  ]
})

// Grant posting authority with automatic consensus sorting
// const [, grantOp] = authority.grantAccountAuthority(accountObj, 'posting', 'substeem.app')
```

### 5. High-Level Client & Instance-Scoped RPC
```typescript
import { Client } from '@substeem/steem-sdk'

// Isolated node pool and timeout settings without mutating global config
const client = new Client(['https://api.steemit.com'], {
  timeout: 5000,
  retry: 3
})

// Database API queries
const accounts = await client.database.getAccounts(['steemit'])
const props = await client.database.getDynamicGlobalProperties()

// Sign and broadcast operations
// await client.broadcast.sendOperations([op], key)
```

### 6. Real-time Block & Filtered Operation Streaming
```typescript
import { streamBlocks, streamOperations, type TransferOperation } from '@substeem/steem-sdk'

// Stream irreversible blocks
for await (const block of streamBlocks()) {
  console.log('Block:', block.block_num, 'Transactions:', block.transactions.length)
}

// Type-safe filtered operation stream
for await (const { block, trx_id, op } of streamOperations<['transfer', TransferOperation]>('transfer')) {
  console.log(`Transfer: ${op[1].from} -> ${op[1].to} (${op[1].amount}) in block ${block}`)
}
```

### 7. Client-Side Feed Reranking, Cold-Start & Signal Hydration (`@substeem/steem-sdk/feeds`)
```typescript
import { Client } from '@substeem/steem-sdk'
import {
  SessionTracker,
  rerankTrending,
  buildColdStartFeed,
  hydrateUserSignals
} from '@substeem/steem-sdk/feeds'

// 1. Track anonymous session micro-signals in localStorage (SSR-safe)
const session = new SessionTracker({ storageKey: 'substeem_anon_v1' })
session.trackDwell('@alice/macro-lens-guide', 42, { author: 'alice', tags: ['photography'] })

// 2. Rerank raw Steem RPC posts locally (log-SP compression + replies + gravity decay)
const client = new Client()
const rawPosts = await client.call('bridge.get_ranked_posts', { sort: 'trending', limit: 20 })
const betterTrending = rerankTrending(rawPosts, { gravity: 1.6, replyWeight: 2.5 })
const coldStartFeed = buildColdStartFeed(rawPosts, { firstPageSize: 10, session })

// 3. Hydrate on-chain behavioral profile (history + following + account) on login
const onChainSignals = await client.feeds.hydrateUserSignals('alice', { limit: 150 })
const anonPayload = session.exportAndClear()
```

### 8. Bridge API, Core Op Builders & Browser Keychain Signer
```typescript
import { Client, ops } from '@substeem/steem-sdk'
import { KeychainSigner } from '@substeem/steem-sdk/wallet'

const client = new Client()
const posts = await client.bridge.getRankedPosts({ sort: 'trending', limit: 10 })

const signer = new KeychainSigner('alice')
await signer.broadcast([ops.vote('alice', posts[0].author, posts[0].permlink, 100)])
```

---

## Building

```bash
npm install
npm run build
```

Build outputs dual ESM (`dist/index.mjs`) and CommonJS (`dist/index.cjs`) along with full TypeScript declarations (`dist/index.d.mts`, `dist/index.d.cts`).

---

## License

MIT
