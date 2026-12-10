import { useEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import type { Session } from '@supabase/supabase-js'
import { Gift, LockKeyhole, Snowflake, TreePine, UserRound } from 'lucide-react'
import { client, devEmailLogin, signInWithGoogle, takeGoogleCallback } from './api'
import { AdminPage, CreatePage, StagePage } from './organizer'
import { ParticipantPage } from './participant'
import { parseRoute } from './model.mjs'
import { Loading, Notice, PageBanner } from './ui'
import { EventHome } from './home'
import googleLogo from './assets/google-g.png'
import './styles.css'

function DevelopmentEmailLogin() {
  const [email, setEmail] = useState('')
  const [token, setToken] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')

  async function send() {
    if (!client || busy) return
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      const response = await client.auth.signInWithOtp({ email: email.trim() })
      if (response.error) throw response.error
      setSent(true)
      setFeedback('驗證碼已寄出，請查看你的收件匣。')
    } catch {
      setError('目前無法寄送驗證碼。請檢查信箱，稍後再試。')
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!sent) return send()
    if (!client || busy) return
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      const response = await client.auth.verifyOtp({ email: email.trim(), token: token.trim(), type: 'email' })
      if (response.error) throw response.error
    } catch {
      setError('驗證碼無效或已過期，請再確認或重新寄送。')
    } finally {
      setBusy(false)
    }
  }

  return <div className="dev-email-login">
    <p className="muted">本機開發用 Email 登入</p>
    <form onSubmit={submit} className="form-stack">
      <label>電子郵件
        <input autoComplete="email" type="email" required maxLength={254} value={email} readOnly={sent}
          onChange={event => setEmail(event.target.value)} placeholder="you@example.com" />
      </label>
      {sent && <label>電子郵件驗證碼
        <input autoFocus autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" required
          maxLength={6} value={token} onChange={event => setToken(event.target.value)} />
      </label>}
      <Notice error>{error}</Notice>
      <Notice>{feedback}</Notice>
      <button className="button button-primary" disabled={busy || !client}>
        {sent ? '驗證並登入' : '寄送驗證碼'}
      </button>
      {sent && <div className="flex flex-wrap gap-4">
        <button type="button" className="text-button" disabled={busy} onClick={() => void send()}>重新寄送</button>
        <button type="button" className="text-button" disabled={busy}
          onClick={() => { setSent(false); setToken(''); setError(''); setFeedback('') }}>更換電子郵件</button>
      </div>}
    </form>
  </div>
}

function SignIn({ invite }: { invite: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function signIn() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await signInWithGoogle()
    } catch {
      setError('目前無法開啟 Google 登入，請稍後再試。')
      setBusy(false)
    }
  }

  return <section className="paper login-panel" id="login">
    <div className="icon-tile"><UserRound aria-hidden="true" /></div>
    <h2>{invite ? '登入以開啟邀請' : '登入交換禮物'}</h2>
    <p className="muted">{invite ? '登入後會回到這場活動。' : '使用 Google 帳戶建立活動、報名及查看任務。'}</p>
    {!client && <Notice error>網站尚未設定 Supabase 連線。</Notice>}
    <button id="google-login" type="button" className="button google-login" disabled={!client || busy}
      onClick={() => void signIn()}><img src={googleLogo} alt="" />使用 Google 帳戶登入</button>
    <Notice error>{error}</Notice>
    {devEmailLogin && <DevelopmentEmailLogin />}
  </section>
}

function openLogin() {
  document.querySelector<HTMLButtonElement>('#google-login')?.focus({ preventScroll: true })
  document.querySelector('#login')?.scrollIntoView({ block: 'center' })
}

function Landing() {
  const steps = [
    ['把願望寫成注音', '例如「保溫杯」只填 ㄅㄨㄅ，讓送禮的人猜猜看。'],
    ['拆開神祕任務', '抽籤後登入，拆開你的注音線索，再依照預算挑選禮物。'],
    ['交換禮物', '帶著準備好的禮物赴約，依照活動規則完成交換。'],
  ]
  return <>
    <section className="hero">
      <div className="shell hero-copy">
        <h1>今年聖誕，<Snowflake aria-hidden="true" /><br />你想收到什麼？</h1>
        <p>把願望藏在注音裡。</p>
        <button className="button button-wine" onClick={openLogin}><Gift size={21} />登入交換禮物</button>
      </div>
    </section>
    <div className="landing-body">
      <section className="how-section" aria-labelledby="how">
        <div className="section-ornament" aria-hidden="true"><Gift size={27} /></div>
        <h2 id="how">交換禮物怎麼玩？</h2>
        <ol className="how-grid">{steps.map(([title, detail], index) =>
          <li key={title}><article><h3><span aria-hidden="true">{index + 1}</span>{title}</h3>
            <p>{detail}</p><div className={'step-art step-art-' + index} aria-hidden="true" /></article></li>
        )}</ol>
      </section>
      <SignIn invite={false} />
    </div>
  </>
}

