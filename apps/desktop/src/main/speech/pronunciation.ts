/**
 * Turns written text into the words a person would say.
 *
 * Every voice gets this first, so numbers, versions, times, file names and
 * initials are read the same way whichever one is speaking. The result is
 * plain words and punctuation; letters that are named one by one come out as
 * separate capitals ("P R"). How each word sounds is the next step's job:
 * `phonemes.ts` for the voice that needs phonemes, `respell` for the ones that
 * read spelling.
 */

const ones =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  )
const tens = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')

export function numberWords(n: number): string {
  if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER)
    throw new Error('Invalid spoken number.')
  n = Math.round(n)
  if (n < 0) return `minus ${numberWords(-n)}`
  if (n < 20) return ones[n]!
  if (n < 100) return tens[Math.floor(n / 10)]! + (n % 10 ? `-${ones[n % 10]!}` : '')
  if (n < 1000)
    return `${ones[Math.floor(n / 100)]!} hundred${n % 100 ? ` ${numberWords(n % 100)}` : ''}`
  for (const [size, name] of [
    [1e9, 'billion'],
    [1e6, 'million'],
    [1e3, 'thousand'],
  ] as const) {
    if (n >= size && n < 1e12)
      return `${numberWords(Math.floor(n / size))} ${name}${n % size ? ` ${numberWords(n % size)}` : ''}`
  }
  return digitWords(String(n))
}

function digitWords(digits: string): string {
  return [...digits].map((digit) => ones[Number(digit)]!).join(' ')
}

/** Leading zeros and anything too long to be a quantity are read digit by digit. */
function wholeWords(digits: string): string {
  if ((digits.length > 1 && digits.startsWith('0')) || digits.length > 12) return digitWords(digits)
  return numberWords(Number(digits))
}

/** "652" as people read a ticket or a room number: "six fifty-two". */
export function labelWords(digits: string): string {
  if (digits.startsWith('0') || digits.length < 3 || digits.length > 4) {
    return digits.length > 4 ? digitWords(digits) : wholeWords(digits)
  }
  const head = Number(digits.slice(0, -2))
  const tail = Number(digits.slice(-2))
  if (tail === 0) return numberWords(Number(digits))
  return `${numberWords(head)} ${tail < 10 ? `oh ${ones[tail]!}` : numberWords(tail)}`
}

function yearWords(year: number): string {
  if (year >= 2000 && year < 2010) return numberWords(year)
  const tail = year % 100
  const head = numberWords(Math.floor(year / 100))
  if (tail === 0) return `${head} hundred`
  return `${head} ${tail < 10 ? `oh ${ones[tail]!}` : numberWords(tail)}`
}

const IRREGULAR_ORDINALS: Record<string, string> = {
  one: 'first',
  two: 'second',
  three: 'third',
  five: 'fifth',
  eight: 'eighth',
  nine: 'ninth',
  twelve: 'twelfth',
}

function ordinalWords(n: number): string {
  return numberWords(n).replace(/[a-z]+$/, (last) => {
    const irregular = IRREGULAR_ORDINALS[last]
    if (irregular) return irregular
    return last.endsWith('y') ? `${last.slice(0, -1)}ieth` : `${last}th`
  })
}

function decimalWords(value: string): string {
  const [whole, fraction] = value.replace(/,/g, '').split('.')
  const said = wholeWords(whole || '0')
  return fraction ? `${said} point ${digitWords(fraction)}` : said
}

const MONTHS =
  'January February March April May June July August September October November December'.split(' ')
const MONTH = `(?:${MONTHS.join('|')}|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)`
const monthName = (short: string): string =>
  MONTHS.find((month) => month.startsWith(short.slice(0, 3))) ?? short

function timeWords(hour: string, minute: string): string {
  const said = numberWords(Number(hour))
  if (minute === '00') return Number(hour) > 12 || hour === '0' ? `${said} hundred` : said
  return `${said} ${minute.startsWith('0') ? `oh ${ones[Number(minute)]!}` : numberWords(Number(minute))}`
}

