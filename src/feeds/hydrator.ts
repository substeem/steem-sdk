import { SteemValidationError } from '../errors.js'
import { callRPC } from '../helpers/call.js'
import { chainTime, formatReputation, parseAsset } from '../helpers/chainMath.js'
import type { Account, ExtendedAccount } from '../types.js'
import type {
  FeedRPCClient,
  FollowingEntry,
  HydrateUserSignalsOptions,
  HydratedAccountSummary,
  HydratedInteraction,
  UserSignals,
  WeightedTarget
} from './types.js'

/** Steem condenser_api.get_account_history enforces an upper limit of 100 ops per call. */
const ACCOUNT_HISTORY_MAX_LIMIT = 100
const FOLLOWING_MAX_LIMIT = 1000

type HistoryTuple = [
  number,
  {
    block: number
    timestamp: string
    trx_id: string
    op: [string, Record<string, any>]
  }
]

function tryParseAssetAmount(asset: unknown): number {
  if (typeof asset === 'number') return Number.isFinite(asset) ? asset : 0
  if (!asset) return 0
  try {
    return parseAsset(asset as string | { amount: string; precision: number; nai: string }).amount
  } catch {
    return 0
  }
}

function parseJsonMetadataTags(raw: unknown): string[] {
  let obj: unknown = raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return []
    try {
      obj = JSON.parse(trimmed)
    } catch {
      return []
    }
  }
  if (!obj || typeof obj !== 'object') return []
  const tags = (obj as { tags?: unknown }).tags
  if (!Array.isArray(tags)) return []
  const out: string[] = []
  for (const tag of tags) {
    if (typeof tag !== 'string') continue
    const clean = tag.trim().toLowerCase().replace(/^#/, '')
    if (clean && !out.includes(clean)) out.push(clean)
  }
  return out
}

function addWeight(map: Record<string, number>, key: string, delta: number): void {
  const clean = key.trim().toLowerCase()
  if (!clean || !Number.isFinite(delta) || delta === 0) return
  const next = (map[clean] ?? 0) + delta
  map[clean] = Math.round(next * 10000) / 10000
}

function summarizeAccount(
  account: Account | ExtendedAccount | undefined
): HydratedAccountSummary | null {
  if (!account || !account.name) return null
  const ownVests = tryParseAssetAmount(account.vesting_shares)
  const receivedVests = tryParseAssetAmount(account.received_vesting_shares)
  const delegatedVests = tryParseAssetAmount(account.delegated_vesting_shares)
  const rawReputation = 'reputation' in account ? account.reputation : 0
  return {
    name: account.name,
    reputation: formatReputation(rawReputation ?? 0),
    effectiveVests: Math.max(0, ownVests + receivedVests - delegatedVests),
    postCount: Number(account.post_count ?? 0),
    created: account.created ?? ''
  }
}

/**
 * Hydrates a Steem user's on-chain behavioral profile via 3 parallel RPC calls
 * (`condenser_api.get_account_history`, `condenser_api.get_following`, `condenser_api.get_accounts`),
 * automatically handling Steem's 100-op history pagination limit and stripping trail-bot burst votes.
 *
 * Accepts either `(client, username, options?)` or `(username, { client, ...options })`.
 */
