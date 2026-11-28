import { chainTime, parseAsset } from '../helpers/chainMath.js'
import { summarizeSessionPayload } from './session.js'
import type {
  ColdStartFeedOptions,
  FeedPost,
  RankedFeedPost,
  RerankTrendingOptions,
  ScoreBreakdown,
  SessionPayload,
  SessionSignalSummary
} from './types.js'

const DEFAULT_GRAVITY = 1.6
const DEFAULT_AGE_OFFSET_HOURS = 2
const DEFAULT_REPLY_WEIGHT = 2.5
const DEFAULT_BREADTH_WEIGHT = 0.75
const DEFAULT_RSHARES_PER_SP = 5_000_000
const DEFAULT_AUTHOR_DECAY = 0.5
const DEFAULT_PERSONALIZATION_WEIGHT = 1.5

function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase().replace(/^#/, '')
}

function postId(post: Pick<FeedPost, 'author' | 'permlink'>): string {
  return `@${String(post.author || '').toLowerCase()}/${String(post.permlink || '')}`
}

/**
 * Extracts normalized, deduplicated tags from either `bridge.get_ranked_posts`
 * (object `json_metadata`) or `condenser_api` (JSON string `json_metadata`).
 */
export function extractPostTags(post: FeedPost): string[] {
  const tags: string[] = []
  const add = (raw: unknown) => {
    if (typeof raw !== 'string') return
    const clean = normalizeTag(raw)
    if (clean && !tags.includes(clean)) tags.push(clean)
  }

  add(post.category)

  let meta: unknown = post.json_metadata
  if (typeof meta === 'string') {
    const trimmed = meta.trim()
    if (trimmed) {
      try {
        meta = JSON.parse(trimmed)
      } catch {
        meta = null
      }
    } else {
      meta = null
    }
  }

  if (meta && typeof meta === 'object' && Array.isArray((meta as { tags?: unknown }).tags)) {
    for (const t of (meta as { tags: unknown[] }).tags) {
      add(t)
    }
  }

  return tags
}

function resolvePayoutAmount(post: FeedPost): number {
  if (typeof post.payout === 'number' && Number.isFinite(post.payout)) {
    return Math.max(0, post.payout)
  }
  if (post.pending_payout_value) {
    try {
      return Math.max(0, parseAsset(post.pending_payout_value).amount)
    } catch {
      return 0
    }
  }
  return 0
}

function lookupVoterSp(
  voter: string,
  voterSpMap?: ReadonlyMap<string, number> | Record<string, number>
): number | undefined {
  if (!voterSpMap) return undefined
  if (
    voterSpMap instanceof Map ||
    typeof (voterSpMap as ReadonlyMap<string, number>).get === 'function'
  ) {
    return (voterSpMap as ReadonlyMap<string, number>).get(voter)
  }
  return (voterSpMap as Record<string, number>)[voter]
}

function resolveSessionSummary(
  session: RerankTrendingOptions['session'],
  nowMs: number
): SessionSignalSummary | undefined {
  if (!session) return undefined
  if (typeof (session as { getSignalWeights?: unknown }).getSignalWeights === 'function') {
    return (session as { getSignalWeights(now?: number): SessionSignalSummary }).getSignalWeights(
      nowMs
    )
  }
  if ('seen' in session && session.seen instanceof Set) {
    return session as SessionSignalSummary
  }
  return summarizeSessionPayload(session as SessionPayload, nowMs)
}

function countHumanReplies(post: FeedPost): number {
  if (Array.isArray(post.replies) && post.replies.length > 0) {
    const uniqueRepliers = new Set<string>()
    let hasTypedReplies = false
    for (const r of post.replies) {
      if (
        r &&
        typeof r === 'object' &&
        'author' in r &&
        typeof (r as { author?: unknown }).author === 'string'
      ) {
        hasTypedReplies = true
        const commenter = (r as { author: string }).author.trim().toLowerCase()
        if (commenter && commenter !== String(post.author || '').toLowerCase()) {
          uniqueRepliers.add(commenter)
        }
      }
    }
    if (hasTypedReplies) return uniqueRepliers.size
  }
  const children = Number(post.children ?? 0)
  return Number.isFinite(children) && children > 0 ? children : 0
}

