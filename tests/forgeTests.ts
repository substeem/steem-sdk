import assert from 'node:assert/strict'
import {
  AMM_V1_PRESET,
  CPMM_V1_PRESET,
  DEFAULT_FORGE_CONFIG,
  TOKEN_PRECISION,
  applyForgeTransaction,
  applySlippage,
  bigIntSqrt,
  broadcastForgeOpsWithKeychain,
  buildBeneficiaryHook,
  buildBuyOps,
  buildLaunchOp,
  buildLpAddOp,
  buildLpRemoveOp,
  buildLpTransferOp,
  buildSellOp,
  buildTransferOp,
  computeForgeStateHash,
  createInitialCurveState,
  createInitialForgeLedger,
  createVerifiedForgeSnapshot,
  deserializeForgeLedger,
  getAmmSpotPriceMillis,
  getGraduationStatus,
  getSpotPriceMillis,
  isForgeKeychainAvailable,
  migrateCurveToAmm,
  millisteemToSteemString,
  parseForgeMemo,
  quoteAmmBuy,
  quoteAmmSell,
  quoteBuy,
  quoteLpAdd,
  quoteLpRemove,
  quoteSell,
  restoreVerifiedForgeSnapshot,
  serializeForgeLedger,
  steemToMillisteem,
  type ForgeEvent,
  type ForgeTransaction
} from '../src/forge.js'
import { SteemValidationError } from '../src/errors.js'
import type { Operation } from '../src/types.js'

