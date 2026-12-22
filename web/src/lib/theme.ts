import { useEffect } from 'react'

export type ResolvedColorScheme = 'dark'

const LEGACY_STORAGE_KEY = 'color-scheme'

function enforceOledDarkDom() {
  if (typeof document === 'undefined') return
  document.documentElement.classList.add('dark')
  document.documentElement.setAttribute('data-theme', 'dark')
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
  if (meta) {
    meta.content = 'dark'
  }
  try {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY)
  } catch {
    // Storage access blocked
  }
}

export function useColorScheme(): { resolved: ResolvedColorScheme } {
  useEffect(() => {
    enforceOledDarkDom()
  }, [])

  return { resolved: 'dark' }
}
