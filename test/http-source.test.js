// Run with: node --test test/http-source.test.js
// Only axios and logger are stubbed; temporary YAML fixtures use the real parser.
const { test, beforeEach, afterEach, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')

const API_URL = 'https://lookup.example/api/music?id={id}'
const MUSIC_URL = 'https://cdn.example/song.mp3'
const records = []
const errors = []
let httpHandler

const originalLoad = Module._load
let createHttpSource, loadHttpSources
try {
  Module._load = function (request, parent, isMain) {
    if (request === 'axios') return {
      get(url, config) {
        records.push({ url, config })
        return httpHandler(url, config)
      },
    }
    if (request === './logger') return { error: (message) => errors.push(message) }
    return originalLoad.call(this, request, parent, isMain)
  }
  ;({ createHttpSource, loadHttpSources } = require('../src/http-source'))
} finally {
  Module._load = originalLoad
}

const previousDisableFlac = process.env.DISABLE_FLAC
const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-source-test-'))
let fixtureNumber = 0
const getTimeout = () => 321

function yamlFile(content) {
  const filename = path.join(fixtureDir, `sources-${fixtureNumber++}.yaml`)
  fs.writeFileSync(filename, content, 'utf8')
  return filename
}

beforeEach(() => {
  records.length = 0
  errors.length = 0
  delete process.env.DISABLE_FLAC
  httpHandler = async () => { throw new Error('unexpected HTTP request') }
})
afterEach(() => {
  if (previousDisableFlac === undefined) delete process.env.DISABLE_FLAC
  else process.env.DISABLE_FLAC = previousDisableFlac
})
after(() => fs.rmSync(fixtureDir, { recursive: true, force: true }))

test('loads shorthand and expanded YAML sources in declaration order', async () => {
  const sources = loadHttpSources(yamlFile(`
zeta: https://lookup.example/api/music?id={id}
alpha:
  url: "https://lookup.example/api/music?id={id}&quality={quality}"
  result: payload.tracks[0].url
  quality: { lossless: 999, standard: 320 }
  fallback: true
`), getTimeout)
  assert.ok(sources instanceof Map)
  assert.deepEqual([...sources.keys()], ['zeta', 'alpha'])
  assert.equal(records.length, 0, 'loading configuration must not issue requests')
  httpHandler = async () => ({
    data: { url: MUSIC_URL, payload: { tracks: [{ url: 'https://cdn.example/explicit.flac' }] } },
  })
  assert.equal(await sources.get('zeta')('42'), MUSIC_URL)
  assert.equal(await sources.get('alpha')('42'), 'https://cdn.example/explicit.flac')
  assert.deepEqual(records.map(({ url }) => url), [
    'https://lookup.example/api/music?id=42',
    'https://lookup.example/api/music?id=42&quality=999',
  ])
  assert.deepEqual(errors, [])
})

test('encodes every ID and quality placeholder without interpreting inserted text', async () => {
  const source = createHttpSource('encoded', {
    url: 'https://lookup.example/{id}?id={id}&quality={quality}',
    quality: { lossless: 'lossless+/', standard: 'standard' },
  }, getTimeout)
  httpHandler = async () => ({ data: MUSIC_URL })
  assert.equal(await source('a/b?x=1&y=2#% {quality}雪'), MUSIC_URL)
  const encoded = 'a%2Fb%3Fx%3D1%26y%3D2%23%25%20%7Bquality%7D%E9%9B%AA'
  assert.equal(records[0].url,
    `https://lookup.example/${encoded}?id=${encoded}&quality=lossless%2B%2F`)
})

test('selects numeric quality mappings lazily and disables FLAC only for true', async () => {
  const source = createHttpSource('quality', {
    url: `${API_URL}&br={quality}`,
    quality: { lossless: 999, standard: 320 },
  }, getTimeout)
  httpHandler = async () => ({ data: MUSIC_URL })
  for (const [setting, quality] of [
    [undefined, 999], ['true', 320], ['false', 999], ['true', 320], ['TRUE', 999], ['1', 999],
  ]) {
    if (setting === undefined) delete process.env.DISABLE_FLAC
    else process.env.DISABLE_FLAC = setting
    assert.equal(await source(7), MUSIC_URL)
    assert.equal(records.at(-1).url, `https://lookup.example/api/music?id=7&br=${quality}`)
  }
})

test('reads timeout lazily and captures redirects with the supplied signal', async () => {
  let timeout = 111
  const source = createHttpSource('settings', API_URL, () => timeout)
  httpHandler = async () => ({ data: MUSIC_URL })
  for (const value of [111, 222]) {
    timeout = value
    const { signal } = new AbortController()
    assert.equal(await source('1', { signal }), MUSIC_URL)
    const config = records.at(-1).config
    assert.equal(config.timeout, value)
    assert.equal(config.signal, signal)
    assert.equal(config.maxRedirects, 0)
    for (const status of [199, 200, 299, 300, 399, 400, 500]) {
      assert.equal(config.validateStatus(status), status >= 200 && status < 400, `status ${status}`)
    }
  }
})

for (const [name, response, expected = MUSIC_URL] of [
  ['redirect before body', { headers: { location: MUSIC_URL }, data: 'https://other.example/song' }],
  ['relative redirect', { headers: { location: '../song.mp3' } }, 'https://lookup.example/song.mp3'],
  ['protocol-relative redirect', { headers: { location: '//cdn.example/song.mp3' } }],
  ['trimmed text', { data: ` \n${MUSIC_URL}\t` }],
  ['body.url', { data: { url: MUSIC_URL } }],
  ['body.data.url', { data: { data: { url: MUSIC_URL } } }],
  ['body.data[0].url', { data: { data: [{ url: MUSIC_URL }] } }],
  ['body[0].url', { data: [{ url: MUSIC_URL }] }],
  ['HTTPS text', { data: 'https://cdn.example/song.flac' }, 'https://cdn.example/song.flac'],
  ['HTTP text', { data: 'http://cdn.example/song.mp3' }, 'http://cdn.example/song.mp3'],
  ['valid body after an unsafe redirect', { headers: { location: 'javascript:alert(1)' }, data: MUSIC_URL }],
]) {
  test(`extracts ${name}`, async () => {
    httpHandler = async () => response
    assert.equal(await createHttpSource('extract', API_URL, getTimeout)('1'), expected)
    assert.equal(records.length, 1)
    assert.deepEqual(errors, [])
  })
}

for (const result of ['payload.music.url', 'payload.tracks[0].url', 'payload.tracks.0.url']) {
  test(`extracts explicit body path ${result}`, async () => {
    httpHandler = async () => ({ data: {
      url: 'https://other.example/default.mp3',
      payload: { music: { url: MUSIC_URL }, tracks: [{ url: MUSIC_URL }] },
    } })
    const source = createHttpSource('explicit', { url: API_URL, result }, getTimeout)
    assert.equal(await source('1'), MUSIC_URL)
  })
}

test('redirects take precedence over an explicit result path', async () => {
  httpHandler = async () => ({ headers: { location: MUSIC_URL }, data: {} })
  const source = createHttpSource('explicit', { url: API_URL, result: 'missing.url' }, getTimeout)
  assert.equal(await source('1'), MUSIC_URL)
})

test('explicit paths ignore inherited properties and do not use default body fields', async () => {
  const source = createHttpSource('explicit', { url: API_URL, result: 'payload.song.url' }, getTimeout)
  for (const body of [
    { url: MUSIC_URL },
    { payload: null },
    { payload: { song: { url: 'ftp://cdn.example/song.mp3' } } },
    Object.create({ payload: { song: { url: MUSIC_URL } } }),
    { payload: Object.create({ song: { url: MUSIC_URL } }) },
  ]) {
    httpHandler = async () => ({ data: body })
    assert.equal(await source('1'), null)
  }
  assert.deepEqual(errors, [])
})

test('missing, malformed and non-HTTP result URLs return null', async () => {
  const source = createHttpSource('invalid_result', API_URL, getTimeout)
  for (const response of [
    {}, { data: null }, { data: '' }, { data: 123 }, { data: 'not a URL' },
    { data: '/relative.mp3' }, { data: 'https://' }, { data: 'javascript:alert(1)' },
    { data: 'data:audio/mpeg;base64,AA==' }, { data: 'ftp://cdn.example/song.mp3' },
    { data: {} }, { data: { url: 123 } }, { data: { data: [] } },
    { data: [{ url: 'file:///song.mp3' }] }, { headers: { location: 'ftp://cdn.example/song.mp3' } },
  ]) {
    httpHandler = async () => response
    assert.equal(await source('1'), null, JSON.stringify(response))
  }
  assert.deepEqual(errors, [])
})

test('fallback retries once on an exception with a fresh timeout, the same signal and normal redirects', async () => {
  let timeout = 111
  const { signal } = new AbortController()
  const source = createHttpSource('fallback', { url: API_URL, fallback: true }, () => timeout)
  httpHandler = async () => {
    if (records.length === 1) {
      timeout = 222
      throw new Error('primary unavailable')
    }
    return { data: MUSIC_URL }
  }
  assert.equal(await source('1', { signal }), MUSIC_URL)
  assert.equal(records.length, 2)
  assert.deepEqual(records.map(({ url }) => url), [
    'https://lookup.example/api/music?id=1', 'https://lookup.example/api/music?id=1',
  ])
  assert.deepEqual(records.map(({ config }) => config.timeout), [111, 222])
  for (const { config } of records) assert.equal(config.signal, signal)
  assert.equal(records[0].config.maxRedirects, 0)
  assert.equal(records[1].config.maxRedirects, undefined)
  assert.equal(records[1].config.validateStatus, undefined)
  assert.deepEqual(errors, [], 'a recovered primary error should not be logged')
})

test('fallback does not retry an unusable response or log it as an exception', async () => {
  httpHandler = async () => ({ status: 200, data: {} })
  const source = createHttpSource('fallback', { url: API_URL, fallback: true }, getTimeout)
  assert.equal(await source('1'), null)
  assert.equal(records.length, 1)
  assert.deepEqual(errors, [])
})

for (const fallback of [undefined, false, true]) {
  test(`logs only the final exception with fallback=${fallback}`, async () => {
    const definition = fallback === undefined ? API_URL : { url: API_URL, fallback }
    const source = createHttpSource('broken', definition, getTimeout)
    httpHandler = async () => { throw new Error(`failure ${records.length}`) }
    assert.equal(await source('1'), null)
    const attempts = fallback ? 2 : 1
    assert.equal(records.length, attempts)
    assert.deepEqual(errors, [`broken error: failure ${attempts}`])
  })
}

test('an already aborted signal prevents requests, retries and error logs', async () => {
  const controller = new AbortController()
  controller.abort()
  const source = createHttpSource('aborted', { url: API_URL, fallback: true }, getTimeout)
  assert.equal(await source('1', { signal: controller.signal }), null)
  assert.equal(records.length, 0)
  assert.deepEqual(errors, [])
})

test('aborting an in-flight request suppresses fallback and error logs', async () => {
  const controller = new AbortController()
  httpHandler = (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('request cancelled')), { once: true })
  })
  const source = createHttpSource('aborted', { url: API_URL, fallback: true }, getTimeout)
  const pending = source('1', { signal: controller.signal })
  assert.equal(records.length, 1)
  controller.abort()
  assert.equal(await pending, null)
  assert.equal(records.length, 1)
  assert.deepEqual(errors, [])
})

