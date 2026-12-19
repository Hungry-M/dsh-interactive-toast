import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
export function checkWave(w) {
  if (
    !Buffer.isBuffer(w) ||
    w.length < 48 ||
    w.length > 44 + 192000 * 3 ||
    w.toString('ascii', 0, 4) !== 'RIFF' ||
    w.readUInt32LE(4) !== w.length - 8 ||
    w.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
    w.readUInt32LE(16) !== 16 ||
    w.readUInt16LE(20) !== 1 ||
    w.readUInt16LE(22) !== 2 ||
    w.readUInt32LE(24) !== 48000 ||
    w.readUInt32LE(28) !== 192000 ||
    w.readUInt16LE(32) !== 4 ||
    w.readUInt16LE(34) !== 16 ||
    w.toString('ascii', 36, 40) !== 'data' ||
    w.readUInt32LE(40) !== w.length - 44 ||
    w.length % 4
  ) {
    throw Error('请使用最长 3 秒的 48 kHz、16 位双声道 PCM WAV')
  }
  return w
}
export function saveWave(dir, slot, data) {
  if (!['complete', 'attention'].includes(slot) || typeof data !== 'string' || data.length > 770000)
    throw Error('音频格式或大小不符')
  const w = checkWave(Buffer.from(data, 'base64'))
  const file = join(dir, 'custom-' + slot + '.wav')
  mkdirSync(dir, { recursive: true })
  writeFileSync(file + '.tmp', w)
  renameSync(file + '.tmp', file)
}
export function mix(dir, name, volume) {
  if (name === 'system' || name === 'silent') return ''
  if (!['complete', 'attention', 'custom-complete', 'custom-attention'].includes(name))
    throw Error('找不到所选提示音')
  const file = name.startsWith('custom-')
    ? join(dir, name + '.wav')
    : new URL('../sounds/' + name + '.wav', import.meta.url)
  const w = checkWave(readFileSync(file))
  for (let i = 44; i < w.length; i += 2) w.writeInt16LE(Math.round((w.readInt16LE(i) * volume) / 100), i)
  return w.toString('base64')
}
