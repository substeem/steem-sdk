import { SteemValidationError } from '../errors.js'

/** Full RC regeneration period on Steem in seconds (5 days). */
export const RC_REGEN_SECONDS = 432_000n

/** Steem block interval in seconds. */
export const RC_BLOCK_INTERVAL_SECONDS = 3n

/** Default basis points safety margin added to comment RC estimates (1000 bps = 10%). */
export const DEFAULT_RC_SAFETY_MARGIN_BPS = 1000

/** Default base transaction envelope overhead in bytes for a comment transaction. */
export const DEFAULT_COMMENT_BASE_TX_BYTES = 260

/** Default base transaction envelope overhead in bytes for a vote transaction. */
export const DEFAULT_VOTE_BASE_TX_BYTES = 190

/** Default base transaction envelope overhead in bytes for a transfer transaction. */
export const DEFAULT_TRANSFER_BASE_TX_BYTES = 150

/** Default base transaction envelope overhead in bytes for a custom_json transaction. */
export const DEFAULT_CUSTOM_JSON_BASE_TX_BYTES = 160

const BPS_DENOMINATOR = 10_000n

const DEFAULT_STATE_SIZE_INFO = {
  comment_object_base_size: 2_010_000,
  comment_object_permlink_char_size: 10_000,
  comment_object_parent_permlink_char_size: 20_000,
  comment_vote_object_base_size: 24_675,
  transaction_object_base_size: 6_090,
  transaction_object_byte_size: 174
} as const

const DEFAULT_EXEC_SIZE_INFO = {
  comment_operation_exec_time: 114_100,
  vote_operation_exec_time: 26_500,
  transfer_operation_exec_time: 9_600,
  custom_json_operation_exec_time: 11_400
} as const

export interface RcPriceCurveParams {
  coeff_a: string | number | bigint
  coeff_b: string | number | bigint
  shift: number | bigint
}

export interface RcResourceDynamicsParams {
  resource_unit?: string | number | bigint
}

export interface RcResourceParamsEntry {
  price_curve_params: RcPriceCurveParams
  resource_dynamics_params?: RcResourceDynamicsParams
}

export interface RcResourcePoolEntry {
  pool: string | number | bigint
}

export interface RcSizeInfo {
  resource_state_bytes?: Record<string, string | number | undefined>
  resource_execution_time?: Record<string, string | number | undefined>
}

export interface RcResourceParamsResponse {
  resource_params: Record<string, RcResourceParamsEntry>
  size_info?: RcSizeInfo
}

export interface RcResourcePoolResponse {
  resource_pool: Record<string, RcResourcePoolEntry>
}

export type TotalVestingSharesInput =
  string | number | bigint | { amount: string | number | bigint }

export interface RcEstimationContext {
  resourceParams: RcResourceParamsResponse
  resourcePool: RcResourcePoolResponse
  totalVestingShares: TotalVestingSharesInput
}

export interface RcManabarInput {
  current_mana: string | number | bigint
  last_update_time: number | bigint
}

export interface RcAccountInput {
  account?: string
  max_rc: string | number | bigint
  rc_manabar: RcManabarInput
}

export interface CommentDimensions {
  bodyBytes: number
  permlinkBytes?: number
  parentPermlinkBytes?: number
  metadataBytes?: number
  baseTxBytes?: number
}

export interface ReplyCapacityEstimate {
  currentMana: bigint
  maxRc: bigint
  rcPercent: number
  replyCost: bigint
  repliesRemaining: number
  canReplyNow: boolean
  canEverAffordReply: boolean
  secondsUntilNextReply: number
}

export interface ActionCapacityEstimate {
  currentMana: bigint
  maxRc: bigint
  rcPercent: number
  actionCost: bigint
  actionsRemaining: number
  canActNow: boolean
  canEverAffordAction: boolean
  secondsUntilNextAction: number
}

export interface VoteDimensions {
  permlinkBytes?: number
  baseTxBytes?: number
}

export interface TransferDimensions {
  memoBytes: number
  baseTxBytes?: number
}

