import { SteemValidationError } from '../errors.js'
import { Asset, type NAIAsset } from '../helpers/Asset.js'

export const BPS_DENOMINATOR = 10000n
/** 1.000 STEEM = 1000 millisteem (Steem Layer-1 native 3-decimal STEEM precision) */
export const STEEM_PRECISION = 1000n
/** Token base-unit scale: 1.000000 token = 10^6 base units */
export const TOKEN_DECIMALS = 6
export const TOKEN_PRECISION = 1000000n

/** Canonical SteemForge constant-product (`cpmm_v1`) curve parameters in millisteem and 6-decimal token base units */
export const CPMM_V1_PRESET = {
  id: 'cpmm_v1',
  totalSupply: 1000000000000000n,
  curveTokens: 800000000000000n,
  lpSupply: 200000000000000n,
  initialVirtualSteem: 1500000n,
  initialVirtualTokens: 1073000000000000n,
  graduationSteem: 50000000n
} as const

export interface CurveState {
  /** Total effective STEEM reserve (initial virtual offset + realSteem) in millisteem */
  virtualSteem: bigint
  /** Total effective token reserve (initial virtual offset + realTokens) in base units */
  virtualTokens: bigint
  /** Actual STEEM held in the L1 pool account in millisteem */
  realSteem: bigint
  /** Actual token base units remaining on the bonding curve */
  realTokens: bigint
  /** Target realSteem in millisteem required to graduate to L1 AMM */
  graduationSteem: bigint
  /** True once realSteem >= graduationSteem or realTokens === 0n */
  graduated: boolean
}

export interface CurveFeeConfig {
  /** Portion burned to @null in basis points (default: 100 = 1%, max: 1000 = 10%) */
  burnBps?: number
  /** Optional protocol/creator fee in basis points (default: 0, max: 1000 = 10%) */
  protocolFeeBps?: number
}

export interface BuyQuote {
  grossSteemIn: bigint
  burnSteem: bigint
  protocolFeeSteem: bigint
  netSteemIn: bigint
  tokensOut: bigint
  /** Excess STEEM refunded if the buy crosses the graduation threshold */
  refundSteem: bigint
  priceImpactBps: number
  willGraduate: boolean
  nextState: CurveState
}

export interface SellQuote {
  tokensIn: bigint
  grossSteemOut: bigint
  burnSteem: bigint
  protocolFeeSteem: bigint
  netSteemOut: bigint
  priceImpactBps: number
  nextState: CurveState
}

export interface GraduationStatus {
  graduated: boolean
  realSteem: bigint
  graduationSteem: bigint
  remainingSteem: bigint
  /** Progress from 0 to 10000 (10000 = 100.00%) */
  progressBps: number
}

// --- Precision Conversion Helpers ---

/**
 * Converts a STEEM amount (`"10.000 STEEM"`, `10`, `Asset`, or NAI object) into exact
 * integer millisteem (`bigint`) without floating-point drift on string inputs.
 */
export function steemToMillisteem(value: string | number | Asset | NAIAsset): bigint {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    const parts = trimmed.split(/\s+/)
    if (parts.length !== 2 || parts[1] !== 'STEEM' || !/^-?\d+(?:\.\d{1,3})?$/.test(parts[0])) {
      throw new SteemValidationError(`Invalid STEEM asset string: '${value}'`, {
        field: 'steemAmount',
        value,
        reason: 'invalid_asset'
      })
    }
    const neg = parts[0].startsWith('-')
    const rawNum = neg ? parts[0].slice(1) : parts[0]
    const [whole, frac = ''] = rawNum.split('.')
    const millis = BigInt(whole) * STEEM_PRECISION + BigInt(frac.padEnd(3, '0'))
    return neg ? -millis : millis
  }

  let asset: Asset
  try {
    asset = Asset.from(value, 'STEEM')
  } catch (cause) {
    throw new SteemValidationError(`Invalid STEEM amount: ${String(value)}`, {
      field: 'steemAmount',
      value,
      reason: 'invalid_asset',
      cause
    })
  }
  return BigInt(Math.round(asset.amount * 1000))
}

/**
 * Formats integer millisteem (`bigint`) into a canonical Steem asset string (e.g. `"9.900 STEEM"`).
 */
