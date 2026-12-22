import { useCallback, useEffect, useState } from 'react'

export type ColorSchemePreference = 'system' | 'light' | 'dark'
export type ResolvedColorScheme = 'light' | 'dark'

const STORAGE_KEY = 'color-scheme'

function getSystemScheme(): ResolvedColorScheme {
  if (typeof window === 'undefined') return 'dark'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function readStoredPreference(): ColorSchemePreference {
  if (typeof window === 'undefined') return 'system'
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === 'light' || raw === 'dark') return raw
  } catch {
    // Storage access blocked
  }
  return 'system'
}

function applySchemeToDom(pref: ColorSchemePreference) {
  if (typeof document === 'undefined') return
  const metaContent = pref === 'system' ? 'light dark' : pref
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
  if (meta) {
    meta.content = metaContent
  }
  // Mirror data-theme on html so Liquid Glass MutationObserver re-reads glass surfaces immediately.
  if (pref === 'system') {
    document.documentElement.removeAttribute('data-theme')
  } else {
    document.documentElement.setAttribute('data-theme', pref)
  }
}

export function useColorScheme() {
  const [preference, setPreferenceState] = useState<ColorSchemePreference>(() => readStoredPreference())
  const [systemScheme, setSystemScheme] = useState<ResolvedColorScheme>(() => getSystemScheme())

  const resolved: ResolvedColorScheme = preference === 'system' ? systemScheme : preference

  const setPreference = useCallback((next: ColorSchemePreference) => {
    setPreferenceState(next)
    applySchemeToDom(next)
    try {
      if (next === 'system') {
        window.localStorage.removeItem(STORAGE_KEY)
      } else {
        window.localStorage.setItem(STORAGE_KEY, next)
      }
    } catch {
      // Storage blocked; DOM update still applied
    }
  }, [])

  // Two-state toggle per Modern Web Guidance:
  // Target = opposite of rendered scheme. If target matches OS preference, revert to system.
  const toggleLightDark = useCallback(() => {
    const currentSystem = getSystemScheme()
    const currentRendered: ResolvedColorScheme = preference === 'system' ? currentSystem : preference
    const target: ResolvedColorScheme = currentRendered === 'dark' ? 'light' : 'dark'
    if (target === currentSystem) {
      setPreference('system')
    } else {
      setPreference(target)
    }
  }, [preference, setPreference])

  useEffect(() => {
    applySchemeToDom(preference)
  }, [preference])

  useEffect(() => {
    const mql = window.matchMedia('(prefers-color-scheme: dark)')
    const onSystemChange = (event: MediaQueryListEvent) => {
      setSystemScheme(event.matches ? 'dark' : 'light')
    }
    mql.addEventListener('change', onSystemChange)

    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        const next = readStoredPreference()
        setPreferenceState(next)
        applySchemeToDom(next)
      }
    }
    window.addEventListener('storage', onStorage)

    return () => {
      mql.removeEventListener('change', onSystemChange)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  return {
    preference,
    systemScheme,
    resolved,
    setPreference,
    toggleLightDark,
  }
}
