export interface DialogueSpeakerTheme {
  id: string
  bubble: string
  name: string
  avatarBg: string
  pdfBubble: string
  pdfName: string
}

const THEMES: DialogueSpeakerTheme[] = [
  { id: 'sand', bubble: 'bg-[#f4e6d4] text-[#3f2a1d]', name: 'text-[#8a5a32]', avatarBg: '#f0c9a0', pdfBubble: '#f4e6d4', pdfName: '#8a5a32' },
  { id: 'sky', bubble: 'bg-[#dceaf6] text-[#1b3348]', name: 'text-[#1d4f7a]', avatarBg: '#b9d4ee', pdfBubble: '#dceaf6', pdfName: '#1d4f7a' },
  { id: 'sage', bubble: 'bg-[#e3efe4] text-[#234032]', name: 'text-[#2f6b45]', avatarBg: '#c5dfc8', pdfBubble: '#e3efe4', pdfName: '#2f6b45' },
  { id: 'clay', bubble: 'bg-[#f3e0dc] text-[#4a2c28]', name: 'text-[#8d4b42]', avatarBg: '#ebc4bc', pdfBubble: '#f3e0dc', pdfName: '#8d4b42' },
  { id: 'mist', bubble: 'bg-[#e7e6f2] text-[#2d2c45]', name: 'text-[#4d4b78]', avatarBg: '#cdcbe4', pdfBubble: '#e7e6f2', pdfName: '#4d4b78' },
  { id: 'olive', bubble: 'bg-[#ece8d4] text-[#3a3724]', name: 'text-[#6b6840]', avatarBg: '#ddd6b4', pdfBubble: '#ece8d4', pdfName: '#6b6840' },
]

const KNOWN_THEME: Record<string, number> = {
  emma: 0,
  alex: 0,
  a: 0,
  daniel: 1,
  ben: 1,
  b: 1,
}

function hashSpeaker(name: string) {
  let hash = 0
  for (const char of name) hash = (hash * 33 + char.charCodeAt(0)) >>> 0
  return hash
}

const KNOWN_AVATARS: Record<string, string> = {
  emma: '/dialogue-avatars/emma.png',
  daniel: '/dialogue-avatars/daniel.png',
  alex: '/dialogue-avatars/alex.png',
  ben: '/dialogue-avatars/ben.png',
  a: '/dialogue-avatars/a.png',
  b: '/dialogue-avatars/b.png',
}

const AVATAR_POOL = [
  '/dialogue-avatars/pool-01.png',
  '/dialogue-avatars/pool-02.png',
  '/dialogue-avatars/pool-03.png',
  '/dialogue-avatars/pool-04.png',
  '/dialogue-avatars/pool-05.png',
  '/dialogue-avatars/pool-06.png',
  '/dialogue-avatars/pool-07.png',
  '/dialogue-avatars/pool-08.png',
]

export function speakerAvatarSrc(name: string) {
  const key = name.trim().toLowerCase()
  return KNOWN_AVATARS[key] ?? AVATAR_POOL[hashSpeaker(key) % AVATAR_POOL.length]!
}

export function assignSpeakerThemes(speakers: string[]) {
  const assigned = new Map<string, DialogueSpeakerTheme>()
  const used = new Set<number>()

  for (const speaker of speakers) {
    const key = speaker.trim().toLowerCase()
    if (!key || assigned.has(speaker)) continue
    let index = KNOWN_THEME[key]
    if (index === undefined || used.has(index)) {
      index = hashSpeaker(key) % THEMES.length
      while (used.has(index) && used.size < THEMES.length) index = (index + 1) % THEMES.length
    }
    used.add(index)
    assigned.set(speaker, THEMES[index]!)
  }

  return assigned
}

export function speakerTheme(speaker: string, assigned?: Map<string, DialogueSpeakerTheme>) {
  return assigned?.get(speaker) ?? THEMES[KNOWN_THEME[speaker.trim().toLowerCase()] ?? hashSpeaker(speaker) % THEMES.length]!
}
