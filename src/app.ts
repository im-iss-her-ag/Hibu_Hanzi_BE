import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { admin, type AdminBindings } from './admin'
import { describePart, readingInWord, splitWord, type CharacterDetail, type WordDetail } from './core'
import { sync, type SyncBindings } from './sync'
import { getBundle, getCharacters, getComponents, getExamples, getPartCharacters, getVersion, getWord } from './queries'

// The API itself, shared by both entry points: src/index.ts (Node, local) and
// src/worker.ts (Cloudflare Workers, production). Neither runtime detail leaks in here.

export const app = new Hono<{ Bindings: AdminBindings & SyncBindings }>()

app.use(cors())

app.route('/admin', admin)
app.route('/sync', sync)

app.get('/version', async (c) => c.json({ version: await getVersion() }))

app.get('/bundle', async (c) => {
  const since = c.req.query('since') ?? null
  if (since !== null && !/^\d{1,20}$/.test(since)) return c.json({ error: 'invalid_since' }, 400)
  return c.json(await getBundle(since))
})

app.get('/characters/:hanzi', async (c) => {
  const hanzi = c.req.param('hanzi')
  if (splitWord(hanzi).length !== 1) return c.json({ error: 'invalid_hanzi' }, 400)

  const [character] = await getCharacters([hanzi])
  if (!character) return c.json({ error: 'not_found' }, 404)

  const forms = [...new Set([...character.parts.map((p) => p.part), ...(character.radical ? [character.radical] : [])])]
  const [components, partChars] = await Promise.all([getComponents(forms), getPartCharacters(forms)])

  const { radical } = character
  const detail: CharacterDetail = {
    character,
    radical: radical ? describePart(radical, components, partChars, radical) : null,
    parts: character.parts.map((p) => describePart(p.part, components, partChars, radical)),
  }
  return c.json(detail)
})

// Content changes only when someone runs data-tools/apply-examples.mts.
const CACHE_CONTENT = 'public, max-age=3600'
const MAX_EXAMPLE_WORDS = 20
const HAN_WORD = /^\p{Script=Han}+$/u

app.get('/words/:word', async (c) => {
  const text = c.req.param('word')
  const hanzi = splitWord(text)
  if (hanzi.length < 1 || hanzi.length > 12) return c.json({ error: 'invalid_word' }, 400)

  const word = await getWord(text)
  if (!word) return c.json({ error: 'not_found' }, 404)

  const [chars, [extra]] = await Promise.all([getCharacters([...new Set(hanzi)]), getExamples([text])])
  const detail: WordDetail = {
    word,
    characters: hanzi.map((h, i) => {
      const character = chars.find((ch) => ch.hanzi === h) ?? null
      return { hanzi: h, character, reading: character ? readingInWord(character, word, i) : null }
    }),
    usage: extra?.usage ?? null,
    examples: extra?.examples ?? [],
  }
  c.header('Cache-Control', CACHE_CONTENT)
  return c.json(detail)
})

// ?w=这里,这儿 → one entry per requested word, in request order. Unknown or unreviewed words come
// back empty (usage null, no examples) so the client can cache that too.
app.get('/examples', async (c) => {
  const words = [...new Set((c.req.query('w') ?? '').split(/[,，]/).map((w) => w.trim()).filter(Boolean))]
  const valid = (w: string) => {
    const hanzi = splitWord(w)
    return hanzi.length >= 1 && hanzi.length <= 12 && hanzi.join('') === w && HAN_WORD.test(w)
  }
  if (!words.length || !words.every(valid)) return c.json({ error: 'invalid_words' }, 400)
  if (words.length > MAX_EXAMPLE_WORDS) return c.json({ error: 'too_many_words' }, 400)

  const found = new Map((await getExamples(words)).map((e) => [e.word, e]))
  c.header('Cache-Control', CACHE_CONTENT)
  return c.json({ items: words.map((word) => found.get(word) ?? { word, usage: null, examples: [] }) })
})

app.onError((err, c) => {
  // pg errors carry the failing row in `detail`; for /sync that is an id + ciphertext, which must not
  // land in logs. Log only name/message/stack there.
  if (c.req.path.startsWith('/sync') && err instanceof Error) console.error(`${err.name}: ${err.message}\n${err.stack ?? ''}`)
  else console.error(err)
  return c.json({ error: 'internal_error' }, 500)
})
