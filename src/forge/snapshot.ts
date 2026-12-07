import { SteemValidationError } from '../errors.js'
import { validateUsername } from '../helpers/utils.js'
import type { AmmPoolState } from './amm.js'
import type { CurveState } from './math.js'
import type { ForgeCursor, ForgeLedger, ForgeTokenRecord } from './reducer.js'

export const FORGE_SNAPSHOT_VERSION = 2 as const

export interface SerializedForgeCurve {
  virtualSteem: string
  virtualTokens: string
  realSteem: string
  realTokens: string
  graduationSteem: string
  graduated: boolean
}

export interface SerializedForgeAmmPool {
  reserveSteem: string
  reserveTokens: string
  totalLpShares: string
  lockedLpShares: string
  burnedUnallocatedTokens: string
  lpBalances: Record<string, string>
}

export interface SerializedForgeTokenRecord {
  ticker: string
  name: string
  description?: string
  image?: string
  community?: string
  creator: string
  burnBps: number
  createdAtBlock: number
  createdAtTimestamp: string
  lpTokensReserved: string
  phase: 'curve' | 'amm'
  curve: SerializedForgeCurve
  amm: SerializedForgeAmmPool | null
  balances: Record<string, string>
}

export interface SerializedForgeLedger {
  lastCursor: ForgeCursor | null
  tokens: Record<string, SerializedForgeTokenRecord>
}

export interface VerifiedForgeSnapshot {
  version: typeof FORGE_SNAPSHOT_VERSION
  stateHash: string
  state: SerializedForgeLedger
}

const UNSIGNED_INT_REGEX = /^\d+$/
const TICKER_REGEX = /^[A-Z0-9]{2,10}$/
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/

