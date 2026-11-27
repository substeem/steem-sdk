import { callRPC } from './call.js'
import type { Client } from '../Client.js'
import type { Account, DynamicGlobalProperties } from '../types.js'

/**
 * 5 days in seconds for 100% RC regeneration from 0.
 */
export const STEEM_RC_REGEN_TIME = 432_000

export interface RCManabar {
  current_mana: string | number
  last_update_time: number
}

export interface RCAccount {
  account: string
  rc_manabar: RCManabar
  max_rc: string | number
  max_rc_creation_adjustment?:
    | {
        amount: string | number
        nai: string
        precision: number
      }
    | string
  delegated_rc?: string | number
  received_delegated_rc?: string | number
}

export interface RCManaResult {
  current_mana: number
  max_mana: number
  percentage: number
}

export interface RCOptions {
  client?: Client
  timeout?: number
}

export interface GetRCManaOptions extends RCOptions {
  headBlockTime?: number
}

/**
 * Pure math: Calculates the current RC mana and regeneration percentage
 * according to Steem consensus rules.
 *
 * @param rcManabar The account's RC manabar containing current_mana and last_update_time.
 * @param maxRC The account's max_rc value.
 * @param headBlockTimeSeconds Unix timestamp in seconds of the current block time (defaults to now).
 */
export function calculateRCMana(
  rcManabar: RCManabar,
  maxRC: string | number,
  headBlockTimeSeconds?: number
): RCManaResult {
  const max = Number(maxRC)
  if (!max || isNaN(max) || max <= 0) {
    return { current_mana: 0, max_mana: 0, percentage: 0 }
  }

  const nowSec = headBlockTimeSeconds ?? Math.floor(Date.now() / 1000)
  const lastUpdateTime = Number(rcManabar.last_update_time)
  let currentMana = Number(rcManabar.current_mana)

  if (isNaN(currentMana)) currentMana = 0

  const elapsed = Math.max(0, nowSec - lastUpdateTime)
  currentMana += (max * elapsed) / STEEM_RC_REGEN_TIME

  if (currentMana > max) {
    currentMana = max
  }

  const percentage = Math.max(0, Math.min(100, (currentMana / max) * 100))
  return {
    current_mana: Math.floor(currentMana),
    max_mana: max,
    percentage: Math.round(percentage * 100) / 100
  }
}

/**
 * Queries rc_api.find_rc_accounts for an array of account names.
 */
export async function findRCAccounts(
  accounts: string[],
  options?: RCOptions
): Promise<RCAccount[]> {
  if (!accounts || accounts.length === 0) return []

  const result = options?.client
    ? await options.client.call('rc_api.find_rc_accounts', { accounts }, options.timeout)
    : await callRPC('rc_api.find_rc_accounts', { accounts }, options?.timeout)

  return (result as { rc_accounts?: RCAccount[] })?.rc_accounts ?? []
}

/**
 * Resolves the RC mana for a given account name or account object.
 */
export async function getRCMana(
  account: string | RCAccount | Account,
  options?: GetRCManaOptions
): Promise<RCManaResult> {
  let rcAccount: RCAccount | undefined

  if (typeof account === 'string') {
    const list = await findRCAccounts([account], options)
    rcAccount = list[0]
  } else if ('rc_manabar' in account && 'max_rc' in account) {
    rcAccount = account as RCAccount
  } else if ('name' in account) {
    const list = await findRCAccounts([account.name], options)
    rcAccount = list[0]
  }

  if (!rcAccount) {
    return { current_mana: 0, max_mana: 0, percentage: 0 }
  }

  let headBlockTime = options?.headBlockTime
  if (!headBlockTime) {
    try {
      const dgp = options?.client
        ? ((await options.client.call(
            'condenser_api.get_dynamic_global_properties',
            [],
            options.timeout
          )) as DynamicGlobalProperties)
        : ((await callRPC(
            'condenser_api.get_dynamic_global_properties',
            [],
            options?.timeout
          )) as DynamicGlobalProperties)

      if (dgp?.time) {
        headBlockTime = Math.floor(
          new Date(dgp.time.endsWith('Z') ? dgp.time : dgp.time + 'Z').getTime() / 1000
        )
      }
    } catch {
      headBlockTime = Math.floor(Date.now() / 1000)
    }
  }

  return calculateRCMana(rcAccount.rc_manabar, rcAccount.max_rc, headBlockTime)
}

