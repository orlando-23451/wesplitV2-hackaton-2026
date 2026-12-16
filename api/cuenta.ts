import type { VercelRequest, VercelResponse } from '@vercel/node'
import { camposDePago, type MesaRow } from './_lib/mesas.js'
import { crearCobroPey } from './_lib/pey.js'
import { generarHex32, handleCorsAndMethod, normalizarTelefonoE164, parseJsonBody, sendError } from './_lib/shared.js'
import { getSupabaseAdmin, type TipOption } from './_lib/supabase.js'

type Division = {
  version?: number
  mode: 'single' | 'split'
  tipOption: TipOption
  tipCents: number
  payments: { amountCents: number; amountInput?: string; phone?: string }[]
}

// Enlace de la mesa. Solo se comparte información para dividir y pagar.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!handleCorsAndMethod(req, res, ['GET','POST'])) return
  res.setHeader('Cache-Control','private, no-store')
  const token = req.query.token
  if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) return sendError(res,400,'Token inválido.')
  const db = getSupabaseAdmin()
  const { data: mesa, error } = await db.from('mesas').select('*').eq('event_id',token)
    .eq('tipo_flujo','COMERCIO').neq('estatus','CANCELADA').is('cerrada_en',null)
    .gt('expira_en',new Date().toISOString()).maybeSingle<MesaRow>()
  if (error || !mesa) return sendError(res,404,'Mesa no disponible.')
  const charge = { tableNumber: mesa.numero_mesa, attendedBy: mesa.atendio ?? '', consumptionCents: mesa.sub_centavos }
  type Item = { public_token: string; etiqueta: string; monto_centavos: number; estatus: string }
  const resumen = ({ public_token, etiqueta, monto_centavos, estatus }: Item) =>
    ({ public_token, etiqueta, monto_centavos, estatus })
  if (req.method === 'GET') {
    // La RPC incluye más datos para el servidor. Solo exponer lo que necesita la vista.
    const { data, error: readError } = await db.rpc('obtener_cuenta_publica', { p_token: token })
    if (readError || data?.vista !== 'CUENTA' || !Array.isArray(data.pagos)) {
      return sendError(res,503,'No se pudo consultar la cuenta.')
    }
    return res.json({ charge, pagos: data.pagos.map(resumen), version: mesa.version,
      editable: mesa.estatus === 'ACTIVA' && !mesa.bloqueada })
  }
  if (mesa.bloqueada || mesa.estatus !== 'ACTIVA') return sendError(res,409,'La mesa ya no admite cambios.')
  let body: Division
  let phones: (string | null)[]
  try {
    body = await parseJsonBody<Division>(req)
    // Solo una primera publicación admite omitir la versión. Nunca reemplazar por accidente.
    if (body.version !== undefined && body.version !== mesa.version) {
      return sendError(res,409,'La mesa cambió. Actualiza antes de editar.')
    }
    if (body.version === undefined) {
      const { data: previos, error: readError } = await db.from('pagos').select('id').eq('mesa_id',mesa.id).limit(1)
      if (readError) return sendError(res,503,'No se pudo verificar la división.')
      if (previos?.length) return sendError(res,409,'Para editar envía la versión actual de la mesa.')
    }
    const { payments, tipCents, tipOption, mode } = body
    if (!['single','split'].includes(mode) || ![0,10,15,20,'Otro'].includes(tipOption)
      || !Number.isSafeInteger(tipCents) || tipCents < 0 || tipCents > 1e9
      || (tipOption !== 'Otro' && Math.round(mesa.sub_centavos * tipOption / 100) !== tipCents)
      || !Array.isArray(payments) || !payments.length || payments.length > (mode === 'single' ? 1 : 50)
      || payments.some(p => !Number.isSafeInteger(p.amountCents) || p.amountCents < 1 || p.amountCents > 1e9)
      || payments.reduce((sum,p) => sum+p.amountCents,0) !== mesa.sub_centavos+tipCents) {
      return sendError(res,400,'Verifica los importes y la propina.')
    }
    phones = payments.map(p => p.phone ? normalizarTelefonoE164(p.phone).slice(-4) : null)
  } catch {
    return sendError(res,400,'Datos de división inválidos.')
  }
  const { data: secretos } = await db.from('mesa_secretos').select('destino_id').eq('mesa_id',mesa.id).maybeSingle()
  if (secretos?.destino_id !== null) return sendError(res,409,'Destino no disponible.')
  try {
    const rows = await Promise.all(body.payments.map(async (payment,i) => {
      const etiqueta = body.mode === 'single' ? 'Pago único' : 'Comensal ' + (i+1)
      const qr = await crearCobroPey({ referencia: generarHex32(), montoCentavos: payment.amountCents,
        concepto: 'Mesa ' + mesa.numero_mesa + ' - ' + etiqueta, metadata: { mesa_id: mesa.id, orden: i+1 } })
      return {
        etiqueta, orden: i+1, monto_centavos: payment.amountCents, telefono_ultimos4: phones[i],
        tipo: body.mode === 'single' ? 'UNICO' : payment.amountInput != null ? 'PERSONALIZADO' : 'CUOTA',
        pey_referencia: qr.peyChargeId, qr_payload: qr.qrPayload, expira_en: qr.expiraEn,
        metadata: { modo: qr.modo, amountInput: payment.amountInput ?? null },
      }
    }))
    const { data: saved, error: saveError } = await db.rpc('configurar_cobros_pey', {
      p_mesa: mesa.id, p_version: mesa.version, p_pagos: rows, p_datos: { ...camposDePago(body.mode,body.tipOption,body.tipCents),
        division_personalizada: rows.some(row => row.tipo === 'PERSONALIZADO') },
    })
    if (saveError) return sendError(res,409,'No se pudo guardar la división. Recarga la cuenta.')
    if (!Array.isArray(saved) || saved.length !== rows.length) throw new Error('Respuesta incompleta')
    return res.status(201).json({ charge, pagos: saved.map(resumen) })
  } catch {
    return sendError(res,503,'No se pudieron obtener los cobros.')
  }
}
