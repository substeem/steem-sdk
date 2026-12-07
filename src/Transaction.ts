import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { PrivateKey } from './helpers/PrivateKey.js'
import { PublicKey } from './helpers/PublicKey.js'
import { Signature } from './helpers/Signature.js'
import { isAuthoritySatisfied } from './helpers/authority.js'
import { SteemValidationError } from './errors.js'
import type { Client } from './Client.js'
import type { NodeHealthTracker } from './helpers/nodeHealth.js'
import {
  Operation,
  OperationName,
  OperationBody,
  OperationPayloadMap,
  TransactionType,
  TransactionStatus,
  BroadcastResult,
  DigestData
} from './types.js'
import { ByteBuffer } from './helpers/ByteBuffer.js'
import { Serializer } from './helpers/serializer.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { config } from './config.js'
import { callRPC, RPCError } from './helpers/call.js'
import { cachedRPC } from './helpers/cachedRPC.js'
import { chainTime } from './helpers/chainMath.js'

export { chainTime }

function cloneTransactionData(tx: TransactionType): TransactionType {
  return {
    ...tx,
    operations: Array.isArray(tx.operations) ? tx.operations.map((op) => [...op] as Operation) : [],
    extensions: Array.isArray(tx.extensions) ? [...tx.extensions] : [],
    signatures: Array.isArray(tx.signatures) ? [...tx.signatures] : []
  }
}

export interface TransactionOptions {
  transaction?: TransactionType | Transaction
  /**
   * Transaction expiration in milliseconds (ms) - max 86400000 (24 hours)
   * @default 60_000
   */
  expiration?: number
  chainId?: string
  nodes?: string[]
  timeout?: number
  retry?: number
  nodeHealth?: NodeHealthTracker
  addressPrefix?: string
}

export class Transaction {
  transaction?: TransactionType

  expiration: number = 60_000

  chainId?: string

  nodes?: string[]

  timeout?: number

  retry?: number

  nodeHealth?: NodeHealthTracker

  addressPrefix?: string

  private txId?: string

  constructor(options?: TransactionOptions | TransactionType | Transaction | any) {
    if (!options) return
    if (options instanceof Transaction) {
      this.transaction = options.transaction ? cloneTransactionData(options.transaction) : undefined
      this.expiration = options.expiration
      this.chainId = options.chainId
      this.nodes = options.nodes ? [...options.nodes] : undefined
      this.timeout = options.timeout
      this.retry = options.retry
      this.nodeHealth = options.nodeHealth
      this.addressPrefix = options.addressPrefix
      if (this.transaction) {
        this.txId = this.digest().txId
      }
    } else if (
      typeof options === 'object' &&
      ('operations' in options || 'ref_block_num' in options)
    ) {
      // Direct raw transaction passed in
      this.transaction = cloneTransactionData(options as TransactionType)
      this.txId = this.digest().txId
    } else if (typeof options === 'object' && 'transaction' in options && options.transaction) {
      const tx = options.transaction
      if (tx instanceof Transaction) {
        this.transaction = tx.transaction ? cloneTransactionData(tx.transaction) : undefined
        this.expiration = tx.expiration
        this.chainId = tx.chainId
        this.nodes = tx.nodes ? [...tx.nodes] : undefined
        this.timeout = tx.timeout
        this.retry = tx.retry
        this.nodeHealth = tx.nodeHealth
        this.addressPrefix = tx.addressPrefix
      } else {
        this.transaction = cloneTransactionData(tx)
        this.txId = this.digest().txId
      }
      if (options.expiration) {
        this.expiration = options.expiration
      }
      if (options.chainId) {
        this.chainId = options.chainId
      }
      if (options.nodes) {
        this.nodes = Array.isArray(options.nodes) ? [...options.nodes] : [options.nodes]
      }
      if (typeof options.timeout === 'number') {
        this.timeout = options.timeout
      }
      if (typeof options.retry === 'number') {
        this.retry = options.retry
      }
      if (options.nodeHealth) {
        this.nodeHealth = options.nodeHealth
      }
      if (options.addressPrefix) {
        this.addressPrefix = options.addressPrefix
      }
      if (this.transaction) {
        this.txId = this.digest().txId
      }
    } else if (
      typeof options === 'object' &&
      ('expiration' in options ||
        'chainId' in options ||
        'nodes' in options ||
        'timeout' in options ||
        'retry' in options ||
        'nodeHealth' in options ||
        'addressPrefix' in options)
    ) {
      if (typeof options.expiration === 'number') {
        this.expiration = options.expiration
      }
      if (options.chainId) {
        this.chainId = options.chainId
      }
      if (options.nodes) {
        this.nodes = Array.isArray(options.nodes) ? [...options.nodes] : [options.nodes]
      }
      if (typeof options.timeout === 'number') {
        this.timeout = options.timeout
      }
      if (typeof options.retry === 'number') {
        this.retry = options.retry
      }
      if (options.nodeHealth) {
        this.nodeHealth = options.nodeHealth
      }
      if (options.addressPrefix) {
        this.addressPrefix = options.addressPrefix
      }
    }
  }

