import { sha256 } from '@noble/hashes/sha2.js'
import { Asset } from './Asset.js'
import { PrivateKey } from './PrivateKey.js'
import { commentOptions, createPermlink, validateUsername } from './utils.js'
import { parsePostMetadata, normalizeTag, type ParsedPostMetadata } from './metadata.js'
import { SteemValidationError } from '../errors.js'
import type {
  ClaimRewardBalanceOperation,
  CommentOperation,
  CommentOptionsOperation,
  DelegateVestingSharesOperation,
  Operation,
  TransferOperation,
  TransferToVestingOperation,
  VoteOperation,
  WithdrawVestingOperation
} from '../types.js'

export { parsePostMetadata, type ParsedPostMetadata }

export interface PostBuilderOptions {
  permlink?: string
  community?: string
  app?: string
  image?: string[]
  beneficiaries?: Array<{ account: string; weight: number }>
  maxAcceptedPayout?: string | Asset
  percentSteemDollars?: number
}

export interface ReplyBuilderOptions {
  permlink?: string
  app?: string
}

function assertUser(name: string, field: string): void {
  const err = validateUsername(name)
  if (err) {
    throw new SteemValidationError(`Invalid ${field}: ${err}`, { field, value: name, reason: err })
  }
}

/**
 * Builds a `vote` operation. Weight percent in `[-100, 100]` maps to Steem int16 `[-10000, 10000]`.
 */
export function vote(
  voter: string,
  author: string,
  permlink: string,
  weightPercent = 100
): ['vote', VoteOperation] {
  assertUser(voter, 'voter')
  assertUser(author, 'author')
  if (!Number.isFinite(weightPercent)) {
    throw new SteemValidationError('Vote weightPercent must be a finite number', {
      field: 'weightPercent',
      value: weightPercent,
      reason: 'invalid_weight'
    })
  }
  const weight = Math.round(Math.max(-100, Math.min(100, weightPercent)) * 100)
  return ['vote', { voter, author, permlink, weight }]
}

/**
 * Builds a root `comment` operation plus an optional `comment_options` operation
 * (with consensus-sorted beneficiaries if provided).
 */
export function post(
  author: string,
  title: string,
  body: string,
  tags: string[],
  options: PostBuilderOptions = {}
): Array<['comment', CommentOperation] | ['comment_options', CommentOptionsOperation]> {
  assertUser(author, 'author')
  const cleanTags = Array.from(
    new Set(
      tags
        .filter((t): t is string => typeof t === 'string')
        .map(normalizeTag)
        .filter(Boolean)
    )
  )
  const parentPermlink = options.community?.trim() || cleanTags[0] || 'steem'
  const permlink = options.permlink?.trim() || createPermlink(title)

  const metadata: Record<string, any> = {
    tags: cleanTags,
    app: options.app ?? 'substeem/1.0',
    format: 'markdown',
    ...(options.image?.length ? { image: options.image } : {})
  }

  const ops: Array<['comment', CommentOperation] | ['comment_options', CommentOptionsOperation]> = [
    [
      'comment',
      {
        parent_author: '',
        parent_permlink: parentPermlink,
        author,
        permlink,
        title,
        body,
        json_metadata: JSON.stringify(metadata)
      }
    ]
  ]

  if (
    options.beneficiaries?.length ||
    options.maxAcceptedPayout !== undefined ||
    options.percentSteemDollars !== undefined
  ) {
    ops.push(
      commentOptions(author, permlink, {
        beneficiaries: options.beneficiaries,
        max_accepted_payout: options.maxAcceptedPayout,
        percent_steem_dollars: options.percentSteemDollars
      })
    )
  }

  return ops
}

/**
 * Builds a reply `comment` operation targeting `parentAuthor/parentPermlink`.
 */
export function reply(
  author: string,
  parentAuthor: string,
  parentPermlink: string,
  body: string,
  options: ReplyBuilderOptions = {}
): ['comment', CommentOperation] {
  assertUser(author, 'author')
  assertUser(parentAuthor, 'parentAuthor')
  const permlink =
    options.permlink?.trim() || createPermlink(`re-${parentAuthor}-${parentPermlink}`).slice(0, 255)
  return [
    'comment',
    {
      parent_author: parentAuthor,
      parent_permlink: parentPermlink,
      author,
      permlink,
      title: '',
      body,
      json_metadata: JSON.stringify({ app: options.app ?? 'substeem/1.0', format: 'markdown' })
    }
  ]
}

/**
 * Builds a liquid `transfer` operation (`STEEM` or `SBD`).
 */
