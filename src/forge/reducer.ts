import { SteemValidationError } from '../errors.js'
import { validateUsername } from '../helpers/utils.js'
import type { CustomJsonOperation, Operation, TransferOperation } from '../types.js'
import {
  AMM_V1_PRESET,
  migrateCurveToAmm,
  quoteAmmBuy,
  quoteAmmSell,
  quoteLpAdd,
  quoteLpRemove,
  type AmmPoolState
} from './amm.js'
import {
  BPS_DENOMINATOR,
  CPMM_V1_PRESET,
  STEEM_PRECISION,
  createInitialCurveState,
  divCeil,
  millisteemToSteemString,
  quoteBuy,
  quoteSell,
  steemToMillisteem,
  type CurveState
} from './math.js'
import { parseForgeMemo, resolveForgeConfig, type ForgeProtocolConfig } from './operations.js'

export interface ForgeCursor {
  blockNum: number
  trxInBlock: number
  trxId: string
  timestamp: string
}

export interface ForgeTransaction {
  blockNum: number
  trxInBlock: number
  trxId: string
  timestamp: string
  operations: readonly Operation[]
}

export interface ForgeTokenRecord {
  ticker: string
  name: string
  description?: string
  image?: string
  community?: string
  creator: string
  burnBps: number
  createdAtBlock: number
  createdAtTimestamp: string
  lpTokensReserved: bigint
  phase: 'curve' | 'amm'
  curve: CurveState
  amm: AmmPoolState | null
  balances: Record<string, bigint>
}

export interface ForgeLedger {
  lastCursor: ForgeCursor | null
  tokens: Record<string, ForgeTokenRecord>
}

export interface TokenLaunchedEvent {
  type: 'TOKEN_LAUNCHED'
  blockNum: number
  trxInBlock: number
  opInTrx: number
  trxId: string
  timestamp: string
  ticker: string
  name: string
  creator: string
  burnBps: number
  graduationSteem: bigint
  community?: string
}

export interface TradeExecutedEvent {
  type: 'TRADE_EXECUTED'
  blockNum: number
  trxInBlock: number
  opInTrx: number
  trxId: string
  timestamp: string
  phase: 'curve' | 'amm'
  side: 'buy' | 'sell'
  ticker: string
  account: string
  steemGrossMillis: bigint
  burnSteemMillis: bigint
  steemNetMillis: bigint
  tokenAmount: bigint
  virtualSteemAfter: bigint
  virtualTokensAfter: bigint
  realSteemAfter: bigint
  realTokensAfter: bigint
}

export interface GraduationTriggeredEvent {
  type: 'GRADUATION_TRIGGERED'
  blockNum: number
  trxInBlock: number
  opInTrx: number
  trxId: string
  timestamp: string
  ticker: string
  realSteem: bigint
  lpTokensReserved: bigint
}

export interface AmmPoolCreatedEvent {
  type: 'AMM_POOL_CREATED'
  blockNum: number
  trxInBlock: number
  opInTrx: number
  trxId: string
  timestamp: string
  ticker: string
  migrationBurnSteem: bigint
  ammReserveSteem: bigint
  ammReserveTokens: bigint
  burnedUnallocatedTokens: bigint
  initialLpShares: bigint
  lockedLpAccount: string
}

export interface LpAddedEvent {
  type: 'LP_ADDED'
  blockNum: number
  trxInBlock: number
  opInTrx: number
  trxId: string
  timestamp: string
  ticker: string
  provider: string
  steemIn: bigint
  tokensIn: bigint
  mintedLpShares: bigint
  reserveSteemAfter: bigint
  reserveTokensAfter: bigint
  totalLpSharesAfter: bigint
}

export interface LpRemovedEvent {
  type: 'LP_REMOVED'
  blockNum: number
  trxInBlock: number
  opInTrx: number
  trxId: string
  timestamp: string
  ticker: string
  provider: string
  lpSharesBurned: bigint
  steemOut: bigint
  tokensOut: bigint
  reserveSteemAfter: bigint
  reserveTokensAfter: bigint
  totalLpSharesAfter: bigint
}

export interface LpTransferredEvent {
  type: 'LP_TRANSFERRED'
  blockNum: number
  trxInBlock: number
  opInTrx: number
  trxId: string
  timestamp: string
  ticker: string
  from: string
  to: string
  lpShares: bigint
}

export interface PayoutQueuedEvent {
  type: 'PAYOUT_QUEUED'
  blockNum: number
  trxInBlock: number
  opInTrx: number
  trxId: string
  timestamp: string
  payoutId: string
  to: string
  ticker: string
  amountMillis: bigint
  asset: string
  assetSymbol: 'STEEM'
  reason: 'SELL_PROCEEDS' | 'SELL_BURN' | 'GRADUATION_MIGRATION_BURN' | 'LP_REMOVE'
}

export interface RefundQueuedEvent {
  type: 'REFUND_QUEUED'
  blockNum: number
  trxInBlock: number
  opInTrx: number
  trxId: string
  timestamp: string
  payoutId: string
  to: string
  ticker?: string
  amountMillis: bigint
  asset: string
  assetSymbol: string
  reason: string
}

export interface TokenTransferredEvent {
  type: 'TOKEN_TRANSFERRED'
  blockNum: number
  trxInBlock: number
  opInTrx: number
  trxId: string
  timestamp: string
  ticker: string
  from: string
  to: string
  amount: bigint
}

