import { setSession } from './_lib/session.js'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import {
  extraerTelefonoLocal,
  flujoApi,
  flujos,
  handleCorsAndMethod,
  hashScrypt,
  normalizarTelefonoE164,
  normalizarTipoFlujo,
  parseJsonBody,
  sendError,
  toAccountType,
  verifyScrypt,
} from './_lib/shared.js'
import { getSupabaseAdmin, type UsuarioRow } from './_lib/supabase.js'

interface AuthRequestBody {
  action?: 'login' | 'register' | 'logout'
  telefono?: string
  phone?: string
  username?: string
  password?: string
  passwordConfirmation?: string
  accountType?: string
  tipoCuenta?: string
  tipo_cuenta?: string
  nombre?: string
  [key: string]: unknown
}

function serializeUsuario(row: UsuarioRow) {
  return {
    id: row.id,
    telefono: row.telefono_e164,
    telefonoLocal: extraerTelefonoLocal(row.telefono_e164),
    accountType: toAccountType(flujoApi(row.tipo_cuenta)),
    tipoFlujo: flujoApi(row.tipo_cuenta),
    nombre: row.nombre ?? '',
    activo: row.activo,
    ultimoAccesoAt: row.ultimo_acceso_en,
    createdAt: row.creado_en,
  }
}

/**
 * Endpoint `POST /api/auth` para `login` y `register`.
 * Normaliza teléfonos a E.164 (`+52...`) y verifica contraseñas con `scrypt`
 * contra la tabla `usuarios`.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!handleCorsAndMethod(req, res, ['POST'])) return

  let body: AuthRequestBody
  try {
    body = await parseJsonBody<AuthRequestBody>(req)
  } catch {
    return sendError(res, 400, 'El cuerpo de la petición debe ser JSON válido.')
  }

  const action = body.action
  if (action === 'logout') {
    setSession(res, '')
    return res.status(200).json({ ok: true })
  }
  if (action !== 'login' && action !== 'register') {
    return sendError(res, 400, "El campo 'action' debe ser 'login' o 'register'.")
  }

  let telefonoE164: string
  try {
    telefonoE164 = normalizarTelefonoE164(body.telefono ?? body.phone ?? body.username)
  } catch (error) {
    return sendError(res, 400, error instanceof Error ? error.message : 'Teléfono inválido.')
  }

  const password = typeof body.password === 'string' ? body.password : ''
  if (!password) {
    return sendError(res, 400, 'La contraseña es obligatoria.')
  }

  const requestedTypeRaw = body.accountType ?? body.tipoCuenta ?? body.tipo_cuenta
  const requestedType = requestedTypeRaw !== undefined ? normalizarTipoFlujo(requestedTypeRaw) : null
  if (requestedTypeRaw !== undefined && !requestedType) {
    return sendError(res, 400, "El tipo de cuenta debe ser 'Evento' o 'Restaurante'.")
  }

  try {
    const supabase = getSupabaseAdmin()

    if (action === 'register') {
      if (password.length < 6) {
        return sendError(res, 400, 'La contraseña debe tener al menos 6 caracteres.')
      }

      if (typeof body.passwordConfirmation === 'string' && body.passwordConfirmation !== password) {
        return sendError(res, 400, 'Las contraseñas deben coincidir.')
      }

      const tipoCuenta = requestedType ?? 'evento'
      const nombre = typeof body.nombre === 'string' ? body.nombre.trim() : ''
      const passwordHash = hashScrypt(password)

      const { data: created, error: insertError } = await supabase
        .from('usuarios')
        .insert({
          telefono_e164: telefonoE164,
          password_hash: passwordHash,
          tipo_cuenta: flujos[tipoCuenta],
          nombre,
          activo: true,
          ultimo_acceso_en: new Date().toISOString(),
        })
        .select('*')
        .single<UsuarioRow>()

      if (insertError) {
        if (insertError.code === '23505') {
          return sendError(res, 409, 'Ya existe una cuenta registrada con este número telefónico.')
        }
        return sendError(res, 500, 'No se pudo registrar el usuario en Supabase.', insertError.message)
      }

      setSession(res, created.id)
      return res.status(201).json({
        ok: true,
        action: 'register',
        usuario: serializeUsuario(created),
      })
    }

    // Flujo de `login`
    const { data: usuario, error: queryError } = await supabase
      .from('usuarios')
      .select('*')
      .eq('telefono_e164', telefonoE164)
      .maybeSingle<UsuarioRow>()

    if (queryError) {
      return sendError(res, 500, 'Error al consultar el usuario en Supabase.', queryError.message)
    }

    if (!usuario || !verifyScrypt(password, usuario.password_hash)) {
      return sendError(res, 401, 'Teléfono o contraseña incorrectos.')
    }

    if (!usuario.activo) {
      return sendError(res, 403, 'La cuenta se encuentra desactivada.')
    }

    if (requestedType && usuario.tipo_cuenta !== flujos[requestedType]) {
      return sendError(
        res,
        403,
        `Este número está registrado como cuenta de tipo ${toAccountType(flujoApi(usuario.tipo_cuenta))}.`,
      )
    }

    const ultimoAccesoAt = new Date().toISOString()
    const { data: acceso, error: accesoError } = await supabase
      .from('usuarios')
      .update({ ultimo_acceso_en: ultimoAccesoAt })
      .eq('id', usuario.id)
      .eq('activo', true)
      .select('id')
      .maybeSingle()
    if (accesoError) return sendError(res, 500, 'No se pudo registrar el acceso.')
    if (!acceso) return sendError(res, 403, 'La cuenta no está disponible.')

    setSession(res, usuario.id)
    return res.status(200).json({
      ok: true,
      action: 'login',
      usuario: serializeUsuario({ ...usuario, ultimo_acceso_en: ultimoAccesoAt }),
    })
  } catch (error) {
    return sendError(
      res,
      500,
      error instanceof Error ? error.message : 'Error interno en el servidor de autenticación.',
    )
  }
}
