import { useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Plus, ShieldCheck } from 'lucide-react'
import type { CrowdfundPool } from '@/lib/types'
import { UserAvatar } from './UserAvatar'

type PoolFilter = 'all' | 'funding' | 'inscribed' | 'expired'

interface PoolsViewProps {
  pools: CrowdfundPool[]
  loading: boolean
  onOpenCreatePool: () => void
  onPledge: (poolId: string, amountCents: number) => Promise<void>
  onWithdraw: (poolId: string) => Promise<void>
  onRefund: (poolId: string) => Promise<void>
  onSimulateExpire: (poolId: string) => Promise<void>
  onOpenProfile: (handle: string) => void
}

const PLEDGE_AMOUNTS = [
  { label: '$5', cents: 500 },
  { label: '$10', cents: 1000 },
  { label: '$25', cents: 2500 },
] as const

function formatUsdCompact(cents: number): string {
  const dollars = cents / 100
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`
}

function formatTimeLeft(deadlineIso: string, status: CrowdfundPool['status']): string {
  if (status === 'inscribed') return 'Funded'
  if (status === 'expired') return 'Ended'
  const msLeft = Date.parse(deadlineIso) - Date.now()
  if (!Number.isFinite(msLeft) || msLeft <= 0) return 'Ending'
  const hours = Math.ceil(msLeft / 3_600_000)
  if (hours < 24) return `${hours}h left`
  const days = Math.ceil(hours / 24)
  return `${days}d left`
}

function truncateHash(value: string, head = 8, tail = 6): string {
  if (value.length <= head + tail + 3) return value
  return `${value.slice(0, head)}...${value.slice(-tail)}`
}

export function PoolsView({
  pools,
  loading,
  onOpenCreatePool,
  onPledge,
  onWithdraw,
  onRefund,
  onSimulateExpire,
  onOpenProfile,
}: PoolsViewProps) {
  const [filter, setFilter] = useState<PoolFilter>('all')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [expandedEscrowIds, setExpandedEscrowIds] = useState<Record<string, boolean>>({})

  const filteredPools = useMemo(() => {
    if (filter === 'all') return pools
    return pools.filter((pool) => pool.status === filter)
  }, [pools, filter])

  const runAction = async (key: string, fn: () => Promise<void>) => {
    if (busyKey !== null) return
    setBusyKey(key)
    try {
      await fn()
    } finally {
      setBusyKey(null)
    }
  }

  const toggleEscrow = (poolId: string) => {
    setExpandedEscrowIds((prev) => ({ ...prev, [poolId]: !prev[poolId] }))
  }

  return (
    <div className="flex flex-col">
      {/* Compact filter bar + New Pool button */}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] px-3.5 py-2.5">
        <div
          className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto"
          role="group"
          aria-label="Filter pools"
        >
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'funding', label: 'Active' },
              { id: 'inscribed', label: 'Inscribed' },
              { id: 'expired', label: 'Expired' },
            ] as const
          ).map((item) => {
            const active = filter === item.id
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(item.id)}
                className={`shrink-0 rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors ${
                  active
                    ? 'bg-white text-black'
                    : 'border border-white/10 bg-[#0b0b0c] text-[#8e8e98] hover:text-white'
                }`}
              >
                {item.label}
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={onOpenCreatePool}
          className="inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded-full bg-white px-3 text-[12px] font-semibold text-black transition-opacity hover:opacity-90"
        >
          <Plus className="size-3.5 stroke-[2.4]" aria-hidden="true" />
          <span>New Pool</span>
        </button>
      </div>

      {/* Pool Cards */}
      {loading && pools.length === 0 ? (
        <div className="flex flex-col gap-3 px-3.5 pt-3">
          {[0, 1].map((idx) => (
            <div
              key={idx}
              className="h-52 animate-pulse rounded-2xl border border-white/10 bg-[#0b0b0c]"
            />
          ))}
        </div>
      ) : filteredPools.length === 0 ? (
        <div className="px-6 py-14 text-center">
          <p className="text-[15px] font-semibold text-white">No matching pools</p>
          <p className="mt-1 text-[13px] text-[#8e8e98]">
            Start a new pool to crowdfund a large file together.
          </p>
        </div>
      ) : (
        <ul role="list" className="flex flex-col gap-3 px-3.5 pt-3">
          {filteredPools.map((pool) => {
            const escrowOpen = Boolean(expandedEscrowIds[pool.id])
            const poolBusy = busyKey !== null && busyKey.startsWith(`${pool.id}:`)
            const progressFill =
              pool.status === 'inscribed'
                ? 'bg-emerald-400'
                : pool.status === 'expired'
                  ? 'bg-amber-400/75'
                  : 'bg-white'

            return (
              <li key={pool.id}>
                <article className="rounded-2xl border border-white/10 bg-[#0b0b0c] p-3.5">
                  {/* Top metadata row */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="rounded-full border border-white/12 bg-white/[0.05] px-2 py-0.5 text-[10.5px] font-medium text-white/85">
                        {pool.category}
                      </span>
                      {pool.status === 'inscribed' ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-400">
                          <Check className="size-3" aria-hidden="true" />
                          <span>Inscribed</span>
                        </span>
                      ) : pool.status === 'expired' ? (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-amber-300">
                          Expired
                        </span>
                      ) : (
                        <span className="rounded-full bg-[#2997ff]/15 px-2 py-0.5 text-[10.5px] font-semibold text-[#2997ff]">
                          Active
                        </span>
                      )}
                    </div>

                    <span className="shrink-0 text-[11.5px] text-[#8e8e98] tabular-nums">
                      {formatTimeLeft(pool.deadlineAt, pool.status)} · {pool.fileSizeMb} MB
                    </span>
                  </div>

                  {/* Title + creator + description */}
                  <h3 className="mt-2.5 text-[15.5px] leading-snug font-semibold tracking-tight text-white">
                    {pool.title}
                  </h3>

                  <button
                    type="button"
                    onClick={() => onOpenProfile(pool.creatorHandle)}
                    className="mt-1.5 inline-flex max-w-full items-center gap-1.5 text-left transition-opacity hover:opacity-85"
                  >
                    <UserAvatar
                      src={pool.creatorAvatarUrl}
                      name={pool.creatorName}
                      size="xs"
                      className="size-5 text-[9px]"
                    />
                    <span className="truncate text-[12.5px] font-medium text-[#d4d4d8]">
                      {pool.creatorName}
                    </span>
                    <span className="truncate text-[12px] text-[#8e8e98]">{pool.creatorHandle}</span>
                  </button>

                  <p className="mt-2 text-[13px] leading-[1.42] text-[#a1a1aa]">
                    {pool.description}
                  </p>

                  {/* Progress bar + Early-Backer curve multiplier */}
                  <div className="mt-3">
                    <div
                      role="progressbar"
                      aria-label={`${pool.title} funding progress`}
                      aria-valuenow={pool.progressPercent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="h-1.5 w-full overflow-hidden rounded-full bg-[#1a1a1e]"
                    >
                      <div
                        className={`h-full rounded-full transition-[width] duration-300 ${progressFill}`}
                        style={{
                          width:
                            pool.progressPercent > 0 ? `max(6px, ${pool.progressPercent}%)` : '0%',
                        }}
                      />
                    </div>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
                      <div className="flex items-baseline gap-1.5 tabular-nums">
                        <strong className="text-[13px] font-semibold text-white">
                          {formatUsdCompact(pool.raisedCents)}
                        </strong>
                        <span className="text-[#8e8e98]">
                          / {formatUsdCompact(pool.targetCents)} · {pool.progressPercent}%
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="text-[11.5px] text-[#8e8e98] tabular-nums">
                          {pool.backersCount} {pool.backersCount === 1 ? 'backer' : 'backers'}
                        </span>
                        {pool.status === 'funding' && (
                          <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300 tabular-nums">
                            {pool.currentMultiplier.toFixed(2)}x shares now
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Top patrons avatars + ranks */}
                  {pool.topPatrons.length > 0 && (
                    <div className="mt-3 flex items-center gap-2 overflow-x-auto no-scrollbar">
                      <div className="flex shrink-0 -space-x-1.5">
                        {pool.topPatrons.slice(0, 3).map((patron) => (
                          <UserAvatar
                            key={patron.handle}
                            src={patron.avatarUrl}
                            name={patron.displayName}
                            size="xs"
                            className="size-6 border-[#0b0b0c] ring-1 ring-white/15"
                          />
                        ))}
                      </div>
                      <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto no-scrollbar">
                        {pool.topPatrons.slice(0, 3).map((patron) => (
                          <button
                            key={patron.handle}
                            type="button"
                            onClick={() => onOpenProfile(patron.handle)}
                            className="shrink-0 rounded-full border border-white/10 bg-black/50 px-2 py-0.5 text-[11px] text-[#d4d4d8] transition-colors hover:border-white/25 hover:text-white"
                          >
                            <span className="font-semibold text-white">#{patron.patronRank}</span>{' '}
                            {patron.handle}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Action Controls */}
                  <div className="mt-3.5 flex flex-col gap-2">
                    {pool.status === 'funding' && (
                      <>
                        <div className="grid grid-cols-3 gap-2">
                          {PLEDGE_AMOUNTS.map((opt) => {
                            const actionId = `${pool.id}:pledge:${opt.cents}`
                            return (
                              <button
                                key={opt.cents}
                                type="button"
                                disabled={poolBusy}
                                onClick={() =>
                                  void runAction(actionId, () => onPledge(pool.id, opt.cents))
                                }
                                className="inline-flex min-h-[36px] items-center justify-center rounded-full border border-white/14 bg-[#141417] text-[13px] font-semibold text-white tabular-nums transition-colors hover:border-white hover:bg-white hover:text-black disabled:opacity-45"
                              >
                                {busyKey === actionId ? '...' : `Pledge ${opt.label}`}
                              </button>
                            )
                          })}
                        </div>

                        {pool.myPledgeCents > 0 && (
                          <div className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-[12px]">
                            <span className="text-[#d4d4d8] tabular-nums">
                              Your pledge:{' '}
                              <strong className="font-semibold text-white">
                                {formatUsdCompact(pool.myPledgeCents)}
                              </strong>
                              {pool.myPatronRank !== null ? ` · #${pool.myPatronRank}` : ''}
                            </span>
                            {pool.canWithdraw && (
                              <button
                                type="button"
                                disabled={poolBusy}
                                onClick={() =>
                                  void runAction(`${pool.id}:withdraw`, () => onWithdraw(pool.id))
                                }
                                className="inline-flex min-h-[28px] shrink-0 items-center rounded-full border border-white/18 bg-black px-3 text-[11.5px] font-semibold text-white transition-colors hover:border-white/40 disabled:opacity-45"
                              >
                                {busyKey === `${pool.id}:withdraw` ? 'Refunding...' : 'Withdraw'}
                              </button>
                            )}
                          </div>
                        )}
                      </>
                    )}

                    {pool.status === 'expired' &&
                      (pool.canClaimRefund ? (
                        <button
                          type="button"
                          disabled={poolBusy}
                          onClick={() =>
                            void runAction(`${pool.id}:refund`, () => onRefund(pool.id))
                          }
                          className="inline-flex min-h-[38px] w-full items-center justify-center rounded-full bg-white px-4 text-[13px] font-semibold text-black transition-opacity hover:opacity-90 disabled:opacity-45"
                        >
                          {busyKey === `${pool.id}:refund`
                            ? 'Refunding...'
                            : `Claim ${formatUsdCompact(pool.myPledgeCents)} Refund`}
                        </button>
                      ) : (
                        <p className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-[12px] text-[#8e8e98]">
                          Funding window closed. All active pledges are 100% refundable.
                        </p>
                      ))}

                    {pool.status === 'inscribed' && (
                      <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-[12px]">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-300">
                          <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
                          <span>Inscribed</span>
                        </span>
                        {pool.myPatronRank !== null && (
                          <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-200 tabular-nums">
                            Patron #{pool.myPatronRank}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Discreet expandable Escrow details */}
                  <div className="mt-3 border-t border-white/[0.07] pt-2">
                    <button
                      type="button"
                      aria-expanded={escrowOpen}
                      onClick={() => toggleEscrow(pool.id)}
                      className="flex w-full items-center justify-between text-[11.5px] font-medium text-[#8e8e98] transition-colors hover:text-white"
                    >
                      <span>Escrow</span>
                      {escrowOpen ? (
                        <ChevronUp className="size-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="size-3.5" aria-hidden="true" />
                      )}
                    </button>

                    {escrowOpen && (
                      <div className="mt-2 flex flex-col gap-1.5 rounded-xl border border-white/[0.08] bg-black/70 p-2.5 font-mono text-[10.5px] text-[#8e8e98]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-sans text-[#6e6e77]">PDA</span>
                          <code className="text-white/80">
                            {truncateHash(pool.escrowPdaAddress, 10, 6)}
                          </code>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-sans text-[#6e6e77]">SHA-256</span>
                          <code className="text-white/80">
                            {truncateHash(pool.contentSha256, 12, 8)}
                          </code>
                        </div>
                        {pool.inscriptionTxSignature && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-sans text-[#6e6e77]">Receipt</span>
                            <code className="text-emerald-300">
                              {truncateHash(pool.inscriptionTxSignature, 10, 6)}
                            </code>
                          </div>
                        )}

                        {pool.status === 'funding' && (
                          <div className="mt-1 flex items-center justify-between gap-2 border-t border-white/[0.08] pt-2 font-sans">
                            <span className="text-[11px] text-[#8e8e98]">Local preview</span>
                            <button
                              type="button"
                              disabled={poolBusy}
                              onClick={() =>
                                void runAction(`${pool.id}:expire`, () => onSimulateExpire(pool.id))
                              }
                              className="rounded-full border border-amber-400/30 bg-amber-400/10 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300 transition-colors hover:bg-amber-400/20 disabled:opacity-45"
                            >
                              {busyKey === `${pool.id}:expire` ? 'Expiring...' : 'Test Expiry'}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
