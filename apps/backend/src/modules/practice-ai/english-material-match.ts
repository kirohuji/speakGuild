/**
 * Material coverage / generation checks must accept natural inflections.
 * A target stored as "build" is still practised by "built"; "buy" by "bought" or "buys".
 */

const IRREGULAR_LEMMA: Record<string, string> = {
  am: 'be', is: 'be', are: 'be', was: 'be', were: 'be', been: 'be', being: 'be',
  has: 'have', had: 'have', having: 'have',
  does: 'do', did: 'do', done: 'do', doing: 'do',
  goes: 'go', went: 'go', gone: 'go', going: 'go',
  got: 'get', gotten: 'get', getting: 'get',
  made: 'make', making: 'make',
  took: 'take', taken: 'take', taking: 'take',
  came: 'come', coming: 'come',
  saw: 'see', seen: 'see', seeing: 'see',
  gave: 'give', given: 'give', giving: 'give',
  knew: 'know', known: 'know', knowing: 'know',
  thought: 'think', thinking: 'think',
  told: 'tell', telling: 'tell',
  said: 'say', saying: 'say',
  found: 'find', finding: 'find',
  felt: 'feel', feeling: 'feel',
  left: 'leave', leaving: 'leave',
  kept: 'keep', keeping: 'keep',
  slept: 'sleep', sleeping: 'sleep',
  meant: 'mean', meaning: 'mean',
  met: 'meet', meeting: 'meet',
  built: 'build', building: 'build',
  bought: 'buy', buying: 'buy',
  brought: 'bring', bringing: 'bring',
  caught: 'catch', catching: 'catch',
  taught: 'teach', teaching: 'teach',
  fought: 'fight', fighting: 'fight',
  sought: 'seek', seeking: 'seek',
  heard: 'hear', hearing: 'hear',
  held: 'hold', holding: 'hold',
  lost: 'lose', losing: 'lose',
  paid: 'pay', paying: 'pay',
  sent: 'send', sending: 'send',
  spent: 'spend', spending: 'spend',
  stood: 'stand', standing: 'stand',
  understood: 'understand', understanding: 'understand',
  won: 'win', winning: 'win',
  wrote: 'write', written: 'write', writing: 'write',
  ran: 'run', running: 'run',
  sat: 'sit', sitting: 'sit',
  spoke: 'speak', spoken: 'speak', speaking: 'speak',
  broke: 'break', broken: 'break', breaking: 'break',
  chose: 'choose', chosen: 'choose', choosing: 'choose',
  drove: 'drive', driven: 'drive', driving: 'drive',
  ate: 'eat', eaten: 'eat', eating: 'eat',
  fell: 'fall', fallen: 'fall', falling: 'fall',
  forgot: 'forget', forgotten: 'forget', forgetting: 'forget',
  hid: 'hide', hidden: 'hide', hiding: 'hide',
  rode: 'ride', ridden: 'ride', riding: 'ride',
  rose: 'rise', risen: 'rise', rising: 'rise',
  shook: 'shake', shaken: 'shake', shaking: 'shake',
  sang: 'sing', sung: 'sing', singing: 'sing',
  swam: 'swim', swum: 'swim', swimming: 'swim',
  threw: 'throw', thrown: 'throw', throwing: 'throw',
  wore: 'wear', worn: 'wear', wearing: 'wear',
  began: 'begin', begun: 'begin', beginning: 'begin',
  drank: 'drink', drunk: 'drink', drinking: 'drink',
  flew: 'fly', flown: 'fly', flying: 'fly',
  grew: 'grow', grown: 'grow', growing: 'grow',
  laid: 'lay', laying: 'lay',
  led: 'lead', leading: 'lead',
  lit: 'light', lighting: 'light',
  sold: 'sell', selling: 'sell',
  shot: 'shoot', shooting: 'shoot',
  shut: 'shut',
  cut: 'cut', cutting: 'cut',
  hit: 'hit', hitting: 'hit',
  put: 'put', putting: 'put',
  let: 'let', letting: 'let',
  cost: 'cost', costing: 'cost',
  hurt: 'hurt', hurting: 'hurt',
  read: 'read', reading: 'read',
  spread: 'spread',
  became: 'become', becoming: 'become',
  withdrew: 'withdraw', withdrawn: 'withdraw',
  arose: 'arise', arisen: 'arise',
  awoke: 'awake', awoken: 'awake',
  bore: 'bear', born: 'bear', borne: 'bear',
  beat: 'beat', beaten: 'beat',
  bent: 'bend',
  bit: 'bite', bitten: 'bite',
  bled: 'bleed',
  blew: 'blow', blown: 'blow',
  crept: 'creep',
  dealt: 'deal',
  dug: 'dig',
  drew: 'draw', drawn: 'draw',
  fed: 'feed',
  fled: 'flee',
  forbade: 'forbid', forbidden: 'forbid',
  froze: 'freeze', frozen: 'freeze',
  hung: 'hang',
  knelt: 'kneel',
  leapt: 'leap', leaped: 'leap',
  lent: 'lend',
  mistook: 'mistake', mistaken: 'mistake',
  overcame: 'overcome',
  rang: 'ring', rung: 'ring',
  sank: 'sink', sunk: 'sink',
  shone: 'shine',
  spat: 'spit',
  sprang: 'spring', sprung: 'spring',
  stole: 'steal', stolen: 'steal',
  stuck: 'stick',
  stung: 'sting',
  stank: 'stink', stunk: 'stink',
  struck: 'strike',
  swore: 'swear', sworn: 'swear',
  swept: 'sweep',
  swung: 'swing',
  tore: 'tear', torn: 'tear',
  woke: 'wake', woken: 'wake',
  wept: 'weep',
  wound: 'wind',
};

