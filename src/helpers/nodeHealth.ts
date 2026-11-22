export interface NodeStats {
  url: string
  failures: number
  consecutiveFailures: number
  successes: number
  lastFailureTime: number
  lastSuccessTime: number
  cooldownUntil: number
  latencyEMA: number
  lastLatency: number
}

export interface NodeHealthOptions {
  /**
   * Duration in milliseconds to cool down a failing node.
   * Default: 45,000 ms (45 seconds).
   */
  cooldownMs?: number
  /**
   * Consecutive failures required before putting a node into cooldown.
   * Default: 2.
   */
  maxConsecutiveFailures?: number
  /**
   * Alpha factor for Exponential Moving Average (EMA) latency tracking (0 < alpha <= 1).
   * Default: 0.3.
   */
  alpha?: number
  /**
   * Default assumed latency for newly discovered nodes in milliseconds.
   * Default: 250 ms.
   */
  defaultLatencyMs?: number
}

/**
 * Tracks rolling latency and consecutive failure rates across Steem RPC nodes,
 * automatically cooling down failing or slow nodes to prevent cascading timeouts.
 */
export class NodeHealthTracker {
  private readonly stats = new Map<string, NodeStats>()
  private readonly cooldownMs: number
  private readonly maxConsecutiveFailures: number
  private readonly alpha: number
  private readonly defaultLatencyMs: number

  constructor(options?: NodeHealthOptions) {
    this.cooldownMs = options?.cooldownMs ?? 45_000
    this.maxConsecutiveFailures = options?.maxConsecutiveFailures ?? 2
    this.alpha = options?.alpha ?? 0.3
    this.defaultLatencyMs = options?.defaultLatencyMs ?? 250
  }

  private getOrCreate(url: string): NodeStats {
    let stat = this.stats.get(url)
    if (!stat) {
      stat = {
        url,
        failures: 0,
        consecutiveFailures: 0,
        successes: 0,
        lastFailureTime: 0,
        lastSuccessTime: 0,
        cooldownUntil: 0,
        latencyEMA: this.defaultLatencyMs,
        lastLatency: this.defaultLatencyMs
      }
      this.stats.set(url, stat)
    }
    return stat
  }

  /**
   * Records a successful RPC request, resetting consecutive failures and updating rolling latency.
   */
  public recordSuccess(url: string, latencyMs: number): void {
    const stat = this.getOrCreate(url)
    stat.successes++
    stat.consecutiveFailures = 0
    stat.lastSuccessTime = Date.now()
    stat.lastLatency = latencyMs
    stat.cooldownUntil = 0
    stat.latencyEMA = this.alpha * latencyMs + (1 - this.alpha) * stat.latencyEMA
  }

  /**
   * Records a failed or timed-out RPC request, incrementing consecutive failures
   * and applying cooldown if threshold is reached.
   */
  public recordFailure(url: string, isTimeout = false): void {
    const stat = this.getOrCreate(url)
    stat.failures++
    stat.consecutiveFailures++
    stat.lastFailureTime = Date.now()

    // Penalize latency on failure/timeout
    const penaltyMs = isTimeout ? 5000 : 2000
    stat.latencyEMA = Math.max(stat.latencyEMA, penaltyMs)

    if (stat.consecutiveFailures >= this.maxConsecutiveFailures) {
      stat.cooldownUntil = Date.now() + this.cooldownMs
    }
  }

  /**
   * Checks whether a node is currently available and not cooled down.
   */
  public isAvailable(url: string): boolean {
    const stat = this.stats.get(url)
    if (!stat) return true
    return Date.now() >= stat.cooldownUntil
  }

  /**
   * Prioritizes an array of nodes by health and rolling latency.
   * Healthy nodes come first, sorted by lowest latency.
   * If all nodes are in cooldown, returns nodes ordered by earliest cooldown expiration.
   */
  public getPrioritizedNodes(nodes: string[]): string[] {
    if (!nodes || nodes.length <= 1) return nodes ? [...nodes] : []

    const now = Date.now()
    const available: { url: string; latency: number }[] = []
    const coolingDown: { url: string; cooldownUntil: number }[] = []

    for (const url of nodes) {
      const stat = this.getOrCreate(url)
      if (now >= stat.cooldownUntil) {
        available.push({ url, latency: stat.latencyEMA })
      } else {
        coolingDown.push({ url, cooldownUntil: stat.cooldownUntil })
      }
    }

    if (available.length > 0) {
      available.sort((a, b) => a.latency - b.latency)
      coolingDown.sort((a, b) => a.cooldownUntil - b.cooldownUntil)
      return [...available.map((item) => item.url), ...coolingDown.map((item) => item.url)]
    }

    // All nodes are cooling down: probe the one that finishes cooldown earliest
    coolingDown.sort((a, b) => a.cooldownUntil - b.cooldownUntil)
    return coolingDown.map((item) => item.url)
  }

  public getStats(url: string): NodeStats | undefined {
    return this.stats.get(url)
  }

  public getAllStats(): Map<string, NodeStats> {
    return new Map(this.stats)
  }

  public reset(url?: string): void {
    if (url) {
      this.stats.delete(url)
    } else {
      this.stats.clear()
    }
  }
}

/**
 * Shared default node health tracker for standalone RPC operations.
 */
export const defaultNodeHealthTracker = new NodeHealthTracker()