function isMutedPost(post: FeedPost): boolean {
  if (post.stats?.gray || post.stats?.hide) return true
  if (Array.isArray(post.blacklists) && post.blacklists.length > 0) return true
  return false
}

function computeAffinityScore(
  author: string,
  tags: readonly string[],
  options: RerankTrendingOptions,
  sessionSummary?: SessionSignalSummary
): number {
  let score = 0
  const cleanAuthor = author.trim().toLowerCase()

  if (options.userSignals) {
    score += options.userSignals.authorAffinities[cleanAuthor] ?? 0
    // Cap tag contribution to top 3 matching tags so tag-stuffing cannot inflate rank
    const tagMatches: number[] = []
    for (const tag of tags) {
      const w = options.userSignals.tagAffinities[tag]
      if (typeof w === 'number' && Number.isFinite(w) && w !== 0) {
        tagMatches.push(w)
      }
    }
    tagMatches.sort((a, b) => Math.abs(b) - Math.abs(a))
    for (let i = 0; i < Math.min(3, tagMatches.length); i++) {
      score += tagMatches[i]
    }
  }

  if (sessionSummary) {
    score += sessionSummary.authors[cleanAuthor] ?? 0
    const tagMatches: number[] = []
    for (const tag of tags) {
      const w = sessionSummary.tags[tag]
      if (typeof w === 'number' && Number.isFinite(w) && w !== 0) {
        tagMatches.push(w)
      }
    }
    tagMatches.sort((a, b) => Math.abs(b) - Math.abs(a))
    for (let i = 0; i < Math.min(3, tagMatches.length); i++) {
      score += tagMatches[i]
    }
  }

  return score
}

function scoreSinglePost<T extends FeedPost>(
  post: T,
  options: RerankTrendingOptions,
  sessionSummary: SessionSignalSummary | undefined,
  nowMs: number
): RankedFeedPost<T> {
  const gravity = Math.max(0.1, options.gravity ?? DEFAULT_GRAVITY)
  const ageOffsetHours = Math.max(0.1, options.ageOffsetHours ?? DEFAULT_AGE_OFFSET_HOURS)
  const replyWeight = options.replyWeight ?? DEFAULT_REPLY_WEIGHT
  const breadthWeight = options.breadthWeight ?? DEFAULT_BREADTH_WEIGHT
  const rsharesPerSp = Math.max(1, options.rsharesPerSp ?? DEFAULT_RSHARES_PER_SP)
  const personalizationWeight = options.personalizationWeight ?? DEFAULT_PERSONALIZATION_WEIGHT

  const tags = extractPostTags(post)
  let stakeScore = 0
  let positiveVoters = 0

  if (Array.isArray(post.active_votes) && post.active_votes.length > 0) {
    for (const vote of post.active_votes) {
      const rshares = Number(vote?.rshares ?? 0)
      if (!Number.isFinite(rshares) || rshares <= 0) continue
      positiveVoters++
      const mappedSp = lookupVoterSp(vote.voter, options.voterSpMap)
      const spEquivalent =
        mappedSp !== undefined && mappedSp >= 0 ? mappedSp : rshares / rsharesPerSp
      stakeScore += Math.log1p(Math.max(0, spEquivalent))
    }
  } else {
    const netRshares = Number(post.net_rshares ?? 0)
    if (Number.isFinite(netRshares) && netRshares > 0) {
      stakeScore = Math.log1p(netRshares / rsharesPerSp)
    } else {
      stakeScore = Math.log1p(resolvePayoutAmount(post) * 100)
    }
    positiveVoters = Math.max(0, Number(post.stats?.total_votes ?? 0))
  }

  const replyCount = countHumanReplies(post)
  const replyScore = replyWeight * Math.log1p(replyCount)
  const breadthScore = breadthWeight * Math.log1p(positiveVoters)
  const affinityScore = computeAffinityScore(post.author || '', tags, options, sessionSummary)

  let penaltyMultiplier = 1
  if (isMutedPost(post)) penaltyMultiplier *= 0.1
  if (Number(post.net_rshares ?? 0) < 0) penaltyMultiplier *= 0.25

  const createdMs = post.created ? chainTime(post.created) : nowMs
  const ageHours = Number.isFinite(createdMs) ? Math.max(0, (nowMs - createdMs) / 3_600_000) : 0
  const decayDivisor = Math.pow(ageHours + ageOffsetHours, gravity)

  const numerator = stakeScore + replyScore + breadthScore + affinityScore * personalizationWeight
  const rawScore = (Math.max(0, numerator) * penaltyMultiplier) / decayDivisor

  const scoreBreakdown: ScoreBreakdown = {
    stakeScore: Math.round(stakeScore * 10000) / 10000,
    replyScore: Math.round(replyScore * 10000) / 10000,
    breadthScore: Math.round(breadthScore * 10000) / 10000,
    affinityScore: Math.round(affinityScore * 10000) / 10000,
    penaltyMultiplier,
    decayDivisor: Math.round(decayDivisor * 10000) / 10000,
    ageHours: Math.round(ageHours * 100) / 100,
    tags
  }

  return {
    ...post,
    tags,
    score: Math.round(rawScore * 1_000_000) / 1_000_000,
    scoreBreakdown
  }
}

