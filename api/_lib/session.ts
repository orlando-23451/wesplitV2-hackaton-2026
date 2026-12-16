import { createHmac, timingSafeEqual } from 'node:crypto'
import type { VercelRequest, VercelResponse } from '@vercel/node'

function signature(value: string) {
  const secret = process.env.SESSION_SECRET?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!secret) throw new Error('Falta la clave del servidor.')
  return createHmac('sha256', secret).update('wesplit-session-v1:' + value).digest('hex')
}

export function setSession(res: VercelResponse, id: string) {
  const value = id + '.' + (Date.now() + 8 * 3600_000)
  const cookie = id ? value + '.' + signature(value) : ''
  const secure = process.env.VERCEL || process.env.NODE_ENV === 'production' ? '; Secure' : ''
  res.setHeader('Set-Cookie', 'wesplit=' + cookie + '; Path=/api; HttpOnly; SameSite=Strict; Max-Age=' + (id ? 28800 : 0) + secure)
}

export function sessionId(req: VercelRequest) {
  const [id, expires, mac] = (req.cookies?.wesplit ?? '').split('.')
  if (!id || !(Number(expires) > Date.now()) || !/^[a-f0-9]{64}$/.test(mac)) return null
  return timingSafeEqual(Buffer.from(mac), Buffer.from(signature(id+'.'+expires))) ? id : null
}
