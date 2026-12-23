// Capture-only pictures and files, made here so no real one is in the repo.
import { fileKindOf } from '@ari/ui/file-kinds'

const PIECE = 384 * 1024

/** A shop page drawn on a canvas, before and after the change the chat is about. */
function shot(width: number, height: number, after: boolean): Uint8Array {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const c = canvas.getContext('2d')!
  const u = width / 100
  const paint = (fill: string, x: number, y: number, w: number, h: number, r = 0): void => {
    c.fillStyle = fill
    c.beginPath()
    c.roundRect(x * u, y * u, w * u, h * u, r * u)
    c.fill()
  }
  const words = (text: string, x: number, y: number, size: number, fill = '#20242b'): void => {
    c.fillStyle = fill
    c.font = `600 ${size * u}px sans-serif`
    c.fillText(text, x * u, y * u)
  }
  paint('#f7f5f0', 0, 0, 100, height / u)
  words('Corner Shop', 5, 9, 4.4)
  paint(after ? '#2f6b4f' : '#b9b6ae', 78, 4.6, 17, 6.6, 1.4)
  words('Basket', 81.6, 9, 3, '#ffffff')
  const columns = width > height ? 4 : 2
  const cell = 90 / columns
  const rows = Math.ceil((height / u - 18) / (cell * 1.25))
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++) {
      const x = 5 + column * cell
      const y = 18 + row * cell * (after ? 1.25 : 1.12)
      const hue = (row * 71 + column * 47) % 360
      paint(`hsl(${hue} 32% 74%)`, x, y, cell - 3, cell * (after ? 0.86 : 0.7), after ? 2 : 0)
      paint(`hsl(${hue} 34% 55%)`, x + cell * 0.3, y + cell * 0.2, cell * 0.32, cell * 0.36, 8)
      words(['Tea', 'Plums', 'Bread', 'Honey', 'Pears'][(row + column) % 5]!, x, y + cell, 2.8)
    }
  return bytesOf(canvas.toDataURL('image/png').split(',')[1]!)
}
function bytesOf(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}
const text = (value: string): Uint8Array => new TextEncoder().encode(value)

const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 420 595]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 58>>stream
BT /F1 24 Tf 48 520 Td (Shop launch plan) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
`
const NOTES = `# Launch notes

The product grid is **1.8 seconds** faster on a phone.

## What changed

- Pictures are sized before they are sent
- The basket button is easier to see
- Prices no longer jump while the page loads

| Page | Before | After |
| --- | --- | --- |
| Home | 3.1 s | 1.3 s |
| Basket | 2.2 s | 1.1 s |

\`\`\`sh
pnpm --filter shop build
\`\`\`
`
const CSV = `Product,Sold,Income,Returned\n${[
  'Green tea',
  'Plums',
  'Rye bread',
  'Honey',
  'Pears',
  'Oat biscuits',
  'Olive oil',
]
  .flatMap((name, row) =>
    ['small', 'large'].map(
      (size, at) =>
        `"${name}, ${size}",${412 - row * 37 + at * 11},${(1290.4 - row * 101.7).toFixed(2)},${(row * 3) % 5}`,
    ),
  )
  .join('\n')}\n`
const PAGE = `<!doctype html><html><head><title>Shop</title><style>body{font:17px/1.5 system-ui;margin:0;padding:24px;color:#1f2a24;background:#eef3ec}h1{font-size:26px;margin:0 0 8px}button{font:inherit;padding:12px 18px;border:0;border-radius:12px;background:#2f6b4f;color:#fff}</style><link rel="stylesheet" href="https://example.com/a.css"></head><body><h1>Corner Shop</h1><p id="out">Nothing yet.</p><button onclick="out.textContent='Added one box of tea.'">Add tea</button><script>try{out.textContent='Keys in reach: '+Object.keys(localStorage).length}catch(e){out.textContent='This page is on its own.'}</script></body></html>`

