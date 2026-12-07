import { SteemValidationError } from '../errors.js'
import { BPS_DENOMINATOR, TOKEN_PRECISION, divCeil, type CurveState } from './math.js'

export const AMM_V1_PRESET = {
  id: 'amm_v1',
  /** One-time 1.75% STEEM burn to `@null` at graduation for 0.00000000% price continuity */
  migrationBurnBps: 175,
  /** 0.30% LP fee retained inside AMM pool reserves on every swap */
  lpFeeBps: 30,
  /** 0.20% deflationary STEEM burn to `@null` on every AMM buy & sell */
  burnBps: 20,
  /** Minimum swap size in millisteem (0.010 STEEM) to prevent dust rounding */
  minSteemSwap: 10n,
  /** Minimum initial protocol-owned LP shares locked forever on migration */
  minLiquidityBurn: 1000n
} as const

export interface AmmPoolState {
  reserveSteem: bigint
  reserveTokens: bigint
  totalLpShares: bigint
  lockedLpShares: bigint
  burnedUnallocatedTokens: bigint
  lpBalances: Record<string, bigint>
}

export interface AmmFeeConfig {
  burnBps?: number
  lpFeeBps?: number
  minSteemSwap?: bigint
}

export interface MigrationConfig {
  migrationBurnBps?: number
  burnAccount?: string
  minLiquidityBurn?: bigint
}

export interface MigrationResult {
  migrationBurnSteem: bigint
  ammReserveSteem: bigint
  ammReserveTokens: bigint
  burnedUnallocatedTokens: bigint
  initialLpShares: bigint
  nextCurve: CurveState
  ammState: AmmPoolState
}

export interface AmmBuyQuote {
  grossSteemIn: bigint
  burnMillis: bigint
  poolDepositMillis: bigint
  lpFeeMillis: bigint
  effectiveSteemIn: bigint
  tokensOut: bigint
  priceImpactBps: number
  nextState: AmmPoolState
}

export interface AmmSellQuote {
  tokensIn: bigint
  lpFeeTokens: bigint
  effectiveTokensIn: bigint
  grossSteemOut: bigint
  burnMillis: bigint
  netSteemOut: bigint
  priceImpactBps: number
  nextState: AmmPoolState
}

export interface LpAddQuote {
  steemIn: bigint
  requiredTokens: bigint
  mintedLpShares: bigint
  nextState: AmmPoolState
}

export interface LpRemoveQuote {
  lpSharesBurned: bigint
  steemOut: bigint
  tokensOut: bigint
  nextState: AmmPoolState
}

/**
 * Exact integer floor square root (`floor(sqrt(n))`) using Newton's method in pure `BigInt`.
 */
export function bigIntSqrt(n: bigint): bigint {
  if (typeof n !== 'bigint' || n < 0n) {
    throw new SteemValidationError('bigIntSqrt input must be a non-negative bigint', {
      field: 'n',
      value: n,
      reason: 'negative_bigint'
    })
  }
  if (n < 2n) return n

  const bitLen = n.toString(2).length
  let x = 1n << BigInt((bitLen + 1) >> 1)
  let y = (x + n / x) >> 1n
  while (y < x) {
    x = y
    y = (x + n / x) >> 1n
  }
  return x
}

function assertPositiveBigInt(value: bigint, field: string): void {
  if (typeof value !== 'bigint' || value <= 0n) {
    throw new SteemValidationError(`${field} must be a positive bigint`, {
      field,
      value,
      reason: 'non_positive_bigint'
    })
  }
}

function assertAmmFees(config: AmmFeeConfig): {
  burnBps: bigint
  lpFeeBps: bigint
  minSteemSwap: bigint
} {
  const burn = config.burnBps ?? AMM_V1_PRESET.burnBps
  const lpFee = config.lpFeeBps ?? AMM_V1_PRESET.lpFeeBps
  const minSteemSwap = config.minSteemSwap ?? AMM_V1_PRESET.minSteemSwap

  if (!Number.isInteger(burn) || burn < 0 || burn > 1000) {
    throw new SteemValidationError('AMM burnBps must be an integer between 0 and 1000', {
      field: 'burnBps',
      value: burn,
      reason: 'invalid_bps'
    })
  }
  if (!Number.isInteger(lpFee) || lpFee < 0 || lpFee > 1000) {
    throw new SteemValidationError('AMM lpFeeBps must be an integer between 0 and 1000', {
      field: 'lpFeeBps',
      value: lpFee,
      reason: 'invalid_bps'
    })
  }
  if (burn + lpFee >= 10000) {
    throw new SteemValidationError('Combined AMM fees must be under 10000 bps', {
      field: 'burnBps',
      value: burn + lpFee,
      reason: 'invalid_bps'
    })
  }
  return {
    burnBps: BigInt(burn),
    lpFeeBps: BigInt(lpFee),
    minSteemSwap
  }
}

