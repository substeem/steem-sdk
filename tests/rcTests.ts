import assert from 'node:assert/strict'
import {
  RC_REGEN_SECONDS,
  clearRcSnapshotCache,
  computeCurrentRcMana,
  computeResourceCost,
  estimateCommentCost,
  estimateCustomJsonCapacity,
  estimateCustomJsonCost,
  estimateReplyCapacity,
  estimateTransferCapacity,
  estimateTransferCost,
  estimateVoteCapacity,
  estimateVoteCost,
  fetchAccountRcSnapshot,
  formatRcRefillEta,
  parseTotalVestingMicroVests,
  type RcEstimationContext
} from '../src/rc/index.js'

const SAMPLE_RC_CONTEXT: RcEstimationContext = {
  totalVestingShares: '200000000000.000000 VESTS',
  resourceParams: {
    resource_params: {
      resource_history_bytes: {
        price_curve_params: {
          coeff_a: '14034213032882683904',
          coeff_b: 211332338,
          shift: 52
        },
        resource_dynamics_params: { resource_unit: 1 }
      },
      resource_state_bytes: {
        price_curve_params: {
          coeff_a: '14034213032882683904',
          coeff_b: '169065870315',
          shift: 52
        },
        resource_dynamics_params: { resource_unit: 1 }
      },
      resource_execution_time: {
        price_curve_params: {
          coeff_a: '14034213032882683904',
          coeff_b: '50024969847',
          shift: 52
        },
        resource_dynamics_params: { resource_unit: 1 }
      }
    },
    size_info: {
      resource_state_bytes: {
        STATE_BYTES_SCALE: 10000,
        comment_object_base_size: 2010000,
        comment_object_permlink_char_size: 10000,
        comment_object_parent_permlink_char_size: 20000,
        transaction_object_base_size: 6090,
        transaction_object_byte_size: 174
      },
      resource_execution_time: {
        comment_operation_exec_time: 114100
      }
    }
  },
  resourcePool: {
    resource_pool: {
      resource_history_bytes: { pool: '26588245549' },
      resource_state_bytes: { pool: '21245127511739' },
      resource_execution_time: { pool: '6350851637356' }
    }
  }
}

