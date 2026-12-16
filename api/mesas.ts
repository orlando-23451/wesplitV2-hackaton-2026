import { sessionId } from './_lib/session.js'
import { camposDePago, estadoApi, estados, type MesaRow } from './_lib/mesas.js'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { crearCobroPey } from './_lib/pey.js'
import {
  flujoApi,
  flujos,
  generarHex32,
  handleCorsAndMethod,
  normalizarTelefonoE164,
  normalizarTipoFlujo,
  parseJsonBody,
  sendError,
} from './_lib/shared.js'
import {
  getSupabaseAdmin,
  type ChargeBatch,
  type PagoRow,
  type PaymentMode,
  type SharedPayment,
  type TableRecord,
  type TipOption,
} from './_lib/supabase.js'

interface DivisionInput {
  label?: string
  etiqueta?: string
  telefono?: string
  phone?: string
  amountCents?: number
  monto_centavos?: number
  amountInput?: string | null
}

interface CrearMesaBody {
  tipo_flujo?: string
  tipoFlujo?: string
  usuario_id?: string
  usuarioId?: string
  creador_telefono?: string
  creadorTelefono?: string
  telefono?: string
  numero_mesa?: string
  tableNumber?: string
  atendio?: string
  attendedBy?: string
  nombre_evento?: string
  eventName?: string
  modo_pago?: PaymentMode
  mode?: PaymentMode
  consumo_centavos?: number
  consumptionCents?: number
  propina_centavos?: number
  tipCents?: number
  propina_opcion?: TipOption | string
  tipOption?: TipOption | string
  personas?: number
  amountInputs?: (string | null)[]
  divisiones?: DivisionInput[]
  payments?: DivisionInput[]
  expiracionMinutos?: number
  [key: string]: unknown
}

function parseTipOption(raw: unknown): TipOption {
  if (raw === 'Otro') return 'Otro'
  const num = Number(raw)
  if (num === 0 || num === 10 || num === 15 || num === 20) return num
  return 0
}

function buildChargeBatch(mesa: MesaRow, pagos: PagoRow[]): ChargeBatch {
  const orderedPagos = [...pagos].sort((a, b) => a.orden - b.orden)
  const payments: SharedPayment[] = orderedPagos.map((pago) => ({
    href: buildPaymentHref(mesa, pago),
    label: pago.etiqueta,
    amountCents: Number(pago.monto_centavos),
    paid: pago.estatus === 'PAID',
  }))

  const amountInputs = orderedPagos.map(({ metadata }) =>
    typeof metadata?.amountInput === 'string' ? metadata.amountInput : null,
  )

  return {
    mode: mesa.modo === 'SOLO' ? 'single' : 'split',
    tipCents: Number(mesa.propina_centavos),
    tipOption: mesa.propina_tipo === 'LIBRE' ? 'Otro' : parseTipOption(mesa.propina_porcentaje),
    ...(amountInputs.length > 0 ? { amountInputs } : {}),
    payments,
  }
}

function buildTableRecord(mesa: MesaRow): TableRecord | undefined {
  if (mesa.tipo_flujo !== 'COMERCIO') return undefined
  return {
    path: `/cobro/${mesa.event_id}`,
    tableNumber: mesa.numero_mesa ?? '0',
    attendedBy: mesa.atendio ?? '',
    consumptionCents: Number(mesa.sub_centavos),
    createdAt: mesa.creada_en,
    ...(mesa.cerrada_en ? { closedAt: mesa.cerrada_en } : {}),
    ...(mesa.completada_en ? { paidAt: mesa.completada_en } : {}),
  }
}

function buildPaymentHref(mesa: MesaRow, pago: PagoRow) {
  return (mesa.tipo_flujo === 'GRUPO' ? '/evento/cobro/' : '/cobro/') + pago.public_token
}

