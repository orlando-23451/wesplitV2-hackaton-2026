import { useState } from 'react'
import { toDataURL } from 'qrcode'
import { money } from './payment'
import './PaymentQrPreview.css'

export function PaymentQrPreview({ href, amountCents, label, initialImage }: {
  href: string; amountCents: number; label: string; initialImage: string
}) {
  const [image, setImage] = useState(initialImage)
  const [error, setError] = useState('')

  async function showImage(open: boolean) {
    if (!open || image) return
    try {
      setImage(await toDataURL(href, { width: 256, margin: 4 }))
      setError('')
    } catch {
      setError('No se pudo mostrar el QR.')
    }
  }

  return (
    <details className="payment-code" onToggle={(event) => showImage(event.currentTarget.open)}>
      <summary>
        <span>{label} · {money(amountCents / 100)}</span>
        <span>Previsualizar QR</span>
      </summary>
      <figure className="payment-qr">
        {image && <img src={image} width="256" height="256" alt={`Enlace de pago de ${label}`} />}
        {error && <p role="alert">{error}</p>}
        <a href={href} target="_blank" rel="noopener">Abrir pago individual</a>
        <figcaption>Enlace de pago</figcaption>
      </figure>
    </details>
  )
}
