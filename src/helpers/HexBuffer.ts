import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'

/** Buffer wrapper that serializes to a hex-encoded string. */
export class HexBuffer {
  buffer: Uint8Array
  /** Convenience to create a new HexBuffer, does not copy data if value passed is already a buffer. */
  static from(value: string | Uint8Array | HexBuffer | ArrayBuffer | number[]): HexBuffer {
    if (value instanceof HexBuffer) {
      return value
    } else if (value instanceof Uint8Array) {
      return new HexBuffer(value)
    } else if (typeof value === 'string') {
      return new HexBuffer(hexToBytes(value))
    } else if (value instanceof ArrayBuffer || Array.isArray(value)) {
      return new HexBuffer(new Uint8Array(value))
    } else {
      throw new TypeError(`Cannot create HexBuffer from ${typeof value}: ${value}`)
    }
  }

  constructor(buffer: Uint8Array) {
    this.buffer = buffer
  }

  toString() {
    return bytesToHex(this.buffer)
  }

  toJSON() {
    return this.toString()
  }
}