export interface CustomJsonDimensions {
  jsonBytes: number
  idBytes?: number
  authCount?: number
  baseTxBytes?: number
}

function toBigIntStrict(value: string | number | bigint, label: string): bigint {
  if (typeof value === 'bigint') {
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      throw new SteemValidationError(`Invalid integer for ${label}: ${value}`, { field: label })
    }
    return BigInt(value)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^-?\d+$/.test(trimmed)) {
      throw new SteemValidationError(`Invalid integer string for ${label}: ${value}`, {
        field: label
      })
    }
    return BigInt(trimmed)
  }
  throw new SteemValidationError(`Invalid value for ${label}`, { field: label })
}

/**
 * Parses `total_vesting_shares` (e.g. `"123456.789012 VESTS"`, NAI asset `{ amount }`,
 * or pre-scaled micro-VESTS integer) into micro-VESTS (`BigInt`).
 */
export function parseTotalVestingMicroVests(totalVestingShares: TotalVestingSharesInput): bigint {
  if (typeof totalVestingShares === 'bigint') {
    if (totalVestingShares <= 0n) {
      throw new SteemValidationError('totalVestingShares must be positive', {
        field: 'totalVestingShares'
      })
    }
    return totalVestingShares
  }
  if (typeof totalVestingShares === 'number') {
    if (!Number.isFinite(totalVestingShares) || totalVestingShares <= 0) {
      throw new SteemValidationError('totalVestingShares must be positive', {
        field: 'totalVestingShares'
      })
    }
    return BigInt(Math.round(totalVestingShares * 1_000_000))
  }
  if (
    typeof totalVestingShares === 'object' &&
    totalVestingShares !== null &&
    'amount' in totalVestingShares
  ) {
    const val = toBigIntStrict(totalVestingShares.amount, 'totalVestingShares.amount')
    if (val <= 0n) {
      throw new SteemValidationError('totalVestingShares.amount must be positive', {
        field: 'totalVestingShares'
      })
    }
    return val
  }
  if (typeof totalVestingShares === 'string') {
    const [amtStr] = totalVestingShares.trim().split(/\s+/)
    if (!/^\d+(\.\d+)?$/.test(amtStr)) {
      throw new SteemValidationError(
        `Invalid totalVestingShares asset string: ${totalVestingShares}`,
        { field: 'totalVestingShares' }
      )
    }
    const [whole, frac = ''] = amtStr.split('.')
    const micro = BigInt(whole + frac.padEnd(6, '0').slice(0, 6))
    if (micro <= 0n) {
      throw new SteemValidationError('totalVestingShares must be positive', {
        field: 'totalVestingShares'
      })
    }
    return micro
  }
  throw new SteemValidationError('Unsupported totalVestingShares format', {
    field: 'totalVestingShares'
  })
}

/**
 * Pure BigInt calculation of live regenerated RC mana at `nowSec` unix seconds.
 * Clamps strictly to `[0n, maxRc]` over Steem's 432,000-second (5-day) refill window.
 */
export function computeCurrentRcMana(
  manabar: RcManabarInput,
  maxRc: string | number | bigint,
  nowSec: number = Math.floor(Date.now() / 1000)
): bigint {
  const max = toBigIntStrict(maxRc, 'maxRc')
  if (max <= 0n) {
    return 0n
  }

  const stored = toBigIntStrict(manabar.current_mana, 'manabar.current_mana')
  const clampedStored = stored < 0n ? 0n : stored > max ? max : stored

  const lastUpdate = toBigIntStrict(manabar.last_update_time, 'manabar.last_update_time')
  const now = BigInt(Math.floor(nowSec))
  const elapsed = now > lastUpdate ? now - lastUpdate : 0n
  if (elapsed === 0n) {
    return clampedStored
  }

  const regen = (max * elapsed) / RC_REGEN_SECONDS
  const current = clampedStored + regen
  return current > max ? max : current
}

/**
 * Evaluates Steem's consensus `compute_rc_cost_of_resource` curve in BigInt for one resource type
 * (`resource_history_bytes`, `resource_state_bytes`, or `resource_execution_time`).
 */
