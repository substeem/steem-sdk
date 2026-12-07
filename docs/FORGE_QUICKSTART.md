# 3rd-Party Platform Quickstart (`@substeem/steem-sdk/forge`)

This guide shows how to integrate SteemForge token launches, live bonding curve quotes, atomic Keychain trading, and a deterministic Layer-1 indexer into any Steem web app or backend service.

## 1. Understanding the Integer Units

Never convert balances, reserves, or prices to JavaScript `number` before arithmetic:

* **STEEM (`millisteem`):** `1.000 STEEM = 1000n`. Convert user input strings with `steemToMillisteem('12.345 STEEM')` (`12345n`) and display with `millisteemToSteemString(12345n)` (`'12.345 STEEM'`).
* **Tokens (`TOKEN_PRECISION`):** `6` decimals (`1.000000` token = `1000000n`).
* **Database storage:** Store all `BigInt` fields as `NUMERIC(38, 0)` (PostgreSQL) or decimal `TEXT` strings (SQLite/MySQL), never `FLOAT` or `DOUBLE`.

---

## 2. Frontend: Launch a Token

Token launches broadcast a single `custom_json` operation signed with the creator's **Posting** key via Steem Keychain:

```ts
import {
  broadcastForgeOpsWithKeychain,
  buildLaunchOp,
  isForgeKeychainAvailable
} from '@substeem/steem-sdk/forge'

export async function launchToken(
  creator: string,
  ticker: string,
  name: string,
  community?: string
) {
  if (!isForgeKeychainAvailable()) {
    throw new Error('Please install Steem Keychain to launch tokens')
  }

  const launchOp = buildLaunchOp(creator, {
    ticker, // Normalized to uppercase A-Z0-9 (2 to 10 chars)
    name,
    community // Optional Steem community tag (e.g. 'hive-123456')
  })

  return broadcastForgeOpsWithKeychain(creator, [launchOp], 'Posting')
}
```

---

## 3. Frontend: Quote & Execute Atomic Buys and Sells

### Live Buy Preview & Atomic 2-Op Broadcast

A SteemForge buy constructs **two** transfer operations inside one atomic transaction:

1. Net liquidity transfer to `steemforge.pool` with JSON memo `{"p":"steemforge","op":"buy","ticker":"PEPE","min_out":"..."}`.
2. Burn transfer (`1%`, rounded up via `divCeil`) to `null` with JSON memo `{"p":"steemforge","op":"burn","ticker":"PEPE"}`.

Because Steem Keychain's `requestTransfer` only signs a single transfer, always use `broadcastForgeOpsWithKeychain` (which wraps `requestBroadcast` with `'Active'` authority):

```ts
import {
  applySlippage,
  broadcastForgeOpsWithKeychain,
  buildBuyOps,
  getGraduationStatus,
  getSpotPriceMillis,
  millisteemToSteemString,
  quoteBuy,
  steemToMillisteem,
  type CurveState
} from '@substeem/steem-sdk/forge'

export function previewBuy(pool: CurveState, steemInput: string, slippageBps = 100) {
  const grossMillis = steemToMillisteem(`${steemInput} STEEM`)
  const quote = quoteBuy(pool, grossMillis)
  const minTokensOut = applySlippage(quote.tokensOut, slippageBps)
  const spotPriceMillis = getSpotPriceMillis(quote.nextState)
  const graduation = getGraduationStatus(quote.nextState)

  return { quote, minTokensOut, spotPriceMillis, graduation }
}

export async function executeBuy(
  buyer: string,
  ticker: string,
  pool: CurveState,
  steemInput: string,
  slippageBps = 100
) {
  const grossMillis = steemToMillisteem(`${steemInput} STEEM`)
  const quote = quoteBuy(pool, grossMillis)
  const minTokensOut = applySlippage(quote.tokensOut, slippageBps)

  // Returns [poolTransferOp, nullBurnTransferOp]
  const ops = buildBuyOps(buyer, {
    ticker,
    steemAmount: millisteemToSteemString(grossMillis),
    minTokensOut
  })

  // Broadcasts both transfers atomically in one Steem transaction
  return broadcastForgeOpsWithKeychain(buyer, ops, 'Active')
}
```

### Live Sell Preview & Broadcast

Sells broadcast an Active-signed `custom_json` operation. Once confirmed in an irreversible block, the pool worker pays out net STEEM to the seller and sends the `1%` sell burn to `null`:

```ts
import {
  applySlippage,
  broadcastForgeOpsWithKeychain,
  buildSellOp,
  millisteemToSteemString,
  quoteSell,
  type CurveState
} from '@substeem/steem-sdk/forge'

export async function executeSell(
  seller: string,
  ticker: string,
  pool: CurveState,
  tokensIn: bigint,
  slippageBps = 100
) {
  const quote = quoteSell(pool, tokensIn)
  const minSteemOut = applySlippage(quote.netSteemOut, slippageBps)

  const sellOp = buildSellOp(seller, {
    ticker,
    tokenAmount: tokensIn,
    minSteemOut: millisteemToSteemString(minSteemOut)
  })
  return broadcastForgeOpsWithKeychain(seller, [sellOp], 'Active')
}
```

### Peer-to-Peer Token Transfers

Token holders can transfer balances at any time (before or after graduation) via `buildTransferOp`:

```ts
import {
  broadcastForgeOpsWithKeychain,
  buildTransferOp
} from '@substeem/steem-sdk/forge'

export async function transferTokens(
  from: string,
  to: string,
  ticker: string,
  amountBaseUnits: bigint
) {
  const op = buildTransferOp(from, {
    ticker,
    to,
    tokenAmount: amountBaseUnits
  })
  return broadcastForgeOpsWithKeychain(from, [op], 'Active')
}
```

