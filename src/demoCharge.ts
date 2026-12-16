export type DemoCharge = {
  tableNumber: string
  attendedBy: string
  consumptionCents: number
  individual?: boolean
}

function randomChargeId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}

export function createDemoChargeUrl(charge: DemoCharge, origin: string) {
  const url = new URL(`/cobro/${randomChargeId()}`, origin)
  url.searchParams.set('mesa', charge.tableNumber)
  if (charge.attendedBy) url.searchParams.set('atendio', charge.attendedBy)
  url.searchParams.set('centavos', String(charge.consumptionCents))
  if (charge.individual) url.searchParams.set('pago', 'individual')
  return url.href
}

export function createEventPaymentUrl(eventName: string, amountCents: number, origin: string) {
  const url = new URL(`/evento/cobro/${randomChargeId()}`, origin)
  if (eventName.trim()) url.searchParams.set('evento', eventName.trim())
  url.searchParams.set('centavos', String(amountCents))
  return url.href
}

export function readEventPayment(search: string) {
  const params = new URLSearchParams(search)
  const amount = params.get('centavos') ?? ''
  if (!/^\d{1,14}$/.test(amount) || Number(amount) <= 0) return null
  return { eventName: params.get('evento') || 'Evento', amountCents: Number(amount) }
}

export function readDemoCharge(search: string): DemoCharge | null {
  const params = new URLSearchParams(search)
  const tableNumber = params.get('mesa') ?? ''
  const attendedBy = params.get('atendio') ?? ''
  const amount = params.get('centavos') ?? ''
  if (!/^\d+$/.test(tableNumber) || !/^\d{1,15}$/.test(amount)) return null

  const consumptionCents = Number(amount)
  if (consumptionCents <= 0) return null
  return {
    tableNumber,
    attendedBy,
    consumptionCents,
    ...(params.get('pago') === 'individual' && { individual: true }),
  }
}
