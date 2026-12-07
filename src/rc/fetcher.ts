import type { Client } from '../Client.js'
import { SteemValidationError } from '../errors.js'
import type { DynamicGlobalProperties } from '../types.js'
import { callRPC } from '../helpers/call.js'
import type { RCAccount } from '../helpers/rc.js'
import type {
  RcEstimationContext,
  RcResourceParamsResponse,
  RcResourcePoolResponse,
  TotalVestingSharesInput
} from './math.js'

/** Default cache lifetime (60s) for pool & total_vesting_shares RPC snapshots. */
export const DEFAULT_RC_POOL_CACHE_TTL_MS = 60_000

export interface FetchAccountRcSnapshotOptions {
  client?: Client
  timeout?: number
  poolCacheTtlMs?: number
  forceRefresh?: boolean
}

export interface AccountRcSnapshot {
  account: RCAccount
  context: RcEstimationContext
  fetchedAtMs: number
}

interface PoolAndDgpCacheEntry {
  resourcePool: RcResourcePoolResponse
  totalVestingShares: TotalVestingSharesInput
  fetchedAtMs: number
}

const clientParamsCache = new WeakMap<Client, RcResourceParamsResponse>()
const clientPoolCache = new WeakMap<Client, PoolAndDgpCacheEntry>()

let defaultParamsCache: RcResourceParamsResponse | null = null
let defaultPoolCache: PoolAndDgpCacheEntry | null = null

/** Clears in-memory RC resource param and pool caches (useful in tests or node switches). */
export function clearRcSnapshotCache(client?: Client): void {
  if (client) {
    clientParamsCache.delete(client)
    clientPoolCache.delete(client)
    return
  }
  defaultParamsCache = null
  defaultPoolCache = null
}

async function rpcCall<T>(
  method: string,
  params: object | any[] | undefined,
  options?: FetchAccountRcSnapshotOptions
): Promise<T> {
  if (options?.client) {
    return options.client.call<T>(method, params, options.timeout)
  }
  return callRPC<T>(method, params, options?.timeout)
}

/**
 * Fetches live account RC mana together with consensus RC resource params, pool levels,
 * and `total_vesting_shares`. Uses an in-memory static cache for `get_resource_params`
 * and a caller-controlled TTL cache (default 60s) for pool / global properties.
 */
export async function fetchAccountRcSnapshot(
  username: string,
  options?: FetchAccountRcSnapshotOptions
): Promise<AccountRcSnapshot> {
  const cleanUser = username.trim().replace(/^@/, '')
  if (!cleanUser) {
    throw new SteemValidationError('Username is required to fetch RC snapshot', {
      field: 'username'
    })
  }

  const nowMs = Date.now()
  const ttlMs = options?.poolCacheTtlMs ?? DEFAULT_RC_POOL_CACHE_TTL_MS
  const forceRefresh = Boolean(options?.forceRefresh)
  const client = options?.client

  const cachedParams = forceRefresh
    ? undefined
    : client
      ? clientParamsCache.get(client)
      : (defaultParamsCache ?? undefined)

  const rawPoolCache = client ? clientPoolCache.get(client) : (defaultPoolCache ?? undefined)
  const validPoolCache =
    !forceRefresh && rawPoolCache && ttlMs > 0 && nowMs - rawPoolCache.fetchedAtMs < ttlMs
      ? rawPoolCache
      : undefined

  const rcAccountsPromise = rpcCall<{ rc_accounts?: RCAccount[] }>(
    'rc_api.find_rc_accounts',
    { accounts: [cleanUser] },
    options
  )

  const paramsPromise = cachedParams
    ? Promise.resolve(cachedParams)
    : rpcCall<RcResourceParamsResponse>('rc_api.get_resource_params', {}, options).then((res) => {
        if (client) {
          clientParamsCache.set(client, res)
        } else {
          defaultParamsCache = res
        }
        return res
      })

  const poolAndDgpPromise: Promise<PoolAndDgpCacheEntry> = validPoolCache
    ? Promise.resolve(validPoolCache)
    : Promise.all([
        rpcCall<RcResourcePoolResponse>('rc_api.get_resource_pool', {}, options),
        rpcCall<DynamicGlobalProperties>('condenser_api.get_dynamic_global_properties', [], options)
      ]).then(([resourcePool, dgp]) => {
        const entry: PoolAndDgpCacheEntry = {
          resourcePool,
          totalVestingShares: dgp.total_vesting_shares,
          fetchedAtMs: Date.now()
        }
        if (client) {
          clientPoolCache.set(client, entry)
        } else {
          defaultPoolCache = entry
        }
        return entry
      })

  const [rcAccountsRes, resourceParams, poolAndDgp] = await Promise.all([
    rcAccountsPromise,
    paramsPromise,
    poolAndDgpPromise
  ])

  const account = rcAccountsRes?.rc_accounts?.find((acc) => acc.account === cleanUser)
  if (!account) {
    throw new SteemValidationError(`RC account not found: ${cleanUser}`, { field: 'username' })
  }

  return {
    account,
    context: {
      resourceParams,
      resourcePool: poolAndDgp.resourcePool,
      totalVestingShares: poolAndDgp.totalVestingShares
    },
    fetchedAtMs: nowMs
  }
}
