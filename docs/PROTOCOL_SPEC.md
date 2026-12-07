# SteemForge Protocol Specification (v1)

## 1. Overview
SteemForge (`steemforge`) is a deterministic Layer-1 token launchpad and constant-product bonding curve protocol anchored on the Steem blockchain. Any frontend, bot, or indexer using `@substeem/steem-sdk/forge` derives bit-identical token reserves, holder balances, swap quotes, payout queues, and SHA-256 state hashes directly from the Steem block stream.

## 2. Deployment Configuration (`ForgeProtocolConfig`)
Platforms can join the default SteemForge namespace or run an isolated deployment by supplying `ForgeProtocolConfig`:

| Field | Default Value | Description |
| :--- | :--- | :--- |
| `protocol` | `'steemforge'` | `custom_json` ID and memo `"p"` protocol identifier |
| `poolAccount` | `'steemforge.pool'` | Steem L1 escrow account receiving buy STEEM deposits |
| `burnAccount` | `'null'` | Steem L1 burn sink account receiving atomic `@null` burn transfers |

## 3. Fixed-Point Units and Precision
- **STEEM Unit (`STEEM_PRECISION`):** `1000n` (**millisteem**, where `1.000 STEEM = 1000n`). Every L1 Steem transfer amount represents an exact integer number of millisteem, eliminating sub-millisteem dust mismatches between quotes and L1 operations.
- **Token Unit (`TOKEN_DECIMALS = 6`, `TOKEN_PRECISION = 1000000n`):** Tokens use 6 decimal places (`1` whole token = `1000000n` base units).
- **Parsing STEEM:** `'12.345 STEEM'` parses directly to `12345n` via string splitting and zero-padding in `steemToMillisteem()`—never via floating-point math.
- **Formatting STEEM:** `millisteemToSteemString(9900n)` formats deterministically to `'9.900 STEEM'`.

## 4. Integer Rounding Rules
All arithmetic uses non-negative `BigInt`:
- `divCeil(a, b)`: returns `0n` if `a === 0n`, otherwise `(a + b - 1n) / b`.
- Burn and protocol fee splits always round **UP** (`divCeil(amount * bps, 10000n)`).
- Constant-product post-swap reserves always round **UP** (`divCeil(k, newReserve)`), so `k_after >= k_before` holds on every trade and rounding favor never drains pool liquidity.

## 5. Default Curve Preset (`CPMM_V1_PRESET`)
Virtual-reserve constant-product curve (`x * y = k`):

| Parameter | Base Units (`BigInt`) | Human Value |
| :--- | :--- | :--- |
| `totalSupply` | `1000000000000000n` | `1,000,000,000` tokens (`10^6` scale) |
| `curveTokens` | `800000000000000n` | `800,000,000` tokens available on curve |
| `lpSupply` | `200000000000000n` | `200,000,000` tokens reserved for AMM graduation |
| `initialVirtualSteem` | `1500000n` | `1,500.000` STEEM |
| `initialVirtualTokens` | `1073000000000000n` | `1,073,000,000` virtual tokens |
| Default `burnBps` | `100` (integer, max `1000`) | `1.00%` burned to `@null` |
| Default `graduationSteem` | `50000000n` | `50,000.000` STEEM (or depletion of `curveTokens`) |

Pool graduation triggers when EITHER `realSteem >= graduationSteem` OR `realTokens === 0n`. At full `800,000,000`-token depletion (`realTokens === 0n`), `virtualTokens` reaches `273000000000000n`, `virtualSteem` reaches `5895605n`, and `realSteem` reaches `4395605n` (`4395.605 STEEM`).

## 6. Bonding Curve Formulas

### 6.1 Buy (`quoteBuy(state, grossSteemIn, { burnBps, protocolFeeBps })`)
1. Reject if curve is already graduated (`state.graduated || state.realSteem >= state.graduationSteem || state.realTokens <= 0n`) or `grossSteemIn <= 0n`.
2. Split fees using `divCeil`:
   - `burnSteem = divCeil(grossSteemIn * burnBps, 10000n)`
   - `protocolFeeSteem = divCeil(grossSteemIn * protocolFeeBps, 10000n)`
   - `netSteemIn = grossSteemIn - burnSteem - protocolFeeSteem` (must be `>= 1n`).