export interface OpRejectedEvent {
  type: 'OP_REJECTED'
  blockNum: number
  trxInBlock: number
  opInTrx: number
  trxId: string
  timestamp: string
  account: string
  op: string
  reason: string
}

export type ForgeEvent =
  | TokenLaunchedEvent
  | TradeExecutedEvent
  | GraduationTriggeredEvent
  | AmmPoolCreatedEvent
  | LpAddedEvent
  | LpRemovedEvent
  | LpTransferredEvent
  | PayoutQueuedEvent
  | RefundQueuedEvent
  | TokenTransferredEvent
  | OpRejectedEvent

export interface ApplyForgeTransactionResult {
  state: ForgeLedger
  events: ForgeEvent[]
}

const TICKER_REGEX = /^[A-Z0-9]{2,10}$/
const ASSET_STRING_REGEX = /^(\d+)(?:\.(\d{1,3}))?\s+([A-Z0-9]+)$/

export function createInitialForgeLedger(): ForgeLedger {
  return {
    lastCursor: null,
    tokens: {}
  }
}

function parseAssetAmount(raw: unknown): { amountMillis: bigint; symbol: string } | null {
  if (typeof raw !== 'string') return null
  const match = ASSET_STRING_REGEX.exec(raw.trim())
  if (!match) return null
  const whole = BigInt(match[1])
  const frac = (match[2] ?? '').padEnd(3, '0')
  return {
    amountMillis: whole * STEEM_PRECISION + BigInt(frac),
    symbol: match[3]
  }
}

function parseSteemMillisFlexible(raw: unknown): bigint {
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    return BigInt(raw.trim())
  }
  return steemToMillisteem(raw as string)
}

function formatAssetString(amountMillis: bigint, symbol: string): string {
  const whole = amountMillis / STEEM_PRECISION
  const frac = (amountMillis % STEEM_PRECISION).toString().padStart(3, '0')
  return `${whole}.${frac} ${symbol}`
}

function cloneTokenRecord(token: ForgeTokenRecord): ForgeTokenRecord {
  return {
    ...token,
    curve: { ...token.curve },
    amm: token.amm
      ? {
          ...token.amm,
          lpBalances: { ...token.amm.lpBalances }
        }
      : null,
    balances: { ...token.balances }
  }
}

function applyBalanceDelta(balances: Record<string, bigint>, account: string, delta: bigint): void {
  const next = (balances[account] ?? 0n) + delta
  if (next === 0n) {
    delete balances[account]
  } else {
    balances[account] = next
  }
}

function validateMonotonicCursor(state: ForgeLedger, tx: ForgeTransaction): void {
  if (!Number.isInteger(tx.blockNum) || tx.blockNum < 0) {
    throw new SteemValidationError('blockNum must be a non-negative integer', {
      field: 'blockNum',
      value: tx.blockNum,
      reason: 'invalid_cursor'
    })
  }
  if (!Number.isInteger(tx.trxInBlock) || tx.trxInBlock < 0) {
    throw new SteemValidationError('trxInBlock must be a non-negative integer', {
      field: 'trxInBlock',
      value: tx.trxInBlock,
      reason: 'invalid_cursor'
    })
  }
  if (typeof tx.trxId !== 'string' || typeof tx.timestamp !== 'string') {
    throw new SteemValidationError('trxId and timestamp must be strings', {
      field: 'trx',
      reason: 'invalid_cursor'
    })
  }
  if (!Array.isArray(tx.operations)) {
    throw new SteemValidationError('operations must be an array', {
      field: 'operations',
      reason: 'invalid_operations'
    })
  }

  const prev = state.lastCursor
  if (prev !== null) {
    const isEarlier =
      tx.blockNum < prev.blockNum ||
      (tx.blockNum === prev.blockNum && tx.trxInBlock <= prev.trxInBlock)
    if (isEarlier) {
      throw new SteemValidationError(
        `Non-monotonic transaction cursor (${tx.blockNum}:${tx.trxInBlock}) after (${prev.blockNum}:${prev.trxInBlock})`,
        {
          field: 'cursor',
          value: { blockNum: tx.blockNum, trxInBlock: tx.trxInBlock, prev },
          reason:
            tx.blockNum === prev.blockNum && tx.trxInBlock === prev.trxInBlock
              ? 'duplicate_cursor'
              : 'out_of_order_cursor'
        }
      )
    }
  }
}

function findMatchingBurnOps(
  operations: readonly Operation[],
  buyOpIndex: number,
  buyer: string,
  ticker: string,
  requiredBurn: bigint,
  cfg: ForgeProtocolConfig,
  consumedBurnOps: Set<number>
): number[] | null {
  let collected = 0n
  const matchedIndices: number[] = []

  for (let idx = 0; idx < operations.length; idx++) {
    if (idx === buyOpIndex || consumedBurnOps.has(idx)) continue
    const candidate = operations[idx]
    if (!Array.isArray(candidate) || candidate[0] !== 'transfer') continue

    const op = candidate[1] as TransferOperation
    if (op.from !== buyer || op.to !== cfg.burnAccount) continue

    const memo = parseForgeMemo(op.memo, cfg.protocol)
    if (!memo || memo.op !== 'burn' || memo.ticker !== ticker) continue

    const parsedAsset = parseAssetAmount(op.amount)
    if (!parsedAsset || parsedAsset.symbol !== 'STEEM' || parsedAsset.amountMillis <= 0n) continue

    collected += parsedAsset.amountMillis
    matchedIndices.push(idx)
    if (collected >= requiredBurn) {
      return matchedIndices
    }
  }

  return null
}

