import { AppliedOperation, Block, AnyOperation } from '../types.js'
import { callRPC, callRPCBatch } from './call.js'
import type { NodeHealthTracker } from './nodeHealth.js'

/** Blocks fetched per request while catching up */
const BATCH_SIZE = 20
/** Wait between polls once caught up; Steem makes a block every 3s */
const POLL_INTERVAL = 1000

export interface StreamOptions {
  /** First block to stream. Default: the last irreversible block */
  from?: number
  /** Last block to stream; the stream ends after it. Default: never ends */
  to?: number
  /** Optional custom node URLs for RPC requests during streaming */
  nodes?: string[]
  /** Request timeout in milliseconds */
  timeout?: number
  /** Number of RPC retries per batch */
  retry?: number
  /** Optional NodeHealthTracker for circuit-breaking */
  nodeHealth?: NodeHealthTracker
  /** AbortSignal for graceful cancellation/shutdown */
  signal?: AbortSignal
  /** Checkpoint callback invoked after each block number is processed */
  onBlockProcessed?: (blockNum: number) => void | Promise<void>
  /** Initial retry backoff interval in milliseconds on network errors (default: 1000) */
  retryInterval?: number
  /** Maximum retry backoff interval in milliseconds on network errors (default: 15000) */
  maxRetryInterval?: number
}

export interface StreamOperationsOptions extends StreamOptions {
  /** As in `get_ops_in_block`: true streams only virtual operations, false streams all. Default: false */
  only_virtual?: boolean
  /** Filter by operation types, e.g. 'transfer' or ['transfer', 'vote'] */
  filter?: string | string[]
}

const abortableSleep = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    let timer: any
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const isFatalConfigError = (err: unknown): boolean => {
  const msg = err instanceof Error ? err.message : ''
  return (
    msg.includes('must be a non-empty array') ||
    msg.includes('Invalid node URL') ||
    msg.includes('Node URL must be a non-empty string')
  )
}

/**
 * Yields `[blockNum, data]` for each irreversible block in order, with no gaps or duplicates.
 * `fetchBatch` returns null for blocks the node does not have yet; those are fetched again.
 */
async function* followChain<T>(
  options: StreamOptions,
  fetchBatch: (nums: number[]) => Promise<(T | null)[]>
): AsyncGenerator<[number, T]> {
  const {
    from,
    to = Infinity,
    nodes,
    timeout,
    retry,
    nodeHealth,
    signal,
    onBlockProcessed,
    retryInterval = 1000,
    maxRetryInterval = 15000
  } = options

  const getBackoff = (attempt: number) => {
    const exp = Math.min(maxRetryInterval, retryInterval * Math.pow(1.5, attempt))
    const jitter = Math.random() * (retryInterval * 0.4)
    return Math.floor(exp + jitter)
  }

  let errorAttempts = 0
  const fetchLib = async (): Promise<number> => {
    while (!signal?.aborted) {
      try {
        const res = await callRPC<{ last_irreversible_block_num: number }>(
          'condenser_api.get_dynamic_global_properties',
          [],
          timeout,
          retry,
          nodes,
          nodeHealth
        )
        errorAttempts = 0
        return res.last_irreversible_block_num
      } catch (err) {
        if (isFatalConfigError(err)) throw err
        errorAttempts++
        const waitMs = getBackoff(errorAttempts)
        await abortableSleep(waitMs, signal)
      }
    }
    return 0
  }

  let lib = await fetchLib()
  if (signal?.aborted) return

  let next = from ?? lib
  if (!Number.isInteger(next) || next < 1) {
    throw new Error('from must be a block number >= 1')
  }
  let retryCount = 0
  let lastRetriedBlock = -1

  while (next <= to && !signal?.aborted) {
    if (next > lib) {
      await abortableSleep(POLL_INTERVAL, signal)
      if (signal?.aborted) return
      lib = await fetchLib()
      continue
    }

    const count = Math.min(Math.min(lib, to) - next + 1, BATCH_SIZE)
    let results: (T | null)[]
    try {
      results = await fetchBatch(Array.from({ length: count }, (_, i) => next + i))
      errorAttempts = 0
    } catch (err) {
      if (isFatalConfigError(err)) throw err
      errorAttempts++
      await abortableSleep(getBackoff(errorAttempts), signal)
      continue
    }

    for (const result of results) {
      if (signal?.aborted) return
      if (result === null || result === undefined) {
        if (lastRetriedBlock === next) {
          retryCount++
          if (retryCount > 10) {
            // After 10 consecutive retries on the same block, probe single get_block with valid [next] params
            try {
              const check = await callRPC<Block | null>(
                'condenser_api.get_block',
                [next],
                timeout,
                retry,
                nodes,
                nodeHealth
              )
              if (check) {
                retryCount = 0
              }
            } catch {
              // continue backing off and retrying without skipping block
            }
          }
        } else {
          lastRetriedBlock = next
          retryCount = 1
        }
        await abortableSleep(POLL_INTERVAL, signal)
        break
      }

      retryCount = 0
      const currentBlock = next++
      yield [currentBlock, result]
      if (onBlockProcessed) {
        await onBlockProcessed(currentBlock)
      }
    }
  }
}

