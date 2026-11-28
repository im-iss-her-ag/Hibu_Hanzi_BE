import { app } from './app'
import { db, withRequestConnection } from './db'
import { purgeStaleSyncBlobs, type SyncBindings } from './sync'

// Cloudflare Workers entry (wrangler deploy). Each request gets its own Postgres connection
// through Hyperdrive, which keeps the real pool to Supabase warm between requests.
// Secrets: ADMIN_TOKEN (wrangler secret put). Binding: HYPERDRIVE (wrangler.toml).

interface Env {
  HYPERDRIVE: { connectionString: string }
  RATE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> }
  // Optional (wrangler.toml): stricter per-IP limit for /sync, and a small limit on creating new
  // sync ids (see SYNC_CREATE_LIMITER in src/sync.ts). Each is skipped when its binding is absent.
  SYNC_RATE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> }
  SYNC_CREATE_LIMITER?: SyncBindings['SYNC_CREATE_LIMITER']
  ADMIN_TOKEN?: string
}

interface Ctx {
  waitUntil(promise: Promise<unknown>): void
  passThroughOnException(): void
}

export default {
  async fetch(request: Request, env: Env, ctx: Ctx) {
    // Per-IP limit (DESIGN.md §10), same 120/min as the Node server. The admin page is
    // token-protected and pages through thousands of rows, so it is left out.
    const path = new URL(request.url).pathname
    const tooMany = () =>
      // This runs before Hono's cors() middleware, so add the header here; without it the browser
      // reports a CORS failure instead of the 429 and the app silently falls back to local data.
      Response.json({ error: 'too_many_requests' }, { status: 429, headers: { 'Access-Control-Allow-Origin': '*', 'Retry-After': '60' } })
    const ip = request.headers.get('cf-connecting-ip') ?? 'unknown'
    const isSync = path.startsWith('/sync/') && request.method !== 'OPTIONS'
    // Sync has its own budget (SYNC_RATE_LIMITER; falls back to the general one) instead of sharing it.
    const limiter = isSync ? (env.SYNC_RATE_LIMITER ?? env.RATE_LIMITER) : env.RATE_LIMITER
    if (limiter && !path.startsWith('/admin') && !(await limiter.limit({ key: ip })).success) return tooMany()
    return withRequestConnection(
      env.HYPERDRIVE.connectionString,
      async () => app.fetch(request, env, ctx as never),
      (closing) => ctx.waitUntil(closing),
    )
  },

  // Daily Cron Trigger: keeps the Supabase free project from auto-pausing after 7 idle days.
  async scheduled(_event: unknown, env: Env, ctx: Ctx) {
    ctx.waitUntil(
      withRequestConnection(env.HYPERDRIVE.connectionString, async () => {
        await db().query('SELECT 1')
        console.log('[Supabase Keep-Alive] ping ok')
        // Housekeeping: drop sync blobs untouched for ~13 months. A failure (e.g. migration 19 not
        // applied yet) must not mask the ping above.
        try {
          const n = await purgeStaleSyncBlobs()
          if (n) console.log(`[Sync] purged ${n} stale blobs`)
        } catch (err) {
          console.error('[Sync] purge failed:', err instanceof Error ? err.message : err)
        }
      }),
    )
  },
}