  /**
   * Backwards-compatible getter for the transaction object
   */
  get signedTransaction(): TransactionType | undefined {
    return this.transaction
  }

  /**
   * Creates a transaction structure with operations and expiration time.
   * @param operations Array of operations to include in the transaction
   * @param exp Expiration time in seconds (default: 60)
   * @returns Promise resolving to the created transaction structure
   */
  async create(operations: any[] = [], exp = 60): Promise<TransactionType> {
    const expireTime = exp > 86400 ? exp : exp * 1000
    this.expiration = expireTime
    await this.createTransaction(this.expiration)
    this.transaction!.operations = operations
    return this.transaction!
  }

  /**
   * Adds an operation to the transaction. If no transaction exists, creates one first.
   * Supports both (name, body) and direct operation tuple [name, body].
   * @template O Operation name type for type safety
   * @param operationName The name/type of the operation or operation tuple
   * @param operationBody The operation data/body for the specified operation type
   * @returns Promise that resolves when the operation is added
   * @throws Error if transaction creation fails or global properties cannot be retrieved
   */
  async addOperation<O extends OperationName>(
    operationName: O,
    operationBody: OperationPayloadMap[O]
  ): Promise<void>
  async addOperation(operation: Operation): Promise<void>
  async addOperation(operationOrName: OperationName | Operation, maybeBody?: any): Promise<void> {
    if (!this.transaction) {
      await this.createTransaction(this.expiration)
    }
    if (Array.isArray(operationOrName)) {
      this.transaction!.operations.push(operationOrName)
    } else {
      this.transaction!.operations.push([operationOrName, maybeBody] as Operation)
    }
    this.txId = undefined
  }

  /**
   * Signs the transaction with the provided key(s), supporting both single and multi-signature transactions.
   * For multi-signature, you can sign with all keys at once or sign individually by calling this method multiple times.
   * @param keys Single PrivateKey or array of PrivateKeys to sign the transaction with
   * @returns The signed transaction
   * @throws Error if no transaction exists to sign
   */
  sign(keys: PrivateKey | PrivateKey[]): TransactionType {
    if (!this.transaction) {
      throw new Error('First create a transaction by .create(operations) or .addOperation()')
    }
    const { digest, txId } = this.digest()
    if (!Array.isArray(keys)) {
      keys = [keys]
    }
    for (const key of keys) {
      const signature = key.sign(digest)
      this.transaction.signatures.push(signature.customToString())
    }
    this.txId = txId
    return this.transaction
  }

