import { SteemValidationError } from '../errors.js'
import { Asset, type NAIAsset } from '../helpers/Asset.js'
import { commentOptions, validateUsername } from '../helpers/utils.js'
import type { CommentOptionsOperation, CustomJsonOperation, TransferOperation } from '../types.js'
import { BPS_DENOMINATOR, divCeil, millisteemToSteemString, steemToMillisteem } from './math.js'
import { AMM_V1_PRESET } from './amm.js'

export const FORGE_PROTOCOL_ID = 'steemforge'
export const FORGE_POOL_ACCOUNT = 'steemforge.pool'
export const NULL_ACCOUNT = 'null'

export interface ForgeProtocolConfig {
  protocol: string
  poolAccount: string
  burnAccount: string
}

export const DEFAULT_FORGE_CONFIG: ForgeProtocolConfig = {
  protocol: FORGE_PROTOCOL_ID,
  poolAccount: FORGE_POOL_ACCOUNT,
  burnAccount: NULL_ACCOUNT
}

export function resolveForgeConfig(config?: Partial<ForgeProtocolConfig>): ForgeProtocolConfig {
  return {
    protocol: config?.protocol?.trim() || DEFAULT_FORGE_CONFIG.protocol,
    poolAccount: config?.poolAccount?.trim() || DEFAULT_FORGE_CONFIG.poolAccount,
    burnAccount: config?.burnAccount?.trim() || DEFAULT_FORGE_CONFIG.burnAccount
  }
}

export interface LaunchTokenParams {
  ticker: string
  name: string
  description?: string
  imageUrl?: string
  /** Optional community account (e.g. `hive-123456`) linked to this token */
  community?: string
  /** Burn rate in basis points (default: 100 = 1%, max: 1000 = 10%) */
  burnBps?: number
  /** Graduation target in whole STEEM (default: 50000) */
  graduationSteem?: number
}

export interface BuyTokenParams {
  /** Pool escrow account receiving the trade deposit (defaults to `config.poolAccount` / `'steemforge.pool'`) */
  poolAccount?: string
  ticker: string
  /** Total STEEM spent (e.g. `"10.000 STEEM"`, `10`, `Asset`, or NAI object) */
  steemAmount: string | number | Asset | NAIAsset
  /** Slippage guard: minimum token base units expected */
  minTokensOut: string | bigint | number
  /** Portion of steemAmount routed atomically to @null in bps (default: 100 for curve, 20 for AMM) */
  burnBps?: number
  /** Optional pool phase helper to infer default burnBps (`100` for `'curve'`, `20` for `'amm'`) */
  phase?: 'curve' | 'amm'
}

export interface SellTokenParams {
  ticker: string
  /** Token base units to sell */
  tokenAmount: string | bigint | number
  /** Slippage guard: minimum STEEM expected back */
  minSteemOut: string | number | Asset | NAIAsset
  /** Default false (uses Active authority for financial safety) */
  usePostingAuth?: boolean
}

export interface TransferTokenParams {
  ticker: string
  to: string
  /** Token base units to transfer */
  tokenAmount: string | bigint | number
}

export interface BeneficiaryHookParams {
  poolAccount: string
  /** Basis points routed to the SteemForge pool (e.g. 1000 = 10%) */
  poolWeightBps: number
  /** Optional additional direct @null burn weight in bps */
  nullBurnWeightBps?: number
  /** Any extra beneficiaries (e.g. frontend fee or co-authors) */
  extraBeneficiaries?: Array<{ account: string; weight: number }>
  maxAcceptedPayout?: string | Asset
  percentSteemDollars?: number
}

export interface ForgeBuyMemo {
  p: string
  op: 'buy'
  ticker: string
  min_out: string
}

export interface ForgeBurnMemo {
  p: string
  op: 'burn'
  ticker: string
}

export interface ForgeLpAddMemo {
  p: string
  op: 'lp_add'
  ticker: string
  max_tokens: string
  min_lp: string
}

export type ForgeMemoPayload = ForgeBuyMemo | ForgeBurnMemo | ForgeLpAddMemo

// --- Internal Validators ---

