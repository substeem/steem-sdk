import { config } from '../config.js'
import { CallResponse } from '../types.js'
import { randomBytes } from '@noble/hashes/utils.js'
import { SteemRPCError, SteemTimeoutError } from '../errors.js'
import { defaultNodeHealthTracker, NodeHealthTracker } from './nodeHealth.js'

let restIndex = 0
let callIdCounter = 1

export class RPCError extends SteemRPCError {
  public override readonly name = 'RPCError'
  public data?: any

  constructor(rpcError: {
    message: string
    code: number
    data?: any
    node?: string
    method?: string
  }) {
    super(rpcError.message, {
      code: rpcError.code,
      node: rpcError.node,
      method: rpcError.method,
      rpcData: rpcError.data
    })
    this.data = rpcError.data
  }
}

const validateNodeUrl = (url: string): string => {
  if (typeof url !== 'string' || !url.trim()) {
    throw new Error('Node URL must be a non-empty string')
  }
  const trimmed = url.trim()
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error(`Invalid node URL '${url}': protocol must be http or https`)
  }
  return trimmed
}

const post = async (
  url: string,
  body: unknown,
  timeout: number,
  method?: string
): Promise<unknown> => {
  const targetUrl = validateNodeUrl(url)
  try {
    const res = await fetch(targetUrl, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeout)
    })
    if (!res.ok) {
      const contentType = res.headers?.get?.('content-type') || ''
      if (contentType.includes('application/json')) {
        try {
          const json = await res.json()
          if (json && typeof json === 'object' && ('error' in json || Array.isArray(json))) {
            return json
          }
        } catch {
          // fall through to HTTP error
        }
      }
      throw new Error(
        `HTTP ${res.status}${res.statusText ? ' ' + res.statusText : ''} from ${targetUrl}`
      )
    }
    return await res.json()
  } catch (err: any) {
    if (err?.name === 'TimeoutError' || err?.message?.toLowerCase().includes('timeout')) {
      throw new SteemTimeoutError(`Request to ${targetUrl} timed out after ${timeout}ms`, {
        node: targetUrl,
        method,
        timeoutMs: timeout,
        cause: err
      })
    }
    throw err
  }
}

/** Returns the result of a JSON-RPC response, or throws its error */
const readResult = (
  response: CallResponse | undefined,
  id: number,
  node?: string,
  method?: string
) => {
  if (!response || response.id !== id || response.jsonrpc !== '2.0') {
    throw new Error('JSONRPC id mismatch')
  }
  if ('result' in response) {
    return response.result
  }
  if ('error' in response) {
    const e = response.error
    if (
      'message' in e &&
      'code' in e &&
      !e.message.toLowerCase().includes('Unable to send request to endpoint'.toLowerCase())
    ) {
      throw new RPCError({ message: e.message, code: e.code, data: e.data, node, method })
    }
    throw response.error
  }
  // No result and no error?
  throw response
}

/** shoudRetry is false by default - i.e. no retry
 * on true, retry one more time
 */
const jsonRPCCall = async (
  url: string,
  method: string,
  params: any,
  timeout = config.timeout,
  shouldRetry = false
) => {
  const id = ++callIdCounter
  try {
    const response = await post(url, { jsonrpc: '2.0', method, params, id }, timeout, method)
    return readResult(response as CallResponse, id, url, method)
  } catch (e) {
    if (e instanceof RPCError) {
      throw e
    }
    if (shouldRetry) {
      return jsonRPCCall(url, method, params, timeout, false)
    }
    throw e
  }
}

/** Calls `method` once per entry of `paramsList` in one HTTP request; results keep that order */
const jsonRPCBatch = async (
  url: string,
  method: string,
  paramsList: unknown[],
  timeout: number
) => {
  const body = paramsList.map((params, id) => ({ jsonrpc: '2.0', method, params, id }))
  const responses = await post(url, body, timeout, method)
  if (!Array.isArray(responses)) {
    throw new Error('JSONRPC batch request not supported')
  }
  return body.map(({ id }) =>
    readResult(
      responses.find((r) => r?.id === id),
      id,
      url,
      method
    )
  )
}

const RETRYABLE_RPC_CODES = new Set([-32603, -32001])

const isRetryableRPCError = (e: RPCError): boolean => {
  if (e.method?.includes('broadcast_transaction')) return false
  if (e.code !== undefined && RETRYABLE_RPC_CODES.has(e.code)) return true
  const msg = e.message.toLowerCase()
  return (
    msg.includes('internal error') ||
    msg.includes('upstream') ||
    msg.includes('timeout') ||
    msg.includes('temporarily unavailable')
  )
}

