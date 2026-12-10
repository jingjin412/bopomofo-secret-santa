import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CalendarDays, CheckCircle2, Coffee, Flame, Gift, HandHeart, Keyboard, LockKeyhole, Sparkles } from 'lucide-react'
import { applyRequest, rpc, type Participant, type Result, type RevealChange } from './api'
import { bopomofo, countWishSymbols, maxWishInputLength, normalizeWish } from './model.mjs'
import { EventFacts, Loading, Notice, Ornament, PageBanner, RevealHistory, message, useRemote } from './ui'

function Join({ id, refresh }: { id: string; refresh: () => Promise<void> }) {
  const [status, setStatus] = useState({ busy: false, error: '' })
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (status.busy) return
    const name = String(new FormData(event.currentTarget).get('name'))
    setStatus({ busy: true, error: '' })
    try {
      await rpc('join', { p_event: id, p_name: name })
      await refresh()
      setStatus({ busy: false, error: '' })
    } catch (failure) {
      setStatus({ busy: false, error: message(failure) })
    }
  }

  return <div className="paper">
    <h2>加入交換禮物</h2>
    <p className="muted">請填寫主辦人認得的姓名或暱稱。</p>
    <form className="form-stack" onSubmit={submit}>
      <label>姓名或暱稱<input name="name" autoComplete="nickname" required maxLength={60} /></label>
      <Notice error>{status.error}</Notice>
      <button className="button button-primary" disabled={status.busy}>加入活動</button>
    </form>
  </div>
}

