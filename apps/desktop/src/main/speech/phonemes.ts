import type { LetterToSound } from './letter-to-sound'

/**
 * Words to phonemes for the Kokoro voice, in the alphabet it was trained on
 * (misaki's American English). Its engine can only look words up in a list and
 * spells out the rest, and that list says "the" as "thee" and "a" as "ay", so
 * the phonemes are worked out here and handed over instead.
 *
 * In order: the few exceptions below, the voice's own dictionary, the extra
 * names and words shipped with Ari, a regular ending on a known word, two
 * known words written as one, and finally letter-to-sound.
 */
const EXCEPTIONS: Record<string, string> = {
  ari: 'ˈɑɹi',
  aria: 'ˈɑɹiə',
  codex: 'kˈOdɛks',
  grok: 'ɡɹˈɑk',
  groq: 'ɡɹˈɑk',
  claude: 'klˈɔd',
  anthropic: 'ænθɹˈɑpɪk',
  kokoro: 'kəkˈɔɹO',
  gemini: 'ʤˈɛmənˌI',
  vercel: 'vəɹsˈɛl',
  priya: 'pɹˈijə',
  supabase: 'sˈupəbˌAs',
  // Spellings that `normalizeSpeech` writes for how something is said.
  yammel: 'jˈæməl',
  tommel: 'tˈɑməl',
  wazz: 'wˈɑz',
  gress: 'ɡɹˌɛs',
  veet: 'vˈit',
  vee: 'vˈi',
  rej: 'ɹˈɛʤ',
  fye: 'fˌI',
  // The dictionary has the adjective ("content with it"); people mean the noun.
  content: 'kˈɑntɛnt',
  data: 'dˈATə',
  of: 'ʌv',
  i: 'ˌI',
  an: 'ɐn',
  repo: 'ɹˈipO',
  okay: 'OkˈA',
}

const LETTERS: Record<string, string> = {
  A: 'A',
  B: 'bi',
  C: 'si',
  D: 'di',
  E: 'i',
  F: 'ɛf',
  G: 'ʤi',
  H: 'Aʧ',
  I: 'I',
  J: 'ʤA',
  K: 'kA',
  L: 'ɛl',
  M: 'ɛm',
  N: 'ɛn',
  O: 'O',
  P: 'pi',
  Q: 'kju',
  R: 'ɑɹ',
  S: 'ɛs',
  T: 'ti',
  U: 'ju',
  V: 'vi',
  W: 'dʌbᵊlju',
  X: 'ɛks',
  Y: 'wI',
  Z: 'zi',
}

/** Words said one way as an action and another as a thing. */
const AS_VERB: Record<string, string> = {
  record: 'ɹəkˈɔɹd',
  export: 'ɪkspˈɔɹt',
  object: 'əbʤˈɛkt',
  present: 'pɹəzˈɛnt',
  project: 'pɹəʤˈɛkt',
  conflict: 'kənflˈɪkt',
  permit: 'pəɹmˈɪt',
  separate: 'sˈɛpəɹˌAt',
  duplicate: 'dˈupləkˌAt',
  progress: 'pɹəɡɹˈɛs',
  close: 'klˈOz',
  live: 'lˈɪv',
}
const AS_NOUN: Record<string, string> = {
  import: 'ˈɪmpˌɔɹt',
  use: 'jˈus',
  excuse: 'ɪkskjˈus',
  estimate: 'ˈɛstəmət',
}
const BEFORE_VERB = new Set(
  "to will can could should would must might may i you we they please don't didn't doesn't can't won't not let's i'll we'll you'll and then".split(
    ' ',
  ),
)
const BEFORE_NOUN = new Set(
  'the a an this that each every no any its their my your our first last new data in of for good one'.split(
    ' ',
  ),
)
const AFTER_VERB = new Set('the it this that a an your my these those them all'.split(' '))
const HAVING = new Set(
  "have has had having i've you've we've they've been be was were is are being already just never haven't hasn't hadn't".split(
    ' ',
  ),
)

const VOWELS = /^[ˈˌ]*[AIOQWYaeiouæɐɑɒɔəɚɛɜɪʊʌᵊᵻ]/
const VOICELESS = 'ptkfθ'
const SIBILANT = 'szʃʒʧʤ'