export function transfer(
  from: string,
  to: string,
  amount: string | number | Asset,
  memo = ''
): ['transfer', TransferOperation] {
  assertUser(from, 'from')
  assertUser(to, 'to')
  const asset = Asset.from(amount)
  if (asset.symbol === 'VESTS') {
    throw new SteemValidationError('transfer only accepts liquid assets (STEEM, SBD, TESTS, TBD)', {
      field: 'amount',
      value: asset.toString(),
      reason: 'invalid_transfer_symbol'
    })
  }
  return ['transfer', { from, to, amount: asset.toString(), memo }]
}

/**
 * Builds a `transfer_to_vesting` (power up) operation.
 */
export function powerUp(
  from: string,
  to: string,
  amount: string | number | Asset
): ['transfer_to_vesting', TransferToVestingOperation] {
  assertUser(from, 'from')
  assertUser(to, 'to')
  return ['transfer_to_vesting', { from, to, amount: Asset.from(amount, 'STEEM').toString() }]
}

/**
 * Builds a `withdraw_vesting` (power down) operation.
 */
export function powerDown(
  account: string,
  vestingShares: string | number | Asset
): ['withdraw_vesting', WithdrawVestingOperation] {
  assertUser(account, 'account')
  return [
    'withdraw_vesting',
    { account, vesting_shares: Asset.from(vestingShares, 'VESTS').toString() }
  ]
}

/**
 * Builds a `delegate_vesting_shares` operation.
 */
export function delegate(
  delegator: string,
  delegatee: string,
  vestingShares: string | number | Asset
): ['delegate_vesting_shares', DelegateVestingSharesOperation] {
  assertUser(delegator, 'delegator')
  assertUser(delegatee, 'delegatee')
  return [
    'delegate_vesting_shares',
    { delegator, delegatee, vesting_shares: Asset.from(vestingShares, 'VESTS').toString() }
  ]
}

/**
 * Builds a `claim_reward_balance` operation.
 */
export function claimRewards(
  account: string,
  rewardSteem: string | number | Asset,
  rewardSbd: string | number | Asset,
  rewardVests: string | number | Asset
): ['claim_reward_balance', ClaimRewardBalanceOperation] {
  assertUser(account, 'account')
  return [
    'claim_reward_balance',
    {
      account,
      reward_steem: Asset.from(rewardSteem, 'STEEM').toString(),
      reward_sbd: Asset.from(rewardSbd, 'SBD').toString(),
      reward_vests: Asset.from(rewardVests, 'VESTS').toString()
    }
  ]
}

/**
 * Signs and uploads an image to a Steem image host (default `https://steemitimages.com`)
 * using the standard `ImageSigningChallenge` prefix + SHA-256 signature.
 */
export async function uploadImage(
  username: string,
  imageBytes: Uint8Array,
  filename: string,
  postingKeyOrSigner: string | PrivateKey | ((challengeHash: Uint8Array) => Promise<string>),
  imageHost = 'https://steemitimages.com'
): Promise<{ url: string }> {
  assertUser(username, 'username')
  if (!(imageBytes instanceof Uint8Array) || imageBytes.length === 0) {
    throw new SteemValidationError('imageBytes must be a non-empty Uint8Array', {
      field: 'imageBytes',
      reason: 'empty_image'
    })
  }

  const prefix = new TextEncoder().encode('ImageSigningChallenge')
  const combined = new Uint8Array(prefix.length + imageBytes.length)
  combined.set(prefix, 0)
  combined.set(imageBytes, prefix.length)
  const hash = sha256(combined)

  let signature: string
  if (typeof postingKeyOrSigner === 'function') {
    signature = await postingKeyOrSigner(hash)
  } else {
    const key =
      typeof postingKeyOrSigner === 'string'
        ? PrivateKey.fromString(postingKeyOrSigner)
        : postingKeyOrSigner
    signature = key.sign(hash).customToString()
  }

  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(imageBytes)]), filename)

  const res = await fetch(`${imageHost.replace(/\/+$/, '')}/${username}/${signature}`, {
    method: 'POST',
    body: form
  })
  if (!res.ok) {
    throw new Error(`Image upload failed: HTTP ${res.status}`)
  }
  return (await res.json()) as { url: string }
}

export const ops: {
  vote: typeof vote
  post: typeof post
  reply: typeof reply
  transfer: typeof transfer
  powerUp: typeof powerUp
  powerDown: typeof powerDown
  delegate: typeof delegate
  claimRewards: typeof claimRewards
  parsePostMetadata: typeof parsePostMetadata
  uploadImage: typeof uploadImage
} = {
  vote,
  post,
  reply,
  transfer,
  powerUp,
  powerDown,
  delegate,
  claimRewards,
  parsePostMetadata,
  uploadImage
}

export type { Operation }
