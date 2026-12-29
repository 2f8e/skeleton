// AI models as services (docs/PARTS.md, "AI"): what is sent to each, and what its answer means. The person has an account and a
// key of their own; nothing passes through anybody else. Pure: the one door to the network is src/platform/services.js, which
// hands `request` in.
//
// They are asked one question at a time. With `schema` the answer is data of that shape; it is checked here whatever the
// service promises, and an answer that does not fit is no answer.
//
// Read on 2026-12-29:
//   Claude   platform.claude.com/docs, Messages, Models, Structured outputs. API version 2026-10-21
//   OpenAI   developers.openai.com/api, Chat Completions, Structured outputs, Models
//   Gemini   aistudio.google.com/docs/openai, "OpenAI compatibility"
//   Ollama   github.com/ollama/ollama, docs/api/openai-compatibility.mdx, envconfig/config.go
// Each was asked that day, with a key that does not exist, whether it takes requests from a page that was opened from disk.
// Ollama 0.21 does so only with OLLAMA_ORIGINS=*: "null", which is what such a page is called, keeps it from starting.

const LIMIT = 240000 // models that think take minutes
const MOST = 16000 // tokens of an answer, the thinking among them
const str = (value) => (typeof value === 'string' ? value : '')
const isObj = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// ---- answers ----

/** `value` as `schema` wants it, without what the schema does not name, or undefined. It knows object, array, string, number, integer, boolean and enum. */
export function fitted(schema, value) {
  if (schema.enum && !schema.enum.includes(value)) return undefined
  if (schema.type === 'object') {
    if (!isObj(value)) return undefined
    const out = {}
    for (const [name, inner] of Object.entries(schema.properties)) {
      const got = Object.hasOwn(value, name) ? fitted(inner, value[name]) : undefined
      if (got === undefined) {
        if ((schema.required || []).includes(name)) return undefined
      } else out[name] = got
    }
    return out
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return undefined
    // one entry that is wrong does not spoil the others
    return value.map((one) => fitted(schema.items, one)).filter((one) => one !== undefined)
  }
  if (schema.type === 'integer') return Number.isInteger(value) ? value : undefined
  if (schema.type === 'number') return Number.isFinite(value) ? value : undefined
  return typeof value === schema.type ? value : undefined
}
/** The JSON in an answer: some put words or a fence around it. */
export function dataIn(text) {
  const from = text.indexOf('{')
  for (const one of [text, from >= 0 ? text.slice(from, text.lastIndexOf('}') + 1) : '']) {
    try {
      const value = JSON.parse(one)
      if (isObj(value)) return value
    } catch (err) {
      // the next one
    }
  }
  return null
}
const COMMON = new Set('I A The And But Or So We You He She It They This That These Those In On At For With From To Of By As My Your Our Their His Her Its If When While After Before Dear Sincerely Resume CV January February March April May June July August September October November December'.split(' '))
/**
 * What an answer names that was not in what the model was given: numbers, and names inside a sentence. Models make up what
 * sounds good; whoever takes an answer over has to see it. It finds what is written otherwise, not what is meant otherwise.
 */
