import { expect, it } from 'vitest'
import { englishPhonesFor } from '../english-g2p'
import { envelopeFromSamples, layoutWaveformLabels } from '@/components/common/audio-line-waveform'

it('builds a pronunciada target for a fixed English sentence', () => {
  const target = englishPhonesFor('Good morning')
  expect(target?.format).toBe('pronunciada-target')
  expect(target?.words.map(word => word.text)).toEqual(['Good', 'morning'])
  expect(target?.words[0].syllables[0].phones.map(phone => phone.ipa)).toEqual(['g', 'ʊ', 'd'])
  expect(target?.words[1].syllables[0].phones.some(phone => phone.ipa === 'ɹ')).toBe(true)
})

it('returns null when a word cannot be converted', () => {
  expect(englishPhonesFor('The train is late.')?.words).toHaveLength(4)
  expect(englishPhonesFor('xyzzyq notaword')).toBeNull()
})

it('builds a continuous amplitude envelope instead of discrete bars', () => {
  const samples = Float32Array.from({ length: 160 }, (_, index) => Math.sin(index / 8))
  const envelope = envelopeFromSamples(samples, 16)
  expect(envelope).toHaveLength(16)
  expect(envelope.every(value => value >= 0 && value <= 1)).toBe(true)
})

it('places scored words on the waveform timeline', () => {
  const labels = layoutWaveformLabels([
    { text: 'The', start: 0, end: 0.2, tone: 'high' },
    { text: 'train', start: 0.2, end: 0.5, tone: 'mid' },
    { text: 'is', start: 0.5, end: 0.7, tone: 'low' },
    { text: 'late.', start: 0.7, end: 1, tone: 'high' },
  ], 1)
  expect(labels.map(label => label.text)).toEqual(['The', 'train', 'is', 'late.'])
  expect(labels[0].leftPct).toBeLessThan(labels[3].leftPct)
})
