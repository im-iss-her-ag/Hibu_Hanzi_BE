import { getConnInfo } from '@hono/node-server/conninfo'
import type { Context, Hono } from 'hono'
import { syncHooks } from './sync'

// In-memory per-IP limits for the Node dev server (DESIGN.md §10). They reset on restart and are
// per process. On Workers the same limits are Rate Limiting bindings (src/worker.ts, wrangler.toml).

export interface Limiter {
  /** Counts one hit for key; false once the window's budget is spent. */
  hit(key: string, now?: number): boolean
  sweep(now?: number): void
}

export function createLimiter(max: number, windowMs: number): Limiter {
  const hits = new Map<string, { count: number; resetAt: number }>()
  return {
    hit(key, now = Date.now()) {
      let e = hits.get(key)
      if (!e || e.resetAt <= now) {
        e = { count: 0, resetAt: now + windowMs }
        hits.set(key, e)
      }
      return ++e.count <= max
    },
    sweep(now = Date.now()) {
      for (const [k, e] of hits) if (e.resetAt <= now) hits.delete(k)
    },
  }
}

export const GENERAL = { max: 120, windowMs: 60_000 }
export const SYNC = { max: 30, windowMs: 60_000 }
export const SYNC_CREATE = { max: 10, windowMs: 3_600_000 }

const nodeIp = (c: Context) => getConnInfo(c).remote.address ?? 'unknown'

/** Installs the general, /sync and sync-create limits on the Node server. */
export function applyNodeLimits(server: Hono, ipOf: (c: Context) => string = nodeIp) {
  const general = createLimiter(GENERAL.max, GENERAL.windowMs)
  const sync = createLimiter(SYNC.max, SYNC.windowMs)
  const create = createLimiter(SYNC_CREATE.max, SYNC_CREATE.windowMs)

  server.use(async (c, next) => {
    // The admin page is token-protected and pages through thousands of rows; it is not scraping.
    if (c.req.path.startsWith('/admin')) return next()
    const ip = ipOf(c)
    const isSync = c.req.path.startsWith('/sync/') && c.req.method !== 'OPTIONS'
    // Sync has its own, stricter budget and does not eat into the general one.
    const ok = isSync ? sync.hit(ip) : general.hit(ip)
    if (!ok) return c.json({ error: 'too_many_requests' }, 429, { 'Access-Control-Allow-Origin': '*', 'Retry-After': '60' })
    await next()
  })

  syncHooks.createAllowed = (c) => create.hit(ipOf(c))

  setInterval(() => {
    general.sweep()
    sync.sweep()
    create.sweep()
  }, 60_000).unref()
}
