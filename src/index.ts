import { Transaction, TransactionOptions } from './Transaction.js'
import type { Operation, OperationName, OperationPayloadMap } from './types.js'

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
export * as utils from './helpers/utils.js'
export * as authority from './helpers/authority.js'
export * as rc from './helpers/rc.js'

/**
 * Ergonomic helper to construct a new Transaction with typed operations.
 */
export function createTransaction<O extends OperationName>(
  operations?: [O, OperationPayloadMap[O]][] | Operation[],
  options?: TransactionOptions
): Transaction {
  const tx = new Transaction(options)
  if (operations && operations.length > 0) {
    tx.transaction = {
      expiration: new Date(Date.now() + (options?.expiration ?? 60_000)).toISOString().slice(0, -5),
      extensions: [],
      operations: operations as Operation[],
      ref_block_num: 0,
      ref_block_prefix: 0,
      signatures: []
    }
  }
  return tx
}

// Export all blockchain types
export * from './types.js'