function tokenizeEnglish(text: string): string[] {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .match(/[a-z]+(?:'[a-z]+)?|\d+/g) ?? [];
}

function looksInflected(word: string): boolean {
  if (IRREGULAR_LEMMA[word]) return true;
  if (/(?:ies|ied|ing|ed)$/.test(word) && word.length > 4) return true;
  if (/(?:ches|shes|xes|zes|sses)$/.test(word) && word.length > 4) return true;
  return /s$/.test(word) && !/(ss|us|is)$/.test(word) && word.length > 3;
}

export function lemmaEnglishWord(word: string): string {
  const normalized = word.toLowerCase().replace(/[’‘]/g, "'");
  const known = IRREGULAR_LEMMA[normalized];
  if (known) return known;
  if (/ies$/.test(normalized) && normalized.length > 4) return `${normalized.slice(0, -3)}y`;
  if (/ied$/.test(normalized) && normalized.length > 4) return `${normalized.slice(0, -3)}y`;
  if (/ing$/.test(normalized) && normalized.length > 5) {
    return normalized.slice(0, -3).replace(/([b-df-hj-np-tv-z])\1$/, '$1');
  }
  if (/ed$/.test(normalized) && normalized.length > 4) {
    return normalized.slice(0, -2).replace(/([b-df-hj-np-tv-z])\1$/, '$1');
  }
  if (/(?:ches|shes|xes|zes|sses)$/.test(normalized) && normalized.length > 4) {
    return normalized.slice(0, -2);
  }
  if (/s$/.test(normalized) && !/(ss|us|is)$/.test(normalized) && normalized.length > 3) {
    return normalized.slice(0, -1);
  }
  return normalized;
}

export function englishWordsMatch(left: string, right: string): boolean {
  const a = left.toLowerCase().replace(/[’‘]/g, "'");
  const b = right.toLowerCase().replace(/[’‘]/g, "'");
  if (!a || !b) return false;
  if (a === b) return true;
  const lemmaA = lemmaEnglishWord(a);
  const lemmaB = lemmaEnglishWord(b);
  if (lemmaA === lemmaB) return true;
  if ((looksInflected(a) || looksInflected(b)) && (lemmaA + 'e' === lemmaB || lemmaB + 'e' === lemmaA)) {
    return true;
  }
  return false;
}

function normalizeTargetWords(target: string): string[] {
  return String(target ?? '')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\[[^\]]*\]|\{[^}]*\}|<[^>]*>|_{2,}|\.{2,}/g, ' ')
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter((word) => word.length > 1);
}

/** Every content word of the target appears in the English text, allowing inflection. */
export function englishTextUsesTarget(text: string, target: string): boolean {
  const targetWords = normalizeTargetWords(target);
  if (!targetWords.length) return true;
  const textWords = tokenizeEnglish(text);
  return targetWords.every((targetWord) => textWords.some((word) => englishWordsMatch(word, targetWord)));
}

function normalizePhrase(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Exact phrase first; otherwise keep the same word order while allowing inflected forms. */
export function englishTextUsesPhrase(text: string, phrase: string): boolean {
  const normalizedPhrase = normalizePhrase(phrase);
  if (!normalizedPhrase) return false;
  const normalizedText = ` ${normalizePhrase(text)} `;
  if (normalizedText.includes(` ${normalizedPhrase} `)) return true;

  const phraseWords = tokenizeEnglish(normalizedPhrase);
  const textWords = tokenizeEnglish(text);
  if (!phraseWords.length || textWords.length < phraseWords.length) return false;

  let cursor = 0;
  for (const word of textWords) {
    if (englishWordsMatch(word, phraseWords[cursor])) cursor += 1;
    if (cursor === phraseWords.length) return true;
  }
  return false;
}
