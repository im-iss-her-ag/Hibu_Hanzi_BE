import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import { Hono } from 'hono'
import { app } from './app'
import { db, usePool } from './db'
import { applyNodeLimits, createLimiter, SYNC, SYNC_CREATE } from './limits'
import { MAX_DATA_CHARS, parsePutBody, purgeStaleSyncBlobs, syncHooks, syncLimits } from './sync'

// Run with:  npm test
// Integration tests need a throwaway Postgres: TEST_DATABASE_URL=postgresql://hibu:hibu@127.0.0.1:5435/hibu
// They are skipped without it, and refuse to run unless the host is localhost / 127.0.0.1
// (never point this at the real database: the tests create and delete rows and apply db/19-sync.sql).

const TEST_URL = process.env.TEST_DATABASE_URL
const isLocal = (url: string) => {
  try {
    return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(url).hostname)
  } catch {
    return false
  }
}

const hex = (n: number) => n.toString(16).padStart(64, '0')
const DATA = (tag = 'A') => `v1.${'A'.repeat(16)}.${tag.repeat(40)}`
const json = (body: unknown) => ({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('sync validation (no database)', () => {
  it('parsePutBody accepts a well-formed body', () => {
    assert.deepEqual(parsePutBody({ base: 0, data: DATA() }), { base: 0, data: DATA() })
    assert.deepEqual(parsePutBody({ base: 7, data: DATA('b').replace('v1.', 'v1z.') }), { base: 7, data: DATA('b').replace('v1.', 'v1z.') })
  })

  it('parsePutBody rejects bad shapes', () => {
    for (const bad of [null, [], 'x', 1, {}, { base: 0 }, { data: DATA() }, { base: 0, data: DATA(), extra: 1 }]) {
      assert.deepEqual(parsePutBody(bad), { error: 'invalid_body' })
    }
    for (const base of [-1, 1.5, '1', null, 2_000_000_001, NaN]) assert.deepEqual(parsePutBody({ base, data: DATA() }), { error: 'invalid_body' })
    assert.deepEqual(parsePutBody({ base: 0, data: 5 }), { error: 'invalid_body' })
  })

  it('parsePutBody rejects data outside the v1 envelope', () => {
    for (const data of ['', 'hello', '{"cards":{}}', 'v2.' + 'A'.repeat(16) + '.' + 'A'.repeat(40), 'v1.short.' + 'A'.repeat(40), `v1.${'A'.repeat(16)}.<script>`, DATA() + '\n', `v1.${'A'.repeat(16)}.${'A'.repeat(10)}`]) {
      assert.deepEqual(parsePutBody({ base: 0, data }), { error: 'invalid_data' }, data)
    }
  })

  it('parsePutBody enforces the size limit', () => {
    assert.deepEqual(parsePutBody({ base: 0, data: DATA().slice(0, 20) + 'A'.repeat(MAX_DATA_CHARS) }), { error: 'payload_too_large' })
  })

  it('rejects malformed ids with 400 before touching the database', async () => {
    for (const id of ['abc', 'g'.repeat(64), 'A'.repeat(64), '0'.repeat(63), '0'.repeat(65), '0'.repeat(63) + "';--"]) {
      for (const method of ['GET', 'DELETE']) {
        const res = await app.request(`/sync/${encodeURIComponent(id)}`, { method })
        assert.equal(res.status, 400, `${method} ${id}`)
        assert.deepEqual(await res.json(), { error: 'invalid_id' })
        assert.equal(res.headers.get('cache-control'), 'no-store')
      }
    }
    assert.equal((await app.request(`/sync/xyz`, json({ base: 0, data: DATA() }))).status, 400)
  })

  it('rejects oversize request bodies with 413 and bad bodies with 400', async () => {
    const id = hex(1)
    const big = await app.request(`/sync/${id}`, json({ base: 0, data: 'v1.' + 'A'.repeat(MAX_DATA_CHARS + 1000) }))
    assert.equal(big.status, 413)
    assert.deepEqual(await big.json(), { error: 'payload_too_large' })
    // data field just over the limit but body within the byte cap: caught by the length check.
    const over = await app.request(`/sync/${id}`, json({ base: 0, data: DATA().slice(0, 20) + 'A'.repeat(MAX_DATA_CHARS - 10) }))
    assert.equal(over.status, 413)
    assert.equal((await app.request(`/sync/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{nope' })).status, 400)
    assert.equal((await app.request(`/sync/${id}`, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ base: 0, data: DATA() }) })).status, 400)
    assert.equal((await app.request(`/sync/${id}`, json({ base: 0, data: 'plain text' }))).status, 400)
  })

  it('answers the CORS preflight for PUT and DELETE with Content-Type', async () => {
    const res = await app.request(`/sync/${hex(2)}`, {
      method: 'OPTIONS',
      headers: { origin: 'https://example.test', 'access-control-request-method': 'PUT', 'access-control-request-headers': 'content-type' },
    })
    assert.equal(res.status, 204)
    assert.equal(res.headers.get('access-control-allow-origin'), '*')
    assert.match(res.headers.get('access-control-allow-methods') ?? '', /PUT/)
    assert.match(res.headers.get('access-control-allow-methods') ?? '', /DELETE/)
    assert.match((res.headers.get('access-control-allow-headers') ?? '').toLowerCase(), /content-type/)
  })

  it('createLimiter counts per key and resets after the window', () => {
    const l = createLimiter(2, 1000)
    assert.ok(l.hit('a', 0) && l.hit('a', 1))
    assert.equal(l.hit('a', 2), false)
    assert.ok(l.hit('b', 2))
    assert.ok(l.hit('a', 1001))
  })

  it('Node limits: /sync gets its own budget and returns 429 with CORS', async () => {
    const server = new Hono()
    applyNodeLimits(server, (c) => c.req.header('x-ip') ?? 'x')
    server.route('/', app)
    const get = (ip: string) => server.request(`/sync/${hex(3)}`, { headers: { 'x-ip': ip, origin: 'https://example.test' } })
    for (let i = 0; i < SYNC.max; i++) assert.notEqual((await get('1.1.1.1')).status, 429)
    const limited = await get('1.1.1.1')
    assert.equal(limited.status, 429)
    assert.equal(limited.headers.get('access-control-allow-origin'), '*')
    assert.ok(limited.headers.get('retry-after'))
    // Another client is unaffected; preflights are not counted against the sync budget.
    assert.notEqual((await get('2.2.2.2')).status, 429)
    const pre = await server.request(`/sync/${hex(3)}`, { method: 'OPTIONS', headers: { 'x-ip': '1.1.1.1', origin: 'https://example.test', 'access-control-request-method': 'PUT' } })
    assert.equal(pre.status, 204)
    delete syncHooks.createAllowed
  })
})

describe('sync API (database)', { skip: !TEST_URL ? 'TEST_DATABASE_URL not set' : false }, () => {
  before(async () => {
    assert.ok(TEST_URL && isLocal(TEST_URL), 'TEST_DATABASE_URL must point at localhost or 127.0.0.1')
    const pool = usePool(TEST_URL)
    pool.on('error', () => {})
    await db().query(readFileSync(new URL('../db/19-sync.sql', import.meta.url), 'utf8'))
    await db().query('DELETE FROM sync_blobs')
  })
  after(async () => {
    if (TEST_URL && isLocal(TEST_URL)) await db().query('DELETE FROM sync_blobs')
    await db().query('SELECT 1').then(() => (db() as unknown as { end?: () => Promise<void> }).end?.())
  })

  const get = (id: string) => app.request(`/sync/${id}`)
  const put = (id: string, base: number, data: string) => app.request(`/sync/${id}`, json({ base, data }))

  it('404 for an unknown id', async () => {
    const res = await get(hex(10))
    assert.equal(res.status, 404)
    assert.equal(res.headers.get('cache-control'), 'no-store')
  })

  it('creates (base 0), reads back, and never returns the data twice wrong', async () => {
    const id = hex(11)
    const created = await put(id, 0, DATA('a'))
    assert.equal(created.status, 200)
    const c = (await created.json()) as { version: number; updatedAt: string }
    assert.equal(c.version, 1)
    assert.ok(!Number.isNaN(Date.parse(c.updatedAt)))
    const res = await get(id)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { version: 1, data: DATA('a'), updatedAt: c.updatedAt })
  })

  it('creating an id that exists returns 409 with the current copy, unchanged', async () => {
    const id = hex(12)
    assert.equal((await put(id, 0, DATA('a'))).status, 200)
    const res = await put(id, 0, DATA('b'))
    assert.equal(res.status, 409)
    const cur = (await res.json()) as { version: number; data: string }
    assert.equal(cur.version, 1)
    assert.equal(cur.data, DATA('a'))
  })

  it('updates with the correct base and bumps the version', async () => {
    const id = hex(13)
    await put(id, 0, DATA('a'))
    const r2 = await put(id, 1, DATA('b'))
    assert.equal(r2.status, 200)
    assert.equal(((await r2.json()) as { version: number }).version, 2)
    const r3 = await put(id, 2, DATA('c'))
    assert.equal(((await r3.json()) as { version: number }).version, 3)
    assert.equal(((await (await get(id)).json()) as { data: string }).data, DATA('c'))
  })

  it('409 on a stale base returns the current copy and does not overwrite', async () => {
    const id = hex(14)
    await put(id, 0, DATA('a'))
    await put(id, 1, DATA('b')) // version 2
    const stale = await put(id, 1, DATA('z'))
    assert.equal(stale.status, 409)
    assert.deepEqual(Object.keys((await stale.json()) as object).sort(), ['data', 'updatedAt', 'version'])
    assert.equal(((await (await get(id)).json()) as { data: string }).data, DATA('b'))
    // A base from the future is stale too.
    assert.equal((await put(id, 9, DATA('z'))).status, 409)
  })

  it('concurrent writers with the same base: exactly one wins', async () => {
    const id = hex(15)
    await put(id, 0, DATA('a'))
    const results = await Promise.all([put(id, 1, DATA('b')), put(id, 1, DATA('c')), put(id, 1, DATA('d'))])
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409])
  })

  it('update with base > 0 on a missing id is 404', async () => {
    assert.equal((await put(hex(16), 3, DATA())).status, 404)
  })

  it('delete removes the row, is idempotent and answers 204', async () => {
    const id = hex(17)
    await put(id, 0, DATA('a'))
    assert.equal((await app.request(`/sync/${id}`, { method: 'DELETE' })).status, 204)
    assert.equal((await get(id)).status, 404)
    assert.equal((await app.request(`/sync/${id}`, { method: 'DELETE' })).status, 204)
  })

  it('the database rejects ids and sizes the API would not (CHECK constraints)', async () => {
    await assert.rejects(db().query("INSERT INTO sync_blobs (id, data, version) VALUES ('NOTHEX', 'x', 1)"))
    await assert.rejects(db().query('INSERT INTO sync_blobs (id, data, version) VALUES ($1, $2, 1)', [hex(18), 'x'.repeat(1_500_001)]))
  })

  it('stored values are only what the client sent (opaque), id is lowercase hex', async () => {
    const id = hex(19)
    await put(id, 0, DATA('q'))
    const { rows } = await db().query('SELECT id, data FROM sync_blobs WHERE id = $1', [id])
    assert.equal(rows[0].data, DATA('q'))
    assert.match(rows[0].id, /^[0-9a-f]{64}$/)
  })

  it('purgeStaleSyncBlobs removes only blobs idle for more than 400 days', async () => {
    await put(hex(20), 0, DATA('a'))
    await put(hex(21), 0, DATA('a'))
    await db().query("UPDATE sync_blobs SET updated_at = now() - interval '401 days' WHERE id = $1", [hex(20)])
    await db().query("UPDATE sync_blobs SET updated_at = now() - interval '399 days' WHERE id = $1", [hex(21)])
    assert.equal(await purgeStaleSyncBlobs(), 1)
    assert.equal((await get(hex(20))).status, 404)
    assert.equal((await get(hex(21))).status, 200)
  })

  it('refuses new ids (503) while the table is over its storage cap, but still allows updates', async () => {
    const id = hex(30)
    await put(id, 0, DATA('a'))
    const cap = syncLimits.maxTotalBytes
    syncLimits.maxTotalBytes = 0
    try {
      const res = await put(hex(31), 0, DATA('a'))
      assert.equal(res.status, 503)
      assert.deepEqual(await res.json(), { error: 'sync_full' })
      assert.equal((await get(hex(31))).status, 404)
      assert.equal((await put(id, 1, DATA('b'))).status, 200)
    } finally {
      syncLimits.maxTotalBytes = cap
    }
  })

  it('limits creation of new ids per client (429), but not updates', async () => {
    const server = new Hono()
    applyNodeLimits(server, (c) => c.req.header('x-ip') ?? 'x')
    server.route('/', app)
    const mk = (n: number, base = 0, ip = '9.9.9.9') =>
      server.request(`/sync/${hex(n)}`, { ...json({ base, data: DATA() }), headers: { 'content-type': 'application/json', 'x-ip': ip } })
    // The /sync budget (30/min) is larger than the creation budget (10/h), so creation trips first.
    for (let i = 0; i < SYNC_CREATE.max; i++) assert.equal((await mk(100 + i)).status, 200)
    const blocked = await mk(200)
    assert.equal(blocked.status, 429)
    assert.deepEqual(await blocked.json(), { error: 'too_many_requests' })
    assert.equal((await get(hex(200))).status, 404, 'nothing was stored')
    assert.equal((await mk(100, 1)).status, 200, 'an update to an existing id is still allowed')
    assert.equal((await mk(201, 0, '8.8.8.8')).status, 200, 'another client is unaffected')
    delete syncHooks.createAllowed
  })
})
