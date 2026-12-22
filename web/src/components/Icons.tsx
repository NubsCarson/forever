export function AppleLogoIcon({ className = 'size-5' }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor" className={className}>
      <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
    </svg>
  )
}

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

export function FaceIdIcon({ className = 'size-5' }: { className?: string }) {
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
      <path d="M4 8V6a2 2 0 0 1 2-2h2" />
      <path d="M16 4h2a2 2 0 0 1 2 2v2" />
      <path d="M20 16v2a2 2 0 0 1-2 2h-2" />
      <path d="M8 20H6a2 2 0 0 1-2-2v-2" />
      <path d="M9 9.5v1.2" />
      <path d="M15 9.5v1.2" />
      <path d="M12 9.5v3.2a.8.8 0 0 1-.8.8h-.7" />
      <path d="M9.2 15.6c.8.9 1.75 1.4 2.8 1.4s2-.5 2.8-1.4" />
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