export async function rcTests(): Promise<void> {
  console.log('\nTesting Steem RC reply estimator...\n')

  let totalTests = 0
  let passedTests = 0

  const runTest = async (name: string, fn: () => void | Promise<void>) => {
    totalTests++
    try {
      await fn()
      console.log(`✅ ${name}`)
      passedTests++
    } catch (error) {
      console.log(`❌ ${name}:`, error)
    }
  }

  await runTest('parseTotalVestingMicroVests parses VESTS strings and NAI amounts', () => {
    assert.equal(parseTotalVestingMicroVests('12345.678901 VESTS'), 12_345_678_901n)
    assert.equal(parseTotalVestingMicroVests({ amount: '999000000' }), 999_000_000n)
    assert.throws(() => parseTotalVestingMicroVests('0.000000 VESTS'), /positive/i)
  })

  await runTest('computeCurrentRcMana regenerates linearly at 0, 216000, and 432000 seconds', () => {
    const baseTime = 1_700_000_000
    const maxRc = 10_000_000_000n

    assert.equal(
      computeCurrentRcMana({ current_mana: '2000000000', last_update_time: baseTime }, maxRc, baseTime),
      2_000_000_000n
    )
    // Half regen window (216000s = 50% of maxRc added -> 2B + 5B = 7B)
    assert.equal(
      computeCurrentRcMana(
        { current_mana: '2000000000', last_update_time: baseTime },
        maxRc,
        baseTime + 216_000
      ),
      7_000_000_000n
    )
    // Full regen window (432000s -> capped cleanly at maxRc)
    assert.equal(
      computeCurrentRcMana(
        { current_mana: '2000000000', last_update_time: baseTime },
        maxRc,
        baseTime + Number(RC_REGEN_SECONDS)
      ),
      maxRc
    )
    // Negative elapsed time never decreases stored mana
    assert.equal(
      computeCurrentRcMana(
        { current_mana: '2000000000', last_update_time: baseTime },
        maxRc,
        baseTime - 100
      ),
      2_000_000_000n
    )
  })

  await runTest('computeResourceCost evaluates Steem BigInt price curve without precision loss', () => {
    const historyCost100 = computeResourceCost(
      SAMPLE_RC_CONTEXT.resourceParams.resource_params.resource_history_bytes,
      SAMPLE_RC_CONTEXT.resourcePool.resource_pool.resource_history_bytes,
      100,
      SAMPLE_RC_CONTEXT.totalVestingShares
    )
    const historyCost200 = computeResourceCost(
      SAMPLE_RC_CONTEXT.resourceParams.resource_params.resource_history_bytes,
      SAMPLE_RC_CONTEXT.resourcePool.resource_pool.resource_history_bytes,
      200,
      SAMPLE_RC_CONTEXT.totalVestingShares
    )
    assert.equal(historyCost200, historyCost100 * 2n)
    assert.ok(historyCost100 > 1_000_000n)
  })

  await runTest('repliesRemaining drops cleanly as draft byte length increases from 100 to 4000 bytes', () => {
    const now = 1_700_000_000
    const account = {
      account: 'minnow',
      max_rc: '5000000000',
      rc_manabar: { current_mana: '5000000000', last_update_time: now }
    }

    const cost100 = estimateCommentCost(SAMPLE_RC_CONTEXT, 100)
    const cost4000 = estimateCommentCost(SAMPLE_RC_CONTEXT, 4000)
    assert.ok(cost4000 > cost100, '4000-byte draft must cost more RC than 100-byte draft')

    const est100 = estimateReplyCapacity(account, SAMPLE_RC_CONTEXT, 100, now)
    const est4000 = estimateReplyCapacity(account, SAMPLE_RC_CONTEXT, 4000, now)

    assert.ok(est100.repliesRemaining > est4000.repliesRemaining)
    assert.equal(est100.canReplyNow, true)
    assert.equal(est100.secondsUntilNextReply, 0)
  })

  await runTest('secondsUntilNextReply rounds up ceiling seconds accurately', () => {
    const now = 1_700_000_000
    const replyCost = estimateCommentCost(SAMPLE_RC_CONTEXT, 500)
    // Make maxRc = 4_320_000_000n so regen rate is 10_000n RC/sec cleanly
    const maxRc = 4_320_000_000n
    const storedMana = replyCost - 25_001n // deficit = 25,001 -> ceil(25001 / 10000) = 3 sec

    const estimate = estimateReplyCapacity(
      {
        account: 'recovering',
        max_rc: maxRc,
        rc_manabar: { current_mana: storedMana, last_update_time: now }
      },
      SAMPLE_RC_CONTEXT,
      500,
      now
    )

    assert.equal(estimate.canEverAffordReply, true)
    assert.equal(estimate.canReplyNow, false)
    assert.equal(estimate.repliesRemaining, 0)
    assert.equal(estimate.secondsUntilNextReply, 3)
  })

  await runTest('guards small accounts where maxRc < replyCost (canEverAffordReply: false)', () => {
    const now = 1_700_000_000
    const replyCost = estimateCommentCost(SAMPLE_RC_CONTEXT, 500)
    const tinyMax = replyCost - 1n

    const estimate = estimateReplyCapacity(
      {
        account: 'dustaccount',
        max_rc: tinyMax,
        rc_manabar: { current_mana: tinyMax, last_update_time: now }
      },
      SAMPLE_RC_CONTEXT,
      500,
      now
    )

    assert.equal(estimate.canEverAffordReply, false)
    assert.equal(estimate.canReplyNow, false)
    assert.equal(estimate.repliesRemaining, 0)
    assert.equal(estimate.secondsUntilNextReply, Infinity)
  })

  await runTest('formatRcRefillEta formats human readable intervals', () => {
    assert.equal(formatRcRefillEta(0), 'now')
    assert.equal(formatRcRefillEta(45), '< 1 min')
    assert.equal(formatRcRefillEta(61), '2 min')
    assert.equal(formatRcRefillEta(3600 * 2 + 60 * 15), '2 hr 15 min')
    assert.equal(formatRcRefillEta(86400 + 3600 * 3), '1 day 3 hr')
    assert.equal(formatRcRefillEta(Infinity), '--')
  })

  await runTest('fetchAccountRcSnapshot caches resource_params and TTL pools per client', async () => {
    const counts = { find: 0, params: 0, pool: 0, dgp: 0 }
    const mockClient = {
      async call(method: string) {
        if (method === 'rc_api.find_rc_accounts') {
          counts.find++
          return {
            rc_accounts: [
              {
                account: 'alice',
                max_rc: '9000000000',
                rc_manabar: { current_mana: '9000000000', last_update_time: 1_700_000_000 }
              }
            ]
          }
        }
        if (method === 'rc_api.get_resource_params') {
          counts.params++
          return SAMPLE_RC_CONTEXT.resourceParams
        }
        if (method === 'rc_api.get_resource_pool') {
          counts.pool++
          return SAMPLE_RC_CONTEXT.resourcePool
        }
        if (method === 'condenser_api.get_dynamic_global_properties') {
          counts.dgp++
          return { total_vesting_shares: SAMPLE_RC_CONTEXT.totalVestingShares }
        }
        throw new Error(`Unexpected method: ${method}`)
      }
    } as any

    clearRcSnapshotCache(mockClient)
    const snap1 = await fetchAccountRcSnapshot('@alice', { client: mockClient, poolCacheTtlMs: 60_000 })
    const snap2 = await fetchAccountRcSnapshot('alice', { client: mockClient, poolCacheTtlMs: 60_000 })

    assert.equal(snap1.account.account, 'alice')
    assert.equal(snap2.account.account, 'alice')
    assert.equal(counts.find, 2)
    assert.equal(counts.params, 1)
    assert.equal(counts.pool, 1)
    assert.equal(counts.dgp, 1)
  })

  await runTest('estimates vote, transfer, and custom_json RC costs & capacities cleanly', () => {
    const now = 1_700_000_000
    const commentCost = estimateCommentCost(SAMPLE_RC_CONTEXT, 200)
    const voteCost = estimateVoteCost(SAMPLE_RC_CONTEXT)
    const transferPlainCost = estimateTransferCost(SAMPLE_RC_CONTEXT, 0)
    const transferMemoCost = estimateTransferCost(SAMPLE_RC_CONTEXT, 200)
    const customJsonSmallCost = estimateCustomJsonCost(SAMPLE_RC_CONTEXT, 64)
    const customJsonLargeCost = estimateCustomJsonCost(SAMPLE_RC_CONTEXT, 1024)

    assert.ok(transferPlainCost > 0n && transferPlainCost < voteCost)
    assert.ok(voteCost < commentCost)
    assert.ok(transferMemoCost > transferPlainCost)
    assert.ok(customJsonLargeCost > customJsonSmallCost)

    const account = {
      account: 'bob',
      max_rc: voteCost * 25n,
      rc_manabar: { current_mana: voteCost * 3n + 10n, last_update_time: now }
    }
    const voteCap = estimateVoteCapacity(account, SAMPLE_RC_CONTEXT, undefined, now)
    assert.equal(voteCap.actionsRemaining, 3)
    assert.equal(voteCap.canActNow, true)
    assert.equal(voteCap.secondsUntilNextAction, 0)

    const lowAccount = {
      account: 'lowbob',
      max_rc: transferPlainCost * 10n,
      rc_manabar: { current_mana: transferPlainCost / 2n, last_update_time: now }
    }
    const transferCap = estimateTransferCapacity(lowAccount, SAMPLE_RC_CONTEXT, 0, now)
    assert.equal(transferCap.canActNow, false)
    assert.equal(transferCap.canEverAffordAction, true)
    assert.ok(transferCap.secondsUntilNextAction > 0)

    const cjCap = estimateCustomJsonCapacity(account, SAMPLE_RC_CONTEXT, 1024, now)
    assert.equal(cjCap.actionCost, customJsonLargeCost)
  })

  console.log(`\nRC Tests: ${passedTests}/${totalTests} passed`)
  if (passedTests !== totalTests) {
    throw new Error(`RC tests failed: ${passedTests}/${totalTests} passed`)
  }
}