export function millisteemToSteemString(millisteem: bigint): string {
  if (typeof millisteem !== 'bigint') {
    throw new SteemValidationError('millisteem must be a bigint', {
      field: 'millisteem',
      value: millisteem,
      reason: 'invalid_type'
    })
  }
  const neg = millisteem < 0n
  const abs = neg ? -millisteem : millisteem
  const whole = abs / STEEM_PRECISION
  const frac = (abs % STEEM_PRECISION).toString().padStart(3, '0')
  return `${neg ? '-' : ''}${whole}.${frac} STEEM`
}

// --- Internal Helpers ---

/** Ceiling integer division for non-negative bigints (`0n` numerator yields `0n`). */
export function divCeil(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n) {
    throw new SteemValidationError('Numerator must be non-negative', {
      field: 'numerator',
      value: numerator,
      reason: 'negative_bigint'
    })
  }
  if (denominator <= 0n) {
    throw new SteemValidationError('Division by non-positive denominator', {
      field: 'denominator',
      value: denominator,
      reason: 'invalid_denominator'
    })
  }
  if (numerator === 0n) return 0n
  return (numerator + denominator - 1n) / denominator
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

function assertFeeConfig(config: CurveFeeConfig): { burnBps: bigint; feeBps: bigint } {
  const burn = config.burnBps ?? 100
  const fee = config.protocolFeeBps ?? 0

  if (!Number.isInteger(burn) || burn < 0 || burn > 1000) {
    throw new SteemValidationError('burnBps must be an integer between 0 and 1000', {
      field: 'burnBps',
      value: burn,
      reason: 'invalid_bps'
    })
  }
  if (!Number.isInteger(fee) || fee < 0 || fee > 1000) {
    throw new SteemValidationError('protocolFeeBps must be an integer between 0 and 1000', {
      field: 'protocolFeeBps',
      value: fee,
      reason: 'invalid_bps'
    })
  }
  if (burn + fee >= 10000) {
    throw new SteemValidationError('Combined burnBps and protocolFeeBps must be under 10000', {
      field: 'burnBps',
      value: burn + fee,
      reason: 'invalid_bps'
    })
  }

  return { burnBps: BigInt(burn), feeBps: BigInt(fee) }
}

function assertCurveActive(state: CurveState): void {
  if (state.graduated || state.realSteem >= state.graduationSteem || state.realTokens <= 0n) {
    throw new SteemValidationError('Bonding curve has already graduated to AMM', {
      field: 'graduated',
      value: true,
      reason: 'curve_graduated'
    })
  }
  if (state.virtualSteem <= 0n || state.virtualTokens <= 0n) {
    throw new SteemValidationError('Invalid curve reserves: virtual reserves must be positive', {
      field: 'virtualSteem',
      value: state.virtualSteem,
      reason: 'invalid_reserves'
    })
  }
}

// --- 1. Curve Initialization ---

export function createInitialCurveState(
  params: Partial<{
    initialVirtualSteem: bigint
    initialVirtualTokens: bigint
    curveTokens: bigint
    graduationSteem: bigint
  }> = {}
): CurveState {
  const initialVirtualSteem = params.initialVirtualSteem ?? CPMM_V1_PRESET.initialVirtualSteem
  const initialVirtualTokens = params.initialVirtualTokens ?? CPMM_V1_PRESET.initialVirtualTokens
  const curveTokens = params.curveTokens ?? CPMM_V1_PRESET.curveTokens
  const graduationSteem = params.graduationSteem ?? CPMM_V1_PRESET.graduationSteem

  assertPositiveBigInt(initialVirtualSteem, 'initialVirtualSteem')
  assertPositiveBigInt(initialVirtualTokens, 'initialVirtualTokens')
  assertPositiveBigInt(curveTokens, 'curveTokens')
  assertPositiveBigInt(graduationSteem, 'graduationSteem')

  if (initialVirtualTokens <= curveTokens) {
    throw new SteemValidationError('initialVirtualTokens must exceed curveTokens', {
      field: 'initialVirtualTokens',
      value: initialVirtualTokens,
      reason: 'invalid_reserves'
    })
  }

  return {
    virtualSteem: initialVirtualSteem,
    virtualTokens: initialVirtualTokens,
    realSteem: 0n,
    realTokens: curveTokens,
    graduationSteem,
    graduated: false
  }
}

