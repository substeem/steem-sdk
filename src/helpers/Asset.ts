const VALID_ASSET_SYMBOLS = new Set(['STEEM', 'VESTS', 'SBD', 'TESTS', 'TBD'])
const NAI_TO_SYMBOL: Record<string, string> = {
  '@@000000021': 'STEEM',
  '@@000000013': 'SBD',
  '@@000000037': 'VESTS'
}

export interface NAIAsset {
  amount: string | number
  precision: number
  nai: string
}

/**
 * Class representing a Steem asset,
 * e.g. `1.000 STEEM`, `5.000 SBD` or `12.112233 VESTS`.
 */
export class Asset {
  amount: number
  symbol: string

  constructor(amount: number, symbol: string) {
    if (!Number.isFinite(amount)) {
      throw new Error(`Invalid asset amount: ${amount}`)
    }
    if (!VALID_ASSET_SYMBOLS.has(symbol)) {
      throw new Error(`Invalid asset symbol: ${symbol}`)
    }
    this.amount = amount
    this.symbol = symbol
  }

  /** Create a new Asset instance from a string, e.g. `42.000 STEEM`. */
  static fromString(string: string, expectedSymbol: string | null = null): Asset {
    if (typeof string !== 'string' || !string.trim()) {
      throw new Error(`Invalid asset string: '${string}'`)
    }
    const parts = string.trim().split(/\s+/)
    if (parts.length !== 2) {
      throw new Error(`Invalid asset format, expected 'amount symbol': '${string}'`)
    }
    const [amountString, symbol] = parts
    if (!VALID_ASSET_SYMBOLS.has(symbol)) {
      throw new Error(`Invalid asset symbol: ${symbol}`)
    }
    if (expectedSymbol && symbol !== expectedSymbol) {
      throw new Error(`Invalid asset, expected symbol: ${expectedSymbol} got: ${symbol}`)
    }
    if (!/^-?\d+(?:\.\d+)?$/.test(amountString)) {
      throw new Error(`Invalid asset amount: ${amountString}`)
    }
    const amount = Number(amountString)
    if (!Number.isFinite(amount)) {
      throw new Error(`Invalid asset amount: ${amountString}`)
    }
    return new Asset(amount, symbol)
  }

  /**
   * Convenience to create new Asset.
   * @param symbol Symbol to use when created from number. Will also be used to validate
   *               the asset, throws if the passed value has a different symbol than this.
   */
  static from(value: number | string | Asset | NAIAsset, symbol?: string | null): Asset {
    const targetSymbol = symbol || null
    if (value instanceof Asset) {
      if (targetSymbol && value.symbol !== targetSymbol) {
        throw new Error(`Invalid asset, expected symbol: ${targetSymbol} got: ${value.symbol}`)
      }
      return value
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      return new Asset(value, targetSymbol || 'STEEM')
    } else if (typeof value === 'string') {
      return Asset.fromString(value, targetSymbol)
    } else if (
      value &&
      typeof value === 'object' &&
      'nai' in value &&
      'amount' in value &&
      'precision' in value
    ) {
      const sym = NAI_TO_SYMBOL[value.nai]
      if (!sym) {
        throw new Error(`Invalid NAI asset identifier: ${value.nai}`)
      }
      if (targetSymbol && sym !== targetSymbol) {
        throw new Error(`Invalid asset, expected symbol: ${targetSymbol} got: ${sym}`)
      }
      const raw = Number(value.amount)
      if (!Number.isFinite(raw) || !Number.isInteger(value.precision) || value.precision < 0) {
        throw new Error(`Invalid NAI asset value: ${JSON.stringify(value)}`)
      }
      return new Asset(raw / 10 ** value.precision, sym)
    } else {
      throw new Error(`Invalid asset '${String(value)}'`)
    }
  }

  /** Return asset precision. */
  getPrecision() {
    switch (this.symbol) {
      case 'TESTS':
      case 'TBD':
      case 'STEEM':
      case 'SBD':
        return 3
      case 'VESTS':
        return 6
      default:
        return 3
    }
  }

  /** Return a string representation of this asset, e.g. `42.000 STEEM`. */
  toString() {
    return `${this.amount.toFixed(this.getPrecision())} ${this.symbol}`
  }

  toJSON() {
    return this.toString()
  }
}
