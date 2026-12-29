/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string
  readonly VITE_STATIC_PAGES?: string
  readonly VITE_IQ_GATEWAY_URL?: string
  readonly VITE_IQ_GATEWAY_URLS?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