function assertAccount(account: string, field: string): void {
  const err = validateUsername(account)
  if (err) {
    throw new SteemValidationError(`Invalid ${field}: ${err}`, {
      field,
      value: account,
      reason: err
    })
  }
}

function assertTicker(ticker: string): string {
  if (typeof ticker !== 'string') {
    throw new SteemValidationError('Ticker must be a string', {
      field: 'ticker',
      value: ticker,
      reason: 'invalid_ticker'
    })
  }
  const normalized = ticker.trim().toUpperCase()
  if (!/^[A-Z0-9]{2,10}$/.test(normalized)) {
    throw new SteemValidationError('Ticker must be 2 to 10 uppercase alphanumeric characters', {
      field: 'ticker',
      value: ticker,
      reason: 'invalid_ticker'
    })
  }
  return normalized
}

function assertBps(value: number, field: string, max = 10000): void {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new SteemValidationError(`${field} must be an integer between 0 and ${max}`, {
      field,
      value,
      reason: 'invalid_bps'
    })
  }
}

// --- 1. Token Launch (custom_json) ---

export function buildLaunchOp(
  creator: string,
  params: LaunchTokenParams,
  config?: Partial<ForgeProtocolConfig>
): ['custom_json', CustomJsonOperation] {
  const cfg = resolveForgeConfig(config)
  assertAccount(creator, 'creator')
  const ticker = assertTicker(params.ticker)
  const name = params.name?.trim()
  if (!name || name.length > 64) {
    throw new SteemValidationError('Token name must be 1 to 64 characters', {
      field: 'name',
      value: params.name,
      reason: 'invalid_name'
    })
  }

  const burnBps = params.burnBps ?? 100
  assertBps(burnBps, 'burnBps', 1000)

  const graduationSteem = params.graduationSteem ?? 50000
  if (!Number.isFinite(graduationSteem) || Math.floor(graduationSteem) < 1) {
    throw new SteemValidationError('graduationSteem must be at least 1 STEEM', {
      field: 'graduationSteem',
      value: graduationSteem,
      reason: 'invalid_graduation'
    })
  }

  const payload: Record<string, any> = {
    op: 'launch',
    ticker,
    name,
    burn_bps: burnBps,
    graduation_steem: Math.floor(graduationSteem)
  }

  if (params.description) payload.description = params.description.trim().slice(0, 280)
  if (params.imageUrl) payload.image = params.imageUrl.trim()
  if (params.community) {
    const community = params.community.trim().toLowerCase()
    assertAccount(community, 'community')
    payload.community = community
  }

  return [
    'custom_json',
    {
      required_auths: [],
      required_posting_auths: [creator],
      id: cfg.protocol,
      json: JSON.stringify(payload)
    }
  ]
}

// --- 2. Atomic Buy + @null Burn (transfer array) ---

export function buildBuyOps(
  buyer: string,
  params: BuyTokenParams,
  config?: Partial<ForgeProtocolConfig>
): Array<['transfer', TransferOperation]> {
  const cfg = resolveForgeConfig(config)
  const poolAccount = params.poolAccount ?? cfg.poolAccount
  assertAccount(buyer, 'buyer')
  assertAccount(poolAccount, 'poolAccount')
  assertAccount(cfg.burnAccount, 'burnAccount')
  const ticker = assertTicker(params.ticker)

  const burnBps = params.burnBps ?? (params.phase === 'amm' ? AMM_V1_PRESET.burnBps : 100)
  assertBps(burnBps, 'burnBps', 1000)

  const totalMillis = steemToMillisteem(params.steemAmount)
  if (totalMillis < 1n) {
    throw new SteemValidationError('steemAmount must be at least 0.001 STEEM', {
      field: 'steemAmount',
      value: params.steemAmount,
      reason: 'amount_too_small'
    })
  }

  const minOutStr = String(params.minTokensOut)
  if (!/^\d+$/.test(minOutStr)) {
    throw new SteemValidationError(
      'minTokensOut must be a non-negative integer string, number, or bigint',
      {
        field: 'minTokensOut',
        value: params.minTokensOut,
        reason: 'invalid_min_out'
      }
    )
  }

  // Exact ceiling division matches quoteBuy burnSteem and ensures poolMillis + burnMillis === totalMillis
  const burnMillis = divCeil(totalMillis * BigInt(burnBps), BPS_DENOMINATOR)
  const poolMillis = totalMillis - burnMillis

  if (poolMillis < 1n) {
    throw new SteemValidationError('Pool deposit after burn must be at least 0.001 STEEM', {
      field: 'steemAmount',
      value: params.steemAmount,
      reason: 'amount_too_small'
    })
  }

  const buyMemo: ForgeBuyMemo = {
    p: cfg.protocol,
    op: 'buy',
    ticker,
    min_out: minOutStr
  }

  const ops: Array<['transfer', TransferOperation]> = [
    [
      'transfer',
      {
        from: buyer,
        to: poolAccount,
        amount: millisteemToSteemString(poolMillis),
        memo: JSON.stringify(buyMemo)
      }
    ]
  ]

  // Atomic @null burn in the same transaction
  if (burnMillis > 0n) {
    const burnMemo: ForgeBurnMemo = {
      p: cfg.protocol,
      op: 'burn',
      ticker
    }
    ops.push([
      'transfer',
      {
        from: buyer,
        to: cfg.burnAccount,
        amount: millisteemToSteemString(burnMillis),
        memo: JSON.stringify(burnMemo)
      }
    ])
  }

  return ops
}

