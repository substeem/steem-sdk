import { callRPC } from './call.js'
import type { NodeHealthTracker } from './nodeHealth.js'

/** Long enough to share data between back-to-back calls, short next to Steem's 3s block time */
const CACHE_MS = 2000

const cache = new Map<string, { time: number; result: Promise<unknown> }>()

/**
 * `callRPC` with a short cache. Concurrent callers share one request; failures are not cached.
 */
export const cachedRPC = <T = any>(
  method: string,
  params: unknown[] | object = [],
  timeout?: number,
  retry?: number,
  nodes?: string[],
  healthTracker?: NodeHealthTracker
): Promise<T> => {
  const key = method + JSON.stringify(params) + (nodes ? ':' + nodes.join(',') : '')
  const now = Date.now()
  const hit = cache.get(key)
  if (hit && now - hit.time <= CACHE_MS) {
    return hit.result as Promise<T>
  }
  // Drop expired entries so lookups of many accounts do not pile up
  for (const [k, entry] of cache) {
    if (now - entry.time > CACHE_MS) cache.delete(k)
  }
  const result = callRPC<T>(method, params, timeout, retry, nodes, healthTracker)
  const entry = { time: now, result }
  cache.set(key, entry)
  result.catch(() => {
    if (cache.get(key) === entry) {
      cache.delete(key)
    }
  })
  return result
}
