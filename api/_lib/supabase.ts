import { createClient, type SupabaseClient } from '@supabase/supabase-js'

/**
 * Tipos compartidos alineados con el frontend (`src/payment.ts`, `src/chargeBatch.ts`,
 * `src/restaurantTableStore.ts` y `src/Login.tsx`).
 */
export type TipoFlujo = 'evento' | 'restaurante'
export type AccountType = 'Evento' | 'Restaurante'
export type PaymentMode = 'single' | 'split'
export type TipOption = 0 | 10 | 15 | 20 | 'Otro'

export interface SharedPayment {
  href: string
  label: string
  amountCents: number
  paid: boolean
}

export interface ChargeBatch {
  mode: PaymentMode
  tipCents: number
  tipOption?: TipOption
  amountInputs?: (string | null)[]
  payments: SharedPayment[]
}

export interface TableRecord {
  path: string
  tableNumber: string
  attendedBy: string
  consumptionCents: number
  createdAt: string
  closedAt?: string
  paidAt?: string
}

export interface UsuarioRow {
  id: string
  telefono_e164: string
  password_hash: string
  tipo_cuenta: 'GRUPO' | 'COMERCIO'
  nombre: string | null
  destino_default_id: string | null
  activo: boolean
  ultimo_acceso_en: string | null
  creado_en: string
  actualizado_en: string
}

export interface MesaSecretoRow {
  mesa_id: string
  organizer_token_hash: string | null
  destino_id: string | null
  creado_en: string
}

export interface PagoRow {
  id: string
  public_token: string
  mesa_id: string
  orden: number
  etiqueta: string
  tipo: 'UNICO' | 'CUOTA' | 'ORGANIZADOR' | 'RESTANTE' | 'PERSONALIZADO'
  monto_centavos: number
  estatus: 'PENDING' | 'PAID' | 'EXPIRED' | 'SUPERSEDED'
  metodo: 'PUSH' | 'QR' | 'MANUAL'
  pey_referencia: string | null
  qr_payload: string | null
  telefono_ultimos4: string | null
  reenvios_count: number
  renovaciones_count: number
  ultimo_reenvio_en: string | null
  ultimo_canal_reenvio: string | null
  expira_en: string
  creado_en: string
  pagado_en: string | null
  metadata: Record<string, unknown>
}

// Cache del cliente administrativo para reutilizar conexiones entre invocaciones tibias en Vercel.
let cachedAdminClient: SupabaseClient | null = null

/**
 * Devuelve un cliente administrativo de Supabase autenticado con `SUPABASE_SERVICE_ROLE_KEY`.
 * Este cliente omite RLS y solo debe usarse dentro de funciones Serverless (`/api`).
 */
export function getSupabaseAdmin(): SupabaseClient {
  if (cachedAdminClient) {
    return cachedAdminClient
  }

  const supabaseUrl = process.env.SUPABASE_URL?.trim()
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()

  if (!supabaseUrl) {
    throw new Error('Falta la variable de entorno SUPABASE_URL en el servidor.')
  }

  if (!serviceRoleKey) {
    throw new Error('Falta la variable de entorno SUPABASE_SERVICE_ROLE_KEY en el servidor.')
  }

  cachedAdminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      // Las funciones serverless son sin estado: no persistimos sesiones de usuario en memoria.
      autoRefreshToken: false,
      persistSession: false,
    },
  })

  return cachedAdminClient
}
