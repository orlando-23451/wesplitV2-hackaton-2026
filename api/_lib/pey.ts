import { randomUUID } from 'node:crypto'

export interface CrearCobroPeyParams {
  referencia: string
  montoCentavos: number
  concepto: string
  expiracionMinutos?: number
  metadata?: Record<string, unknown>
}

export interface CrearCobroPeyResult {
  modo: 'live' | 'simulacion'
  peyChargeId: string
  referencia: string
  qrPayload: string
  qrImageUrl: string | null
  paymentUrl: string | null
  estatus: 'pendiente' | 'pagado' | 'expirado' | 'fallido'
  expiraEn: string
  rawResponse?: unknown
}

const DEFAULT_PEY_BASE_URL = 'https://api.pey.mx'
const DEFAULT_EXPIRATION_MINUTES = 15
const REQUEST_TIMEOUT_MS = 10_000

function resolveAppOrigin(): string {
  const explicitOrigin = process.env.APP_URL?.trim()
  if (explicitOrigin) return explicitOrigin.replace(/\/+$/, '')

  const vercelUrl = process.env.VERCEL_URL?.trim()
  if (vercelUrl) {
    return vercelUrl.startsWith('http') ? vercelUrl.replace(/\/+$/, '') : `https://${vercelUrl}`
  }

  return 'http://localhost:5173'
}

/**
 * Crea un cobro en Pey (QR CoDi).
 * - Si existe `PEY_API_KEY`, invoca el endpoint real de Pey.
 * - Si no hay `PEY_API_KEY`, opera en modo simulación automático devolviendo un QR y URL válidos.
 */
export async function crearCobroPey(params: CrearCobroPeyParams): Promise<CrearCobroPeyResult> {
  if (!Number.isSafeInteger(params.montoCentavos) || params.montoCentavos <= 0) {
    throw new Error('El monto del cobro en centavos debe ser un entero positivo.')
  }

  if (!params.referencia.trim()) {
    throw new Error('La referencia del cobro Pey es obligatoria.')
  }

  const expiracionMinutos =
    params.expiracionMinutos && params.expiracionMinutos > 0
      ? params.expiracionMinutos
      : DEFAULT_EXPIRATION_MINUTES

  const expiration = Math.max(360, Math.ceil(expiracionMinutos * 60))
  const expiraEn = new Date(Date.now() + expiration * 1000).toISOString()
  const apiKey = process.env.PEY_API_KEY?.trim()

  if (apiKey && !process.env.PEY_WEBHOOK_SECRET?.trim()) {
    throw new Error('Configura la firma de webhooks antes de crear cobros reales.')
  }

  // Modo simulación automático cuando no hay credenciales de Pey configuradas.
  if (!apiKey) {
    const peyChargeId = `pey_sim_${randomUUID().replace(/-/g, '').slice(0, 24)}`
    const appOrigin = resolveAppOrigin()
    const paymentUrl = `${appOrigin}/pagar/${encodeURIComponent(params.referencia)}`
    const montoPesos = (params.montoCentavos / 100).toFixed(2)

    // Payload estructurado estilo CoDi/Pey para renderizar el QR en cliente o validar en demo.
    const qrPayload = JSON.stringify({
      proveedor: 'pey-simulacion',
      tipo: 'CODI_PEY',
      chargeId: peyChargeId,
      referencia: params.referencia,
      montoMXN: montoPesos,
      montoCentavos: params.montoCentavos,
      concepto: params.concepto,
      expiraEn,
    })

    return {
      modo: 'simulacion',
      peyChargeId,
      referencia: params.referencia,
      qrPayload,
      qrImageUrl: null,
      paymentUrl,
      estatus: 'pendiente',
      expiraEn,
    }
  }

  // CoDi en producción. La cuenta receptora está vinculada a la API key.
  const baseUrl = (process.env.PEY_API_BASE_URL?.trim() || DEFAULT_PEY_BASE_URL).replace(/\/+$/, '')
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  try {
    const response = await fetch(`${baseUrl}/codi/qr`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: params.montoCentavos / 100,
        concept: Array.from(params.concepto).slice(0, 40).join(''),
        expiration,
        generateImage: false,
        metadata: { ...params.metadata, referencia: params.referencia },
      }),
    })

    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>

    if (!response.ok) {
      const detalle =
        (typeof data.message === 'string' && data.message) ||
        (typeof data.error === 'string' && data.error) ||
        `HTTP ${response.status}`
      throw new Error(`Error al crear cobro en Pey: ${detalle}`)
    }

    if (typeof data.id !== 'string' || !data.id || typeof data.qrString !== 'string' || !data.qrString) {
      throw new Error('PEY no devolvió el identificador y la cadena QR CoDi.')
    }
    return {
      modo: 'live',
      peyChargeId: data.id,
      referencia: params.referencia,
      qrPayload: data.qrString,
      qrImageUrl: null,
      paymentUrl: null,
      estatus: 'pendiente',
      expiraEn,
      rawResponse: data,
    }
  } finally {
    clearTimeout(timeoutId)
  }
}
