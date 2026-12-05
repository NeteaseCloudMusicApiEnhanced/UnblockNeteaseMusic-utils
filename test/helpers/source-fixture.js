const fs = require('node:fs')
const path = require('node:path')

const sourcesPath = path.resolve(__dirname, '../../sources.yaml')
const fixturePath = path.resolve(__dirname, '../fixtures/sources.yaml')

// Substitute only the source config during synchronous registry initialization.
// Production code and the real YAML parser run unchanged, even if the deployed
// sources are renamed, removed, or the live YAML file is absent.
function withSourceFixture(load) {
  const originalRead = fs.readFileSync
  const originalExists = fs.existsSync
  const redirect = (file) => file === sourcesPath ? fixturePath : file
  fs.readFileSync = function (file, ...args) {
    return originalRead.call(this, redirect(file), ...args)
  }
  fs.existsSync = function (file) {
    return originalExists.call(this, redirect(file))
  }
  try {
    return load()
  } finally {
    fs.readFileSync = originalRead
    fs.existsSync = originalExists
  }
}

module.exports = { withSourceFixture }