export function computeResourceCost(
  params: RcResourceParamsEntry,
  pool: RcResourcePoolEntry | string | number | bigint,
  usage: number | bigint,
  totalVestingShares: TotalVestingSharesInput
): bigint {
  const usageBig = typeof usage === 'bigint' ? usage : BigInt(Math.max(0, Math.floor(usage)))
  if (usageBig === 0n) {
    return 0n
  }

  const totalVestingMicroVests = parseTotalVestingMicroVests(totalVestingShares)
  const rcRegen = totalVestingMicroVests / (RC_REGEN_SECONDS / RC_BLOCK_INTERVAL_SECONDS)
  if (rcRegen <= 0n) {
    throw new SteemValidationError('rcRegen must be positive', { field: 'totalVestingShares' })
  }

  const coeffA = toBigIntStrict(params.price_curve_params.coeff_a, 'coeff_a')
  const coeffB = toBigIntStrict(params.price_curve_params.coeff_b, 'coeff_b')
  const shift = toBigIntStrict(params.price_curve_params.shift, 'shift')
  const resourceUnit = toBigIntStrict(
    params.resource_dynamics_params?.resource_unit ?? 1,
    'resource_unit'
  )
  const rawPool = typeof pool === 'object' && pool !== null && 'pool' in pool ? pool.pool : pool
  const poolVal = toBigIntStrict(rawPool, 'pool')

  const num = (((rcRegen * coeffA) >> shift) + 1n) * resourceUnit
  const denom = coeffB + (poolVal > 0n ? poolVal : 0n)
  if (denom <= 0n) {
    throw new SteemValidationError('RC price curve denominator must be positive', {
      field: 'coeff_b'
    })
  }

  const unitCost = num / denom + 1n
  return unitCost * usageBig
}

function readSizeParam(
  record: Record<string, string | number | undefined> | undefined,
  key: string,
  fallback: number
): bigint {
  const val = record?.[key]
  if (val === undefined) {
    return BigInt(fallback)
  }
  return toBigIntStrict(val, key)
}

function computeBufferedOperationCost(
  rcContext: RcEstimationContext,
  txBytes: number,
  stateObjectBytes: (stateInfo: Record<string, string | number | undefined> | undefined) => bigint,
  execTimeKey: keyof typeof DEFAULT_EXEC_SIZE_INFO,
  safetyMarginBps: number
): bigint {
  if (!Number.isFinite(safetyMarginBps) || safetyMarginBps < 0) {
    throw new SteemValidationError('safetyMarginBps must be >= 0', { field: 'safetyMarginBps' })
  }

  const normalizedTxBytes = Math.max(0, Math.floor(txBytes))
  const { resourceParams, resourcePool, totalVestingShares } = rcContext
  const rp = resourceParams.resource_params
  const pool = resourcePool.resource_pool

  if (!rp?.resource_history_bytes || !rp?.resource_state_bytes || !rp?.resource_execution_time) {
    throw new SteemValidationError('Missing required resource_params entries', {
      field: 'resourceParams'
    })
  }
  if (
    !pool?.resource_history_bytes ||
    !pool?.resource_state_bytes ||
    !pool?.resource_execution_time
  ) {
    throw new SteemValidationError('Missing required resource_pool entries', {
      field: 'resourcePool'
    })
  }

  const stateInfo = resourceParams.size_info?.resource_state_bytes
  const execInfo = resourceParams.size_info?.resource_execution_time

  const stateUsage =
    stateObjectBytes(stateInfo) +
    readSizeParam(
      stateInfo,
      'transaction_object_base_size',
      DEFAULT_STATE_SIZE_INFO.transaction_object_base_size
    ) +
    readSizeParam(
      stateInfo,
      'transaction_object_byte_size',
      DEFAULT_STATE_SIZE_INFO.transaction_object_byte_size
    ) *
      BigInt(normalizedTxBytes)

  const execUsage = readSizeParam(execInfo, execTimeKey, DEFAULT_EXEC_SIZE_INFO[execTimeKey])

  const historyCost = computeResourceCost(
    rp.resource_history_bytes,
    pool.resource_history_bytes,
    normalizedTxBytes,
    totalVestingShares
  )
  const stateCost = computeResourceCost(
    rp.resource_state_bytes,
    pool.resource_state_bytes,
    stateUsage,
    totalVestingShares
  )
  const execCost = computeResourceCost(
    rp.resource_execution_time,
    pool.resource_execution_time,
    execUsage,
    totalVestingShares
  )

  const rawCost = historyCost + stateCost + execCost
  return (rawCost * (BPS_DENOMINATOR + BigInt(Math.round(safetyMarginBps)))) / BPS_DENOMINATOR
}

