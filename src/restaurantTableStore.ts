export type TableRecord = {
  path: string
  tableNumber: string
  attendedBy: string
  consumptionCents: number
  createdAt: string
  closedAt?: string
  paidAt?: string
}

export function isTablePaid(record: TableRecord, batch: ChargeBatch | null | undefined) {
  return batch ? allChargesPaid(batch) : Boolean(record.paidAt)
}

function storageKey(waiterPhone: string) {
  return `wesplit:restaurant-tables:v1:${waiterPhone}`
}

function isTableRecord(value: unknown): value is TableRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<TableRecord>
  return typeof record.path === 'string' && /^\/cobro\/[a-f0-9]{32}\?/.test(record.path)
    && typeof record.tableNumber === 'string' && /^\d+$/.test(record.tableNumber)
    && typeof record.attendedBy === 'string'
    && typeof record.consumptionCents === 'number' && Number.isSafeInteger(record.consumptionCents)
    && record.consumptionCents > 0
    && typeof record.createdAt === 'string' && Number.isFinite(Date.parse(record.createdAt))
    && (record.closedAt === undefined
      || (typeof record.closedAt === 'string' && Number.isFinite(Date.parse(record.closedAt))))
    && (record.paidAt === undefined
      || (typeof record.paidAt === 'string' && Number.isFinite(Date.parse(record.paidAt))))
}

export function readTableRecords(waiterPhone: string): TableRecord[] {
  const value: unknown = JSON.parse(localStorage.getItem(storageKey(waiterPhone)) ?? '[]')
  return Array.isArray(value) ? value.filter(isTableRecord) : []
}

export function saveTableRecords(waiterPhone: string, records: TableRecord[]) {
  localStorage.setItem(storageKey(waiterPhone), JSON.stringify(records))
}
import { allChargesPaid, type ChargeBatch } from './chargeBatch'

