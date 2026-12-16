import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import type { AccountType, TipoFlujo } from './supabase.js'

export const flujos = { restaurante: 'COMERCIO', evento: 'GRUPO' } as const

export function flujoApi(tipo: typeof flujos[TipoFlujo]): TipoFlujo {
  return tipo === 'COMERCIO' ? 'restaurante' : 'evento'
}

const SCRYPT_KEYLEN = 64

/**
 * Normaliza un número telefónico a formato E.164 (por defecto México `+52`).
 * Ejemplos válidos: "33 1234 5678", "523312345678", "+523312345678", "5213312345678".
 */
export function normalizarTelefonoE164(rawPhone: unknown): string {
  const value = String(rawPhone ?? '').trim()
  const hadPlus = value.startsWith('+')
  const digits = value.replace(/\D/g, '')

  if (!digits) {
    throw new Error('El número telefónico es obligatorio.')
  }

  // Número nacional mexicano de 10 dígitos -> +52XXXXXXXXXX
  if (!hadPlus && digits.length === 10) {
    return `+52${digits}`
  }

  // Prefijo 52 sin '+' (12 dígitos) -> +52XXXXXXXXXX
  if (digits.length === 12 && digits.startsWith('52')) {
    return `+${digits}`
  }

  // Formato legacy móvil mexicano 521 + 10 dígitos -> +52XXXXXXXXXX
  if (digits.length === 13 && digits.startsWith('521')) {
    return `+52${digits.slice(3)}`
  }

  // Formato internacional E.164 explícito (10 a 15 dígitos después de '+')
  if (hadPlus && digits.length >= 10 && digits.length <= 15 && !digits.startsWith('0')) {
    return `+${digits}`
  }

  throw new Error('Número telefónico inválido. Usa 10 dígitos nacionales o formato E.164 (+52...).')
}

/**
 * Devuelve la versión local de 10 dígitos para teléfonos mexicanos (`+52...`),
 * compatible con `onEnter(type, phone)` en `src/Login.tsx`.
 */
export function extraerTelefonoLocal(e164: string): string {
  const digits = e164.replace(/\D/g, '')
  return digits.length === 12 && digits.startsWith('52') ? digits.slice(2) : digits
}

/**
 * Normaliza `'Evento' | 'Restaurante' | 'evento' | 'restaurante'` hacia `TipoFlujo`.
 */
export function normalizarTipoFlujo(value: unknown): TipoFlujo | null {
  const normalized = String(value ?? '').trim().toLowerCase()
  if (normalized === 'evento') return 'evento'
  if (normalized === 'restaurante') return 'restaurante'
  return null
}

/**
 * Convierte `TipoFlujo` al literal `AccountType` esperado por `src/Login.tsx`.
 */
export function toAccountType(tipoFlujo: TipoFlujo): AccountType {
  return tipoFlujo === 'evento' ? 'Evento' : 'Restaurante'
}

/**
 * Genera un identificador hexadecimal de 32 caracteres (`[a-f0-9]{32}`),
 * compatible con `batchKey` en `src/chargeBatch.ts` y `App.tsx`.
 */
export function generarHex32(): string {
  return randomBytes(16).toString('hex')
}

/**
 * Genera un hash seguro usando Node `scrypt` con salt aleatorio de 16 bytes.
 */
export function hashScrypt(secret: string): string {
  const salt = randomBytes(16).toString('hex')
  const derived = scryptSync(secret, salt, SCRYPT_KEYLEN).toString('hex')
  return `scrypt$${salt}$${derived}`
}

/**
 * Verifica una contraseña o PIN contra un hash generado con `hashScrypt`.
 */
export function verifyScrypt(secret: string, storedHash: string): boolean {
  const parts = storedHash.split('$')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false

  const [, salt, expectedHex] = parts
  if (!salt || !expectedHex) return false

  try {
    const expectedBuf = Buffer.from(expectedHex, 'hex')
    const actualBuf = scryptSync(secret, salt, expectedBuf.length)
    return expectedBuf.length === actualBuf.length && timingSafeEqual(expectedBuf, actualBuf)
  } catch {
    return false
  }
}

/**
 * Configura cabeceras CORS básicas y responde preflight `OPTIONS` si aplica.
 */
export function handleCorsAndMethod(
  req: VercelRequest,
  res: VercelResponse,
  allowedMethods: string[],
): boolean {
  const allowHeader = [...allowedMethods, 'OPTIONS'].join(', ')
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', allowHeader)
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') {
    res.status(204).end()
    return false
  }

  if (!req.method || !allowedMethods.includes(req.method)) {
    res.setHeader('Allow', allowHeader)
    res.status(405).json({ ok: false, error: `Método ${req.method ?? 'desconocido'} no permitido.` })
    return false
  }

  return true
}

/**
 * Lee y parsea de forma segura el cuerpo JSON de una petición Vercel.
 */
export async function parseJsonBody<T extends Record<string, unknown>>(req: VercelRequest): Promise<T> {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      return (req.body.trim() ? JSON.parse(req.body) : {}) as T
    }
    if (Buffer.isBuffer(req.body)) {
      const text = req.body.toString('utf8').trim()
      return (text ? JSON.parse(text) : {}) as T
    }
    if (typeof req.body === 'object') {
      return req.body as T
    }
  }

  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {} as T
  return JSON.parse(raw) as T
}

export function sendError(res: VercelResponse, status: number, error: string, details?: unknown) {
  return res.status(status).json({
    ok: false,
    error,
    ...(details !== undefined ? { details } : {}),
  })
}
