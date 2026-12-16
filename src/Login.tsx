import { api, connected } from './backend'
import { useState, type FormEvent } from 'react'
import './Login.css'

const accountTypes = ['Evento', 'Restaurante'] as const

export type AccountType = typeof accountTypes[number]

const screens = {
  login: { title: 'Iniciar sesión', action: 'Ingresar' },
  register: { title: 'Crear cuenta', action: 'Registrarse' },
  recover: { title: 'Recuperar contraseña', action: 'Solicitar recuperación' },
} as const

type Screen = keyof typeof screens

export function Login({ onEnter }: { onEnter: (type: AccountType, phone: string) => void }) {
  const [accountType, setAccountType] = useState<AccountType>('Evento')
  const [screen, setScreen] = useState<Screen>('login')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  function openScreen(next: Screen) {
    setScreen(next)
    setError('')
    setNotice('')
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    if (screen === 'register' && data.get('password') !== data.get('passwordConfirmation')) {
      setError('Las contraseñas deben coincidir.')
      return
    }
    if (connected && screen !== 'recover') {
      try {
        const { usuario } = await api<{ usuario: { accountType: AccountType; telefonoLocal: string } }>(
          'auth', { ...Object.fromEntries(data), action: screen, accountType },
        )
        onEnter(usuario.accountType, usuario.telefonoLocal)
      } catch (err) {
        setError(err instanceof Error ? err.message : 'No se pudo iniciar sesión.')
      }
      return
    }
    if (screen !== 'login') {
      openScreen('login')
      setNotice(screen === 'register'
        ? 'Formulario de registro completado en modo demo.'
        : 'Solicitud de recuperación simulada.')
      return
    }
    const phone = String(data.get('username') ?? '').replace(/\D/g, '')
    onEnter(accountType, phone.length === 12 && phone.startsWith('52') ? phone.slice(2) : phone)
  }

  return (
    <main className="login">
      <div className="card login-card">
        <div className="brand">
          <span className="brand-icon" aria-hidden="true"><span>$</span></span>
          <strong>WeSplit</strong>
        </div>
        <h1>{screens[screen].title}</h1>
        {(!connected || screen === 'recover') && <p className="login-note">Este formulario es de prueba.</p>}
        {notice && <p className="login-note" role="status">{notice}</p>}

        <form key={screen} onSubmit={handleSubmit} onChange={() => { if (error) setError('') }}>
          <label className="field">
            Número telefónico
            <input
              type="tel"
              name="username"
              autoComplete="username"
              placeholder="+52 33 1234 5678"
              pattern="\+?[0-9](?: ?[0-9]){9,14}"
              title="Escribe de 10 a 15 dígitos, con prefijo y espacios opcionales."
              required
            />
          </label>
          {screen !== 'recover' && (
            <label className="field">
              Contraseña
              <input
                type="password"
                name="password"
                autoComplete={screen === 'login' ? 'current-password' : 'new-password'}
                required
              />
            </label>
          )}
          {screen === 'register' && (
            <label className="field">
              Confirmar contraseña
              <input type="password" name="passwordConfirmation" autoComplete="new-password" required />
            </label>
          )}
          {screen !== 'recover' && (
            <div className="login-options" role="group" aria-label="Tipo de cuenta">
              {accountTypes.map((type) => (
                <button
                  key={type}
                  type="button"
                  aria-pressed={accountType === type}
                  onClick={() => setAccountType(type)}
                >
                  {type}
                </button>
              ))}
            </div>
          )}
          {error && <p className="login-error" role="alert">{error}</p>}
          <button type="submit" className="login-submit">{screens[screen].action}</button>
        </form>

        <div className="login-links">
          {screen === 'login' ? (
            <>
              <button type="button" onClick={() => openScreen('register')}>Registrarse</button>
              <button type="button" onClick={() => openScreen('recover')}>Olvidé mi contraseña</button>
            </>
          ) : (
            <button type="button" onClick={() => openScreen('login')}>Volver a iniciar sesión</button>
          )}
        </div>
      </div>
    </main>
  )
}
