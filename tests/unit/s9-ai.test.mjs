// AI models as services (src/parts/ai.js, docs/PARTS.md, "AI"): what goes out, and what an answer means. No network.
import { suite } from '../lib/assert.mjs'
import { checkServices, createServices } from '../../src/platform/services.js'
import { AI_SERVICES, dataIn, fitted, sentences, strangers } from '../../src/parts/ai.js'

const t = suite('s9-ai')
const SCHEMA = { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, kind: { type: 'string', enum: ['a', 'b'] }, n: { type: 'integer' } }, required: ['text', 'kind'], additionalProperties: false } }, sure: { type: 'boolean' } }, required: ['items', 'sure'], additionalProperties: false }
const GOOD = { items: [{ text: 'x', kind: 'a' }], sure: true }

t.ok(checkServices(AI_SERVICES).length === 4, 'every one is a service as the door wants it')

// ---- the shape ----
t.eq(fitted(SCHEMA, { ...GOOD, more: 1 }), GOOD, 'what was not asked for is left out')
t.eq(fitted(SCHEMA, { items: [{ text: 'x', kind: 'z' }, { text: 5, kind: 'a' }, null, { text: 'y', kind: 'b', n: 1.5 }], sure: false }), { items: [{ text: 'y', kind: 'b' }], sure: false }, 'an entry that is wrong does not spoil the others')
t.eq([fitted(SCHEMA, { items: 'x', sure: true }), fitted(SCHEMA, { items: [] }), fitted(SCHEMA, null), fitted(SCHEMA, [])], [undefined, undefined, undefined, undefined], 'what does not fit is nothing')
t.eq(['{"a":1}', 'Here it is:\n```json\n{"a":1}\n```\nGood luck', '{"a":1', 'no', '[1]', ''].map(dataIn), [{ a: 1 }, { a: 1 }, null, null, null, null], 'JSON with words around it is found')

// ---- what a model made up ----
const SOURCE = 'Led a team of 5 engineers at Quayside. Brought the application from PHP 5.6 to PHP 8. Saved 38 percent, 1,200 dollars.'
t.eq(strangers('Led 5 engineers and moved Quayside from PHP 5.6 to PHP 8, saving 38% (1200 dollars).', SOURCE), [], 'what stands in the source is no stranger')
t.eq(strangers('Led 12 engineers. Cut cost by 40% with Kubernetes, GitHub and C++ for Quayside. Built it. We used Go.', SOURCE), ['12', '40', 'Kubernetes', 'GitHub', 'C++', 'Go'], 'numbers and names that are new are')
t.eq(strangers('Improved it.\n- Designed more\n- Wrote tests. Then left.', SOURCE), [], 'a word that only begins a sentence is not')

t.eq(strangers('We like Quayside\u2019s work.', SOURCE), [], 'nor is what belongs to somebody known')
t.eq(sentences(['  Led a team of five.', '', '],[]<channel|>```json', 'asks', 'Moved search to its own index']), ['Led a team of five.', 'Moved search to its own index'], 'marks that slipped in are left out')

