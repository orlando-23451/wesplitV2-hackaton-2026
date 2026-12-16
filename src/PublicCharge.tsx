import { useEffect, useState } from 'react'
import { toDataURL } from 'qrcode'
import { api, type PublicPayment } from './backend'
import { CustomerAccount } from './CustomerView'
import type { DemoCharge } from './demoCharge'
import { money } from './payment'

type Pago = Omit<PublicPayment, 'public_token'> & { qr_payload: string | null; simulacion: boolean; expira_en: string }
type Mesa = { charge: DemoCharge; pagos: PublicPayment[] }

export function PublicCharge({ token }: { token: string }) {
  const [mesa, setMesa] = useState<Mesa>()
  const [pago, setPago] = useState<Pago>()
  const [image, setImage] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    let timer: number
    async function update() {
      try {
        const response = await fetch('/api/cobros?token=' + token, { cache: 'no-store' })
        if (response.status === 404 && !location.pathname.startsWith('/evento/')) {
          const result = await api<Mesa>('cuenta?token=' + token)
          if (!active) return
          setMesa(result)
        } else {
          if (!response.ok) throw new Error()
          const { pago: row }: { pago: Pago } = await response.json()
          const qr = row.qr_payload && !row.simulacion
            ? await toDataURL(row.qr_payload, { width: 300, margin: 4 }) : ''
          if (!active) return
          setPago(row)
          setImage(qr)
        }
        setError('')
      } catch {
        if (active) setError('No se pudo verificar el cobro. Comprueba el enlace o vuelve a intentar.')
      }
      if (active) timer = window.setTimeout(update, 6000)
    }
    void update()
    return () => { active = false; clearTimeout(timer) }
  }, [token])
  if (mesa && !mesa.pagos.length && !error) return <CustomerAccount charge={mesa.charge} />
  return (
    <main className="shell workspace">
      <section className="card stack customer-individual" aria-live="polite">
        {error ? <p role="alert">{error}</p> : pago ? <>
          <h1>{pago.etiqueta}</h1>
          <strong className="charge-total">{money(pago.monto_centavos / 100)}</strong>
          {pago.estatus === 'PAID' ? <h2>Pago confirmado</h2>
            : pago.estatus !== 'PENDING' ? <p>Este QR ya no está vigente. Solicita el nuevo enlace.</p>
            : pago.simulacion ? <p>Simulación · Este cobro no acepta dinero real.</p>
            : <>
              <p>Pago real CoDi. Escanea el código una sola vez desde tu aplicación bancaria.</p>
              {image && <img src={image} style={{ maxWidth: '100%' }} alt="Código CoDi para pagar" />}
              <p>Vence a las {new Date(pago.expira_en).toLocaleTimeString('es-MX')}. Esperando confirmación…</p>
            </>}
        </> : mesa ? <>
          <h1>Mesa {mesa.charge.tableNumber}</h1>
          {mesa.pagos.map(row => <a key={row.public_token} href={'/cobro/' + row.public_token}>
            {row.etiqueta} · {money(row.monto_centavos / 100)} {row.estatus === 'PAID' && '· Pagado'}
          </a>)}
        </> : <p>Consultando el cobro…</p>}
      </section>
    </main>
  )
}