/**
 * Streams irreversible block numbers in order, with no gaps or duplicates, without fetching the blocks.
 * Same catch-up, stop, and resume behavior as `streamBlocks`.
 *
 * @example
 * ```typescript
 * import { streamBlockNumbers } from '@substeem/steem-sdk'
 *
 * for await (const num of streamBlockNumbers()) {
 *   console.log(num)
 * }
 * ```
 */
export async function* streamBlockNumbers(options: StreamOptions = {}): AsyncGenerator<number> {
  for await (const [num] of followChain(options, async (nums) => nums)) {
    yield num
  }
}

/**
 * Streams irreversible blocks in order, with no gaps or duplicates.
 * Catches up on past blocks in batches, then follows the chain as new blocks become irreversible.
 * Steem blocks become irreversible within a few seconds, so this is close to real time.
 *
 * Stop by `break`ing out of the loop or passing an `AbortSignal`. Transient network errors
 * are automatically retried with exponential backoff and jitter; fatal configuration errors throw immediately.
 *
 * @example
 * ```typescript
 * import { streamBlocks } from '@substeem/steem-sdk'
 *
 * for await (const block of streamBlocks()) {
 *   console.log(block.block_num, block.transactions.length)
 * }
 * ```
 */
export async function* streamBlocks(options: StreamOptions = {}): AsyncGenerator<Block> {
  const blocks = followChain(options, (nums) =>
    callRPCBatch<Block | null>(
      'condenser_api.get_block',
      nums.map((num) => [num]),
      options.timeout,
      options.retry,
      options.nodes,
      options.nodeHealth
    )
  )
  for await (const [num, block] of blocks) {
    block.block_num = num
    yield block
  }
}

/**
 * Streams the operations of irreversible blocks in chain order, with no gaps or duplicates.
 * Includes virtual operations (rewards, order fills, interest, ...) like `get_ops_in_block` does.
 * Supports type-safe filtering by operation name(s).
 *
 * @example
 * ```typescript
 * import { streamOperations, type TransferOperation } from '@substeem/steem-sdk'
 *
 * // Stream all operations
 * for await (const { block, trx_id, op } of streamOperations()) {
 *   if (op[0] === 'transfer') console.log(block, trx_id, op[1].from, op[1].amount)
 * }
 *
 * // Type-safe filtered stream
 * for await (const { op } of streamOperations<['transfer', TransferOperation]>('transfer')) {
 *   console.log(op[1].to, op[1].amount)
 * }
 * ```
 */
export function streamOperations(
  options?: StreamOperationsOptions
): AsyncGenerator<AppliedOperation<AnyOperation>>

export function streamOperations<T extends AnyOperation = AnyOperation>(
  filter: string | string[],
  options?: StreamOperationsOptions
): AsyncGenerator<AppliedOperation<T>>

export async function* streamOperations<T extends AnyOperation = AnyOperation>(
  filterOrOptions?: string | string[] | StreamOperationsOptions,
  maybeOptions?: StreamOperationsOptions
): AsyncGenerator<AppliedOperation<T>> {
  let filterSet: Set<string> | undefined
  let opts: StreamOperationsOptions = {}

  if (typeof filterOrOptions === 'string') {
    filterSet = new Set([filterOrOptions])
    opts = maybeOptions ?? {}
  } else if (Array.isArray(filterOrOptions)) {
    filterSet = new Set(filterOrOptions)
    opts = maybeOptions ?? {}
  } else if (filterOrOptions && typeof filterOrOptions === 'object') {
    opts = filterOrOptions
    if (opts.filter) {
      filterSet = new Set(Array.isArray(opts.filter) ? opts.filter : [opts.filter])
    }
  }

  const { only_virtual = false, nodes, timeout, retry, nodeHealth, ...range } = opts

  const blocks = followChain({ ...range, nodes, timeout, retry, nodeHealth }, async (nums) => {
    const lists = await callRPCBatch<AppliedOperation[]>(
      'condenser_api.get_ops_in_block',
      nums.map((num) => [num, only_virtual]),
      timeout,
      retry,
      nodes,
      nodeHealth
    )
    // Return operations array; null/undefined means the node lacks the block yet
    return lists.map((ops) => (Array.isArray(ops) ? ops : null))
  })

  for await (const [, ops] of blocks) {
    for (const applied of ops) {
      if (!filterSet || filterSet.has(applied.op[0])) {
        yield applied as AppliedOperation<T>
      }
    }
  }
}
