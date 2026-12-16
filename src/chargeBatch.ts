import { useSyncExternalStore } from 'react'
import type { PaymentMode } from './payment'

export type SharedPayment = { href: string; label: string; amountCents: number; paid: boolean }
export type ChargeBatch = {
  mode: PaymentMode
  tipCents: number
  tipOption?: 0 | 10 | 15 | 20 | 'Otro'
  amountInputs?: (string | null)[]
  payments: SharedPayment[]
}

const prefix = 'wesplit:charge-batch:v1:'
const changeEvent = 'wesplit:charge-batch-change'

function batchKey(path: string) {
  const id = path.split('?')[0]
  return /^\/cobro\/[a-f0-9]{32}$/.test(id) ? prefix + id : ''
}

function readRaw(path: string) {
  const key = batchKey(path)
  return key ? localStorage.getItem(key) : null
}

export function readChargeBatch(path: string): ChargeBatch | null {
  const raw = readRaw(path)
  return raw ? JSON.parse(raw) as ChargeBatch : null
}

export function saveChargeBatch(path: string, batch: ChargeBatch) {
  const key = batchKey(path)
  if (!key) return
  localStorage.setItem(key, JSON.stringify(batch))
  window.dispatchEvent(new Event(changeEvent))
}

function subscribe(onChange: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === null || event.key.startsWith(prefix)) onChange()
  }

  window.addEventListener('storage', onStorage)
  window.addEventListener(changeEvent, onChange)
  return () => {
    window.removeEventListener('storage', onStorage)
    window.removeEventListener(changeEvent, onChange)
  }
}

export function useChargeBatch(path: string): ChargeBatch | null {
  return useChargeBatches([path])[0] ?? null
}

export function useChargeBatches(paths: string[]): (ChargeBatch | null)[] {
  const snapshot = useSyncExternalStore(subscribe, () => {
    try {
      return JSON.stringify(paths.map(readRaw))
    } catch {
      return '[]'
    }
  })
  return (JSON.parse(snapshot) as (string | null)[]).map((raw) => {
    try {
      return raw ? JSON.parse(raw) as ChargeBatch : null
    } catch {
      return null
    }
  })
}

export function allChargesPaid(batch: ChargeBatch | null | undefined) {
  return Boolean(batch?.payments.length && batch.payments.every((payment) => payment.paid))
}
