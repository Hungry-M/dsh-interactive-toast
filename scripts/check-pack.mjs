// Check npm's actual file list without opening or executing files from the archive.
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const result = JSON.parse(readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, ''))
assert.equal(result.length, 1)
const [packed] = result
assert.equal(packed.filename, pkg.name + '-' + pkg.version + '.tgz')
assert.deepEqual(packed.files.map((file) => file.path).sort(), ['package.json', ...pkg.files].sort())
for (const { path } of packed.files) {
  assert.doesNotMatch(
    path,
    /(^|\/)\.|\\|\.\.|\.exe$|\.pem$|\.key$|\.log$|\.jsonl$|\.lnk$|preferences\.json|auth\.json/i,
  )
}
console.log('Verified', packed.filename, packed.files.length, 'files')
