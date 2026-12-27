import { X } from 'lucide-react'
import { OledSheet } from './OledSheet'

const GUIDELINES = [
  {
    title: 'Zero Tolerance for Objectionable Content',
    body: 'Harassment, threats, hate speech, sexual exploitation, non-consensual content, impersonation, spam, and illegal material are strictly prohibited. Accounts that violate these guidelines may be hidden or removed.',
  },
  {
    title: 'Reporting & Blocking Controls',
    body: 'Every post and creator profile includes an overflow menu to report objectionable content or block an account. Blocking hides all posts, replies, videos, and direct messages from that account immediately. Reports are reviewed and acted on within 24 hours.',
  },
  {
    title: 'Permanent Publishing Responsibility',
    body: 'Public posts saved to Forever are archived permanently. Only publish text and media you own or have permission to share. App moderators can hide violating items from the Forever app feed at any time.',
  },
  {
    title: 'Privacy & Encrypted Messaging',
    body: 'Your likes remain private to your account, and direct messages are encrypted on your device before transmission. Blocking an account immediately prevents direct messages in either direction.',
  },
] as const

export function TermsSheet({
  open,
  onOpenChange,
  onAccept,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onAccept?: () => void
}) {
  return (
    <OledSheet
      open={open}
      ariaLabel="Terms and Community Guidelines"
      onOpenChange={onOpenChange}
      zIndexClass="z-[60]"
    >
      <div className="mx-auto flex h-full w-full max-w-[600px] flex-col bg-black">
        <header
          className="shrink-0 border-b border-[#2f3336] bg-black"
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
        >
          <div className="flex h-[52px] items-center justify-between px-2">
            <button
              type="button"
              aria-label="Close Terms and Community Guidelines"
              onClick={() => onOpenChange(false)}
              className="inline-flex size-11 items-center justify-center rounded-full text-[#e7e9ea] transition-colors hover:bg-[#16181c]"
            >
              <X className="size-5" aria-hidden="true" />
            </button>
            <h2 className="truncate text-[17px] font-bold tracking-tight text-[#e7e9ea]">
              Terms & Community Guidelines
            </h2>
            <span className="size-11 shrink-0" aria-hidden="true" />
          </div>
        </header>

        <div className="forever-scroller min-h-0 flex-1 overflow-y-auto px-5 py-5">
          <p className="text-[14px] leading-relaxed text-[#71767b]">
            By creating an account or using Forever, you agree to these Terms of Use and Community
            Guidelines.
          </p>

          <div className="mt-5 flex flex-col gap-5">
            {GUIDELINES.map((section) => (
              <section key={section.title} className="border-b border-[#2f3336] pb-4 last:border-b-0">
                <h3 className="text-[15px] font-bold text-[#e7e9ea]">{section.title}</h3>
                <p className="mt-1.5 text-[14px] leading-relaxed text-[#71767b]">{section.body}</p>
              </section>
            ))}
          </div>
        </div>

        {onAccept && (
          <footer
            className="shrink-0 border-t border-[#2f3336] bg-black px-4 pt-3"
            style={{ paddingBottom: 'max(0.875rem, env(safe-area-inset-bottom, 0px))' }}
          >
            <button
              type="button"
              onClick={() => {
                onAccept()
                onOpenChange(false)
              }}
              className="inline-flex min-h-[48px] w-full items-center justify-center rounded-full bg-[#eff3f4] px-5 text-[15px] font-bold text-black transition-opacity hover:bg-white"
            >
              I Agree
            </button>
          </footer>
        )}
      </div>
    </OledSheet>
  )
}