  /**
   * Broadcasts the signed transaction to the Steem network.
   * Automatically handles retries and duplicate transaction detection.
   * By default uses synchronous broadcast (`condenser_api.broadcast_transaction_synchronous`)
   * which confirms block inclusion.
   *
   * @param optionsOrSync If boolean, specifies whether to broadcast synchronously (default: true).
   *                      If number, specifies custom timeout in seconds.
   * @param retry Number of retry attempts.
   * @returns Promise resolving to broadcast result
   */
  async broadcast(
    optionsOrSync: boolean | number = true,
    retry?: number
  ): Promise<BroadcastResult | any> {
    if (!this.transaction) {
      throw new Error('Attempted to broadcast an empty transaction. Add operations first.')
    }
    if (this.transaction.signatures.length === 0) {
      throw new Error(
        'Attempted to broadcast a transaction with no signatures. Sign using .sign(keys)'
      )
    }

    if (!this.txId) {
      this.txId = this.digest().txId
    }

    const synchronous = typeof optionsOrSync === 'boolean' ? optionsOrSync : true
    const timeout =
      typeof optionsOrSync === 'number' ? optionsOrSync * 1000 : (this.timeout ?? config.timeout)
    const effectiveRetry = retry ?? this.retry ?? config.retry
    const method = synchronous
      ? 'condenser_api.broadcast_transaction_synchronous'
      : 'condenser_api.broadcast_transaction'

    let res: any
    try {
      res = await callRPC(
        method,
        [this.transaction],
        timeout,
        effectiveRetry,
        this.nodes,
        this.nodeHealth
      )
    } catch (e: any) {
      if (
        e instanceof RPCError &&
        e.message &&
        e.message.includes('Duplicate transaction check failed')
      ) {
        // ignore duplicate transaction error as this can happen when we retry
      } else if (
        e instanceof RPCError ||
        (e && typeof e === 'object' && ('code' in e || 'data' in e))
      ) {
        // Return structured error object compatible with Keychain's ErrorUtils.parse(response.error)
        return {
          id: 1,
          jsonrpc: '2.0',
          error: e.data || { code: e.code || -32000, message: e.message }
        }
      } else {
        throw e
      }
    }

    const txId = res?.id || this.txId
    const resultObj: BroadcastResult = {
      id: txId,
      tx_id: txId,
      status: 'confirmed',
      block_num: res?.block_num,
      trx_num: res?.trx_num,
      expired: res?.expired ?? false,
      result: {
        id: txId,
        tx_id: txId,
        status: 'confirmed',
        block_num: res?.block_num,
        trx_num: res?.trx_num,
        expired: res?.expired ?? false
      }
    }
    return resultObj
  }

  /**
   * Returns the transaction digest containing the transaction ID and sha256 signing hash.
   * The digest is used to generate/verify signatures and for transaction identification.
   * @param chainId Optional chain ID override (defaults to instance chainId or config.chain_id)
   * @returns DigestData containing transaction ID and hash
   * @throws Error if no transaction exists
   */
  digest(chainId?: string): DigestData {
    if (!this.transaction) {
      throw new Error('First create a transaction by .create(operations) or .addOperation()')
    }
    const buffer = new ByteBuffer(ByteBuffer.DEFAULT_CAPACITY, ByteBuffer.LITTLE_ENDIAN)
    const temp = { ...this.transaction }
    try {
      Serializer.Transaction(buffer, temp)
    } catch (cause) {
      throw new Error('Unable to serialize transaction: ' + cause)
    }
    buffer.flip()
    const transactionData = new Uint8Array(buffer.toBuffer())
    const txId = bytesToHex(sha256(transactionData)).slice(0, 40)
    const effectiveChainId = chainId ?? this.chainId ?? config.chain_id
    const digest = sha256(new Uint8Array([...hexToBytes(effectiveChainId), ...transactionData]))
    return { digest, txId }
  }

  /**
   * Adds a signature to an already created transaction. Useful when signing with external tools or multisig.
   * Accepts a 130-character hex string, 65-byte Uint8Array, or Signature instance.
   * @param signature The signature in hex format, Uint8Array, or Signature instance
   * @returns The transaction with the added signature
   * @throws SteemValidationError if signature format is invalid
   */
  addSignature(signature: string | Uint8Array | Signature): TransactionType {
    if (!this.transaction) {
      throw new Error('First create a transaction by .create(operations)')
    }
    let sigStr: string
    if (signature instanceof Signature) {
      sigStr = signature.customToString()
    } else if (signature instanceof Uint8Array) {
      if (signature.length !== 65) {
        throw new SteemValidationError('Signature buffer must be exactly 65 bytes', {
          field: 'signature',
          value: signature
        })
      }
      sigStr = bytesToHex(signature)
    } else if (typeof signature === 'string') {
      if (signature.length !== 130) {
        throw new SteemValidationError('Signature hex string must be exactly 130 characters long', {
          field: 'signature',
          value: signature
        })
      }
      sigStr = signature
    } else {
      throw new SteemValidationError(
        'Signature must be a hex string, Uint8Array, or Signature instance',
        {
          field: 'signature',
          value: signature
        }
      )
    }
    this.transaction.signatures.push(sigStr)
    return this.transaction
  }

  /**
   * Returns a clean, JSON-serializable representation of the transaction.
   */
  toJSON(): TransactionType {
    if (!this.transaction) {
      throw new Error('No transaction to serialize to JSON')
    }
    return JSON.parse(JSON.stringify(this.transaction))
  }