3. Cap `netSteemIn` against `remainingToGraduate = state.graduationSteem - state.realSteem`:
   - Any excess becomes `refundSteem = netSteemIn - remainingToGraduate`.
4. Constant product (`k = state.virtualSteem * state.virtualTokens`):
   - `newVirtualSteem = state.virtualSteem + netSteemIn`
   - `newVirtualTokens = divCeil(k, newVirtualSteem)`
   - `tokensOut = state.virtualTokens - newVirtualTokens`
5. Token depletion cap:
   - If `tokensOut > state.realTokens`: clamp `tokensOut = state.realTokens`, compute `requiredNetSteem = divCeil(k, state.virtualTokens - tokensOut) - state.virtualSteem`, add `netSteemIn - requiredNetSteem` to `refundSteem`, and cap `netSteemIn = requiredNetSteem`.
6. Reject if `tokensOut <= 0n` (dust trade protection).
7. Conservation invariant: `grossSteemIn === burnSteem + protocolFeeSteem + netSteemIn + refundSteem`.

### 6.2 Sell (`quoteSell(state, tokensIn, { burnBps, protocolFeeBps })`)
1. Reject if curve is graduated, `tokensIn <= 0n`, or `state.realSteem <= 0n`.
2. Compute output (`k = state.virtualSteem * state.virtualTokens`):
   - `newVirtualTokens = state.virtualTokens + tokensIn`
   - `newVirtualSteem = divCeil(k, newVirtualTokens)`
   - `grossSteemOut = state.virtualSteem - newVirtualSteem`
3. Reject if `grossSteemOut <= 0n` (dust sell) or `grossSteemOut > state.realSteem` (liquidity guard).
4. Compute burn & fees using `divCeil`:
   - `burnSteem = divCeil(grossSteemOut * burnBps, 10000n)`
   - `protocolFeeSteem = divCeil(grossSteemOut * protocolFeeBps, 10000n)`
   - `netSteemOut = grossSteemOut - burnSteem - protocolFeeSteem` (must be `>= 1n`).
5. Update reserves: `realSteem -= grossSteemOut`, `virtualSteem -= grossSteemOut`, `realTokens += tokensIn`, `virtualTokens += tokensIn`.

## 7. Layer-1 Operations & Authority Policy

### 7.1 Launch (`custom_json`) — Posting Authority
- **ID:** `config.protocol` (`'steemforge'`)
- **Auth Policy:** `required_posting_auths: [creator]`, `required_auths: []`.
  *Rationale:* Launching metadata binds no escrowed STEEM and transfers zero value, so Posting authority enables one-click launches on social Steem frontends without exposing Active keys. The deterministic reducer enforces this exact check (`POSTING_AUTH_REQUIRED` otherwise).
- **JSON Payload:**
  ```json
  {
    "op": "launch",
    "ticker": "OLO",
    "name": "Olo Token",
    "burn_bps": 100,
    "graduation_steem": 50000,
    "community": "hive-123456"
  }
  ```

### 7.2 Buy (Atomic 2-Op `transfer` Transaction) — Active Authority
Generated by `buildBuyOps(buyer, params, config)` and broadcast in one Steem transaction:
1. **Pool Deposit:** `transfer` from `buyer` to `config.poolAccount` of `poolMillis = totalMillis - burnMillis`:
   ```json
   { "p": "steemforge", "op": "buy", "ticker": "OLO", "min_out": "66433395872420" }
   ```
2. **Atomic Burn (`burnMillis > 0n`):** `transfer` from `buyer` to `config.burnAccount` (`'null'`) of `burnMillis = divCeil(totalMillis * BigInt(burnBps), 10000n)`:
   ```json
   { "p": "steemforge", "op": "burn", "ticker": "OLO" }
   ```

**Reducer Anti-Cheat Burn Verification:**
Given pool deposit `P` (`poolMillis`) and pool `burnBps > 0`:
```ts
requiredBurn = divCeil(P * BigInt(burnBps), 10000n - BigInt(burnBps))
```
Mathematical identity: for every integer `total >= 1`, `B = divCeil(total * burnBps, 10000n)`, `P = total - B`, both `B >= requiredBurn` AND `divCeil((P + requiredBurn) * burnBps, 10000n) === requiredBurn` hold identically—even on odd millisteems (`1.001 STEEM`, `0.333 STEEM`). The reducer scans unconsumed burn transfers in the SAME transaction from the same buyer to `config.burnAccount` for that ticker and rejects with `REFUND_QUEUED` (`reason: 'MISSING_OR_INSUFFICIENT_BURN'`) if total unconsumed burn `< requiredBurn`.

