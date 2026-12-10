import { useEffect, useState, type FormEvent } from 'react'
import { CalendarDays, Clipboard, Gift, LockKeyhole, Maximize, Monitor, Shuffle, Sparkles, UsersRound } from 'lucide-react'
import { rpc, type Admin, type Home, type Pair, type RevealChange } from './api'
import { countdown, defaultBudget, defaultRules, defaultWishLimit, formatDate, maxWishSymbols, taipeiInput, taipeiToISO } from './model.mjs'
import { EventFacts, Loading, Notice, Ornament, PageBanner, RevealHistory, message, useRemote } from './ui'

function EventForm({ id, initial, saved }: {
  id?: string; initial?: Admin; saved: (id: string) => void | Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [feedback, setFeedback] = useState('')
  const wishLimit = initial?.wish_limit ?? defaultWishLimit
  const limitLocked = !!initial && (initial.state !== 'open' || initial.applications.length > 0 ||
    initial.roster.some(person => person.submitted))

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const text = (name: string) => String(fields.get(name) ?? '')
    const date = (name: string, original?: string) => {
      const value = text(name)
      return original && taipeiInput(original) === value ? original : taipeiToISO(value)
    }
    setBusy(true)
    setError('')
    setFeedback('')
    try {
      const eventId = await rpc<string>('save_event', {
        p_event: id ?? null, p_title: text('title'), p_event_at: date('event_at', initial?.event_at),
        p_budget: Number(text('budget_min')), p_budget_max: Number(text('budget_max')), p_rules: text('rules'),
        p_wish_limit: limitLocked ? wishLimit : Number(text('wish_limit')),
        p_passphrase: text('passphrase') || null, p_clear_passphrase: fields.has('clear_passphrase'),
        p_deadline: initial && initial.state !== 'open' ? initial.deadline : date('deadline', initial?.deadline),
        p_reveal_at: initial?.state === 'drawn' ? initial.reveal_at : date('reveal_at', initial?.reveal_at),
      })
      const passphraseField = form.querySelector<HTMLInputElement>('[name="passphrase"]')
      if (passphraseField) passphraseField.value = ''
      await saved(eventId)
      setFeedback('活動設定已儲存。')
    } catch (failure) {
      setError(failure instanceof RangeError ? '請輸入有效的活動時間。' : message(failure))
    } finally {
      setBusy(false)
    }
  }

  return <form className="form-stack" onSubmit={submit}>
    <label>活動名稱<input name="title" required maxLength={100} defaultValue={initial?.title} /></label>
    <div className="input-grid">
      <label>禮物預算下限（新台幣）<input type="number" name="budget_min" min={1} max={1000000}
        required defaultValue={initial?.budget.min ?? defaultBudget.min} /></label>
      <label>禮物預算上限（新台幣）<input type="number" name="budget_max" min={1} max={1000000}
        required defaultValue={initial?.budget.max ?? defaultBudget.max} /></label>
      <label>交換日期<input type="datetime-local" name="event_at" step="1" required
        defaultValue={initial && taipeiInput(initial.event_at)} /></label>
      <label>願望提交截止<input type="datetime-local" name="deadline" step="1" required
        readOnly={!!initial && initial.state !== 'open'} defaultValue={initial && taipeiInput(initial.deadline)} /></label>
      <label>配對揭曉時間<input type="datetime-local" name="reveal_at" step="1" required
        readOnly={initial?.state === 'drawn'} defaultValue={initial && taipeiInput(initial.reveal_at)} /></label>
      <label>每份願望最多幾個注音<input type="number" name="wish_limit" min={1} max={maxWishSymbols}
        key={wishLimit + ':' + limitLocked} required readOnly={limitLocked} defaultValue={wishLimit}
        aria-describedby="wish-limit-hint" /></label>
    </div>
    <p className="muted">所有時間使用台北時間（UTC+8）。抽籤後可在封存區提前揭曉。</p>
    <p id="wish-limit-hint" className="muted">{limitLocked ? '願望注音上限已鎖定。' : '收到第一份申請、願望或收件截止後，會鎖定注音上限。'}</p>
    {(!initial || (initial.approval_required && initial.state === 'open')) && <>
      <label>{initial?.passphrase_required ? '更換申請密語' : '申請密語（選填）'}
        <input type="password" name="passphrase" maxLength={64} autoComplete="new-password"
          placeholder={initial?.passphrase_required ? '留空保留目前的密語' : '留空即可直接申請'} />
      </label>
      {initial?.passphrase_required && <label className="flex items-center gap-2" key={String(initial.passphrase_required)}>
        <input type="checkbox" name="clear_passphrase" />取消申請密語
      </label>}
    </>}
    <label>活動規則<textarea name="rules" rows={4} required maxLength={3000} defaultValue={initial?.rules ?? defaultRules} /></label>
    <Notice error>{error}</Notice>
    <Notice>{feedback}</Notice>
    <button className="button button-primary" disabled={busy}>{id ? '儲存活動設定' : '建立活動'}</button>
  </form>
}