  /**
   * Hydrates a Transaction instance from a JSON-serializable transaction object or JSON string.
   * @param json TransactionType object or JSON string
   * @param options Transaction options (chainId, nodes, timeout, retry)
   */
  static fromJSON(json: TransactionType | string, options?: TransactionOptions): Transaction {
    const parsed: TransactionType = typeof json === 'string' ? JSON.parse(json) : json
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.operations)) {
      throw new SteemValidationError('Invalid transaction JSON structure', {
        field: 'json',
        value: json
      })
    }
    const tx = new Transaction({
      ...options,
      transaction: parsed
    })
    tx.txId = tx.digest(options?.chainId).txId
    return tx
  }

  /**
   * Recovers the list of PublicKeys that signed this transaction.
   * @param chainId Optional chain ID override
   */
  getSigners(chainId?: string): PublicKey[] {
    if (
      !this.transaction ||
      !this.transaction.signatures ||
      this.transaction.signatures.length === 0
    ) {
      return []
    }
    const { digest } = this.digest(chainId)
    const signers: PublicKey[] = []
    for (const sigHex of this.transaction.signatures) {
      try {
        const sig = Signature.from(sigHex)
        const pubKey = sig.getPublicKey(digest)
        signers.push(pubKey)
      } catch {
        // Skip invalid signatures
      }
    }
    return signers
  }

  /**
   * Verifies whether this transaction has been signed by a given PublicKey or account authority.
   * @param accountOrKey PublicKey instance, public key string, or Steem account username
   * @param options Verification options (client, role, chainId)
   */
  async isSignedBy(
    accountOrKey: string | PublicKey,
    options?: {
      client?: Client
      role?: 'posting' | 'active' | 'owner'
      chainId?: string
    }
  ): Promise<boolean> {
    const signers = this.getSigners(options?.chainId)
    if (signers.length === 0) return false

    if (accountOrKey instanceof PublicKey) {
      const targetHex = bytesToHex(accountOrKey.key)
      return signers.some((s) => bytesToHex(s.key) === targetHex)
    }

    if (typeof accountOrKey === 'string') {
      if (accountOrKey.length >= 51) {
        try {
          const targetKey = PublicKey.from(accountOrKey)
          const targetHex = bytesToHex(targetKey.key)
          return signers.some((s) => bytesToHex(s.key) === targetHex)
        } catch {
          // Continue as account username
        }
      }

      const role = options?.role ?? 'posting'
      let account: any
      if (options?.client) {
        const [acc] = await options.client.database.getAccounts([accountOrKey])
        account = acc
      } else {
        const [acc] = await callRPC<any[]>(
          'condenser_api.get_accounts',
          [[accountOrKey]],
          this.timeout,
          this.retry,
          this.nodes,
          this.nodeHealth
        )
        account = acc
      }
      if (!account || !account[role]) return false
      return isAuthoritySatisfied(account[role], signers)
    }

    return false
  }

  /** Get status of this transaction. */
  async checkStatus(): Promise<TransactionStatus> {
    if (!this.txId) {
      this.txId = this.digest().txId
    }
    try {
      return await callRPC(
        'transaction_status_api.find_transaction',
        {
          transaction_id: this.txId,
          expiration: this.transaction?.expiration
        },
        this.timeout,
        this.retry,
        this.nodes,
        this.nodeHealth
      )
    } catch {
      return { status: 'unknown' }
    }
  }

  /**
   * Creates the transaction structure and initializes it with blockchain data.
   * Retrieves current head block information and sets up reference block data.
   * @private
   * @param expiration Transaction expiration in milliseconds
   */
  private createTransaction = async (expiration: number) => {
    const props = await cachedRPC(
      'condenser_api.get_dynamic_global_properties',
      [],
      this.timeout,
      this.retry,
      this.nodes,
      this.nodeHealth
    )
    const bytes = hexToBytes(props.head_block_id)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const refBlockPrefix = view.getUint32(4, true)
    const headTimeMs = chainTime(props.time)
    const expirationIso = new Date(headTimeMs + expiration).toISOString().slice(0, -5)
    this.transaction = {
      expiration: expirationIso,
      extensions: [],
      operations: [],
      ref_block_num: props.head_block_number & 0xffff,
      ref_block_prefix: refBlockPrefix,
      signatures: []
    }
  }
}