function compareAscii(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseUnsignedBigInt(value: unknown, field: string): bigint {
  if (typeof value !== 'string' || !UNSIGNED_INT_REGEX.test(value)) {
    throw new SteemValidationError(`Expected unsigned integer decimal string for ${field}`, {
      field,
      value,
      reason: 'invalid_bigint_field'
    })
  }
  return BigInt(value)
}

function serializeBalanceMap(balances: Record<string, bigint>): Record<string, string> {
  const sorted: Record<string, string> = {}
  const accounts = Object.keys(balances).sort(compareAscii)
  for (const account of accounts) {
    const val = balances[account]
    if (val > 0n) {
      sorted[account] = val.toString()
    }
  }
  return sorted
}

function deserializeBalanceMap(raw: unknown, fieldPrefix: string): Record<string, bigint> {
  if (!isPlainObject(raw)) {
    throw new SteemValidationError(`${fieldPrefix} must be an object`, {
      field: fieldPrefix,
      reason: 'invalid_snapshot_structure'
    })
  }
  const result: Record<string, bigint> = {}
  const accounts = Object.keys(raw).sort(compareAscii)
  for (const account of accounts) {
    if (validateUsername(account) !== null) {
      throw new SteemValidationError(`Invalid account '${account}' in ${fieldPrefix}`, {
        field: `${fieldPrefix}.${account}`,
        reason: 'invalid_account'
      })
    }
    const val = parseUnsignedBigInt(raw[account], `${fieldPrefix}.${account}`)
    if (val > 0n) {
      result[account] = val
    }
  }
  return result
}

function serializeCurve(curve: CurveState): SerializedForgeCurve {
  return {
    virtualSteem: curve.virtualSteem.toString(),
    virtualTokens: curve.virtualTokens.toString(),
    realSteem: curve.realSteem.toString(),
    realTokens: curve.realTokens.toString(),
    graduationSteem: curve.graduationSteem.toString(),
    graduated: curve.graduated
  }
}

function deserializeCurve(raw: unknown, ticker: string): CurveState {
  if (!isPlainObject(raw) || typeof raw.graduated !== 'boolean') {
    throw new SteemValidationError(`Malformed curve state on token ${ticker}`, {
      field: `tokens.${ticker}.curve`,
      value: raw,
      reason: 'invalid_snapshot_structure'
    })
  }
  return {
    virtualSteem: parseUnsignedBigInt(raw.virtualSteem, `tokens.${ticker}.curve.virtualSteem`),
    virtualTokens: parseUnsignedBigInt(raw.virtualTokens, `tokens.${ticker}.curve.virtualTokens`),
    realSteem: parseUnsignedBigInt(raw.realSteem, `tokens.${ticker}.curve.realSteem`),
    realTokens: parseUnsignedBigInt(raw.realTokens, `tokens.${ticker}.curve.realTokens`),
    graduationSteem: parseUnsignedBigInt(
      raw.graduationSteem,
      `tokens.${ticker}.curve.graduationSteem`
    ),
    graduated: raw.graduated
  }
}

function serializeAmmPool(amm: AmmPoolState): SerializedForgeAmmPool {
  return {
    reserveSteem: amm.reserveSteem.toString(),
    reserveTokens: amm.reserveTokens.toString(),
    totalLpShares: amm.totalLpShares.toString(),
    lockedLpShares: amm.lockedLpShares.toString(),
    burnedUnallocatedTokens: amm.burnedUnallocatedTokens.toString(),
    lpBalances: serializeBalanceMap(amm.lpBalances)
  }
}

function deserializeAmmPool(raw: unknown, ticker: string): AmmPoolState {
  if (!isPlainObject(raw)) {
    throw new SteemValidationError(`Malformed AMM pool state on token ${ticker}`, {
      field: `tokens.${ticker}.amm`,
      value: raw,
      reason: 'invalid_snapshot_structure'
    })
  }
  return {
    reserveSteem: parseUnsignedBigInt(raw.reserveSteem, `tokens.${ticker}.amm.reserveSteem`),
    reserveTokens: parseUnsignedBigInt(raw.reserveTokens, `tokens.${ticker}.amm.reserveTokens`),
    totalLpShares: parseUnsignedBigInt(raw.totalLpShares, `tokens.${ticker}.amm.totalLpShares`),
    lockedLpShares: parseUnsignedBigInt(raw.lockedLpShares, `tokens.${ticker}.amm.lockedLpShares`),
    burnedUnallocatedTokens: parseUnsignedBigInt(
      raw.burnedUnallocatedTokens,
      `tokens.${ticker}.amm.burnedUnallocatedTokens`
    ),
    lpBalances: deserializeBalanceMap(raw.lpBalances, `tokens.${ticker}.amm.lpBalances`)
  }
}

/**
 * Converts a live `ForgeLedger` into deterministic JSON-serializable state
 * with lexicographically sorted tickers/holders/LP providers and decimal string BigInts.
 */
export function serializeForgeLedger(state: ForgeLedger): SerializedForgeLedger {
  const sortedTokens: Record<string, SerializedForgeTokenRecord> = {}
  const tickers = Object.keys(state.tokens).sort(compareAscii)

  for (const ticker of tickers) {
    const token = state.tokens[ticker]
    sortedTokens[ticker] = {
      ticker: token.ticker,
      name: token.name,
      ...(token.description !== undefined ? { description: token.description } : {}),
      ...(token.image !== undefined ? { image: token.image } : {}),
      ...(token.community !== undefined ? { community: token.community } : {}),
      creator: token.creator,
      burnBps: token.burnBps,
      createdAtBlock: token.createdAtBlock,
      createdAtTimestamp: token.createdAtTimestamp,
      lpTokensReserved: token.lpTokensReserved.toString(),
      phase: token.phase,
      curve: serializeCurve(token.curve),
      amm: token.amm ? serializeAmmPool(token.amm) : null,
      balances: serializeBalanceMap(token.balances)
    }
  }

  return {
    lastCursor: state.lastCursor
      ? {
          blockNum: state.lastCursor.blockNum,
          trxInBlock: state.lastCursor.trxInBlock,
          trxId: state.lastCursor.trxId,
          timestamp: state.lastCursor.timestamp
        }
      : null,
    tokens: sortedTokens
  }
}

/**
 * Strictly validates and hydrates a serialized ledger object or JSON string back into BigInt `ForgeLedger`.
 */
export function deserializeForgeLedger(input: string | SerializedForgeLedger): ForgeLedger {
  let raw: unknown
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input)
    } catch (cause) {
      throw new SteemValidationError('Snapshot input is not valid JSON', {
        field: 'snapshot',
        reason: 'invalid_json',
        cause
      })
    }
  } else {
    raw = input
  }

  if (!isPlainObject(raw)) {
    throw new SteemValidationError('Serialized ledger must be an object', {
      field: 'state',
      reason: 'invalid_snapshot_structure'
    })
  }

  let lastCursor: ForgeCursor | null = null
  if (raw.lastCursor !== null) {
    if (
      !isPlainObject(raw.lastCursor) ||
      !Number.isSafeInteger(raw.lastCursor.blockNum) ||
      (raw.lastCursor.blockNum as number) < 0 ||
      !Number.isSafeInteger(raw.lastCursor.trxInBlock) ||
      (raw.lastCursor.trxInBlock as number) < 0 ||
      typeof raw.lastCursor.trxId !== 'string' ||
      typeof raw.lastCursor.timestamp !== 'string'
    ) {
      throw new SteemValidationError('Malformed lastCursor in serialized ledger', {
        field: 'lastCursor',
        reason: 'invalid_cursor'
      })
    }
    lastCursor = {
      blockNum: raw.lastCursor.blockNum as number,
      trxInBlock: raw.lastCursor.trxInBlock as number,
      trxId: raw.lastCursor.trxId,
      timestamp: raw.lastCursor.timestamp
    }
  }

  if (!isPlainObject(raw.tokens)) {
    throw new SteemValidationError('Serialized ledger tokens must be an object', {
      field: 'tokens',
      reason: 'invalid_snapshot_structure'
    })
  }

  const tokens: Record<string, ForgeTokenRecord> = {}
  const tickers = Object.keys(raw.tokens).sort(compareAscii)

  for (const ticker of tickers) {
    if (!TICKER_REGEX.test(ticker)) {
      throw new SteemValidationError(`Invalid ticker key '${ticker}' in serialized ledger`, {
        field: `tokens.${ticker}`,
        reason: 'invalid_ticker'
      })
    }

    const rec = raw.tokens[ticker]
    if (
      !isPlainObject(rec) ||
      rec.ticker !== ticker ||
      typeof rec.name !== 'string' ||
      typeof rec.creator !== 'string' ||
      validateUsername(rec.creator) !== null ||
      typeof rec.burnBps !== 'number' ||
      !Number.isInteger(rec.burnBps) ||
      rec.burnBps < 0 ||
      rec.burnBps > 1000 ||
      !Number.isSafeInteger(rec.createdAtBlock) ||
      (rec.createdAtBlock as number) < 0 ||
      typeof rec.createdAtTimestamp !== 'string' ||
      (rec.phase !== 'curve' && rec.phase !== 'amm')
    ) {
      throw new SteemValidationError(`Malformed token record for '${ticker}'`, {
        field: `tokens.${ticker}`,
        reason: 'invalid_token_record'
      })
    }

    if (rec.description !== undefined && typeof rec.description !== 'string') {
      throw new SteemValidationError(`Invalid description on token '${ticker}'`, {
        field: `tokens.${ticker}.description`,
        reason: 'invalid_token_record'
      })
    }
    if (rec.image !== undefined && typeof rec.image !== 'string') {
      throw new SteemValidationError(`Invalid image on token '${ticker}'`, {
        field: `tokens.${ticker}.image`,
        reason: 'invalid_token_record'
      })
    }
    if (
      rec.community !== undefined &&
      (typeof rec.community !== 'string' || validateUsername(rec.community) !== null)
    ) {
      throw new SteemValidationError(`Invalid community on token '${ticker}'`, {
        field: `tokens.${ticker}.community`,
        reason: 'invalid_token_record'
      })
    }

    const amm = rec.amm === null ? null : deserializeAmmPool(rec.amm, ticker)
    if (rec.phase === 'amm' && amm === null) {
      throw new SteemValidationError(`AMM token '${ticker}' missing amm state`, {
        field: `tokens.${ticker}.amm`,
        reason: 'invalid_token_record'
      })
    }

    tokens[ticker] = {
      ticker,
      name: rec.name,
      ...(rec.description !== undefined ? { description: rec.description } : {}),
      ...(rec.image !== undefined ? { image: rec.image } : {}),
      ...(rec.community !== undefined ? { community: rec.community } : {}),
      creator: rec.creator,
      burnBps: rec.burnBps,
      createdAtBlock: rec.createdAtBlock as number,
      createdAtTimestamp: rec.createdAtTimestamp,
      lpTokensReserved: parseUnsignedBigInt(
        rec.lpTokensReserved,
        `tokens.${ticker}.lpTokensReserved`
      ),
      phase: rec.phase,
      curve: deserializeCurve(rec.curve, ticker),
      amm,
      balances: deserializeBalanceMap(rec.balances, `tokens.${ticker}.balances`)
    }
  }

  return { lastCursor, tokens }
}

