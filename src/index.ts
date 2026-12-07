import { Transaction, TransactionOptions } from './Transaction.js'

export { Transaction, chainTime, type TransactionOptions } from './Transaction.js'
export {
  SteemError,
  SteemRPCError,
  SteemTimeoutError,
  SteemValidationError,
  SteemConsensusError
} from './errors.js'
export { PrivateKey, isCanonical, type KeyRole } from './helpers/PrivateKey.js'
export { PublicKey, decodePublic } from './helpers/PublicKey.js'
export { Signature } from './helpers/Signature.js'
export { Memo, memo } from './helpers/memo.js'
export { aes } from './helpers/aes.js'
export { base58 } from './helpers/base58.js'
export { HexBuffer } from './helpers/HexBuffer.js'
export { Asset } from './helpers/Asset.js'
export {
  chainMath,
  parseAsset,
  vestsToSP,
  spToVests,
  getVotingMana,
  maxVotingMana,
  getVoteRShares,
  getVoteValue,
  formatReputation
} from './helpers/chainMath.js'
export {
  calculateRCMana,
  getRCMana,
  findRCAccounts,
  getAccountCreationCostRC,
  getRCParams,
  getRCPool,
  STEEM_RC_REGEN_TIME,
  type RCAccount,
  type RCManabar,
  type RCManaResult
} from './helpers/rc.js'
export * from './rc/index.js'
export { call, callRPC, callRPCBatch, callREST, callWithQuorum, RPCError } from './helpers/call.js'
export {
  Client,
  DatabaseAPI,
  BroadcastAPI,
  RCAPI,
  ClientMemoAPI,
  ClientUtilsAPI,
  ClientAuthorityAPI,
  ClientFeedsAPI,
  type ClientOptions,
  type ClientConfig
} from './Client.js'
export {
  NodeHealthTracker,
  defaultNodeHealthTracker,
  type NodeStats,
  type NodeHealthOptions
} from './helpers/nodeHealth.js'
export {
  streamBlocks,
  streamBlockNumbers,
  streamOperations,
  type StreamOptions,
  type StreamOperationsOptions
} from './helpers/stream.js'
export { config } from './config.js'
export { Serializer } from './helpers/serializer.js'
export {
  BridgeAPI,
  type BridgeSort,
  type AccountPostSort,
  type RankedPostsParams,
  type AccountPostsParams,
  type ListCommunitiesParams
} from './helpers/bridge.js'
export {
  ops,
  parsePostMetadata,
  uploadImage,
  type ParsedPostMetadata,
  type PostBuilderOptions,
  type ReplyBuilderOptions
} from './helpers/ops.js'
export {
  SessionTracker,
  summarizeSessionPayload,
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
  type StorageLike,
  type SessionEventType,
  type SessionEvent,
  type SessionPayload,
  type SessionTrackMeta,
  type SessionTrackerOptions,
  type SessionSignalSummary,
  type FeedRPCClient,
  type HydrateUserSignalsOptions,
  type FollowingEntry,
  type HydratedAccountSummary,
  type HydratedInteraction,
  type WeightedTarget,
  type UserSignals,
  type FeedPostVote,
  type FeedPostStats,
  type FeedPostMetadata,
  type FeedPost,
  type ScoreBreakdown,
  type RankedFeedPost,
  type RerankTrendingOptions,
  type ColdStartFeedOptions,
  type VectorInput
} from './feeds/index.js'
export * as utils from './helpers/utils.js'
export * as authority from './helpers/authority.js'
export * as rc from './helpers/rc.js'

/**
 * Ergonomic helper to construct a new Transaction.
 * Populate chain headers and operations via `await tx.create(operations)` or `await tx.addOperation(...)`.
 */
export function createTransaction(options?: TransactionOptions): Transaction {
  return new Transaction(options)
}

// Export all blockchain types
export * from './types.js'