function assertAmmReserves(amm: AmmPoolState): void {
  if (amm.reserveSteem <= 0n || amm.reserveTokens <= 0n || amm.totalLpShares <= 0n) {
    throw new SteemValidationError('AMM pool reserves and LP supply must be positive', {
      field: 'amm',
      reason: 'invalid_reserves'
    })
  }
}

function cloneAmmState(
  amm: AmmPoolState,
  overrides: Partial<Pick<AmmPoolState, 'reserveSteem' | 'reserveTokens' | 'totalLpShares'>>
): AmmPoolState {
  return {
    reserveSteem: overrides.reserveSteem ?? amm.reserveSteem,
    reserveTokens: overrides.reserveTokens ?? amm.reserveTokens,
    totalLpShares: overrides.totalLpShares ?? amm.totalLpShares,
    lockedLpShares: amm.lockedLpShares,
    burnedUnallocatedTokens: amm.burnedUnallocatedTokens,
    lpBalances: { ...amm.lpBalances }
  }
}

/**
 * Transitions a graduated bonding curve deterministically into an in-protocol AMM (`amm_v1`).
 * Burns `migrationBurnBps` (default 175 = 1.75%) to `@null` for exact terminal price continuity
 * and locks initial LP shares forever to `burnAccount` (`'null'`).
 */
export function migrateCurveToAmm(
  curve: CurveState,
  lpSupply: bigint,
  config: MigrationConfig = {}
): MigrationResult {
  const migrationBurnBps = config.migrationBurnBps ?? AMM_V1_PRESET.migrationBurnBps
  const burnAccount = config.burnAccount?.trim() || 'null'
  const minLiquidityBurn = config.minLiquidityBurn ?? AMM_V1_PRESET.minLiquidityBurn

  if (!Number.isInteger(migrationBurnBps) || migrationBurnBps < 0 || migrationBurnBps >= 5000) {
    throw new SteemValidationError('migrationBurnBps must be an integer between 0 and 4999', {
      field: 'migrationBurnBps',
      value: migrationBurnBps,
      reason: 'invalid_bps'
    })
  }
  if (curve.virtualSteem <= 0n || curve.virtualTokens <= 0n || curve.realSteem <= 0n) {
    throw new SteemValidationError('Cannot migrate curve without positive STEEM reserves', {
      field: 'curve.realSteem',
      value: curve.realSteem,
      reason: 'invalid_reserves'
    })
  }
  if (lpSupply < 0n || curve.realTokens < 0n) {
    throw new SteemValidationError('Token reserves during migration cannot be negative', {
      field: 'lpSupply',
      value: lpSupply,
      reason: 'invalid_reserves'
    })
  }

  const migrationBurnSteem = divCeil(curve.realSteem * BigInt(migrationBurnBps), BPS_DENOMINATOR)
  const ammReserveSteem = curve.realSteem - migrationBurnSteem
  if (ammReserveSteem <= 0n) {
    throw new SteemValidationError('Insufficient STEEM after migration burn', {
      field: 'ammReserveSteem',
      value: ammReserveSteem,
      reason: 'insufficient_liquidity'
    })
  }

  const idealAmmTokens = (ammReserveSteem * curve.virtualTokens) / curve.virtualSteem
  const availableTokens = curve.realTokens + lpSupply
  const ammReserveTokens = idealAmmTokens < availableTokens ? idealAmmTokens : availableTokens
  const burnedUnallocatedTokens = availableTokens - ammReserveTokens

  if (ammReserveTokens <= 0n) {
    throw new SteemValidationError('Calculated initial AMM token reserve must be positive', {
      field: 'ammReserveTokens',
      value: ammReserveTokens,
      reason: 'insufficient_liquidity'
    })
  }

  const initialLpShares = bigIntSqrt(ammReserveSteem * ammReserveTokens)
  if (initialLpShares < minLiquidityBurn) {
    throw new SteemValidationError('Initial AMM LP liquidity is below minimum threshold', {
      field: 'initialLpShares',
      value: initialLpShares,
      reason: 'insufficient_liquidity'
    })
  }

  const nextCurve: CurveState = {
    virtualSteem: curve.virtualSteem,
    virtualTokens: curve.virtualTokens,
    realSteem: 0n,
    realTokens: 0n,
    graduationSteem: curve.graduationSteem,
    graduated: true
  }

  const ammState: AmmPoolState = {
    reserveSteem: ammReserveSteem,
    reserveTokens: ammReserveTokens,
    totalLpShares: initialLpShares,
    lockedLpShares: initialLpShares,
    burnedUnallocatedTokens,
    lpBalances: {
      [burnAccount]: initialLpShares
    }
  }

  return {
    migrationBurnSteem,
    ammReserveSteem,
    ammReserveTokens,
    burnedUnallocatedTokens,
    initialLpShares,
    nextCurve,
    ammState
  }
}