function compareRanked(a: RankedFeedPost, b: RankedFeedPost): number {
  if (b.score !== a.score) return b.score - a.score
  const ta = chainTime(a.created) || 0
  const tb = chainTime(b.created) || 0
  if (tb !== ta) return tb - ta
  return postId(a).localeCompare(postId(b))
}

function applyAuthorDiversity<T extends FeedPost>(
  sorted: RankedFeedPost<T>[],
  maxPerAuthor: number,
  authorDecay: number
): RankedFeedPost<T>[] {
  if (!Number.isFinite(maxPerAuthor) && authorDecay === 1) return sorted
  const authorCounts = new Map<string, number>()
  const kept: RankedFeedPost<T>[] = []

  for (const item of sorted) {
    const author = String(item.author || '').toLowerCase()
    const seen = authorCounts.get(author) ?? 0
    if (seen >= maxPerAuthor) continue
    authorCounts.set(author, seen + 1)

    if (seen > 0 && authorDecay !== 1) {
      const factor = Math.pow(authorDecay, seen)
      kept.push({
        ...item,
        score: Math.round(item.score * factor * 1_000_000) / 1_000_000
      })
    } else {
      kept.push(item)
    }
  }

  return kept.sort(compareRanked)
}

/**
 * Reranks raw `bridge.get_ranked_posts` or `condenser_api` discussion posts client-side:
 * compresses whale stake with `Math.log1p(sp)`, boosts human reply engagement,
 * applies HackerNews-style gravity time decay, and deduplicates repeat authors.
 */
export function rerankTrending<T extends FeedPost>(
  posts: readonly T[],
  options: RerankTrendingOptions = {}
): RankedFeedPost<T>[] {
  if (!Array.isArray(posts) || posts.length === 0) return []

  const nowMs = options.nowMs ?? Date.now()
  const filterMuted = options.filterMuted ?? true
  const excludeSeen = options.excludeSeen ?? false
  const deduplicateAuthors = options.deduplicateAuthors ?? true
  const maxPerAuthor = options.maxPerAuthor ?? (deduplicateAuthors ? 1 : Infinity)
  const authorDecay = options.authorDecay ?? DEFAULT_AUTHOR_DECAY
  const sessionSummary = resolveSessionSummary(options.session, nowMs)

  const seenSet = new Set<string>()
  if (excludeSeen) {
    sessionSummary?.seen.forEach((id) => seenSet.add(id))
    options.userSignals?.interactedPosts.forEach((id) => seenSet.add(id))
  }

  const scored: RankedFeedPost<T>[] = []
  for (const post of posts) {
    if (!post || !post.author || !post.permlink) continue
    if (filterMuted && isMutedPost(post)) continue
    if (excludeSeen && seenSet.has(postId(post))) continue
    scored.push(scoreSinglePost(post, options, sessionSummary, nowMs))
  }

  scored.sort(compareRanked)
  return applyAuthorDiversity(scored, maxPerAuthor, authorDecay)
}

