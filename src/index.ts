import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { app } from './app'
import { usePool } from './db'
import { applyNodeLimits } from './limits'
import { purgeStaleSyncBlobs } from './sync'

// Node entry, for local development (npm run dev). Production runs src/worker.ts.

const pool = usePool(process.env.DATABASE_URL)
const server = new Hono()

// Per-IP limits (general 120/min, /sync 30/min, new sync ids 10/hour): see src/limits.ts.
applyNodeLimits(server)

// Supabase Keep-Alive: Ping 1 ngày 1 lần để chống auto-pause (Free tier tự tắt sau 7 ngày không dùng).
// On Workers the same ping is a daily Cron Trigger (src/worker.ts, wrangler.toml).
const ONE_DAY_MS = 24 * 60 * 60 * 1000
async function pingSupabaseKeepAlive() {
  try {
    await pool.query('SELECT 1')
    console.log(`[Supabase Keep-Alive] Đã ping giữ kết nối thành công lúc ${new Date().toLocaleString('vi-VN')}`)
  } catch (err) {
    console.error('[Supabase Keep-Alive] Lỗi ping:', err instanceof Error ? err.message : err)
  }
  // Same daily tick: drop sync blobs untouched for ~13 months. Separate try so a missing table
  // (migration 19 not applied yet) cannot disturb the ping.
  try {
    const n = await purgeStaleSyncBlobs()
    if (n) console.log(`[Sync] Đã xoá ${n} bản đồng bộ cũ`)
  } catch (err) {
    console.error('[Sync] Lỗi dọn dẹp:', err instanceof Error ? err.message : err)
  }
}
setTimeout(pingSupabaseKeepAlive, 15_000)
setInterval(pingSupabaseKeepAlive, ONE_DAY_MS).unref()

server.route('/', app)

const port = Number(process.env.PORT ?? 3000)
serve({ fetch: server.fetch, port }, () => console.log(`API at http://localhost:${port}`))
