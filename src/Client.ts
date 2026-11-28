import { callRPC, callRPCBatch, callWithQuorum } from './helpers/call.js'
import { config } from './config.js'
import { Transaction, TransactionOptions } from './Transaction.js'
import { PrivateKey } from './helpers/PrivateKey.js'
import { PublicKey } from './helpers/PublicKey.js'
import { NodeHealthTracker } from './helpers/nodeHealth.js'
import {
  streamBlocks,
  streamOperations,
  streamBlockNumbers,
  StreamOptions,
  StreamOperationsOptions
} from './helpers/stream.js'
import {
  calculateRCMana,
  findRCAccounts,
  getRCMana,
  getAccountCreationCostRC,
  getRCParams,
  getRCPool,
  RCAccount,
  RCManaResult
} from './helpers/rc.js'
import * as memoHelpers from './helpers/memo.js'
import * as utilsHelpers from './helpers/utils.js'
import * as authorityHelpers from './helpers/authority.js'
import {
  rerankTrending,
  buildColdStartFeed,
  hydrateUserSignals,
  type FeedPost,
  type RankedFeedPost,
  type RerankTrendingOptions,
  type ColdStartFeedOptions,
  type HydrateUserSignalsOptions,
  type UserSignals
} from './feeds/index.js'
import type {
  ExtendedAccount,
  DynamicGlobalProperties,
  VestingDelegation,
  Operation,
  BroadcastResult,
  TransactionType,
  Block,
  AppliedOperation,
  AnyOperation,
  Account,
  Authority,
  CommentOptionsOperation,
  WitnessSetPropertiesOperation,
  AccountUpdate2Operation
} from './types.js'
import type { CommentOptionsConfig, WitnessProps } from './helpers/utils.js'

export interface ClientOptions {
  timeout?: number
  retry?: number
  chainId?: string
  addressPrefix?: string
}

export interface ClientConfig {
  addressPrefix: string
  chainId: string
  nodes: string[]
  timeout: number
  retry: number
}

export class DatabaseAPI {
  constructor(private client: Client) {}

  /**
   * Return extended accounts by username list.
   */
  async getAccounts(names: string[]): Promise<ExtendedAccount[]> {
    return callRPC<ExtendedAccount[]>(
      'condenser_api.get_accounts',
      [names],
      this.client.timeout,
      this.client.retry,
      this.client.nodes,
      this.client.nodeHealth
    )
  }

  /**
   * Return dynamic global properties.
   */
  async getDynamicGlobalProperties(): Promise<DynamicGlobalProperties> {
    return callRPC<DynamicGlobalProperties>(
      'condenser_api.get_dynamic_global_properties',
      [],
      this.client.timeout,
      this.client.retry,
      this.client.nodes,
      this.client.nodeHealth
    )
  }

  /**
   * Return active vesting delegations from an account.
   */
  async getVestingDelegations(
    account: string,
    from = '',
    limit = 1000
  ): Promise<VestingDelegation[]> {
    return callRPC<VestingDelegation[]>(
      'condenser_api.get_vesting_delegations',
      [account, from, limit],
      this.client.timeout,
      this.client.retry,
      this.client.nodes,
      this.client.nodeHealth
    )
  }

  /**
   * Generic database/condenser_api call.
   */
  async call<T = any>(method: string, params: any[] | object = []): Promise<T> {
    const fullMethod = method.includes('.') ? method : `condenser_api.${method}`
    return callRPC<T>(
      fullMethod,
      params,
      this.client.timeout,
      this.client.retry,
      this.client.nodes,
      this.client.nodeHealth
    )
  }
}

export class BroadcastAPI {
  constructor(private client: Client) {}

  /**
   * Sign and broadcast a list of operations with private key(s).
   */
  async sendOperations(
    operations: Operation[],
    key: PrivateKey | PrivateKey[]
  ): Promise<BroadcastResult> {
    const tx = new Transaction({
      chainId: this.client.chainId,
      nodes: this.client.nodes,
      timeout: this.client.timeout,
      retry: this.client.retry,
      nodeHealth: this.client.nodeHealth,
      addressPrefix: this.client.addressPrefix
    })
    await tx.create(operations)
    const keys = Array.isArray(key) ? key : [key]
    for (const k of keys) {
      tx.sign(k)
    }
    return tx.broadcast()
  }

