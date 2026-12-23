import { useState } from 'react'
import { resolveApiUrl } from '@/lib/api'

type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl'

interface UserAvatarProps {
  src?: string | null
  name: string
  size?: AvatarSize
  className?: string
}

const SIZE_CLASSES: Record<AvatarSize, string> = {
  xs: 'size-6 text-[10px]',
  sm: 'size-8 text-[12px]',
  md: 'size-10 text-[14px]',
  lg: 'size-11 text-[15px]',
  xl: 'size-16 text-[22px]',
}

export function UserAvatar({ src, name, size = 'md', className = '' }: UserAvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const rawSrc = typeof src === 'string' ? src.trim() : ''
  const cleanSrc = rawSrc ? resolveApiUrl(rawSrc) : ''
  const showImage = cleanSrc.length > 0 && failedSrc !== cleanSrc
  const initial = name.trim().replace(/^@+/, '').slice(0, 1).toUpperCase() || 'F'

  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-[#2f3336] bg-[#16181c] font-semibold text-[#e7e9ea] select-none ${SIZE_CLASSES[size]} ${className}`}
    >
      {showImage ? (
        <img
          src={cleanSrc}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(cleanSrc)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span>{initial}</span>
      )}
    </span>
  )
}