/**
 * Queries rc_api.get_resource_params.
 */
export async function getRCParams(options?: RCOptions): Promise<any> {
  return options?.client
    ? await options.client.call('rc_api.get_resource_params', {}, options.timeout)
    : await callRPC('rc_api.get_resource_params', {}, options?.timeout)
}

/**
 * Queries rc_api.get_resource_pool.
 */
export async function getRCPool(options?: RCOptions): Promise<any> {
  return options?.client
    ? await options.client.call('rc_api.get_resource_pool', {}, options.timeout)
    : await callRPC('rc_api.get_resource_pool', {}, options?.timeout)
}

/**
 * Calculates or looks up the live RC cost for claiming/creating an account on Steem
 * using Steem's `compute_rc_cost_of_resource` consensus curve formula.
 */
export async function getAccountCreationCostRC(options?: RCOptions): Promise<number> {
  try {
    const dgpPromise = options?.client
      ? options.client.call<DynamicGlobalProperties>(
          'condenser_api.get_dynamic_global_properties',
          [],
          options.timeout
        )
      : callRPC<DynamicGlobalProperties>(
          'condenser_api.get_dynamic_global_properties',
          [],
          options?.timeout
        )

    const [params, pool, dgp] = await Promise.all([
      getRCParams(options),
      getRCPool(options),
      dgpPromise
    ])

    const newAccParams = params?.resource_params?.resource_new_accounts
    const newAccPool = pool?.resource_pool?.resource_new_accounts?.pool
    const totalVestingRaw = dgp?.total_vesting_shares

    if (newAccParams && newAccPool !== undefined && totalVestingRaw) {
      let totalVestingMicroVests = 0n
      if (typeof totalVestingRaw === 'string') {
        const [amtStr] = totalVestingRaw.trim().split(/\s+/)
        const [whole, frac = ''] = amtStr.split('.')
        totalVestingMicroVests = BigInt(whole + frac.padEnd(6, '0').slice(0, 6))
      } else if (typeof totalVestingRaw === 'object' && 'amount' in totalVestingRaw) {
        totalVestingMicroVests = BigInt((totalVestingRaw as any).amount)
      }

      // rc_regen = total_vesting_shares / (STEEM_RC_REGEN_TIME / STEEM_BLOCK_INTERVAL)
      const rcRegen = totalVestingMicroVests / BigInt(STEEM_RC_REGEN_TIME / 3)
      if (rcRegen > 0n) {
        const coeffA = BigInt(newAccParams.price_curve_params.coeff_a)
        const coeffB = BigInt(newAccParams.price_curve_params.coeff_b)
        const shift = BigInt(newAccParams.price_curve_params.shift)
        const resourceUnit = BigInt(newAccParams.resource_dynamics_params?.resource_unit ?? 10_000)
        const poolVal = BigInt(newAccPool)

        // Steem compute_rc_cost_of_resource:
        // num = (((rc_regen * coeff_a) >> shift) + 1) * resource_unit
        // denom = coeff_b + max(0, pool)
        // cost = (num / denom) + 1
        const num = (((rcRegen * coeffA) >> shift) + 1n) * resourceUnit
        const denom = coeffB + (poolVal > 0n ? poolVal : 0n)
        if (denom > 0n) {
          const cost = num / denom + 1n
          if (cost > 0n) {
            return Number(cost)
          }
        }
      }
    }
  } catch {
    // Fallback to average historical account creation cost (~3.5 billion RC)
  }
  return 3_500_000_000
}