// --- 3. Sell Intent (custom_json) ---

export function buildSellOp(
  seller: string,
  params: SellTokenParams,
  config?: Partial<ForgeProtocolConfig>
): ['custom_json', CustomJsonOperation] {
  const cfg = resolveForgeConfig(config)
  assertAccount(seller, 'seller')
  const ticker = assertTicker(params.ticker)

  const amountStr = String(params.tokenAmount)
  if (!/^\d+$/.test(amountStr) || BigInt(amountStr) <= 0n) {
    throw new SteemValidationError('tokenAmount must be a positive integer', {
      field: 'tokenAmount',
      value: params.tokenAmount,
      reason: 'invalid_amount'
    })
  }

  const minSteemMillis = steemToMillisteem(params.minSteemOut)
  if (minSteemMillis < 0n) {
    throw new SteemValidationError('minSteemOut cannot be negative', {
      field: 'minSteemOut',
      value: params.minSteemOut,
      reason: 'negative_amount'
    })
  }

  const payload = {
    op: 'sell',
    ticker,
    amount: amountStr,
    min_steem_out: millisteemToSteemString(minSteemMillis)
  }

  return [
    'custom_json',
    {
      required_auths: params.usePostingAuth ? [] : [seller],
      required_posting_auths: params.usePostingAuth ? [seller] : [],
      id: cfg.protocol,
      json: JSON.stringify(payload)
    }
  ]
}

// --- 4. P2P Token Transfer (custom_json) ---

export function buildTransferOp(
  from: string,
  params: TransferTokenParams,
  config?: Partial<ForgeProtocolConfig>
): ['custom_json', CustomJsonOperation] {
  const cfg = resolveForgeConfig(config)
  assertAccount(from, 'from')
  assertAccount(params.to, 'to')
  if (from === params.to) {
    throw new SteemValidationError('Cannot transfer tokens to self', {
      field: 'to',
      value: params.to,
      reason: 'self_transfer'
    })
  }
  const ticker = assertTicker(params.ticker)

  const amountStr = String(params.tokenAmount)
  if (!/^\d+$/.test(amountStr) || BigInt(amountStr) <= 0n) {
    throw new SteemValidationError('tokenAmount must be a positive integer', {
      field: 'tokenAmount',
      value: params.tokenAmount,
      reason: 'invalid_amount'
    })
  }

  const payload = {
    op: 'transfer',
    ticker,
    to: params.to,
    amount: amountStr
  }

  return [
    'custom_json',
    {
      required_auths: [from],
      required_posting_auths: [],
      id: cfg.protocol,
      json: JSON.stringify(payload)
    }
  ]
}

// --- 5. Post-Graduation AMM Liquidity Ops ---

