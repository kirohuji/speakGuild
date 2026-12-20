import { describe, expect, it } from 'vitest'
import { assignSpeakerThemes, speakerAvatarSrc } from '../dialogue-speaker'

describe('dialogue speaker themes', () => {
  it('gives Emma and Daniel different bubble colors', () => {
    const themes = assignSpeakerThemes(['Emma', 'Daniel', 'Emma'])
    expect(themes.get('Emma')?.id).not.toBe(themes.get('Daniel')?.id)
    expect(themes.get('Emma')?.bubble).toBeTruthy()
    expect(themes.get('Daniel')?.bubble).toBeTruthy()
  })

  it('maps known speakers onto local avatar images', () => {
    expect(speakerAvatarSrc('Emma')).toBe('/dialogue-avatars/emma.png')
    expect(speakerAvatarSrc('Daniel')).toBe('/dialogue-avatars/daniel.png')
    expect(speakerAvatarSrc('Unknown Guest')).toMatch(/^\/dialogue-avatars\/pool-0[1-8]\.png$/)
  })
})