/** Units that follow a number. The first form is for exactly one. */
const UNITS: Record<string, [string, string]> = {
  ms: ['millisecond', 'milliseconds'],
  s: ['second', 'seconds'],
  sec: ['second', 'seconds'],
  secs: ['second', 'seconds'],
  min: ['minute', 'minutes'],
  mins: ['minute', 'minutes'],
  h: ['hour', 'hours'],
  hr: ['hour', 'hours'],
  hrs: ['hour', 'hours'],
  B: ['byte', 'bytes'],
  KB: ['kilobyte', 'kilobytes'],
  kB: ['kilobyte', 'kilobytes'],
  MB: ['megabyte', 'megabytes'],
  GB: ['gigabyte', 'gigabytes'],
  TB: ['terabyte', 'terabytes'],
  KiB: ['kilobyte', 'kilobytes'],
  MiB: ['megabyte', 'megabytes'],
  GiB: ['gigabyte', 'gigabytes'],
  Mbps: ['megabit per second', 'megabits per second'],
  Hz: ['hertz', 'hertz'],
  kHz: ['kilohertz', 'kilohertz'],
  MHz: ['megahertz', 'megahertz'],
  GHz: ['gigahertz', 'gigahertz'],
  px: ['pixel', 'pixels'],
  fps: ['frame per second', 'frames per second'],
  km: ['kilometer', 'kilometers'],
  cm: ['centimeter', 'centimeters'],
  mm: ['millimeter', 'millimeters'],
  kg: ['kilogram', 'kilograms'],
  k: ['thousand', 'thousand'],
  K: ['thousand', 'thousand'],
  M: ['million', 'million'],
  x: ['times', 'times'],
  '×': ['times', 'times'],
  '%': ['percent', 'percent'],
  '°C': ['degree Celsius', 'degrees Celsius'],
  '°F': ['degree Fahrenheit', 'degrees Fahrenheit'],
  '°': ['degree', 'degrees'],
}
const UNIT = Object.keys(UNITS)
  .sort((a, b) => b.length - a.length)
  .join('|')

const CURRENCY: Record<string, [string, string, string]> = {
  $: ['dollar', 'dollars', 'cents'],
  '€': ['euro', 'euros', 'cents'],
  '£': ['pound', 'pounds', 'pence'],
}
const SCALE: Record<string, string> = {
  k: 'thousand',
  K: 'thousand',
  m: 'million',
  M: 'million',
  b: 'billion',
  B: 'billion',
}

function moneyWords(sign: string, amount: string, scale: string | undefined): string {
  const [one, many, minor] = CURRENCY[sign]!
  if (scale) return `${decimalWords(amount)} ${SCALE[scale] ?? scale} ${many}`
  const [whole, fraction = ''] = amount.replace(/,/g, '').split('.')
  // "$0.0034" has no name in cents.
  if (fraction.length > 2) return `${decimalWords(amount)} ${many}`
  const units = Number(whole)
  const cents = Number(fraction.padEnd(2, '0'))
  const said = `${wholeWords(whole!)} ${units === 1 ? one : many}`
  if (!cents) return said
  const small = `${numberWords(cents)} ${cents === 1 && minor === 'cents' ? 'cent' : minor}`
  return units ? `${said} and ${small}` : small
}

/**
 * Names and terms that are not said the way they are written, as the words
 * people use. Matched whole and case-insensitively. Only exceptions belong
 * here: an ordinary word a voice does not know is handled by letter-to-sound.
 */
const SAID_AS: Record<string, string> = {
  github: 'git hub',
  gitlab: 'git lab',
  readme: 'read me',
  changelog: 'change log',
  oauth: 'oh auth',
  oauth2: 'oh auth two',
  json: 'jason',
  jsonl: 'jason L',
  yaml: 'yammel',
  toml: 'tommel',
  sql: 'sequel',
  mysql: 'my sequel',
  sqlite: 'sequel light',
  postgresql: 'post gress',
  postgres: 'post gress',
  nosql: 'no sequel',
  graphql: 'graph Q L',
  npm: 'N P M',
  npx: 'N P X',
  pnpm: 'P N P M',
  nginx: 'engine X',
  eslint: 'E S lint',
  vscode: 'V S code',
  macos: 'mac O S',
  ios: 'eye O S',
  ipados: 'eye pad O S',
  typescript: 'type script',
  javascript: 'java script',
  tsx: 'T S X',
  jsx: 'J S X',
  nodejs: 'node J S',
  'node.js': 'node J S',
  'next.js': 'next J S',
  'vue.js': 'view J S',
  vue: 'view',
  vite: 'veet',
  vitest: 'vee test',
  wasm: 'wazz um',
  webrtc: 'web R T C',
  websocket: 'web socket',
  websockets: 'web sockets',
  localhost: 'local host',
  openai: 'open A I',
  opencode: 'open code',
  chatgpt: 'chat G P T',
  deepseek: 'deep seek',
  worktree: 'work tree',
  worktrees: 'work trees',
  dropdown: 'drop down',
  tooltip: 'tool tip',
  monorepo: 'mono repo',
  regex: 'rej ex',
  sudo: 'soo doo',
  async: 'ay sink',
  gui: 'gooey',
  jpeg: 'jay peg',
  jpg: 'jay peg',
  saas: 'sass',
  wifi: 'why fye',
  'wi-fi': 'why fye',
  'e-mail': 'email',
  'ci/cd': 'C I C D',
  'ui/ux': 'U I U X',
  'i/o': 'I O',
  'and/or': 'and or',
  'w/': 'with',
  'w/o': 'without',
  'n/a': 'not applicable',
  'c++': 'C plus plus',
  'c#': 'C sharp',
}