  /**
   * Sign a transaction object with private key (compatibility wrapper).
   */
  sign(
    transaction: TransactionType | Transaction | any,
    key: PrivateKey | PrivateKey[]
  ): TransactionType {
    const tx = new Transaction({
      transaction,
      chainId: this.client.chainId,
      nodes: this.client.nodes,
      timeout: this.client.timeout,
      retry: this.client.retry,
      nodeHealth: this.client.nodeHealth,
      addressPrefix: this.client.addressPrefix
    })
    const keys = Array.isArray(key) ? key : [key]
    for (const k of keys) {
      tx.sign(k)
    }
    return tx.transaction!
  }
}

export class RCAPI {
  constructor(private client: Client) {}

  /**
   * Look up RC account data for usernames.
   */
  async findRCAccounts(accounts: string[]): Promise<RCAccount[]> {
    return findRCAccounts(accounts, { client: this.client, timeout: this.client.timeout })
  }

  /**
   * Get RC mana and regeneration percentage for an account.
   */
  async getRCMana(
    account: string | RCAccount | Account,
    headBlockTime?: number
  ): Promise<RCManaResult> {
    return getRCMana(account, {
      client: this.client,
      headBlockTime,
      timeout: this.client.timeout
    })
  }

  /**
   * Get dynamic RC resource params.
   */
  async getParams(): Promise<any> {
    return getRCParams({ client: this.client, timeout: this.client.timeout })
  }

  /**
   * Get dynamic RC resource pool.
   */
  async getPool(): Promise<any> {
    return getRCPool({ client: this.client, timeout: this.client.timeout })
  }

  /**
   * Calculate account creation cost in Resource Credits (RC).
   */
  async getAccountCreationCost(): Promise<number> {
    return getAccountCreationCostRC({ client: this.client, timeout: this.client.timeout })
  }

  /**
   * Pure math calculation of RC mana.
   */
  calculateRCMana = calculateRCMana
}

export class ClientMemoAPI {
  constructor(private client: Client) {}

  encode(
    privateKey: string | PrivateKey,
    destinationPublicKey: string | PublicKey,
    memo: string
  ): string {
    return memoHelpers.encode(
      privateKey,
      destinationPublicKey,
      memo,
      undefined,
      this.client.addressPrefix
    )
  }

  decode(privateKey: string | PrivateKey, memo: string): string {
    return memoHelpers.decode(privateKey, memo)
  }

  async encodeForAccount(
    privateKey: string | PrivateKey,
    receiverUsername: string,
    memo: string,
    keyRole: 'memo' | 'posting' | 'active' = 'memo'
  ): Promise<string> {
    return memoHelpers.encodeForAccount(privateKey, receiverUsername, memo, {
      client: this.client,
      keyRole,
      addressPrefix: this.client.addressPrefix
    })
  }
}

export class ClientUtilsAPI {
  constructor(private client: Client) {}

  signMessage(message: string, key: PrivateKey | string): string {
    return utilsHelpers.signMessage(message, key)
  }

  async verifyMessage(
    message: string,
    signature: string,
    accountOrPublicKey: string | PublicKey,
    role: 'owner' | 'active' | 'posting' | 'memo' = 'posting'
  ): Promise<boolean> {
    return utilsHelpers.verifyMessage(message, signature, accountOrPublicKey, role, {
      client: this.client
    })
  }

  async getKeyRole(
    account: string | Account,
    key: string | PublicKey | PrivateKey
  ): Promise<'owner' | 'active' | 'posting' | 'memo' | null> {
    return utilsHelpers.getKeyRole(account, key, { client: this.client })
  }

  commentOptions(
    author: string,
    permlink: string,
    options?: CommentOptionsConfig
  ): ['comment_options', CommentOptionsOperation] {
    return utilsHelpers.commentOptions(author, permlink, options)
  }

  buildWitnessSetProperties(
    owner: string,
    props: WitnessProps
  ): ['witness_set_properties', WitnessSetPropertiesOperation] {
    return utilsHelpers.buildWitnessSetProperties(owner, props)
  }

  async accountExists(username: string): Promise<boolean> {
    return utilsHelpers.accountExists(username, { client: this.client })
  }