export async function hydrateUserSignals(
  username: string,
  options?: HydrateUserSignalsOptions
): Promise<UserSignals>
export async function hydrateUserSignals(
  client: FeedRPCClient | null | undefined,
  username: string,
  options?: HydrateUserSignalsOptions
): Promise<UserSignals>
export async function hydrateUserSignals(
  clientOrUsername: FeedRPCClient | string | null | undefined,
  usernameOrOptions?: string | HydrateUserSignalsOptions,
  maybeOptions: HydrateUserSignalsOptions = {}
): Promise<UserSignals> {
  let client: FeedRPCClient | null | undefined
  let username: string
  let options: HydrateUserSignalsOptions

  if (typeof clientOrUsername === 'string') {
    username = clientOrUsername
    options = usernameOrOptions && typeof usernameOrOptions === 'object' ? usernameOrOptions : {}
    client = options.client
  } else {
    client = clientOrUsername
    username = typeof usernameOrOptions === 'string' ? usernameOrOptions : ''
    options = maybeOptions
    client = client ?? options.client
  }

  const cleanUser = typeof username === 'string' ? username.trim().toLowerCase() : ''
  if (!cleanUser) {
    throw new SteemValidationError('Username must be a non-empty string', {
      field: 'username',
      value: username,
      reason: 'empty_username'
    })
  }

  const limit = Math.max(1, Math.floor(options.limit ?? options.historyLimit ?? 150))
  const burstWindowMs = Math.max(1, options.burstWindowSeconds ?? 6) * 1000
  const burstMinCluster = Math.max(2, Math.floor(options.burstMinClusterSize ?? 3))
  const stripTrailBots = options.stripTrailBots ?? true
  const burstMultiplier = options.burstWeightMultiplier ?? 0.1
  const maxFollowing = Math.max(
    1,
    Math.floor(options.maxFollowing ?? options.followLimit ?? FOLLOWING_MAX_LIMIT)
  )

  const rpcCall = <T>(method: string, params: unknown[]): Promise<T> => {
    if (client) {
      return client.call<T>(method, params, options.timeout)
    }
    return callRPC<T>(
      method,
      params,
      options.timeout,
      options.retry,
      options.nodes,
      options.nodeHealth
    )
  }

  // Initial page parameters respecting Steem mainnet's max limit=100 for get_account_history.
  // Passing (limit - 1) on Steem returns up to `limit` operations inclusive of `start`.
  const initialHistoryLimit = Math.min(ACCOUNT_HISTORY_MAX_LIMIT, Math.max(0, limit - 1))
  const initialFollowingLimit = Math.min(FOLLOWING_MAX_LIMIT, maxFollowing)

  const [firstHistoryPage, firstFollowingPage, accounts] = await Promise.all([
    rpcCall<HistoryTuple[]>('condenser_api.get_account_history', [
      cleanUser,
      -1,
      initialHistoryLimit
    ]),
    rpcCall<FollowingEntry[]>('condenser_api.get_following', [
      cleanUser,
      '',
      'blog',
      initialFollowingLimit
    ]),
    client?.database
      ? client.database.getAccounts([cleanUser])
      : rpcCall<ExtendedAccount[]>('condenser_api.get_accounts', [[cleanUser]])
  ])

  // Paginate account history backwards if caller asked for > 100 ops
  const historyMap = new Map<number, HistoryTuple[1]>()
  const ingestHistory = (entries: HistoryTuple[] | undefined) => {
    if (!Array.isArray(entries)) return
    for (const entry of entries) {
      if (Array.isArray(entry) && typeof entry[0] === 'number' && entry[1]) {
        historyMap.set(entry[0], entry[1])
      }
    }
  }

  ingestHistory(firstHistoryPage)
  let earliestIdx =
    Array.isArray(firstHistoryPage) && firstHistoryPage.length > 0 ? firstHistoryPage[0][0] : 0

  while (historyMap.size < limit && earliestIdx > 0) {
    const remaining = limit - historyMap.size
    const nextStart = earliestIdx - 1
    // Steem requires limit <= start when start >= 0
    const nextLimit = Math.min(ACCOUNT_HISTORY_MAX_LIMIT, Math.max(0, remaining - 1), nextStart)
    const page = await rpcCall<HistoryTuple[]>('condenser_api.get_account_history', [
      cleanUser,
      nextStart,
      nextLimit
    ])
    if (!Array.isArray(page) || page.length === 0) break
    const prevSize = historyMap.size
    ingestHistory(page)
    earliestIdx = page[0][0]
    if (historyMap.size === prevSize) break
  }

  // Keep most recent `limit` operations sorted ascending by sequence number
  const history = Array.from(historyMap.entries())
    .sort((a, b) => a[0] - b[0])
    .slice(-limit)

  // Collect following list (paginate if > 1000 requested and full page returned)
  const followingSet = new Set<string>()
  let lastFollowing = ''
  const ingestFollowing = (entries: FollowingEntry[] | undefined) => {
    if (!Array.isArray(entries)) return 0
    let added = 0
    for (const item of entries) {
      const name = item?.following?.trim().toLowerCase()
      if (name && !item.what?.includes('ignore')) {
        if (!followingSet.has(name)) added++
        followingSet.add(name)
        lastFollowing = name
      }
    }
    return added
  }

  ingestFollowing(firstFollowingPage)
  if (
    Array.isArray(firstFollowingPage) &&
    firstFollowingPage.length === initialFollowingLimit &&
    followingSet.size < maxFollowing
  ) {
    while (followingSet.size < maxFollowing && lastFollowing) {
      const pageSize = Math.min(FOLLOWING_MAX_LIMIT, maxFollowing - followingSet.size + 1)
      const nextPage = await rpcCall<FollowingEntry[]>('condenser_api.get_following', [
        cleanUser,
        lastFollowing,
        'blog',
        pageSize
      ])
      if (!Array.isArray(nextPage) || nextPage.length <= 1) break
      const added = ingestFollowing(nextPage)
      if (added === 0 || nextPage.length < pageSize) break
    }
  }

  const authorAffinities: Record<string, number> = {}
  const tagAffinities: Record<string, number> = {}
  const positiveTargets: WeightedTarget[] = []
  const negativeTargets: WeightedTarget[] = []
  const interactedSet = new Set<string>()
  const interactions: HydratedInteraction[] = []

  // Seed baseline affinity for followed accounts
  for (const author of followingSet) {
    addWeight(authorAffinities, author, 1.2)
  }

  // First pass: collect vote records in chronological order to identify burst / trail-bot runs
  interface RawVoteRecord {
    seq: number
    timestamp: string
    timeMs: number
    author: string
    permlink: string
    weight: number
    isBurst: boolean
  }

  const votes: RawVoteRecord[] = []
  let repliesCount = 0
  let rootPostsCount = 0
  let reblogsCount = 0

  for (const [seq, entry] of history) {
    const opTuple = entry?.op
    if (!Array.isArray(opTuple) || opTuple.length < 2) continue
    const [opName, body] = opTuple
    if (!body || typeof body !== 'object') continue

    if (opName === 'vote' && body.voter === cleanUser && Number(body.weight) !== 0) {
      const timeMs = chainTime(entry.timestamp)
      votes.push({
        seq,
        timestamp: entry.timestamp,
        timeMs: Number.isFinite(timeMs) ? timeMs : 0,
        author: String(body.author || '').toLowerCase(),
        permlink: String(body.permlink || ''),
        weight: Number(body.weight) || 0,
        isBurst: false
      })
    } else if (opName === 'comment' && body.author === cleanUser) {
      const parentAuthor = String(body.parent_author || '').toLowerCase()
      const parentPermlink = String(body.parent_permlink || '').toLowerCase()
      const permlink = String(body.permlink || '')
      const metaTags = parseJsonMetadataTags(body.json_metadata)

      if (parentAuthor !== '') {
        // Genuine reply (parent_author !== "")
        repliesCount++
        if (parentAuthor !== cleanUser) {
          addWeight(authorAffinities, parentAuthor, 3.0)
          interactedSet.add(`@${parentAuthor}/${parentPermlink}`)
          const ts = Math.floor((chainTime(entry.timestamp) || 0) / 1000)
          positiveTargets.push({ author: parentAuthor, permlink: parentPermlink, weight: 2.5, ts })
          interactions.push({
            type: 'reply',
            author: parentAuthor,
            permlink: parentPermlink,
            timestamp: entry.timestamp,
            tags: metaTags
          })
        }
        for (const tag of metaTags) {
          addWeight(tagAffinities, tag, 0.5)
        }
      } else {
        // Root post
        rootPostsCount++
        const allTags = parentPermlink ? [parentPermlink, ...metaTags] : metaTags
        const uniqueTags = Array.from(new Set(allTags))
        for (const tag of uniqueTags) {
          addWeight(tagAffinities, tag, 2.5)
        }
        const ts = Math.floor((chainTime(entry.timestamp) || 0) / 1000)
        positiveTargets.push({ author: cleanUser, permlink, weight: 3.0, ts })
        interactions.push({
          type: 'post',
          author: cleanUser,
          permlink,
          timestamp: entry.timestamp,
          tags: uniqueTags
        })
      }
    } else if (opName === 'custom_json' && typeof body.json === 'string') {
      const requiredAuths = Array.isArray(body.required_posting_auths)
        ? body.required_posting_auths
        : []
      if (!requiredAuths.includes(cleanUser)) continue

      let parsed: unknown
      try {
        parsed = JSON.parse(body.json)
      } catch {
        continue
      }

      if (body.id === 'follow' && Array.isArray(parsed) && parsed[0] === 'reblog') {
        const payload = parsed[1] as { account?: string; author?: string; permlink?: string } | null
        if (payload?.author && payload?.permlink) {
          const author = String(payload.author).toLowerCase()
          const permlink = String(payload.permlink)
          reblogsCount++
          if (author !== cleanUser) {
            addWeight(authorAffinities, author, 1.5)
          }
          interactedSet.add(`@${author}/${permlink}`)
          interactions.push({
            type: 'reblog',
            author,
            permlink,
            timestamp: entry.timestamp
          })
        }
      } else if (body.id === 'community' && Array.isArray(parsed) && parsed[0] === 'subscribe') {
        const payload = parsed[1] as { community?: string } | null
        if (payload?.community) {
          addWeight(tagAffinities, String(payload.community), 2.0)
        }
      }
    }
  }

  // Flag burst-voting clusters (e.g. curation trails firing >= burstMinCluster votes with <= 6s gaps)
  votes.sort((a, b) => a.timeMs - b.timeMs || a.seq - b.seq)
  let runStart = 0
  for (let i = 1; i <= votes.length; i++) {
    const inBurst = i < votes.length && votes[i].timeMs - votes[i - 1].timeMs <= burstWindowMs
    if (!inBurst) {
      const runLen = i - runStart
      if (runLen >= burstMinCluster) {
        for (let k = runStart; k < i; k++) {
          votes[k].isBurst = true
        }
      }
      runStart = i
    }
  }

  let burstVotesCount = 0
  let organicVotesCount = 0
  for (const v of votes) {
    if (v.isBurst) burstVotesCount++
    else organicVotesCount++

    if (v.author && v.author !== cleanUser) {
      const factor = v.isBurst ? (stripTrailBots ? 0 : burstMultiplier) : 1
      const delta = (v.weight / 10000) * factor
      addWeight(authorAffinities, v.author, delta)
      interactedSet.add(`@${v.author}/${v.permlink}`)
      if (!v.isBurst || !stripTrailBots) {
        const ts = Math.floor(v.timeMs / 1000)
        if (v.weight > 0) {
          positiveTargets.push({
            author: v.author,
            permlink: v.permlink,
            weight: Math.round(delta * 1000) / 1000,
            ts
          })
        } else if (v.weight < 0) {
          negativeTargets.push({
            author: v.author,
            permlink: v.permlink,
            weight: Math.round((v.weight / 10000) * 1.5 * 1000) / 1000,
            ts
          })
        }
      }
    }
    interactions.push({
      type: 'vote',
      author: v.author,
      permlink: v.permlink,
      timestamp: v.timestamp,
      weight: v.weight,
      isBurst: v.isBurst
    })
  }

  const votesCount = votes.length
  const trailBotScore =
    votesCount > 0 ? Math.round((burstVotesCount / votesCount) * 1000) / 1000 : 0
  const isLikelyTrailBot = burstVotesCount >= burstMinCluster && trailBotScore >= 0.4

  return {
    username: cleanUser,
    hydratedAt: Date.now(),
    account: summarizeAccount(Array.isArray(accounts) ? accounts[0] : undefined),
    following: Array.from(followingSet),
    authorAffinities,
    tagAffinities,
    positiveTargets,
    negativeTargets,
    filteredAutoVotes: stripTrailBots ? burstVotesCount : 0,
    stats: {
      historyOpsInspected: history.length,
      votesCount,
      organicVotesCount,
      burstVotesCount,
      repliesCount,
      rootPostsCount,
      reblogsCount,
      followingCount: followingSet.size,
      trailBotScore,
      isLikelyTrailBot
    },
    interactedPosts: Array.from(interactedSet),
    interactions
  }
}
