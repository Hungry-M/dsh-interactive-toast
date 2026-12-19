// Synthesized at build time. No samples, sound fonts or third-party assets.
import { writeFileSync, mkdirSync } from 'node:fs'
const rate = 48000,
  pi = Math.PI
const dir = new URL('../sounds/', import.meta.url)
mkdirSync(dir, { recursive: true })
function render(name, seconds, notes, level) {
  const frames = Math.round(seconds * rate)
  const samples = new Float64Array(frames * 2)
  let peak = 0
  for (let i = 0; i < frames; i++) {
    const t = i / rate
    for (const [start, midi, weight, decay, pan] of notes) {
      const x = t - start
      if (x < 0) continue
      const f = 440 * 2 ** ((midi - 69) / 12)
      const p = 2 * pi * f * x
      const a = (1 - Math.exp(-x / 0.005)) ** 2 * Math.exp(-x / decay) * weight
      const release = Math.sin((pi / 2) * Math.min(1, (seconds - t) / 0.065)) ** 2
      const voice =
        Math.sin(p) +
        0.2 * Math.sin(2.003 * p) * Math.exp(-16 * x) +
        0.066 * Math.sin(3.015 * p) * Math.exp(-25 * x) +
        0.1 * Math.sin(0.5 * p)
      const sample = voice * a * release
      samples[2 * i] += sample * Math.sqrt(1 - pan)
      samples[2 * i + 1] += sample * Math.sqrt(1 + pan)
    }
    peak = Math.max(peak, Math.abs(samples[2 * i]), Math.abs(samples[2 * i + 1]))
  }
  const out = Buffer.alloc(44 + 4 * frames)
  out.write('RIFF')
  out.writeUInt32LE(out.length - 8, 4)
  out.write('WAVEfmt ', 8)
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(2, 22)
  out.writeUInt32LE(rate, 24)
  out.writeUInt32LE(4 * rate, 28)
  out.writeUInt16LE(4, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36)
  out.writeUInt32LE(frames * 4, 40)
  samples.forEach((v, i) => out.writeInt16LE(Math.round((32767 * level * v) / peak), 44 + 2 * i))
  writeFileSync(new URL(name + '.wav', dir), out)
}
render(
  'complete',
  0.68,
  [
    [0, 76, 0.78, 0.095, -0.14],
    [0.135, 72, 1, 0.143, 0.1],
    [0.146, 67, 0.34, 0.116, -0.12],
  ],
  0.49,
)
render(
  'attention',
  0.79,
  [
    [0, 69, 0.8, 0.076, -0.14],
    [0.137, 76, 0.81, 0.084, 0.14],
    [0.305, 78, 1, 0.134, 0],
  ],
  0.54,
)
