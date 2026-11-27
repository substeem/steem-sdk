import { decode as decodeBase58, encode as encodeBase58 } from './base58.js'
import { ByteBuffer } from './ByteBuffer.js'
import { Serializer } from './serializer.js'
import { PrivateKey } from './PrivateKey.js'
import * as Aes from './aes.js'
import { PublicKey } from './PublicKey.js'
import { Deserializer } from './deserializer.js'
import { cachedRPC } from './cachedRPC.js'
import { equalBytes } from './utils.js'
import { SteemValidationError } from '../errors.js'
import type { Client } from '../Client.js'

export type MemoEncodeOptions = {
  client?: Client
  keyRole?: 'memo' | 'posting' | 'active'
  addressPrefix?: string
}

export type Memo = {
  /**
   * Encrypts a memo for secure private messaging
   */
  encode(
    privateKey: string | PrivateKey,
    publicKey: string | PublicKey,
    memo: string,
    testNonce?: any,
    addressPrefix?: string
  ): string

  /**
   * Decrypts a memo message
   */
  decode(privateKey: string | PrivateKey, memo: string): string

  /**
   * Encrypts a memo for an account, looking up its memo key
   */
  encodeForAccount(
    privateKey: string | PrivateKey,
    account: string,
    memo: string,
    options?: MemoEncodeOptions
  ): Promise<string>
}

/**
 * Encodes a memo using AES encryption for secure private messaging on Steem.
 * Messages must start with '#' to be encrypted. Plain text messages are returned unchanged.
 *
 * @param privateKey - Sender's private memo key (string WIF format or PrivateKey instance)
 * @param publicKey - Recipient's public memo key (string or PublicKey instance)
 * @param memo - Message to encrypt (must start with '#' for encryption)
 * @param testNonce - Optional nonce for testing (advanced usage)
 * @param addressPrefix - Optional chain address prefix (defaults to client or config prefix)
 * @returns Encrypted memo string prefixed with '#'
 * @throws Error if encryption is not supported in current environment
 */
const encode = (
  privateKey: string | PrivateKey,
  publicKey: string | PublicKey,
  memo: string,
  testNonce?: any,
  addressPrefix?: string
): string => {
  if (typeof memo !== 'string') {
    throw new SteemValidationError('Memo must be a string', { field: 'memo', value: memo })
  }
  if (!memo.startsWith('#')) {
    return memo
  }
  memo = memo.substring(1)
  checkEncryption()
  privateKey = toPrivateObj(privateKey)
  publicKey = toPublicObj(publicKey)
  const mbuf = new ByteBuffer(ByteBuffer.DEFAULT_CAPACITY, ByteBuffer.LITTLE_ENDIAN)
  mbuf.writeVString(memo)
  const memoBuffer = new Uint8Array(mbuf.copy(0, mbuf.offset).toBuffer())
  const { nonce, message, checksum } = Aes.encrypt(privateKey, publicKey, memoBuffer, testNonce)
  const mbuf2 = new ByteBuffer(ByteBuffer.DEFAULT_CAPACITY, ByteBuffer.LITTLE_ENDIAN)
  Serializer.Memo(mbuf2, {
    check: checksum,
    encrypted: message,
    from: privateKey.createPublic(addressPrefix),
    nonce,
    to: publicKey
  })
  mbuf2.flip()
  const data = new Uint8Array(mbuf2.toBuffer())
  return '#' + encodeBase58(data)
}

/**
 * Decrypts an encrypted memo using AES decryption.
 * Messages must start with '#' to be decrypted. Plain text messages are returned unchanged.
 *
 * @param privateKey - Recipient's private memo key (string WIF format or PrivateKey instance)
 * @param memo - Encrypted memo string (must start with '#' for decryption)
 * @returns Decrypted memo content with '#' prefix
 * @throws Error if decryption fails or encryption not supported in current environment
 */
