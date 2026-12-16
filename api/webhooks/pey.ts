import type { VercelRequest, VercelResponse } from '@vercel/node'
import { Webhook } from 'standardwebhooks'
import { getSupabaseAdmin } from '../_lib/supabase.js'
import { sendError } from '../_lib/shared.js'

export const config = { api: { bodyParser: false } }

async function rawBody(req: VercelRequest) {
  if (typeof req.body === 'string' || Buffer.isBuffer(req.body)) return Buffer.from(req.body)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk)
    size += bytes.length
    if (size > 1_048_576) throw new Error('Webhook demasiado grande')
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return sendError(res, 405, 'Usa POST.')
  const secret = process.env.PEY_WEBHOOK_SECRET?.trim()
  if (!secret) return sendError(res, 503, 'Falta configurar la firma de PEY.')
  const id = req.headers['webhook-id']
  const timestamp = req.headers['webhook-timestamp']
  const signature = req.headers['webhook-signature']
  if (typeof id !== 'string' || !id || typeof timestamp !== 'string' || typeof signature !== 'string') {
    return sendError(res, 401, 'Faltan cabeceras de firma.')
  }
  let payload: unknown
  try {
    // Verificar los bytes originales antes de guardar datos o identificar la transacción.
    payload = new Webhook(secret).verify(await rawBody(req), {
      'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': signature,
    })
  } catch {
    return sendError(res, 401, 'Firma o contenido de PEY inválido.')
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return sendError(res, 400, 'Evento inválido.')
  }
  try {
    const { data, error } = await getSupabaseAdmin().rpc('confirmar_pago_webhook', {
      p_evento: id, p_payload: payload,
    })
    if (error || !data || data.reintentar) return sendError(res, 503, 'Confirmación pendiente de reintento.')
    return res.status(200).json({ ok: true, ...data })
  } catch {
    return sendError(res, 503, 'No se pudo registrar el webhook.')
  }
}
