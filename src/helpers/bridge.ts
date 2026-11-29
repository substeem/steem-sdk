import { callRPC } from './call.js'
import type { Client } from '../Client.js'
import type { FeedPost } from '../feeds/types.js'

export type BridgeSort =
  'trending' | 'hot' | 'created' | 'promoted' | 'payout' | 'payout_comments' | 'muted'

export type AccountPostSort = 'blog' | 'feed' | 'posts' | 'replies' | 'comments' | 'payout'

export interface RankedPostsParams {
  sort: BridgeSort
  tag?: string
  observer?: string
  limit?: number
  start_author?: string
  start_permlink?: string
}

export interface AccountPostsParams {
  account: string
  sort: AccountPostSort
  observer?: string
  limit?: number
  start_author?: string
  start_permlink?: string
}

export interface ListCommunitiesParams {
  last?: string
  limit?: number
  query?: string | null
  sort?: 'rank' | 'new' | 'subs'
  observer?: string
}

/**
 * Typed Hivemind (`bridge.*`) RPC wrapper attached to `client.bridge`.
 * Uses the parent `Client`'s node pool, timeout, retry, and `NodeHealthTracker`.
 */
export class BridgeAPI {
  constructor(private client: Client) {}

  private call<T = any>(method: string, params: Record<string, any> | any[]): Promise<T> {
    return callRPC<T>(
      `bridge.${method}`,
      params,
      this.client.timeout,
      this.client.retry,
      this.client.nodes,
      this.client.nodeHealth
    )
  }

  getRankedPosts<T = FeedPost>(params: RankedPostsParams): Promise<T[]> {
    return this.call<T[]>('get_ranked_posts', {
      sort: params.sort,
      tag: params.tag ?? '',
      observer: params.observer ?? '',
      limit: params.limit ?? 20,
      ...(params.start_author ? { start_author: params.start_author } : {}),
      ...(params.start_permlink ? { start_permlink: params.start_permlink } : {})
    })
  }

  getAccountPosts<T = FeedPost>(params: AccountPostsParams): Promise<T[]> {
    return this.call<T[]>('get_account_posts', {
      account: params.account,
      sort: params.sort,
      observer: params.observer ?? '',
      limit: params.limit ?? 20,
      ...(params.start_author ? { start_author: params.start_author } : {}),
      ...(params.start_permlink ? { start_permlink: params.start_permlink } : {})
    })
  }

  getPost<T = FeedPost>(author: string, permlink: string, observer = ''): Promise<T> {
    return this.call<T>('get_post', { author, permlink, observer })
  }

  /**
   * Returns a post and its full nested discussion thread keyed by `author/permlink`.
   * Note: Steem's `bridge.get_discussion` rejects `observer` with `-32602 Invalid parameters`.
   */
  getDiscussion<T = Record<string, FeedPost>>(author: string, permlink: string): Promise<T> {
    return this.call<T>('get_discussion', { author, permlink })
  }

  getCommunity<T = any>(name: string, observer = ''): Promise<T> {
    return this.call<T>('get_community', { name, observer })
  }

  listCommunities<T = any>(params: ListCommunitiesParams = {}): Promise<T[]> {
    return this.call<T[]>('list_communities', {
      last: params.last ?? '',
      limit: params.limit ?? 20,
      query: params.query ?? null,
      sort: params.sort ?? 'rank',
      observer: params.observer ?? ''
    })
  }

  listAllSubscriptions(account: string): Promise<[string, string, string, string][]> {
    return this.call<[string, string, string, string][]>('list_all_subscriptions', { account })
  }

  accountNotifications<T = any>(account: string, limit = 50, lastId?: number): Promise<T[]> {
    return this.call<T[]>('account_notifications', {
      account,
      limit,
      ...(lastId !== undefined ? { last_id: lastId } : {})
    })
  }

  unreadNotifications(account: string): Promise<{ lastread: string; unread: number }> {
    return this.call<{ lastread: string; unread: number }>('unread_notifications', { account })
  }
}
