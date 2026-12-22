import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { FileText, Image as ImageIcon, Upload, X } from 'lucide-react'
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import { fileToBase64 } from '@/lib/crypto'
import type { AuthSessionView } from '@/lib/types'

interface SaveVaultSheetProps {
  open: boolean
  inline?: boolean
  session: AuthSessionView | null
  onOpenChange: (open: boolean) => void
  onSaveItem: (params: {
    kind: 'note' | 'photo' | 'file'
    title: string
    mime?: string
    textContent?: string
    dataBase64?: string
    fileName?: string
  }) => Promise<void>
  onNeedAuth: () => void
}

export function SaveVaultSheet({
  open,
  inline = false,
  session,
  onOpenChange,
  onSaveItem,
  onNeedAuth,
}: SaveVaultSheetProps) {
  const titleId = useId()
  const noteId = useId()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [mode, setMode] = useState<'note' | 'photo'>('note')
  const [title, setTitle] = useState('')
  const [noteBody, setNoteBody] = useState('')
  const [pickedFile, setPickedFile] = useState<File | null>(null)
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) {
      setError(null)
    }
  }, [open])

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null
    setError(null)
    if (!file) {
      setPickedFile(null)
      setPreviewDataUrl(null)
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Files up to 5 MB can be backed up in local preview.')
      return
    }
    setPickedFile(file)
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, ''))
    }
    if (file.type.startsWith('image/')) {
      const reader = new FileReader()
      reader.onload = () =>
        setPreviewDataUrl(typeof reader.result === 'string' ? reader.result : null)
      reader.readAsDataURL(file)
    } else {
      setPreviewDataUrl(null)
    }
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!session) {
      onOpenChange(false)
      onNeedAuth()
      return
    }

    setError(null)

    if (mode === 'note') {
      if (!noteBody.trim()) {
        setError('Add a note before saving to your Vault.')
        return
      }
      setSaving(true)
      try {
        await onSaveItem({
          kind: 'note',
          title: title.trim() || 'Untitled Note',
          mime: 'text/plain; charset=utf-8',
          textContent: noteBody.trim(),
        })
        setTitle('')
        setNoteBody('')
        onOpenChange(false)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not save this note right now.')
      } finally {
        setSaving(false)
      }
      return
    }

    if (!pickedFile) {
      setError('Choose a photo or file to back up.')
      return
    }

    setSaving(true)
    try {
      const dataBase64 = await fileToBase64(pickedFile)
      const kind = pickedFile.type.startsWith('image/') ? 'photo' : 'file'
      await onSaveItem({
        kind,
        title: title.trim() || pickedFile.name,
        fileName: pickedFile.name,
        mime: pickedFile.type || 'application/octet-stream',
        dataBase64,
      })
      setTitle('')
      setPickedFile(null)
      setPreviewDataUrl(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this file right now.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <GlassDialog open={open} onOpenChange={onOpenChange} modal={inline ? 'trap-focus' : true}>
      <GlassDialogContent
        inline={inline}
        className="w-[min(24.5rem,calc(100%-1.5rem))] gap-3 rounded-[28px] px-4 pt-4 pb-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <GlassDialogTitle className="text-[17px] leading-tight font-semibold tracking-tight">
              Save to Vault
            </GlassDialogTitle>
            <GlassDialogDescription className="mt-0.5 text-[12px] leading-snug opacity-65">
              Keep private notes, photos, and files permanently.
            </GlassDialogDescription>
          </div>
          <button
            type="button"
            aria-label="Close save sheet"
            onClick={() => onOpenChange(false)}
            className="inline-flex min-h-[38px] min-w-[38px] shrink-0 items-center justify-center rounded-full bg-current/8 transition-colors hover:bg-current/14"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        {/* Clean 2-option segmented toggle */}
        <div
          className="grid grid-cols-2 gap-1 rounded-full bg-current/8 p-1"
          role="group"
          aria-label="Vault item type"
        >
          <button
            type="button"
            aria-pressed={mode === 'note'}
            onClick={() => {
              setMode('note')
              setError(null)
            }}
            className={`inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-full text-[13px] font-medium transition-colors ${
              mode === 'note'
                ? 'bg-neutral-950 text-white shadow-xs dark:bg-white dark:text-neutral-950'
                : 'opacity-70 hover:opacity-100'
            }`}
          >
            <FileText className="size-3.5" aria-hidden="true" />
            <span>Note</span>
          </button>
          <button
            type="button"
            aria-pressed={mode === 'photo'}
            onClick={() => {
              setMode('photo')
              setError(null)
            }}
            className={`inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-full text-[13px] font-medium transition-colors ${
              mode === 'photo'
                ? 'bg-neutral-950 text-white shadow-xs dark:bg-white dark:text-neutral-950'
                : 'opacity-70 hover:opacity-100'
            }`}
          >
            <ImageIcon className="size-3.5" aria-hidden="true" />
            <span>Photo / File</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-col gap-2.5 overflow-y-auto">
          <div className="flex flex-col gap-1">
            <label htmlFor={titleId} className="text-[12px] font-medium opacity-70">
              Title
            </label>
            <input
              id={titleId}
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={mode === 'note' ? 'Recipe, memo, or keepsake' : 'Photo or document name'}
              className="min-h-[42px] w-full rounded-xl border border-current/14 bg-current/[0.04] px-3 text-[14px] outline-none placeholder:opacity-55 focus:border-current/35"
            />
          </div>

          {mode === 'note' ? (
            <div className="flex flex-col gap-1">
              <label htmlFor={noteId} className="text-[12px] font-medium opacity-70">
                Note
              </label>
              <textarea
                id={noteId}
                rows={4}
                value={noteBody}
                onChange={(e) => setNoteBody(e.target.value)}
                placeholder="Write anything you never want to lose..."
                className="w-full resize-none rounded-xl border border-current/14 bg-current/[0.04] px-3 py-2.5 text-[14px] leading-relaxed outline-none placeholder:opacity-55 focus:border-current/35"
              />
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,.pdf,.txt,.md,.json,.mp3,.mp4"
                onChange={handleFileChange}
                className="visually-hidden"
                id={`${titleId}-file`}
              />
              <label
                htmlFor={`${titleId}-file`}
                className="flex min-h-[86px] cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-current/25 bg-current/[0.03] p-4 text-center transition-colors hover:border-current/45"
              >
                <Upload className="size-4 opacity-70" aria-hidden="true" />
                <span className="text-[13px] font-medium">
                  {pickedFile ? pickedFile.name : 'Choose a photo or file'}
                </span>
                <span className="text-[11px] opacity-65">
                  {pickedFile
                    ? `${Math.max(1, Math.round(pickedFile.size / 1024))} KB ready`
                    : 'Photos, PDFs, or notes up to 5 MB'}
                </span>
              </label>

              {previewDataUrl && (
                <div className="overflow-hidden rounded-xl border border-current/12 bg-current/[0.04]">
                  <img
                    src={previewDataUrl}
                    alt="Selected photo preview"
                    className="max-h-40 w-full object-cover"
                  />
                </div>
              )}
            </div>
          )}

          {saving && (
            <div
              role="progressbar"
              aria-label="Saving item to Vault"
              className="h-1 w-full overflow-hidden rounded-full bg-current/10"
            >
              <div className="forever-progress-bar h-full w-2/5 rounded-full bg-current" />
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-xl bg-rose-500/12 px-3 py-2 text-[12px] font-medium text-rose-600 dark:text-rose-300"
            >
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={saving}
            className="mt-1 inline-flex min-h-[44px] w-full items-center justify-center rounded-full bg-neutral-950 px-5 text-[14px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:bg-white dark:text-neutral-950"
          >
            {saving ? 'Saving...' : 'Save Permanently'}
          </button>
        </form>
      </GlassDialogContent>
    </GlassDialog>
  )
}