export function CreatePage() {
  const { data, error, refresh } = useRemote(() => rpc<Home>('home'))
  if (!data) return <Loading error={error} retry={refresh} />
  if (!data.can_create) return <Loading error="這個帳號尚未取得建立活動的權限。" />
  return <div className="stack">
    <div className="page-heading"><h1>建立交換禮物活動</h1></div>
    <section className="paper"><EventForm saved={id => { location.hash = '#/admin/' + id }} /></section>
  </div>
}

function RevealPanel({ id, event, refresh, receivedAt }: {
  id: string; event: Admin; refresh: () => Promise<void>; receivedAt: number
}) {
  const [tick, setTick] = useState(() => performance.now())
  const [rows, setRows] = useState<Pair[]>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const history = useRemote(() => rpc<RevealChange[]>('reveal_history', { p_event: id }))
  const remaining = Date.parse(event.reveal_at) - Date.parse(event.server_now) - Math.max(0, tick - receivedAt)
  const [days, hours, minutes, seconds] = countdown(remaining)

  useEffect(() => {
    if (event.can_reveal) return
    const interval = window.setInterval(() => setTick(performance.now()), 250)
    return () => window.clearInterval(interval)
  }, [event.can_reveal])

  useEffect(() => {
    if (event.can_reveal || remaining > 0) return
    const timeout = window.setTimeout(() => void refresh(), 650)
    return () => window.clearTimeout(timeout)
  }, [event.server_now, event.can_reveal, remaining > 0])

  async function open() {
    setBusy(true)
    setError('')
    try {
      setRows(await rpc<Pair[]>('reveal', { p_event: id }))
    } catch (failure) {
      setError(message(failure))
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  async function advance(date: string | null) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await rpc('advance_reveal', { p_event: id, p_reveal_at: date ? taipeiToISO(date) : null })
      await Promise.all([refresh(), history.refresh()])
      if (!date) setRows(await rpc<Pair[]>('reveal', { p_event: id }))
    } catch (failure) {
      setError(failure instanceof RangeError ? '請填寫有效的揭曉時間。' : message(failure))
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  async function deliver(pair: Pair, delivered: boolean) {
    setBusy(true)
    setError('')
    const update = (value: boolean) => setRows(current => current?.map(item =>
      item.id === pair.id ? { ...item, delivered: value } : item))
    update(delivered)
    try {
      await rpc('delivery', { p_event: id, p_giver: pair.id, p_delivered: delivered })
    } catch (failure) {
      update(pair.delivered)
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  if (!event.can_reveal) return <section className="paper sealed-panel">
    <div className="icon-tile"><LockKeyhole /></div>
    <h2>配對名單已封存</h2>
    <p>配對揭曉時間 {formatDate(event.reveal_at)}（台北時間）</p>
    <div className="countdown" aria-label="距離配對揭曉">
      {[[days, '天'], [hours, '時'], [minutes, '分'], [seconds, '秒']].map(([value, label]) =>
        <div key={label}><strong>{String(value).padStart(2, '0')}</strong><span>{label}</span></div>)}
    </div>
    {remaining <= 0 && <Notice>正在向伺服器確認揭曉時間…</Notice>}
    <Notice error>{error}</Notice>
    <div className="reveal-actions">
      <button className="button button-gold" disabled={busy} onClick={() => {
        if (confirm('確定立即解鎖完整配對？揭曉後無法重新封存。')) void advance(null)
      }}><Sparkles size={18} />立即揭曉</button>
      <details className="advance-schedule">
        <summary>編輯揭曉時間</summary>
        <form className="form-stack" onSubmit={submit => {
          submit.preventDefault()
          const date = String(new FormData(submit.currentTarget).get('reveal_at'))
          void advance(date)
        }}>
          <label>提前至（台北時間）
            <input type="datetime-local" name="reveal_at" required step="1"
              key={event.reveal_at} defaultValue={taipeiInput(event.reveal_at)} />
          </label>
          <button className="button button-primary" disabled={busy}>儲存較早的時間</button>
        </form>
      </details>
    </div>
    <RevealHistory changes={history.data} />
  </section>

  return <section className="paper reveal-table">
    <div className="section-heading"><h2>配對揭曉</h2>
      {rows && <a href={'#/stage/' + id} className="button button-outline"><Monitor size={18} />投影模式</a>}
    </div>
    <Notice error>{error}</Notice>
    {!rows ? <button className="button button-primary" disabled={busy} onClick={() => void open()}>
      <Sparkles size={18} />揭開聖誕秘密
    </button> : <div className="table-wrap" tabIndex={0} role="region" aria-label="配對與交付名單">
      <table>
        <thead><tr><th>送禮者</th><th>許願者</th><th>原始注音願望</th><th>已交付</th></tr></thead>
        <tbody>{rows.map(pair => <tr key={pair.id}><td>{pair.giver}</td><td>{pair.recipient}</td>
          <td className="inline-wish">{pair.bopomofo}</td>
          <td><input type="checkbox" checked={pair.delivered} disabled={busy} aria-label={'標記 ' + pair.giver + ' 已交付'}
            onChange={event => void deliver(pair, event.target.checked)} /></td>
        </tr>)}</tbody>
      </table>
    </div>}
    <RevealHistory changes={history.data} />
  </section>
}

export function AdminPage({ id, email }: { id: string; email?: string }) {
  const { data, error, refresh } = useRemote(async () => ({
    event: await rpc<Admin>('admin', { p_event: id }), receivedAt: performance.now(),
  }))
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [actionError, setActionError] = useState('')
  const [emails, setEmails] = useState('')
  const event = data?.event

  useEffect(() => {
    if (event?.state === 'closed') return
    const update = () => { if (document.visibilityState === 'visible') void refresh() }
    const interval = window.setInterval(update, 20000)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', update)
    }
  }, [event?.state])

  async function act(method: string, args: Record<string, unknown>, success: string, clearInviteInput = false) {
    if (busy) return
    setBusy(true)
    setActionError('')
    setFeedback('')
    try {
      await rpc(method, { p_event: id, ...args })
      setFeedback(success)
      if (method === 'delete') location.hash = '#/'
      else {
        if (clearInviteInput) setEmails('')
        await refresh()
      }
    } catch (failure) {
      setActionError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault()
    await act('add_invites', { p_emails: emails.trim().split(/[\s,;，；]+/u).filter(Boolean) }, '邀請名單已更新。', true)
  }

  const link = new URL(location.href)
  link.search = ''
  link.hash = '#/event/' + id
  async function copy() {
    try {
      await navigator.clipboard.writeText(link.href)
      setActionError('')
      setFeedback('邀請連結已複製。')
    } catch {
      const field = document.querySelector<HTMLInputElement>('#invite-link')
      field?.select()
      setFeedback('已選取邀請連結，可以手動複製。')
    }
  }

  if (!data || !event) return <Loading error={error} retry={refresh} />
  const submitted = event.roster.filter(person => person.submitted).length
  const editableRoster = event.state === 'open' || event.state === 'sealed'
  const ready = submitted >= 2 && submitted === event.roster.length
  const canOpenParticipant = event.own_invite === 'joined' ||
    (event.state === 'open' && event.own_invite === 'invited')
  const pending = event.applications.filter(application => application.status === 'pending').length

  const statusLabel = { open: '收件中', sealed: '收件已截止', drawn: '抽籤成功', closed: '已關閉' }[event.state]
  return <div className="stack admin-layout">
    <PageBanner title={event.title}>主辦人後台</PageBanner>
    <dl className="admin-summary">
      <div><dt><UsersRound />受邀人數</dt><dd>{event.roster.length} 人</dd></div>
      <div><dt><Gift />願望已提交</dt><dd>{submitted} <span>／ {event.roster.length}</span></dd></div>
      <div><dt><Shuffle />抽籤狀態</dt><dd><span className="state-pill">{statusLabel}</span></dd></div>
      <div><dt><CalendarDays />配對揭曉時間</dt><dd className="summary-date">{formatDate(event.reveal_at)}</dd></div>
    </dl>
    {(actionError || feedback) && <div className="fixed-notice"><Notice error={!!actionError}>{actionError || feedback}</Notice>
      <button type="button" aria-label="關閉通知" onClick={() => { setActionError(''); setFeedback('') }}>×</button></div>}
    {event.state === 'drawn' && <RevealPanel id={id} event={event} receivedAt={data.receivedAt} refresh={refresh} />}
    <div className="admin-workspace">
      <section className="paper admin-overview">
        <div className="section-heading"><h2><CalendarDays size={22} aria-hidden="true" />活動概況</h2></div>
        <EventFacts date={event.event_at} budget={event.budget} deadline={event.deadline} />
        {event.state !== 'closed' && <div className="form-stack">
          <label>參加者邀請連結<input id="invite-link" readOnly value={link.href} onFocus={event => event.target.select()} /></label>
          <div className="button-row">
            <button className="button button-outline" onClick={() => void copy()}><Clipboard size={18} />複製連結</button>
            {canOpenParticipant && <a className="button button-outline" href={'#/event/' + id}>開啟參加者頁面</a>}
            {event.approval_required && event.state === 'open' && event.own_invite === 'missing' &&
              <a className="button button-outline" href={'#/event/' + id}>以參加者身分申請</a>}
            {!event.approval_required && event.state === 'open' && event.own_invite === 'missing' && email &&
              <button className="button button-primary" disabled={busy} onClick={() =>
                void act('add_invites', { p_emails: [email] }, '已將你的信箱加入名單，可以開啟參加者頁面了。')}>
                將我的信箱加入名單
              </button>}
          </div>
          {event.state === 'open' && event.approval_required && <p className="muted">
            分享連結讓成員申請，再到下方審核。{event.passphrase_required && '請一併告知你設定的密語。'}
          </p>}
          {event.state === 'open' && !event.approval_required && !event.roster.length && <p className="muted">
            請先在邀請名單新增參加者的登入信箱，再分享連結。
          </p>}
        </div>}
      </section>
      {event.state !== 'closed' && <section className="paper admin-roster">
          <div className="section-heading"><h2 className="flex items-center gap-2"><UsersRound size={21} />
            {event.approval_required ? '已核准參加者' : '邀請名單'}</h2>
          <strong>{submitted}／{event.roster.length} 人已提交</strong></div>
        <progress max={event.roster.length || 1} value={submitted} aria-label="名單提交進度" />
        {!!event.roster.length && <div className="table-wrap" tabIndex={0} role="region" aria-label="參加者名單">
            <table><thead><tr><th>姓名或暱稱</th>{!event.approval_required && <th>電子郵件</th>}
              <th>提交狀態</th>{editableRoster && <th>操作</th>}</tr></thead>
            <tbody>{event.roster.map(person => <tr key={person.id}><td>{person.name ?? '尚未加入'}</td>
                {!event.approval_required && <td>{person.email}</td>}<td>{person.submitted ? '已提交' : '未提交'}</td>
                {editableRoster && <td>{(event.approval_required || !person.submitted) &&
                  <button className="text-button danger-text" type="button" disabled={busy}
                    aria-label={'移除 ' + (person.name ?? person.email ?? '參加者')}
                    onClick={() => {
                      const warning = person.submitted ? '確定移除這位參加者？已提交的願望也會一併刪除。' : '確定移除這筆邀請？'
                      if (confirm(warning)) void act('remove_invite', { p_invite: person.id }, '已移除名單。')
                    }}>移除</button>}</td>}
            </tr>)}</tbody>
          </table>
        </div>}
          {!event.approval_required && event.state === 'open' && <form className="form-stack" onSubmit={add}>
          <label>新增邀請電子郵件<textarea rows={3} value={emails} onChange={event => setEmails(event.target.value)}
            required placeholder="每行填一個電子郵件" maxLength={51000} /></label>
          <button className="button button-outline" disabled={busy}>新增至名單</button>
        </form>}
      </section>}
    </div>
    {event.approval_required && (event.state === 'open' || event.applications.length > 0) && event.state !== 'closed' &&
      <section className="paper">
        <div className="section-heading"><h2>參加申請</h2><strong>{pending} 人待審</strong></div>
        {event.applications.length === 0 ? <p className="muted">收到的申請會出現在這裡。</p> :
          <ul className="application-list">{event.applications.map(application => <li key={application.id}>
            <div><strong>{application.name}</strong> <span>{application.status === 'rejected' ? '未通過' :
              event.state === 'open' ? '等待審核' : '收件已截止'}</span></div>
            {event.state === 'open' && application.status === 'pending' && <div className="application-actions">
              <button className="button button-primary button-small" disabled={busy} onClick={() =>
                void act('review_application', { p_application: application.id, p_approve: true }, '已核准參加。')}>核准 {application.name}</button>
              <button className="button button-outline button-small" disabled={busy} onClick={() => {
                if (confirm('確定拒絕這份申請？')) void act('review_application',
                  { p_application: application.id, p_approve: false }, '已拒絕申請。')
              }}>拒絕 {application.name}</button>
            </div>}
          </li>)}</ul>}
      </section>}
    {editableRoster && <section className="paper">
      <h2>封存與抽籤</h2>
      <p className="muted">{ready ? '所有人都已提交。抽籤會即時截止收件，並鎖定名單與抽籤結果。' :
        event.approval_required ? '至少核准兩位參加者即可抽籤。待審申請不計入。' :
          '至少邀請兩人，並確認名單上的每個人都已提交願望。'}</p>
      <div className="button-row">
        {event.state === 'open' && <button className="button button-outline" disabled={busy}
          onClick={() => { if (confirm('確定要立即截止願望收件？')) void act('seal', {}, '已截止願望收件。') }}>提前截止收件</button>}
        <button className="button button-wine" disabled={busy || !ready}
          onClick={() => { if (confirm('確定啟動抽籤？抽籤結果一經產生即鎖定。')) void act('draw', {}, '抽籤成功。') }}>
          <Sparkles size={18} />啟動抽籤
        </button>
      </div>
    </section>}
    {event.state !== 'closed' && <details className="paper">
      <summary>編輯活動設定</summary>
      <EventForm id={id} initial={event} saved={refresh} />
    </details>}
    <section className="paper lifecycle">
      <h2>活動與資料</h2>
      {event.state === 'closed' ? <>
        <p className="muted">活動已關閉。刪除後將無法還原活動、邀請名單、願望與配對。</p>
        <button className="button button-wine" disabled={busy}
          onClick={() => { if (confirm('確定永久刪除此活動的資料？')) void act('delete', {}, '') }}>永久刪除活動資料</button>
      </> : <>
        <p className="muted">關閉活動後，參加者將無法再開啟活動或查閱結果。</p>
        <button className="button button-outline" disabled={busy}
          onClick={() => { if (confirm('確定關閉此活動？')) void act('close', {}, '活動已關閉。') }}>關閉活動</button>
      </>}
    </section>
  </div>
}

export function StagePage({ id }: { id: string }) {
  const { data, error, refresh } = useRemote(() => rpc<Pair[]>('reveal', { p_event: id }))
  const [index, setIndex] = useState(0)
  const [open, setOpen] = useState(false)
  const [fullError, setFullError] = useState('')
  const pair = data?.[index]

  function move(offset: number) {
    setIndex(index + offset)
    setOpen(false)
  }

  async function fullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch {
      setFullError('無法切換全螢幕。')
    }
  }

  return <div className="stage">
    <nav className="stage-controls" aria-label="投影控制">
      <a className="button button-gold" href={'#/admin/' + id} onClick={() => {
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      }}>回到管理後台</a>
      {document.fullscreenEnabled && <button className="button stage-button" onClick={() => void fullscreen()}>
        <Maximize size={18} />切換全螢幕</button>}
    </nav>
    <Notice error>{fullError}</Notice>
    {!pair ? <Loading error={error} retry={refresh} /> : <div className="stage-content">
      <p className="stage-index">配對 {index + 1}／{data.length}</p>
      <Ornament open={open} key={index} />
      {open ? <div className="result-revealed" aria-live="polite">
        <h1 className="pair-names"><span>{pair.giver}<small>送禮者</small></span>
          <Gift aria-hidden="true" /><span>{pair.recipient}<small>許願者</small></span></h1>
        <p className="result-wish">{pair.bopomofo}</p>
      </div> : <>
        <h1>拆開這份聖誕秘密</h1>
        <button className="button button-gold" onClick={() => setOpen(true)}><Sparkles size={18} />揭曉這組配對</button>
      </>}
      <div className="button-row justify-center">
        <button className="button stage-button" disabled={index === 0} onClick={() => move(-1)}>上一組</button>
        <button className="button stage-button" disabled={index + 1 >= data.length} onClick={() => move(1)}>下一組</button>
      </div>
    </div>}
  </div>
}
