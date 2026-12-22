import { useEffect, useId, useState, type FormEvent } from 'react'
import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  Copy,
  KeyRound,
  LogOut,
  Moon,
  ShieldAlert,
  ShieldCheck,
  Sun,
  Terminal,
  X,
} from 'lucide-react'
import { GlassButton } from '@/components/liquid-glass'
import {
  GlassDialog,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogTitle,
} from '@/components/liquid-glass/glass-dialog'
import {
  evaluateStewardGuard,
  exportEncryptedKeyBackup,
  fetchAccountAdvanced,
} from '@/lib/api'
import type { ColorSchemePreference, ResolvedColorScheme } from '@/lib/theme'
import type {
  AccountAdvancedResponse,
  AuthSessionView,
  EncryptedKeyBackup,
  StewardEvaluateResponse,
} from '@/lib/types'

interface SettingsDialogProps {
  open: boolean
  inline?: boolean
  session: AuthSessionView | null
  themePreference: ColorSchemePreference
  systemScheme: ResolvedColorScheme
  onThemePreferenceChange: (pref: ColorSchemePreference) => void
  onSignOut: () => Promise<void>
  onOpenOnboarding: () => void
  onOpenChange: (open: boolean) => void
}

export function SettingsDialog({
  open,
  inline = false,
  session,
  themePreference,
  systemScheme,
  onThemePreferenceChange,
  onSignOut,
  onOpenOnboarding,
  onOpenChange,
}: SettingsDialogProps) {
  const passphraseId = useId()
  const [view, setView] = useState<'main' | 'hood'>('main')
  const [advanced, setAdvanced] = useState<AccountAdvancedResponse | null>(null)
  const [loadingHood, setLoadingHood] = useState(false)
  const [hoodError, setHoodError] = useState<string | null>(null)

  const [guardResult, setGuardResult] = useState<StewardEvaluateResponse | null>(null)
  const [testingGuard, setTestingGuard] = useState(false)

  const [passphrase, setPassphrase] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportedBackup, setExportedBackup] = useState<EncryptedKeyBackup | null>(null)
  const [copiedBackup, setCopiedBackup] = useState(false)

  useEffect(() => {
    if (!open) {
      setView('main')
      setGuardResult(null)
      setExportedBackup(null)
      setPassphrase('')
      setHoodError(null)
    }
  }, [open])

  const loadUnderTheHood = async () => {
    setView('hood')
    if (!session) return
    setLoadingHood(true)
    setHoodError(null)
    try {
      const data = await fetchAccountAdvanced()
      setAdvanced(data)
    } catch (err) {
      setHoodError(err instanceof Error ? err.message : 'Unable to load technical inspection.')
    } finally {
      setLoadingHood(false)
    }
  }

  const handleTestPolicyGuard = async () => {
    setTestingGuard(true)
    setHoodError(null)
    try {
      const { data } = await evaluateStewardGuard({
        action: 'unauthorized_transfer_probe',
        programId: '11111111111111111111111111111111',
        lamportsTransfer: 25000000,
      })
      setGuardResult(data)
      const refreshed = await fetchAccountAdvanced()
      setAdvanced(refreshed)
    } catch (err) {
      setHoodError(err instanceof Error ? err.message : 'Policy test failed.')
    } finally {
      setTestingGuard(false)
    }
  }

  const handleExportEncrypted = async (event: FormEvent) => {
    event.preventDefault()
    if (passphrase.trim().length < 8) {
      setHoodError('Enter a passphrase with at least 8 characters for encrypted export.')
      return
    }
    setExporting(true)
    setHoodError(null)
    try {
      const res = await exportEncryptedKeyBackup(passphrase.trim())
      setExportedBackup(res.encryptedBackup)
      const refreshed = await fetchAccountAdvanced()
      setAdvanced(refreshed)
    } catch (err) {
      setHoodError(err instanceof Error ? err.message : 'Encrypted key export failed.')
    } finally {
      setExporting(false)
    }
  }

  const handleCopyBackup = async () => {
    if (!exportedBackup) return
    try {
      await navigator.clipboard.writeText(JSON.stringify(exportedBackup, null, 2))
      setCopiedBackup(true)
      window.setTimeout(() => setCopiedBackup(false), 2500)
    } catch {
      // ignore clipboard restrictions
    }
  }

  return (
    <GlassDialog open={open} onOpenChange={onOpenChange} modal={inline ? 'trap-focus' : true}>
      <GlassDialogContent
        inline={inline}
        className="w-[min(25rem,calc(100%-1.5rem))] gap-3 rounded-[34px] px-5 pt-5 pb-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {view === 'hood' && (
              <button
                type="button"
                aria-label="Back to Settings"
                onClick={() => setView('main')}
                className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-current/8 hover:bg-current/14"
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
              </button>
            )}
            <GlassDialogTitle className="truncate text-[18px] font-bold">
              {view === 'main' ? 'Settings' : 'Under the Hood (Steward & Solana)'}
            </GlassDialogTitle>
          </div>
          <button
            type="button"
            aria-label="Close Settings"
            onClick={() => onOpenChange(false)}
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-current/8 hover:bg-current/14"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <GlassDialogDescription className="mt-0 text-[13px] opacity-75">
          {view === 'main'
            ? 'Manage your appearance, profile, and optional advanced inspection.'
            : 'Optional developer inspection for your managed Steward policy vault, Solana allowlist, and Ed25519 audit trail.'}
        </GlassDialogDescription>

        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-0.5">
          {view === 'main' ? (
            <>
              {/* Account card */}
              <div className="rounded-2xl border border-current/12 bg-current/[0.04] p-3.5">
                {session ? (
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        aria-hidden="true"
                        className="flex size-10 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-[14px] font-semibold text-white dark:bg-white dark:text-neutral-950"
                      >
                        {session.handle.replace('@', '').slice(0, 1).toUpperCase()}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-[15px] font-bold">{session.displayName}</p>
                        <p className="truncate text-[12px] opacity-70">
                          {session.handle} · Signed in with {session.provider}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        void onSignOut().then(() => onOpenChange(false))
                      }}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-rose-500/12 px-3 text-[12px] font-semibold text-rose-600 hover:bg-rose-500/20 dark:text-rose-300"
                    >
                      <LogOut className="size-3.5" aria-hidden="true" />
                      <span>Sign out</span>
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[13px] font-medium">Not signed in yet</p>
                    <GlassButton
                      size="sm"
                      material="tinted"
                      onClick={() => {
                        onOpenChange(false)
                        onOpenOnboarding()
                      }}
                      className="bg-[#0071e3] text-white"
                    >
                      Sign in
                    </GlassButton>
                  </div>
                )}
              </div>

              {/* 3-State Appearance Selector per Modern Web Guidance */}
              <div className="rounded-2xl border border-current/12 bg-current/[0.04] p-3.5">
                <p className="text-[13px] font-bold">Appearance</p>
                <div className="mt-2 grid grid-cols-3 gap-2" role="radiogroup" aria-label="Color theme">
                  {(
                    [
                      { id: 'system', label: `System (${systemScheme})` },
                      { id: 'light', label: 'Light' },
                      { id: 'dark', label: 'Dark' },
                    ] as const
                  ).map((opt) => {
                    const active = themePreference === opt.id
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => onThemePreferenceChange(opt.id)}
                        className={`flex min-h-[44px] flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2 text-[11px] font-semibold transition-colors ${
                          active
                            ? 'border-[#0071e3] bg-[#0071e3] text-white'
                            : 'border-current/12 bg-current/[0.04] hover:border-current/25'
                        }`}
                      >
                        {opt.id === 'light' && <Sun className="size-3.5" aria-hidden="true" />}
                        {opt.id === 'dark' && <Moon className="size-3.5" aria-hidden="true" />}
                        <span className="text-center leading-tight">{opt.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Under the Hood disclosure */}
              <button
                type="button"
                onClick={() => void loadUnderTheHood()}
                className="flex min-h-[58px] w-full items-center justify-between gap-3 rounded-2xl border border-current/12 bg-current/[0.04] px-3.5 py-3 text-left transition-colors hover:border-current/25"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-current/10">
                    <Terminal className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[14px] font-bold">Under the Hood (Steward & Solana)</p>
                    <p className="text-[12px] opacity-70">
                      Managed Ed25519 identity, allowlist, audit log, key export
                    </p>
                  </div>
                </div>
                <ChevronRight className="size-4 shrink-0 opacity-60" aria-hidden="true" />
              </button>
            </>
          ) : !session ? (
            <div className="rounded-2xl border border-current/12 bg-current/[0.04] p-4 text-center text-[13px]">
              <p className="font-semibold">Sign in first to inspect your Steward managed vault.</p>
            </div>
          ) : loadingHood ? (
            <div className="h-36 animate-pulse rounded-2xl bg-current/8" />
          ) : (
            <>
              {hoodError && (
                <p role="alert" className="rounded-xl bg-rose-500/15 px-3 py-2 text-[12px] font-semibold text-rose-500 dark:text-rose-300">
                  {hoodError}
                </p>
              )}

              {advanced && (
                <>
                  {/* Steward Managed Identity */}
                  <div className="rounded-2xl border border-current/12 bg-current/[0.04] p-3 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold">Steward Managed Identity</span>
                      <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-300">
                        {advanced.steward.keyStorage}
                      </span>
                    </div>
                    <dl className="mt-2 flex flex-col gap-1.5 font-mono text-[11px]">
                      <div>
                        <dt className="font-sans text-[10px] uppercase opacity-60">Solana Ed25519 Address</dt>
                        <dd className="break-all">{advanced.steward.solanaAddress}</dd>
                      </div>
                      <div>
                        <dt className="font-sans text-[10px] uppercase opacity-60">Fee Payer Sponsor (0 SOL needed)</dt>
                        <dd className="break-all">{advanced.treasurySponsor.feePayerAddress}</dd>
                      </div>
                      <div className="flex flex-wrap gap-2 pt-1 font-sans text-[11px]">
                        <span className="rounded-full bg-current/8 px-2 py-0.5">
                          Mode: {advanced.steward.mode}
                        </span>
                        <span className="rounded-full bg-current/8 px-2 py-0.5">
                          Mainnet broadcast: off
                        </span>
                      </div>
                    </dl>
                  </div>

                  {/* Active Program Allowlist & Fail-Closed Guard Test */}
                  <div className="rounded-2xl border border-current/12 bg-current/[0.04] p-3 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold">Active Program Allowlist</span>
                      <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-bold text-sky-600 dark:text-sky-300">
                        Fail-Closed
                      </span>
                    </div>
                    <ul className="mt-2 flex flex-col gap-1 font-mono text-[11px]">
                      {advanced.policy.programAllowlist.map((prog) => (
                        <li key={prog} className="rounded-lg bg-current/[0.06] px-2 py-1 break-all">
                          {prog}
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-[11px] opacity-75">
                      Max rent/tx: {advanced.policy.maxRentPerTxLamports.toLocaleString()} lamports · Monthly spent:{' '}
                      {advanced.policy.monthlySpentLamports.toLocaleString()} /{' '}
                      {advanced.policy.monthlySpendCapLamports.toLocaleString()} lamports
                    </p>

                    <div className="mt-2.5 flex flex-col gap-2">
                      <GlassButton
                        size="sm"
                        material="tinted"
                        disabled={testingGuard}
                        icon={<ShieldAlert aria-hidden="true" />}
                        iconPosition="start"
                        onClick={() => void handleTestPolicyGuard()}
                        className="w-full bg-amber-500 text-neutral-950"
                      >
                        {testingGuard ? 'Testing Policy Engine...' : 'Test Unauthorized Transfer Block'}
                      </GlassButton>

                      {guardResult && (
                        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/12 p-2.5 text-[11px]">
                          <p className="font-bold text-emerald-700 dark:text-emerald-300">
                            Policy Result: {guardResult.decision} ({guardResult.ruleId})
                          </p>
                          <p className="mt-0.5 opacity-85">{guardResult.reason}</p>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Tamper-Evident Signed Audit Log */}
                  <div className="rounded-2xl border border-current/12 bg-current/[0.04] p-3 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold">Signed Audit Log ({advanced.auditSummary.totalEntries})</span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-600 dark:text-emerald-300">
                        <ShieldCheck className="size-3" aria-hidden="true" />
                        <span>{advanced.auditSummary.allSignaturesValid ? 'Ed25519 Verified' : 'Check Needed'}</span>
                      </span>
                    </div>

                    <ul className="mt-2 flex max-h-44 flex-col gap-1.5 overflow-y-auto pr-1">
                      {advanced.recentAudit.slice(0, 8).map((entry) => (
                        <li key={entry.id} className="rounded-xl bg-current/[0.06] p-2 text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold">
                              #{entry.seq} · {entry.action}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                entry.decision === 'ALLOW'
                                  ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-300'
                                  : 'bg-rose-500/20 text-rose-600 dark:text-rose-300'
                              }`}
                            >
                              {entry.decision}
                            </span>
                          </div>
                          <p className="mt-0.5 opacity-75">{entry.reason}</p>
                          <p className="mt-0.5 font-mono text-[10px] opacity-60">
                            sig: {entry.signatureHex.slice(0, 28)}...
                          </p>
                        </li>
                      ))}
                    </ul>
                  </div>

                  {/* Encrypted Key Export */}
                  <form
                    onSubmit={handleExportEncrypted}
                    className="rounded-2xl border border-current/12 bg-current/[0.04] p-3 text-[12px]"
                  >
                    <p className="flex items-center gap-1.5 font-bold">
                      <KeyRound className="size-3.5" aria-hidden="true" />
                      <span>Encrypted Key Export (AES-256-GCM)</span>
                    </p>
                    <label htmlFor={passphraseId} className="mt-1.5 block text-[11px] opacity-75">
                      Choose a backup passphrase (min 8 characters)
                    </label>
                    <div className="mt-1.5 flex gap-2">
                      <input
                        id={passphraseId}
                        type="password"
                        value={passphrase}
                        onChange={(e) => setPassphrase(e.target.value)}
                        placeholder="Passphrase"
                        autoComplete="new-password"
                        className="min-h-[40px] min-w-0 flex-1 rounded-xl border border-current/15 bg-current/[0.05] px-3 text-[13px] outline-none focus:border-[#0071e3]"
                      />
                      <GlassButton
                        type="submit"
                        size="md"
                        material="tinted"
                        disabled={exporting}
                        className="bg-[#0071e3] text-white"
                      >
                        {exporting ? 'Sealing...' : 'Export'}
                      </GlassButton>
                    </div>

                    {exportedBackup && (
                      <div className="mt-2.5 rounded-xl bg-current/[0.06] p-2.5 font-mono text-[10px]">
                        <div className="flex items-center justify-between gap-2 font-sans text-[11px] font-semibold">
                          <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-300">
                            <CheckCircle2 className="size-3.5" aria-hidden="true" />
                            <span>{exportedBackup.format}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleCopyBackup()}
                            className="inline-flex items-center gap-1 rounded-full bg-current/10 px-2 py-0.5 hover:bg-current/18"
                          >
                            <Copy className="size-3" aria-hidden="true" />
                            <span>{copiedBackup ? 'Copied' : 'Copy JSON'}</span>
                          </button>
                        </div>
                        <p className="mt-1 break-all opacity-75">
                          cipher: {exportedBackup.cipher} · ct: {exportedBackup.ciphertextHex.slice(0, 48)}...
                        </p>
                      </div>
                    )}
                  </form>
                </>
              )}
            </>
          )}
        </div>
      </GlassDialogContent>
    </GlassDialog>
  )
}