export async function forgeTests(): Promise<void> {
  console.log('Running @substeem/steem-sdk/forge tests...\n')

  let totalTests = 0
  let passedTests = 0

  const runTest = async (name: string, testFn: () => boolean | Promise<boolean>) => {
    totalTests++
    try {
      const ok = await testFn()
      if (ok) {
        console.log(`✅ ${name}`)
        passedTests++
      } else {
        console.log(`❌ ${name}`)
      }
    } catch (err) {
      console.log(`❌ ${name}:`, err)
    }
  }

  await runTest('math: constant-product buy & round-trip sell preserve k and pool solvency', () => {
    const initial = createInitialCurveState({
      initialVirtualSteem: 10000000n,
      initialVirtualTokens: 1000000000000000n,
      curveTokens: 800000000000000n,
      graduationSteem: 50000000n
    })

    const k0 = initial.virtualSteem * initial.virtualTokens
    const buy = quoteBuy(initial, 10000n, { burnBps: 100 })
    assert.equal(buy.burnSteem, 100n)
    assert.equal(buy.netSteemIn, 9900n)
    assert.ok(buy.nextState.virtualSteem * buy.nextState.virtualTokens >= k0)

    const sell = quoteSell(buy.nextState, buy.tokensOut, { burnBps: 100 })
    assert.ok(sell.grossSteemOut <= buy.netSteemIn)
    assert.ok(sell.netSteemOut < buy.grossSteemIn)
    assert.ok(getSpotPriceMillis(buy.nextState) >= getSpotPriceMillis(initial))
    return true
  })

  await runTest('math: graduation cap refunds excess STEEM and updates status', () => {
    const nearGrad = createInitialCurveState({
      initialVirtualSteem: 10000000n,
      initialVirtualTokens: 1000000000000000n,
      curveTokens: 800000000000000n,
      graduationSteem: 5000n
    })

    const quote = quoteBuy(nearGrad, 10000n, { burnBps: 100 }) // 9900 net > 5000 target
    assert.equal(quote.netSteemIn, 5000n)
    assert.equal(quote.refundSteem, 4900n)
    assert.equal(quote.willGraduate, true)
    assert.equal(quote.nextState.graduated, true)

    const status = getGraduationStatus(quote.nextState)
    assert.equal(status.graduated, true)
    assert.equal(status.remainingSteem, 0n)
    assert.equal(status.progressBps, 10000)

    // Subsequent trade after graduation rejects cleanly
    let postGradThrew = false
    try {
      quoteBuy(quote.nextState, 1000n)
    } catch {
      postGradThrew = true
    }
    return postGradThrew
  })

  await runTest('math: steemToMillisteem & millisteemToSteemString handle exact BigInt conversion', () => {
    assert.equal(steemToMillisteem('12.345 STEEM'), 12345n)
    assert.equal(steemToMillisteem(10), 10000n)
    assert.equal(millisteemToSteemString(9900n), '9.900 STEEM')
    let sbdRejected = false
    try {
      steemToMillisteem('10.000 SBD')
    } catch {
      sbdRejected = true
    }
    return sbdRejected
  })

  await runTest('operations: buildBuyOps splits @null burn atomically and parseForgeMemo roundtrips', () => {
    const initial = createInitialCurveState({
      initialVirtualSteem: 10000000n,
      initialVirtualTokens: 1000000000000000n,
      curveTokens: 800000000000000n,
      graduationSteem: 50000000n
    })
    const buy = quoteBuy(initial, 10000n, { burnBps: 100 })
    const minOut = applySlippage(buy.tokensOut, 150)

    const buyOps = buildBuyOps('alice', {
      poolAccount: 'steemforge.pool',
      ticker: 'olo',
      steemAmount: '10.000 STEEM',
      minTokensOut: minOut,
      burnBps: 100
    })

    assert.equal(buyOps.length, 2)
    assert.equal(buyOps[0][1].to, 'steemforge.pool')
    assert.equal(buyOps[0][1].amount, '9.900 STEEM')
    assert.equal(buyOps[1][1].to, 'null')
    assert.equal(buyOps[1][1].amount, '0.100 STEEM')

    assert.deepEqual(parseForgeMemo(buyOps[0][1].memo), {
      p: 'steemforge',
      op: 'buy',
      ticker: 'OLO',
      min_out: minOut.toString()
    })
    assert.deepEqual(parseForgeMemo(buyOps[1][1].memo), {
      p: 'steemforge',
      op: 'burn',
      ticker: 'OLO'
    })
    assert.equal(parseForgeMemo('regular transfer memo'), null)
    return true
  })

  await runTest('operations: buildLaunchOp, buildSellOp, and buildBeneficiaryHook match Steem consensus', () => {
    const launch = buildLaunchOp('alice', { ticker: 'olo', name: 'Olo Token', community: 'hive-123456' })
    assert.equal(launch[0], 'custom_json')
    assert.deepEqual(launch[1].required_posting_auths, ['alice'])

    const sell = buildSellOp('alice', {
      ticker: 'olo',
      tokenAmount: 5000n,
      minSteemOut: '0.010 STEEM'
    })
    assert.equal(sell[0], 'custom_json')
    assert.deepEqual(sell[1].required_auths, ['alice'])

    const hook = buildBeneficiaryHook('alice', 'my-post', {
      poolAccount: 'steemforge.pool',
      poolWeightBps: 1000,
      nullBurnWeightBps: 500
    })
    assert.equal(hook[0], 'comment_options')
    assert.deepEqual(hook[1].extensions[0][1].beneficiaries, [
      { account: 'null', weight: 500 },
      { account: 'steemforge.pool', weight: 1000 }
    ])
    return true
  })

  await runTest('math: quoteBuy refunds excess STEEM when realTokens exhaust before graduationSteem', () => {
    const lowTokens = createInitialCurveState({
      initialVirtualSteem: 1000n,
      initialVirtualTokens: 1000n,
      curveTokens: 100n,
      graduationSteem: 10000n
    })
    const k0 = lowTokens.virtualSteem * lowTokens.virtualTokens
    // Cost to buy all 100 tokens: divCeil(1_000_000, 900) - 1000 = 1112 - 1000 = 112 millisteem
    const q = quoteBuy(lowTokens, 1000n, { burnBps: 0 })
    assert.equal(q.tokensOut, 100n)
    assert.equal(q.netSteemIn, 112n)
    assert.equal(q.refundSteem, 888n)
    assert.equal(q.willGraduate, true)
    assert.equal(q.nextState.realSteem, 112n)
    assert.equal(q.nextState.realTokens, 0n)
    assert.ok(q.nextState.virtualSteem * q.nextState.virtualTokens >= k0)
    return true
  })

  await runTest('math: quoteBuy & quoteSell reject dust zero-output swaps and empty/insolvent sells', () => {
    const dustCurve = createInitialCurveState({
      initialVirtualSteem: 10_000_000n,
      initialVirtualTokens: 1_000_000n,
      curveTokens: 500_000n,
      graduationSteem: 50_000_000n
    })

    // Dust buy yielding 0 tokens must reject instead of charging 2n for 0 tokens
    let dustBuyThrew = false
    try {
      quoteBuy(dustCurve, 2n, { burnBps: 0 })
    } catch {
      dustBuyThrew = true
    }

    // Selling into empty curve (realSteem === 0n) must reject
    let emptySellThrew = false
    try {
      quoteSell(dustCurve, 1000n)
    } catch {
      emptySellThrew = true
    }

    // Dust sell yielding 0 STEEM on an active realistic curve must reject
    const realisticCurve = createInitialCurveState({
      initialVirtualSteem: 10_000_000n,
      initialVirtualTokens: 1_000_000_000_000_000n,
      curveTokens: 800_000_000_000_000n,
      graduationSteem: 50_000_000n
    })
    const activeRealistic = quoteBuy(realisticCurve, 10_000n, { burnBps: 0 }).nextState
    let dustSellThrew = false
    try {
      quoteSell(activeRealistic, 1n, { burnBps: 0 })
    } catch {
      dustSellThrew = true
    }

    // Insolvent sell against desynced curve (rawGrossSteemOut > realSteem) must reject
    const afterBuy = quoteBuy(dustCurve, 10_000n, { burnBps: 0 }).nextState
    const desynced = { ...afterBuy, realSteem: 1n }
    let insolventSellThrew = false
    try {
      quoteSell(desynced, 50_000n, { burnBps: 0 })
    } catch {
      insolventSellThrew = true
    }

    assert.equal(dustBuyThrew, true, 'dust buy should throw')
    assert.equal(emptySellThrew, true, 'empty sell should throw')
    assert.equal(dustSellThrew, true, 'dust sell should throw')
    assert.equal(insolventSellThrew, true, 'insolvent sell should throw')
    return true
  })

  await runTest('operations: buildLaunchOp rejects fractional graduationSteem < 1', () => {
    let fractionalRejected = false
    try {
      buildLaunchOp('alice', { ticker: 'olo', name: 'Olo Token', graduationSteem: 0.5 })
    } catch {
      fractionalRejected = true
    }
    assert.equal(fractionalRejected, true, 'fractional graduationSteem < 1 should throw')
    return true
  })

  await runTest('math & operations: cpmm_v1 golden vectors and odd-millisteem rounding parity', () => {
    const initial = createInitialCurveState()
    assert.equal(initial.virtualSteem, 1500000n)
    assert.equal(initial.virtualTokens, 1073000000000000n)
    assert.equal(initial.realTokens, CPMM_V1_PRESET.curveTokens)

    // Vector 1: 100.000 STEEM buy
    const q100 = quoteBuy(initial, 100000n, { burnBps: 100 })
    assert.equal(q100.burnSteem, 1000n)
    assert.equal(q100.netSteemIn, 99000n)
    assert.equal(q100.tokensOut, 66433395872420n)
    assert.equal(q100.nextState.virtualSteem, 1599000n)
    assert.equal(q100.nextState.virtualTokens, 1006566604127580n)

    // Vector 2: Full sell after Vector 1
    const sell100 = quoteSell(q100.nextState, q100.tokensOut, { burnBps: 100 })
    assert.equal(sell100.grossSteemOut, 98999n)
    assert.equal(sell100.burnSteem, 990n)
    assert.equal(sell100.netSteemOut, 98009n)
    assert.equal(sell100.nextState.realSteem, 1n)

    // Odd-millisteem parity: 1.001 STEEM (1001n) at 100 bps
    const q1001 = quoteBuy(initial, 1001n, { burnBps: 100 })
    assert.equal(q1001.burnSteem, 11n)
    assert.equal(q1001.netSteemIn, 990n)
    const ops1001 = buildBuyOps('alice', {
      ticker: 'OLO',
      steemAmount: '1.001 STEEM',
      minTokensOut: q1001.tokensOut,
      burnBps: 100
    })
    assert.equal(ops1001[0][1].to, DEFAULT_FORGE_CONFIG.poolAccount)
    assert.equal(ops1001[0][1].amount, millisteemToSteemString(q1001.netSteemIn))
    assert.equal(ops1001[1][1].to, DEFAULT_FORGE_CONFIG.burnAccount)
    assert.equal(ops1001[1][1].amount, millisteemToSteemString(q1001.burnSteem))

    // Odd-millisteem parity: 0.333 STEEM (333n) at 100 bps
    const q333 = quoteBuy(initial, 333n, { burnBps: 100 })
    assert.equal(q333.burnSteem, 4n)
    assert.equal(q333.netSteemIn, 329n)
    const ops333 = buildBuyOps('alice', {
      ticker: 'OLO',
      steemAmount: '0.333 STEEM',
      minTokensOut: q333.tokensOut,
      burnBps: 100
    })
    assert.equal(ops333[0][1].amount, '0.329 STEEM')
    assert.equal(ops333[1][1].amount, '0.004 STEEM')
    return true
  })

  await runTest(
    'reducer & solvency: 30+ tx multi-block deterministic replay and exact vault solvency',
    async () => {
      const makeTx = (
        blockNum: number,
        trxInBlock: number,
        operations: Operation[]
      ): ForgeTransaction => ({
        blockNum,
        trxInBlock,
        trxId: `trx_${blockNum}_${trxInBlock}`,
        timestamp: `2026-12-07T14:00:${String(blockNum % 60).padStart(2, '0')}`,
        operations
      })

      const pool = DEFAULT_FORGE_CONFIG.poolAccount
      const traders = ['alice', 'bob', 'charlie', 'dave', 'erin']
      const launchActiveRejected = buildLaunchOp('alice', {
        ticker: 'OLO',
        name: 'Bad Auth Olo',
        graduationSteem: 1000
      })
      // Switch required_auths to Active to verify Posting-only enforcement
      launchActiveRejected[1].required_auths = ['alice']
      launchActiveRejected[1].required_posting_auths = []

      const txs: ForgeTransaction[] = [
        // 1. Active-only launch rejected cleanly
        makeTx(100, 0, [launchActiveRejected]),
        // 2. Valid Posting-auth launch with graduationSteem = 500 STEEM
        makeTx(101, 0, [
          buildLaunchOp('alice', {
            ticker: 'OLO',
            name: 'Olo Token',
            community: 'hive-123456',
            burnBps: 100,
            graduationSteem: 500
          })
        ]),
        // 3. Duplicate ticker rejected
        makeTx(101, 1, [
          buildLaunchOp('bob', {
            ticker: 'olo',
            name: 'Duplicate Olo',
            graduationSteem: 500
          })
        ]),
        // 4. Burn-bypass attempt (no @null burn transfer in tx)
        makeTx(102, 0, [
          [
            'transfer',
            {
              from: 'bob',
              to: pool,
              amount: '9.900 STEEM',
              memo: JSON.stringify({ p: 'steemforge', op: 'buy', ticker: 'OLO', min_out: '1' })
            }
          ]
        ]),
        // 5. Insufficient burn attempt (0.009 STEEM < 0.010 STEEM required for 0.990 STEEM pool deposit)
        makeTx(102, 1, [
          [
            'transfer',
            {
              from: 'bob',
              to: pool,
              amount: '0.990 STEEM',
              memo: JSON.stringify({ p: 'steemforge', op: 'buy', ticker: 'OLO', min_out: '1' })
            }
          ],
          [
            'transfer',
            {
              from: 'bob',
              to: 'null',
              amount: '0.009 STEEM',
              memo: JSON.stringify({ p: 'steemforge', op: 'burn', ticker: 'OLO' })
            }
          ]
        ]),
        // 6. SBD transfer refunded
        makeTx(103, 0, [
          [
            'transfer',
            {
              from: 'charlie',
              to: pool,
              amount: '5.000 SBD',
              memo: JSON.stringify({ p: 'steemforge', op: 'buy', ticker: 'OLO', min_out: '1' })
            }
          ]
        ]),
        // 7. Malformed memo refunded
        makeTx(103, 1, [
          [
            'transfer',
            {
              from: 'charlie',
              to: pool,
              amount: '2.000 STEEM',
              memo: 'not forge json'
            }
          ]
        ]),
        // 8. Slippage exceeded refunded
        makeTx(104, 0, [
          ...buildBuyOps('dave', {
            ticker: 'OLO',
            steemAmount: '10.000 STEEM',
            minTokensOut: '999999999999999999',
            burnBps: 100
          })
        ]),
        // 9. Odd-millisteem 1.001 STEEM valid atomic buy
        makeTx(105, 0, [
          ...buildBuyOps('alice', {
            ticker: 'OLO',
            steemAmount: '1.001 STEEM',
            minTokensOut: 1n,
            burnBps: 100
          })
        ]),
        // 10. Odd-millisteem 0.333 STEEM valid atomic buy
        makeTx(106, 0, [
          ...buildBuyOps('bob', {
            ticker: 'OLO',
            steemAmount: '0.333 STEEM',
            minTokensOut: 1n,
            burnBps: 100
          })
        ])
      ]

      // Run step-by-step so sells & P2P transfers use actual holder balances
      const runEvents: ForgeEvent[] = []
      let liveState = createInitialForgeLedger()
      for (const tx of txs) {
        const res = applyForgeTransaction(liveState, tx)
        liveState = res.state
        runEvents.push(...res.events)
      }

      // 11..25: 15 valid buys across 5 traders
      let nextBlock = 110
      for (let i = 0; i < 15; i++) {
        const buyer = traders[i % traders.length]
        const spendWhole = 10 + (i % 5) * 3
        const tx = makeTx(nextBlock++, 0, [
          ...buildBuyOps(buyer, {
            ticker: 'OLO',
            steemAmount: `${spendWhole}.000 STEEM`,
            minTokensOut: 1n,
            burnBps: 100
          })
        ])
        txs.push(tx)
        const res = applyForgeTransaction(liveState, tx)
        liveState = res.state
        runEvents.push(...res.events)
      }

      // 26: Posting-auth sell must be rejected
      const postingSellTx = makeTx(nextBlock++, 0, [
        buildSellOp('alice', {
          ticker: 'OLO',
          tokenAmount: 1000000n,
          minSteemOut: '0.001 STEEM',
          usePostingAuth: true
        })
      ])
      txs.push(postingSellTx)
      {
        const res = applyForgeTransaction(liveState, postingSellTx)
        liveState = res.state
        runEvents.push(...res.events)
      }

      // 27..31: 5 valid partial sells across the 5 traders
      for (let i = 0; i < 5; i++) {
        const seller = traders[i]
        const bal = liveState.tokens.OLO.balances[seller] ?? 0n
        const tx = makeTx(nextBlock++, 0, [
          buildSellOp(seller, {
            ticker: 'OLO',
            tokenAmount: bal / 4n,
            minSteemOut: '0.001 STEEM'
          })
        ])
        txs.push(tx)
        const res = applyForgeTransaction(liveState, tx)
        liveState = res.state
        runEvents.push(...res.events)
      }

      // 32: Pre-graduation P2P transfer (alice -> erin)
      const p2pPreTx = makeTx(nextBlock++, 0, [
        buildTransferOp('alice', { ticker: 'OLO', to: 'erin', tokenAmount: 5000000n })
      ])
      txs.push(p2pPreTx)
      {
        const res = applyForgeTransaction(liveState, p2pPreTx)
        liveState = res.state
        runEvents.push(...res.events)
      }

      // 33: Whale graduation buy with excess STEEM refund (pool cap = 500.000 STEEM)
      const whaleGradTx = makeTx(nextBlock++, 0, [
        ...buildBuyOps('dave', {
          ticker: 'OLO',
          steemAmount: '700.000 STEEM',
          minTokensOut: 1n,
          burnBps: 100
        })
      ])
      txs.push(whaleGradTx)
      {
        const res = applyForgeTransaction(liveState, whaleGradTx)
        liveState = res.state
        runEvents.push(...res.events)
      }

      // 34: Post-graduation buy routes automatically into amm_v1 with AMM_V1_PRESET 20 bps burn
      const postGradBuyTx = makeTx(nextBlock++, 0, [
        ...buildBuyOps('erin', {
          ticker: 'OLO',
          steemAmount: '5.000 STEEM',
          minTokensOut: 1n,
          phase: 'amm'
        })
      ])
      txs.push(postGradBuyTx)
      {
        const res = applyForgeTransaction(liveState, postGradBuyTx)
        liveState = res.state
        runEvents.push(...res.events)
      }

      // 35: Post-graduation P2P transfer remains allowed
      const postGradTransferTx = makeTx(nextBlock++, 0, [
        buildTransferOp('dave', { ticker: 'OLO', to: 'charlie', tokenAmount: 2500000n })
      ])
      txs.push(postGradTransferTx)
      {
        const res = applyForgeTransaction(liveState, postGradTransferTx)
        liveState = res.state
        runEvents.push(...res.events)
      }

      assert.ok(txs.length >= 30, `expected >= 30 transactions, got ${txs.length}`)

      // Second independent replay from scratch must produce identical SHA-256 state hash
      let replayState = createInitialForgeLedger()
      const replayEvents: ForgeEvent[] = []
      for (const tx of txs) {
        const res = applyForgeTransaction(replayState, tx)
        replayState = res.state
        replayEvents.push(...res.events)
      }

      const hash1 = await computeForgeStateHash(liveState)
      const hash2 = await computeForgeStateHash(replayState)
      assert.match(hash1, /^[0-9a-f]{64}$/)
      assert.equal(hash1, hash2)

      // Check expected event reasons & invariants
      assert.ok(runEvents.some((e) => e.type === 'OP_REJECTED' && e.reason === 'POSTING_AUTH_REQUIRED'))
      assert.ok(runEvents.some((e) => e.type === 'OP_REJECTED' && e.reason === 'ACTIVE_AUTH_REQUIRED'))
      assert.ok(
        runEvents.some((e) => e.type === 'REFUND_QUEUED' && e.reason === 'MISSING_OR_INSUFFICIENT_BURN')
      )
      assert.ok(runEvents.some((e) => e.type === 'REFUND_QUEUED' && e.reason === 'SLIPPAGE_EXCEEDED'))
      assert.ok(runEvents.some((e) => e.type === 'REFUND_QUEUED' && e.reason === 'UNSUPPORTED_ASSET_SBD'))
      assert.ok(runEvents.some((e) => e.type === 'REFUND_QUEUED' && e.reason === 'GRADUATION_EXCESS_REFUND'))
      assert.ok(runEvents.some((e) => e.type === 'GRADUATION_TRIGGERED'))
      assert.ok(runEvents.some((e) => e.type === 'AMM_POOL_CREATED'))
      assert.ok(runEvents.some((e) => e.type === 'TRADE_EXECUTED' && e.phase === 'amm'))
      assert.ok(runEvents.some((e) => e.type === 'PAYOUT_QUEUED' && e.payoutId.endsWith(':sell')))

      const olo = replayState.tokens.OLO
      assert.equal(olo.curve.graduated, true)
      assert.equal(olo.phase, 'amm')
      assert.ok(olo.amm !== null)

      // Exact Vault Solvency Equation (STEEM in millisteem) across curve + AMM migration:
      // sum(curve.realSteem + amm.reserveSteem) + sum(queuedSteemPayoutsAndRefunds) === sum(validAndRefundedPoolDeposits)
      let validAndRefundedPoolDeposits = 0n
      for (const tx of txs) {
        for (const [opName, opBody] of tx.operations) {
          if (opName === 'transfer' && opBody.to === pool) {
            try {
              validAndRefundedPoolDeposits += steemToMillisteem(opBody.amount)
            } catch {
              // SBD deposits are refunded as SBD (verified separately below)
            }
          }
        }
      }

      let realSteemReserveSum = 0n
      for (const token of Object.values(replayState.tokens)) {
        realSteemReserveSum += token.phase === 'curve' ? token.curve.realSteem : token.amm!.reserveSteem
      }

      let queuedSteemPayoutsAndRefunds = 0n
      let queuedSbdRefunds = 0n
      for (const ev of replayEvents) {
        if (ev.type === 'PAYOUT_QUEUED' || (ev.type === 'REFUND_QUEUED' && ev.assetSymbol === 'STEEM')) {
          queuedSteemPayoutsAndRefunds += ev.amountMillis
        } else if (ev.type === 'REFUND_QUEUED' && ev.assetSymbol === 'SBD') {
          queuedSbdRefunds += ev.amountMillis
        }
      }

      assert.equal(
        realSteemReserveSum + queuedSteemPayoutsAndRefunds,
        validAndRefundedPoolDeposits,
        'STEEM vault solvency equation must balance to 0 millisteem'
      )
      assert.equal(queuedSbdRefunds, 5000n)

      // Non-monotonic / duplicate cursor rejection
      let dupThrew = false
      try {
        applyForgeTransaction(replayState, txs[txs.length - 1])
      } catch (err) {
        dupThrew = err instanceof SteemValidationError && err.reason === 'duplicate_cursor'
      }
      assert.equal(dupThrew, true)

      let earlierThrew = false
      try {
        applyForgeTransaction(replayState, txs[0])
      } catch (err) {
        earlierThrew = err instanceof SteemValidationError && err.reason === 'out_of_order_cursor'
      }
      assert.equal(earlierThrew, true)
      return true
    }
  )

  await runTest('snapshot: canonical serialization round-trip and SHA-256 tamper detection', async () => {
    let state = createInitialForgeLedger()
    state = applyForgeTransaction(state, {
      blockNum: 200,
      trxInBlock: 0,
      trxId: 'tx_launch',
      timestamp: '2026-12-07T14:05:00',
      operations: [buildLaunchOp('alice', { ticker: 'FORGE', name: 'Forge Coin', graduationSteem: 1000 })]
    }).state
    state = applyForgeTransaction(state, {
      blockNum: 201,
      trxInBlock: 0,
      trxId: 'tx_buy',
      timestamp: '2026-12-07T14:05:03',
      operations: [
        ...buildBuyOps('bob', {
          ticker: 'FORGE',
          steemAmount: '25.000 STEEM',
          minTokensOut: 1n,
          burnBps: 100
        })
      ]
    }).state

    const serializedJson = JSON.stringify(serializeForgeLedger(state))
    const rehydrated = deserializeForgeLedger(serializedJson)
    assert.equal(await computeForgeStateHash(rehydrated), await computeForgeStateHash(state))

    const snap = await createVerifiedForgeSnapshot(state)
    const restored = await restoreVerifiedForgeSnapshot(JSON.stringify(snap))
    assert.equal(restored.stateHash, snap.stateHash)
    assert.equal(restored.state.tokens.FORGE.balances.bob, state.tokens.FORGE.balances.bob)

    // Mutate bob's balance by 1 digit and verify tamper detection rejects it
    const tampered = structuredClone(snap)
    const origBal = tampered.state.tokens.FORGE.balances.bob
    tampered.state.tokens.FORGE.balances.bob = `${origBal.slice(0, -1)}${origBal.endsWith('0') ? '1' : '0'}`
    let tamperRejected = false
    try {
      await restoreVerifiedForgeSnapshot(tampered)
    } catch (err) {
      tamperRejected = err instanceof SteemValidationError && err.reason === 'hash_mismatch'
    }
    assert.equal(tamperRejected, true)
    return true
  })

  await runTest('amm: migration & amm_v1 golden vectors match zero-drift spec exactly', () => {
    assert.equal(bigIntSqrt(0n), 0n)
    assert.equal(bigIntSqrt(15n), 3n)
    assert.equal(bigIntSqrt(16n), 4n)

    const initial = createInitialCurveState({ graduationSteem: 4396000n })
    const gradBuy = quoteBuy(initial, 5000000n, { burnBps: 100 })
    assert.equal(gradBuy.willGraduate, true)
    assert.equal(gradBuy.nextState.virtualSteem, 5895605n)
    assert.equal(gradBuy.nextState.virtualTokens, 273000000000000n)
    assert.equal(gradBuy.nextState.realSteem, 4395605n)

    const mig = migrateCurveToAmm(gradBuy.nextState, CPMM_V1_PRESET.lpSupply)
    assert.equal(mig.migrationBurnSteem, 76924n)
    assert.equal(mig.ammReserveSteem, 4318681n)
    assert.equal(mig.ammReserveTokens, 199979461480204n)
    assert.equal(mig.burnedUnallocatedTokens, 20538519796n)
    assert.equal(mig.initialLpShares, 29387880166n)
    assert.equal(mig.ammState.lpBalances.null, 29387880166n)
    assert.equal(getAmmSpotPriceMillis(mig.ammState, TOKEN_PRECISION * 1_000_000n), 21595n)

    const ammBuy = quoteAmmBuy(mig.ammState, 100000n)
    assert.equal(ammBuy.burnMillis, 200n)
    assert.equal(ammBuy.poolDepositMillis, 99800n)
    assert.equal(ammBuy.lpFeeMillis, 300n)
    assert.equal(ammBuy.effectiveSteemIn, 99500n)
    assert.equal(ammBuy.tokensOut, 4503653521048n)
    assert.equal(ammBuy.nextState.reserveSteem, 4418481n)
    assert.equal(ammBuy.nextState.reserveTokens, 195475807959156n)

    const ammSell = quoteAmmSell(ammBuy.nextState, 4503653521048n)
    assert.equal(ammSell.lpFeeTokens, 13510960564n)
    assert.equal(ammSell.grossSteemOut, 99214n)
    assert.equal(ammSell.burnMillis, 199n)
    assert.equal(ammSell.netSteemOut, 99015n)
    assert.equal(ammSell.nextState.reserveSteem, 4319267n)
    assert.equal(ammSell.nextState.reserveTokens, 199979461480204n)

    // Solvency invariant after buy + sell
    assert.equal(
      mig.ammReserveSteem + ammBuy.poolDepositMillis - ammSell.netSteemOut - ammSell.burnMillis,
      ammSell.nextState.reserveSteem
    )

    const lpAdd = quoteLpAdd(ammSell.nextState, 1000000n)
    assert.equal(lpAdd.requiredTokens, 46299397902516n)
    assert.equal(lpAdd.mintedLpShares, 6803904497n)
    assert.equal(lpAdd.nextState.totalLpShares, 36191784663n)

    const lpRemove = quoteLpRemove(lpAdd.nextState, 6803904497n)
    assert.equal(lpRemove.steemOut, 999999n)
    assert.equal(lpRemove.tokensOut, 46299397901292n)
    return true
  })

  await runTest(
    'amm lifecycle: Launch -> Curve -> Graduation -> AMM Swaps -> LP Add -> LP Remove & @null lock',
    async () => {
      const makeTx = (
        blockNum: number,
        trxInBlock: number,
        operations: Operation[]
      ): ForgeTransaction => ({
        blockNum,
        trxInBlock,
        trxId: `amm_tx_${blockNum}_${trxInBlock}`,
        timestamp: `2026-12-07T16:00:${String(blockNum % 60).padStart(2, '0')}`,
        operations
      })

      const pool = DEFAULT_FORGE_CONFIG.poolAccount
      let state = createInitialForgeLedger()
      const events: ForgeEvent[] = []
      const txs: ForgeTransaction[] = []

      const pushAndApply = (tx: ForgeTransaction) => {
        txs.push(tx)
        const res = applyForgeTransaction(state, tx)
        state = res.state
        events.push(...res.events)
      }

      // 1. Launch token PUMP with 4396 STEEM cap (CPMM_V1 graduates at 4395.605 STEEM on token exhaustion)
      pushAndApply(
        makeTx(1, 0, [
          buildLaunchOp('alice', { ticker: 'PUMP', name: 'Pump AMM', graduationSteem: 4396 })
        ])
      )

      // 2. Alice buys 500 STEEM on curve
      pushAndApply(
        makeTx(2, 0, [
          ...buildBuyOps('alice', { ticker: 'PUMP', steemAmount: '500.000 STEEM', minTokensOut: 1n })
        ])
      )

      // 3. Bob pushes across graduation with 4500 STEEM (triggers migration + excess refund)
      pushAndApply(
        makeTx(3, 0, [
          ...buildBuyOps('bob', { ticker: 'PUMP', steemAmount: '4500.000 STEEM', minTokensOut: 1n })
        ])
      )
      assert.equal(state.tokens.PUMP.phase, 'amm')
      assert.equal(state.tokens.PUMP.amm?.lpBalances.null, state.tokens.PUMP.amm?.lockedLpShares)

      // 4. Charlie buys 100 STEEM in AMM phase using default 20 bps burn
      pushAndApply(
        makeTx(4, 0, [
          ...buildBuyOps('charlie', {
            ticker: 'PUMP',
            steemAmount: '100.000 STEEM',
            minTokensOut: 1n,
            phase: 'amm'
          })
        ])
      )

      // 5. Charlie sells half his tokens in AMM phase
      const charlieHalf = state.tokens.PUMP.balances.charlie / 2n
      pushAndApply(
        makeTx(5, 0, [buildSellOp('charlie', { ticker: 'PUMP', tokenAmount: charlieHalf, minSteemOut: '1.000 STEEM' })])
      )

      // 6. Bob tries LP add with max_tokens too small -> refunded cleanly
      pushAndApply(
        makeTx(6, 0, [buildLpAddOp('bob', 'PUMP', 500000n, 1n, 1n)])
      )
      assert.ok(events.some((e) => e.type === 'REFUND_QUEUED' && e.reason === 'SLIPPAGE_EXCEEDED'))

      // 7. Bob adds 500.000 STEEM LP with exact required tokens quote
      const addQuote = quoteLpAdd(state.tokens.PUMP.amm!, 500000n)
      pushAndApply(
        makeTx(7, 0, [
          buildLpAddOp('bob', 'PUMP', 500000n, addQuote.requiredTokens, addQuote.mintedLpShares)
        ])
      )
      const bobLp = state.tokens.PUMP.amm!.lpBalances.bob
      assert.equal(bobLp, addQuote.mintedLpShares)

      // 8. Bob transfers 100 LP shares to charlie, charlie fails trying to remove from 'null'
      pushAndApply(makeTx(8, 0, [buildLpTransferOp('bob', 'charlie', 'PUMP', 100n)]))
      pushAndApply(makeTx(9, 0, [buildLpRemoveOp('null', 'PUMP', 100n, 0n, 0n)]))
      assert.ok(events.some((e) => e.type === 'OP_REJECTED' && e.op === 'lp_remove' && e.reason === 'LOCKED_LIQUIDITY'))

      // 9. Bob removes remaining LP shares
      const bobRemainingLp = state.tokens.PUMP.amm!.lpBalances.bob
      pushAndApply(makeTx(10, 0, [buildLpRemoveOp('bob', 'PUMP', bobRemainingLp, 1n, 1n)]))
      assert.equal(state.tokens.PUMP.amm!.lpBalances.bob ?? 0n, 0n)

      // 10. Snapshot serialize/restore parity across AMM & lpBalances
      const snap = await createVerifiedForgeSnapshot(state)
      const restored = await restoreVerifiedForgeSnapshot(JSON.stringify(snap))
      assert.equal(restored.stateHash, snap.stateHash)
      assert.equal(restored.state.tokens.PUMP.phase, 'amm')
      assert.equal(restored.state.tokens.PUMP.amm?.lpBalances.charlie, 100n)

      // 11. Exact 0-millisteem solvency invariant across Launch -> Curve -> Graduation -> AMM -> LP Add -> LP Remove
      let poolDepositsIn = 0n
      for (const tx of txs) {
        for (const [opName, body] of tx.operations) {
          if (opName === 'transfer' && body.to === pool) {
            poolDepositsIn += steemToMillisteem(body.amount)
          }
        }
      }
      let queuedSteemOut = 0n
      for (const ev of events) {
        if ((ev.type === 'PAYOUT_QUEUED' || ev.type === 'REFUND_QUEUED') && ev.assetSymbol === 'STEEM') {
          queuedSteemOut += ev.amountMillis
        }
      }
      const poolSteem = state.tokens.PUMP.amm!.reserveSteem
      assert.equal(poolSteem + queuedSteemOut, poolDepositsIn)
      return true
    }
  )

  await runTest('keychain: SSR-safe and atomic 2-op requestBroadcast wrapper', async () => {
    assert.equal(isForgeKeychainAvailable(), false)
    const ops = buildBuyOps('alice', {
      ticker: 'OLO',
      steemAmount: '1.001 STEEM',
      minTokensOut: 100n,
      burnBps: 100
    })

    let ssrRejected = false
    try {
      await broadcastForgeOpsWithKeychain('alice', ops)
    } catch (err) {
      ssrRejected = err instanceof SteemValidationError && err.reason === 'keychain_unavailable'
    }
    assert.equal(ssrRejected, true)

    const g = globalThis as { window?: unknown }
    const prevWindow = g.window
    let capturedOpsCount = 0
    let capturedAuth = ''
    g.window = {
      steem_keychain: {
        requestBroadcast: (
          _account: string,
          txOps: Operation[],
          key: string,
          cb: (res: any) => void
        ) => {
          capturedOpsCount = txOps.length
          capturedAuth = key
          cb({ success: true, result: { id: 'txid123', block_num: 9001, trx_num: 0 } })
        }
      }
    }

    try {
      assert.equal(isForgeKeychainAvailable(), true)
      const res = await broadcastForgeOpsWithKeychain('alice', ops)
      assert.equal(capturedOpsCount, 2)
      assert.equal(capturedAuth, 'Active')
      assert.equal(res.transactionId, 'txid123')
      assert.equal(res.blockNum, 9001)
    } finally {
      if (prevWindow === undefined) delete g.window
      else g.window = prevWindow
    }
    return true
  })

  console.log(`\nForge tests: ${passedTests}/${totalTests} passed\n`)
  if (passedTests !== totalTests) {
    throw new Error(`${totalTests - passedTests} forge test(s) failed`)
  }
}
