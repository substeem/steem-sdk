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

### 9. Live Resource Credits (RC) Capacity (`@substeem/steem-sdk/rc`)
```typescript
import {
  estimateCustomJsonCapacity,
  estimateReplyCapacity,
  estimateTransferCapacity,
  estimateVoteCapacity,
  fetchAccountRcSnapshot,
  formatRcRefillEta
} from '@substeem/steem-sdk/rc'

// Fetch account RC manabar + live network RC curve/pool (params cached statically, pool 60s TTL)
const snapshot = await fetchAccountRcSnapshot('alice')

// Recalculate locally with zero extra RPC calls for replies, votes, transfers, and custom_json
const draftBytes = new TextEncoder().encode('Great post! Thanks for sharing.').length
const replyCap = estimateReplyCapacity(snapshot.account, snapshot.context, draftBytes)
const voteCap = estimateVoteCapacity(snapshot.account, snapshot.context)
const transferCap = estimateTransferCapacity(snapshot.account, snapshot.context, 32)
const customJsonCap = estimateCustomJsonCapacity(snapshot.account, snapshot.context, 180)

if (!replyCap.canEverAffordReply) {
  console.log('Draft exceeds account max RC — shorten it or add Steem Power')
} else if (!replyCap.canReplyNow) {
  console.log(`Low RC: refills for 1 reply in ~${formatRcRefillEta(replyCap.secondsUntilNextReply)}`)
} else {
  console.log(
    `Ready (~${replyCap.repliesRemaining} replies, ~${voteCap.actionsRemaining} votes, ~${transferCap.actionsRemaining} transfers, ~${customJsonCap.actionsRemaining} custom_json)`
  )
}
```

---

## SteemForge Bonding Curve (`@substeem/steem-sdk/forge`)

`@substeem/steem-sdk/forge` is a zero-dependency, deterministic Layer-1 token launchpad and constant-product bonding curve SDK for the Steem blockchain. Any Steem frontend, wallet, or community app can launch tokens, quote exact integer curve prices, broadcast atomic buy-and-burn transactions via Steem Keychain, and run a consensus-verifiable block indexer using the same pure TypeScript primitives.

### Key Properties
* **Zero Floating-Point Drift:** All math uses native `BigInt`. STEEM uses exact on-chain **millisteem** (`1000n` = `1.000 STEEM`), and tokens use `6` decimals (`TOKEN_PRECISION = 1000000n`).
* **Verifiable On-Chain Burn:** Buy transactions split atomically into two Layer-1 transfers inside a single Steem transaction (net liquidity to `steemforge.pool` and `1%` burn directly to `@null`).
* **Deterministic Layer-2 Consensus:** Every indexer running `applyForgeTransaction` over the same irreversible Steem blocks arrives at byte-identical balances and identical Web Crypto SHA-256 state hashes (`computeForgeStateHash`).
* **Shared or Isolated Liquidity:** Connect to the global `steemforge` namespace out of the box, or pass a custom `ForgeProtocolConfig` to operate your own independent pool and protocol ID.
* **Cross-Runtime & SSR-Safe:** Works in Node.js 20+, Bun, Deno, Cloudflare Workers, and browsers with zero `Buffer` or `node:crypto` imports.

### Subpath Import

Import from the dedicated subpath to keep frontend bundles tree-shaken:

```ts
import {
  CPMM_V1_PRESET,
  DEFAULT_FORGE_CONFIG,
  applySlippage,
  broadcastForgeOpsWithKeychain,
  buildBuyOps,
  buildLaunchOp,
  buildSellOp,
  createInitialCurveState,
  quoteBuy,
  quoteSell,
  steemToMillisteem
} from '@substeem/steem-sdk/forge'
```

### Default Protocol Parameters (`cpmm_v1`)

| Parameter | Default Value | Description |
| --- | --- | --- |
| `protocol` | `'steemforge'` | `custom_json` ID and transfer memo protocol tag |
| `poolAccount` | `'steemforge.pool'` | Steem escrow account holding real STEEM curve reserves |
| `burnAccount` | `'null'` | Steem burn account receiving the atomic `1%` buy/sell burn |
| `initialVirtualSteem` | `1500000n` (`1500.000 STEEM`) | Starting virtual STEEM depth |
| `initialVirtualTokens` | `1073000000000000n` (`1073000000` tokens) | Starting virtual token reserve |
| `curveTokens` | `800000000000000n` (`800000000` tokens) | Tokens sold along the bonding curve before graduation |
| `lpSupply` | `200000000000000n` (`200000000` tokens) | Tokens reserved for post-graduation liquidity |
| `burnBps` | `100` (`1.00%`) | Burn rate rounded up via `divCeil` |

### Layer-1 Operation Summary

| Action | Steem Op | Authority | Builder Function |
| --- | --- | --- | --- |
| Launch Token | `custom_json` (`steemforge`) | Posting | `buildLaunchOp` |
| Buy Tokens | 2x `transfer` (`pool` + `null`) | Active (atomic) | `buildBuyOps` |
| Sell Tokens | `custom_json` (`steemforge`) | Active | `buildSellOp` |
| P2P Transfer | `custom_json` (`steemforge`) | Active | `buildTransferOp` |

See [docs/FORGE_QUICKSTART.md](docs/FORGE_QUICKSTART.md) for a complete frontend + backend integration guide and [docs/PROTOCOL_SPEC.md](docs/PROTOCOL_SPEC.md) for exact formulas and golden test vectors.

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
