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
  for (const doc of ['README.md', 'README.zh.md']) {
    assert.ok(read(doc).includes(name + '-' + pkg.version + '.tgz'))
    assert.ok(read(doc).includes('InteractiveToast-' + pkg.version + '.exe'))
  }
})

test('localized installation guides link to each other and the matching release', () => {
  for (const [page, other] of [
    ['README.md', 'README.zh.md'],
    ['README.zh.md', 'README.md'],
  ]) {
    const content = read(page)
    assert.ok(content.includes('](' + other + ')'))
    assert.ok(content.includes('/releases/tag/v' + pkg.version))
    assert.ok(content.includes('dsh plugin --profile desktop add'))
  }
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
  assert.ok(native.includes('const string DisplayName="DeepSeek Harness"'))
  assert.ok(native.includes('SetValue("DisplayName",DisplayName)'))
  assert.ok(native.includes('SetValue("IconUri",icon)'))
  assert.ok(native.includes('Asset("icon.png")'))
  assert.ok(native.includes('Asset("tray.ico")'))
  assert.ok(native.includes('link.SetIconLocation(IconFile,0)'))
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'))
  for (const page of ['README.md', 'README.zh.md']) {
    assert.ok(read(page).includes(clsid) && read(page).includes(id))
  }
  assert.ok(read('native/Shell.cs').includes('Identity.DisplayName'))
})

test('the package lists explicit distribution files and includes privacy and license notices', () => {
  const files = new Set(pkg.files)
  assert.equal(files.size, pkg.files.length)
  for (const file of files) {
    assert.match(
      file,
      /^(?:LICENSE|README\.zh\.md|[A-Z_]+\.md|(?:client|index)\.js|cordis\.patch\.yml|(?:lib|test|scripts)\/[a-z.-]+\.js|native\/\w+\.cs|sounds\/(?:complete|attention)\.wav)$/,
    )
    assert.ok(existsSync(new URL(file, root)), 'Missing ' + file)
  }
  for (const file of [
    'LICENSE',
    'README.md',
    'README.zh.md',
    'THIRD_PARTY_NOTICES.md',
    'SECURITY.md',
    'PRIVACY.md',
    'CONTRIBUTING.md',
  ]) {
    assert.ok(files.has(file))
  }
  assert.match(read('LICENSE'), /Copyright \(c\) 2026 Hungry-M/)
})