/**
 * Computes the canonical 64-char lowercase SHA-256 hex digest of a `ForgeLedger`
 * using standard Web Crypto (`TextEncoder` + `globalThis.crypto.subtle`).
 */
export async function computeForgeStateHash(state: ForgeLedger): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new SteemValidationError(
      'Web Crypto SubtleCrypto SHA-256 is unavailable in this runtime',
      {
        field: 'crypto',
        reason: 'crypto_unavailable'
      }
    )
  }

  const canonicalJson = JSON.stringify(serializeForgeLedger(state))
  const encoded = new TextEncoder().encode(canonicalJson)
  const digest = await subtle.digest('SHA-256', new Uint8Array(encoded))
  const bytes = new Uint8Array(digest)

  let hex = ''
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0')
  }
  return hex
}

/**
 * Packages a `ForgeLedger` with its version and SHA-256 digest for verifiable persistence.
 */
export async function createVerifiedForgeSnapshot(
  state: ForgeLedger
): Promise<VerifiedForgeSnapshot> {
  const serialized = serializeForgeLedger(state)
  const stateHash = await computeForgeStateHash(state)
  return {
    version: FORGE_SNAPSHOT_VERSION,
    stateHash,
    state: serialized
  }
}

/**
 * Validates, deserializes, and cryptographically verifies a `VerifiedForgeSnapshot`,
 * throwing `SteemValidationError` (`reason: 'hash_mismatch'`) if any bit was altered.
 */
