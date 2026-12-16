import { PublicCharge } from './PublicCharge'
import { api, connected } from './backend'
import { useState } from 'react'
import { CustomerView } from './CustomerView'
import { EventPaymentView } from './EventPaymentView'
import { EventView } from './EventView'
import { Login, type AccountType } from './Login'
import { RestaurantView } from './RestaurantView'
import './App.css'

export default function App() {
  const [session, setSession] = useState<{ type: AccountType; phone: string } | null>(null)

  function logout() {
    if (connected) void api('auth', { action: 'logout' }).catch(() => {})
    setSession(null)
  }
  const token = window.location.pathname.match(/^\/(?:evento\/)?cobro\/([a-f0-9]{32})\/?$/)?.[1]
  if (connected && token) return <PublicCharge token={token} />

  if (/^\/evento\/cobro\/[a-f0-9]{32}\/?$/.test(window.location.pathname)) {
    return <EventPaymentView />
  }

  if (/^\/(?:cliente|cobro\/(?:[a-f0-9]{32}|[a-f0-9-]{36}))\/?$/.test(window.location.pathname)) {
    return <CustomerView />
  }

  switch (session?.type) {
    case 'Evento':
      return <EventView organizerPhone={session.phone} onLogout={logout} />
    case 'Restaurante':
      return <RestaurantView waiterPhone={session.phone} onLogout={logout} />
    default:
      return <Login onEnter={(type, phone) => setSession({ type, phone })} />
  }
}