/**
 * Estimates the buffered RC cost of broadcasting a Steem `comment` / reply operation using
 * live resource curve parameters, pool levels, and transaction/state footprint.
 */
export function estimateCommentCost(
  rcContext: RcEstimationContext,
  draftByteLength: number | CommentDimensions = 500,
  safetyMarginBps: number = DEFAULT_RC_SAFETY_MARGIN_BPS
): bigint {
  const dims: Required<CommentDimensions> =
    typeof draftByteLength === 'number'
      ? {
          bodyBytes: Math.max(0, Math.floor(draftByteLength)),
          permlinkBytes: 32,
          parentPermlinkBytes: 32,
          metadataBytes: 64,
          baseTxBytes: DEFAULT_COMMENT_BASE_TX_BYTES
        }
      : {
          bodyBytes: Math.max(0, Math.floor(draftByteLength.bodyBytes)),
          permlinkBytes: Math.max(0, Math.floor(draftByteLength.permlinkBytes ?? 32)),
          parentPermlinkBytes: Math.max(0, Math.floor(draftByteLength.parentPermlinkBytes ?? 32)),
          metadataBytes: Math.max(0, Math.floor(draftByteLength.metadataBytes ?? 64)),
          baseTxBytes: Math.max(
            0,
            Math.floor(draftByteLength.baseTxBytes ?? DEFAULT_COMMENT_BASE_TX_BYTES)
          )
        }

  const totalTxBytes =
    dims.baseTxBytes +
    dims.bodyBytes +
    dims.permlinkBytes +
    dims.parentPermlinkBytes +
    dims.metadataBytes

  return computeBufferedOperationCost(
    rcContext,
    totalTxBytes,
    (stateInfo) =>
      readSizeParam(
        stateInfo,
        'comment_object_base_size',
        DEFAULT_STATE_SIZE_INFO.comment_object_base_size
      ) +
      readSizeParam(
        stateInfo,
        'comment_object_permlink_char_size',
        DEFAULT_STATE_SIZE_INFO.comment_object_permlink_char_size
      ) *
        BigInt(dims.permlinkBytes) +
      readSizeParam(
        stateInfo,
        'comment_object_parent_permlink_char_size',
        DEFAULT_STATE_SIZE_INFO.comment_object_parent_permlink_char_size
      ) *
        BigInt(dims.parentPermlinkBytes),
    'comment_operation_exec_time',
    safetyMarginBps
  )
}

/**
 * Estimates the buffered RC cost of broadcasting a Steem `vote` operation.
 */
export function estimateVoteCost(
  rcContext: RcEstimationContext,
  voteDimensions: number | VoteDimensions = DEFAULT_VOTE_BASE_TX_BYTES,
  safetyMarginBps: number = DEFAULT_RC_SAFETY_MARGIN_BPS
): bigint {
  const totalTxBytes =
    typeof voteDimensions === 'number'
      ? Math.max(0, Math.floor(voteDimensions))
      : Math.max(0, Math.floor(voteDimensions.baseTxBytes ?? DEFAULT_VOTE_BASE_TX_BYTES)) +
        Math.max(0, Math.floor(voteDimensions.permlinkBytes ?? 0))

  return computeBufferedOperationCost(
    rcContext,
    totalTxBytes,
    (stateInfo) =>
      readSizeParam(
        stateInfo,
        'comment_vote_object_base_size',
        DEFAULT_STATE_SIZE_INFO.comment_vote_object_base_size
      ),
    'vote_operation_exec_time',
    safetyMarginBps
  )
}