/** Written in capitals but said as a word. */
const CAPS_WORDS = new Set(
  'RAM ROM SIM LAN WAN REST CRUD CORS ASCII NASA BIOS JAR ZIP DOM NOTE TODO OK LIMIT ASAP'.split(
    ' ',
  ),
)
const CAPS_SAID: Record<string, string> = {
  OK: 'okay',
  TODO: 'to do',
  ASCII: 'ask ee',
  CORS: 'cores',
  DOM: 'dom',
  ASAP: 'A S A P',
}
/** Capitals that are named letter by letter even though they also spell a word or a name. */
const CAPS_LETTERS = new Set(
  'AI API APIS CPU GPU NPU UI UX PR MR CI CD CLI ACP MCP SDK URL URI USB HTML CSS HTTP HTTPS SSH SSL TLS DNS IP TCP UDP VPN STT TTS LLM GPT AWS GCP PWA IDE PDF CSV XML SVG PNG ID IDS DB OS PC VM QA HR IT PM AM US UK EU TV RPC WS JS TS PHP JVM IDK FAQ RSS CMS CRM ERP KB MB GB TB SEO SMS GPS LTS EOL POC MVP KPI OKR ETA FYI TBD CEO CTO CFO DM RTF WER OCR NLP ML RL AR VR HD UHD LCD LED DIY'.split(
    ' ',
  ),
)

const ABBREVIATIONS: [RegExp, string][] = [
  [/\be\.g\.,?/gi, 'for example,'],
  [/\bi\.e\.,?/gi, 'that is,'],
  [/\betc\.(?=\s+[A-Z]|\s*$)/g, 'and so on.'],
  [/\betc\b\.?/gi, 'and so on'],
  [/\bvs\b(?!\s+code)\.?/gi, 'versus'],
  [/\bDr\.(?=\s)/g, 'Doctor'],
  [/\bMr\.(?=\s)/g, 'Mister'],
  [/\bMrs\.(?=\s)/g, 'Missus'],
  [/\bMs\.(?=\s)/g, 'Miz'],
  [/\bProf\.(?=\s)/g, 'Professor'],
  [/\bSt\.(?=\s+[A-Z])/g, 'Saint'],
  [/\bJr\b\.?/g, 'Junior'],
  [/\bSr\.(?=\s|$)/g, 'Senior'],
  [/\bapprox\.(?=\s)/gi, 'approximately'],
  [/\b[Nn]o\.\s*(?=\d)/g, 'number '],
  [/\bfig\.\s*(?=\d)/gi, 'figure '],
  [/\bIncl\.|\bincl\./g, 'including'],
  [/\b[Aa]\.[Mm]\.(?=\s+[A-Z]|\s*$)/g, 'A M.'],
  [/\b[Pp]\.[Mm]\.(?=\s+[A-Z]|\s*$)/g, 'P M.'],
  [/\ba\.m\.|\ba\.m\b/gi, 'A M'],
  [/\bp\.m\.|\bp\.m\b/gi, 'P M'],
]

/** A source file is named without its ending; a settings file keeps it, as people say it. */
const SOURCE_FILE =
  /\.(?:tsx?|jsx?|mjs|cjs|mts|cts|py|rs|go|java|kt|swift|cpp|hpp|cc|cs|rb|md|mdx)$/i
const FILE_NAME =
  /(?<![\w@./-])(\.?[A-Za-z_][\w-]*(?:\.[\w-]+)*\.(?:tsx?|jsx?|mjs|cjs|mts|cts|py|rs|go|java|kt|swift|cpp|hpp|cc|cs|rb|mdx?|json|jsonl|ya?ml|toml|css|html?|txt|lock|sh|ps1|sql|env|png|jpe?g|svg|gif|pdf|csv|zip|exe|dmg|log|ini|xml|wav|mp3|mp4))\b(?!\.?\w)/g

const letters = (word: string): string => [...word.toUpperCase()].join(' ')

function splitName(name: string): string {
  return name
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
}

