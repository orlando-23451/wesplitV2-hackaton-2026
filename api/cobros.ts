import type { VercelRequest, VercelResponse } from '@vercel/node'
import { crearCobroPey } from './_lib/pey.js'
import { generarHex32, handleCorsAndMethod, parseJsonBody, sendError } from './_lib/shared.js'
import { getSupabaseAdmin, type PagoRow } from './_lib/supabase.js'
import { sessionId } from './_lib/session.js'

interface Body extends Record<string, unknown> {
  action?: 'refresh' | 'resend'
  codigo_pago?: string
  href?: string
  canal?: string
}

function publico(pago: PagoRow) {
  const estatus = pago.estatus === 'PENDING' && Date.parse(pago.expira_en) <= Date.now()
    ? 'EXPIRED' : pago.estatus
  return {
    codigo_pago: pago.public_token, etiqueta: pago.etiqueta, monto_centavos: pago.monto_centavos,
    estatus, expira_en: pago.expira_en, reenvios_count: pago.reenvios_count,
    qr_payload: estatus === 'PENDING' ? pago.qr_payload : null,
    simulacion: pago.metadata?.modo === 'simulacion',
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!handleCorsAndMethod(req, res, ['GET', 'POST'])) return
  res.setHeader('Cache-Control', 'private, no-store')
  const read = req.method === 'GET'
  let body: Body
  try {
    body = read ? {} : await parseJsonBody<Body>(req)
  } catch {
    return sendError(res, 400, 'JSON inválido.')
  }
  const token = read ? req.query.token : body?.codigo_pago ?? body?.href?.split('?')[0].split('/').pop()
  if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) return sendError(res, 400, 'Token inválido.')
  try {
    const db = getSupabaseAdmin()
    const { data: pago, error } = await db.from('pagos').select('*').eq('public_token', token).maybeSingle<PagoRow>()
    if (error) throw error
    if (!pago) return sendError(res, 404, 'Pago inexistente.')
    const visible = publico(pago)
    if (read) return res.status(200).json({ ok: true, pago: visible })
    const owner = sessionId(req)
    if (!owner) return sendError(res, 401, 'Inicia sesión.')
    const { data: mesa } = await db.from('mesas').select('id').eq('id', pago.mesa_id)
      .eq('creador_id', owner).in('estatus', ['ACTIVA','PARCIAL']).is('cerrada_en', null)
      .gt('expira_en', new Date().toISOString()).maybeSingle()
    if (!mesa) return sendError(res, 403, 'Cuenta no disponible.')
    if (body.action === 'refresh') {
      if (visible.estatus !== 'EXPIRED' || pago.metodo !== 'QR') return sendError(res, 409, 'Solo se renuevan QR vencidos.')
      const { data: secretos } = await db.from('mesa_secretos').select('destino_id')
        .eq('mesa_id', pago.mesa_id).maybeSingle()
      if (!secretos || secretos.destino_id !== null) return sendError(res, 409, 'Destino no disponible.')
      const qr = await crearCobroPey({
        referencia: generarHex32(), montoCentavos: pago.monto_centavos, concepto: pago.etiqueta,
        metadata: { mesa_id: pago.mesa_id, reemplaza: pago.id },
      })
      const { data, error: renewalError } = await db.rpc('renovar_qr_pey', {
        p_id: pago.id, p_qr: qr.peyChargeId, p_cadena: qr.qrPayload, p_expira: qr.expiraEn, p_modo: qr.modo,
      }).single<PagoRow>()
      if (renewalError || !data) return sendError(res, 409, 'Verifica el estado actual del cobro.')
      return res.status(200).json({ ok: true, renovado: true, pago: publico(data) })
    }
    if (body.action !== 'resend') return sendError(res, 400, 'Acción inválida.')
    if (visible.estatus !== 'PENDING') return sendError(res, 409, 'El cobro no está vigente.')
    const canal = body.canal ?? 'link'
    if (!['link','qr','sms','whatsapp'].includes(canal)) return sendError(res, 400, 'Canal inválido.')
    const now = new Date().toISOString()
    const { data, error: resendError } = await db.from('pagos').update({
      reenvios_count: pago.reenvios_count+1, ultimo_reenvio_en: now, ultimo_canal_reenvio: canal,
    }).eq('id', pago.id).eq('estatus','PENDING').gt('expira_en', now)
      .eq('reenvios_count', pago.reenvios_count).select('*').maybeSingle<PagoRow>()
    if (resendError || !data) return sendError(res, 409, 'El pago cambió. Vuelve a consultar.')
    return res.status(200).json({ ok: true, canal, pago: publico(data) })
  } catch {
    return sendError(res, 503, 'No se pudo procesar el cobro.')
  }
}