test('rejects invalid definitions before issuing requests', () => {
  for (const [definition, message] of [
    [null, /expected a URL string or a mapping/],
    [[], /expected a URL string or a mapping/],
    [true, /expected a URL string or a mapping/],
    [{}, /url must be an absolute HTTP/],
    [{ url: 123 }, /url must be an absolute HTTP/],
    ['/relative', /url must be an absolute HTTP/],
    ['ftp://lookup.example/music', /url must be an absolute HTTP/],
    ['https://', /url is not a valid HTTP/],
    [{ url: API_URL, timeout: 100 }, /unknown option "timeout"/],
    [`${API_URL}&token={token}`, /only \{id\} and \{quality\}/],
    [`${API_URL}&bad={id`, /only \{id\} and \{quality\}/],
    [{ url: API_URL, result: 'data[foo].url' }, /result must be a body path/],
    [{ url: API_URL, result: ['data', 'url'] }, /result must be a body path/],
    [{ url: API_URL, fallback: 'true' }, /fallback must be true or false/],
    [`${API_URL}&br={quality}`, /quality must define lossless and standard/],
    [{ url: API_URL, quality: { lossless: 999 } }, /quality must define lossless and standard/],
    [{ url: API_URL, quality: { standard: 320 } }, /quality must define lossless and standard/],
    [{ url: API_URL, quality: { lossless: 999, standard: true } }, /quality must define/],
    [{ url: API_URL, quality: { lossless: Infinity, standard: 320 } }, /quality must define/],
    [{ url: API_URL, quality: { lossless: 999, standard: 320, extra: 1 } }, /quality must define/],
  ]) {
    assert.throws(() => createHttpSource('invalid', definition, getTimeout), message,
      JSON.stringify(definition))
  }
  assert.throws(() => createHttpSource('../escape', API_URL, getTimeout), /name must contain only/)
  assert.equal(records.length, 0)
})

