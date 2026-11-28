import type { Account, ExtendedAccount } from '../types.js'
import type { NodeHealthTracker } from '../helpers/nodeHealth.js'

/**
 * Minimal Storage interface compatible with browser `localStorage`,
 * `sessionStorage`, or custom in-memory / async-backed adapters.
 */
export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

/**
 * Supported anonymous micro-interaction event types tracked on the client.
 */
export type SessionEventType = 'dwell' | 'click' | 'skip' | 'chip' | 'vote' | 'impression'

/**
 * Single micro-interaction event recorded by `SessionTracker`.
 */
export interface SessionEvent {
  type: SessionEventType
  /** Target identifier: `@author/permlink` for posts or tag/topic name for chips. */
  target: string
  author?: string
  tags?: string[]
  /** Numeric magnitude (e.g. dwell duration in seconds, chip delta, or vote weight). */
  value?: number
  timestamp: number
}

/**
 * Serializable session payload persisted to `localStorage` and exported on login.
 */
export interface SessionPayload {
  version: number
  session_id: string
  events: SessionEvent[]
  /** Accumulated topic/tag chip preference scores. */
  chips: Record<string, number>
  /** Ordered list of seen post identifiers (`@author/permlink`). */
  seen: string[]
  updatedAt: number
}

/**
 * Optional metadata attached to post interaction tracking calls.
 */
export interface SessionTrackMeta {
  author?: string
  tags?: string[]
}

/**
 * Configuration options for `SessionTracker`.
 */
export interface SessionTrackerOptions {
  /** Key used in `localStorage` (default: `'substeem_anon_v1'`). */
  storageKey?: string
  /** Optional custom storage adapter (falls back to `localStorage` or in-memory map in SSR/Node). */
  storage?: StorageLike
  /** Maximum number of events retained in FIFO buffer (default: 200). */
  maxEvents?: number
  /** Maximum number of seen post IDs retained in FIFO buffer (default: 500). */
  maxSeen?: number
  /** Minimum dwell duration in seconds before boosting positive interest (default: 3). */
  minDwellSeconds?: number
}

/**
 * Aggregated micro-signal profile derived from `SessionTracker` events & chips.
 */
export interface SessionSignalSummary {
  tags: Record<string, number>
  authors: Record<string, number>
  seen: Set<string>
  eventCount: number
}

/**
 * Structural RPC client contract satisfied by `@substeem/steem-sdk`'s `Client`
 * or any lightweight JSON-RPC caller wrapper.
 */
export interface FeedRPCClient {
  call<T = any>(apiOrMethod: string, methodOrParams?: any, paramsOrTimeout?: any): Promise<T>
  database?: {
    getAccounts(names: string[]): Promise<Array<Account | ExtendedAccount>>
  }
}

/**
 * Configuration options for `hydrateUserSignals`.
 */
export interface HydrateUserSignalsOptions {
  /** Optional RPC client instance (used when calling `hydrateUserSignals(username, { client })`). */
  client?: FeedRPCClient
  /** Total account history operations to inspect (default: 150). Automatically paginated in chunks <= 100. */
  limit?: number
  /** Alias for `limit`. */
  historyLimit?: number
  /** Max time window in seconds between consecutive votes considered a burst / curation trail (default: 6). */
  burstWindowSeconds?: number
  /** Minimum consecutive burst votes required to classify a cluster as trail-bot activity (default: 3). */
  burstMinClusterSize?: number
  /** Whether to zero out burst/trail-bot votes in author affinities (default: true). */
  stripTrailBots?: boolean
  /** Weight multiplier applied to flagged burst votes when `stripTrailBots` is false (default: 0.1). */
  burstWeightMultiplier?: number
  /** Maximum number of following entries to fetch (default: 1000). */
  maxFollowing?: number
  /** Alias for `maxFollowing`. */
  followLimit?: number
  /** Custom RPC node URLs used only if `client` is not supplied. */
  nodes?: string[]
  /** RPC timeout in milliseconds used when calling standalone or overriding client timeout. */
  timeout?: number
  /** RPC retry count used only if `client` is not supplied. */
  retry?: number
  /** Optional NodeHealthTracker used only if `client` is not supplied. */
  nodeHealth?: NodeHealthTracker
}

/**
 * Entry returned by `condenser_api.get_following`.
 */
export interface FollowingEntry {
  follower: string
  following: string
  what: string[]
  reputation?: number
}

/**
 * Compact hydrated summary of the user's on-chain account state.
 */
export interface HydratedAccountSummary {
  name: string
  reputation: number
  effectiveVests: number
  postCount: number
  created: string
}

/**
 * Recent interaction extracted from account history (votes, replies, reblogs).
 */
export interface HydratedInteraction {
  type: 'vote' | 'reply' | 'post' | 'reblog'
  author: string
  permlink: string
  timestamp: string
  weight?: number
  isBurst?: boolean
  tags?: string[]
}

export interface WeightedTarget {
  author: string
  permlink: string
  weight: number
  ts: number
}

/**
 * Clean typed on-chain user signal profile returned by `hydrateUserSignals`.
 */