function fileWords(name: string): string {
  const source = SOURCE_FILE.test(name)
  const hidden = name.startsWith('.')
  const stem = source ? name.replace(SOURCE_FILE, '') : name
  const parts = stem.split('.').filter(Boolean).map(splitName)
  return `${hidden ? 'dot ' : ''}${parts.join(' dot ')}`
}

const domainWords = (domain: string): string =>
  domain
    .replace(/^www\./i, '')
    .replace(/:\d+$/, '')
    .replace(/\./g, ' dot ')
    .replace(/-/g, ' ')

const word = (value: string): RegExp =>
  new RegExp(
    `(?<![\\w./-])${value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![\\w/]|[.-]\\w)`,
    'gi',
  )
const SAID_AS_RULES = Object.entries(SAID_AS)
  .sort(([a], [b]) => b.length - a.length)
  .map(([written, said]) => [word(written), said] as const)

export function normalizeSpeech(text: string): string {
  let said = text
    .normalize('NFKC')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/\u00ad|\u200b|\u200c|\u200d|\u200e|\u200f|\u2060|\ufe0f/gu, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s*[—―]\s*|[ \t]+[–-]{1,2}[ \t]+/g, ', ')
    .replace(/…/g, '...')
    .replace(/\s*(?:=>|->|[→⇒➜])\s*/g, ' to ')
    .replace(/[‐‑‒]/g, '-')

  // Addresses, before anything reads their dots and slashes.
  said = said
    .replace(
      /https?:\/\/([^/\s?#]+)[^\s]*?([.,!?;:)]*)(?=\s|$)/g,
      (_, domain: string, end: string) => {
        const trailing = /[.,!?;:)]+$/.exec(domain)?.[0] ?? ''
        return `${domainWords(domain.slice(0, domain.length - trailing.length))}${trailing}${end}`
      },
    )
    .replace(
      /\b([\w.+-]+)@([\w-]+(?:\.[\w-]+)+)\b/g,
      (_, user: string, domain: string) =>
        `${user.replace(/\./g, ' dot ').replace(/[_+-]/g, ' ')} at ${domainWords(domain)}`,
    )
    .replace(FILE_NAME, (name: string) => (SAID_AS[name.toLowerCase()] ? name : fileWords(name)))
    .replace(
      /(?<![\w.])((?:[a-z][a-z\d-]*\.)+(?:com|org|net|dev|app|ai|io|co))\b(?!\.\w)/g,
      (_, domain: string) => domainWords(domain),
    )
    .replace(/(?<=^|[\s("'])\.(?=[a-z]\w)/g, 'dot ')
  for (const [pattern, spoken] of ABBREVIATIONS) said = said.replace(pattern, spoken)
  for (const [pattern, spoken] of SAID_AS_RULES) said = said.replace(pattern, spoken)

  // Numbers, most specific first.
  said = said
    .replace(
      /\b(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/g,
      (_, year: string, month: string, day: string) =>
        `${MONTHS[Number(month) - 1]!} ${ordinalWords(Number(day))}, ${yearWords(Number(year))}`,
    )
    .replace(
      new RegExp(`\\b(${MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!:)`, 'g'),
      (_, month: string, day: string) => `${monthName(month)} ${ordinalWords(Number(day))}`,
    )
    .replace(
      new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH})\\b\\.?`, 'g'),
      (_, day: string, month: string) => `${ordinalWords(Number(day))} of ${monthName(month)}`,
    )
    .replace(
      /\b([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?\s*(?:([AaPp])[Mm]\b)?/g,
      (match, hour: string, minute: string, half: string | undefined) =>
        `${timeWords(hour, minute)}${half ? ` ${half.toUpperCase()} M` : ''}${/\s$/.test(match) ? ' ' : ''}`,
    )
    .replace(
      /\b(1[0-2]|[1-9])\s*([ap])m\b/gi,
      (_, hour: string, half: string) => `${numberWords(Number(hour))} ${half.toUpperCase()} M`,
    )
    .replace(
      /([$€£])(\d+(?:,\d{3})*(?:\.\d+)?)(?:\s?(k|K|m|M|b|B|thousand|million|billion)\b)?/g,
      (_, sign: string, amount: string, scale: string | undefined) =>
        moneyWords(sign, amount, scale),
    )
    // Versions: two or more dots, or a "v" in front.
    .replace(
      /\bv?(\d+(?:\.\d+){2,})(?:-([a-z]+)\.?(\d+)?)?/g,
      (_, version: string, tag?: string, n?: string) =>
        [version.split('.').map(wholeWords).join(' point '), tag, n && wholeWords(n)]
          .filter(Boolean)
          .join(' '),
    )
    .replace(
      /\bv(\d+(?:\.\d+)?)\b/g,
      (_, version: string) => `version ${version.split('.').map(wholeWords).join(' point ')}`,
    )
    .replace(
      /\b(PRs?|MRs?|[Ii]ssues?|[Pp]ull requests?|[Tt]ickets?|[Pp]orts?|[Rr]ooms?|[Ee]rrors?|HTTP)\s*#?(\d+)\b/g,
      (_, label: string, digits: string) => `${label} ${labelWords(digits)}`,
    )
    .replace(/(?<=^|[\s(])#(\d+)\b/g, (_, digits: string) => `number ${labelWords(digits)}`)
    .replace(/\b24\/7\b/g, 'twenty-four seven')
    .replace(
      /\b(\d+)\s*\/\s*(\d+)\b/g,
      (_, a: string, b: string) => `${wholeWords(a)} of ${wholeWords(b)}`,
    )
    .replace(/(?<=\d)\s*[–−]\s*(?=\d)|(?<=\b\d+)-(?=\d+\b(?!-))/g, ' to ')
    .replace(
      /\b(\d+)\s*[x×]\s*(\d+)\b/g,
      (_, a: string, b: string) => `${labelWords(a)} by ${labelWords(b)}`,
    )
    .replace(/\b(\d+)(?:st|nd|rd|th)\b/g, (_, digits: string) => ordinalWords(Number(digits)))
    .replace(
      new RegExp(`(?<![\\w.])(\\d+(?:,\\d{3})*(?:\\.\\d+)?)\\s?(${UNIT})(?![\\w°])`, 'g'),
      (match, amount: string, unit: string) => {
        // "2 M" with a space is far more often a letter than a unit.
        if (/\s/.test(match) && /^[BkKMx]$/.test(unit)) return match
        return `${decimalWords(amount)} ${UNITS[unit]![amount === '1' ? 0 : 1]}`
      },
    )
    .replace(/(?<![\w.,])((?:19|20)\d{2})(?![\w,.]*\d|%)/g, (_, year: string) =>
      yearWords(Number(year)),
    )
    .replace(/(?<=^|[\s("'])[-−](?=\d)/g, 'minus ')
    .replace(/\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g, (value) => ` ${decimalWords(value)} `)

  // Symbols between words.
  said = said
    .replace(/&/g, ' and ')
    .replace(/(?<=\w)\s*\+(?=\s|$)/g, ' plus')
    .replace(/\s\+\s*(?=\w)|(?<=\w)\+(?=\w)/g, ' plus ')
    .replace(/\s*(?:===?|=)\s*/g, ' equals ')
    .replace(/~\s*(?=\w)/g, 'about ')
    .replace(/(?<=\s|^)@(?=\w)/g, 'at ')
    .replace(/%/g, ' percent')
    .replace(/(?<=\w)\/(?=\w)/g, ' or ')
    .replace(/[\\/|<>{}[\]^*_`#~@]+/g, ' ')

  // Initials and joined-up names.
  said = said
    .replace(/\b[A-Za-z]*[a-z][A-Z][A-Za-z]*\b/g, splitName)
    .replace(/\b([A-Z]{2,})('?s)?\b/g, (match, caps: string, plural: string | undefined) => {
      if (plural === undefined && CAPS_LETTERS.has(caps)) return letters(caps)
      if (CAPS_WORDS.has(caps)) return `${CAPS_SAID[caps] ?? caps.toLowerCase()}${plural ?? ''}`
      if (CAPS_LETTERS.has(caps) || !/[AEIOUY]/.test(caps) || caps.length <= 3)
        return `${letters(caps)}${plural ? "'s" : ''}`
      // Longer capitals with vowels are emphasis (READY, DONE), not initials.
      return match.toLowerCase()
    })

  return said
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/,(?:\s*,)+/g, ',')
    .replace(/,([.!?])/g, '$1')
    .replace(/\(\s*\)/g, '')
    .trim()
}

/**
 * Voices that read spelling have no dictionary to correct. These are the few
 * words they get wrong, respelled the way they sound.
 */
const RESPELLED: [RegExp, string][] = [
  [/\bAria\b/gi, 'Ahria'],
  [/\bAri\b/gi, 'Ahree'],
]

export function respell(said: string): string {
  return RESPELLED.reduce((text, [pattern, spelling]) => text.replace(pattern, spelling), said)
}

/** What the cloud voice is sent. */
export function normalizeCloudSpeech(text: string): string {
  return respell(normalizeSpeech(text))
}
