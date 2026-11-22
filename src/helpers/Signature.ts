import { PublicKey } from './PublicKey.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'

export class Signature {
  data: Uint8Array
  recovery: number
  private compressed: boolean

  /**
   * Creates a new Signature instance.
   * @param data Raw signature data (64 bytes)
   * @param recovery Recovery byte (0-3)
   * @param compressed Whether signature is compressed (default: true)
   */
  constructor(data: Uint8Array, recovery: number, compressed?: boolean) {
    this.data = data
    this.recovery = recovery
    this.compressed = compressed ?? true
  }

  /**
   * Creates a Signature from a hex string or 65-byte Uint8Array.
   * @param string 130-character hex string or 65-byte Uint8Array containing recovery and signature data
   * @returns New Signature instance
   * @throws Error if input length or recovery byte is invalid
   */
  static from(string: string | Uint8Array): Signature {
    let temp: Uint8Array
    if (typeof string === 'string') {
      if (string.length !== 130) {
        throw new Error(`Signature string must be exactly 130 hex characters, got ${string.length}`)
      }
      temp = hexToBytes(string)
    } else if (string instanceof Uint8Array) {
      if (string.length !== 65) {
        throw new Error(`Signature bytes must be exactly 65 bytes, got ${string.length}`)
      }
      temp = string
    } else {
      throw new Error('Expected 130-char hex string or 65-byte Uint8Array for signature')
    }
    let recovery = temp[0] - 31
    let compressed = true
    // non-compressed signatures have -4
    // https://github.com/bitcoin/bitcoin/blob/95ea54ba089610019a74c1176a2c7c0dba144b1c/src/key.cpp#L257
    if (recovery < 0) {
      compressed = false
      recovery = recovery + 4
    }
    if (recovery < 0 || recovery > 3) {
      throw new Error(`Invalid signature recovery byte: ${temp[0]}`)
    }
    const data = temp.subarray(1)
    return new Signature(data, recovery, compressed)
  }

  /**
   * Converts signature to 65-byte buffer format.
   * @returns 65-byte buffer containing recovery byte + signature data
   */
  toBuffer() {
    const buffer = new Uint8Array(65).fill(0)
    if (this.compressed) {
      buffer[0] = (this.recovery + 31) & 0xff
    } else {
      buffer[0] = (this.recovery + 27) & 0xff
    }
    buffer.set(this.data, 1)
    return buffer
  }

  /**
   * Returns signature as 130-character hex string.
   * @returns Hex string representation of signature
   */
  customToString() {
    return bytesToHex(this.toBuffer())
  }

  /**
   * Recovers the public key from this signature and message.
   * @param message 32-byte message hash (Uint8Array) or 64-character hex string
   * @returns PublicKey that created this signature
   * @throws Error if message is not a valid 32-byte SHA256 hash
   */
  getPublicKey(message: Uint8Array | string): PublicKey {
    if (
      (message instanceof Uint8Array && message.length !== 32) ||
      (typeof message === 'string' && message.length !== 64)
    ) {
      throw new Error('Expected a valid sha256 hash as message')
    }
    if (typeof message === 'string') {
      message = hexToBytes(message)
    }
    const sig = secp256k1.Signature.fromBytes(this.data, 'compact')
    const temp = new secp256k1.Signature(sig.r, sig.s, this.recovery)
    return new PublicKey(temp.recoverPublicKey(message).toBytes())
  }
}