// --- 2. Constant-Product Buy Quote (with @null Burn & Graduation Cap) ---

export function quoteBuy(
  state: CurveState,
  grossSteemIn: bigint,
  config: CurveFeeConfig = {}
): BuyQuote {
  assertCurveActive(state)
  assertPositiveBigInt(grossSteemIn, 'grossSteemIn')
  const { burnBps, feeBps } = assertFeeConfig(config)

  const burnSteem = divCeil(grossSteemIn * burnBps, BPS_DENOMINATOR)
  const protocolFeeSteem = divCeil(grossSteemIn * feeBps, BPS_DENOMINATOR)
  let netSteemIn = grossSteemIn - burnSteem - protocolFeeSteem

  if (netSteemIn <= 0n) {
    throw new SteemValidationError('netSteemIn after burn and fees must be at least 1 millisteem', {
      field: 'grossSteemIn',
      value: grossSteemIn,
      reason: 'amount_too_small'
    })
  }

  // Cap netSteemIn at remaining graduation target so excess STEEM is deterministically refunded
  let refundSteem = 0n
  const remainingToGraduate = state.graduationSteem - state.realSteem
  if (netSteemIn > remainingToGraduate) {
    refundSteem = netSteemIn - remainingToGraduate
    netSteemIn = remainingToGraduate
  }

  const k = state.virtualSteem * state.virtualTokens
  let newVirtualSteem = state.virtualSteem + netSteemIn
  // Ceiling division ensures newVirtualSteem * newVirtualTokens >= k (prevents dust-rounding drain)
  const newVirtualTokens = divCeil(k, newVirtualSteem)
  let tokensOut = state.virtualTokens - newVirtualTokens

  if (tokensOut > state.realTokens) {
    tokensOut = state.realTokens
    // Refund any STEEM beyond the minimum required to purchase all remaining realTokens
    const requiredNetSteem = divCeil(k, state.virtualTokens - tokensOut) - state.virtualSteem
    const cappedNetSteem = requiredNetSteem > 0n ? requiredNetSteem : 0n
    if (netSteemIn > cappedNetSteem) {
      refundSteem += netSteemIn - cappedNetSteem
      netSteemIn = cappedNetSteem
      newVirtualSteem = state.virtualSteem + netSteemIn
    }
  }

  if (tokensOut <= 0n) {
    throw new SteemValidationError(
      'grossSteemIn is too small to purchase at least 1 token base unit',
      {
        field: 'grossSteemIn',
        value: grossSteemIn,
        reason: 'amount_too_small'
      }
    )
  }

  const nextRealSteem = state.realSteem + netSteemIn
  const nextRealTokens = state.realTokens - tokensOut
  const willGraduate = nextRealSteem >= state.graduationSteem || nextRealTokens === 0n

  let priceImpactBps = 0
  if (tokensOut > 0n) {
    const ratioBps =
      (netSteemIn * state.virtualTokens * BPS_DENOMINATOR) / (tokensOut * state.virtualSteem)
    priceImpactBps = Number(ratioBps > BPS_DENOMINATOR ? ratioBps - BPS_DENOMINATOR : 0n)
  }

  return {
    grossSteemIn,
    burnSteem,
    protocolFeeSteem,
    netSteemIn,
    tokensOut,
    refundSteem,
    priceImpactBps,
    willGraduate,
    nextState: {
      virtualSteem: newVirtualSteem,
      virtualTokens: state.virtualTokens - tokensOut,
      realSteem: nextRealSteem,
      realTokens: nextRealTokens,
      graduationSteem: state.graduationSteem,
      graduated: willGraduate
    }
  }
}

// --- 3. Constant-Product Sell Quote (with @null Burn) ---

