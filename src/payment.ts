export const paymentModes = [
  { value: 'single', label: 'Pago único' },
  { value: 'split', label: 'Pago dividido' },
] as const

export type PaymentMode = typeof paymentModes[number]['value']

export const pesos = new Intl.NumberFormat('es-MX', {
  style: 'currency',
  currency: 'MXN',
})

export function money(amount: number) {
  return `${pesos.format(amount)} MXN`
}

export const amountPattern = /^\d{0,12}(?:[.,]\d{0,2})?$/

export function toCents(value: string) {
  return Math.round((Number(value.replace(',', '.')) || 0) * 100)
}