const made = new Map<string, Uint8Array>()
function contents(path: string): Uint8Array | null {
  const held = made.get(path)
  if (held !== undefined) return held
  const name = path.split('/').at(-1)!
  const bytes =
    name === 'grid-before.png'
      ? shot(900, 1600, false)
      : name === 'grid-after.png'
        ? shot(900, 1600, true)
        : name === 'grid-desktop.png'
          ? shot(1600, 1000, true)
          : name === 'launch-plan.pdf'
            ? text(PDF)
            : name === 'launch-notes.md'
              ? text(NOTES)
              : name === 'sales.csv'
                ? text(CSV)
                : name === 'preview.html'
                  ? text(PAGE)
                  : name === 'ProductGrid.tsx'
                    ? text(CODE)
                    : name === 'photos.zip'
                      ? new Uint8Array(6_400_000)
                      : null
  if (bytes !== null) made.set(path, bytes)
  return bytes
}
const CODE = `import { sized } from '../lib/pictures'

export function ProductGrid({ products }: { products: Product[] }) {
  return (
    <ul className="grid grid-cols-2 gap-3">
      {products.map((product) => (
        <li key={product.id}>
          <img {...sized(product.picture, 320)} alt={product.name} loading="lazy" />
          <p>{product.name}</p>
        </li>
      ))}
    </ul>
  )
}
`

function base64(bytes: Uint8Array): string {
  let out = ''
  for (let at = 0; at < bytes.length; at += 0x8000)
    out += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(out)
}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

export async function readMedia(op: string, args: Record<string, unknown>): Promise<unknown> {
  const lag = Number(new URLSearchParams(location.search).get('piece') ?? 60)
  await wait(lag)
  if (op === 'attachments.read')
    return {
      attachment: {
        id: args['attachmentId'],
        name: 'IMG_2041.png',
        mimeType: 'image/png',
        size: 1,
        dataBase64: base64(contents('grid-before.png')!),
      },
      error: null,
    }
  const path = String(args['path'])
  const bytes = contents(path)
  if (bytes === null) return { file: null, error: 'This file is no longer on your computer.' }
  const offset = Number(args['offset'] ?? 0)
  const end = Math.min(bytes.length, offset + PIECE)
  return {
    file: {
      name: path.split('/').at(-1),
      mimeType: fileKindOf(path).mime,
      size: bytes.length,
      modifiedAt: 1,
      offset,
      dataBase64: base64(bytes.subarray(offset, end)),
      nextOffset: end < bytes.length ? end : null,
    },
    error: null,
  }
}

export function mediaMessages(now: number): object[] {
  const file = (entry: object | object[]): string =>
    `\n\n\`\`\`ari-file\n${JSON.stringify(entry)}\n\`\`\`\n\n`
  return [
    {
      id: 'm-u',
      role: 'user',
      createdAt: now - 900_000,
      parts: [
        { type: 'image', attachmentId: 'photo-1', name: 'IMG_2041.png', mimeType: 'image/png' },
        { type: 'text', text: 'The product grid looks cramped on my phone. Can you fix it?' },
      ],
    },
    {
      id: 'm-a',
      role: 'assistant',
      createdAt: now - 600_000,
      parts: [
        {
          type: 'text',
          text: `The pictures have room now, and the basket button stands out.${file({ path: 'out/grid-after.png', title: 'Product grid, after' })}The plan for the launch is ready too.${file([{ path: 'out/launch-plan.pdf' }, { path: 'out/launch-notes.md' }, { path: 'out/sales.csv', title: 'Sales by product' }])}`,
        },
      ],
    },
    {
      id: 'm-u2',
      role: 'user',
      createdAt: now - 500_000,
      parts: [{ type: 'text', text: 'And on a computer?' }],
    },
    {
      id: 'm-a2',
      role: 'assistant',
      createdAt: now - 400_000,
      parts: [
        {
          type: 'text',
          text: `Four across, same spacing.${file({ path: 'out/grid-desktop.png', title: 'Product grid on a computer' })}${file([{ path: 'out/preview.html', title: 'Try it' }, { path: 'src/ProductGrid.tsx' }, { path: 'out/photos.zip' }, { path: 'out/gone.pdf' }])}`,
        },
      ],
    },
  ]
}