/**
 * Estimates the buffered RC cost of broadcasting a Steem `transfer` operation.
 */
export function estimateTransferCost(
  rcContext: RcEstimationContext,
  memoByteLength: number | TransferDimensions = 0,
  safetyMarginBps: number = DEFAULT_RC_SAFETY_MARGIN_BPS
): bigint {
  const totalTxBytes =
    typeof memoByteLength === 'number'
      ? DEFAULT_TRANSFER_BASE_TX_BYTES + Math.max(0, Math.floor(memoByteLength))
      : Math.max(0, Math.floor(memoByteLength.baseTxBytes ?? DEFAULT_TRANSFER_BASE_TX_BYTES)) +
        Math.max(0, Math.floor(memoByteLength.memoBytes))

  return computeBufferedOperationCost(
    rcContext,
    totalTxBytes,
    () => 0n,
    'transfer_operation_exec_time',
    safetyMarginBps
  )
}

/**
 * Estimates the buffered RC cost of broadcasting a Steem `custom_json` operation.
 */
export function estimateCustomJsonCost(
  rcContext: RcEstimationContext,
  jsonByteLength: number | CustomJsonDimensions = 128,
  safetyMarginBps: number = DEFAULT_RC_SAFETY_MARGIN_BPS
): bigint {
  const dims: Required<CustomJsonDimensions> =
    typeof jsonByteLength === 'number'
      ? {
          jsonBytes: Math.max(0, Math.floor(jsonByteLength)),
          idBytes: 16,
          authCount: 1,
          baseTxBytes: DEFAULT_CUSTOM_JSON_BASE_TX_BYTES
        }
      : {
          jsonBytes: Math.max(0, Math.floor(jsonByteLength.jsonBytes)),
          idBytes: Math.max(0, Math.floor(jsonByteLength.idBytes ?? 16)),
          authCount: Math.max(1, Math.floor(jsonByteLength.authCount ?? 1)),
          baseTxBytes: Math.max(
            0,
            Math.floor(jsonByteLength.baseTxBytes ?? DEFAULT_CUSTOM_JSON_BASE_TX_BYTES)
          )
        }

  const extraAuthBytes = (dims.authCount - 1) * 16
  const totalTxBytes = dims.baseTxBytes + dims.idBytes + dims.jsonBytes + extraAuthBytes

  return computeBufferedOperationCost(
    rcContext,
    totalTxBytes,
    () => 0n,
    'custom_json_operation_exec_time',
    safetyMarginBps
  )
}

/**
 * Evaluates live remaining capacity and ceiling refill ETA for any pre-calculated RC `actionCost`.
 */
export function estimateActionCapacity(
  accountRc: RcAccountInput,
  actionCost: bigint,
  nowSec: number = Math.floor(Date.now() / 1000)
): ActionCapacityEstimate {
  const maxRc = toBigIntStrict(accountRc.max_rc, 'accountRc.max_rc')
  const currentMana = computeCurrentRcMana(accountRc.rc_manabar, maxRc, nowSec)

  const rcPercent =
    maxRc > 0n ? Math.min(100, Math.max(0, Number((currentMana * 10_000n) / maxRc) / 100)) : 0

  const canEverAffordAction = maxRc > 0n && actionCost > 0n && maxRc >= actionCost
  const canActNow = canEverAffordAction && currentMana >= actionCost
  const actionsRemaining = actionCost > 0n && maxRc > 0n ? Number(currentMana / actionCost) : 0

  let secondsUntilNextAction = 0
  if (!canEverAffordAction) {
    secondsUntilNextAction = Infinity
  } else if (!canActNow) {
    const deficit = actionCost - currentMana
    secondsUntilNextAction = Number((deficit * RC_REGEN_SECONDS + maxRc - 1n) / maxRc)
  }

  return {
    currentMana,
    maxRc,
    rcPercent,
    actionCost,
    actionsRemaining,
    canActNow,
    canEverAffordAction,
    secondsUntilNextAction
  }
}

