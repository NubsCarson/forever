import { useMemo, useState } from 'react'
import { Check, Plus, ShieldCheck } from 'lucide-react'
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

export function PoolsView({
  pools,
  loading,
  onOpenCreatePool,
  onPledge,
  onWithdraw,
  onRefund,
  onOpenProfile,
}: PoolsViewProps) {
  const [filter, setFilter] = useState<PoolFilter>('all')
  const [busyKey, setBusyKey] = useState<string | null>(null)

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

  return (
    <div className="flex flex-col bg-black">
      {/* Compact filter bar + New Pool button */}
      <div className="flex items-center justify-between gap-2 border-b border-[#2f3336] px-4 py-2.5">
        <div
          className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto"
          role="group"
          aria-label="Filter pools"
        >
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'funding', label: 'Active' },
              { id: 'inscribed', label: 'Funded' },
              { id: 'expired', label: 'Ended' },
            ] as const
          ).map((item) => {
            const active = filter === item.id
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(item.id)}
                className={`shrink-0 rounded-full px-3 py-1 text-[12.5px] font-semibold transition-colors ${
                  active
                    ? 'bg-[#eff3f4] text-black'
                    : 'border border-[#2f3336] bg-[#16181c] text-[#71767b] hover:text-[#e7e9ea]'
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
          className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full bg-[#eff3f4] px-3 text-[12.5px] font-bold text-black transition-opacity hover:bg-white"
        >
          <Plus className="size-3.5 stroke-[2.5]" aria-hidden="true" />
          <span>New Pool</span>
        </button>
      </div>

      {/* Edge-to-edge OLED Pool Rows */}
      {loading && pools.length === 0 ? (
        <div className="divide-y divide-[#2f3336]">
          {[0, 1].map((idx) => (
            <div key={idx} className="space-y-2.5 px-4 py-4">
              <div className="h-4 w-32 animate-pulse rounded bg-[#16181c]" />
              <div className="h-5 w-3/4 animate-pulse rounded bg-[#16181c]" />
              <div className="h-14 w-full animate-pulse rounded bg-[#16181c]" />
            </div>
          ))}
        </div>
      ) : filteredPools.length === 0 ? (
        <div className="px-6 py-16 text-center">
          <p className="text-[16px] font-bold text-[#e7e9ea]">
            {pools.length === 0 ? 'No pools yet' : 'No matching pools'}
          </p>
          <p className="mt-1 text-[14px] text-[#71767b]">
            Start a new pool to crowdfund a large file together.
          </p>
        </div>
      ) : (
        <ul role="list" className="divide-y divide-[#2f3336]">
          {filteredPools.map((pool) => {
            const poolBusy = busyKey !== null && busyKey.startsWith(`${pool.id}:`)
            const progressFill =
              pool.status === 'inscribed'
                ? 'bg-[#00ba7c]'
                : pool.status === 'expired'
                  ? 'bg-amber-400'
                  : 'bg-[#1d9bf0]'

            return (
              <li key={pool.id}>
                <article className="bg-black px-4 py-4">
                  {/* Top metadata row */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="rounded-full border border-[#2f3336] bg-[#16181c] px-2.5 py-0.5 text-[11px] font-medium text-[#e7e9ea]">
                        {pool.category}
                      </span>
                      {pool.status === 'inscribed' ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#00ba7c]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[#00ba7c]">
                          <Check className="size-3" aria-hidden="true" />
                          <span>Funded</span>
                        </span>
                      ) : pool.status === 'expired' ? (
                        <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
                          Ended
                        </span>
                      ) : (
                        <span className="rounded-full bg-[#1d9bf0]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[#1d9bf0]">
                          Active
                        </span>
                      )}
                    </div>

                    <span className="shrink-0 text-[12px] text-[#71767b] tabular-nums">
                      {formatTimeLeft(pool.deadlineAt, pool.status)} · {pool.fileSizeMb} MB
                    </span>
                  </div>

                  {/* Title + creator + description */}
                  <h3 className="mt-2.5 text-[16px] leading-snug font-bold tracking-tight text-[#e7e9ea]">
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
                    <span className="truncate text-[13px] font-semibold text-[#e7e9ea]">
                      {pool.creatorName}
                    </span>
                    <span className="truncate text-[13px] text-[#71767b]">{pool.creatorHandle}</span>
                  </button>

                  <p className="mt-2 break-words text-[14px] leading-[1.42] text-[#e7e9ea]/85">
                    {pool.description}
                  </p>

                  {/* Progress bar */}
                  <div className="mt-3">
                    <div
                      role="progressbar"
                      aria-label={`${pool.title} funding progress`}
                      aria-valuenow={pool.progressPercent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="h-1.5 w-full overflow-hidden rounded-full bg-[#2f3336]"
                    >
                      <div
                        className={`h-full rounded-full transition-[width] duration-300 ${progressFill}`}
                        style={{
                          width:
                            pool.progressPercent > 0 ? `max(6px, ${pool.progressPercent}%)` : '0%',
                        }}
                      />
                    </div>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                      <div className="flex items-baseline gap-1.5 tabular-nums">
                        <strong className="text-[13.5px] font-bold text-[#e7e9ea]">
                          {formatUsdCompact(pool.raisedCents)}
                        </strong>
                        <span className="text-[#71767b]">
                          / {formatUsdCompact(pool.targetCents)} · {pool.progressPercent}%
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="text-[12px] text-[#71767b] tabular-nums">
                          {pool.backersCount} {pool.backersCount === 1 ? 'backer' : 'backers'}
                        </span>
                        {pool.status === 'funding' && (
                          <span className="rounded-full bg-[#00ba7c]/15 px-2 py-0.5 text-[11px] font-semibold text-[#00ba7c] tabular-nums">
                            {pool.currentMultiplier.toFixed(2)}x early bonus
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Top supporters */}
                  {pool.topPatrons.length > 0 && (
                    <div className="no-scrollbar mt-3 flex items-center gap-2 overflow-x-auto">
                      <div className="flex shrink-0 -space-x-1.5">
                        {pool.topPatrons.slice(0, 3).map((patron) => (
                          <UserAvatar
                            key={patron.handle}
                            src={patron.avatarUrl}
                            name={patron.displayName}
                            size="xs"
                            className="size-6 border-black ring-1 ring-[#2f3336]"
                          />
                        ))}
                      </div>
                      <div className="no-scrollbar flex min-w-0 items-center gap-1.5 overflow-x-auto">
                        {pool.topPatrons.slice(0, 3).map((patron) => (
                          <button
                            key={patron.handle}
                            type="button"
                            onClick={() => onOpenProfile(patron.handle)}
                            className="shrink-0 rounded-full border border-[#2f3336] bg-[#16181c] px-2.5 py-0.5 text-[11.5px] text-[#e7e9ea] transition-colors hover:border-[#71767b]"
                          >
                            <span className="font-bold">#{patron.patronRank}</span> {patron.handle}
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
                                className="inline-flex min-h-[38px] items-center justify-center rounded-full border border-[#2f3336] bg-[#16181c] text-[13px] font-bold text-[#e7e9ea] tabular-nums transition-colors hover:border-[#eff3f4] hover:bg-[#eff3f4] hover:text-black disabled:opacity-45"
                              >
                                {busyKey === actionId ? '...' : `Pledge ${opt.label}`}
                              </button>
                            )
                          })}
                        </div>

                        {pool.myPledgeCents > 0 && (
                          <div className="flex items-center justify-between gap-2 rounded-xl border border-[#2f3336] bg-[#16181c] px-3 py-2 text-[12.5px]">
                            <span className="text-[#e7e9ea] tabular-nums">
                              Your pledge:{' '}
                              <strong className="font-bold">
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
                                className="inline-flex min-h-[30px] shrink-0 items-center rounded-full border border-[#2f3336] bg-black px-3 text-[12px] font-semibold text-[#e7e9ea] transition-colors hover:border-[#71767b] disabled:opacity-45"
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
                          className="inline-flex min-h-[40px] w-full items-center justify-center rounded-full bg-[#eff3f4] px-4 text-[13.5px] font-bold text-black transition-opacity hover:bg-white disabled:opacity-45"
                        >
                          {busyKey === `${pool.id}:refund`
                            ? 'Refunding...'
                            : `Claim ${formatUsdCompact(pool.myPledgeCents)} Refund`}
                        </button>
                      ) : (
                        <p className="rounded-xl border border-[#2f3336] bg-[#16181c] px-3 py-2 text-[12.5px] text-[#71767b]">
                          Funding window closed. All active pledges are 100% refundable.
                        </p>
                      ))}

                    {pool.status === 'inscribed' && (
                      <div className="flex items-center justify-between gap-2 rounded-xl border border-[#00ba7c]/25 bg-[#00ba7c]/10 px-3 py-2 text-[12.5px]">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[#00ba7c]">
                          <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
                          <span>Goal reached and saved permanently</span>
                        </span>
                        {pool.myPatronRank !== null && (
                          <span className="rounded-full bg-[#00ba7c]/20 px-2.5 py-0.5 text-[11px] font-semibold text-[#00ba7c] tabular-nums">
                            Supporter #{pool.myPatronRank}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <p className="mt-2.5 text-[12px] text-[#71767b]">
                    100% refundable if the funding target is not met.
                  </p>
                </article>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