/**
 * Cold-start stratified seeder & session-aware multi-armed bandit reranker:
 * - Page 1 (`firstPageSize`, default 10) stratifies top posts across distinct topics/tags and unique authors.
 * - Page 2+ shifts slots toward visitor micro-signals (`session` chips/dwells/clicks) while reserving
 *   `explorationRate` (default 25%) of slots for under-explored high-quality topics.
 */
export function buildColdStartFeed<T extends FeedPost>(
  posts: readonly T[],
  options: ColdStartFeedOptions = {}
): RankedFeedPost<T>[] {
  if (!Array.isArray(posts) || posts.length === 0) return []

  const nowMs = options.nowMs ?? Date.now()
  const firstPageSize = Math.max(0, Math.floor(options.firstPageSize ?? 10))
  const explorationRate = Math.max(0, Math.min(1, options.explorationRate ?? 0.25))
  const filterMuted = options.filterMuted ?? true
  const excludeSeen = options.excludeSeen ?? true
  const deduplicateAuthors = options.deduplicateAuthors ?? false
  const maxPerAuthor = options.maxPerAuthor ?? (deduplicateAuthors ? 1 : Infinity)
  const authorDecay = options.authorDecay ?? DEFAULT_AUTHOR_DECAY
  const sessionSummary = resolveSessionSummary(options.session, nowMs)

  const seenSet = new Set<string>()
  if (excludeSeen) {
    sessionSummary?.seen.forEach((id) => seenSet.add(id))
    options.userSignals?.interactedPosts.forEach((id) => seenSet.add(id))
  }

  // Score base quality first without personalization so Page 1 remains diverse
  const baseOptions: RerankTrendingOptions = {
    ...options,
    session: undefined,
    userSignals: undefined
  }

  const baseCandidates: RankedFeedPost<T>[] = []
  for (const post of posts) {
    if (!post || !post.author || !post.permlink) continue
    if (filterMuted && isMutedPost(post)) continue
    if (excludeSeen && seenSet.has(postId(post))) continue
    baseCandidates.push(scoreSinglePost(post, baseOptions, undefined, nowMs))
  }
  baseCandidates.sort(compareRanked)

  if (baseCandidates.length === 0) return []

  // Stage 1: Stratified Page 1 across primary topic buckets & unique authors
  const selectedIds = new Set<string>()
  const page1: RankedFeedPost<T>[] = []
  const page1Authors = new Set<string>()
  const tagCounts = new Map<string, number>()

  while (page1.length < firstPageSize && selectedIds.size < baseCandidates.length) {
    let bestIdx = -1
    let bestBucketCount = Infinity
    let bestAuthorPenalty = Infinity

    for (let i = 0; i < baseCandidates.length; i++) {
      const candidate = baseCandidates[i]
      const id = postId(candidate)
      if (selectedIds.has(id)) continue

      const primaryTag = candidate.tags[0] || 'general'
      const bucketCount = tagCounts.get(primaryTag) ?? 0
      const authorPenalty = page1Authors.has(candidate.author.toLowerCase()) ? 1 : 0

      // Prefer unseen authors in Page 1 first, then least-represented primary tag, then highest base score
      if (
        authorPenalty < bestAuthorPenalty ||
        (authorPenalty === bestAuthorPenalty && bucketCount < bestBucketCount)
      ) {
        bestAuthorPenalty = authorPenalty
        bestBucketCount = bucketCount
        bestIdx = i
      }
      // Since baseCandidates is sorted descending by score, the first match in the best tier is highest-scored
      if (bestAuthorPenalty === 0 && bestBucketCount === 0) break
    }

    if (bestIdx === -1) break
    const chosen = baseCandidates[bestIdx]
    selectedIds.add(postId(chosen))
    page1.push(chosen)
    page1Authors.add(chosen.author.toLowerCase())
    const primaryTag = chosen.tags[0] || 'general'
    tagCounts.set(primaryTag, (tagCounts.get(primaryTag) ?? 0) + 1)
  }

  // Stage 2: Page 2+ bandit allocation using session/user signals + exploration quota
  const remainingBase = baseCandidates.filter((p) => !selectedIds.has(postId(p)))
  if (remainingBase.length === 0) return page1

  const hasPersonalSignals =
    Boolean(options.userSignals) ||
    Boolean(
      sessionSummary &&
      (Object.keys(sessionSummary.tags).length > 0 ||
        Object.keys(sessionSummary.authors).length > 0)
    )

  if (!hasPersonalSignals) {
    return [...page1, ...applyAuthorDiversity(remainingBase, maxPerAuthor, authorDecay)]
  }

  const personalized = remainingBase
    .map((p) => scoreSinglePost(p, options, sessionSummary, nowMs))
    .sort(compareRanked)

  // Exploration candidates: posts whose tags are not already positively weighted in session/user signals
  const knownPositiveTags = new Set<string>()
  if (sessionSummary) {
    for (const [tag, w] of Object.entries(sessionSummary.tags)) {
      if (w > 0) knownPositiveTags.add(tag)
    }
  }
  if (options.userSignals) {
    for (const [tag, w] of Object.entries(options.userSignals.tagAffinities)) {
      if (w > 0) knownPositiveTags.add(tag)
    }
  }

  const explorePool = remainingBase.filter((p) => !p.tags.some((t) => knownPositiveTags.has(t)))

  const page2: RankedFeedPost<T>[] = []
  const authorCounts = new Map<string, number>()
  const pickedPage2 = new Set<string>()

  const canTake = (candidate: RankedFeedPost<T>): boolean => {
    const id = postId(candidate)
    if (pickedPage2.has(id)) return false
    const count = authorCounts.get(candidate.author.toLowerCase()) ?? 0
    return count < maxPerAuthor
  }

  const takeNext = (pool: RankedFeedPost<T>[]): RankedFeedPost<T> | undefined => {
    for (const candidate of pool) {
      if (!canTake(candidate)) continue
      const id = postId(candidate)
      const author = candidate.author.toLowerCase()
      const seenCount = authorCounts.get(author) ?? 0
      pickedPage2.add(id)
      authorCounts.set(author, seenCount + 1)
      if (seenCount > 0 && authorDecay !== 1) {
        return {
          ...candidate,
          score:
            Math.round(candidate.score * Math.pow(authorDecay, seenCount) * 1_000_000) / 1_000_000
        }
      }
      return candidate
    }
    return undefined
  }

  // Deterministic proportional interleaving (e.g. explorationRate=0.25 -> 1 explore per 4 slots)
  let exploitPicked = 0
  let explorePicked = 0
  const maxPage2 = remainingBase.length

  while (page2.length < maxPage2) {
    const totalPicked = exploitPicked + explorePicked
    const shouldExplore =
      explorePool.length > 0 &&
      explorationRate > 0 &&
      Math.floor((totalPicked + 1) * explorationRate) > explorePicked

    const next = shouldExplore
      ? (takeNext(explorePool) ?? takeNext(personalized))
      : (takeNext(personalized) ?? takeNext(explorePool))

    if (!next) break
    if (shouldExplore && explorePool.some((p) => postId(p) === postId(next))) {
      explorePicked++
    } else {
      exploitPicked++
    }
    page2.push(next)
  }

  return [...page1, ...page2]
}
