import { Serializer } from '../src/helpers/serializer.js'
import { ByteBuffer } from '../src/helpers/ByteBuffer.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { PrivateKey, isCanonical } from '../src/helpers/PrivateKey.js'
import { PublicKey } from '../src/helpers/PublicKey.js'
import { Signature } from '../src/helpers/Signature.js'
import { Transaction } from '../src/Transaction.js'
import { Memo } from '../src/helpers/memo.js'
import { calculateRCMana, STEEM_RC_REGEN_TIME } from '../src/helpers/rc.js'
import { isAuthoritySatisfied } from '../src/helpers/authority.js'
import type { Operation, Authority } from '../src/types.js'

function serializeOp(op: Operation): string {
  const bb = new ByteBuffer(1024, ByteBuffer.LITTLE_ENDIAN)
  Serializer.Operation(bb, op)
  bb.flip()
  return bytesToHex(new Uint8Array(bb.toBuffer()))
}

export async function goldenVectorTests(): Promise<void> {
  console.log('Testing Golden Steem byte-vectors and protocol compatibility...\n')

  let totalTests = 0
  let passedTests = 0

  const runTest = async (name: string, fn: () => boolean | Promise<boolean>) => {
    totalTests++
    try {
      const res = await fn()
      if (res) {
        console.log(`✅ ${name}`)
        passedTests++
      } else {
        console.log(`❌ ${name}`)
      }
    } catch (err) {
      console.log(`❌ ${name}:`, err)
    }
  }

  // 1. Operation serialization byte vectors
  const voteOp: Operation = [
    'vote',
    { voter: 'alice', author: 'bob', permlink: 'first-post', weight: 10000 }
  ]
  const voteHex = serializeOp(voteOp)
  const expectedVoteHex = '0005616c69636503626f620a66697273742d706f73741027'
  await runTest('Golden vector: vote operation serialization', () => voteHex === expectedVoteHex)

  const transferOp: Operation = [
    'transfer',
    { from: 'alice', to: 'bob', amount: '1.000 STEEM', memo: 'test' }
  ]
  const transferHex = serializeOp(transferOp)
  const expectedTransferHex =
    '0205616c69636503626f62e80300000000000003535445454d00000474657374'
  await runTest('Golden vector: transfer operation serialization', () => transferHex === expectedTransferHex)

  const customJsonOp: Operation = [
    'custom_json',
    {
      id: 'follow',
      json: '{"test":1}',
      required_auths: [],
      required_posting_auths: ['alice']
    }
  ]
  const customJsonHex = serializeOp(customJsonOp)
  const expectedCustomJsonHex =
    '12000105616c69636506666f6c6c6f770a7b2274657374223a317d'
  await runTest('Golden vector: custom_json operation serialization', () => customJsonHex === expectedCustomJsonHex)

  const delegateOp: Operation = [
    'delegate_vesting_shares',
    {
      delegator: 'alice',
      delegatee: 'bob',
      vesting_shares: '10.000000 VESTS'
    }
  ]
  const delegateHex = serializeOp(delegateOp)
  const expectedDelegateHex =
    '2805616c69636503626f6280969800000000000656455354530000'
  await runTest('Golden vector: delegate_vesting_shares operation serialization', () => delegateHex === expectedDelegateHex)

  // 2. Transaction serialization, signing digest, and canonical verification
  const tx = new Transaction({
    chainId: '0000000000000000000000000000000000000000000000000000000000000000'
  })
  tx.transaction = {
    ref_block_num: 12345,
    ref_block_prefix: 314159265,
    expiration: '2026-11-22T12:00:00',
    operations: [voteOp],
    extensions: [],
    signatures: []
  }

  const { digest, txId } = tx.digest()
  await runTest('Golden vector: transaction digest length and valid txId', () => {
    return digest.length === 32 && txId.length === 40 && typeof txId === 'string'
  })

  // Known valid test WIF key
  const testWif = '5JdeC9P7Pbd1uGdFVEsJ41EkEnADbbHGq6p1BwFxm6txNBsQnsw'
  const privKey = PrivateKey.fromString(testWif)
  const expectedPubKey = privKey.createPublic()

  tx.sign(privKey)
  await runTest('Golden vector: signed transaction produces canonical signature', () => {
    if (tx.transaction!.signatures.length !== 1) return false
    const sigBytes = Signature.from(tx.transaction!.signatures[0]).toBuffer()
    return isCanonical(sigBytes)
  })

  // 3. Offline & Multisig Transaction Workflow
  await runTest('Golden vector: toJSON and fromJSON roundtrip exactness', () => {
    const json = tx.toJSON()
    const restored = Transaction.fromJSON(json, {
      chainId: '0000000000000000000000000000000000000000000000000000000000000000'
    })
    return (
      restored.digest().txId === txId &&
      restored.transaction!.signatures[0] === tx.transaction!.signatures[0]
    )
  })

  await runTest('Golden vector: getSigners recovers the exact signing public key', () => {
    const signers = tx.getSigners()
    return (
      signers.length === 1 &&
      signers[0].toString() === expectedPubKey.toString()
    )
  })

  await runTest('Golden vector: isSignedBy matches by PublicKey instance and key string', async () => {
    const byInstance = await tx.isSignedBy(expectedPubKey)
    const byString = await tx.isSignedBy(expectedPubKey.toString())
    return byInstance && byString
  })

  await runTest('Golden vector: isAuthoritySatisfied validates threshold weights', () => {
    const authority: Authority = {
      weight_threshold: 2,
      account_auths: [],
      key_auths: [
        [expectedPubKey.toString(), 2],
        ['STM528YpCg99Qe2H4mD5P6d3rL1q1A1B2C3D4E5F6G7H8I9J0', 1]
      ]
    }
    const satisfied = isAuthoritySatisfied(authority, tx.getSigners())
    const unsatisfied = isAuthoritySatisfied(
      { ...authority, weight_threshold: 3 },
      tx.getSigners()
    )
    return satisfied === true && unsatisfied === false
  })

  // 4. Memo encryption / decryption golden vector
  const senderPriv = PrivateKey.fromLogin('alice', 'pass-1', 'memo')
  const recipientPriv = PrivateKey.fromLogin('bob', 'pass-2', 'memo')
  const recipientPub = recipientPriv.createPublic()

  const plainMemo = '#Secret transaction memo 42'
  const encryptedMemo = Memo.encode(senderPriv, recipientPub, plainMemo)
  await runTest('Golden vector: Memo encryption starts with # and decrypts exactly', () => {
    if (!encryptedMemo.startsWith('#') || encryptedMemo === plainMemo) return false
    const decrypted = Memo.decode(recipientPriv, encryptedMemo)
    return decrypted === plainMemo
  })

  // 5. RC Mana pure mathematical ground truth vector
  await runTest('Golden vector: calculateRCMana regenerates exactly over 1 day', () => {
    const maxRC = 5_000_000_000
    const startMana = 1_000_000_000
    const lastUpdate = 1700000000
    // 1 day (86,400s) later: 1/5th of maxRC added (1,000,000,000) -> total 2,000,000,000
    const headTime = lastUpdate + 86400
    const result = calculateRCMana(
      { current_mana: startMana, last_update_time: lastUpdate },
      maxRC,
      headTime
    )
    return result.current_mana === 2_000_000_000 && result.percentage === 40.0
  })

  await runTest('Golden vector: calculateRCMana caps at maxRC after 5+ days', () => {
    const maxRC = 5_000_000_000
    const startMana = 0
    const lastUpdate = 1700000000
    // 6 days later: exceeds 5-day regen time (432,000s)
    const headTime = lastUpdate + STEEM_RC_REGEN_TIME + 86400
    const result = calculateRCMana(
      { current_mana: startMana, last_update_time: lastUpdate },
      maxRC,
      headTime
    )
    return result.current_mana === maxRC && result.percentage === 100.0
  })

  console.log(`\nGolden vector tests: ${passedTests}/${totalTests} passed\n`)
  if (passedTests !== totalTests) {
    throw new Error(`${totalTests - passedTests} golden vector test(s) failed`)
  }
}

if (process.argv[1]?.includes('goldenVectorTests')) {
  await goldenVectorTests()
}