/** Sends `request` to the current node, prioritizing healthy nodes and moving to the next node on failure */
const withRPCFailover = async <T>(
  request: (node: string) => Promise<T>,
  retry: number,
  nodes: string[] = config.nodes,
  healthTracker: NodeHealthTracker = defaultNodeHealthTracker
) => {
  const nodePool = nodes || config.nodes
  if (!Array.isArray(nodePool) || nodePool.length === 0) {
    throw new Error('config.nodes must be a non-empty array of node URLs')
  }

  const prioritized = healthTracker.getPrioritizedNodes(nodePool)
  let lastError: any

  for (let tries = 0; tries <= retry; tries++) {
    const node = prioritized[tries % prioritized.length]
    const startTime = performance.now()
    try {
      const result = await request(node)
      healthTracker.recordSuccess(node, performance.now() - startTime)
      return result
    } catch (e) {
      const isTimeout = e instanceof SteemTimeoutError || (e as any)?.name === 'TimeoutError'
      healthTracker.recordFailure(node, isTimeout)
      lastError = e

      // Deterministic RPC/consensus errors & broadcasts abort immediately;
      // node-level transient errors (-32603, -32001, upstream/timeout) fail over to the next peer.
      if ((e instanceof RPCError && !isRetryableRPCError(e)) || tries >= retry) {
        throw e
      }
    }
  }
  throw lastError ?? new Error(`All ${nodePool.length} nodes failed after ${retry} retries`)
}

/**
 * Makes API calls to Steem blockchain nodes with automatic retry and failover support.
 * Automatically switches between multiple nodes.
 *
 * The method supports JSON-RPC 2.0 protocol used by Steem API nodes.
 * If the current node fails, it will automatically try the next node in the list.
 *
 * @param method - The API method name (e.g., 'condenser_api.get_accounts')
 * @param params - Parameters for the API method as array or object
 * @param timeout - Request timeout in milliseconds (default: config.timeout)
 * @param retry - Number of retry attempts before throwing an error (default: config.retry)
 * @param nodes - Optional custom node URLs (default: config.nodes)
 * @returns Promise resolving to the API response
 * @throws Error if all retry attempts fail or on RPCError
 *
 * @example
 * ```typescript
 * import { callRPC } from '@substeem/steem-sdk'
 *
 * // Get account information
 * const accounts = await callRPC('condenser_api.get_accounts', [['alice']])
 *
 * // Custom timeout and retry settings
 * const data = await callRPC('condenser_api.get_content', ['alice', 'test-post'], 10_000, 8)
 * ```
 */
export const callRPC = async <T = any>(
  method: string,
  params: any[] | object = [],
  timeout = config.timeout,
  retry = config.retry,
  nodes = config.nodes,
  healthTracker?: NodeHealthTracker
): Promise<T> => {
  return withRPCFailover(
    (node) => jsonRPCCall(node, method, params, timeout),
    retry,
    nodes,
    healthTracker
  )
}

/**
 * Backwards-compatible alias for callRPC
 */
export const call = callRPC

/**
 * Like `callRPC`, but calls `method` once per entry of `paramsList` in a single JSON-RPC batch request.
 * Results keep the order of `paramsList`. Throws `RPCError` if any call in the batch fails.
 *
 * @example
 * ```typescript
 * import { callRPCBatch } from '@substeem/steem-sdk'
 *
 * const [first, second] = await callRPCBatch('condenser_api.get_block', [[1], [2]])
 * ```
 */
export const callRPCBatch = async <T = any>(
  method: string,
  paramsList: unknown[],
  timeout = config.timeout,
  retry = config.retry,
  nodes = config.nodes,
  healthTracker?: NodeHealthTracker
): Promise<T[]> => {
  return withRPCFailover(
    (node) => jsonRPCBatch(node, method, paramsList, timeout),
    retry,
    nodes,
    healthTracker
  )
}

/**
 * Generic REST API caller with automatic retry, URL validation, and failover support.
 *
 * @param endpoint - Endpoint path (e.g., '/api/v1/resource') or full URL
 * @param params - Optional parameters for path substitution ({key}) and query parameters
 * @param timeout - Request timeout in milliseconds (default: config.timeout)
 * @param retry - Number of retry attempts before throwing an error (default: config.retry)
 */
