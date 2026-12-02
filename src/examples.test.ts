import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import { app } from './app'
import { db, usePool } from './db'

// Run with:  npm test
// Integration tests need a throwaway Postgres: TEST_DATABASE_URL=postgresql://hibu:hibu@127.0.0.1:5435/hibu
// They are skipped without it, and refuse to run unless the host is localhost / 127.0.0.1
// (they apply the schema migrations when needed and db/20-word-examples.sql, and insert/delete words).

const TEST_URL = process.env.TEST_DATABASE_URL
const isLocal = (url: string) => {
  try {
    return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(new URL(url).hostname)
  } catch {
    return false
  }
}

const examples = (w: string) => app.request(`/examples?w=${encodeURIComponent(w)}`)

describe('examples validation (no database)', () => {
  it('rejects bad word lists with 400 before touching the database', async () => {
    const bad = ['', ',', ' , ，', 'abc', '这里,abc', '这里x', '这 里', '这里!', '1', '一二三四五六七八九十一二三']
    for (const w of bad) {
      const res = await examples(w)
      assert.equal(res.status, 400, w)
      assert.deepEqual(await res.json(), { error: 'invalid_words' }, w)
      assert.equal(res.headers.get('cache-control'), null)
    }
    assert.equal((await app.request('/examples')).status, 400)
  })

  it('rejects more than 20 distinct words', async () => {
    const many = Array.from({ length: 21 }, (_, i) => '一' + String.fromCodePoint(0x4e00 + i + 1)).join(',')
    const res = await examples(many)
    assert.equal(res.status, 400)
    assert.deepEqual(await res.json(), { error: 'too_many_words' })
  })
})

describe('examples API (database)', { skip: !TEST_URL ? 'TEST_DATABASE_URL not set' : false }, () => {
  const W = { ok: '测试例词', draft: '测试草稿', bare: '测试空词' }
  before(async () => {
    assert.ok(TEST_URL && isLocal(TEST_URL), 'TEST_DATABASE_URL must point at localhost or 127.0.0.1')
    const pool = usePool(TEST_URL)
    pool.on('error', () => {})
    const { rows } = await db().query(`SELECT to_regclass('words') IS NOT NULL AS ok`)
    // Fresh database: the schema plus the later migrations that change columns the API reads.
    if (!rows[0].ok) {
      for (const f of ['01-schema', '04-component-detail', '06-meaning-nullable', '17-mnemonic-pinyin']) {
        await db().query(readFileSync(new URL(`../db/${f}.sql`, import.meta.url), 'utf8'))
      }
    }
    const migration = readFileSync(new URL('../db/20-word-examples.sql', import.meta.url), 'utf8')
    await db().query(migration)
    await db().query(migration) // idempotent
    await db().query('DELETE FROM words WHERE word = ANY($1)', [Object.values(W)])
    const ins = `INSERT INTO words (word, pinyin, meaning_vi, status, usage_vi) VALUES ($1, 'cèshì', 'thử', $2, $3) RETURNING id`
    const ok = (await db().query(ins, [W.ok, 'reviewed', 'Ghi chú'])).rows[0].id
    const draft = (await db().query(ins, [W.draft, 'draft', 'Nháp'])).rows[0].id
    await db().query(ins, [W.bare, 'reviewed', null])
    // Inserted out of order to check ORDER BY ord.
    await db().query(
      `INSERT INTO word_examples (word_id, ord, zh, pinyin, vi) VALUES
         ($1, 2, '第二句测试例词。', 'Dì èr jù.', 'Câu hai.'),
         ($1, 1, '第一句测试例词。', 'Dì yī jù.', 'Câu một.'),
         ($2, 1, '测试草稿。', 'Cǎogǎo.', 'Nháp.')`,
      [ok, draft],
    )
  })
  after(async () => {
    if (TEST_URL && isLocal(TEST_URL)) await db().query('DELETE FROM words WHERE word = ANY($1)', [Object.values(W)])
    await db().query('SELECT 1').then(() => (db() as unknown as { end?: () => Promise<void> }).end?.())
  })

  it('returns one item per requested word, in order, with empties for unknown/draft/bare words', async () => {
    const res = await examples(`${W.draft}， ${W.ok},${W.bare},${W.ok},未知词`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'public, max-age=3600')
    assert.deepEqual(await res.json(), {
      items: [
        { word: W.draft, usage: null, examples: [] },
        {
          word: W.ok,
          usage: 'Ghi chú',
          examples: [
            { zh: '第一句测试例词。', pinyin: 'Dì yī jù.', vi: 'Câu một.' },
            { zh: '第二句测试例词。', pinyin: 'Dì èr jù.', vi: 'Câu hai.' },
          ],
        },
        { word: W.bare, usage: null, examples: [] },
        { word: '未知词', usage: null, examples: [] },
      ],
    })
  })

  it('/words/:word includes usage and examples', async () => {
    const res = await app.request(`/words/${encodeURIComponent(W.ok)}`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'public, max-age=3600')
    const body = (await res.json()) as { word: { word: string }; usage: string | null; examples: unknown[] }
    assert.equal(body.word.word, W.ok)
    assert.equal(body.usage, 'Ghi chú')
    assert.equal(body.examples.length, 2)
    assert.ok(!('usageVi' in body.word), 'usage stays out of Word (and so out of /bundle)')

    const bare = (await (await app.request(`/words/${encodeURIComponent(W.bare)}`)).json()) as { usage: unknown; examples: unknown[] }
    assert.equal(bare.usage, null)
    assert.deepEqual(bare.examples, [])
    const draft = await app.request(`/words/${encodeURIComponent(W.draft)}`)
    assert.equal(draft.status, 404)
    assert.equal(draft.headers.get('cache-control'), null)
  })

  it('deleting a word cascades to its examples', async () => {
    await db().query('DELETE FROM words WHERE word = $1', [W.draft])
    const { rows } = await db().query(`SELECT count(*)::int AS n FROM word_examples e LEFT JOIN words w ON w.id = e.word_id WHERE w.id IS NULL`)
    assert.equal(rows[0].n, 0)
  })
})