export function strangers(text, source) {
  const plain = (words) => words.toLowerCase().replace(/[\u2018\u2019]/g, "'")
  const known = plain(source)
  const digits = new Set((source.match(/\d+(?:[.,]\d+)*/g) || []).map((n) => n.replace(/[.,]/g, '')))
  const numbers = (text.match(/\d+(?:[.,]\d+)*/g) || []).filter((n) => !digits.has(n.replace(/[.,]/g, '')))
  const names = Array.from(text.matchAll(/\p{L}(?:[\p{L}\p{N}.+#&'\u2019-]*[\p{L}\p{N}+#])?/gu)).filter(({ 0: word, index }) => {
    // the first word of a sentence, a line or a point has a capital anyway
    const first = /(?:^|[.!?:;]\s+|\n\s*(?:[-*\u2022]\s+)?|["\u201c(]|^[-*\u2022]\s+)(?:\*\*)?$/.test(text.slice(Math.max(0, index - 12), index))
    const odd = /[\p{Lu}\p{N}+#]/u.test(word.slice(1)) // PHP, GitHub, C++
    return word.length > 1 && (odd || (!first && /^\p{Lu}/u.test(word))) && !COMMON.has(word) && !known.includes(plain(word).replace(/'s$/, ''))
  }).map(({ 0: word }) => word)
  return Array.from(new Set([...numbers, ...names]))
}
/** The pieces of an answer that are sentences: some models let marks of their own slip in between. */
export const sentences = (all) => all.map((one) => one.trim()).filter((one) => one.length > 15 && /^[\p{L}\p{N}"\u201c]/u.test(one) && one.includes(' ') && !/<\||\|>|```/.test(one))
const SHORT = 'The answer was longer than allowed and broke off. Try again with less at a time.'
/** What a model said, as what the door hands on. */
function answer(text, schema) {
  if (!text.trim()) return { refused: true, why: 'The model gave an empty answer. Try again, or choose another model.' }
  if (!schema) return { ok: true, text: text.trim() }
  const value = fitted(schema, dataIn(text) || undefined)
  return value === undefined ? { refused: true, why: 'The model did not answer in the form that was asked for. Try again, or choose another model.' } : { ok: true, value }
}
const said = (json) => str(json && json.error && json.error.message) || str(json && json.error) || str(json && json.message)
/** Why a service did not answer, in words that say what to do. */
function trouble(status, json) {
  const words = said(json).slice(0, 300)
  if (status === 401 || status === 403) return { refused: true, field: 'key', why: 'It does not take this key.' + (words ? ' It says: ' + words : '') }
  if (status === 402 || (status === 429 && /quota|billing|credit|balance/i.test(words))) return { refused: true, why: 'The account there has no credit left, or no plan for this.' + (words ? ' It says: ' + words : '') }
  if (status === 429) return { refused: true, why: 'That was too much at once. Wait a minute, and try again.' }
  if (status === 404) return { refused: true, why: 'It does not know this model any more. Choose another one under Settings, Connections.' }
  return { refused: true, why: words || 'It did not take the question (' + status + ').' }
}

/** Ask with all that was wished for, and without what this model says that it does not know. `drops`: [[what its complaint names, body → body without it]] */
async function asked(request, path, headers, body, drops) {
  let now = body
  const left = [...drops]
  for (;;) {
    const got = await request(path, { json: now, headers, harmless: true, limit: LIMIT })
    if (got.status !== 400 && got.status !== 422) return got
    const words = JSON.stringify(got.json || '')
    const at = left.findIndex(([names]) => names.test(words))
    if (at < 0) return got
    now = left.splice(at, 1)[0][1](now)
  }
}
const shaped = (system, schema) => (schema ? system + '\n\nAnswer with JSON only, without any words around it. It has to fit this JSON Schema:\n' + JSON.stringify(schema) : system)

// ---- Claude ----

const CLAUDE_USUAL = 'claude-opus-5-6'
const claudeHeaders = (keys) => ({ 'x-api-key': keys.key, 'anthropic-version': '2026-10-21', 'anthropic-dangerous-direct-browser-access': 'true' })
const without = (body, name) => {
  const { [name]: gone, ...config } = body.output_config || {}
  const { output_config: all, ...rest } = body
  return Object.keys(config).length ? { ...rest, output_config: config } : rest
}
const STEPS_KEY = 'Set a limit for what it may cost, where the service offers one.'
const REACH = 'Each time you press an AI button, what it needs goes to this service: parts of your work history, and what you ask about. The window says what before it goes. You pay the service for each answer.'
const about = { group: 'AI', purpose: 'So that an AI model can help you write and compare. You use an account of your own, and nothing is sent until you press a button that says so. Everything else works without it.' }
const MODEL = { id: 'model', label: 'Model', choose: true, note: 'Larger ones write better, and cost more.' }

export const CLAUDE = {
  ...about,
  id: 'claude',
  name: 'Claude',
  about: 'From Anthropic. Billed by use',
  hosts: ['api.anthropic.com'],
  steps: ['Make an account at platform.claude.com. It is another one than that of the Claude app.', 'There, under \u201cAPI keys\u201d, make a key for this app.', STEPS_KEY],
  fields: [{ id: 'key', label: 'API key', secret: true, placeholder: 'sk-ant-\u2026', required: 'Paste the key from Anthropic.' }, MODEL],
  reach: REACH,
  says: (keys) => 'Uses ' + keys.model,
  async check(request, keys) {
    const { status, json } = await request('/v1/models?limit=100', { method: 'GET', headers: claudeHeaders(keys), harmless: true })
    if (status !== 200 || !json || !Array.isArray(json.data)) return trouble(status, json)
    const options = json.data.filter((one) => isObj(one) && str(one.id)).map((one) => ({ id: one.id, label: str(one.display_name) || one.id }))
    if (!options.length) return { refused: true, why: 'This account has no model it may use.' }
    return { ok: true, choose: { model: { options, usual: options.some((one) => one.id === CLAUDE_USUAL) ? CLAUDE_USUAL : options[0].id } } }
  },
  actions: {
    async ask(request, keys, { system, prompt, schema }) {
      const body = { model: keys.model, max_tokens: MOST, system, messages: [{ role: 'user', content: prompt }], output_config: { effort: 'medium', ...(schema ? { format: { type: 'json_schema', schema } } : {}) } }
      const { status, json } = await asked(request, '/v1/messages', claudeHeaders(keys), body, [
        [/effort/i, (now) => without(now, 'effort')],
        [/output_config|format|schema/i, (now) => ({ ...without(now, 'format'), system: shaped(system, schema) })],
      ])
      if (status !== 200 || !json) return trouble(status, json)
      if (json.stop_reason === 'refusal') return { refused: true, why: 'Claude declined to answer this.' }
      if (json.stop_reason === 'max_tokens' || json.stop_reason === 'model_context_window_exceeded') return { refused: true, why: SHORT }
      const text = (Array.isArray(json.content) ? json.content : []).filter((one) => isObj(one) && one.type === 'text').map((one) => str(one.text)).join('')
      return json.stop_reason === 'schema_enforcement_failed' ? answer(' ', schema) : answer(text, schema)
    },
  },
}

// ---- OpenAI, and all that speak like it ----

const bearer = (keys) => (keys.key ? { Authorization: 'Bearer ' + keys.key } : {})
// what the lists hold besides models one can talk to
const OTHER = /embed|tts|whisper|dall-e|image|imagen|veo|sora|audio|realtime|moderation|transcribe|speech|rerank|guard|aqa|babbage|davinci|-instruct$|computer-use|robotics/i
async function models(request, keys, path) {
  const { status, json } = await request(path, { method: 'GET', headers: bearer(keys), harmless: true })
  if (status !== 200 || !json || !Array.isArray(json.data)) return trouble(status, json)
  const all = json.data.filter((one) => isObj(one) && str(one.id)).map((one) => ({ id: one.id.replace(/^models\//, ''), made: Number(one.created) || 0 }))
  const talk = all.filter((one) => !OTHER.test(one.id))
  // the newest first; where nobody says when they were made, as the service has them
  const options = (talk.length ? talk : all).map((one, i) => ({ ...one, i })).sort((a, b) => b.made - a.made || a.i - b.i).map((one) => ({ id: one.id, label: one.id }))
  return options.length ? { ok: true, choose: { model: { options, usual: options[0].id } } } : { refused: true, why: 'It has no model yet that could answer.' }
}
async function chat(request, keys, path, { system, prompt, schema }) {
  const messages = [{ role: 'system', content: shaped(system, schema) }, { role: 'user', content: prompt }]
  const body = { model: keys.model, messages, ...(schema ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } } } : {}) }
  const { status, json } = await asked(request, path, bearer(keys), body, [[/response_format|json_schema|schema|structured/i, ({ response_format: gone, ...rest }) => rest]])
  if (status !== 200 || !json) return trouble(status, json)
  const [choice] = Array.isArray(json.choices) ? json.choices : []
  const message = (choice && choice.message) || {}
  if (str(message.refusal) || (choice && choice.finish_reason === 'content_filter')) return { refused: true, why: 'The model declined to answer this.' + (str(message.refusal) ? ' It says: ' + message.refusal.slice(0, 200) : '') }
  if (choice && choice.finish_reason === 'length') return { refused: true, why: SHORT }
  // some local models tell what they think in front of the answer
  return answer(str(message.content).replace(/^\s*<think>[^]*?<\/think>/, ''), schema)
}

export const OPENAI = {
  ...about,
  id: 'openai',
  name: 'OpenAI',
  about: 'The company of ChatGPT. Billed by use',
  hosts: ['api.openai.com'],
  steps: ['Make an account at platform.openai.com. A subscription to ChatGPT does not pay for it.', 'There, under \u201cAPI keys\u201d, make a key for this app. It has to be allowed to list models and to use chat completions.', STEPS_KEY],
  fields: [{ id: 'key', label: 'API key', secret: true, placeholder: 'sk-\u2026', required: 'Paste the key from OpenAI.' }, MODEL],
  reach: REACH,
  says: (keys) => 'Uses ' + keys.model,
  check: (request, keys) => models(request, keys, '/v1/models'),
  actions: { ask: (request, keys, question) => chat(request, keys, '/v1/chat/completions', question) },
}

export const GEMINI = {
  ...about,
  id: 'gemini',
  name: 'Gemini',
  about: 'From Google. Free for a little use',
  hosts: ['generativelanguage.googleapis.com'],
  steps: ['Open aistudio.google.com and sign in with a Google account.', 'There, under \u201cGet API key\u201d, make a key.', 'Without billing, Google may use what you send to improve its products. Read their terms before you send your work history.'],
  fields: [{ id: 'key', label: 'API key', secret: true, required: 'Paste the key from Google.' }, MODEL],
  reach: REACH,
  says: (keys) => 'Uses ' + keys.model,
  check: (request, keys) => models(request, keys, '/v1beta/openai/models'),
  actions: { ask: (request, keys, question) => chat(request, keys, '/v1beta/openai/chat/completions', question) },
}

export const OWN = {
  ...about,
  id: 'ownai',
  name: 'Another one, or your own',
  about: 'On this computer, or any service that speaks like OpenAI',
  own: 'address',
  open: true,
  hosts: [],
  steps: [
    'On this computer nothing leaves it. With Ollama the address is http://localhost:11434/v1. It lets no page in that was opened from disk until it is started with OLLAMA_ORIGINS=* (a star).',
    'With that star every web page you open can use your Ollama, not only this one. Take it away when you do not need it.',
    'Elsewhere, take the address from the service, for example https://openrouter.ai/api/v1 or https://api.mistral.ai/v1, and make a key there.',
  ],
  fields: [
    { id: 'address', label: 'Address', placeholder: 'http://localhost:11434/v1', required: 'Say where it is.' },
    { id: 'key', label: 'API key', secret: true, note: 'One on your own computer mostly wants none.' },
    MODEL,
  ],
  reach: 'Each time you press an AI button, what it needs goes to this address, and nowhere else: parts of your work history, and what you ask about.',
  says: (keys) => 'Uses ' + keys.model + ' at ' + keys.address.replace(/^https?:\/\//, '').split('/')[0],
  check: (request, keys) => models(request, keys, '/models'),
  actions: { ask: (request, keys, question) => chat(request, keys, '/chat/completions', question) },
}

/** For SCREEN.services of an app: `services.run('AI', 'ask', { system, prompt, schema }, { signal })` → { ok, text } or { ok, value }, or what the door says. */
export const AI_SERVICES = Object.freeze([CLAUDE, OPENAI, GEMINI, OWN])
