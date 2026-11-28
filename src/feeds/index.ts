export { SessionTracker, summarizeSessionPayload } from './session.js'
export { hydrateUserSignals } from './hydrator.js'
export { rerankTrending, buildColdStartFeed, extractPostTags } from './reranker.js'
export {
  l2Normalize,
  dotProduct,
  cosineSimilarity,
  blendVectors,
  computeConfidenceAlpha,
  centroid
} from './vectors.js'
export type {
  StorageLike,
  SessionEventType,
  SessionEvent,
  SessionPayload,
  SessionTrackMeta,
  SessionTrackerOptions,
  SessionSignalSummary,
  FeedRPCClient,
  HydrateUserSignalsOptions,
  FollowingEntry,
  HydratedAccountSummary,
  HydratedInteraction,
  WeightedTarget,
  UserSignals,
  FeedPostVote,
  FeedPostStats,
  FeedPostMetadata,
  FeedPost,
  ScoreBreakdown,
  RankedFeedPost,
  RerankTrendingOptions,
  ColdStartFeedOptions,
  VectorInput
} from './types.js'