/**
 * Pure, stateless transaction reducer for the SteemForge Layer-1 protocol (`cpmm_v1` + `amm_v1`).
 * Processes complete Steem transactions deterministically with atomic burn verification,
 * seamless graduation into real-reserve AMM pools, and LP share accounting.
 */
export function applyForgeTransaction(
  state: ForgeLedger,
  tx: ForgeTransaction,
  config?: Partial<ForgeProtocolConfig>
): ApplyForgeTransactionResult {
  validateMonotonicCursor(state, tx)
  const cfg = resolveForgeConfig(config)

  const nextTokens: Record<string, ForgeTokenRecord> = { ...state.tokens }
  const events: ForgeEvent[] = []
  const consumedBurnOps = new Set<number>()

  const getMutableToken = (ticker: string): ForgeTokenRecord => {
    const existing = nextTokens[ticker]
    if (existing === state.tokens[ticker]) {
      const cloned = cloneTokenRecord(existing)
      nextTokens[ticker] = cloned
      return cloned
    }
    return existing
  }

  for (let opInTrx = 0; opInTrx < tx.operations.length; opInTrx++) {
    const rawOp = tx.operations[opInTrx]
    if (!Array.isArray(rawOp) || rawOp.length < 2) continue
    const [opName, opBody] = rawOp

    if (opName === 'transfer') {
      const op = opBody as TransferOperation
      if (op.to !== cfg.poolAccount || op.from === cfg.poolAccount) continue

      const parsedAsset = parseAssetAmount(op.amount)
      if (!parsedAsset || parsedAsset.amountMillis <= 0n) {
        events.push({
          type: 'OP_REJECTED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          account: op.from,
          op: 'transfer',
          reason: 'INVALID_ASSET'
        })
        continue
      }

      const emitRefund = (
        reason: string,
        ticker?: string,
        suffix = 'refund',
        amountMillis = parsedAsset.amountMillis
      ) => {
        events.push({
          type: 'REFUND_QUEUED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          payoutId: `${tx.blockNum}:${tx.trxInBlock}:${opInTrx}:${suffix}`,
          to: op.from,
          ...(ticker ? { ticker } : {}),
          amountMillis,
          asset: formatAssetString(amountMillis, parsedAsset.symbol),
          assetSymbol: parsedAsset.symbol,
          reason
        })
      }

      if (parsedAsset.symbol !== 'STEEM') {
        emitRefund('UNSUPPORTED_ASSET_SBD')
        continue
      }

      const parsedMemo = parseForgeMemo(op.memo, cfg.protocol)
      if (!parsedMemo || (parsedMemo.op !== 'buy' && parsedMemo.op !== 'lp_add')) {
        emitRefund('INVALID_MEMO')
        continue
      }

      const token = nextTokens[parsedMemo.ticker]
      if (!token) {
        emitRefund('TOKEN_NOT_FOUND', parsedMemo.ticker)
        continue
      }

      const poolDepositMillis = parsedAsset.amountMillis

      // --- Transfer Path A: Add Liquidity (AMM phase only) ---
      if (parsedMemo.op === 'lp_add') {
        if (op.from === cfg.burnAccount) {
          emitRefund('LOCKED_ACCOUNT_FORBIDDEN', token.ticker)
          continue
        }
        if (token.phase !== 'amm' || !token.amm) {
          emitRefund('AMM_NOT_ACTIVE', token.ticker)
          continue
        }

        const maxTokens = BigInt(parsedMemo.max_tokens)
        const minLp = BigInt(parsedMemo.min_lp)
        let lpQuote
        try {
          lpQuote = quoteLpAdd(token.amm, poolDepositMillis)
        } catch {
          emitRefund('LP_QUOTE_REJECTED', token.ticker)
          continue
        }

        const providerBalance = token.balances[op.from] ?? 0n
        if (lpQuote.requiredTokens > maxTokens) {
          emitRefund('SLIPPAGE_EXCEEDED', token.ticker)
          continue
        }
        if (providerBalance < lpQuote.requiredTokens) {
          emitRefund('INSUFFICIENT_TOKEN_BALANCE', token.ticker)
          continue
        }
        if (lpQuote.mintedLpShares < minLp) {
          emitRefund('MIN_LP_NOT_MET', token.ticker)
          continue
        }

        const mutableToken = getMutableToken(token.ticker)
        const nextAmm = lpQuote.nextState
        applyBalanceDelta(nextAmm.lpBalances, op.from, lpQuote.mintedLpShares)
        mutableToken.amm = nextAmm
        applyBalanceDelta(mutableToken.balances, op.from, -lpQuote.requiredTokens)

        events.push({
          type: 'LP_ADDED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          ticker: token.ticker,
          provider: op.from,
          steemIn: lpQuote.steemIn,
          tokensIn: lpQuote.requiredTokens,
          mintedLpShares: lpQuote.mintedLpShares,
          reserveSteemAfter: nextAmm.reserveSteem,
          reserveTokensAfter: nextAmm.reserveTokens,
          totalLpSharesAfter: nextAmm.totalLpShares
        })
        continue
      }

      // --- Transfer Path B: AMM Phase Buy ---
      if (token.phase === 'amm' && token.amm) {
        const ammBurnBpsBig = BigInt(AMM_V1_PRESET.burnBps)
        let requiredBurn = 0n
        if (ammBurnBpsBig > 0n) {
          requiredBurn = divCeil(poolDepositMillis * ammBurnBpsBig, BPS_DENOMINATOR - ammBurnBpsBig)
          const matchedBurns = findMatchingBurnOps(
            tx.operations,
            opInTrx,
            op.from,
            token.ticker,
            requiredBurn,
            cfg,
            consumedBurnOps
          )
          if (!matchedBurns) {
            emitRefund('MISSING_OR_INSUFFICIENT_BURN', token.ticker)
            continue
          }
          for (const burnIdx of matchedBurns) {
            consumedBurnOps.add(burnIdx)
          }
        }

        const syntheticGrossMillis = poolDepositMillis + requiredBurn
        let ammQuote
        try {
          ammQuote = quoteAmmBuy(token.amm, syntheticGrossMillis)
        } catch {
          emitRefund('AMM_QUOTE_REJECTED', token.ticker)
          continue
        }

        const minTokensOut = BigInt(parsedMemo.min_out)
        if (ammQuote.tokensOut < minTokensOut) {
          emitRefund('SLIPPAGE_EXCEEDED', token.ticker)
          continue
        }

        const mutableToken = getMutableToken(token.ticker)
        mutableToken.amm = ammQuote.nextState
        applyBalanceDelta(mutableToken.balances, op.from, ammQuote.tokensOut)

        events.push({
          type: 'TRADE_EXECUTED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          phase: 'amm',
          side: 'buy',
          ticker: token.ticker,
          account: op.from,
          steemGrossMillis: ammQuote.grossSteemIn,
          burnSteemMillis: ammQuote.burnMillis,
          steemNetMillis: ammQuote.poolDepositMillis,
          tokenAmount: ammQuote.tokensOut,
          virtualSteemAfter: ammQuote.nextState.reserveSteem,
          virtualTokensAfter: ammQuote.nextState.reserveTokens,
          realSteemAfter: ammQuote.nextState.reserveSteem,
          realTokensAfter: ammQuote.nextState.reserveTokens
        })
        continue
      }

      // --- Transfer Path C: Curve Phase Buy (with auto-migration on graduation) ---
      if (
        token.curve.graduated ||
        token.curve.realSteem >= token.curve.graduationSteem ||
        token.curve.realTokens <= 0n
      ) {
        emitRefund('CURVE_GRADUATED', token.ticker)
        continue
      }

      const burnBpsBig = BigInt(token.burnBps)
      let requiredBurn = 0n

      if (burnBpsBig > 0n) {
        requiredBurn = divCeil(poolDepositMillis * burnBpsBig, BPS_DENOMINATOR - burnBpsBig)
        const matchedBurns = findMatchingBurnOps(
          tx.operations,
          opInTrx,
          op.from,
          token.ticker,
          requiredBurn,
          cfg,
          consumedBurnOps
        )
        if (!matchedBurns) {
          emitRefund('MISSING_OR_INSUFFICIENT_BURN', token.ticker)
          continue
        }
        for (const burnIdx of matchedBurns) {
          consumedBurnOps.add(burnIdx)
        }
      }

      const syntheticGrossMillis = poolDepositMillis + requiredBurn
      let quote
      try {
        quote = quoteBuy(token.curve, syntheticGrossMillis, { burnBps: token.burnBps })
      } catch {
        emitRefund('CURVE_QUOTE_REJECTED', token.ticker)
        continue
      }

      const minTokensOut = BigInt(parsedMemo.min_out)
      if (quote.tokensOut < minTokensOut) {
        emitRefund('SLIPPAGE_EXCEEDED', token.ticker)
        continue
      }

      const mutableToken = getMutableToken(token.ticker)
      mutableToken.curve = quote.nextState
      applyBalanceDelta(mutableToken.balances, op.from, quote.tokensOut)

      events.push({
        type: 'TRADE_EXECUTED',
        blockNum: tx.blockNum,
        trxInBlock: tx.trxInBlock,
        opInTrx,
        trxId: tx.trxId,
        timestamp: tx.timestamp,
        phase: 'curve',
        side: 'buy',
        ticker: token.ticker,
        account: op.from,
        steemGrossMillis: quote.grossSteemIn,
        burnSteemMillis: quote.burnSteem,
        steemNetMillis: quote.netSteemIn,
        tokenAmount: quote.tokensOut,
        virtualSteemAfter: quote.nextState.virtualSteem,
        virtualTokensAfter: quote.nextState.virtualTokens,
        realSteemAfter: quote.nextState.realSteem,
        realTokensAfter: quote.nextState.realTokens
      })

      if (quote.refundSteem > 0n) {
        emitRefund('GRADUATION_EXCESS_REFUND', token.ticker, 'graduation_refund', quote.refundSteem)
      }

      if (quote.willGraduate) {
        const reservedLpTokens = mutableToken.lpTokensReserved
        const mig = migrateCurveToAmm(quote.nextState, reservedLpTokens, {
          burnAccount: cfg.burnAccount
        })
        mutableToken.phase = 'amm'
        mutableToken.curve = mig.nextCurve
        mutableToken.amm = mig.ammState
        mutableToken.lpTokensReserved = 0n

        events.push({
          type: 'GRADUATION_TRIGGERED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          ticker: token.ticker,
          realSteem: quote.nextState.realSteem,
          lpTokensReserved: reservedLpTokens
        })

        events.push({
          type: 'AMM_POOL_CREATED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          ticker: token.ticker,
          migrationBurnSteem: mig.migrationBurnSteem,
          ammReserveSteem: mig.ammReserveSteem,
          ammReserveTokens: mig.ammReserveTokens,
          burnedUnallocatedTokens: mig.burnedUnallocatedTokens,
          initialLpShares: mig.initialLpShares,
          lockedLpAccount: cfg.burnAccount
        })

        if (mig.migrationBurnSteem > 0n) {
          events.push({
            type: 'PAYOUT_QUEUED',
            blockNum: tx.blockNum,
            trxInBlock: tx.trxInBlock,
            opInTrx,
            trxId: tx.trxId,
            timestamp: tx.timestamp,
            payoutId: `${tx.blockNum}:${tx.trxInBlock}:${opInTrx}:graduation:burn`,
            to: cfg.burnAccount,
            ticker: token.ticker,
            amountMillis: mig.migrationBurnSteem,
            asset: millisteemToSteemString(mig.migrationBurnSteem),
            assetSymbol: 'STEEM',
            reason: 'GRADUATION_MIGRATION_BURN'
          })
        }
      }
      continue
    }

    if (opName === 'custom_json') {
      const op = opBody as CustomJsonOperation
      if (op.id !== cfg.protocol) continue

      const rejectOp = (account: string, actionName: string, reason: string) => {
        events.push({
          type: 'OP_REJECTED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          account,
          op: actionName,
          reason
        })
      }

      let payload: Record<string, unknown>
      try {
        const parsed = JSON.parse(op.json)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          rejectOp(
            op.required_auths[0] ?? op.required_posting_auths[0] ?? '',
            'custom_json',
            'INVALID_PAYLOAD'
          )
          continue
        }
        payload = parsed as Record<string, unknown>
      } catch {
        rejectOp(
          op.required_auths[0] ?? op.required_posting_auths[0] ?? '',
          'custom_json',
          'INVALID_JSON'
        )
        continue
      }

      const actionOp = payload.op

      if (actionOp === 'launch') {
        if (op.required_posting_auths.length !== 1 || op.required_auths.length !== 0) {
          rejectOp(
            op.required_auths[0] ?? op.required_posting_auths[0] ?? '',
            'launch',
            'POSTING_AUTH_REQUIRED'
          )
          continue
        }
        const creator = op.required_posting_auths[0]
        if (validateUsername(creator) !== null) {
          rejectOp(creator, 'launch', 'INVALID_CREATOR')
          continue
        }

        const ticker = typeof payload.ticker === 'string' ? payload.ticker.trim().toUpperCase() : ''
        if (!TICKER_REGEX.test(ticker)) {
          rejectOp(creator, 'launch', 'INVALID_TICKER')
          continue
        }
        if (nextTokens[ticker]) {
          rejectOp(creator, 'launch', 'TICKER_ALREADY_EXISTS')
          continue
        }

        const name = typeof payload.name === 'string' ? payload.name.trim() : ''
        if (!name || name.length > 64) {
          rejectOp(creator, 'launch', 'INVALID_NAME')
          continue
        }

        let community: string | undefined
        if (payload.community !== undefined && payload.community !== '') {
          if (typeof payload.community !== 'string') {
            rejectOp(creator, 'launch', 'INVALID_COMMUNITY')
            continue
          }
          const normalizedCommunity = payload.community.trim().toLowerCase()
          if (validateUsername(normalizedCommunity) !== null) {
            rejectOp(creator, 'launch', 'INVALID_COMMUNITY')
            continue
          }
          community = normalizedCommunity
        }

        const burnBpsRaw = payload.burn_bps === undefined ? 100 : payload.burn_bps
        if (
          typeof burnBpsRaw !== 'number' ||
          !Number.isInteger(burnBpsRaw) ||
          burnBpsRaw < 0 ||
          burnBpsRaw > 1000
        ) {
          rejectOp(creator, 'launch', 'INVALID_BURN_BPS')
          continue
        }

        const graduationSteemWhole =
          payload.graduation_steem === undefined ? 50000 : payload.graduation_steem
        if (
          typeof graduationSteemWhole !== 'number' ||
          !Number.isInteger(graduationSteemWhole) ||
          graduationSteemWhole < 1
        ) {
          rejectOp(creator, 'launch', 'INVALID_GRADUATION_STEEM')
          continue
        }

        const graduationMillis = BigInt(graduationSteemWhole) * STEEM_PRECISION
        const curve = createInitialCurveState({
          initialVirtualSteem: CPMM_V1_PRESET.initialVirtualSteem,
          initialVirtualTokens: CPMM_V1_PRESET.initialVirtualTokens,
          curveTokens: CPMM_V1_PRESET.curveTokens,
          graduationSteem: graduationMillis
        })

        const description =
          typeof payload.description === 'string' && payload.description.trim()
            ? payload.description.trim().slice(0, 280)
            : undefined
        const image =
          typeof payload.image === 'string' && payload.image.trim()
            ? payload.image.trim()
            : undefined

        nextTokens[ticker] = {
          ticker,
          name,
          ...(description ? { description } : {}),
          ...(image ? { image } : {}),
          ...(community ? { community } : {}),
          creator,
          burnBps: burnBpsRaw,
          createdAtBlock: tx.blockNum,
          createdAtTimestamp: tx.timestamp,
          lpTokensReserved: CPMM_V1_PRESET.lpSupply,
          phase: 'curve',
          curve,
          amm: null,
          balances: {}
        }

        events.push({
          type: 'TOKEN_LAUNCHED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          ticker,
          name,
          creator,
          burnBps: burnBpsRaw,
          graduationSteem: graduationMillis,
          ...(community ? { community } : {})
        })
        continue
      }

      if (actionOp === 'sell') {
        if (op.required_auths.length !== 1 || op.required_posting_auths.length !== 0) {
          rejectOp(
            op.required_posting_auths[0] ?? op.required_auths[0] ?? '',
            'sell',
            'ACTIVE_AUTH_REQUIRED'
          )
          continue
        }
        const seller = op.required_auths[0]
        if (validateUsername(seller) !== null) {
          rejectOp(seller, 'sell', 'INVALID_SELLER')
          continue
        }

        const ticker = typeof payload.ticker === 'string' ? payload.ticker.trim().toUpperCase() : ''
        const token = TICKER_REGEX.test(ticker) ? nextTokens[ticker] : undefined
        if (!token) {
          rejectOp(seller, 'sell', 'TOKEN_NOT_FOUND')
          continue
        }

        const rawAmount = payload.amount ?? payload.tokens_in
        const amountStr = typeof rawAmount === 'string' ? rawAmount : String(rawAmount ?? '')
        if (!/^\d+$/.test(amountStr) || BigInt(amountStr) <= 0n) {
          rejectOp(seller, 'sell', 'INVALID_AMOUNT')
          continue
        }
        const tokensIn = BigInt(amountStr)

        let minSteemMillis: bigint
        try {
          minSteemMillis = parseSteemMillisFlexible(payload.min_steem_out ?? payload.min_out)
          if (minSteemMillis < 0n) throw new Error('negative')
        } catch {
          rejectOp(seller, 'sell', 'INVALID_MIN_STEEM_OUT')
          continue
        }

        const holderBalance = token.balances[seller] ?? 0n
        if (holderBalance < tokensIn) {
          rejectOp(seller, 'sell', 'INSUFFICIENT_BALANCE')
          continue
        }

        if (token.phase === 'amm' && token.amm) {
          let ammQuote
          try {
            ammQuote = quoteAmmSell(token.amm, tokensIn)
          } catch (err) {
            const reason =
              err instanceof SteemValidationError && err.reason
                ? err.reason.toUpperCase()
                : 'SELL_QUOTE_REJECTED'
            rejectOp(seller, 'sell', reason)
            continue
          }

          if (ammQuote.netSteemOut < minSteemMillis) {
            rejectOp(seller, 'sell', 'SLIPPAGE_EXCEEDED')
            continue
          }

          const mutableToken = getMutableToken(token.ticker)
          mutableToken.amm = ammQuote.nextState
          applyBalanceDelta(mutableToken.balances, seller, -tokensIn)

          events.push({
            type: 'TRADE_EXECUTED',
            blockNum: tx.blockNum,
            trxInBlock: tx.trxInBlock,
            opInTrx,
            trxId: tx.trxId,
            timestamp: tx.timestamp,
            phase: 'amm',
            side: 'sell',
            ticker: token.ticker,
            account: seller,
            steemGrossMillis: ammQuote.grossSteemOut,
            burnSteemMillis: ammQuote.burnMillis,
            steemNetMillis: ammQuote.netSteemOut,
            tokenAmount: tokensIn,
            virtualSteemAfter: ammQuote.nextState.reserveSteem,
            virtualTokensAfter: ammQuote.nextState.reserveTokens,
            realSteemAfter: ammQuote.nextState.reserveSteem,
            realTokensAfter: ammQuote.nextState.reserveTokens
          })

          events.push({
            type: 'PAYOUT_QUEUED',
            blockNum: tx.blockNum,
            trxInBlock: tx.trxInBlock,
            opInTrx,
            trxId: tx.trxId,
            timestamp: tx.timestamp,
            payoutId: `${tx.blockNum}:${tx.trxInBlock}:${opInTrx}:sell`,
            to: seller,
            ticker: token.ticker,
            amountMillis: ammQuote.netSteemOut,
            asset: millisteemToSteemString(ammQuote.netSteemOut),
            assetSymbol: 'STEEM',
            reason: 'SELL_PROCEEDS'
          })

          if (ammQuote.burnMillis > 0n) {
            events.push({
              type: 'PAYOUT_QUEUED',
              blockNum: tx.blockNum,
              trxInBlock: tx.trxInBlock,
              opInTrx,
              trxId: tx.trxId,
              timestamp: tx.timestamp,
              payoutId: `${tx.blockNum}:${tx.trxInBlock}:${opInTrx}:sell:burn`,
              to: cfg.burnAccount,
              ticker: token.ticker,
              amountMillis: ammQuote.burnMillis,
              asset: millisteemToSteemString(ammQuote.burnMillis),
              assetSymbol: 'STEEM',
              reason: 'SELL_BURN'
            })
          }
          continue
        }

        let quote
        try {
          quote = quoteSell(token.curve, tokensIn, { burnBps: token.burnBps })
        } catch (err) {
          const reason =
            err instanceof SteemValidationError && err.reason
              ? err.reason.toUpperCase()
              : 'SELL_QUOTE_REJECTED'
          rejectOp(seller, 'sell', reason)
          continue
        }

        if (quote.netSteemOut < minSteemMillis) {
          rejectOp(seller, 'sell', 'SLIPPAGE_EXCEEDED')
          continue
        }

        const mutableToken = getMutableToken(token.ticker)
        mutableToken.curve = quote.nextState
        applyBalanceDelta(mutableToken.balances, seller, -tokensIn)

        events.push({
          type: 'TRADE_EXECUTED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          phase: 'curve',
          side: 'sell',
          ticker: token.ticker,
          account: seller,
          steemGrossMillis: quote.grossSteemOut,
          burnSteemMillis: quote.burnSteem,
          steemNetMillis: quote.netSteemOut,
          tokenAmount: tokensIn,
          virtualSteemAfter: quote.nextState.virtualSteem,
          virtualTokensAfter: quote.nextState.virtualTokens,
          realSteemAfter: quote.nextState.realSteem,
          realTokensAfter: quote.nextState.realTokens
        })

        events.push({
          type: 'PAYOUT_QUEUED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          payoutId: `${tx.blockNum}:${tx.trxInBlock}:${opInTrx}:sell`,
          to: seller,
          ticker: token.ticker,
          amountMillis: quote.netSteemOut,
          asset: millisteemToSteemString(quote.netSteemOut),
          assetSymbol: 'STEEM',
          reason: 'SELL_PROCEEDS'
        })

        if (quote.burnSteem > 0n) {
          events.push({
            type: 'PAYOUT_QUEUED',
            blockNum: tx.blockNum,
            trxInBlock: tx.trxInBlock,
            opInTrx,
            trxId: tx.trxId,
            timestamp: tx.timestamp,
            payoutId: `${tx.blockNum}:${tx.trxInBlock}:${opInTrx}:sell:burn`,
            to: cfg.burnAccount,
            ticker: token.ticker,
            amountMillis: quote.burnSteem,
            asset: millisteemToSteemString(quote.burnSteem),
            assetSymbol: 'STEEM',
            reason: 'SELL_BURN'
          })
        }
        continue
      }

      if (actionOp === 'lp_remove') {
        if (op.required_auths.length !== 1 || op.required_posting_auths.length !== 0) {
          rejectOp(
            op.required_posting_auths[0] ?? op.required_auths[0] ?? '',
            'lp_remove',
            'ACTIVE_AUTH_REQUIRED'
          )
          continue
        }
        const provider = op.required_auths[0]
        if (validateUsername(provider) !== null) {
          rejectOp(provider, 'lp_remove', 'INVALID_PROVIDER')
          continue
        }
        if (provider === cfg.burnAccount) {
          rejectOp(provider, 'lp_remove', 'LOCKED_LIQUIDITY')
          continue
        }

        const ticker = typeof payload.ticker === 'string' ? payload.ticker.trim().toUpperCase() : ''
        const token = TICKER_REGEX.test(ticker) ? nextTokens[ticker] : undefined
        if (!token) {
          rejectOp(provider, 'lp_remove', 'TOKEN_NOT_FOUND')
          continue
        }
        if (token.phase !== 'amm' || !token.amm) {
          rejectOp(provider, 'lp_remove', 'AMM_NOT_ACTIVE')
          continue
        }

        const sharesStr =
          typeof payload.lp_shares === 'string'
            ? payload.lp_shares
            : String(payload.lp_shares ?? '')
        if (!/^\d+$/.test(sharesStr) || BigInt(sharesStr) <= 0n) {
          rejectOp(provider, 'lp_remove', 'INVALID_AMOUNT')
          continue
        }
        const lpShares = BigInt(sharesStr)

        let minSteemMillis = 0n
        try {
          if (payload.min_steem !== undefined) {
            minSteemMillis = parseSteemMillisFlexible(payload.min_steem)
            if (minSteemMillis < 0n) throw new Error('negative')
          }
        } catch {
          rejectOp(provider, 'lp_remove', 'INVALID_MIN_STEEM')
          continue
        }

        const minTokensStr = String(payload.min_tokens ?? '0')
        if (!/^\d+$/.test(minTokensStr)) {
          rejectOp(provider, 'lp_remove', 'INVALID_MIN_TOKENS')
          continue
        }
        const minTokens = BigInt(minTokensStr)

        const providerLp = token.amm.lpBalances[provider] ?? 0n
        if (providerLp < lpShares) {
          rejectOp(provider, 'lp_remove', 'INSUFFICIENT_LP_BALANCE')
          continue
        }

        let lpQuote
        try {
          lpQuote = quoteLpRemove(token.amm, lpShares)
        } catch (err) {
          const reason =
            err instanceof SteemValidationError && err.reason
              ? err.reason.toUpperCase()
              : 'LP_REMOVE_REJECTED'
          rejectOp(provider, 'lp_remove', reason)
          continue
        }

        if (lpQuote.steemOut < minSteemMillis || lpQuote.tokensOut < minTokens) {
          rejectOp(provider, 'lp_remove', 'SLIPPAGE_EXCEEDED')
          continue
        }

        const mutableToken = getMutableToken(token.ticker)
        const nextAmm = lpQuote.nextState
        applyBalanceDelta(nextAmm.lpBalances, provider, -lpShares)
        mutableToken.amm = nextAmm
        applyBalanceDelta(mutableToken.balances, provider, lpQuote.tokensOut)

        events.push({
          type: 'LP_REMOVED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          ticker: token.ticker,
          provider,
          lpSharesBurned: lpShares,
          steemOut: lpQuote.steemOut,
          tokensOut: lpQuote.tokensOut,
          reserveSteemAfter: nextAmm.reserveSteem,
          reserveTokensAfter: nextAmm.reserveTokens,
          totalLpSharesAfter: nextAmm.totalLpShares
        })

        events.push({
          type: 'PAYOUT_QUEUED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          payoutId: `${tx.blockNum}:${tx.trxInBlock}:${opInTrx}:lp_remove`,
          to: provider,
          ticker: token.ticker,
          amountMillis: lpQuote.steemOut,
          asset: millisteemToSteemString(lpQuote.steemOut),
          assetSymbol: 'STEEM',
          reason: 'LP_REMOVE'
        })
        continue
      }

      if (actionOp === 'lp_transfer') {
        if (op.required_auths.length !== 1 || op.required_posting_auths.length !== 0) {
          rejectOp(
            op.required_posting_auths[0] ?? op.required_auths[0] ?? '',
            'lp_transfer',
            'ACTIVE_AUTH_REQUIRED'
          )
          continue
        }
        const sender = op.required_auths[0]
        if (validateUsername(sender) !== null) {
          rejectOp(sender, 'lp_transfer', 'INVALID_SENDER')
          continue
        }
        if (sender === cfg.burnAccount) {
          rejectOp(sender, 'lp_transfer', 'LOCKED_LIQUIDITY')
          continue
        }

        const ticker = typeof payload.ticker === 'string' ? payload.ticker.trim().toUpperCase() : ''
        const token = TICKER_REGEX.test(ticker) ? nextTokens[ticker] : undefined
        if (!token) {
          rejectOp(sender, 'lp_transfer', 'TOKEN_NOT_FOUND')
          continue
        }
        if (token.phase !== 'amm' || !token.amm) {
          rejectOp(sender, 'lp_transfer', 'AMM_NOT_ACTIVE')
          continue
        }

        const to = typeof payload.to === 'string' ? payload.to.trim().toLowerCase() : ''
        if (validateUsername(to) !== null) {
          rejectOp(sender, 'lp_transfer', 'INVALID_RECIPIENT')
          continue
        }
        if (to === sender) {
          rejectOp(sender, 'lp_transfer', 'SELF_TRANSFER_NOT_ALLOWED')
          continue
        }

        const sharesStr =
          typeof payload.lp_shares === 'string'
            ? payload.lp_shares
            : String(payload.lp_shares ?? '')
        if (!/^\d+$/.test(sharesStr) || BigInt(sharesStr) <= 0n) {
          rejectOp(sender, 'lp_transfer', 'INVALID_AMOUNT')
          continue
        }
        const lpShares = BigInt(sharesStr)

        const senderLp = token.amm.lpBalances[sender] ?? 0n
        if (senderLp < lpShares) {
          rejectOp(sender, 'lp_transfer', 'INSUFFICIENT_LP_BALANCE')
          continue
        }

        const mutableToken = getMutableToken(token.ticker)
        applyBalanceDelta(mutableToken.amm!.lpBalances, sender, -lpShares)
        applyBalanceDelta(mutableToken.amm!.lpBalances, to, lpShares)

        events.push({
          type: 'LP_TRANSFERRED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          ticker: token.ticker,
          from: sender,
          to,
          lpShares
        })
        continue
      }

      if (actionOp === 'transfer') {
        if (op.required_auths.length !== 1 || op.required_posting_auths.length !== 0) {
          rejectOp(
            op.required_posting_auths[0] ?? op.required_auths[0] ?? '',
            'transfer',
            'ACTIVE_AUTH_REQUIRED'
          )
          continue
        }
        const sender = op.required_auths[0]
        if (validateUsername(sender) !== null) {
          rejectOp(sender, 'transfer', 'INVALID_SENDER')
          continue
        }

        const ticker = typeof payload.ticker === 'string' ? payload.ticker.trim().toUpperCase() : ''
        const token = TICKER_REGEX.test(ticker) ? nextTokens[ticker] : undefined
        if (!token) {
          rejectOp(sender, 'transfer', 'TOKEN_NOT_FOUND')
          continue
        }

        const to = typeof payload.to === 'string' ? payload.to.trim().toLowerCase() : ''
        if (validateUsername(to) !== null) {
          rejectOp(sender, 'transfer', 'INVALID_RECIPIENT')
          continue
        }
        if (to === sender) {
          rejectOp(sender, 'transfer', 'SELF_TRANSFER_NOT_ALLOWED')
          continue
        }

        const amountStr =
          typeof payload.amount === 'string' ? payload.amount : String(payload.amount ?? '')
        if (!/^\d+$/.test(amountStr) || BigInt(amountStr) <= 0n) {
          rejectOp(sender, 'transfer', 'INVALID_AMOUNT')
          continue
        }
        const amount = BigInt(amountStr)

        const senderBal = token.balances[sender] ?? 0n
        if (senderBal < amount) {
          rejectOp(sender, 'transfer', 'INSUFFICIENT_BALANCE')
          continue
        }

        const mutableToken = getMutableToken(token.ticker)
        applyBalanceDelta(mutableToken.balances, sender, -amount)
        applyBalanceDelta(mutableToken.balances, to, amount)

        events.push({
          type: 'TOKEN_TRANSFERRED',
          blockNum: tx.blockNum,
          trxInBlock: tx.trxInBlock,
          opInTrx,
          trxId: tx.trxId,
          timestamp: tx.timestamp,
          ticker: token.ticker,
          from: sender,
          to,
          amount
        })
        continue
      }

      rejectOp(
        op.required_auths[0] ?? op.required_posting_auths[0] ?? '',
        'custom_json',
        'UNKNOWN_ACTION'
      )
    }
  }

  return {
    state: {
      lastCursor: {
        blockNum: tx.blockNum,
        trxInBlock: tx.trxInBlock,
        trxId: tx.trxId,
        timestamp: tx.timestamp
      },
      tokens: nextTokens
    },
    events
  }
}