function withS(phonemes: string): string {
  const last = phonemes.at(-1) ?? ''
  return phonemes + (SIBILANT.includes(last) ? 'ᵻz' : VOICELESS.includes(last) ? 's' : 'z')
}
function withEd(phonemes: string): string {
  const last = phonemes.at(-1) ?? ''
  if (last === 't') return `${phonemes.slice(0, -1)}Tᵻd`
  if (last === 'd') return `${phonemes}ᵻd`
  return phonemes + (VOICELESS.includes(last) || 'sʃʧ'.includes(last) ? 't' : 'd')
}

export function parseDictionary(text: string): Map<string, string> {
  const words = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const space = line.indexOf(' ')
    if (space <= 0) continue
    const word = line.slice(0, space)
    // The voice writes the soft "t" of "settings" with its own symbol.
    if (!words.has(word))
      words.set(
        word,
        line
          .slice(space + 1)
          .replace(/ /g, '')
          .replace(/ɾ/g, 'T')
          .replace(/ʔ/g, 't'),
      )
  }
  return words
}

interface Token {
  text: string
  kind: 'word' | 'letters' | 'mark'
  /** Whether white space came before it. */
  spaced: boolean
}

export class Phonemes {
  /** Words that had to be guessed from their spelling, newest last. */
  readonly guessed = new Set<string>()

  constructor(
    private readonly dictionary: ReadonlyMap<string, string>,
    private readonly sounds: LetterToSound,
  ) {}

  private lookup(word: string): string | undefined {
    return Object.hasOwn(EXCEPTIONS, word)
      ? EXCEPTIONS[word]
      : (this.dictionary.get(word) ?? this.sounds.words.get(word))
  }

  /** A regular ending on a word that is known without it. */
  private inflected(word: string): string | undefined {
    const stems = (ending: string): string[] => {
      const base = word.slice(0, -ending.length)
      return [
        base,
        `${base}e`,
        ...(base.at(-1) === base.at(-2) ? [base.slice(0, -1)] : []),
        ...(base.endsWith('i') ? [`${base.slice(0, -1)}y`] : []),
      ]
    }
    const find = (ending: string): string | undefined => {
      for (const stem of stems(ending)) {
        const found = stem.length > 1 ? this.lookup(stem) : undefined
        if (found) return found
      }
      return undefined
    }
    if (/'s$/.test(word)) {
      const stem = this.lookup(word.slice(0, -2))
      return stem && withS(stem)
    }
    if (word.length < 4) return undefined
    if (/[^s]s$/.test(word)) {
      const stem = this.lookup(word.slice(0, -1)) ?? (word.endsWith('es') ? find('es') : undefined)
      if (stem) return withS(stem)
    }
    if (word.endsWith('ed')) {
      const stem = find('ed')
      if (stem) return withEd(stem)
    }
    if (word.endsWith('ing') && word.length > 5) {
      const stem = find('ing')
      if (stem) return `${stem.replace(/t$/, 'T')}ɪŋ`
    }
    return undefined
  }

  /** "subagent" is "sub" and "agent". Short pieces parse by accident, so they do not count. */
  private compound(word: string): string | undefined {
    for (let cut = word.length - 4; cut >= 3; cut--) {
      const first = this.dictionary.get(word.slice(0, cut))
      const second = this.dictionary.get(word.slice(cut)) ?? this.inflected(word.slice(cut))
      if (first && second) return first + second.replace(/ˈ/, 'ˌ')
    }
    return undefined
  }

  /** One word on its own, whatever its neighbours. */
  word(written: string): string {
    const word = written.toLowerCase()
    const found = this.lookup(word) ?? this.inflected(word) ?? this.compound(word)
    if (found) return found
    this.guessed.add(written)
    const possessive = /'s$/i.test(written)
    const stem = possessive ? written.slice(0, -2) : written
    // The network learned capitals as names, which is how an unknown word usually comes.
    const sounds = this.sounds.guess(stem.length > 1 ? stem : stem.toLowerCase())
    return possessive ? withS(sounds) : sounds
  }

