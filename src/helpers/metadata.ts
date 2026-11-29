export interface ParsedPostMetadata {
  tags: string[]
  images: string[]
  app: string
  format: string
  canonicalUrl?: string
  raw: Record<string, any>
}

/**
 * Normalizes a Steem tag/topic string (trimmed, lowercased, leading `#` stripped).
 */
export function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase().replace(/^#/, '')
}

/**
 * Safely parses `json_metadata` from either `bridge.get_ranked_posts` (object)
 * or `condenser_api` (JSON string) and merges optional `category`.
 */
export function parsePostMetadata(postObj: {
  json_metadata?: string | Record<string, any>
  category?: string
}): ParsedPostMetadata {
  let meta: Record<string, any> = {}
  const rawMeta = postObj?.json_metadata
  if (typeof rawMeta === 'string') {
    const trimmed = rawMeta.trim()
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed)
        if (parsed && typeof parsed === 'object') meta = parsed as Record<string, any>
      } catch {
        // Ignore malformed on-chain JSON
      }
    }
  } else if (rawMeta && typeof rawMeta === 'object') {
    meta = rawMeta
  }

  const tags: string[] = []
  const addTag = (raw: unknown) => {
    if (typeof raw !== 'string') return
    const clean = normalizeTag(raw)
    if (clean && !tags.includes(clean)) tags.push(clean)
  }

  addTag(postObj?.category)
  if (Array.isArray(meta.tags)) {
    for (const t of meta.tags) addTag(t)
  }

  return {
    tags,
    images: Array.isArray(meta.image) ? meta.image.filter((u: any) => typeof u === 'string') : [],
    app: typeof meta.app === 'string' ? meta.app : '',
    format: typeof meta.format === 'string' ? meta.format : 'markdown',
    canonicalUrl: typeof meta.canonical_url === 'string' ? meta.canonical_url : undefined,
    raw: meta
  }
}