function serializeMesaResponse(mesa: MesaRow, pagos: PagoRow[], telefono: string) {
  const orderedPagos = [...pagos].sort((a, b) => a.orden - b.orden)
  const tableRecord = buildTableRecord(mesa)

  return {
    id: mesa.id,
    path: `/cobro/${mesa.event_id}`,
    tipo_flujo: flujoApi(mesa.tipo_flujo),
    estatus: estadoApi(mesa),
    codigo_liberacion: mesa.codigo_liberacion,
    total_centavos: Number(mesa.total_centavos),
    pagado_centavos: Number(mesa.monto_pagado_centavos),
    consumo_centavos: Number(mesa.sub_centavos),
    propina_centavos: Number(mesa.propina_centavos),
    numero_mesa: mesa.numero_mesa,
    atendio: mesa.atendio ?? '',
    nombre_evento: mesa.titulo,
    creador_telefono: telefono,
    created_at: mesa.creada_en,
    pagada_at: mesa.completada_en,
    cerrada_at: mesa.cerrada_en,
    batch: buildChargeBatch(mesa, orderedPagos),
    ...(tableRecord ? { tableRecord } : {}),
    pagos: orderedPagos.map((pago) => ({
      id: pago.id,
      codigo_pago: pago.public_token,
      indice: pago.orden - 1,
      etiqueta: pago.etiqueta,
      href: buildPaymentHref(mesa, pago),
      telefono_ultimos4: pago.telefono_ultimos4,
      monto_centavos: Number(pago.monto_centavos),
      pagado: pago.estatus === 'PAID',
      estatus: pago.estatus,
      referencia_pey: pago.pey_referencia,
      qr_payload: pago.qr_payload,
      expira_en: pago.expira_en,
      pagado_at: pago.pagado_en,
      reenvios_count: pago.reenvios_count,
      renovaciones_count: pago.renovaciones_count,
    })),
  }
}

/**
 * Distribuye un total en centavos entre `count` personas sin perder centavos por redondeo,
 * replicando la lógica de `CustomerView.tsx` y `EventView.tsx`.
 */
function distribuirEquitativo(totalCents: number, count: number): number[] {
  const base = Math.floor(totalCents / count)
  const remainder = totalCents % count
  return Array.from({ length: count }, (_, idx) => base + (idx < remainder ? 1 : 0))
}

