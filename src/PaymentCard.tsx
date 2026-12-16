import { api, connected } from './backend'
import { useState } from 'react'
import { toDataURL } from 'qrcode'
import { money } from './payment'
import './ChargeDetail.css'

export function PaymentCard({ payment, reference, onTogglePaid }: {
  payment: { href: string; label: string; amountCents: number; paid: boolean }
  reference: string
  onTogglePaid: () => void
}) {
  const [qrImage, setQrImage] = useState('')
  const [showQr, setShowQr] = useState(false)
  const [error, setError] = useState('')

  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  async function manageQr() {
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const token = new URL(payment.href, location.origin).pathname.split('/').pop()
      const { pago } = await api<{ pago: { estatus: string } }>('cobros?token=' + token)
      if (pago.estatus === 'EXPIRED') {
        await api('cobros', { codigo_pago: token, action: 'refresh' })
        setShowQr(false)
        setNotice('Cobro renovado. El nuevo enlace aparecerá al actualizar el historial.')
      } else if (pago.estatus === 'PENDING') {
        await navigator.clipboard.writeText(new URL(payment.href, location.origin).href)
        setNotice('Enlace copiado para compartir.')
        await api('cobros', { codigo_pago: token, action: 'resend', canal: 'link' })
      } else {
        setNotice('El cobro ya no está pendiente.')
      }
    } catch {
      setError('No se pudo completar la acción. Revisa el estado de la cuenta.')
    } finally {
      setBusy(false)
    }
  }

  async function toggleQr() {
    if (showQr) {
      setShowQr(false)
      return
    }
    try {
      const href = new URL(payment.href, window.location.origin).href
      if (!qrImage) setQrImage(await toDataURL(href, { width: 256, margin: 4 }))
      setShowQr(true)
      setError('')
    } catch {
      setError('No se pudo mostrar el QR. Intenta de nuevo.')
    }
  }

  return (
    <article className="card charge-payment-card">
      <div className="row charge-card-heading">
        <div>
          <h3>{payment.label}</h3>
          <small>Referencia · {reference}</small>
        </div>
        <span className="table-status" data-paid={payment.paid}>{payment.paid ? 'Pagado' : 'Pendiente'}</span>
      </div>
      <strong className="charge-card-total">{money(payment.amountCents / 100)}</strong>
      <div className="charge-payment-actions">
        <button className="table-action table-action-primary" type="button" aria-expanded={showQr} onClick={toggleQr}>
          {showQr ? 'Ocultar QR' : 'Ver QR'}
        </button>
        {connected && !payment.paid && <button type="button" className="table-action" disabled={busy} onClick={manageQr}>
          {busy ? 'Consultando…' : 'Copiar o renovar enlace'}
        </button>}
        {!connected && <button className="table-action charge-outline"  type="button" disabled>Reenviar QR</button>}
        {!connected && <button className="table-action" type="button" onClick={onTogglePaid}>{payment.paid ? 'No pagado' : 'Pagado'}</button>}
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && <p className="amount-warning" role="alert">{error}</p>}
      {showQr && (
        <figure className="charge-qr">
          <a className="charge-qr-image-link" href={payment.href} target="_blank" rel="noopener" aria-label="Abrir vista Cliente">
            <img src={qrImage} width="256" height="256" alt={`QR de ${payment.label}`} />
          </a>
          <a className="charge-qr-link" href={payment.href} target="_blank" rel="noopener">Abrir vista Cliente</a>
        </figure>
      )}
    </article>
  )
}