### 7.3 Sell (`custom_json`) — Active Authority
- **ID:** `config.protocol` (`'steemforge'`)
- **Auth Policy:** `required_auths: [seller]`, `required_posting_auths: []` (`ACTIVE_AUTH_REQUIRED`).
- **JSON Payload:** `{ "op": "sell", "ticker": "OLO", "amount": "5000000", "min_steem_out": "0.010 STEEM" }`
- Queues `PAYOUT_QUEUED` to seller (`netSteemOut`, deterministic `payoutId = "${blockNum}:${trxInBlock}:${opInTrx}:sell"`) and, when `burnSteem > 0n`, `PAYOUT_QUEUED` to `config.burnAccount` (`burnSteem`, `payoutId = "${blockNum}:${trxInBlock}:${opInTrx}:sell:burn"`).

### 7.4 Peer-to-Peer Token Transfer (`custom_json`) — Active Authority
- **ID:** `config.protocol` (`'steemforge'`)
- **Auth Policy:** `required_auths: [from]`, `required_posting_auths: []` (`ACTIVE_AUTH_REQUIRED`).
- **JSON Payload:** `{ "op": "transfer", "ticker": "OLO", "to": "bob", "amount": "1000000" }`
- Allowed both before and after graduation.

## 8. Golden Test Vectors (`CPMM_V1_PRESET`, millisteem, `burnBps = 100`)

### Vector 1: Buy `100.000 STEEM` (`100000n` millisteem) from Initial State
- `burnSteem`: `1000n` (`1.000 STEEM`)
- `netSteemIn`: `99000n` (`99.000 STEEM`)
- `tokensOut`: `66433395872420n`
- `nextState.virtualSteem`: `1599000n`, `nextState.virtualTokens`: `1006566604127580n`
- `nextState.realSteem`: `99000n`, `nextState.realTokens`: `733566604127580n`

### Vector 2: Full Sell of `66433395872420n` Immediately After Vector 1
- `grossSteemOut`: `98999n` (`98.999 STEEM`)
- `burnSteem`: `990n` (`0.990 STEEM`)
- `netSteemOut`: `98009n` (`98.009 STEEM`)
- `nextState.virtualSteem`: `1500001n`, `nextState.realSteem`: `1n`, `nextState.realTokens`: `800000000000000n`

### Vector 3: Odd-Millisteem Parity — `1.001 STEEM` (`1001n` millisteem)
- `quoteBuy`: `burnSteem = 11n` (`0.011 STEEM`), `netSteemIn = 990n` (`0.990 STEEM`), `tokensOut = 707712909479n`
- `buildBuyOps`: pool deposit = `'0.990 STEEM'`, `@null` burn = `'0.011 STEEM'`
- Reducer anti-cheat minimum on `P = 990n`: `requiredBurn = divCeil(990n * 100n, 9900n) = 10n` (`11n >= 10n` passes)

### Vector 4: Odd-Millisteem Parity — `0.333 STEEM` (`333n` millisteem)
- `quoteBuy`: `burnSteem = 4n` (`0.004 STEEM`), `netSteemIn = 329n` (`0.329 STEEM`), `tokensOut = 235293059055n`
- `buildBuyOps`: pool deposit = `'0.329 STEEM'`, `@null` burn = `'0.004 STEEM'`
- Reducer anti-cheat minimum on `P = 329n`: `requiredBurn = divCeil(329n * 100n, 9900n) = 4n` (`4n >= 4n` passes)

### Vector 5: Token Exhaustion Graduation (`5000.000 STEEM` = `5000000n`, `graduationSteem = 4396000n`)
- `burnSteem`: `50000n` (`50.000 STEEM`), `netSteemIn`: `4395605n` (`4395.605 STEEM`), `refundSteem`: `554395n` (`554.395 STEEM`)
- `tokensOut`: `800000000000000n`, `willGraduate`: `true`
- `nextState.virtualSteem`: `5895605n`, `nextState.virtualTokens`: `273000000000000n`, `nextState.realTokens`: `0n`