/** The service `id` with a network made of `answer(path, body)`: [status, body]. */
async function made(id, answer, values = { key: 'sk-secret-123456', address: 'http://localhost:11434/v1' }) {
  const asked = []
  const map = new Map()
  const services = createServices(AI_SERVICES, {
    online: () => true, storage: { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value), removeItem: (key) => void map.delete(key) },
    fetch: async (url, init) => {
      const body = init.body ? JSON.parse(init.body) : null
      asked.push({ url, method: init.method, headers: init.headers, body })
      const [status, json] = init.method === 'GET' ? [200, { data: [{ id: 'old', created: 1 }, { id: 'text-embedding-9', created: 9 }, { id: 'models/new', created: 5, display_name: 'New' }] }] : answer(url, body, asked.length)
      return { status, ok: status < 300, text: async () => (typeof json === 'string' ? json : JSON.stringify(json)) }
    },
  })
  const connected = await services.connect(id, values)
  return { services, asked, connected, ask: (question = { system: 'S', prompt: 'P', schema: SCHEMA }) => services.run('AI', 'ask', question) }
}
const CLAUDE_SAYS = (text, stop = 'end_turn') => [200, { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }], stop_reason: stop }]
const CHAT_SAYS = (content, more = {}) => [200, { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop', ...more }] }]

// ---- Claude ----
{
  const { asked, connected, ask, services } = await made('claude', () => CLAUDE_SAYS(JSON.stringify(GOOD)))
  t.eq([connected.ok, connected.choose.model.options.length, services.info('claude').keys.model], [true, 3, 'old'], 'its models are listed; without the usual one the first is taken')
  t.eq((await ask()).value, GOOD, 'an answer in the form asked for')
  const { url, headers, body } = asked.at(-1)
  t.eq([url, headers['x-api-key'], headers['anthropic-version'], headers['anthropic-dangerous-direct-browser-access']], ['https://api.anthropic.com/v1/messages', 'sk-secret-123456', '2026-10-21', 'true'], 'it is asked as a page may ask it')
  t.eq([body.model, body.system, body.messages, body.output_config, 'temperature' in body, 'thinking' in body], ['old', 'S', [{ role: 'user', content: 'P' }], { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } }, false, false], 'with nothing that the newer models refuse')
}
{
  // an older model knows neither of the two
  const { asked, ask } = await made('claude', (url, body) => (body.output_config && body.output_config.effort ? [400, { error: { message: 'This model does not support the effort parameter.' } }] : body.output_config ? [400, { error: { message: 'output_config.format: not supported' } }] : CLAUDE_SAYS('Sure: ' + JSON.stringify(GOOD))))
  t.eq([(await ask()).value, asked.length, asked.at(-1).body.output_config, asked.at(-1).body.system.includes('JSON Schema')], [GOOD, 4, undefined, true], 'what a model does not know is left out, and then asked for in words')
}
for (const [stop, words] of [['refusal', 'declined'], ['max_tokens', 'broke off'], ['schema_enforcement_failed', 'empty answer']]) {
  const { ask } = await made('claude', () => CLAUDE_SAYS('{"items":[]', stop))
  const got = await ask()
  t.ok(got.refused && got.why.includes(words) && !('value' in got), 'an answer that ended with ' + stop + ' is none')
}

// ---- OpenAI, Gemini and one's own ----
for (const [id, base] of [['openai', 'https://api.openai.com/v1'], ['gemini', 'https://generativelanguage.googleapis.com/v1beta/openai'], ['ownai', 'http://localhost:11434/v1']]) {
  const { asked, ask, connected, services } = await made(id, () => CHAT_SAYS(JSON.stringify(GOOD)))
  t.eq([asked[0].url, connected.choose.model.options.map((one) => one.id), services.info(id).keys.model], [base + '/models', ['new', 'old'], 'new'], id + ': the models one can talk to, the newest first')
  t.eq([(await ask()).value, asked.at(-1).url, asked.at(-1).headers.Authorization, asked.at(-1).body.model], [GOOD, base + '/chat/completions', 'Bearer sk-secret-123456', 'new'], id + ': is asked and answers')
}
{
  const { ask } = await made('ownai', () => CHAT_SAYS('<think>{"items": hm}</think>\n```json\n' + JSON.stringify(GOOD) + '\n```'))
  t.eq((await ask()).value, GOOD, 'a local model may think aloud first')
  const none = await made('ownai', () => CHAT_SAYS('x'), { address: 'http://localhost:11434/v1' })
  await none.ask({ system: 'S', prompt: 'P' })
  t.eq(['Authorization' in none.asked.at(-1).headers, 'response_format' in none.asked.at(-1).body], [false, false], 'without a key none is sent, and without a schema none is asked for')
  t.eq((await none.ask({ system: 'S', prompt: 'P' })).text, 'x', 'then the answer is text')
  const old = await made('ownai', (url, body) => (body.response_format ? [400, { error: { message: "'response_format.type' must be 'text'" } }] : CHAT_SAYS(JSON.stringify(GOOD))))
  t.eq([(await old.ask()).value, old.asked.length], [GOOD, 3], 'a server that knows no schema is asked without')
}
for (const [what, reply, words] of [
  ['a key it does not know', [401, { error: { message: 'Incorrect API key provided: sk-secret-123456' } }], 'does not take this key'],
  ['no credit', [429, { error: { message: 'You exceeded your current quota' } }], 'no credit left'],
  ['too much at once', [429, { error: { message: 'Rate limit' } }], 'Wait a minute'],
  ['a model that is gone', [404, { error: { message: 'x' } }], 'Choose another one'],
  ['a refusal', CHAT_SAYS(null, { message: { refusal: 'I cannot help' } }), 'I cannot help'],
  ['an answer that broke off', CHAT_SAYS('{"items":[{"text"', { finish_reason: 'length' }), 'broke off'],
  ['nothing at all', [200, {}], 'empty answer'],
  ['words instead of data', CHAT_SAYS('I think you should apply!'), 'in the form'],
  ['data of another shape', CHAT_SAYS('{"items":"none"}'), 'in the form'],
]) {
  const { ask } = await made('openai', () => reply)
  const got = await ask()
  t.ok(got.refused && got.why.includes(words) && !JSON.stringify(got).includes('sk-secret'), what + ' is said in words, without the key :: ' + got.why)
}
{
  const { ask } = await made('openai', () => [503, 'busy'])
  t.ok((await ask()).down, 'one that has a problem is down, and may be asked again')
}
t.done()
