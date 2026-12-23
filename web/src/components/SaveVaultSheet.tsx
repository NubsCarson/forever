import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { FileText, Image as ImageIcon, Upload } from 'lucide-react'
import { fileToBase64 } from '@/lib/crypto'
import type { AuthSessionView } from '@/lib/types'
import { OledSheet } from './OledSheet'

interface SaveVaultSheetProps {
  open: boolean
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
}

export function SaveVaultSheet({
  open,
  session,
  onOpenChange,
  onSaveItem,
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
      setError('Files up to 5 MB can be backed up in Vault.')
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
    if (!session || saving) return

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

  const canSave =
    !saving && (mode === 'note' ? noteBody.trim().length > 0 : pickedFile !== null)

  return (
    <OledSheet open={open} ariaLabel="Save to Vault" onOpenChange={onOpenChange} zIndexClass="z-50">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="mx-auto flex h-full w-full max-w-[600px] flex-col bg-black"
      >
        <header
          className="shrink-0 border-b border-[#2f3336] bg-black"
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
        >
          <div className="flex h-[52px] items-center justify-between gap-2 px-4">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="inline-flex min-h-[44px] items-center px-1 text-[16px] font-normal text-[#e7e9ea] transition-colors hover:text-white"
            >
              Cancel
            </button>

            <h2 className="truncate text-[17px] font-bold tracking-tight text-[#e7e9ea]">
              Save to Vault
            </h2>

            <button
              type="submit"
              disabled={!canSave}
              className="inline-flex min-h-[34px] items-center justify-center rounded-full bg-[#eff3f4] px-4 text-[14px] font-bold text-black transition-opacity hover:bg-white disabled:opacity-40"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </header>

        {saving && (
          <div
            role="progressbar"
            aria-label="Saving item to Vault"
            className="h-[2px] w-full shrink-0 overflow-hidden bg-[#2f3336]"
          >
            <div className="forever-progress-bar h-full w-2/5 bg-[#1d9bf0]" />
          </div>
        )}

        <div
          className="forever-scroller min-h-0 flex-1 overflow-y-auto px-4 pt-4"
          style={{ paddingBottom: 'max(2rem, env(safe-area-inset-bottom, 0px))' }}
        >
          <div className="flex flex-col gap-4">
            {/* 2-option segmented toggle */}
            <div
              className="grid grid-cols-2 gap-1 rounded-full border border-[#2f3336] bg-[#16181c] p-1"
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
                className={`inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-full text-[13.5px] font-semibold transition-colors ${
                  mode === 'note'
                    ? 'bg-[#eff3f4] text-black'
                    : 'text-[#71767b] hover:text-[#e7e9ea]'
                }`}
              >
                <FileText className="size-4" aria-hidden="true" />
                <span>Note</span>
              </button>
              <button
                type="button"
                aria-pressed={mode === 'photo'}
                onClick={() => {
                  setMode('photo')
                  setError(null)
                }}
                className={`inline-flex min-h-[36px] items-center justify-center gap-1.5 rounded-full text-[13.5px] font-semibold transition-colors ${
                  mode === 'photo'
                    ? 'bg-[#eff3f4] text-black'
                    : 'text-[#71767b] hover:text-[#e7e9ea]'
                }`}
              >
                <ImageIcon className="size-4" aria-hidden="true" />
                <span>Photo / File</span>
              </button>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={titleId} className="text-[13px] font-medium text-[#71767b]">
                Title
              </label>
              <input
                id={titleId}
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={mode === 'note' ? 'Recipe, memo, or keepsake' : 'Photo or document name'}
                className="min-h-[46px] w-full rounded-xl border border-[#2f3336] bg-[#16181c] px-3.5 text-[15px] text-[#e7e9ea] outline-none placeholder:text-[#71767b] focus:border-[#1d9bf0]"
              />
            </div>

            {mode === 'note' ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={noteId} className="text-[13px] font-medium text-[#71767b]">
                  Note
                </label>
                <textarea
                  id={noteId}
                  rows={7}
                  value={noteBody}
                  onChange={(e) => setNoteBody(e.target.value)}
                  placeholder="Write anything you never want to lose..."
                  className="w-full resize-none rounded-xl border border-[#2f3336] bg-[#16181c] px-3.5 py-3 text-[15px] leading-relaxed text-[#e7e9ea] outline-none placeholder:text-[#71767b] focus:border-[#1d9bf0]"
                />
              </div>
            ) : (
              <div className="flex flex-col gap-3">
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
                  className="flex min-h-[112px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-[#2f3336] bg-[#16181c] p-5 text-center transition-colors hover:border-[#71767b]"
                >
                  <Upload className="size-5 text-[#1d9bf0]" aria-hidden="true" />
                  <span className="max-w-full truncate text-[14px] font-semibold text-[#e7e9ea]">
                    {pickedFile ? pickedFile.name : 'Choose a photo or file'}
                  </span>
                  <span className="text-[12px] text-[#71767b]">
                    {pickedFile
                      ? `${Math.max(1, Math.round(pickedFile.size / 1024))} KB ready`
                      : 'Photos, PDFs, or files up to 5 MB'}
                  </span>
                </label>

                {previewDataUrl && (
                  <div className="overflow-hidden rounded-2xl border border-[#2f3336] bg-[#16181c]">
                    <img
                      src={previewDataUrl}
                      alt="Selected photo preview"
                      className="max-h-64 w-full object-cover"
                    />
                  </div>
                )}
              </div>
            )}

            {error && (
              <p role="alert" className="text-[13px] font-medium text-[#f4212e]">
                {error}
              </p>
            )}
          </div>
        </div>
      </form>
    </OledSheet>
  )
}