## 9. Vault Solvency & Canonical State Hash
- **Exact Solvency Invariant:** Across any sequence of valid/rejected deposits, swaps, and graduations:
  $$\sum \text{realSteemReserve} + \sum \text{queuedSteemPayoutsAndRefunds} = \sum \text{validAndRefundedPoolDeposits}$$
- **Canonical State Hash:** `serializeForgeLedger(state)` sorts `tokens` and non-zero `balances` lexicographically and stringifies all `BigInt` fields as decimal strings. `computeForgeStateHash(state)` hashes UTF-8 canonical JSON with Web Crypto `SHA-256` into a 64-char lowercase hex digest.

## 10. Post-Graduation In-Protocol AMM (`amm_v1`)

Once a curve graduates (`realSteem >= graduationSteem` or `realTokens === 0n`), `applyForgeTransaction` automatically runs `migrateCurveToAmm(curve, lpSupply)` and switches the token to `phase: 'amm'`.

### 10.1 Preset Parameters (`AMM_V1_PRESET`)
| Parameter | Default Value | Description |
| :--- | :--- | :--- |
| `migrationBurnBps` | `175` (`1.75%`) | One-time graduation STEEM burn to `@null` for spot-price continuity |
| `lpFeeBps` | `30` (`0.30%`) | Swap fee retained inside AMM reserves for LPs |
| `burnBps` | `20` (`0.20%`) | Ongoing deflationary STEEM burn to `@null` on every AMM buy & sell |
| `minSteemSwap` | `10n` (`0.010 STEEM`) | Minimum swap threshold in millisteem to prevent dust rounding |
| `minLiquidityBurn` | `1000n` | Minimum initial LP shares (`floor(sqrt(reserveSteem * reserveTokens))`) locked forever to `@null` |

### 10.2 Graduation Migration (`migrateCurveToAmm`)
1. `migrationBurnSteem = divCeil(curve.realSteem * 175n, 10000n)` (queued to `burnAccount`)
2. `ammReserveSteem = curve.realSteem - migrationBurnSteem`
3. `idealAmmTokens = (ammReserveSteem * curve.virtualTokens) / curve.virtualSteem`
4. `availableTokens = curve.realTokens + lpSupply`; `ammReserveTokens = min(idealAmmTokens, availableTokens)`
5. Unallocated surplus `burnedUnallocatedTokens = availableTokens - ammReserveTokens` is permanently burned.
6. Initial LP supply `initialLpShares = bigIntSqrt(ammReserveSteem * ammReserveTokens)` is minted directly to `burnAccount` (`'null'`) as `lockedLpShares`.

### 10.3 AMM Swaps & Liquidity Operations
- **AMM Buy (`quoteAmmBuy`):** Splits `burnMillis = divCeil(grossSteemIn * burnBps, 10000n)` (`@null`), `poolDepositMillis = grossSteemIn - burnMillis`, retains `lpFeeMillis = divCeil(poolDepositMillis * lpFeeBps, 10000n)` inside `reserveSteem`, and swaps `effectiveSteemIn = poolDepositMillis - lpFeeMillis` via `nextTokens = divCeil(k, reserveSteem + effectiveSteemIn)`. Broadcast with `buildBuyOps(buyer, { ..., phase: 'amm' })` using `20` bps burn.
- **AMM Sell (`quoteAmmSell`):** Takes `lpFeeTokens = divCeil(tokensIn * lpFeeBps, 10000n)` inside `reserveTokens`, computes `nextSteemReserve = divCeil(k, reserveTokens + effectiveTokensIn)`, and splits `burnMillis = divCeil(grossSteemOut * burnBps, 10000n)` from `grossSteemOut`. Broadcast with `buildSellOp`.
- **Add / Remove / Transfer LP:** Managed proportionally via `quoteLpAdd` / `quoteLpRemove` and Layer-1 operations `buildLpAddOp` (active transfer to pool + `{ op: 'lp_add' }`), `buildLpRemoveOp` (active `custom_json` `{ op: 'lp_remove' }`), and `buildLpTransferOp` (active `custom_json` `{ op: 'lp_transfer' }`). Shares held by `@null` are permanently non-withdrawable.