export async function callREST<T = any>(
  endpoint: string,
  params?: Record<string, unknown>,
  timeout = config.timeout,
  retry = config.retry
): Promise<T> {
  const isFullUrl = endpoint.startsWith('http://') || endpoint.startsWith('https://')
  if (!isFullUrl && (!Array.isArray(config.restNodes) || config.restNodes.length === 0)) {
    throw new Error('config.restNodes must be a non-empty array of node URLs')
  }
  let path = endpoint
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params || {})) {
    if (path.includes(`{${key}}`)) {
      path = path.replace(`{${key}}`, encodeURIComponent(String(value)))
    } else if (Array.isArray(value)) {
      value.forEach((v) => query.append(key, String(v)))
    } else if (value !== undefined && value !== null) {
      query.set(key, String(value))
    }
  }
  const search = query.size ? `?${query}` : ''
  for (let tries = 0; ; tries++) {
    let url: string
    if (isFullUrl) {
      url = validateNodeUrl(path) + search
    } else {
      if (restIndex >= config.restNodes.length) {
        restIndex = 0
      }
      const base = validateNodeUrl(config.restNodes[restIndex]).replace(/\/+$/, '')
      url = `${base}${path.startsWith('/') ? '' : '/'}${path}${search}`
    }
    let status = 0
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeout) })
      status = response.status
      if (!response.ok) {
        if (status === 404) {
          throw new Error(`HTTP 404 - Not Found: ${url}`)
        }
        if (status === 429 || status >= 500) {
          throw new Error(`HTTP ${status} from ${url}`)
        }
        throw new Error(`HTTP ${status} - Client Error: ${url}`)
      }
      return (await response.json()) as T
    } catch (e: any) {
      const wrapped =
        e?.name === 'TimeoutError' || e?.message?.toLowerCase().includes('timeout')
          ? new SteemTimeoutError(`REST request to ${url} timed out after ${timeout}ms`, {
              node: url,
              method: endpoint,
              timeoutMs: timeout,
              cause: e
            })
          : e
      if ((status >= 400 && status < 500 && status !== 429) || tries >= retry) {
        throw wrapped
      }
      if (!isFullUrl) {
        changeRESTNode()
      }
    }
  }
}

/**
 * Make a JSONRPC call with quorum. The method will cross-check the result
 * with `quorum` number of nodes before returning the result.
 * @param method - The API method name (e.g., 'condenser_api.get_accounts')
 * @param params - Parameters for the API method as array or object
 * @param quorum - Default: 2 (recommended)
 */
export const callWithQuorum = async <T = any>(
  method: string,
  params: any[] | object = [],
  quorum = 2,
  nodes = config.nodes,
  timeout = config.timeout,
  healthTracker: NodeHealthTracker = defaultNodeHealthTracker
): Promise<T> => {
  const nodePool = nodes || config.nodes
  if (!Array.isArray(nodePool) || nodePool.length === 0) {
    throw new Error('config.nodes must be a non-empty array')
  }
  if (quorum > nodePool.length) {
    throw new Error('quorum > nodePool.length')
  }
  // Uniform Fisher-Yates shuffle using cryptographically secure random values
  const shuffleNodes = (arr: string[]): string[] => {
    const result = [...arr]
    const entropy = randomBytes(result.length)
    for (let i = result.length - 1; i > 0; i--) {
      const j = entropy[i] % (i + 1)
      const temp = result[i]
      result[i] = result[j]
      result[j] = temp
    }
    return result
  }
  let allNodes = shuffleNodes(nodePool)
  let currentBatchSize = Math.min(quorum, allNodes.length)
  let allResults: any[] = []
  let lastRpcError: RPCError | undefined
  while (currentBatchSize > 0 && allNodes.length > 0) {
    // Take next batch of nodes
    const batchNodes = allNodes.splice(0, currentBatchSize)
    const promises: Promise<any>[] = []
    const batchResults: any[] = []
    // Launch batch calls in parallel
    for (let i = 0; i < batchNodes.length; i++) {
      const node = batchNodes[i]
      const startTime = performance.now()
      promises.push(
        jsonRPCCall(node, method, params, timeout, true)
          .then((data) => {
            healthTracker.recordSuccess(node, performance.now() - startTime)
            batchResults.push(data)
          })
          .catch((err) => {
            const isTimeout = err instanceof SteemTimeoutError || err?.name === 'TimeoutError'
            healthTracker.recordFailure(node, isTimeout)
            if (err instanceof RPCError) {
              lastRpcError = err
            }
          })
      )
    }
    await Promise.all(promises)
    allResults.push(...batchResults)
    // Check for consensus in successful results
    const consensusResult = findConsensus(allResults, quorum)
    if (consensusResult !== undefined) {
      return consensusResult
    }
    // Prepare next batch
    currentBatchSize = Math.min(quorum, allNodes.length)
    if (currentBatchSize === 0) {
      if (lastRpcError && allResults.length === 0) {
        throw lastRpcError
      }
      throw new Error('No more nodes available.')
    }
  }
  if (lastRpcError && allResults.length === 0) {
    throw lastRpcError
  }
  throw new Error("Couldn't reach quorum.")
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalStringify).join(',') + ']'
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalStringify(obj[k])).join(',') + '}'
}

function findConsensus(results: any[], quorum: number) {
  const resultGroups = new Map<string, any[]>()
  for (const result of results) {
    const key = canonicalStringify(result)
    if (!resultGroups.has(key)) {
      resultGroups.set(key, [])
    }
    resultGroups.get(key)!.push(result)
  }
  const consensusGroup = Array.from(resultGroups.values()).find((group) => group.length >= quorum)
  return consensusGroup ? consensusGroup[0] : undefined
}

const changeRESTNode = (newNodeIndex = restIndex + 1) => {
  if (newNodeIndex > config.restNodes.length - 1) {
    newNodeIndex = 0
  }
  restIndex = newNodeIndex
}