const googleReturn = takeGoogleCallback()

function App() {
  const [session, setSession] = useState<Session | null | undefined>(client ? undefined : null)
  const [route, setRoute] = useState(() => parseRoute(location.hash))
  const [signoutError, setSignoutError] = useState('')
  const [oauthPending, setOauthPending] = useState(!!googleReturn?.code)
  const [oauthError, setOauthError] = useState(googleReturn && !googleReturn.code ? 'Google 登入未完成，請再試一次。' : '')

  useEffect(() => {
    const code = googleReturn?.code
    if (!code) return
    async function completeSignIn(authCode: string) {
      try {
        const answer = await client?.auth.exchangeCodeForSession(authCode)
        if (!answer?.data.session || answer.error) throw new Error('OAuth session unavailable')
        setSession(answer.data.session)
      } catch {
        setOauthError('Google 登入未完成，請再試一次。')
      } finally {
        setOauthPending(false)
      }
    }
    void completeSignIn(code)
  }, [])

  useEffect(() => {
    const update = () => {
      setRoute(parseRoute(location.hash))
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', update)
    const subscription = client?.auth.onAuthStateChange((_, next) => setSession(next)).data.subscription
    return () => {
      window.removeEventListener('hashchange', update)
      subscription?.unsubscribe()
    }
  }, [])

  async function signout() {
    setSignoutError('')
    const response = await client?.auth.signOut({ scope: 'local' })
    if (response?.error) setSignoutError('暫時無法登出，請再試一次。')
  }

  let body
  if (route.page === 'invalid') body = <section className="paper compact">
    <h1>活動連結無效</h1><p>請向主辦人確認活動連結。</p><a className="button button-outline" href="#/">回到首頁</a>
  </section>
  else if (session === undefined || oauthPending) body = <Loading />
  else if (!session) body = route.page === 'home' ? <Landing /> : <>
    <PageBanner title={route.page === 'event' ? '你收到一份聖誕邀請' : '注定是你'} />
    <SignIn key={route.page + route.id} invite={route.page === 'event'} />
  </>
  else if (route.page === 'new') body = <CreatePage />
  else if (route.page === 'admin' && route.id) body = <AdminPage id={route.id} email={session.user.email} />
  else if (route.page === 'stage' && route.id) body = <StagePage id={route.id} />
  else if (route.page === 'event' && route.id) body = <ParticipantPage id={route.id} />
  else body = <EventHome />

  const projection = route.page === 'stage' && Boolean(session)
  return <>
    {!projection && <header className="site-header">
      <nav className="shell header-inner" aria-label="主選單">
        <a href="#/" className="brand"><TreePine aria-hidden="true" /><strong>注定是你</strong><span>注音交換禮物</span></a>
        {session ? <div className="header-actions">
          <a href="#/">我的活動</a>
          <button className="button button-outline button-small" onClick={() => void signout()}>登出</button>
        </div> : route.page === 'home' && <div className="header-actions">
          <button className="nav-text" onClick={() => document.querySelector('#how')?.scrollIntoView({ block: 'center' })}>活動說明</button>
          <button className="button button-wine button-small" onClick={openLogin}><UserRound size={17} />登入</button>
        </div>}
      </nav>
    </header>}
    <main className={projection ? 'projection-main' : 'shell main-content'} key={session?.user.id + ':' + route.page + ':' + route.id}>
      <Notice error>{signoutError || oauthError}</Notice>{body}
    </main>
    {!projection && <footer className="site-footer">
      <TreePine aria-hidden="true" className="footer-tree left-tree" />
      <p><LockKeyhole size={21} aria-hidden="true" />保密是聖誕魔法的一部分。</p>
      <TreePine aria-hidden="true" className="footer-tree right-tree" />
    </footer>}
  </>
}

createRoot(document.getElementById('root')!).render(<App />)
