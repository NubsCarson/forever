import { useEffect, useId, useState, type FormEvent } from 'react'
import {
  ArrowLeft,
  Ban,
  Check,
  ChevronRight,
  Copy,
  CreditCard,
  Download,
  FileText,
  Globe,
  Lock,
  RotateCcw,
  User,
} from 'lucide-react'
import {
  exportEncryptedKeyBackup,
  getConfiguredGatewayUrls,
  getCustomGatewayUrl,
  isStaticOnChainMode,
  setCustomGatewayUrl,
} from '@/lib/api'
import type { AuthSessionView, BillingUsageResponse, EncryptedKeyBackup } from '@/lib/types'
import { OledSheet } from './OledSheet'
import { UserAvatar } from './UserAvatar'

interface SettingsDialogProps {
  open: boolean
  session: AuthSessionView | null
  usage: BillingUsageResponse | null
  blockedHandles: string[]
  staticMode?: boolean
  onOpenEditProfile: () => void
  onOpenBilling: () => void
  onOpenTerms: () => void
  onUnblockHandle: (handle: string) => Promise<void>
  onGatewayChanged?: () => Promise<void>
  onSignOut: () => Promise<void>
  onOpenChange: (open: boolean) => void
}

function formatGatewayHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).host
  } catch {
    return rawUrl
  }
}