  private spelled(letters: string): string {
    const names = [...letters.replace(/'S$/i, '')].map((letter) => LETTERS[letter] ?? '')
    const said = names.map((name, at) => (at === names.length - 1 ? 'ˈ' : 'ˌ') + name).join('')
    return /'s$/i.test(letters) ? withS(said) : said
  }

  private inContext(tokens: Token[], at: number, next: string | undefined): string {
    const word = tokens[at]!.text.toLowerCase()
    const near = (step: number): string => {
      const token = tokens[at + step]
      return token?.kind === 'word' ? token.text.toLowerCase() : ''
    }
    const beforeVowel = next !== undefined && VOWELS.test(next)
    if (word === 'the') return beforeVowel ? 'ði' : 'ðə'
    if (word === 'a') return 'ɐ'
    if (word === 'to') return next === undefined ? 'tu' : beforeVowel ? 'tʊ' : 'tə'
    if (word === 'used' && near(1) === 'to' && !HAVING.has(near(-1))) return 'jˈust'
    if (word === 'read' && (HAVING.has(near(-1)) || HAVING.has(near(-2)))) return 'ɹˈɛd'
    if (word === 'live')
      return BEFORE_VERB.has(near(-1)) && near(1) !== '' && near(-1) !== 'and'
        ? AS_VERB.live!
        : 'lˈIv'
    if (Object.hasOwn(AS_VERB, word)) {
      const opens = at === 0 || tokens[at - 1]!.kind === 'mark'
      if (BEFORE_VERB.has(near(-1)) || (opens && AFTER_VERB.has(near(1)))) return AS_VERB[word]!
    }
    if (Object.hasOwn(AS_NOUN, word) && BEFORE_NOUN.has(near(-1)) && !AFTER_VERB.has(near(1)))
      return AS_NOUN[word]!
    return this.word(tokens[at]!.text)
  }

  /** Text from `normalizeSpeech` as one phoneme string. */
  say(text: string): string {
    const tokens: Token[] = []
    // A run of single capitals ("P R") is a set of initials; a lone "A" or "I" is a word.
    const pattern =
      /(\s*)(?:((?:[A-Z] )+[A-Z](?:'s)?(?![A-Za-z'])|[B-HJ-Z](?:'s)?(?![A-Za-z']))|([A-Za-z]+(?:'[A-Za-z]+)*'?)|([.,!?;:()"]+)|[^\s])/g
    const plain = text
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[øØ]/g, 'o')
    if (/\p{L}/u.test(plain.replace(/[A-Za-zßæœłđÆŁĐ]/g, '')))
      throw new Error('This voice reads English only. Choose Groq in Aria’s voice settings.')
    for (const match of plain.replace(/ß/g, 'ss').replace(/ł/g, 'l').matchAll(pattern)) {
      const [, space, letters, word, mark] = match
      const spaced = Boolean(space) || /[^\s\w]/.test(plain[match.index! - 1] ?? '')
      if (letters) tokens.push({ text: letters.replace(/ /g, ''), kind: 'letters', spaced })
      else if (word) tokens.push({ text: word.replace(/'$/, ''), kind: 'word', spaced })
      else if (mark) tokens.push({ text: mark, kind: 'mark', spaced: Boolean(space) })
      // A hyphen or a stray symbol only separates words.
      else if (tokens.length) tokens.push({ text: '', kind: 'mark', spaced: false })
    }
    const said: string[] = []
    let next: string | undefined
    // Backwards, because "the" and "to" depend on the sound that follows them.
    for (let at = tokens.length - 1; at >= 0; at--) {
      const token = tokens[at]!
      if (token.kind === 'mark') {
        if (token.text) {
          said.unshift((token.spaced && /^[("]/.test(token.text) ? ' ' : '') + token.text)
          next = undefined
        }
        continue
      }
      const sounds =
        token.kind === 'letters' ? this.spelled(token.text) : this.inContext(tokens, at, next)
      next = sounds
      const previous = tokens[at - 1]
      said.unshift((previous && !/[("]$/.test(previous.text) ? ' ' : '') + sounds)
    }
    return said.join('').replace(/\s+/g, ' ').trim()
  }
}