export function quoteSell(
  state: CurveState,
  tokensIn: bigint,
  config: CurveFeeConfig = {}
): SellQuote {
  assertCurveActive(state)
  assertPositiveBigInt(tokensIn, 'tokensIn')
  if (state.realSteem <= 0n) {
    throw new SteemValidationError('Insufficient real STEEM liquidity on curve', {
      field: 'realSteem',
      value: state.realSteem,
      reason: 'insufficient_liquidity'
    })
  }
  const { burnBps, feeBps } = assertFeeConfig(config)

  const k = state.virtualSteem * state.virtualTokens
  const newVirtualTokens = state.virtualTokens + tokensIn
  // Ceiling division favors pool solvency by at most 1 millisteem
  const newVirtualSteem = divCeil(k, newVirtualTokens)
  const grossSteemOut = state.virtualSteem - newVirtualSteem

  if (grossSteemOut <= 0n) {
    throw new SteemValidationError('tokensIn is too small to return at least 1 millisteem', {
      field: 'tokensIn',
      value: tokensIn,
      reason: 'amount_too_small'
    })
  }
  if (grossSteemOut > state.realSteem) {
    throw new SteemValidationError('Sell output exceeds available real STEEM liquidity on curve', {
      field: 'tokensIn',
      value: tokensIn,
      reason: 'insufficient_liquidity'
    })
  }

  const burnSteem = divCeil(grossSteemOut * burnBps, BPS_DENOMINATOR)
  const protocolFeeSteem = divCeil(grossSteemOut * feeBps, BPS_DENOMINATOR)
  const netSteemOut = grossSteemOut - burnSteem - protocolFeeSteem

  if (netSteemOut <= 0n) {
    throw new SteemValidationError(
      'netSteemOut after burn and fees must be at least 1 millisteem',
      {
        field: 'tokensIn',
        value: tokensIn,
        reason: 'amount_too_small'
      }
    )
  }

  let priceImpactBps = 0
  if (grossSteemOut > 0n) {
    const ratioBps =
      (grossSteemOut * state.virtualTokens * BPS_DENOMINATOR) / (tokensIn * state.virtualSteem)
    priceImpactBps = Number(BPS_DENOMINATOR > ratioBps ? BPS_DENOMINATOR - ratioBps : 0n)
  }

  return {
    tokensIn,
    grossSteemOut,
    burnSteem,
    protocolFeeSteem,
    netSteemOut,
    priceImpactBps,
    nextState: {
      virtualSteem: state.virtualSteem - grossSteemOut,
      virtualTokens: newVirtualTokens,
      realSteem: state.realSteem - grossSteemOut,
      realTokens: state.realTokens + tokensIn,
      graduationSteem: state.graduationSteem,
      graduated: false
    }
  }
}

// --- 4. Slippage, Spot Price & Graduation Helpers ---

/** Returns minimum acceptable output after subtracting `slippageBps` (e.g. 150 = 1.50%). */
export function applySlippage(expectedOut: bigint, slippageBps: number): bigint {
  if (expectedOut <= 0n) return 0n
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10000) {
    throw new SteemValidationError('slippageBps must be an integer between 0 and 9999', {
      field: 'slippageBps',
      value: slippageBps,
      reason: 'invalid_bps'
    })
  }
  return (expectedOut * (BPS_DENOMINATOR - BigInt(slippageBps))) / BPS_DENOMINATOR
}

/** Spot price in millisteem per 1 full token (default `tokenScale = 1000000n` for 6-decimal tokens). */
export function getSpotPriceMillis(state: CurveState, tokenScale = 1000000n): bigint {
  if (state.virtualTokens <= 0n) return 0n
  return (state.virtualSteem * tokenScale) / state.virtualTokens
}

export function getGraduationStatus(state: CurveState): GraduationStatus {
  const remainingSteem =
    state.graduationSteem > state.realSteem ? state.graduationSteem - state.realSteem : 0n

  const rawProgress =
    state.graduationSteem > 0n
      ? (state.realSteem * BPS_DENOMINATOR) / state.graduationSteem
      : BPS_DENOMINATOR

  const progressBps = Number(rawProgress > BPS_DENOMINATOR ? BPS_DENOMINATOR : rawProgress)

  return {
    graduated: state.graduated || remainingSteem === 0n || state.realTokens <= 0n,
    realSteem: state.realSteem,
    graduationSteem: state.graduationSteem,
    remainingSteem,
    progressBps
  }
}