export async function restoreVerifiedForgeSnapshot(
  snapshot: string | VerifiedForgeSnapshot
): Promise<{ state: ForgeLedger; stateHash: string }> {
  let raw: unknown
  if (typeof snapshot === 'string') {
    try {
      raw = JSON.parse(snapshot)
    } catch (cause) {
      throw new SteemValidationError('Verified snapshot is not valid JSON', {
        field: 'snapshot',
        reason: 'invalid_json',
        cause
      })
    }
  } else {
    raw = snapshot
  }

  if (!isPlainObject(raw)) {
    throw new SteemValidationError('Verified snapshot must be an object', {
      field: 'snapshot',
      reason: 'invalid_snapshot_structure'
    })
  }
  if (raw.version !== FORGE_SNAPSHOT_VERSION) {
    throw new SteemValidationError(`Unsupported Forge snapshot version: ${String(raw.version)}`, {
      field: 'version',
      value: raw.version,
      reason: 'unsupported_snapshot_version'
    })
  }
  if (typeof raw.stateHash !== 'string' || !SHA256_HEX_REGEX.test(raw.stateHash)) {
    throw new SteemValidationError(
      'Snapshot stateHash must be a 64-char lowercase SHA-256 hex digest',
      {
        field: 'stateHash',
        value: raw.stateHash,
        reason: 'invalid_snapshot_structure'
      }
    )
  }

  const state = deserializeForgeLedger(raw.state as SerializedForgeLedger)
  const computedHash = await computeForgeStateHash(state)
  if (computedHash !== raw.stateHash) {
    throw new SteemValidationError(
      `Forge snapshot integrity mismatch: expected ${raw.stateHash}, got ${computedHash}`,
      {
        field: 'stateHash',
        value: { expected: raw.stateHash, actual: computedHash },
        reason: 'hash_mismatch'
      }
    )
  }

  return { state, stateHash: computedHash }
}