const decode = (privateKey: string | PrivateKey, memo: string): string => {
  if (typeof memo !== 'string') {
    throw new SteemValidationError('Memo must be a string', { field: 'memo', value: memo })
  }
  if (!memo.startsWith('#')) {
    return memo
  }
  memo = memo.substring(1)
  checkEncryption()
  privateKey = toPrivateObj(privateKey)
  const decodedMemo = Deserializer.Memo(decodeBase58(memo))
  const { from, to, nonce, check, encrypted } = decodedMemo
  const pubkey = privateKey.createPublic()
  const otherpub = equalBytes(pubkey.key, from.key)
    ? new PublicKey(to.key, to.prefix)
    : new PublicKey(from.key, from.prefix)
  const decryptedBytes = Aes.decrypt(privateKey, otherpub, nonce, encrypted, check)
  const mbuf = new ByteBuffer(ByteBuffer.DEFAULT_CAPACITY, ByteBuffer.LITTLE_ENDIAN)
  mbuf.append(decryptedBytes)
  mbuf.flip()
  return '#' + mbuf.readVString()
}

let encodeTest: boolean | undefined
const checkEncryption = () => {
  if (encodeTest === undefined) {
    let plaintext
    encodeTest = true // prevent infinate looping
    try {
      const wif = '5JdeC9P7Pbd1uGdFVEsJ41EkEnADbbHGq6p1BwFxm6txNBsQnsw'
      const priv = PrivateKey.fromString(wif)
      const pubkey = priv.createPublic().toString()
      const cyphertext = encode(priv, pubkey, '#memo爱')
      plaintext = decode(priv, cyphertext)
    } finally {
      encodeTest = plaintext === '#memo爱'
    }
  }
  if (encodeTest === false) {
    throw new Error('This environment does not support encryption.')
  }
}

const toPrivateObj = (o: string | PrivateKey): PrivateKey => {
  if (typeof o === 'string') {
    return PrivateKey.fromString(o)
  } else {
    return o
  }
}
const toPublicObj = (o: string | PublicKey): PublicKey => {
  if (typeof o === 'string') {
    return PublicKey.fromString(o)
  } else {
    return o
  }
}

const encodeForAccount = async (
  privateKey: string | PrivateKey,
  account: string,
  memo: string,
  options?: MemoEncodeOptions
): Promise<string> => {
  if (typeof memo !== 'string') {
    throw new SteemValidationError('Memo must be a string', { field: 'memo', value: memo })
  }
  if (!memo.startsWith('#')) {
    return memo
  }
  const client = options?.client
  const [found] = client
    ? await client.database.getAccounts([account])
    : await cachedRPC('condenser_api.get_accounts', [[account]])
  if (!found) throw new Error(`Account not found: ${account}`)
  const role = options?.keyRole ?? 'memo'
  const targetKey =
    role === 'memo'
      ? found.memo_key
      : role === 'posting'
        ? found.posting?.key_auths?.[0]?.[0]
        : found.active?.key_auths?.[0]?.[0]
  if (!targetKey) {
    throw new Error(`No ${role} key found for account '${account}'`)
  }
  const prefix = options?.addressPrefix ?? client?.addressPrefix
  return encode(privateKey, targetKey, memo, undefined, prefix)
}

/**
 * Memo utilities for encrypting and decrypting private messages between Steem users.
 * Uses AES encryption with ECDH key exchange for secure communication.
 *
 * Messages must start with '#' to be encrypted/decrypted.
 * Plain text messages (without '#') are returned unchanged.
 *
 * @example
 * ```typescript
 * import { Memo, PrivateKey, PublicKey } from '@substeem/steem-sdk'
 *
 * // Encrypt a message
 * const encrypted = Memo.encode(senderPrivateKey, recipientPublicKey, '#Hello World')
 *
 * // Or by account name; the recipient's memo key is fetched
 * const encrypted = await Memo.encodeForAccount(senderPrivateKey, 'bob', '#Hello World')
 *
 * // Decrypt a message
 * const decrypted = Memo.decode(recipientPrivateKey, encrypted)
 * console.log(decrypted) // '#Hello World'
 * ```
 */
export { encode, decode, encodeForAccount }

export const Memo = {
  decode,
  encode,
  encodeForAccount
}

export const memo = Memo
