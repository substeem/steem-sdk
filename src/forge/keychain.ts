import { SteemValidationError } from '../errors.js'
import { getRequiredRole, validateUsername } from '../helpers/utils.js'
import type { Operation, OperationName } from '../types.js'

export type ForgeKeychainAuthority = 'Posting' | 'Active' | 'Memo'

export interface ForgeKeychainResponse {
  success: boolean
  error?: string | Record<string, unknown> | null
  message?: string
  result?: {
    id?: string
    block_num?: number
    trx_num?: number
    expired?: boolean
  }
}

export interface SteemKeychainBridge {
  requestBroadcast: (
    account: string,
    operations: readonly Operation[],
    key: ForgeKeychainAuthority,
    callback: (response: ForgeKeychainResponse) => void
  ) => void
}

export interface ForgeKeychainBroadcastResult {
  transactionId: string | null
  blockNum: number | null
  trxNum: number | null
  authority: ForgeKeychainAuthority
  raw: ForgeKeychainResponse
}

interface GlobalBrowserScope {
  window?: {
    steem_keychain?: Partial<SteemKeychainBridge>
  }
  steem_keychain?: Partial<SteemKeychainBridge>
}

function resolveBrowserKeychain(): SteemKeychainBridge | null {
  const g = globalThis as GlobalBrowserScope
  if (typeof g.window === 'undefined') {
    return null
  }
  const kc = g.window.steem_keychain ?? g.steem_keychain
  if (kc && typeof kc.requestBroadcast === 'function') {
    return kc as SteemKeychainBridge
  }
  return null
}

/**
 * Returns `true` only in a browser environment where `window.steem_keychain.requestBroadcast` is available.
 */
export function isForgeKeychainAvailable(): boolean {
  return resolveBrowserKeychain() !== null
}

function resolveForgeBroadcastAuthority(
  ops: readonly Operation[],
  explicitAuthority?: ForgeKeychainAuthority
): ForgeKeychainAuthority {
  let inferred: ForgeKeychainAuthority = 'Posting'
  for (const [opName, payload] of ops) {
    const req = getRequiredRole(opName as OperationName, payload as Record<string, any>)
    if (req === 'owner') {
      throw new SteemValidationError(
        `Operation '${opName}' requires owner authority, which cannot be broadcast with Steem Keychain`,
        { field: 'ops', value: opName, reason: 'owner_authority_required' }
      )
    }
    if (req === 'active') {
      inferred = 'Active'
    }
  }
  return explicitAuthority ?? inferred
}

/**
 * SSR-safe atomic Steem Keychain broadcast helper (`window.steem_keychain.requestBroadcast`).
 * Signs and broadcasts single or multi-op arrays (such as `[poolTransfer, nullBurnTransfer]`
 * from `buildBuyOps`) inside one Steem transaction.
 */
export function broadcastForgeOpsWithKeychain(
  account: string,
  ops: readonly Operation[],
  authority?: ForgeKeychainAuthority
): Promise<ForgeKeychainBroadcastResult> {
  const userErr = validateUsername(account)
  if (userErr) {
    return Promise.reject(
      new SteemValidationError(`Invalid Steem account '${account}': ${userErr}`, {
        field: 'account',
        value: account,
        reason: userErr
      })
    )
  }

  if (!Array.isArray(ops) || ops.length === 0) {
    return Promise.reject(
      new SteemValidationError('ops must be a non-empty array of Steem operations', {
        field: 'ops',
        value: ops,
        reason: 'empty_operations'
      })
    )
  }

  let targetAuthority: ForgeKeychainAuthority
  try {
    targetAuthority = resolveForgeBroadcastAuthority(ops, authority)
  } catch (err) {
    return Promise.reject(err)
  }

  const kc = resolveBrowserKeychain()
  if (!kc) {
    return Promise.reject(
      new SteemValidationError(
        'Steem Keychain browser extension (window.steem_keychain.requestBroadcast) is unavailable',
        {
          field: 'window.steem_keychain',
          reason: 'keychain_unavailable'
        }
      )
    )
  }

  return new Promise((resolve, reject) => {
    kc.requestBroadcast(account, ops, targetAuthority, (res) => {
      if (res?.success) {
        resolve({
          transactionId: typeof res.result?.id === 'string' ? res.result.id : null,
          blockNum: typeof res.result?.block_num === 'number' ? res.result.block_num : null,
          trxNum: typeof res.result?.trx_num === 'number' ? res.result.trx_num : null,
          authority: targetAuthority,
          raw: res
        })
        return
      }
      const message =
        typeof res?.message === 'string' && res.message
          ? res.message
          : typeof res?.error === 'string' && res.error
            ? res.error
            : 'Steem Keychain broadcast rejected'
      reject(new Error(message))
    })
  })
}
