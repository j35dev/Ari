import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { FileText, Plus, Trash2, Upload } from 'lucide-react'
import { BOT_KNOWLEDGE_MAX_FILES, type BotKnowledgeFile } from '@ari/contracts/bots'
import { cx, primaryButton, quietButton, rowAction } from '../../lib/recipes'
import { rpc } from '../../lib/rpc'
import { osFilePath } from '../composer/drag-file'
import { SETTINGS_FIELD_CLASS } from '../settings/SettingsSection'
import { errorText } from './bots-store'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Reference files in a bot's `knowledge/` folder (resumes, brand docs, SOPs,
 * notes). Bots see the index automatically and read any file when relevant.
 */
export function BotKnowledgeCard({ botId }: { botId: string }) {
  const [files, setFiles] = useState<BotKnowledgeFile[]>([])
  const [addingNote, setAddingNote] = useState(false)
  const [noteName, setNoteName] = useState('')
  const [noteBody, setNoteBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const picker = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try {
      setFiles(await rpc.invoke('bots.knowledge.list', { botId }))
    } catch (reason) {
      setError(errorText(reason))
    }
  }, [botId])

  useEffect(() => {
    void load()
  }, [load])

  async function attachFile(file: File): Promise<void> {
    setError(null)
    setBusy(true)
    try {
      const path = osFilePath(file)
      if (path && path !== file.name) {
        setFiles(await rpc.invoke('bots.knowledge.addFile', { botId, path }))
      } else {
        const text = await file.text()
        setFiles(
          await rpc.invoke('bots.knowledge.addNote', { botId, name: file.name, content: text }),
        )
      }
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  async function saveNote(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!noteName.trim() || busy) return
    setError(null)
    setBusy(true)
    try {
      const next = await rpc.invoke('bots.knowledge.addNote', {
        botId,
        name: noteName.trim(),
        content: noteBody,
      })
      setFiles(next)
      setNoteName('')
      setNoteBody('')
      setAddingNote(false)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  async function remove(name: string): Promise<void> {
    setError(null)
    try {
      setFiles(await rpc.invoke('bots.knowledge.remove', { botId, name }))
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  const full = files.length >= BOT_KNOWLEDGE_MAX_FILES

  return (
    <div className="divide-y divide-border">
      {files.length === 0 && !addingNote ? (
        <p className="px-4 py-3 text-[13px] text-fg-subtle">
          Drop reference files here — resumes, brand guides, SOPs or notes. The bot reads them when
          needed without filling up its memory.
        </p>
      ) : null}

      {files.map((file) => (
        <div key={file.name} className="group flex items-start gap-2.5 px-4 py-2.5">
          <FileText
            size={14}
            strokeWidth={1.8}
            aria-hidden
            className="mt-0.5 shrink-0 text-fg-subtle"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="truncate text-sm font-medium text-fg">{file.name}</span>
              <span className="shrink-0 text-xs tabular-nums text-fg-subtle">
                {formatBytes(file.size)}
              </span>
            </div>
            {file.excerpt ? (
              <p className="mt-0.5 line-clamp-1 text-xs text-fg-subtle">{file.excerpt}</p>
            ) : null}
          </div>
          <button
            type="button"
            aria-label={`Remove ${file.name}`}
            onClick={() => void remove(file.name)}
            className={cx(
              rowAction,
              'opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100',
            )}
          >
            <Trash2 size={13} strokeWidth={1.8} aria-hidden />
          </button>
        </div>
      ))}

      {addingNote ? (
        <form onSubmit={(event) => void saveNote(event)} className="flex flex-col gap-2 px-4 py-3">
          <input
            aria-label="Note name"
            value={noteName}
            onChange={(event) => setNoteName(event.target.value)}
            placeholder="brand-voice.md"
            maxLength={120}
            className={cx(SETTINGS_FIELD_CLASS, 'w-full')}
          />
          <textarea
            aria-label="Note content"
            value={noteBody}
            onChange={(event) => setNoteBody(event.target.value)}
            placeholder="Write or paste reference context for this bot…"
            rows={4}
            className={cx(SETTINGS_FIELD_CLASS, 'h-auto w-full resize-y py-2 leading-5')}
          />
          <div className="flex justify-end gap-1.5">
            <button type="button" onClick={() => setAddingNote(false)} className={quietButton}>
              Cancel
            </button>
            <button type="submit" disabled={!noteName.trim() || busy} className={primaryButton}>
              Save note
            </button>
          </div>
        </form>
      ) : null}

      {error ? (
        <p role="status" className="px-4 py-2 text-xs text-danger">
          {error}
        </p>
      ) : null}

      <div className="flex items-center gap-2 px-4 py-2">
        <input
          ref={picker}
          type="file"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) void attachFile(file)
            event.target.value = ''
          }}
        />
        <button
          type="button"
          disabled={full || busy}
          onClick={() => picker.current?.click()}
          className={cx(quietButton, 'h-7 px-2 text-xs')}
        >
          <Upload size={13} strokeWidth={1.8} aria-hidden />
          Add file
        </button>
        <button
          type="button"
          disabled={full || busy}
          onClick={() => setAddingNote(true)}
          className={cx(quietButton, 'h-7 px-2 text-xs')}
        >
          <Plus size={13} strokeWidth={1.8} aria-hidden />
          Write note
        </button>
        <span className="ml-auto text-xs tabular-nums text-fg-subtle">
          {files.length}/{BOT_KNOWLEDGE_MAX_FILES}
        </span>
      </div>
    </div>
  )
}
