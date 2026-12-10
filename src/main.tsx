import { useEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import type { Session } from '@supabase/supabase-js'
import { Gift, LockKeyhole, Mail, Snowflake, TreePine, UserRound } from 'lucide-react'
import { client, rpc, type Home } from './api'
import { AdminPage, CreatePage, StagePage } from './organizer'
import { ParticipantPage } from './participant'
import { formatDate, parseRoute } from './model.mjs'
import { Loading, Notice, PageBanner, useRemote } from './ui'
import './styles.css'

function SignIn({ invite }: { invite: boolean }) {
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

  return <section className="paper login-panel" id="login">
    <div className="icon-tile"><Mail aria-hidden="true" /></div>
    <h2>{invite ? '登入以開啟邀請' : '登入交換禮物'}</h2>
    <p className="muted">{invite ? '請先用電子郵件驗證身分，再開啟這場活動。' : '輸入電子郵件，我們會寄送一次性驗證碼。'}</p>
    {!client && <Notice error>網站尚未設定 Supabase 連線。</Notice>}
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
  </section>
}

function openLogin() {
  document.querySelector<HTMLInputElement>('#login input')?.focus({ preventScroll: true })
  document.querySelector('#login')?.scrollIntoView({ block: 'center' })
}

function Landing() {
  const steps = [
    ['把願望寫成注音', '例如「保溫杯」只填 ㄅㄨㄅ，讓送禮的人猜猜看。'],
    ['拆開神祕任務', '抽籤後登入，拆開你的注音線索，再依照預算挑選禮物。'],
    ['現場選禮物', '帶著禮物赴約。熱門禮物可能先被其他人選走。'],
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

function EventHome() {
  const { data, error, refresh } = useRemote(() => rpc<Home>('home'))
  if (!data) return <Loading error={error} retry={refresh} />
  return <>
    <PageBanner title="我的聖誕活動" />
      <div className="stack">
      <section className="paper">
        <h2>我參加的活動</h2>
        {data.joined.length ? <div className="event-list">{data.joined.map(event =>
          <a key={event.id} href={'#/event/' + event.id}><strong>{event.title}</strong><span>{formatDate(event.event_at)}</span></a>
      )}</div> : <p className="muted">收到活動連結後，從該連結報名或查看審核進度。</p>}
      </section>
      {(data.can_create || !!data.managed.length) && <section className="paper">
        <div className="section-heading"><h2>活動管理</h2>
          {data.can_create && <a className="button button-primary" href="#/admin/new">建立活動</a>}
        </div>
        {!!data.managed.length && <div className="event-list">{data.managed.map(event =>
          <a key={event.id} href={'#/admin/' + event.id}><strong>{event.title}</strong>
            <span>{event.state === 'closed' ? '已關閉' : formatDate(event.event_at)}</span></a>
        )}</div>}
      </section>}
    </div>
  </>
}

function App() {
  const [session, setSession] = useState<Session | null | undefined>(client ? undefined : null)
  const [route, setRoute] = useState(() => parseRoute(location.hash))
  const [signoutError, setSignoutError] = useState('')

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
  else if (session === undefined) body = <Loading />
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
      <Notice error>{signoutError}</Notice>{body}
    </main>
    {!projection && <footer className="site-footer">
      <TreePine aria-hidden="true" className="footer-tree left-tree" />
      <p><LockKeyhole size={21} aria-hidden="true" />保密是聖誕魔法的一部分。</p>
      <TreePine aria-hidden="true" className="footer-tree right-tree" />
    </footer>}
  </>
}

createRoot(document.getElementById('root')!).render(<App />)
