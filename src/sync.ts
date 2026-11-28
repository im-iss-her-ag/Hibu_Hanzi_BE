import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { db } from './db'

// Cross-device sync store (FE: src/learn/sync.ts). The server holds one opaque blob per id:
//   id    hex SHA-256 of the user's secret code (the code itself never reaches us)
//   data  "v1.<iv>.<ciphertext>" produced by the browser (AES-GCM); we cannot read it
// Optimistic concurrency: every successful write bumps `version`; a write must name the version
// it was based on (base) and gets 409 + the current copy if someone else wrote in between.

export const MAX_DATA_CHARS = 1_500_000
// JSON envelope {"base":N,"data":"..."} around the data string.
const MAX_BODY_BYTES = MAX_DATA_CHARS + 256
const MAX_VERSION = 2_000_000_000
const STALE_DAYS = 400

const ID_RE = /^[0-9a-f]{64}$/
// "v1." (plain) or "v1z." (gzipped) + 12-byte IV as 16 base64 chars + base64 ciphertext (>= GCM tag).
const DATA_RE = /^v1z?\.[A-Za-z0-9+/]{16}\.[A-Za-z0-9+/]{22,}={0,2}$/

export type Limiter = { limit(options: { key: string }): Promise<{ success: boolean }> }
export type SyncBindings = { SYNC_CREATE_LIMITER?: Limiter }

/**
 * Runtime-specific "may this client create a new blob?" check. The Worker uses the
 * SYNC_CREATE_LIMITER binding when it exists; the Node dev server installs an in-memory one
 * (src/limits.ts). Unset = no limit.
 */
export const syncHooks: { createAllowed?: (c: Context) => boolean | Promise<boolean> } = {}

/** Tunables (tests lower the storage cap). */
export const syncLimits = {
  // No new sync ids while the table (incl. TOAST + index) is over this size: a flood of creations
  // must not fill the shared database (Supabase free tier = 500 MB for the whole app).
  maxTotalBytes: 150 * 1024 * 1024,
}

export const clientIp = (c: Context) => c.req.header('cf-connecting-ip') ?? 'unknown'

export const sync = new Hono<{ Bindings: SyncBindings }>()

// Nothing here may be cached by the browser, a CDN or a proxy.
sync.use('*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})

sync.use(
  '/:id',
  bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: (c) => c.json({ error: 'payload_too_large' }, 413),
  }),
)

sync.use('/:id', async (c, next) => {
  if (!ID_RE.test(c.req.param('id') ?? '')) return c.json({ error: 'invalid_id' }, 400)
  await next()
})

interface Row {
  version: number
  data: string
  updated_at: Date
}
const current = (r: Row) => ({ version: r.version, data: r.data, updatedAt: r.updated_at.toISOString() })

async function readRow(id: string): Promise<Row | null> {
  const { rows } = await db().query<Row>('SELECT version, data, updated_at FROM sync_blobs WHERE id = $1', [id])
  return rows[0] ?? null
}

sync.get('/:id', async (c) => {
  const row = await readRow(c.req.param('id'))
  return row ? c.json(current(row)) : c.json({ error: 'not_found' }, 404)
})

export type PutBody = { base: number; data: string }

/** Strict shape check. Returns a short error code, or the parsed body. */
export function parsePutBody(raw: unknown): PutBody | { error: 'invalid_body' | 'invalid_data' | 'payload_too_large' } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'invalid_body' }
  const o = raw as Record<string, unknown>
  const keys = Object.keys(o)
  if (keys.length !== 2 || !keys.includes('base') || !keys.includes('data')) return { error: 'invalid_body' }
  const { base, data } = o
  if (typeof base !== 'number' || !Number.isInteger(base) || base < 0 || base > MAX_VERSION) return { error: 'invalid_body' }
  if (typeof data !== 'string') return { error: 'invalid_body' }
  if (data.length > MAX_DATA_CHARS) return { error: 'payload_too_large' }
  if (!DATA_RE.test(data)) return { error: 'invalid_data' }
  return { base, data }
}

sync.put('/:id', async (c) => {
  const id = c.req.param('id')
  if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json')) return c.json({ error: 'invalid_body' }, 400)
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    return c.json({ error: 'invalid_body' }, 400)
  }
  const body = parsePutBody(raw)
  if ('error' in body) return c.json({ error: body.error }, body.error === 'payload_too_large' ? 413 : 400)

  if (body.base === 0) {
    // Creating a new id is the abusable operation (it consumes storage): limit it per client.
    const lim = c.env?.SYNC_CREATE_LIMITER
    const allowed = lim ? (await lim.limit({ key: clientIp(c) })).success : syncHooks.createAllowed ? await syncHooks.createAllowed(c) : true
    if (!allowed) return c.json({ error: 'too_many_requests' }, 429, { 'Retry-After': '3600' })

    const size = await db().query<{ n: string }>("SELECT pg_total_relation_size('sync_blobs') AS n")
    if (Number(size.rows[0]?.n) > syncLimits.maxTotalBytes) return c.json({ error: 'sync_full' }, 503, { 'Retry-After': '3600' })

    const { rows } = await db().query<{ version: number; updated_at: Date }>(
      'INSERT INTO sync_blobs (id, data, version) VALUES ($1, $2, 1) ON CONFLICT (id) DO NOTHING RETURNING version, updated_at',
      [id, body.data],
    )
    if (rows[0]) return c.json({ version: rows[0].version, updatedAt: rows[0].updated_at.toISOString() })
  } else {
    const { rows } = await db().query<{ version: number; updated_at: Date }>(
      'UPDATE sync_blobs SET data = $2, version = version + 1, updated_at = now() WHERE id = $1 AND version = $3 RETURNING version, updated_at',
      [id, body.data, body.base],
    )
    if (rows[0]) return c.json({ version: rows[0].version, updatedAt: rows[0].updated_at.toISOString() })
  }

  // Not written: someone else got there first (or, for base > 0, the row is gone).
  const row = await readRow(id)
  return row ? c.json(current(row), 409) : c.json({ error: 'not_found' }, 404)
})

// Turn sync off for everyone who has the code and erase the server copy. Idempotent.
sync.delete('/:id', async (c) => {
  await db().query('DELETE FROM sync_blobs WHERE id = $1', [c.req.param('id')])
  return c.body(null, 204)
})

/** Daily housekeeping: blobs nobody has touched for ~13 months are abandoned codes. */
export async function purgeStaleSyncBlobs(): Promise<number> {
  const r = await db().query('DELETE FROM sync_blobs WHERE updated_at < now() - make_interval(days => $1)', [STALE_DAYS])
  return r.rowCount ?? 0
}
