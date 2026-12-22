import {
  decryptDmEnvelope,
  encryptDmEnvelope,
  generateDeviceX25519Keypair,
  isValidX25519PubHex,
  type DeviceX25519Keypair,
} from '@shared/crypto'
import type { EncryptedDmEnvelope } from '@shared/types'

const DEVICE_KEY_STORAGE = 'forever_device_x25519_v1'

let cachedKeypair: DeviceX25519Keypair | null = null

export async function getOrCreateDeviceKeypair(): Promise<DeviceX25519Keypair> {
  if (cachedKeypair) return cachedKeypair

  try {
    const raw = window.localStorage.getItem(DEVICE_KEY_STORAGE)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DeviceX25519Keypair>
      if (isValidX25519PubHex(parsed.publicKeyHex) && isValidX25519PubHex(parsed.privateKeySeedHex)) {
        cachedKeypair = {
          publicKeyHex: parsed.publicKeyHex.toLowerCase(),
          privateKeySeedHex: parsed.privateKeySeedHex.toLowerCase(),
        }
        return cachedKeypair
      }
    }
  } catch {
    // Regenerate cleanly if localStorage is unavailable or corrupt
  }

  const generated = await generateDeviceX25519Keypair()
  cachedKeypair = generated
  try {
    window.localStorage.setItem(DEVICE_KEY_STORAGE, JSON.stringify(generated))
  } catch {
    // Keep in memory if localStorage is blocked
  }
  return generated
}

export async function encryptMessageForPeer(peerPublicKeyHex: string, plaintext: string): Promise<EncryptedDmEnvelope> {
  const pair = await getOrCreateDeviceKeypair()
  return encryptDmEnvelope(pair.publicKeyHex, peerPublicKeyHex, plaintext)
}

export async function decryptMessageOnDevice(envelope: EncryptedDmEnvelope): Promise<string> {
  const pair = await getOrCreateDeviceKeypair()
  return decryptDmEnvelope(pair.privateKeySeedHex, pair.publicKeyHex, envelope)
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(new Error('Could not read selected file'))
    reader.readAsDataURL(file)
  })
}