export interface UserSignals {
  username: string
  hydratedAt: number
  account: HydratedAccountSummary | null
  following: string[]
  /** Weighted author affinity map (replies + organic votes + follows + reblogs). */
  authorAffinities: Record<string, number>
  /** Weighted tag/community affinity map (authored posts, comments, community subscriptions). */
  tagAffinities: Record<string, number>
  /** Positive post/reply targets sorted with extracted interaction weights. */
  positiveTargets: WeightedTarget[]
  /** Negative (downvoted) targets with negative weights. */
  negativeTargets: WeightedTarget[]
  /** Count of burst/auto-votes filtered as curation-trail activity. */
  filteredAutoVotes: number
  /** Counts of inspected operations by behavioral type. */
  stats: {
    historyOpsInspected: number
    votesCount: number
    organicVotesCount: number
    burstVotesCount: number
    repliesCount: number
    rootPostsCount: number
    reblogsCount: number
    followingCount: number
    trailBotScore: number
    isLikelyTrailBot: boolean
  }
  /** Set/list of post identifiers (`@author/permlink`) recently voted on or reblogged. */
  interactedPosts: string[]
  interactions: HydratedInteraction[]
}

/**
 * Vote entry on a `bridge.get_ranked_posts` or `condenser_api` discussion object.
 */
export interface FeedPostVote {
  voter: string
  rshares: number | string
  percent?: number | string
  weight?: number | string
  reputation?: number | string
}

/**
 * Moderation/summary stats attached to `bridge.get_ranked_posts` items.
 */
export interface FeedPostStats {
  flag_weight?: number
  gray?: boolean
  hide?: boolean
  total_votes?: number
}

/**
 * Parsed or raw `json_metadata` on Steem post objects (`bridge` returns object, `condenser_api` returns JSON string).
 */
export interface FeedPostMetadata {
  tags?: unknown
  app?: string
  image?: unknown
  [key: string]: unknown
}

/**
 * Flexible Steem post shape matching both `bridge.get_ranked_posts`
 * and `condenser_api.get_discussions_by_*` responses.
 */
export interface FeedPost {
  author: string
  permlink: string
  category?: string
  title?: string
  body?: string
  created: string
  updated?: string
  last_update?: string
  children?: number
  net_rshares?: number | string
  payout?: number
  pending_payout_value?: string
  author_reputation?: number | string
  active_votes?: FeedPostVote[]
  replies?: Array<{ author?: string } | unknown>
  stats?: FeedPostStats
  blacklists?: string[]
  json_metadata?: FeedPostMetadata | string
  [key: string]: unknown
}

/**
 * Component breakdown of a post's reranked score for debugging & transparency.
 */
export interface ScoreBreakdown {
  stakeScore: number
  replyScore: number
  breadthScore: number
  affinityScore: number
  penaltyMultiplier: number
  decayDivisor: number
  ageHours: number
  tags: string[]
}

/**
 * Post annotated with its computed ranking score and extracted metadata.
 */
export type RankedFeedPost<T extends FeedPost = FeedPost> = T & {
  score: number
  tags: string[]
  scoreBreakdown: ScoreBreakdown
}

/**
 * Configuration options for `rerankTrending`.
 */
export interface RerankTrendingOptions {
  /** Gravity exponent for time decay `(ageHours + ageOffsetHours) ^ gravity` (default: 1.6). */
  gravity?: number
  /** Time-smoothing offset in hours added to post age (default: 2). */
  ageOffsetHours?: number
  /** Multiplier for unique reply/discussion engagement `Math.log1p(replies)` (default: 2.5). */
  replyWeight?: number
  /** Weight for unique positive voter breadth `Math.log1p(voters)` (default: 0.75). */
  breadthWeight?: number
  /** Scaling divisor converting Steem rshares into approximate SP-equivalent units (default: 5_000_000). */
  rsharesPerSp?: number
  /** Optional map of `voter -> effective SP` to compute exact `log1p(SP)` per vote. */
  voterSpMap?: ReadonlyMap<string, number> | Record<string, number>
  /** Deduplicate repeat authors to a single best post (default: true). Ignored if `maxPerAuthor` is specified. */
  deduplicateAuthors?: boolean
  /** Explicit cap on posts per author in results (default: 1 when `deduplicateAuthors` is true, else Infinity). */
  maxPerAuthor?: number
  /** Multiplicative decay for repeat author posts when `maxPerAuthor > 1` (default: 0.5). */
  authorDecay?: number
  /** Drop posts flagged `stats.gray` or `stats.hide` (default: true). */
  filterMuted?: boolean
  /** Optional hydrated on-chain signals for personalized boost. */
  userSignals?: UserSignals
  /** Optional client session signals (`SessionTracker` payload or summary). */
  session?: SessionSignalSummary | SessionPayload | { getSignalWeights(): SessionSignalSummary }
  /** Weight multiplier applied to personal/session affinity boost (default: 1.5). */
  personalizationWeight?: number
  /** Drop posts already present in `session.seen` or `userSignals.interactedPosts` (default: false). */
  excludeSeen?: boolean
  /** Reference timestamp in ms UTC (default: `Date.now()`). */
  nowMs?: number
}

/**
 * Configuration options for `buildColdStartFeed`.
 */
export interface ColdStartFeedOptions extends RerankTrendingOptions {
  /** Number of stratified diverse posts in Page 1 (default: 10). */
  firstPageSize?: number
  /** Fraction of Page 2+ slots reserved for exploratory/under-explored topics (default: 0.25). */
  explorationRate?: number
  /** Exclude seen posts from `session` (default: true). */
  excludeSeen?: boolean
}

/**
 * Numeric vector input accepted by vector math utilities.
 */
export type VectorInput = Float32Array | readonly number[]