/**
 * Endpoints `GET` y `POST /api/mesas`:
 * - `GET`: Lista cuentas (`evento` o `restaurante`) o consulta una por `path` / `mesa_id`,
 *   devolviendo el objeto `batch` compatible con `ChargeBatch` (sin exponer `mesa_secretos`).
 * - `POST`: Crea la mesa/evento, guarda credenciales privadas en `mesa_secretos` y genera
 *   las divisiones individuales en `pagos` + Pey, devolviendo `path` (`/cobro/<32-hex>`) y `batch`.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!handleCorsAndMethod(req, res, ['GET', 'POST'])) return

  const owner = sessionId(req)
  if (!owner) return sendError(res, 401, 'Inicia sesión.')
  res.setHeader('Cache-Control', 'private, no-store')
  const supabase = getSupabaseAdmin()

  if (req.method === 'GET') {
    try {
      const tipoFlujoRaw = req.query.tipo_flujo ?? req.query.tipoFlujo
      const tipoFlujo = tipoFlujoRaw !== undefined ? normalizarTipoFlujo(tipoFlujoRaw) : null
      if (tipoFlujoRaw !== undefined && !tipoFlujo) {
        return sendError(res, 400, "El parámetro 'tipo_flujo' debe ser 'evento' o 'restaurante'.")
      }

      const telefonoParam = req.query.telefono ?? req.query.creador_telefono ?? req.query.creadorTelefono
      let creadorTelefono: string | undefined
      if (telefonoParam !== undefined && String(telefonoParam).trim() !== '') {
        try {
          creadorTelefono = normalizarTelefonoE164(telefonoParam)
        } catch (error) {
          return sendError(res, 400, error instanceof Error ? error.message : 'Teléfono inválido.')
        }
      }

      const pathParam = typeof req.query.path === 'string' ? req.query.path.split('?')[0].trim() : ''
      const mesaIdParam = typeof req.query.mesa_id === 'string' ? req.query.mesa_id.trim() : ''
      const usuarioIdParam = typeof req.query.usuario_id === 'string' ? req.query.usuario_id.trim() : ''
      const estatusParam = typeof req.query.estatus === 'string' ? req.query.estatus.trim() : ''
      const limitParam = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 100)

      let query = supabase
        .from('mesas')
        .select('*, creador:usuarios!inner(telefono_e164)')
        .eq('creador_id', owner)
        .order('creada_en', { ascending: false })
        .limit(limitParam)

      if (tipoFlujo) query = query.eq('tipo_flujo', flujos[tipoFlujo])
      if (creadorTelefono) query = query.eq('creador.telefono_e164', creadorTelefono)
      if (usuarioIdParam) query = query.eq('creador_id', usuarioIdParam)
      if (estatusParam === 'cerrada') {
        query = query.not('cerrada_en', 'is', null)
      } else if (estatusParam) {
        if (!Object.hasOwn(estados, estatusParam)) return sendError(res, 400, 'Estatus inválido.')
        query = query.eq('estatus', estados[estatusParam as keyof typeof estados]).is('cerrada_en', null)
      }
      if (mesaIdParam) query = query.eq('id', mesaIdParam)
      if (pathParam) {
        query = query.eq('event_id', pathParam.replace(/^\/cobro\//, ''))
      }

      const { data: mesas, error: mesasError } = await query
        .returns<Array<MesaRow & { creador: { telefono_e164: string } }>>()
      if (mesasError) {
        return sendError(res, 500, 'Error al consultar las cuentas en Supabase.', mesasError.message)
      }

      if (!mesas || mesas.length === 0) {
        return res.status(200).json({ ok: true, cuentas: [] })
      }

      const mesaIds = mesas.map((m) => m.id)
      const { data: pagos, error: pagosError } = await supabase
        .from('pagos')
        .select('*')
        .in('mesa_id', mesaIds)
        .neq('estatus', 'SUPERSEDED')
        .order('orden', { ascending: true })
        .returns<PagoRow[]>()

      if (pagosError) {
        return sendError(res, 500, 'Error al consultar las divisiones de pago.', pagosError.message)
      }

      const pagosPorMesa = new Map<string, PagoRow[]>()
      for (const pago of pagos ?? []) {
        const list = pagosPorMesa.get(pago.mesa_id) ?? []
        list.push(pago)
        pagosPorMesa.set(pago.mesa_id, list)
      }

      const cuentas = mesas.map((mesa) =>
        serializeMesaResponse(mesa, pagosPorMesa.get(mesa.id) ?? [], mesa.creador.telefono_e164),
      )

      // Si se consultó un `path` o `mesa_id` específico, devolvemos también campos de conveniencia en la raíz.
      if (pathParam || mesaIdParam) {
        const cuenta = cuentas[0]
        return res.status(200).json({
          ok: true,
          path: cuenta.path,
          batch: cuenta.batch,
          cuenta,
          cuentas,
        })
      }

      return res.status(200).json({ ok: true, cuentas })
    } catch (error) {
      return sendError(
        res,
        500,
        error instanceof Error ? error.message : 'Error inesperado al listar cuentas.',
      )
    }
  }

  // Flujo `POST /api/mesas`
  let body: CrearMesaBody
  try {
    body = await parseJsonBody<CrearMesaBody>(req)
  } catch {
    return sendError(res, 400, 'El cuerpo de la petición debe ser JSON válido.')
  }

  if (body.secretos != null || body.destino_id != null || body.bankAccountId != null) {
    return sendError(res, 400, 'El destino CoDi se configura en el servidor. Omite secretos y destino.')
  }

  const tipoFlujo = normalizarTipoFlujo(body.tipo_flujo ?? body.tipoFlujo)
  if (!tipoFlujo) {
    return sendError(res, 400, "El campo 'tipo_flujo' es obligatorio y debe ser 'evento' o 'restaurante'.")
  }

  let creadorTelefono: string
  try {
    creadorTelefono = normalizarTelefonoE164(
      body.creador_telefono ?? body.creadorTelefono ?? body.telefono,
    )
  } catch (error) {
    return sendError(res, 400, error instanceof Error ? error.message : 'Teléfono del creador inválido.')
  }

  const consumptionCents = Number(body.consumo_centavos ?? body.consumptionCents)
  if (!Number.isSafeInteger(consumptionCents) || consumptionCents <= 0 || consumptionCents > 1_000_000_000) {
    return sendError(res, 400, "El campo 'consumo_centavos' debe ser un entero entre 1 y 1000000000.")
  }

  const tipCentsRaw = body.propina_centavos ?? body.tipCents ?? 0
  const tipCents = Number(tipCentsRaw)
  if (!Number.isSafeInteger(tipCents) || tipCents < 0 || tipCents > 1_000_000_000) {
    return sendError(res, 400, "El campo 'propina_centavos' debe ser un entero entre 0 y 1000000000.")
  }

  const totalCents = consumptionCents + tipCents
  const mode: PaymentMode = body.modo_pago === 'split' || body.mode === 'split' ? 'split' : 'single'
  const tipOption = parseTipOption(body.propina_opcion ?? body.tipOption ?? (tipCents > 0 ? 'Otro' : 0))

  if (typeof tipOption === 'number' && tipOption > 0 && Math.round(consumptionCents * tipOption / 100) !== tipCents) {
    return sendError(res, 400, 'La propina no corresponde al porcentaje.')
  }

  const numeroMesa =
    typeof (body.numero_mesa ?? body.tableNumber) === 'string'
      ? String(body.numero_mesa ?? body.tableNumber).trim()
      : ''
  const atendio =
    typeof (body.atendio ?? body.attendedBy) === 'string'
      ? String(body.atendio ?? body.attendedBy).trim()
      : ''
  const nombreEvento =
    typeof (body.nombre_evento ?? body.eventName) === 'string'
      ? String(body.nombre_evento ?? body.eventName).trim()
      : ''

  if (tipoFlujo === 'restaurante' && !/^\d+$/.test(numeroMesa)) {
    return sendError(res, 400, "Para cuentas de 'restaurante', 'numero_mesa' debe contener solo dígitos.")
  }

  const rawDivisions = body.divisiones ?? body.payments
  let divisionsNormalized: Array<{
    etiqueta: string
    montoCentavos: number
    telefonoPagador: string | null
    amountInput: string | null
  }>

  try {
    if (mode === 'single') {
      const firstDiv = Array.isArray(rawDivisions) && rawDivisions.length > 0 ? rawDivisions[0] : undefined
      const telefonoPagador = firstDiv?.telefono ?? firstDiv?.phone
        ? normalizarTelefonoE164(firstDiv.telefono ?? firstDiv.phone)
        : null

      divisionsNormalized = [
        {
          etiqueta: firstDiv?.label?.trim() || firstDiv?.etiqueta?.trim() || 'Pago único',
          montoCentavos: totalCents,
          telefonoPagador,
          amountInput: null,
        },
      ]
    } else if (Array.isArray(rawDivisions) && rawDivisions.length > 0) {
      const hasExplicitAmounts = rawDivisions.some(
        (d) => d.amountCents !== undefined || d.monto_centavos !== undefined,
      )
      const fallbackAmounts = distribuirEquitativo(totalCents, rawDivisions.length)

      divisionsNormalized = rawDivisions.map((div, idx) => {
        const rawAmount = div.amountCents ?? div.monto_centavos
        const montoCentavos = hasExplicitAmounts ? Number(rawAmount) : fallbackAmounts[idx]

        if (!Number.isSafeInteger(montoCentavos) || montoCentavos <= 0) {
          throw new Error(`La división #${idx + 1} debe tener un monto en centavos mayor a 0.`)
        }

        const rawPhone = div.telefono ?? div.phone
        const telefonoPagador =
          rawPhone && String(rawPhone).trim() !== '' ? normalizarTelefonoE164(rawPhone) : null

        const defaultLabel =
          tipoFlujo === 'restaurante' ? `Comensal ${idx + 1}` : `Persona ${idx + 1}`

        return {
          etiqueta: div.label?.trim() || div.etiqueta?.trim() || defaultLabel,
          montoCentavos,
          telefonoPagador,
          amountInput:
            typeof div.amountInput === 'string'
              ? div.amountInput
              : body.amountInputs?.[idx] ?? null,
        }
      })

      const sumaCentavos = divisionsNormalized.reduce((sum, item) => sum + item.montoCentavos, 0)
      if (sumaCentavos !== totalCents) {
        throw new Error(
          `La suma de las divisiones (${sumaCentavos} centavos) debe coincidir con el total (${totalCents} centavos).`,
        )
      }
    } else {
      const personas = Number(body.personas ?? 2)
      if (!Number.isSafeInteger(personas) || personas < 1 || personas > 50) {
        return sendError(res, 400, "En modo 'split' indica 'divisiones' o 'personas' entre 1 y 50.")
      }
      const montos = distribuirEquitativo(totalCents, personas)
      divisionsNormalized = montos.map((montoCentavos, idx) => ({
        etiqueta: tipoFlujo === 'restaurante' ? `Comensal ${idx + 1}` : `Persona ${idx + 1}`,
        montoCentavos,
        telefonoPagador: null,
        amountInput: body.amountInputs?.[idx] ?? null,
      }))
    }
  } catch (error) {
    return sendError(res, 400, error instanceof Error ? error.message : 'Divisiones de pago inválidas.')
  }

  if (divisionsNormalized.length > 50 || divisionsNormalized.some(d => d.montoCentavos < 1 || d.montoCentavos > 1_000_000_000)) {
    return sendError(res, 400, 'Se permiten hasta 50 personas con 1 a 1000000000 centavos por pago.')
  }

  try {
    const { data: usuario, error: usuarioError } = await supabase
      .from('usuarios')
      .select('id')
      .eq('id', owner)
      .eq('telefono_e164', creadorTelefono)
      .eq('activo', true)
      .maybeSingle<{ id: string }>()
    if (usuarioError) return sendError(res, 500, 'Error al consultar el creador.', usuarioError.message)
    if (!usuario) return sendError(res, 404, 'El creador debe tener una cuenta activa.')
    const usuarioId = body.usuario_id ?? body.usuarioId
    if (usuarioId && usuarioId !== usuario.id) return sendError(res, 400, 'El creador no coincide con el teléfono.')

    const codigoPath = generarHex32()
    const reparto = distribuirEquitativo(totalCents, divisionsNormalized.length)

    // 1. Insertar la cuenta principal en `mesas`
    const { data: mesaCreada, error: mesaError } = await supabase
      .from('mesas')
      .insert({
        creador_id: usuario.id,
        event_id: codigoPath,
        tipo_flujo: flujos[tipoFlujo],
        numero_mesa: tipoFlujo === 'restaurante' ? numeroMesa : null,
        atendio: tipoFlujo === 'restaurante' ? atendio : null,
        titulo: tipoFlujo === 'evento' ? nombreEvento || 'Evento' : null,
        sub_centavos: consumptionCents,
        ...camposDePago(mode, tipOption, tipCents),
        num_personas: divisionsNormalized.length,
        division_personalizada: divisionsNormalized.some(
          (d, i) => d.amountInput != null || d.montoCentavos !== reparto[i],
        ),
      })
      .select('*')
      .single<MesaRow>()

    if (mesaError || !mesaCreada) {
      return sendError(res, 500, 'No se pudo crear la cuenta en la tabla mesas.', mesaError?.message)
    }

    // El destino nulo usa la cuenta CoDi de la API key. Nunca se toma del cliente.
    const { error: secretosError } = await supabase.from('mesa_secretos').insert({
      mesa_id: mesaCreada.id,
      organizer_token_hash: null,
      destino_id: null,
    })

    if (secretosError) {
      await supabase.from('mesas').update({ estatus: 'CANCELADA' }).eq('id', mesaCreada.id).eq('estatus', 'ACTIVA')
      return sendError(
        res,
        500,
        'No se pudieron resguardar las credenciales en mesa_secretos.',
        secretosError.message,
      )
    }

    if (body.borrador === true && tipoFlujo === 'restaurante') {
      return res.status(201).json({ ok: true, cuenta: serializeMesaResponse(mesaCreada, [], creadorTelefono) })
    }

    // 3. Crear los cobros en Pey y registrar las divisiones individuales en `pagos`
    const expiracionMinutos =
      typeof body.expiracionMinutos === 'number' && body.expiracionMinutos > 0
        ? body.expiracionMinutos
        : undefined

    const pagosParaInsertar = await Promise.all(
      divisionsNormalized.map(async (div, indice) => {
        const codigoPago = generarHex32()
        const referenciaPey = `ws_${codigoPath.slice(0, 8)}_${codigoPago.slice(0, 12)}`
        const concepto =
          tipoFlujo === 'restaurante'
            ? `Mesa ${numeroMesa} - ${div.etiqueta}`
            : `${nombreEvento || 'Evento'} - ${div.etiqueta}`

        const cobroPey = await crearCobroPey({
          referencia: referenciaPey,
          montoCentavos: div.montoCentavos,
          concepto,
          expiracionMinutos,
          metadata: {
            mesa_id: mesaCreada.id,
            tipo_flujo: tipoFlujo,
            indice,
          },
        })

        return {
          orden: indice + 1,
          etiqueta: div.etiqueta,
          tipo: mode === 'single' ? 'UNICO'
            : div.amountInput != null || div.montoCentavos !== reparto[indice] ? 'PERSONALIZADO' : 'CUOTA',
          metodo: 'QR',
          telefono_ultimos4: div.telefonoPagador?.slice(-4) ?? null,
          monto_centavos: div.montoCentavos,
          pey_referencia: cobroPey.peyChargeId,
          qr_payload: cobroPey.qrPayload,
          expira_en: cobroPey.expiraEn,
          metadata: { modo: cobroPey.modo, amountInput: div.amountInput },
        }
      }),
    ).catch(async (error) => {
      await supabase.from('mesas').update({ estatus: 'CANCELADA' }).eq('id', mesaCreada.id).eq('estatus', 'ACTIVA')
      throw error
    })

    // La RPC original asigna los tokens. El adaptador vincula cada QR dentro de la misma transacción.
    const { data: pagosCreados, error: pagosError } = await supabase.rpc('configurar_cobros_pey', {
      p_mesa: mesaCreada.id,
      p_version: mesaCreada.version,
      p_datos: {
        ...camposDePago(mode, tipOption, tipCents),
        division_personalizada: pagosParaInsertar.some(p => p.tipo === 'PERSONALIZADO'),
      },
      p_pagos: pagosParaInsertar,
    })

    if (pagosError || !Array.isArray(pagosCreados) || pagosCreados.length !== pagosParaInsertar.length) {
      // Ante una respuesta perdida, no cancelar un lote que ya se haya confirmado.
      await supabase.from('mesas').update({ estatus: 'CANCELADA' })
        .eq('id', mesaCreada.id).eq('version', mesaCreada.version).eq('estatus', 'ACTIVA')
      return sendError(res, 503, 'No se pudo verificar el lote. Consulta el historial antes de reintentar.')
    }

    const respuesta = serializeMesaResponse(mesaCreada, pagosCreados, creadorTelefono)
    return res.status(201).json({
      ok: true,
      path: respuesta.path,
      batch: respuesta.batch,
      ...(respuesta.tableRecord ? { tableRecord: respuesta.tableRecord } : {}),
      cuenta: respuesta,
    })
  } catch (error) {
    return sendError(
      res,
      500,
      error instanceof Error ? error.message : 'Error interno al crear la cuenta.',
    )
  }
}
