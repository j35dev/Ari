import { randomInt } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  CHAT_ID_PREFIX,
  isChatProjectId,
  LOOSE_GROUP_NAME,
  LOOSE_PROJECT_ID,
} from '@ari/contracts/loose'

const SUFFIX = 'abcdefghjkmnpqrstuvwxyz23456789'

/** A folder made for a chat that is about to start. */
export interface NewChatFolder {
  projectId: string
  path: string
  /** Takes the folder away again when the chat could not be created. */
  discard(): Promise<void>
}

/**
 * Where chat folders go, best place first: the person's Documents, which
 * OneDrive may hold, then their home folder, then Ari's own data when Windows
 * refuses both.
 */
export function chatRoots(places: {
  documents: string | null
  home: string
  userData: string
}): string[] {
  const roots = [
    ...(places.documents ? [join(places.documents, 'Ari', 'Chats')] : []),
    join(places.home, 'Documents', 'Ari', 'Chats'),
    join(places.home, 'OneDrive', 'Documents', 'Ari', 'Chats'),
    join(places.home, 'Ari', 'Chats'),
    join(places.userData, 'chats'),
  ]
  return [...new Set(roots)]
}

function slug(now: Date): string {
  const two = (value: number): string => String(value).padStart(2, '0')
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
  const suffix = Array.from({ length: 4 }, () => SUFFIX[randomInt(SUFFIX.length)]).join('')
  return `${day}-${suffix}`
}

/**
 * The folders of chats that have no project (`@ari/contracts/loose`). The id
 * alone names the folder, so nothing is registered and nothing has to be
 * remembered across restarts.
 */
export class ChatFolders {
  readonly #roots: () => readonly string[]

  constructor(roots: () => readonly string[]) {
    this.#roots = roots
  }

  /** The folders Ari made for chats, wherever Documents has pointed over time. */
  existingRoots(): string[] {
    return this.#roots().filter((root) => existsSync(root))
  }

  /** The `hidden` resolver of the project store: a chat's folder by its id. */
  resolve(projectId: string): { path: string; name: string } | null {
    if (!isChatProjectId(projectId)) return null
    const roots = this.#roots()
    const name = projectId.slice(CHAT_ID_PREFIX.length)
    // Documents can move, to OneDrive for one, after a chat was started.
    const root = roots.find((candidate) => existsSync(join(candidate, name))) ?? roots[0]
    return root ? { path: join(root, name), name: LOOSE_GROUP_NAME } : null
  }

  async create(now: Date = new Date()): Promise<NewChatFolder> {
    let refused: unknown = null
    for (const root of this.#roots()) {
      try {
        await mkdir(root, { recursive: true })
        for (;;) {
          const name = slug(now)
          const path = join(root, name)
          try {
            // Exclusive, so two chats started together never share a folder.
            await mkdir(path)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
            throw error
          }
          return {
            projectId: `${CHAT_ID_PREFIX}${name}`,
            path,
            discard: () => this.removeEmpty(`${CHAT_ID_PREFIX}${name}`),
          }
        }
      } catch (error) {
        refused = error
      }
    }
    throw new Error(
      'Ari could not make a folder for this chat. Check that you can save files in Documents, then try again.',
      { cause: refused },
    )
  }

  /** A chat's folder, made again when someone tidied it away. */
  async ensure(projectId: string): Promise<string | null> {
    const chat = this.resolve(projectId)
    if (!chat) return null
    await mkdir(chat.path, { recursive: true }).catch(() => undefined)
    return chat.path
  }

  /** Clears up after a deleted chat. A folder with anything in it is the person's to keep. */
  async removeEmpty(projectId: string): Promise<void> {
    const chat = this.resolve(projectId)
    if (chat) await rmdir(chat.path).catch(() => undefined)
  }
}

/** Runs `create` in the folder it needs: a fresh one for a new chat, else the project named. */
export async function withChatFolder<T>(
  chats: Pick<ChatFolders, 'create'> | undefined,
  projectId: string,
  create: (projectId: string) => Promise<T>,
): Promise<T> {
  if (projectId !== LOOSE_PROJECT_ID) return create(projectId)
  if (!chats) throw new Error('This computer cannot start a chat without a project.')
  const folder = await chats.create()
  try {
    return await create(folder.projectId)
  } catch (error) {
    await folder.discard()
    throw error
  }
}