/**
 * Estimates live reply/comment capacity and refill ETA in plain-language friendly numbers.
 */
export function estimateReplyCapacity(
  accountRc: RcAccountInput,
  rcContext: RcEstimationContext,
  draftByteLength: number | CommentDimensions = 500,
  nowSec: number = Math.floor(Date.now() / 1000),
  safetyMarginBps: number = DEFAULT_RC_SAFETY_MARGIN_BPS
): ReplyCapacityEstimate {
  const replyCost = estimateCommentCost(rcContext, draftByteLength, safetyMarginBps)
  const cap = estimateActionCapacity(accountRc, replyCost, nowSec)
  return {
    currentMana: cap.currentMana,
    maxRc: cap.maxRc,
    rcPercent: cap.rcPercent,
    replyCost: cap.actionCost,
    repliesRemaining: cap.actionsRemaining,
    canReplyNow: cap.canActNow,
    canEverAffordReply: cap.canEverAffordAction,
    secondsUntilNextReply: cap.secondsUntilNextAction
  }
}

/**
 * Estimates live vote capacity and refill ETA in plain-language friendly numbers.
 */
export function estimateVoteCapacity(
  accountRc: RcAccountInput,
  rcContext: RcEstimationContext,
  voteDimensions: number | VoteDimensions = DEFAULT_VOTE_BASE_TX_BYTES,
  nowSec: number = Math.floor(Date.now() / 1000),
  safetyMarginBps: number = DEFAULT_RC_SAFETY_MARGIN_BPS
): ActionCapacityEstimate {
  const cost = estimateVoteCost(rcContext, voteDimensions, safetyMarginBps)
  return estimateActionCapacity(accountRc, cost, nowSec)
}

/**
 * Estimates live transfer capacity and refill ETA in plain-language friendly numbers.
 */
export function estimateTransferCapacity(
  accountRc: RcAccountInput,
  rcContext: RcEstimationContext,
  memoByteLength: number | TransferDimensions = 0,
  nowSec: number = Math.floor(Date.now() / 1000),
  safetyMarginBps: number = DEFAULT_RC_SAFETY_MARGIN_BPS
): ActionCapacityEstimate {
  const cost = estimateTransferCost(rcContext, memoByteLength, safetyMarginBps)
  return estimateActionCapacity(accountRc, cost, nowSec)
}

/**
 * Estimates live `custom_json` capacity and refill ETA in plain-language friendly numbers.
 */
export function estimateCustomJsonCapacity(
  accountRc: RcAccountInput,
  rcContext: RcEstimationContext,
  jsonByteLength: number | CustomJsonDimensions = 128,
  nowSec: number = Math.floor(Date.now() / 1000),
  safetyMarginBps: number = DEFAULT_RC_SAFETY_MARGIN_BPS
): ActionCapacityEstimate {
  const cost = estimateCustomJsonCost(rcContext, jsonByteLength, safetyMarginBps)
  return estimateActionCapacity(accountRc, cost, nowSec)
}

/**
 * Formats an RC refill duration in seconds into concise plain English
 * (e.g. `"< 1 min"`, `"18 min"`, `"2 hr 15 min"`, `"1 day 3 hr"`).
 */
export function formatRcRefillEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '--'
  }
  if (seconds === 0) {
    return 'now'
  }
  if (seconds < 60) {
    return '< 1 min'
  }
  const totalMinutes = Math.ceil(seconds / 60)
  if (totalMinutes < 60) {
    return `${totalMinutes} min`
  }
  const totalHours = Math.floor(totalMinutes / 60)
  const remMinutes = totalMinutes % 60
  if (totalHours < 24) {
    return remMinutes > 0 ? `${totalHours} hr ${remMinutes} min` : `${totalHours} hr`
  }
  const days = Math.floor(totalHours / 24)
  const remHours = totalHours % 24
  const dayLabel = days === 1 ? '1 day' : `${days} days`
  return remHours > 0 ? `${dayLabel} ${remHours} hr` : dayLabel
}
