import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../hooks/useAuth'
import { authService } from '../../services/auth.service'
import type { RegistrationMode } from '../../types/auth'

const subtitles: Record<RegistrationMode, string> = {
  open: 'Comece com acesso de visualização.',
  approval: 'Sua conta passa por aprovação antes do primeiro acesso.',
  invite: 'Novas contas são criadas somente por convite.',
}

export function RegisterPage() {
  const { register, isAuthenticated } = useAuth()
  const [params] = useSearchParams()
  // Kept in state so the token can leave the address bar.
  const [inviteToken] = useState(() => params.get('invite') ?? undefined)
  const [form, setForm] = useState({ name: '', email: params.get('email') ?? '', password: '', confirmation: '' })
  const [mode, setMode] = useState<RegistrationMode>('approval')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const navigate = useNavigate()
  useEffect(() => {
    if (inviteToken) { navigate('/register', { replace: true }); return }
    void authService.registration().then((result) => setMode(result.mode)).catch(() => undefined)
  }, [inviteToken, navigate])
  if (isAuthenticated) return <Navigate to="/dashboard" replace />
  async function submit(event: FormEvent) {
    event.preventDefault(); setError('')
    if (form.password.length < 8) { setError('A senha deve ter pelo menos 8 caracteres'); return }
    if (form.password !== form.confirmation) { setError('As senhas não coincidem'); return }
    setSubmitting(true)
    try {
      const result = await register({ name: form.name, email: form.email, password: form.password, inviteToken })
      if (result.requiresEmailVerification) navigate('/verification-pending', { replace: true, state: { email: result.email } })
      else navigate('/login', { replace: true, state: { success: result.message } })
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível cadastrar') } finally { setSubmitting(false) }
  }
  const field = (key: keyof typeof form) => (event: ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: event.target.value })
  const loginLink = <p className="auth-link">Já possui conta? <Link to="/login">Entrar</Link></p>
  if (mode === 'invite' && !inviteToken) return <><h1>Cadastro por convite</h1><p className="subtitle">{subtitles.invite} Se você recebeu um convite, abra o link do e-mail.</p>{loginLink}</>
  return <><h1>Criar conta</h1><p className="subtitle">{inviteToken ? 'Você foi convidado. Complete os dados para entrar.' : subtitles[mode]}</p><form onSubmit={submit} className="auth-form">
    <label htmlFor="name">Nome</label><input id="name" autoComplete="name" required minLength={2} value={form.name} onChange={field('name')} />
    <label htmlFor="register-email">E-mail</label><input id="register-email" type="email" autoComplete="email" required readOnly={Boolean(inviteToken)} value={form.email} onChange={field('email')} />
    <label htmlFor="register-password">Senha</label><input id="register-password" type="password" autoComplete="new-password" required minLength={8} value={form.password} onChange={field('password')} />
    <label htmlFor="confirmation">Confirmar senha</label><input id="confirmation" type="password" autoComplete="new-password" required minLength={8} value={form.confirmation} onChange={field('confirmation')} />
    {error && <p className="form-error" role="alert">{error}</p>}<button type="submit" disabled={submitting}>{submitting ? 'Criando conta...' : 'Criar conta'}</button>
  </form>{loginLink}</>
}