function triggerBackupDownload(backup: EncryptedKeyBackup, handle: string) {
  const cleanHandle = handle.replace(/^@+/, '').replace(/[^a-zA-Z0-9._-]/g, '') || 'account'
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `forever-recovery-backup-${cleanHandle}.json`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function SettingsDialog({
  open,
  session,
  usage,
  blockedHandles,
  staticMode,
  onOpenEditProfile,
  onOpenBilling,
  onOpenTerms,
  onUnblockHandle,
  onGatewayChanged,
  onSignOut,
  onOpenChange,
}: SettingsDialogProps) {
  const passphraseId = useId()
  const gatewayInputId = useId()
  const [subview, setSubview] = useState<'main' | 'backup' | 'blocked' | 'network'>('main')
  const [unblockingHandle, setUnblockingHandle] = useState<string | null>(null)
  const [passphrase, setPassphrase] = useState('')
  const [downloading, setDownloading] = useState(false)
  const [backupFile, setBackupFile] = useState<EncryptedKeyBackup | null>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [signingOut, setSigningOut] = useState(false)
  const [gatewayInput, setGatewayInput] = useState('')
  const [gatewayPool, setGatewayPool] = useState<string[]>(() => getConfiguredGatewayUrls())
  const [hasCustomGateway, setHasCustomGateway] = useState<boolean>(() =>
    Boolean(getCustomGatewayUrl()),
  )
  const [savingGateway, setSavingGateway] = useState(false)
  const [gatewayError, setGatewayError] = useState<string | null>(null)
  const [gatewaySavedNotice, setGatewaySavedNotice] = useState<string | null>(null)

  const inStaticMode = staticMode ?? isStaticOnChainMode()

  useEffect(() => {
    if (open) {
      const custom = getCustomGatewayUrl()
      setGatewayInput(custom ?? '')
      setHasCustomGateway(Boolean(custom))
      setGatewayPool(getConfiguredGatewayUrls())
      setGatewayError(null)
      setGatewaySavedNotice(null)
      return
    }
    setSubview('main')
    setPassphrase('')
    setBackupFile(null)
    setCopied(false)
    setError(null)
  }, [open])

  const handleSaveGateway = async (event: FormEvent) => {
    event.preventDefault()
    if (savingGateway) return
    setGatewayError(null)
    setGatewaySavedNotice(null)
    setSavingGateway(true)
    try {
      const trimmed = gatewayInput.trim()
      setCustomGatewayUrl(trimmed.length > 0 ? trimmed : null)
      const updatedCustom = getCustomGatewayUrl()
      setGatewayInput(updatedCustom ?? '')
      setHasCustomGateway(Boolean(updatedCustom))
      setGatewayPool(getConfiguredGatewayUrls())
      if (onGatewayChanged) {
        await onGatewayChanged()
      }
      setGatewaySavedNotice(updatedCustom ? 'Preferred gateway saved' : 'Default gateways restored')
    } catch (err) {
      setGatewayError(err instanceof Error ? err.message : 'Unable to update gateway URL.')
    } finally {
      setSavingGateway(false)
    }
  }

  const handleResetGateway = async () => {
    if (savingGateway) return
    setGatewayError(null)
    setGatewaySavedNotice(null)
    setSavingGateway(true)
    try {
      setCustomGatewayUrl(null)
      setGatewayInput('')
      setHasCustomGateway(false)
      setGatewayPool(getConfiguredGatewayUrls())
      if (onGatewayChanged) {
        await onGatewayChanged()
      }
      setGatewaySavedNotice('Default gateways restored')
    } finally {
      setSavingGateway(false)
    }
  }

  const handleDownloadBackup = async (event: FormEvent) => {
    event.preventDefault()
    if (!session || downloading) return
    if (passphrase.trim().length < 8) {
      setError('Choose a backup password with at least 8 characters.')
      return
    }
    setError(null)
    setDownloading(true)
    try {
      const res = await exportEncryptedKeyBackup(passphrase.trim())
      setBackupFile(res.encryptedBackup)
      triggerBackupDownload(res.encryptedBackup, session.handle)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create recovery backup right now.')
    } finally {
      setDownloading(false)
    }
  }

  const handleCopyBackup = async () => {
    if (!backupFile) return
    try {
      await navigator.clipboard.writeText(JSON.stringify(backupFile, null, 2))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2400)
    } catch {
      // ignore clipboard errors
    }
  }

  const handleUnblockClick = async (handle: string) => {
    if (unblockingHandle) return
    setUnblockingHandle(handle)
    setError(null)
    try {
      await onUnblockHandle(handle)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to unblock account right now.')
    } finally {
      setUnblockingHandle(null)
    }
  }

  const handleSignOutClick = async () => {
    if (signingOut) return
    setSigningOut(true)
    try {
      await onSignOut()
      onOpenChange(false)
    } finally {
      setSigningOut(false)
    }
  }

  const planSubtitle = usage?.isSubscribed
    ? `${usage.planName} · ${usage.usagePercent}% monthly usage`
    : 'Forever Membership · $4.99/mo'

  return (
    <OledSheet open={open} ariaLabel="Settings" onOpenChange={onOpenChange}>
      <div className="flex h-full w-full flex-col bg-black">
        {/* Sticky header */}
        <header
          className="shrink-0 border-b border-[#2f3336] bg-black"
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
        >
          <div className="flex h-[52px] items-center gap-2 px-2">
            <button
              type="button"
              onClick={() => {
                if (subview !== 'main') {
                  setSubview('main')
                  setError(null)
                } else {
                  onOpenChange(false)
                }
              }}
              aria-label={subview !== 'main' ? 'Back to Settings' : 'Close Settings'}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-[#e7e9ea] transition-colors hover:bg-[#16181c]"
            >
              <ArrowLeft className="size-5" aria-hidden="true" />
            </button>

            <h2 className="min-w-0 truncate text-[18px] font-bold tracking-tight text-[#e7e9ea]">
              {subview === 'backup'
                ? 'Recovery Backup'
                : subview === 'blocked'
                  ? 'Blocked accounts'
                  : subview === 'network'
                    ? 'Content Gateway'
                    : 'Settings'}
            </h2>
          </div>
        </header>

        {/* Scrollable body */}
        <div
          className="forever-scroller min-h-0 flex-1 overflow-y-auto"
          style={{ paddingBottom: 'max(2rem, env(safe-area-inset-bottom, 0px))' }}
        >
          {subview === 'main' ? (
            <div className="flex flex-col">
              <div className="divide-y divide-[#2f3336] border-b border-[#2f3336]">
                {/* Account */}
                <button
                  type="button"
                  onClick={onOpenEditProfile}
                  className="flex min-h-[68px] w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#16181c]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {session ? (
                      <UserAvatar
                        src={session.avatarUrl}
                        name={session.displayName}
                        size="md"
                        className="size-10 shrink-0"
                      />
                    ) : (
                      <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-[#16181c] text-[#71767b]">
                        <User className="size-5" aria-hidden="true" />
                      </span>
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-[15px] font-semibold text-[#e7e9ea]">Account</p>
                      <p className="mt-0.5 truncate text-[13px] text-[#71767b]">
                        {session ? `${session.displayName} · ${session.handle}` : 'Edit profile'}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="size-5 shrink-0 text-[#71767b]" aria-hidden="true" />
                </button>

                {/* Subscription & Usage */}
                <button
                  type="button"
                  onClick={onOpenBilling}
                  className="flex min-h-[68px] w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#16181c]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-[#16181c] text-[#e7e9ea]">
                      <CreditCard className="size-[18px]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[15px] font-semibold text-[#e7e9ea]">
                        Subscription & Usage
                      </p>
                      <p className="mt-0.5 truncate text-[13px] text-[#71767b]">{planSubtitle}</p>
                    </div>
                  </div>
                  <ChevronRight className="size-5 shrink-0 text-[#71767b]" aria-hidden="true" />
                </button>

                {/* Recovery Backup */}
                <button
                  type="button"
                  onClick={() => {
                    setError(null)
                    setSubview('backup')
                  }}
                  className="flex min-h-[68px] w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#16181c]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-[#16181c] text-[#e7e9ea]">
                      <Download className="size-[18px]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[15px] font-semibold text-[#e7e9ea]">
                        Recovery Backup
                      </p>
                      <p className="mt-0.5 truncate text-[13px] text-[#71767b]">
                        Download an encrypted account backup file
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="size-5 shrink-0 text-[#71767b]" aria-hidden="true" />
                </button>

                {/* Blocked accounts */}
                <button
                  type="button"
                  onClick={() => {
                    setError(null)
                    setSubview('blocked')
                  }}
                  className="flex min-h-[68px] w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#16181c]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-[#16181c] text-[#e7e9ea]">
                      <Ban className="size-[18px]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[15px] font-semibold text-[#e7e9ea]">
                        Blocked accounts
                      </p>
                      <p className="mt-0.5 truncate text-[13px] text-[#71767b]">
                        {blockedHandles.length === 0
                          ? 'No blocked accounts'
                          : `${blockedHandles.length} blocked ${blockedHandles.length === 1 ? 'account' : 'accounts'}`}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="size-5 shrink-0 text-[#71767b]" aria-hidden="true" />
                </button>

                {/* Terms & Community Guidelines */}
                <button
                  type="button"
                  onClick={onOpenTerms}
                  className="flex min-h-[68px] w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#16181c]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-[#16181c] text-[#e7e9ea]">
                      <FileText className="size-[18px]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[15px] font-semibold text-[#e7e9ea]">
                        Terms & Community Guidelines
                      </p>
                      <p className="mt-0.5 truncate text-[13px] text-[#71767b]">
                        Safety rules, reporting, and moderation policy
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="size-5 shrink-0 text-[#71767b]" aria-hidden="true" />
                </button>

                {/* Content Gateway (tucked into Network subview) */}
                <button
                  type="button"
                  onClick={() => {
                    setError(null)
                    setSubview('network')
                  }}
                  className="flex min-h-[68px] w-full items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#16181c]"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-[#16181c] text-[#e7e9ea]">
                      <Globe className="size-[18px]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-[15px] font-semibold text-[#e7e9ea]">
                        Content Gateway
                      </p>
                      <p className="mt-0.5 truncate text-[13px] text-[#71767b]">
                        {formatGatewayHost(gatewayPool[0] ?? 'https://gateway.solanainternet.com')}
                        {inStaticMode ? ' · Direct Mode' : ''}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="size-5 shrink-0 text-[#71767b]" aria-hidden="true" />
                </button>

                {/* Privacy */}
                <div className="flex items-start gap-3 px-4 py-4">
                  <span className="mt-0.5 inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-[#16181c] text-[#e7e9ea]">
                    <Lock className="size-[18px]" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[15px] font-semibold text-[#e7e9ea]">Privacy</p>
                      <span className="shrink-0 text-[12px] font-semibold text-[#00ba7c]">
                        Always On
                      </span>
                    </div>
                    <p className="mt-1 text-[13px] leading-snug text-[#71767b]">
                      Private Likes are always enabled. Posts you like are visible only to you, and
                      direct messages stay encrypted on your device.
                    </p>
                  </div>
                </div>
              </div>

              {/* Sign Out */}
              {session && (
                <div className="mt-6 border-y border-[#2f3336]">
                  <button
                    type="button"
                    disabled={signingOut}
                    onClick={() => void handleSignOutClick()}
                    className="flex min-h-[52px] w-full items-center px-4 text-left text-[15px] font-semibold text-[#f4212e] transition-colors hover:bg-[#f4212e]/10 disabled:opacity-50"
                  >
                    {signingOut ? 'Signing out...' : 'Sign Out'}
                  </button>
                </div>
              )}
            </div>
          ) : subview === 'network' ? (
            <div className="flex flex-col gap-4 px-4 pt-5">
              <p className="text-[14px] leading-relaxed text-[#71767b]">
                Forever loads permanent feeds and media from redundant IQ gateways with automatic
                failover. You can optionally set a preferred gateway URL below.
              </p>

              <div className="flex flex-wrap gap-1.5">
                {gatewayPool.map((gw, idx) => (
                  <span
                    key={gw}
                    className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] font-medium ${
                      idx === 0
                        ? 'border-[#1d9bf0]/50 bg-[#1d9bf0]/15 text-[#e7e9ea]'
                        : 'border-[#2f3336] bg-[#16181c] text-[#71767b]'
                    }`}
                  >
                    <span className="truncate">{formatGatewayHost(gw)}</span>
                  </span>
                ))}
              </div>

              <form onSubmit={(e) => void handleSaveGateway(e)} className="flex flex-col gap-2.5">
                <label htmlFor={gatewayInputId} className="text-[13px] font-medium text-[#e7e9ea]">
                  Preferred gateway URL (optional)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id={gatewayInputId}
                    type="url"
                    value={gatewayInput}
                    onChange={(e) => {
                      setGatewayInput(e.target.value)
                      setGatewayError(null)
                      setGatewaySavedNotice(null)
                    }}
                    placeholder={gatewayPool[0] ?? 'https://gateway.iqlabs.dev'}
                    className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-[#2f3336] bg-[#16181c] px-3.5 text-[14px] text-[#e7e9ea] outline-none placeholder:text-[#71767b] focus:border-[#1d9bf0]"
                  />
                  <button
                    type="submit"
                    disabled={savingGateway}
                    className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-full bg-[#eff3f4] px-4 text-[13.5px] font-bold text-black transition-opacity hover:bg-white disabled:opacity-45"
                  >
                    {savingGateway ? 'Saving...' : 'Save'}
                  </button>
                  {hasCustomGateway && (
                    <button
                      type="button"
                      disabled={savingGateway}
                      onClick={() => void handleResetGateway()}
                      aria-label="Reset IQ Gateway URL to default pool"
                      className="inline-flex size-[44px] shrink-0 items-center justify-center rounded-full border border-[#2f3336] bg-black text-[#e7e9ea] transition-colors hover:border-[#71767b] hover:bg-[#16181c] disabled:opacity-45"
                    >
                      <RotateCcw className="size-4" aria-hidden="true" />
                    </button>
                  )}
                </div>

                {gatewayError && (
                  <p role="alert" className="text-[12.5px] font-medium text-[#f4212e]">
                    {gatewayError}
                  </p>
                )}
                {gatewaySavedNotice && (
                  <p role="status" className="text-[12.5px] font-medium text-[#00ba7c]">
                    {gatewaySavedNotice}
                  </p>
                )}
              </form>
            </div>
          ) : subview === 'blocked' ? (
            <div className="flex flex-col">
              {error && (
                <p role="alert" className="px-4 pt-4 text-[13px] font-medium text-[#f4212e]">
                  {error}
                </p>
              )}
              {blockedHandles.length === 0 ? (
                <div className="px-6 py-14 text-center">
                  <p className="text-[15px] font-bold text-[#e7e9ea]">No blocked accounts</p>
                  <p className="mt-1 text-[13px] text-[#71767b]">
                    Accounts you block are hidden from your feed, replies, videos, and messages.
                  </p>
                </div>
              ) : (
                <ul role="list" className="divide-y divide-[#2f3336] border-b border-[#2f3336]">
                  {blockedHandles.map((handle) => (
                    <li
                      key={handle}
                      className="flex min-h-[60px] items-center justify-between gap-3 px-4 py-3"
                    >
                      <span className="truncate text-[15px] font-semibold text-[#e7e9ea]">
                        {handle}
                      </span>
                      <button
                        type="button"
                        disabled={unblockingHandle === handle}
                        onClick={() => void handleUnblockClick(handle)}
                        className="inline-flex min-h-[34px] shrink-0 items-center justify-center rounded-full border border-[#2f3336] bg-black px-3.5 text-[13px] font-bold text-[#e7e9ea] transition-colors hover:border-[#71767b] hover:bg-[#16181c] disabled:opacity-45"
                      >
                        {unblockingHandle === handle ? 'Unblocking...' : 'Unblock'}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <form
              onSubmit={(e) => void handleDownloadBackup(e)}
              className="flex flex-col gap-4 px-4 pt-5"
            >
              <p className="text-[14px] leading-relaxed text-[#71767b]">
                Protect your backup file with a password you will remember. Save the downloaded file
                somewhere safe in case you switch devices.
              </p>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={passphraseId} className="text-[13px] font-medium text-[#e7e9ea]">
                  Backup password
                </label>
                <input
                  id={passphraseId}
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="At least 8 characters"
                  autoComplete="new-password"
                  className="min-h-[48px] w-full rounded-xl border border-[#2f3336] bg-[#16181c] px-3.5 text-[15px] text-[#e7e9ea] outline-none placeholder:text-[#71767b] focus:border-[#1d9bf0]"
                />
              </div>

              {error && (
                <p role="alert" className="text-[13px] font-medium text-[#f4212e]">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={downloading || passphrase.trim().length < 8}
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-[#eff3f4] px-5 text-[15px] font-bold text-black transition-opacity hover:bg-white disabled:opacity-40"
              >
                <Download className="size-4" aria-hidden="true" />
                <span>{downloading ? 'Preparing backup...' : 'Download Backup'}</span>
              </button>

              {backupFile && (
                <div className="rounded-2xl border border-[#2f3336] bg-[#16181c] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[#00ba7c]">
                      <Check className="size-4" aria-hidden="true" />
                      <span>Backup ready</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyBackup()}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-full border border-[#2f3336] bg-black px-3 text-[12px] font-semibold text-[#e7e9ea] transition-colors hover:border-[#71767b]"
                    >
                      <Copy className="size-3.5" aria-hidden="true" />
                      <span>{copied ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                  <p className="mt-1.5 text-[13px] leading-snug text-[#71767b]">
                    Your encrypted recovery file has been downloaded. Keep both the file and your
                    password in a safe place.
                  </p>
                </div>
              )}
            </form>
          )}
        </div>
      </div>
    </OledSheet>
  )
}
