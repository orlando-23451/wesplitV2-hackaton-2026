import type { ChargeBatch } from './chargeBatch'
import type { TableRecord } from './restaurantTableStore'

export const connected = import.meta.env.VITE_USE_API === 'true'

export async function api<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch('/api/' + url, {
    cache: 'no-store',
    ...(body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Servicio no disponible.')
  return data
}

export type Cuenta = {
  id: string
  nombre_evento: string
  created_at: string
  total_centavos: number
  batch: ChargeBatch
  tableRecord: TableRecord
  estatus: string
}

export type PublicPayment = {
  public_token: string
  etiqueta: string
  monto_centavos: number
  estatus: string
}

export function absolute(path: string) {
  return new URL(path, window.location.origin).href
}