---

## 4. Backend: Run a Deterministic Layer-1 Indexer

Any platform can maintain its own read-model database (PostgreSQL, Supabase, SQLite, etc.) without trusting a centralized API by feeding irreversible Steem blocks directly into `applyForgeTransaction`.

> **Critical Rule:** Always pass **complete Steem transactions** (`{ blockNum, trxInBlock, trxId, timestamp, operations }`) into `applyForgeTransaction`. Passing individual operations breaks same-transaction `@null` burn verification.

```ts
import type { Operation } from '@substeem/steem-sdk'
import {
  DEFAULT_FORGE_CONFIG,
  applyForgeTransaction,
  computeForgeStateHash,
  createInitialForgeLedger,
  createVerifiedForgeSnapshot,
  restoreVerifiedForgeSnapshot,
  type ForgeEvent,
  type ForgeLedger,
  type ForgeTransaction
} from '@substeem/steem-sdk/forge'

// 1. Bootstrap from a persisted snapshot (verifies SHA-256 integrity) or start fresh
async function loadLedger(savedSnapshotJson?: string): Promise<ForgeLedger> {
  if (!savedSnapshotJson) {
    return createInitialForgeLedger()
  }
  const { state } = await restoreVerifiedForgeSnapshot(savedSnapshotJson)
  return state
}

// 2. Apply all transactions from an irreversible Steem block
export async function indexIrreversibleBlock(
  state: ForgeLedger,
  blockNum: number,
  block: {
    timestamp: string
    transaction_ids: string[]
    transactions: Array<{ operations: Operation[] }>
  }
) {
  let currentState = state
  const emittedEvents: ForgeEvent[] = []

  for (let trxInBlock = 0; trxInBlock < block.transactions.length; trxInBlock++) {
    const tx: ForgeTransaction = {
      blockNum,
      trxInBlock,
      trxId: block.transaction_ids[trxInBlock],
      timestamp: block.timestamp.endsWith('Z') ? block.timestamp : `${block.timestamp}Z`,
      operations: block.transactions[trxInBlock].operations
    }

    const result = applyForgeTransaction(currentState, tx, DEFAULT_FORGE_CONFIG)
    currentState = result.state
    emittedEvents.push(...result.events)
  }

  // 3. Persist verified snapshot + read-model rows atomically in your DB
  const snapshot = await createVerifiedForgeSnapshot(currentState)
  const stateHash = await computeForgeStateHash(currentState)

  return {
    nextState: currentState,
    events: emittedEvents,
    snapshot,
    stateHash
  }
}
```

### Handling Emitted Events in Your Database

| Event Type | Purpose |
| --- | --- |
| `TOKEN_LAUNCHED` | Insert new token metadata and initial curve pool row |
| `TRADE_EXECUTED` | Update pool reserves, update trader balance, append to trade history / chart candles |
| `GRADUATION_TRIGGERED` | Mark token `graduated = true`, lock curve trading, record `lpTokensReserved` + final `realSteem` |
| `PAYOUT_QUEUED` | Enqueue outbound pool transfer (seller STEEM payout `:sell` and sell burn `:sell:burn` to `null`) |
| `REFUND_QUEUED` | Enqueue automatic refund for malformed memos, missing `@null` burn, slippage failure, or graduation excess |
| `TOKEN_TRANSFERRED` | Update sender and recipient balances |
| `OP_REJECTED` | Log machine-readable failure reason for user transaction status feedback |

---

## 5. Shared Ecosystem vs. White-Label Deployment

You can run on `@substeem/steem-sdk/forge` in two modes:

1. **Shared SteemForge Liquidity (Recommended for Frontends & Wallets):**
   Keep `DEFAULT_FORGE_CONFIG`. Your users trade directly against `@steemforge.pool`, every token launched on your app is immediately discoverable across all SteemForge-compatible apps, and you do not need to operate an escrow vault signer.
2. **Isolated Platform Launchpad (Custom Escrow & Namespace):**
   Override `ForgeProtocolConfig` and pass it consistently to every builder (`buildLaunchOp`, `buildBuyOps`, `buildSellOp`, `buildTransferOp`) and to `applyForgeTransaction`:

```ts
import { resolveForgeConfig } from '@substeem/steem-sdk/forge'

export const MY_PLATFORM_CONFIG = resolveForgeConfig({
  protocol: 'myplatform_forge_v1',
  poolAccount: 'myplatform.pool',
  burnAccount: 'null'
})
```

### Cross-Indexer Consensus Check

Two platforms indexing the same `ForgeProtocolConfig` up to the same irreversible `blockNum` can compare `snapshot.stateHash` (64-character lowercase SHA-256 hex digest). Identical hashes mathematically prove every token reserve, holder balance, and graduation state matches to the single base unit.

---

## 6. Production Checklist for 3rd-Party Integrators

* **Index Irreversible Blocks Only:** Always cap your block poller at `last_irreversible_block_num` (~45 seconds behind head) so micro-forks never roll back credited trades or trigger invalid payouts.
* **Show Finality Pending State in UI:** After `broadcastForgeOpsWithKeychain` resolves, show a pending confirmation state until the irreversible block containing `tx_id` appears in your API.
* **Isolate Pool Keys (White-Label Only):** If you run your own `poolAccount`, keep its Active key strictly inside a dedicated payout worker that checks live on-chain STEEM balance >= `SUM(real_steem) + SUM(pending/broadcasting payouts)` and never exposes the key to your web server or block indexer.
* **Verify SBD Protection (White-Label Only):** Never format a non-STEEM `REFUND_QUEUED` event as `STEEM`; refund SBD in `SBD` or halt it for manual operator review.