export function buildLpAddOp(
  provider: string,
  ticker: string,
  steemMillis: bigint | string | number | Asset | NAIAsset,
  maxTokens: string | bigint | number,
  minLp: string | bigint | number = 1n,
  config?: Partial<ForgeProtocolConfig>
): ['transfer', TransferOperation] {
  const cfg = resolveForgeConfig(config)
  assertAccount(provider, 'provider')
  assertAccount(cfg.poolAccount, 'poolAccount')
  const normalizedTicker = assertTicker(ticker)

  const depositMillis =
    typeof steemMillis === 'bigint' ? steemMillis : steemToMillisteem(steemMillis)
  if (depositMillis < 1n) {
    throw new SteemValidationError('steemMillis must be at least 1 millisteem (0.001 STEEM)', {
      field: 'steemMillis',
      value: steemMillis,
      reason: 'amount_too_small'
    })
  }

  const maxTokensStr = String(maxTokens)
  if (!/^\d+$/.test(maxTokensStr) || BigInt(maxTokensStr) <= 0n) {
    throw new SteemValidationError('maxTokens must be a positive integer', {
      field: 'maxTokens',
      value: maxTokens,
      reason: 'invalid_amount'
    })
  }

  const minLpStr = String(minLp)
  if (!/^\d+$/.test(minLpStr) || BigInt(minLpStr) < 0n) {
    throw new SteemValidationError('minLp must be a non-negative integer', {
      field: 'minLp',
      value: minLp,
      reason: 'invalid_amount'
    })
  }

  const memo: ForgeLpAddMemo = {
    p: cfg.protocol,
    op: 'lp_add',
    ticker: normalizedTicker,
    max_tokens: maxTokensStr,
    min_lp: minLpStr
  }

  return [
    'transfer',
    {
      from: provider,
      to: cfg.poolAccount,
      amount: millisteemToSteemString(depositMillis),
      memo: JSON.stringify(memo)
    }
  ]
}

export function buildLpRemoveOp(
  provider: string,
  ticker: string,
  lpShares: string | bigint | number,
  minSteem: bigint | string | number | Asset | NAIAsset = 0n,
  minTokens: string | bigint | number = 0n,
  config?: Partial<ForgeProtocolConfig>
): ['custom_json', CustomJsonOperation] {
  const cfg = resolveForgeConfig(config)
  assertAccount(provider, 'provider')
  const normalizedTicker = assertTicker(ticker)

  const sharesStr = String(lpShares)
  if (!/^\d+$/.test(sharesStr) || BigInt(sharesStr) <= 0n) {
    throw new SteemValidationError('lpShares must be a positive integer', {
      field: 'lpShares',
      value: lpShares,
      reason: 'invalid_amount'
    })
  }

  const minSteemMillis = typeof minSteem === 'bigint' ? minSteem : steemToMillisteem(minSteem)
  if (minSteemMillis < 0n) {
    throw new SteemValidationError('minSteem cannot be negative', {
      field: 'minSteem',
      value: minSteem,
      reason: 'negative_amount'
    })
  }

  const minTokensStr = String(minTokens)
  if (!/^\d+$/.test(minTokensStr)) {
    throw new SteemValidationError('minTokens must be a non-negative integer', {
      field: 'minTokens',
      value: minTokens,
      reason: 'invalid_amount'
    })
  }

  return [
    'custom_json',
    {
      required_auths: [provider],
      required_posting_auths: [],
      id: cfg.protocol,
      json: JSON.stringify({
        op: 'lp_remove',
        ticker: normalizedTicker,
        lp_shares: sharesStr,
        min_steem: minSteemMillis.toString(),
        min_tokens: minTokensStr
      })
    }
  ]
}

export function buildLpTransferOp(
  from: string,
  to: string,
  ticker: string,
  lpShares: string | bigint | number,
  config?: Partial<ForgeProtocolConfig>
): ['custom_json', CustomJsonOperation] {
  const cfg = resolveForgeConfig(config)
  assertAccount(from, 'from')
  assertAccount(to, 'to')
  if (from === to) {
    throw new SteemValidationError('Cannot transfer LP shares to self', {
      field: 'to',
      value: to,
      reason: 'self_transfer'
    })
  }
  const normalizedTicker = assertTicker(ticker)

  const sharesStr = String(lpShares)
  if (!/^\d+$/.test(sharesStr) || BigInt(sharesStr) <= 0n) {
    throw new SteemValidationError('lpShares must be a positive integer', {
      field: 'lpShares',
      value: lpShares,
      reason: 'invalid_amount'
    })
  }

  return [
    'custom_json',
    {
      required_auths: [from],
      required_posting_auths: [],
      id: cfg.protocol,
      json: JSON.stringify({
        op: 'lp_transfer',
        ticker: normalizedTicker,
        to,
        lp_shares: sharesStr
      })
    }
  ]
}

