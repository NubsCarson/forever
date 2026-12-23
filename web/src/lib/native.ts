import { App as CapApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { Haptics, ImpactStyle } from '@capacitor/haptics'
import { StatusBar, Style } from '@capacitor/status-bar'

export function tapHaptic(weight: 'light' | 'medium' = 'light'): void {
  if (!Capacitor.isNativePlatform()) return
  const style = weight === 'medium' ? ImpactStyle.Medium : ImpactStyle.Light
  void Haptics.impact({ style }).catch(() => {})
}

export function initNativeStatusBar(): void {
  if (!Capacitor.isNativePlatform()) return
  void StatusBar.setStyle({ style: Style.Dark }).catch(() => {})
  void StatusBar.setBackgroundColor({ color: '#000000' }).catch(() => {})
}

export function registerNativeBackHandler(onBack: () => boolean): () => void {
  if (!Capacitor.isNativePlatform()) return () => {}
  let disposed = false
  let removeListener: (() => Promise<void>) | null = null

  void CapApp.addListener('backButton', ({ canGoBack }) => {
    if (onBack()) return
    if (canGoBack) {
      window.history.back()
      return
    }
    void CapApp.minimizeApp().catch(() => CapApp.exitApp().catch(() => {}))
  }).then((handle) => {
    if (disposed) {
      void handle.remove()
      return
    }
    removeListener = () => handle.remove()
  })

  return () => {
    disposed = true
    if (removeListener) void removeListener()
  }
}
