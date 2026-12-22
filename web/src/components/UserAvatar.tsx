import { useState } from 'react'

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
  md: 'size-9 text-[13px]',
  lg: 'size-11 text-[15px]',
  xl: 'size-16 text-[22px]',
}

export function UserAvatar({ src, name, size = 'md', className = '' }: UserAvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const cleanSrc = typeof src === 'string' ? src.trim() : ''
  const showImage = cleanSrc.length > 0 && failedSrc !== cleanSrc
  const initial = name.trim().replace(/^@+/, '').slice(0, 1).toUpperCase() || 'F'

  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/15 bg-[#161618] font-semibold text-white select-none ${SIZE_CLASSES[size]} ${className}`}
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