test('invalid YAML and schema errors identify the configuration file', () => {
  for (const [content, message] of [
    ['broken: [\n', /flow sequence|expected|end/i],
    [`same: ${API_URL}\nsame: ${API_URL}\n`, /unique|duplicate/i],
    [`- ${API_URL}\n`, /expected a mapping of source names/],
    ['true\n', /expected a mapping of source names/],
    ['broken: false\n', /Source "broken": expected a URL string or a mapping/],
    [`broken:\n  url: ${API_URL}\n  typo: true\n`, /Source "broken": unknown option "typo"/],
    ['broken: https://lookup.example/?token={token}\n', /only \{id\} and \{quality\}/],
    [`broken:\n  url: "${API_URL}&br={quality}"\n  quality: { lossless: 999 }\n`, /quality must define/],
  ]) {
    const filename = yamlFile(content)
    assert.throws(() => loadHttpSources(filename, getTimeout), (error) => {
      assert.ok(error.message.startsWith(`Failed to load ${filename}: `))
      assert.match(error.message, message)
      return true
    })
  }
  assert.equal(records.length, 0)
})

test('missing, empty and comment-only files allow JS-only sources', () => {
  const filenames = [path.join(fixtureDir, 'missing.yaml'), ...['', '# no HTTP sources\n', '{}\n'].map(yamlFile)]
  for (const filename of filenames) {
    const sources = loadHttpSources(filename, getTimeout)
    assert.ok(sources instanceof Map)
    assert.equal(sources.size, 0)
  }
  assert.equal(records.length, 0)
  assert.deepEqual(errors, [])
})
