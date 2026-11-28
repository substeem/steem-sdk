import { SteemValidationError } from '../errors.js'
import type { VectorInput } from './types.js'

function assertSameLength(a: VectorInput, b: VectorInput, fnName: string): number {
  if (a.length !== b.length) {
    throw new SteemValidationError(
      `${fnName}: vector dimension mismatch (${a.length} vs ${b.length})`,
      { field: 'vectors', value: [a.length, b.length], reason: 'dimension_mismatch' }
    )
  }
  return a.length
}

/**
 * Computes the dot product of two equal-length numeric vectors.
 * Non-finite elements are treated as 0 so noisy embeddings cannot poison scores.
 */
export function dotProduct(a: VectorInput, b: VectorInput): number {
  const len = assertSameLength(a, b, 'dotProduct')
  let sum = 0
  for (let i = 0; i < len; i++) {
    const va = a[i]
    const vb = b[i]
    if (Number.isFinite(va) && Number.isFinite(vb)) {
      sum += va * vb
    }
  }
  return sum
}

/**
 * Returns a new L2-normalized `Float32Array` copy of the input vector.
 * Zero-norm or empty vectors return an all-zero `Float32Array` (never `NaN`).
 */
export function l2Normalize(vector: VectorInput): Float32Array {
  const len = vector.length
  const out = new Float32Array(len)
  if (len === 0) return out

  let normSq = 0
  for (let i = 0; i < len; i++) {
    const v = vector[i]
    if (Number.isFinite(v)) {
      normSq += v * v
    }
  }

  if (normSq <= 0) return out

  const invNorm = 1 / Math.sqrt(normSq)
  for (let i = 0; i < len; i++) {
    const v = vector[i]
    out[i] = Number.isFinite(v) ? v * invNorm : 0
  }
  return out
}

/**
 * Computes cosine similarity in `[-1, 1]` between two equal-length vectors.
 * Returns `0` if either vector is empty or has zero norm.
 */
export function cosineSimilarity(a: VectorInput, b: VectorInput): number {
  const len = assertSameLength(a, b, 'cosineSimilarity')
  if (len === 0) return 0

  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < len; i++) {
    const va = Number.isFinite(a[i]) ? a[i] : 0
    const vb = Number.isFinite(b[i]) ? b[i] : 0
    dot += va * vb
    normA += va * va
    normB += vb * vb
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  if (denom <= 0) return 0
  // Clamp against floating-point overshoot beyond [-1, 1]
  return Math.max(-1, Math.min(1, dot / denom))
}

/**
 * Computes a smooth confidence weight `alpha` in `[minAlpha, maxAlpha]` as
 * observed interaction count grows: `min + (max - min) * (n / (n + halfSaturation))`.
 */
export function computeConfidenceAlpha(
  signalCount: number,
  halfSaturation = 25,
  maxAlpha = 0.85,
  minAlpha = 0.15
): number {
  const n = Math.max(0, Number.isFinite(signalCount) ? signalCount : 0)
  const k = Math.max(1e-6, halfSaturation)
  const ratio = n / (n + k)
  const alpha = minAlpha + (maxAlpha - minAlpha) * ratio
  return Math.max(0, Math.min(1, alpha))
}

/**
 * Blends two equal-length vectors using either an explicit weight `alpha` in `[0, 1]`
 * (`blendVectors(primary, secondary, alpha, normalize?)`) or dynamic session vs.
 * on-chain signal counts (`blendVectors(sessionVec, onChainVec, nSession, nOnChain, k?)`).
 * Returns an L2-normalized `Float32Array` by default.
 */
export function blendVectors(
  primary: VectorInput,
  secondary: VectorInput,
  alpha: number,
  normalize?: boolean
): Float32Array
export function blendVectors(
  sessionVec: VectorInput,
  onChainVec: VectorInput,
  nSession: number,
  nOnChain: number,
  k?: number
): Float32Array
export function blendVectors(
  primary: VectorInput,
  secondary: VectorInput,
  alphaOrNSession: number,
  normalizeOrNOnChain: boolean | number = true,
  k = 0.5
): Float32Array {
  const len = assertSameLength(primary, secondary, 'blendVectors')
  let alpha: number
  let normalize = true

  if (typeof normalizeOrNOnChain === 'number') {
    const nSession = Math.max(0, Number.isFinite(alphaOrNSession) ? alphaOrNSession : 0)
    const nOnChain = Math.max(0, Number.isFinite(normalizeOrNOnChain) ? normalizeOrNOnChain : 0)
    const denom = nSession + k * nOnChain || 1
    alpha = Math.min(0.85, Math.max(0.15, nSession / denom))
  } else {
    alpha = Number.isFinite(alphaOrNSession) ? Math.max(0, Math.min(1, alphaOrNSession)) : 0.5
    normalize = normalizeOrNOnChain
  }

  const b = 1 - alpha
  const out = new Float32Array(len)
  for (let i = 0; i < len; i++) {
    const vp = Number.isFinite(primary[i]) ? primary[i] : 0
    const vs = Number.isFinite(secondary[i]) ? secondary[i] : 0
    out[i] = alpha * vp + b * vs
  }

  return normalize ? l2Normalize(out) : out
}

/**
 * Computes the (optionally weighted) centroid across a list of equal-length vectors.
 */
export function centroid(
  vectors: readonly VectorInput[],
  weights?: readonly number[],
  normalize = true
): Float32Array {
  if (vectors.length === 0) return new Float32Array(0)

  const dim = vectors[0].length
  const acc = new Float32Array(dim)
  let totalWeight = 0

  for (let i = 0; i < vectors.length; i++) {
    const vec = vectors[i]
    if (vec.length !== dim) {
      throw new SteemValidationError(
        `centroid: vector at index ${i} has dimension ${vec.length}, expected ${dim}`,
        { field: 'vectors', value: i, reason: 'dimension_mismatch' }
      )
    }
    const w = weights ? (weights[i] ?? 1) : 1
    if (!Number.isFinite(w) || w <= 0) continue

    totalWeight += w
    for (let j = 0; j < dim; j++) {
      const val = vec[j]
      if (Number.isFinite(val)) {
        acc[j] += val * w
      }
    }
  }

  if (totalWeight <= 0) return acc
  for (let j = 0; j < dim; j++) {
    acc[j] /= totalWeight
  }
  return normalize ? l2Normalize(acc) : acc
}