  async getProfile(username: string): Promise<Record<string, any>> {
    return utilsHelpers.getProfile(username, { client: this.client })
  }
}

export class ClientAuthorityAPI {
  constructor(private client: Client) {}

  hasAccountAuthority(
    account: Account | ExtendedAccount,
    role: 'owner' | 'active' | 'posting',
    authorizedAccount: string
  ): boolean {
    return authorityHelpers.hasAccountAuthority(account, role, authorizedAccount)
  }

  isAuthoritySatisfied(authority: Authority, signingPublicKeys: (string | PublicKey)[]): boolean {
    return authorityHelpers.isAuthoritySatisfied(authority, signingPublicKeys)
  }

  grantAccountAuthority(
    account: Account | ExtendedAccount,
    role: 'owner' | 'active' | 'posting',
    authorizedAccount: string,
    weight = 1
  ): ['account_update2', AccountUpdate2Operation] {
    return authorityHelpers.grantAccountAuthority(account, role, authorizedAccount, weight)
  }

  revokeAccountAuthority(
    account: Account | ExtendedAccount,
    role: 'owner' | 'active' | 'posting',
    authorizedAccount: string
  ): ['account_update2', AccountUpdate2Operation] {
    return authorityHelpers.revokeAccountAuthority(account, role, authorizedAccount)
  }
}

export class ClientFeedsAPI {
  constructor(private client: Client) {}

  /**
   * Reranks raw `bridge.get_ranked_posts` or `condenser_api` posts client-side.
   */
  rerankTrending<T extends FeedPost>(
    posts: readonly T[],
    options?: RerankTrendingOptions
  ): RankedFeedPost<T>[] {
    return rerankTrending(posts, options)
  }

  /**
   * Builds a cold-start diversified feed (Page 1 stratified, Page 2+ session-bandit).
   */
  buildColdStartFeed<T extends FeedPost>(
    posts: readonly T[],
    options?: ColdStartFeedOptions
  ): RankedFeedPost<T>[] {
    return buildColdStartFeed(posts, options)
  }

  /**
   * Hydrates on-chain behavioral signals for `username` using this Client's RPC pool.
   */
  async hydrateUserSignals(
    username: string,
    options?: Omit<HydrateUserSignalsOptions, 'client'>
  ): Promise<UserSignals> {
    return hydrateUserSignals(this.client, username, options)
  }
}

/**
 * High-level Steem RPC client providing isolated instance-scoped configuration,
 * smart circuit breaking, and complete namespace APIs (database, broadcast, rc, memo, utils, authority).
 */
export class Client {
  readonly database: DatabaseAPI
  readonly broadcast: BroadcastAPI
  readonly rc: RCAPI
  readonly memo: ClientMemoAPI
  readonly utils: ClientUtilsAPI
  readonly authority: ClientAuthorityAPI
  readonly feeds: ClientFeedsAPI
  readonly nodeHealth: NodeHealthTracker

  nodes: string[]
  timeout: number
  retry: number
  chainId?: string
  addressPrefix?: string

  constructor(address?: string | string[], options: ClientOptions = {}) {
    if (address && (!Array.isArray(address) || address.length > 0)) {
      this.nodes = Array.isArray(address) ? [...address] : [address]
    } else {
      this.nodes = [...config.nodes]
    }
    this.timeout = options.timeout ?? config.timeout
    this.retry = options.retry ?? config.retry
    this.chainId = options.chainId
    this.addressPrefix = options.addressPrefix
    this.nodeHealth = new NodeHealthTracker()

    this.database = new DatabaseAPI(this)
    this.broadcast = new BroadcastAPI(this)
    this.rc = new RCAPI(this)
    this.memo = new ClientMemoAPI(this)
    this.utils = new ClientUtilsAPI(this)
    this.authority = new ClientAuthorityAPI(this)
    this.feeds = new ClientFeedsAPI(this)
  }

  /**
   * Returns a resolved snapshot of this client's configuration.
   */
  get config(): ClientConfig {
    return {
      addressPrefix: this.addressPrefix ?? config.address_prefix,
      chainId: this.chainId ?? config.chain_id,
      nodes: [...this.nodes],
      timeout: this.timeout,
      retry: this.retry
    }
  }

