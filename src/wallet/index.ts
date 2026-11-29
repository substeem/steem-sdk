import { SteemValidationError } from '../errors.js'
import { PrivateKey } from '../helpers/PrivateKey.js'
import { getRequiredRole } from '../helpers/utils.js'
import type { Client } from '../Client.js'
import type { BroadcastResult, Operation, OperationName } from '../types.js'

export type KeyRole = 'Posting' | 'Active' | 'Memo'
export type WalletKeyRole = KeyRole

export interface SteemSigner {
  readonly username: string
  broadcast(operations: Operation[], role?: KeyRole): Promise<BroadcastResult | any>
  signMessage(message: string, role?: KeyRole): Promise<string>
}

function resolveBroadcastRole(operations: readonly Operation[], explicitRole?: KeyRole): KeyRole {
  let inferred: KeyRole = 'Posting'
  for (const [opName, payload] of operations) {
    const req = getRequiredRole(opName as OperationName, payload as Record<string, any>)
    if (req === 'owner') {
      throw new SteemValidationError(
        `Operation '${opName}' requires owner authority, which is not supported by KeychainSigner or LocalKeySigner`,
        { field: 'operations', value: opName, reason: 'owner_authority_required' }
      )
    }
    if (req === 'active') {
      inferred = 'Active'
    }
  }
  return explicitRole ?? inferred
}

/**
 * Browser Steem Keychain Signer (zero dependencies, Promise-wrapped around `window.steem_keychain`).
 */
export class KeychainSigner implements SteemSigner {
  readonly username: string

  constructor(username: string) {
    if (!username || typeof username !== 'string' || !username.trim()) {
      throw new SteemValidationError('Username must be a non-empty string', {
        field: 'username',
        value: username,
        reason: 'empty_username'
      })
    }
    this.username = username.trim()
  }

  static isAvailable(): boolean {
    return (
      typeof globalThis !== 'undefined' &&
      typeof (globalThis as { steem_keychain?: unknown }).steem_keychain !== 'undefined'
    )
  }

  private get keychain(): {
    requestBroadcast: (
      username: string,
      operations: Operation[],
      role: KeyRole,
      cb: (res: any) => void
    ) => void
    requestSignBuffer: (
      username: string,
      message: string,
      role: KeyRole,
      cb: (res: any) => void
    ) => void
  } {
    const kc = (globalThis as { steem_keychain?: any }).steem_keychain
    if (!kc) {
      throw new Error('Steem Keychain extension is not installed')
    }
    return kc
  }

  broadcast(operations: Operation[], role?: KeyRole): Promise<any> {
    const targetRole = resolveBroadcastRole(operations, role)
    return new Promise((resolve, reject) => {
      this.keychain.requestBroadcast(this.username, operations, targetRole, (res: any) => {
        if (res?.success) resolve(res.result)
        else reject(new Error(res?.message || res?.error || 'Keychain broadcast rejected'))
      })
    })
  }

  signMessage(message: string, role: KeyRole = 'Posting'): Promise<string> {
    return new Promise((resolve, reject) => {
      this.keychain.requestSignBuffer(this.username, message, role, (res: any) => {
        if (res?.success) resolve(res.result)
        else reject(new Error(res?.message || res?.error || 'Keychain sign rejected'))
      })
    })
  }
}

/**
 * Node.js / Testing Local Key Signer implementing the shared `SteemSigner` contract.
 */
export class LocalKeySigner implements SteemSigner {
  readonly username: string
  private client: Client
  private keys: Partial<Record<KeyRole, PrivateKey>>

  constructor(
    client: Client,
    username: string,
    keys: Partial<Record<KeyRole, string | PrivateKey>>
  ) {
    if (!username || typeof username !== 'string' || !username.trim()) {
      throw new SteemValidationError('Username must be a non-empty string', {
        field: 'username',
        value: username,
        reason: 'empty_username'
      })
    }
    this.client = client
    this.username = username.trim()
    this.keys = {}
    for (const [role, k] of Object.entries(keys)) {
      if (k) {
        this.keys[role as KeyRole] = typeof k === 'string' ? PrivateKey.fromString(k) : k
      }
    }
  }

  broadcast(operations: Operation[], role?: KeyRole): Promise<BroadcastResult> {
    const targetRole = resolveBroadcastRole(operations, role)
    const key = this.keys[targetRole]
    if (!key) {
      throw new SteemValidationError(`Missing ${targetRole} key for @${this.username}`, {
        field: 'keys',
        value: targetRole,
        reason: 'missing_key'
      })
    }
    return this.client.broadcast.sendOperations(operations, key)
  }

  /**
   * Securely zeroes all stored PrivateKey instances from memory and clears them from this signer.
   */
  wipe(): void {
    for (const role of Object.keys(this.keys) as KeyRole[]) {
      this.keys[role]?.wipe()
      delete this.keys[role]
    }
  }

  async signMessage(message: string, role: KeyRole = 'Posting'): Promise<string> {
    const key = this.keys[role]
    if (!key) {
      throw new SteemValidationError(`Missing ${role} key for @${this.username}`, {
        field: 'keys',
        value: role,
        reason: 'missing_key'
      })
    }
    return this.client.utils.signMessage(message, key)
  }
}
