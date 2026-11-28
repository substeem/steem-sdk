import { Client } from '../src/Client.js'
import {
  SessionTracker,
  hydrateUserSignals,
  rerankTrending,
  buildColdStartFeed,
  extractPostTags,
  l2Normalize,
  dotProduct,
  cosineSimilarity,
  blendVectors,
  computeConfidenceAlpha,
  centroid,
  type FeedPost,
  type StorageLike
} from '../src/feeds.js'

function createMockStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>()
  return {
    store,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v)
    },
    removeItem: (k) => {
      store.delete(k)
    }
  }
}

export async function feedTests(): Promise<void> {
  console.log('Running @substeem/steem-sdk/feeds tests...\n')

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

  // ---- Vector math tests ----
  await runTest('vectors: l2Normalize produces unit vector and handles zero/NaN safely', () => {
    const norm = l2Normalize([3, 4])
    const zero = l2Normalize([0, 0, Number.NaN])
    const normSq = norm[0] * norm[0] + norm[1] * norm[1]
    return (
      norm instanceof Float32Array &&
      Math.abs(norm[0] - 0.6) < 1e-6 &&
      Math.abs(norm[1] - 0.8) < 1e-6 &&
      Math.abs(normSq - 1) < 1e-6 &&
      zero.every((v) => v === 0)
    )
  })

  await runTest('vectors: cosineSimilarity, dotProduct, blendVectors, and centroid', () => {
    const a = [1, 0, 0]
    const b = [0, 1, 0]
    const c = [-1, 0, 0]
    const blended = blendVectors(a, b, 0.75)
    const countBlended = blendVectors(a, b, 10, 10, 0.5) // 10/(10+5)=0.667 dynamic alpha
    const expected = l2Normalize([0.75, 0.25, 0])
    const expectedCount = l2Normalize([2 / 3, 1 / 3, 0])
    const avg = centroid([a, b], [3, 1])
    const alphaLow = computeConfidenceAlpha(0)
    const alphaHigh = computeConfidenceAlpha(100)

    let threwMismatch = false
    try {
      cosineSimilarity([1, 2], [1, 2, 3])
    } catch {
      threwMismatch = true
    }

    return (
      cosineSimilarity(a, a) === 1 &&
      cosineSimilarity(a, b) === 0 &&
      cosineSimilarity(a, c) === -1 &&
      dotProduct([2, 3], [4, -1]) === 5 &&
      Math.abs(blended[0] - expected[0]) < 1e-6 &&
      Math.abs(blended[1] - expected[1]) < 1e-6 &&
      Math.abs(countBlended[0] - expectedCount[0]) < 1e-6 &&
      Math.abs(avg[0] - expected[0]) < 1e-6 &&
      alphaHigh > alphaLow &&
      threwMismatch
    )
  })

  // ---- SessionTracker tests ----
  await runTest('SessionTracker: tracks dwell, click, skip, chip, seen and exportAndClear()', () => {
    const storage = createMockStorage()
    const tracker = new SessionTracker({ storageKey: 'test_sess', storage, maxEvents: 5, maxSeen: 3 })

    tracker.trackDwell('@alice/macro-lens', 42, { author: 'alice', tags: ['photography', 'macro'] })
    tracker.trackClick('@bob/steem-dev', { author: 'bob', tags: ['dev'] })
    tracker.trackSkip('@spam/noise', { author: 'spam', tags: ['spam'] })
    tracker.trackChip('Photography', 1.5)
    tracker.markSeen('@extra/seen-post')

    const weights = tracker.getSignalWeights()
    const seen = tracker.getSeen()
    const persistedRaw = storage.getItem('test_sess')

    // Rehydrate a second instance from same storage
    const rehydrated = new SessionTracker({ storageKey: 'test_sess', storage })
    const exported = rehydrated.exportAndClear()
    const afterClear = rehydrated.getPayload()

    return (
      Boolean(persistedRaw) &&
      seen.length === 3 && // bounded by maxSeen=3
      !tracker.hasSeen('@alice/macro-lens') && // evicted FIFO
      tracker.hasSeen('@extra/seen-post') &&
      weights.tags.photography > 1.5 &&
      weights.authors.alice > 0 &&
      weights.authors.spam < 0 &&
      exported.events.length === 4 &&
      afterClear.events.length === 0 &&
      afterClear.seen.length === 0 &&
      storage.getItem('test_sess') === null
    )
  })

  await runTest('SessionTracker: works in SSR/Node without localStorage and validates inputs', () => {
    const ssrTracker = new SessionTracker()
    ssrTracker.trackEvent('@alice/ssr-post', 'dwell', 10)
    ssrTracker.setChips(['Steem', 'Dev'])
    const snapshot = ssrTracker.read()
    let threw = false
    try {
      ssrTracker.trackDwell('', 5)
    } catch {
      threw = true
    }
    return (
      ssrTracker.hasSeen('@alice/ssr-post') &&
      snapshot.session_id.startsWith('anon_') &&
      snapshot.chips.steem === 1 &&
      snapshot.chips.dev === 1 &&
      threw
    )
  })

  // ---- Reranker & Cold-Start tests ----
  await runTest('rerankTrending: compresses whale stake, boosts replies, parses string & object metadata', () => {
    const now = Date.parse('2026-11-28T18:00:00Z')
    const posts: FeedPost[] = [
      // 1 whale vote (500,000 SP proxy -> 2.5e12 rshares) with 0 replies
      {
        author: 'whale-fav',
        permlink: 'whale-post',
        category: 'finance',
        created: '2026-11-28T16:00:00',
        children: 0,
        active_votes: [{ voter: 'mega-whale', rshares: 2_500_000_000_000 }],
        json_metadata: JSON.stringify({ tags: ['finance', 'steem'] }) // condenser_api string style
      },
      // 6 community votes (500 SP each) + 12 real replies
      {
        author: 'community-writer',
        permlink: 'discussion-post',
        category: 'dev',
        created: '2026-11-28T16:00:00',
        children: 12,
        active_votes: [
          { voter: 'u1', rshares: 2_500_000_000 },
          { voter: 'u2', rshares: 2_500_000_000 },
          { voter: 'u3', rshares: 2_500_000_000 },
          { voter: 'u4', rshares: 2_500_000_000 },
          { voter: 'u5', rshares: 2_500_000_000 },
          { voter: 'u6', rshares: 2_500_000_000 }
        ],
        json_metadata: { tags: ['dev', 'typescript'] } // bridge object style
      },
      // Duplicate author lower-scored post (should be deduplicated when deduplicateAuthors=true)
      {
        author: 'community-writer',
        permlink: 'older-post',
        category: 'dev',
        created: '2026-11-28T10:00:00',
        children: 1,
        active_votes: [{ voter: 'u1', rshares: 1_000_000_000 }],
        json_metadata: { tags: ['dev'] }
      },
      // Muted spam post (should be filtered out)
      {
        author: 'spammer',
        permlink: 'hidden-post',
        category: 'spam',
        created: '2026-11-28T17:30:00',
        children: 50,
        stats: { gray: true, hide: true },
        active_votes: [{ voter: 'u1', rshares: 5_000_000_000 }]
      }
    ]

    const ranked = rerankTrending(posts, { gravity: 1.6, replyWeight: 2.5, nowMs: now })
    const stringTags = extractPostTags(posts[0])

    return (
      ranked.length === 2 &&
      ranked[0].author === 'community-writer' &&
      ranked[0].permlink === 'discussion-post' &&
      ranked[1].author === 'whale-fav' &&
      stringTags.includes('finance') &&
      stringTags.includes('steem')
    )
  })

  await runTest('buildColdStartFeed: stratifies Page 1 topics/authors and bandits Page 2 from SessionTracker', () => {
    const now = Date.parse('2026-11-28T18:00:00Z')
    const makePost = (i: number, author: string, tag: string, rshares: number): FeedPost => ({
      author,
      permlink: `post-${i}`,
      category: tag,
      created: '2026-11-28T16:00:00',
      children: 2,
      active_votes: [{ voter: 'curator', rshares }],
      json_metadata: { tags: [tag] }
    })

    // First 3 top posts are all 'crypto' by different authors; Page 1 (size 4) must diversify across tags!
    const pool: FeedPost[] = [
      makePost(1, 'a1', 'crypto', 90_000_000_000),
      makePost(2, 'a2', 'crypto', 85_000_000_000),
      makePost(3, 'a3', 'crypto', 80_000_000_000),
      makePost(4, 'a4', 'photography', 40_000_000_000),
      makePost(5, 'a5', 'art', 35_000_000_000),
      makePost(6, 'a6', 'science', 30_000_000_000),
      // Page 2 candidates: strong photography interest in session
      makePost(7, 'a7', 'photography', 5_000_000_000),
      makePost(8, 'a8', 'photography', 4_500_000_000),
      makePost(9, 'a9', 'cooking', 20_000_000_000),
      makePost(10, 'a10', 'gaming', 18_000_000_000)
    ]

    const session = new SessionTracker()
    session.trackChip('photography', 4)
    session.trackDwell('@a4/post-4', 45, { author: 'a4', tags: ['photography'] })

    const feed = buildColdStartFeed(pool, {
      firstPageSize: 4,
      explorationRate: 0.25,
      session,
      nowMs: now
    })

    const page1 = feed.slice(0, 4)
    const page1Tags = new Set(page1.map((p) => p.category))
    const page2 = feed.slice(4)

    return (
      !feed.some((p) => p.permlink === 'post-4') && // post-4 was seen in session
      page1Tags.size === 4 && // diversified across crypto, art, science, cooking instead of 3x crypto
      new Set(page1.map((p) => p.author)).size === 4 &&
      page2[0]?.category === 'photography' && // micro-signal boosted Page 2 photography slot
      page2.some((p) => p.category !== 'photography') // exploration slot preserved
    )
  })

  // ---- Hydrator mocked tests (pagination > 100 + trail-bot filtering) ----
  await runTest('hydrateUserSignals: paginates history > 100 ops, strips trail-bot burst votes, keeps organic replies', async () => {
    const rpcCalls: Array<{ method: string; params: unknown[] }> = []
    const mockClient = {
      async call<T = any>(method: string, params: unknown[] = []): Promise<T> {
        rpcCalls.push({ method, params })
        if (method === 'condenser_api.get_account_history') {
          const [, start, limit] = params as [string, number, number]
          if (limit > 100) {
            throw new Error('condenser_api.get_account_history upper limit is 100')
          }
          if (start === -1) {
            // Return indices 100..200 (101 ops)
            const ops: any[] = []
            for (let idx = 100; idx <= 200; idx++) {
              // Indices 195..199: 5 votes inside 3 seconds -> trail-bot burst!
              const isBurstVote = idx >= 195 && idx <= 199
              ops.push([
                idx,
                {
                  block: 1000 + idx,
                  timestamp: isBurstVote
                    ? `2026-11-28T12:00:0${idx - 195}`
                    : '2026-11-28T11:00:00',
                  trx_id: 'abc',
                  op: isBurstVote
                    ? ['vote', { voter: 'alice', author: `trailbot${idx}`, permlink: 'p', weight: 10000 }]
                    : idx === 190
                      ? [
                          'comment',
                          {
                            author: 'alice',
                            parent_author: 'mentor',
                            parent_permlink: 'guide',
                            permlink: 're-guide',
                            json_metadata: JSON.stringify({ tags: ['steem', 'dev'] })
                          }
                        ]
                      : idx === 189
                        ? [
                            'vote',
                            { voter: 'alice', author: 'organic-friend', permlink: 'p1', weight: 10000 }
                          ]
                        : [
                            'custom_json',
                            {
                              required_posting_auths: ['alice'],
                              id: 'follow',
                              json: JSON.stringify(['reblog', { account: 'alice', author: 'reblogged-pro', permlink: 'rp' }])
                            }
                          ]
                }
              ])
            }
            return ops as unknown as T
          } else {
            // Second page ending at 99, return 51..99
            const ops: any[] = []
            for (let idx = Math.max(0, start - limit); idx <= start; idx++) {
              ops.push([
                idx,
                {
                  block: 1000 + idx,
                  timestamp: '2026-11-28T10:00:00',
                  trx_id: 'def',
                  op: [
                    'comment',
                    {
                      author: 'alice',
                      parent_author: '',
                      parent_permlink: 'photography',
                      permlink: `root-${idx}`,
                      json_metadata: '{invalid json' // resilience check
                    }
                  ]
                }
              ])
            }
            return ops as unknown as T
          }
        }
        if (method === 'condenser_api.get_following') {
          return [{ follower: 'alice', following: 'followed-dev', what: ['blog'] }] as unknown as T
        }
        if (method === 'condenser_api.get_accounts') {
          return [
            {
              name: 'alice',
              reputation: '79470587263453',
              vesting_shares: '1000.000000 VESTS',
              received_vesting_shares: '500.000000 VESTS',
              delegated_vesting_shares: '100.000000 VESTS',
              post_count: 12,
              created: '2020-01-01T00:00:00'
            }
          ] as unknown as T
        }
        throw new Error(`Unexpected method ${method}`)
      }
    }

    const signals = await hydrateUserSignals(mockClient, 'Alice', { limit: 150 })
    const standaloneSignals = await hydrateUserSignals('Alice', { client: mockClient, historyLimit: 150 })
    const histCalls = rpcCalls.filter((c) => c.method === 'condenser_api.get_account_history')

    return (
      signals.username === 'alice' &&
      standaloneSignals.username === 'alice' &&
      histCalls.length === 4 &&
      signals.stats.historyOpsInspected === 150 &&
      signals.stats.burstVotesCount === 5 &&
      signals.filteredAutoVotes === 5 &&
      signals.positiveTargets.length > 0 &&
      signals.stats.organicVotesCount === 1 &&
      signals.stats.isLikelyTrailBot === true &&
      signals.authorAffinities['trailbot195'] === undefined && // stripped
      signals.authorAffinities['organic-friend'] > 0 &&
      signals.authorAffinities['mentor'] >= 3 && // reply boost
      signals.authorAffinities['reblogged-pro'] > 0 &&
      signals.authorAffinities['followed-dev'] > 0 &&
      signals.tagAffinities['photography'] > 0 &&
      signals.account?.effectiveVests === 1400
    )
  })

  // ---- Live Steem mainnet integration tests ----
  await runTest('live RPC: client.feeds.rerankTrending on bridge.get_ranked_posts', async () => {
    const client = new Client()
    const rawPosts = await client.call<FeedPost[]>('bridge.get_ranked_posts', {
      sort: 'trending',
      limit: 10
    })
    const reranked = client.feeds.rerankTrending(rawPosts, { gravity: 1.6, replyWeight: 2.5 })
    return (
      Array.isArray(rawPosts) &&
      rawPosts.length > 0 &&
      reranked.length > 0 &&
      typeof reranked[0].score === 'number' &&
      Array.isArray(reranked[0].tags) &&
      reranked[0].score >= reranked[reranked.length - 1].score
    )
  })

  await runTest('live RPC: client.feeds.hydrateUserSignals("xpilar", { limit: 150 }) respects 100-op node cap', async () => {
    const client = new Client()
    const signals = await client.feeds.hydrateUserSignals('xpilar', { limit: 150 })
    return (
      signals.username === 'xpilar' &&
      signals.stats.historyOpsInspected === 150 &&
      signals.following.length > 0 &&
      signals.account !== null &&
      signals.account.effectiveVests > 0
    )
  })

  console.log(`\nFeed engine tests: ${passedTests}/${totalTests} passed\n`)
  if (passedTests !== totalTests) {
    throw new Error(`${totalTests - passedTests} feed test(s) failed`)
  }
}