  /**
   * Call any API method directly:
   * - client.call('condenser_api.get_accounts', [['steem']])
   * - client.call('condenser_api', 'get_accounts', [['steem']])
   */
  async call<T = any>(
    apiOrMethod: string,
    methodOrParams?: any,
    paramsOrTimeout?: any
  ): Promise<T> {
    let fullMethod: string
    let params: any
    let customTimeout: number | undefined

    if (typeof methodOrParams === 'string') {
      fullMethod = `${apiOrMethod}.${methodOrParams}`
      params = paramsOrTimeout ?? []
    } else {
      fullMethod = apiOrMethod
      params = methodOrParams ?? []
      if (typeof paramsOrTimeout === 'number') {
        customTimeout = paramsOrTimeout
      }
    }

    return callRPC<T>(
      fullMethod,
      params,
      customTimeout ?? this.timeout,
      this.retry,
      this.nodes,
      this.nodeHealth
    )
  }

  /**
   * Calls `method` once per entry of `paramsList` in a single JSON-RPC batch request.
   */
  async callBatch<T = any>(method: string, paramsList: unknown[], timeout?: number): Promise<T[]> {
    return callRPCBatch<T>(
      method,
      paramsList,
      timeout ?? this.timeout,
      this.retry,
      this.nodes,
      this.nodeHealth
    )
  }

  /**
   * Make a JSON-RPC call with quorum consensus across multiple nodes in this client's pool.
   */
  async callWithQuorum<T = any>(
    method: string,
    params: any[] | object = [],
    quorum = 2
  ): Promise<T> {
    return callWithQuorum<T>(method, params, quorum, this.nodes, this.timeout, this.nodeHealth)
  }

  /**
   * Creates a new Transaction bound to this client's configuration (chainId, nodes, timeout, retry).
   */
  createTransaction(operations?: Operation[], options?: TransactionOptions): Transaction {
    const tx = new Transaction({
      chainId: this.chainId,
      nodes: this.nodes,
      timeout: this.timeout,
      retry: this.retry,
      nodeHealth: this.nodeHealth,
      addressPrefix: this.addressPrefix,
      ...options
    })
    if (operations && operations.length > 0) {
      tx.transaction = {
        expiration: new Date(Date.now() + (options?.expiration ?? 60_000))
          .toISOString()
          .slice(0, -5),
        extensions: [],
        operations,
        ref_block_num: 0,
        ref_block_prefix: 0,
        signatures: []
      }
    }
    return tx
  }

  /**
   * Streams irreversible blocks using this client's nodes.
   */
  streamBlocks(options: StreamOptions = {}): AsyncGenerator<Block> {
    return streamBlocks({
      nodes: this.nodes,
      timeout: this.timeout,
      retry: this.retry,
      nodeHealth: this.nodeHealth,
      ...options
    })
  }

  /**
   * Streams block operations using this client's nodes.
   */
  streamOperations(
    options?: StreamOperationsOptions
  ): AsyncGenerator<AppliedOperation<AnyOperation>>
  streamOperations<T extends AnyOperation = AnyOperation>(
    filter: string | string[],
    options?: StreamOperationsOptions
  ): AsyncGenerator<AppliedOperation<T>>
  streamOperations<T extends AnyOperation = AnyOperation>(
    filterOrOptions?: string | string[] | StreamOperationsOptions,
    maybeOptions?: StreamOperationsOptions
  ): AsyncGenerator<AppliedOperation<T>> {
    const clientDefaults = {
      nodes: this.nodes,
      timeout: this.timeout,
      retry: this.retry,
      nodeHealth: this.nodeHealth
    }
    if (typeof filterOrOptions === 'string' || Array.isArray(filterOrOptions)) {
      return streamOperations<T>(filterOrOptions, { ...clientDefaults, ...maybeOptions })
    }
    return streamOperations({
      ...clientDefaults,
      ...filterOrOptions
    }) as AsyncGenerator<AppliedOperation<T>>
  }

  /**
   * Streams block numbers using this client's nodes.
   */
  streamBlockNumbers(options: StreamOptions = {}): AsyncGenerator<number> {
    return streamBlockNumbers({
      nodes: this.nodes,
      timeout: this.timeout,
      retry: this.retry,
      nodeHealth: this.nodeHealth,
      ...options
    })
  }
}
