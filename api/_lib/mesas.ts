import type { PaymentMode, TipOption } from './supabase.js'

export const estados = {
  pendiente: 'ACTIVA', parcial: 'PARCIAL', pagada: 'COMPLETADA', cancelada: 'CANCELADA',
} as const

// Columnas utilizadas de public.mesas. El cierre operativo es independiente del pago.
export interface MesaRow {
  id: string
  version: number
  bloqueada: boolean
  creador_id: string
  event_id: string
  tipo_flujo: 'COMERCIO' | 'GRUPO'
  modo: 'SOLO' | 'DIVIDIDA'
  titulo: string | null
  numero_mesa: string | null
  atendio: string | null
  sub_centavos: number
  propina_tipo: 'PORCENTAJE' | 'LIBRE' | 'NINGUNA'
  propina_porcentaje: number | null
  propina_centavos: number
  total_centavos: number
  monto_pagado_centavos: number
  estatus: typeof estados[keyof typeof estados]
  codigo_liberacion: string | null
  creada_en: string
  completada_en: string | null
  cerrada_en: string | null
}

export function camposDePago(mode: PaymentMode, tip: TipOption, cents: number) {
  return {
    modo: mode === 'single' ? 'SOLO' : 'DIVIDIDA',
    propina_tipo: tip === 'Otro' || (tip === 0 && cents > 0) ? 'LIBRE' : tip === 0 ? 'NINGUNA' : 'PORCENTAJE',
    propina_porcentaje: typeof tip === 'number' && tip > 0 ? tip : null,
    propina_centavos: cents,
  } as const
}

export function estadoApi(row: MesaRow) {
  if (row.cerrada_en) return 'cerrada'
  switch (row.estatus) {
    case 'ACTIVA': return 'pendiente'
    case 'PARCIAL': return 'parcial'
    case 'COMPLETADA': return 'pagada'
    case 'CANCELADA': return 'cancelada'
  }
}