function WishForm({ id, initial, limit, refresh, application }: {
  id: string; initial: string; limit: number; refresh: () => Promise<void>
  application?: { passphrase: string | null }
}) {
  const [wish, setWish] = useState(initial)
  const [keyboard, setKeyboard] = useState(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const composing = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const symbolCount = countWishSymbols(wish)
  const tooLong = symbolCount > limit

  function insert(value: string) {
    const target = input.current
    if (!target || composing.current) return
    const start = target.selectionStart ?? wish.length
    const end = target.selectionEnd ?? start
    const next = wish.slice(0, start) + value + wish.slice(end)
    if (next.length > maxWishInputLength) return
    setWish(next)
    requestAnimationFrame(() => target.setSelectionRange(start + value.length, start + value.length))
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || composing.current) return
    setError('')
    setFeedback('')
    const value = input.current?.value ?? wish
    if (countWishSymbols(value) > limit) {
      setError(`每份願望最多 ${limit} 個注音。`)
      input.current?.focus()
      return
    }
    const normalized = normalizeWish(value)
    if (!normalized) {
      setError('請輸入注音字首。可使用半形或全形空白分隔。')
      input.current?.focus()
      return
    }
    const fields = new FormData(event.currentTarget)
    setBusy(true)
    try {
      if (application) {
        await applyRequest('apply', {
          p_event: id, p_name: String(fields.get('name')), p_wish: normalized, p_passphrase: application.passphrase,
        })
      } else {
        await rpc('submit', { p_event: id, p_wish: normalized })
        setFeedback('願望已儲存。截止前可以回來修改。')
      }
      setWish(normalized)
      await refresh()
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  return <section className="paper wish-paper">
    <div className="section-ornament" aria-hidden="true"><Gift size={33} /></div>
    <h2>{application ? '申請參加交換禮物' : '把願望藏在注音裡'}</h2>
    {application && <p className="muted">申請送出後，等主辦人核准就算加入。審核時只會顯示你的姓名或暱稱。</p>}
    <form className="form-stack" onSubmit={submit}>
      {application && <label>姓名或暱稱<input name="name" autoComplete="nickname" required maxLength={60} /></label>}
      <label>我的注音願望
        <input ref={input} className="wish-input" type="text" value={wish} required maxLength={maxWishInputLength}
          onChange={event => setWish(event.target.value)} autoComplete="off" spellCheck={false}
          autoCapitalize="off" inputMode="text" lang="zh-Hant-TW" aria-describedby="wish-count wish-examples"
          aria-invalid={tooLong}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={event => { composing.current = false; setWish(event.currentTarget.value) }}
          onKeyDown={event => {
            if (event.key === 'Enter' && (composing.current || event.nativeEvent.isComposing)) event.preventDefault()
          }} placeholder="例如 ㄒㄈㄌㄓ" />
      </label>
      <p id="wish-count" className={tooLong ? 'danger-text' : 'muted'}>已填 {symbolCount}／{limit} 個注音，空白不計。</p>
      <div id="wish-examples">
        <h3 className="wish-examples-title">注音字首範例</h3>
        <ul className="wish-examples">
          <li><Flame size={19} aria-hidden="true" />香氛蠟燭 <strong>ㄒㄈㄌㄓ</strong></li>
          <li><Coffee size={19} aria-hidden="true" />保溫杯 <strong>ㄅㄨㄅ</strong></li>
          <li><HandHeart size={19} aria-hidden="true" />護手霜 <strong>ㄏㄕㄕ</strong></li>
        </ul>
      </div>
      <button type="button" className="text-button inline-flex items-center gap-2" aria-expanded={keyboard}
        aria-controls="bopomofo-keyboard" onClick={() => setKeyboard(!keyboard)}><Keyboard size={18} />網頁注音鍵盤</button>
      {keyboard && <div className="bopomofo-keys" id="bopomofo-keyboard" role="group" aria-label="注音鍵盤">
        {[...bopomofo].map(symbol => <button type="button" key={symbol} onMouseDown={event => event.preventDefault()}
          onClick={() => insert(symbol)}>{symbol}</button>)}
        <button type="button" className="key-space" onMouseDown={event => event.preventDefault()}
          onClick={() => insert(' ')}>空白</button>
      </div>}
      <Notice error>{error}</Notice>
      <Notice>{feedback}</Notice>
      <button className="button button-wine" disabled={busy}><Gift size={18} />
        {application ? '送出參加申請' : '儲存願望'}
      </button>
    </form>
  </section>
}

function ApplicationForm({ id, limit, requiresPassphrase, refresh }: {
  id: string; limit: number; requiresPassphrase: boolean; refresh: () => Promise<void>
}) {
  const [passphrase, setPassphrase] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const value = String(new FormData(event.currentTarget).get('passphrase'))
    setBusy(true)
    setError('')
    try {
      await applyRequest('application_gate', { p_event: id, p_passphrase: value })
      setPassphrase(value)
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  if (!requiresPassphrase || passphrase !== null) return <>
    <WishForm id={id} initial="" limit={limit} refresh={refresh}
      application={{ passphrase: requiresPassphrase ? passphrase : null }} />
    {requiresPassphrase && <button type="button" className="text-button" onClick={() => setPassphrase(null)}>重新輸入密語</button>}
  </>
  return <section className="paper">
    <h2>輸入申請密語</h2>
    <p className="muted">請向主辦人取得這場活動的密語。</p>
    <form className="form-stack" onSubmit={verify}>
      <label>申請密語<input type="password" name="passphrase" maxLength={64} autoComplete="off" required /></label>
      <Notice error>{error}</Notice>
      <button className="button button-primary" disabled={busy}>驗證密語</button>
    </form>
  </section>
}

function ApplicationStatus({ data, refresh }: { data: Participant; refresh: () => Promise<void> }) {
  const rejected = data.application === 'rejected'
  const expired = data.state !== 'open'
  return <section className="paper" aria-live="polite">
    <h2>{rejected ? '申請未通過' : expired ? '本場收件已截止' : '等待主辦人核准'}</h2>
    <p className="muted">{rejected ? '如有疑問，請聯絡主辦人。' : expired ?
      '收件截止前尚未核准，本次申請未列入抽籤。' : '你的申請與注音願望已送出。可用同一個連結回來查看進度。'}</p>
    {!rejected && !expired && <button className="button button-outline" onClick={() => void refresh()}>查看審核進度</button>}
  </section>
}

function ResultPage({ id }: { id: string }) {
  const [result, setResult] = useState<Result>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const history = useRemote(() => rpc<RevealChange[]>('reveal_history', { p_event: id }))

  async function open() {
    setBusy(true)
    setError('')
    try {
      setResult(await rpc<Result>('result', { p_event: id }))
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <section className={'result-card' + (result ? ' result-card-open' : '')}>
      <div className="section-ornament" aria-hidden="true"><Gift size={32} /></div>
      <h1>{result ? '你的神祕聖誕任務' : '你的神祕聖誕任務已送達！'}</h1>
      {result ? <div className="result-letter result-revealed" aria-live="polite">
        <Ornament open />
        <p className="result-wish" aria-label="抽中的注音願望">{result.bopomofo}</p>
      </div> : <>
        <p>猜猜這串注音背後，藏著什麼禮物？</p>
        <button className="button button-wine" onClick={() => void open()} disabled={busy}><Sparkles size={20} />拆開我的神祕任務</button>
      </>}
      <Notice error>{error}</Notice>
    </section>
    {!result && !!history.data?.length && <section className="paper reveal-history-card">
      <RevealHistory changes={history.data} />
    </section>}
    {result && <section className="paper result-details">
      <EventFacts date={result.event_at} budget={result.budget} />
      <div><h2>活動規則</h2><p className="rules">{result.rules}</p></div>
    </section>}
  </>
}

export function ParticipantPage({ id }: { id: string }) {
  const { data, error, refresh } = useRemote(() => rpc<Participant>('event', { p_event: id }))
  const drawn = data?.state === 'drawn' && !data.application
  useEffect(() => {
    if (drawn) return
    const update = () => { if (document.visibilityState === 'visible') void refresh() }
    const interval = window.setInterval(update, 20000)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', update)
    }
  }, [drawn])

  if (!data) return <Loading error={error} retry={refresh} />
  if (drawn) return <ResultPage id={id} />

  return <>
    <PageBanner title="我的聖誕願望">{data.title}</PageBanner>
    <div className="participant-layout">
      <div className="participant-main">
        {data.application === 'new' && <ApplicationForm id={id} limit={data.wish_limit}
          requiresPassphrase={!!data.passphrase_required} refresh={refresh} />}
        {data.application && data.application !== 'new' && <ApplicationStatus data={data} refresh={refresh} />}
        {!data.application && !data.name && <Join id={id} refresh={refresh} />}
        {data.name && data.state === 'open' && <WishForm id={id} initial={data.wish ?? ''} limit={data.wish_limit} refresh={refresh} />}
        {!data.application && data.state === 'sealed' && <section className="paper">
          <h2>願望收件已截止</h2>
          {data.wish && <p>我的願望 <strong className="inline-wish">{data.wish}</strong></p>}
          <p className="muted">抽籤完成後，回到這裡就能查看你的神祕任務。</p>
        </section>}
        <section className="paper"><h2>活動規則</h2><p className="rules">{data.rules}</p></section>
      </div>
      <aside className="participant-aside" aria-label="活動資訊與進度">
        <section className="paper event-info">
          <h2><CalendarDays size={23} aria-hidden="true" />活動資訊</h2>
          <EventFacts date={data.event_at} budget={data.budget} deadline={data.deadline} />
        </section>
        {!data.application && <section className="paper progress-panel">
          <div className="section-heading">
            <h2>願望提交進度</h2><strong>{data.submitted}／{data.expected} 人</strong>
          </div>
          <progress aria-label="願望提交進度" max={data.expected || 1} value={data.submitted} />
          <p className="progress-status">{data.wish ? <CheckCircle2 size={18} /> : <LockKeyhole size={17} />}
            {data.wish ? '你的願望已提交' : '你的願望尚未提交'}</p>
        </section>}
      </aside>
    </div>
  </>
}
