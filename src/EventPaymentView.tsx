import { readEventPayment } from './demoCharge'
import { money } from './payment'

export function EventPaymentView() {
  const payment = readEventPayment(window.location.search)

  return (
    <main className="shell workspace">
      <section className="card stack event-payment" aria-label="Pago de evento de prueba">
        <h1>Pago de evento</h1>
        {payment ? (
          <>
            <p>{payment.eventName}</p>
            <div className="row total">
              <h2>Monto a pagar</h2>
              <strong>{money(payment.amountCents / 100)}</strong>
            </div>
            <p className="subtitle">Cobro de prueba</p>
          </>
        ) : <p className="subtitle">El enlace de pago no contiene un importe válido.</p>}
      </section>
    </main>
  )
}
