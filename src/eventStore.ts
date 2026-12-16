import type { PaymentMode } from './payment'

export type SavedEvent = {
  id: string
  name: string
  createdAt: string
  mode: PaymentMode
  totalCents: number
  payments: { path: string; amountCents: number; label: string; paid?: boolean }[]
}

function key(phone: string) {
  return `wesplit:events:v1:${phone}`
}

export function readEvents(phone: string): SavedEvent[] {
  const records: SavedEvent[] = JSON.parse(localStorage.getItem(key(phone)) ?? '[]')
  if (!Array.isArray(records)) throw new Error('Historial de eventos inválido.')
  return records
}

export function saveEvent(phone: string, event: SavedEvent) {
  const records = readEvents(phone)
  const previous = records.find((record) => record.id === event.id)
  const next = previous
    ? records.map((record) => record.id === event.id ? { ...event, createdAt: record.createdAt } : record)
    : [event, ...records]
  localStorage.setItem(key(phone), JSON.stringify(next))
  return next
}

export function toggleEventPayment(phone: string, eventId: string, paymentPath: string) {
  const events = readEvents(phone)
  const next = events.map((event) => event.id === eventId ? {
    ...event,
    payments: event.payments.map((payment) =>
      payment.path === paymentPath ? { ...payment, paid: !payment.paid } : payment,
    ),
  } : event)
  localStorage.setItem(key(phone), JSON.stringify(next))
  return next
}
