import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync, existsSync } from 'node:fs'
import { name } from '../index.js'
const root = new URL('../', import.meta.url)
const read = (file) => readFileSync(new URL(file, root), 'utf8')
const pkg = JSON.parse(read('package.json'))

test('the bundle, client, host, repository and install instructions agree', () => {
  assert.equal(name, 'dsh-interactive-toast')
  assert.equal(pkg.name, name)
  assert.equal(pkg.private, true)
  assert.equal(pkg.license, 'MIT')
  assert.ok(pkg.repository.url.endsWith('/' + name + '.git'))
  assert.ok(read('cordis.patch.yml').includes('name: ' + name))
  assert.ok(read('client.js').includes("id: '" + name + "'"))
  assert.ok(read('client.js').includes("'/" + name + "'"))
  assert.ok(read('README.md').includes(name + '-' + pkg.version + '.tgz'))
  assert.ok(read('README.md').includes('InteractiveToast-' + pkg.version + '.exe'))
})

test('the Windows identity, shortcut, launcher and activation class match', () => {
  const native = read('native/Activation.cs')
  const bridge = read('native/Bridge.cs')
  const clsid = native.match(/ComVisible\(true\), Guid\("([A-F0-9-]{36})"\), ClassInterface/)[1]
  const id = native.match(/const string Id="([^"]+)"/)[1]
  const group = bridge.match(/const string Group="([^"]+)"/)[1]
  assert.equal(id, 'Dsh.InteractiveToast.Desktop')
  assert.equal(group, 'InteractiveToast')
  assert.ok(group.length <= 16)
  assert.ok(bridge.includes('DSH.InteractiveToast.' + clsid.slice(0, 8)))
  assert.ok(native.includes('"DSH Interactive Toast.lnk"'))
  assert.ok(native.includes('"DisplayName","DSH Interactive Toast"'))
  assert.ok(read('README.md').includes(clsid) && read('README.md').includes(id))
  assert.ok(read('native/Shell.cs').includes('DSH Interactive Toast'))
})

test('the package lists explicit distribution files and includes privacy and license notices', () => {
  const files = new Set(pkg.files)
  assert.equal(files.size, pkg.files.length)
  for (const file of files) {
    assert.match(
      file,
      /^(?:LICENSE|(?:[A-Z_]+\.md)|(?:client|index)\.js|cordis\.patch\.yml|(?:lib|test|scripts)\/[a-z.-]+\.js|native\/\w+\.cs|sounds\/(?:complete|attention)\.wav)$/,
    )
    assert.ok(existsSync(new URL(file, root)), 'Missing ' + file)
  }
  for (const file of [
    'LICENSE',
    'README.md',
    'THIRD_PARTY_NOTICES.md',
    'SECURITY.md',
    'PRIVACY.md',
    'CONTRIBUTING.md',
  ]) {
    assert.ok(files.has(file))
  }
  assert.match(read('LICENSE'), /Copyright \(c\) 2026 Hungry-M/)
})
