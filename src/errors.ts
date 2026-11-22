/**
 * Base class for all errors thrown by @substeem/steem-sdk.
 */
export class SteemError extends Error {
  public override readonly name: string = 'SteemError'

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

/**
 * Thrown when an RPC call to a Steem node returns a JSON-RPC error.
 */
export class SteemRPCError extends SteemError {
  public override readonly name: string = 'SteemRPCError'
  public readonly code?: number
  public readonly node?: string
  public readonly method?: string
  public readonly rpcData?: unknown

  constructor(
    message: string,
    options?: {
      code?: number
      node?: string
      method?: string
      rpcData?: unknown
      cause?: unknown
    }
  ) {
    super(message, { cause: options?.cause })
    Object.setPrototypeOf(this, new.target.prototype)
    this.code = options?.code
    this.node = options?.node
    this.method = options?.method
    this.rpcData = options?.rpcData
  }
}

/**
 * Thrown when an RPC call or network request exceeds its configured timeout.
 */
export class SteemTimeoutError extends SteemError {
  public override readonly name: string = 'SteemTimeoutError'
  public readonly node?: string
  public readonly method?: string
  public readonly timeoutMs: number

  constructor(
    message: string,
    options: {
      node?: string
      method?: string
      timeoutMs: number
      cause?: unknown
    }
  ) {
    super(message, { cause: options?.cause })
    Object.setPrototypeOf(this, new.target.prototype)
    this.node = options?.node
    this.method = options?.method
    this.timeoutMs = options.timeoutMs
  }
}

/**
 * Thrown when an argument, key, format, or transaction fails input validation.
 */
export class SteemValidationError extends SteemError {
  public override readonly name: string = 'SteemValidationError'
  public readonly field?: string
  public readonly value?: unknown
  public readonly reason?: string

  constructor(
    message: string,
    options?: {
      field?: string
      value?: unknown
      reason?: string
      cause?: unknown
    }
  ) {
    super(message, { cause: options?.cause })
    Object.setPrototypeOf(this, new.target.prototype)
    this.field = options?.field
    this.value = options?.value
    this.reason = options?.reason
  }
}

/**
 * Thrown when a transaction or operation violates Steem consensus rules
 * (e.g., non-canonical signature, insufficient authority, or invalid serialization).
 */
export class SteemConsensusError extends SteemError {
  public override readonly name: string = 'SteemConsensusError'
  public readonly operation?: string
  public readonly txId?: string

  constructor(
    message: string,
    options?: {
      operation?: string
      txId?: string
      cause?: unknown
    }
  ) {
    super(message, { cause: options?.cause })
    Object.setPrototypeOf(this, new.target.prototype)
    this.operation = options?.operation
    this.txId = options?.txId
  }
}