/**
 * Quotes an AMM buy given total gross STEEM spent (`burnMillis` to `@null` + `poolDepositMillis` to pool).
 */
export function quoteAmmBuy(
  amm: AmmPoolState,
  grossSteemIn: bigint,
  config: AmmFeeConfig = {}
): AmmBuyQuote {
  assertAmmReserves(amm)
  assertPositiveBigInt(grossSteemIn, 'grossSteemIn')
  const { burnBps, lpFeeBps, minSteemSwap } = assertAmmFees(config)

  if (grossSteemIn < minSteemSwap) {
    throw new SteemValidationError(
      `AMM buy ${grossSteemIn.toString()} is below minimum ${minSteemSwap.toString()} millisteem`,
      { field: 'grossSteemIn', value: grossSteemIn, reason: 'amount_too_small' }
    )
  }

  const burnMillis = divCeil(grossSteemIn * burnBps, BPS_DENOMINATOR)
  const poolDepositMillis = grossSteemIn - burnMillis
  const lpFeeMillis = divCeil(poolDepositMillis * lpFeeBps, BPS_DENOMINATOR)
  const effectiveSteemIn = poolDepositMillis - lpFeeMillis

  if (effectiveSteemIn <= 0n) {
    throw new SteemValidationError('Effective STEEM input after fees must be positive', {
      field: 'grossSteemIn',
      value: grossSteemIn,
      reason: 'amount_too_small'
    })
  }

  const k = amm.reserveSteem * amm.reserveTokens
  const nextTokens = divCeil(k, amm.reserveSteem + effectiveSteemIn)
  const tokensOut = amm.reserveTokens - nextTokens

  if (tokensOut <= 0n || nextTokens <= 0n) {
    throw new SteemValidationError('AMM buy is too small to output at least 1 token unit', {
      field: 'grossSteemIn',
      value: grossSteemIn,
      reason: 'amount_too_small'
    })
  }

  const ratioBps =
    (effectiveSteemIn * amm.reserveTokens * BPS_DENOMINATOR) / (tokensOut * amm.reserveSteem)
  const priceImpactBps = Number(ratioBps > BPS_DENOMINATOR ? ratioBps - BPS_DENOMINATOR : 0n)

  return {
    grossSteemIn,
    burnMillis,
    poolDepositMillis,
    lpFeeMillis,
    effectiveSteemIn,
    tokensOut,
    priceImpactBps,
    nextState: cloneAmmState(amm, {
      reserveSteem: amm.reserveSteem + poolDepositMillis,
      reserveTokens: nextTokens
    })
  }
}

/**
 * Quotes an AMM sell given `tokensIn`, taking `lpFeeBps` on token input and `burnBps` on STEEM output.
 */
