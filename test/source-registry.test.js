const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')
const Module = require('node:module')
const YAML = require('yaml')

// Keep HTTP route coverage independent of the developer's .env and music services.
const originalLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (request === 'dotenv') return { config() {} }
  if (request === '@unblockneteasemusic/server') {
    return async () => ({ url: 'https://sdk.example/song.mp3' })
  }
  if (request === 'axios') {
    return { get() { throw new Error('unexpected music-service request') } }
  }
  return originalLoad.call(this, request, parent, isMain)
}
after(() => { Module._load = originalLoad })

const MATCH_PATH = require.resolve('../src/match')
const SOURCES_PATH = path.resolve(__dirname, '../sources.yaml')
const MODULES_PATH = path.resolve(__dirname, '../modules')
const shippedConfig = fs.existsSync(SOURCES_PATH)
  ? YAML.parse(fs.readFileSync(SOURCES_PATH, 'utf8'))
  : null
const CUSTOM_SOURCES = fs.existsSync(MODULES_PATH)
  ? fs.readdirSync(MODULES_PATH).filter((file) => file.endsWith('.js')).map((file) => file.slice(0, -3))
  : []
const EXPECTED_SOURCES = [...Object.keys(shippedConfig ?? {}), ...CUSTOM_SOURCES].sort()

const { matchID, getAvailableModules } = require('../src/match')
const app = require('../index')

test('shipped YAML and custom JS sources are sorted by name and return a defensive list', () => {
  const sources = getAvailableModules()
  assert.deepEqual(sources, EXPECTED_SOURCES)
  sources.length = 0
  assert.deepEqual(getAvailableModules(), EXPECTED_SOURCES)
})

test('the SDK source remains callable after lazy JS loading', async () => {
  assert.deepEqual(await matchID('1', 'unm'), {
    code: 200,
    message: 'success',
    data: { url: 'https://sdk.example/song.mp3', source: 'unm' },
  })
})

function getJson(server, pathname) {
  return new Promise((resolve, reject) => {
    const request = http.get({
      host: '127.0.0.1',
      port: server.address().port,
      path: pathname,
      agent: false,
    }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => { body += chunk })
      response.on('error', reject)
      response.on('end', () => {
        try {
          resolve({ status: response.statusCode, body: JSON.parse(body) })
        } catch (error) {
          reject(error)
        }
      })
    })
    request.on('error', reject)
  })
}

test('HTTP discovery includes YAML sources and matching retains the JSON error contract',
  { timeout: 5000 }, async (t) => {
    const server = app.listen(0, '127.0.0.1')
    t.after(() => new Promise((resolve) => server.close(resolve)))
    await new Promise((resolve, reject) => {
      server.once('listening', resolve)
      server.once('error', reject)
    })
    assert.deepEqual(await getJson(server, '/inner/modules'), {
      status: 200,
      body: { code: 200, data: { modules: EXPECTED_SOURCES } },
    })
    assert.deepEqual(await getJson(server, '/match?id=1&source=..%2Findex'), {
      status: 200,
      body: { code: 404, message: 'Module ../index not found', data: null },
    })
  })

// undefined reads the shipped file; null simulates a missing sources.yaml.
function runRegistryChild(sourceYaml) {
  const child = spawnSync(process.execPath, ['-e',
    `
      const fs = require('node:fs')
      const sourceYaml = ${JSON.stringify(sourceYaml)}
      const sourcesPath = ${JSON.stringify(SOURCES_PATH)}
      const originalRead = fs.readFileSync
      const originalExists = fs.existsSync
      if (sourceYaml !== undefined) {
        fs.existsSync = function (file) {
          if (String(file) === sourcesPath) return sourceYaml !== null
          return originalExists.call(this, file)
        }
        fs.readFileSync = function (file, ...args) {
          if (String(file) === sourcesPath) {
            if (sourceYaml === null) throw new Error('unexpected read of missing sources.yaml')
            return sourceYaml
          }
          return originalRead.call(this, file, ...args)
        }
      }
      const Module = require('node:module')
      const originalLoad = Module._load
      Module._load = function (request, parent, isMain) {
        if (request === 'dotenv') return { config() {} }
        if (request === '@unblockneteasemusic/server') {
          return async () => ({ url: 'https://sdk.example/song.mp3' })
        }
        if (request === 'axios') {
          return { get() { throw new Error('unexpected music-service request') } }
        }
        return originalLoad.call(this, request, parent, isMain)
      }
      process.stdout.write(JSON.stringify(require(${JSON.stringify(MATCH_PATH)}).getAvailableModules()))
    `,
  ], { cwd: os.tmpdir(), encoding: 'utf8', timeout: 5000 })
  return child
}

test('the registry resolves the shipped YAML from outside the repository', () => {
  const child = runRegistryChild()
  assert.equal(child.status, 0, child.stderr || String(child.error))
  assert.deepEqual(JSON.parse(child.stdout), EXPECTED_SOURCES)
})

for (const { name, yaml, expectedYamlSources } of [
  {
    name: 'independent YAML names are sorted regardless of file order',
    yaml: 'zulu: https://example.com/zulu?id={id}\nalpha: https://example.com/alpha?id={id}\n',
    expectedYamlSources: ['alpha', 'zulu'],
  },
  {
    name: 'fresh registries reflect YAML additions, deletions and renames',
    // Rename zulu, delete alpha and add middle without changing the shipped file.
    yaml: 'renamed: https://example.com/zulu?id={id}\nmiddle: https://example.com/middle?id={id}\n',
    expectedYamlSources: ['middle', 'renamed'],
  },
  {
    name: 'an empty YAML file leaves only custom JS sources',
    yaml: '',
    expectedYamlSources: [],
  },
  {
    name: 'a missing YAML file leaves only custom JS sources',
    yaml: null,
    expectedYamlSources: [],
  },
]) {
  test(name, () => {
    const child = runRegistryChild(yaml)
    assert.equal(child.status, 0, child.stderr || String(child.error))
    assert.deepEqual(JSON.parse(child.stdout), [...expectedYamlSources, ...CUSTOM_SOURCES].sort())
  })
}

test('a YAML source colliding with a custom JS source fails at startup', () => {
  const child = runRegistryChild('unm: https://example.com/?id={id}')
  assert.equal(child.status, 1, child.stderr || String(child.error))
  assert.match(child.stderr, /Source "unm" is defined in both sources\.yaml and modules\/unm\.js/)
})
