/**
 * Monochrome Swiss geometric interlocking-link mark for Forever.
 * Uses pure ink/paper contrast with zero gradients.
 */
export function ForeverBrandMark({ className = 'size-7' }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 36 36" fill="none" className={className}>
      <rect width="36" height="36" rx="9" fill="#f5f5f7" />
      <rect
        x="8.75"
        y="12.5"
        width="11.25"
        height="11"
        rx="5.5"
        strokeWidth="2.4"
        stroke="#000000"
      />
      <rect
        x="16"
        y="12.5"
        width="11.25"
        height="11"
        rx="5.5"
        strokeWidth="2.4"
        stroke="#000000"
      />
      <line
        x1="18"
        y1="15.2"
        x2="18"
        y2="20.8"
        strokeWidth="2.4"
        strokeLinecap="round"
        stroke="#f5f5f7"
      />
    </svg>
  )
}

/**
 * Crisp 20px geometric safe/vault icon with rounded door frame, circular dial, and spoke ticks.
 */
export function VaultSafeIcon({ className = 'size-5' }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <rect x="3" y="3" width="18" height="17.5" rx="3.5" />
      <path d="M7 20.5v1" />
      <path d="M17 20.5v1" />
      <circle cx="12" cy="11.75" r="3.2" />
      <circle cx="12" cy="11.75" r="0.8" fill="currentColor" stroke="none" />
      <path d="M7.3 7.05 9.7 9.45" />
      <path d="M16.7 7.05 14.3 9.45" />
      <path d="M7.3 16.45 9.7 14.05" />
      <path d="M16.7 16.45 14.3 14.05" />
    </svg>
  )
}