// --- 4. Social Beneficiary Hook (comment_options) ---

export function buildBeneficiaryHook(
  author: string,
  permlink: string,
  params: BeneficiaryHookParams
): ['comment_options', CommentOptionsOperation] {
  assertAccount(author, 'author')
  assertAccount(params.poolAccount, 'poolAccount')

  if (!permlink || typeof permlink !== 'string' || !permlink.trim()) {
    throw new SteemValidationError('permlink must be a non-empty string', {
      field: 'permlink',
      value: permlink,
      reason: 'empty_permlink'
    })
  }

  assertBps(params.poolWeightBps, 'poolWeightBps', 10000)
  const nullBurnWeightBps = params.nullBurnWeightBps ?? 0
  assertBps(nullBurnWeightBps, 'nullBurnWeightBps', 10000)

  const merged = new Map<string, number>()
  const addBeneficiary = (account: string, weight: number) => {
    if (weight <= 0) return
    merged.set(account, (merged.get(account) ?? 0) + weight)
  }

  addBeneficiary(params.poolAccount, params.poolWeightBps)
  addBeneficiary(NULL_ACCOUNT, nullBurnWeightBps)

  for (const extra of params.extraBeneficiaries ?? []) {
    assertAccount(extra.account, 'extraBeneficiaries.account')
    assertBps(extra.weight, 'extraBeneficiaries.weight', 10000)
    addBeneficiary(extra.account, extra.weight)
  }

  let totalWeight = 0
  const beneficiaries: Array<{ account: string; weight: number }> = []
  for (const [account, weight] of merged.entries()) {
    totalWeight += weight
    beneficiaries.push({ account, weight })
  }

  if (totalWeight > 10000) {
    throw new SteemValidationError(
      `Total beneficiary weight (${totalWeight}) cannot exceed 10000`,
      {
        field: 'beneficiaries',
        value: totalWeight,
        reason: 'weight_exceeded'
      }
    )
  }

  // Reuses SDK's commentOptions helper (automatically sorts beneficiaries alphabetically)
  return commentOptions(author, permlink.trim(), {
    beneficiaries,
    max_accepted_payout: params.maxAcceptedPayout,
    percent_steem_dollars: params.percentSteemDollars
  })
}

// --- 5. Shared Memo Parser (Frontend + Indexer) ---

/**
 * Safely parses a SteemForge JSON transfer memo; returns `null` for non-SteemForge transfers.
 */
export function parseForgeMemo(
  memo: string,
  protocol: string = FORGE_PROTOCOL_ID
): ForgeMemoPayload | null {
  if (typeof memo !== 'string' || !memo.startsWith('{')) return null
  try {
    const parsed = JSON.parse(memo)
    if (!parsed || typeof parsed !== 'object' || parsed.p !== protocol) return null
    if (typeof parsed.ticker !== 'string') return null
    const ticker = parsed.ticker.trim().toUpperCase()
    if (!/^[A-Z0-9]{2,10}$/.test(ticker)) return null

    if (parsed.op === 'buy' && /^\d+$/.test(String(parsed.min_out ?? ''))) {
      return {
        p: protocol,
        op: 'buy',
        ticker,
        min_out: String(parsed.min_out)
      }
    }
    if (parsed.op === 'burn') {
      return {
        p: protocol,
        op: 'burn',
        ticker
      }
    }
    if (
      parsed.op === 'lp_add' &&
      /^\d+$/.test(String(parsed.max_tokens ?? '')) &&
      /^\d+$/.test(String(parsed.min_lp ?? '0'))
    ) {
      return {
        p: protocol,
        op: 'lp_add',
        ticker,
        max_tokens: String(parsed.max_tokens),
        min_lp: String(parsed.min_lp ?? '0')
      }
    }
    return null
  } catch {
    return null
  }
}