export function quoteAmmSell(
  amm: AmmPoolState,
  tokensIn: bigint,
  config: AmmFeeConfig = {}
): AmmSellQuote {
  assertAmmReserves(amm)
  assertPositiveBigInt(tokensIn, 'tokensIn')
  const { burnBps, lpFeeBps } = assertAmmFees(config)

  const lpFeeTokens = divCeil(tokensIn * lpFeeBps, BPS_DENOMINATOR)
  const effectiveTokensIn = tokensIn - lpFeeTokens
  if (effectiveTokensIn <= 0n) {
    throw new SteemValidationError('tokensIn after LP fee must be positive', {
      field: 'tokensIn',
      value: tokensIn,
      reason: 'amount_too_small'
    })
  }

  const k = amm.reserveSteem * amm.reserveTokens
  const nextSteemReserve = divCeil(k, amm.reserveTokens + effectiveTokensIn)
  const grossSteemOut = amm.reserveSteem - nextSteemReserve

  if (grossSteemOut <= 0n || nextSteemReserve <= 0n) {
    throw new SteemValidationError('tokensIn is too small to return at least 1 millisteem', {
      field: 'tokensIn',
      value: tokensIn,
      reason: 'amount_too_small'
    })
  }

  const burnMillis = divCeil(grossSteemOut * burnBps, BPS_DENOMINATOR)
  const netSteemOut = grossSteemOut - burnMillis
  if (netSteemOut <= 0n) {
    throw new SteemValidationError('netSteemOut after AMM burn must be at least 1 millisteem', {
      field: 'tokensIn',
      value: tokensIn,
      reason: 'amount_too_small'
    })
  }

  const ratioBps =
    (grossSteemOut * amm.reserveTokens * BPS_DENOMINATOR) / (effectiveTokensIn * amm.reserveSteem)
  const priceImpactBps = Number(BPS_DENOMINATOR > ratioBps ? BPS_DENOMINATOR - ratioBps : 0n)

  return {
    tokensIn,
    lpFeeTokens,
    effectiveTokensIn,
    grossSteemOut,
    burnMillis,
    netSteemOut,
    priceImpactBps,
    nextState: cloneAmmState(amm, {
      reserveSteem: nextSteemReserve,
      reserveTokens: amm.reserveTokens + tokensIn
    })
  }
}

/**
 * Quotes proportional LP addition matching the current AMM ratio (`requiredTokens` rounded up).
 */
export function quoteLpAdd(amm: AmmPoolState, steemDepositMillis: bigint): LpAddQuote {
  assertAmmReserves(amm)
  assertPositiveBigInt(steemDepositMillis, 'steemDepositMillis')

  const requiredTokens = divCeil(steemDepositMillis * amm.reserveTokens, amm.reserveSteem)
  const shareFromSteem = (steemDepositMillis * amm.totalLpShares) / amm.reserveSteem
  const shareFromTokens = (requiredTokens * amm.totalLpShares) / amm.reserveTokens
  const mintedLpShares = shareFromSteem < shareFromTokens ? shareFromSteem : shareFromTokens

  if (requiredTokens <= 0n || mintedLpShares <= 0n) {
    throw new SteemValidationError('Deposit is too small to mint at least 1 LP share', {
      field: 'steemDepositMillis',
      value: steemDepositMillis,
      reason: 'amount_too_small'
    })
  }

  return {
    steemIn: steemDepositMillis,
    requiredTokens,
    mintedLpShares,
    nextState: cloneAmmState(amm, {
      reserveSteem: amm.reserveSteem + steemDepositMillis,
      reserveTokens: amm.reserveTokens + requiredTokens,
      totalLpShares: amm.totalLpShares + mintedLpShares
    })
  }
}

/**
 * Quotes proportional LP share redemption (`steemOut` and `tokensOut` floored down).
 * Locked protocol-owned LP shares cannot be burned.
 */
export function quoteLpRemove(amm: AmmPoolState, lpSharesToBurn: bigint): LpRemoveQuote {
  assertAmmReserves(amm)
  assertPositiveBigInt(lpSharesToBurn, 'lpSharesToBurn')

  const unlockedShares = amm.totalLpShares - amm.lockedLpShares
  if (lpSharesToBurn > unlockedShares) {
    throw new SteemValidationError('Cannot burn locked protocol-owned LP shares', {
      field: 'lpSharesToBurn',
      value: lpSharesToBurn,
      reason: 'locked_liquidity'
    })
  }

  const steemOut = (lpSharesToBurn * amm.reserveSteem) / amm.totalLpShares
  const tokensOut = (lpSharesToBurn * amm.reserveTokens) / amm.totalLpShares

  if (steemOut < 1n || tokensOut <= 0n) {
    throw new SteemValidationError('LP burn too small to withdraw at least 1 millisteem', {
      field: 'lpSharesToBurn',
      value: lpSharesToBurn,
      reason: 'amount_too_small'
    })
  }

  return {
    lpSharesBurned: lpSharesToBurn,
    steemOut,
    tokensOut,
    nextState: cloneAmmState(amm, {
      reserveSteem: amm.reserveSteem - steemOut,
      reserveTokens: amm.reserveTokens - tokensOut,
      totalLpShares: amm.totalLpShares - lpSharesToBurn
    })
  }
}

/** Spot price in millisteem per 1 full token (`tokenScale = 1000000n` for 6-decimal tokens). */
export function getAmmSpotPriceMillis(amm: AmmPoolState, tokenScale = TOKEN_PRECISION): bigint {
  if (amm.reserveTokens <= 0n) return 0n
  return (amm.reserveSteem * tokenScale) / amm.reserveTokens
}
