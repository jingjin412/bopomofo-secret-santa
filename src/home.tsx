import { useState, type FormEvent, type ReactNode } from 'react'
import { CalendarDays, Gift, Hourglass, Link2, Settings2, Snowflake, UsersRound } from 'lucide-react'
import { rpc, type Home, type ShortEvent } from './api'
import { formatDate, parseRoute } from './model.mjs'
import { Loading, Notice, message, useRemote } from './ui'

const states = { open: '收件中', sealed: '收件已截止', drawn: '已抽籤', closed: '已關閉' }

function ActivityCard({ event, href, status, action, extraAction }: {
  event: ShortEvent; href: string; status: string; action: string; extraAction?: ReactNode
}) {
  return <li className="home-event">
    <span className="home-event-icon" aria-hidden="true"><Gift size={22} /></span>
    <div className="home-event-copy">
      <h3>{event.title}</h3>
      <p><CalendarDays size={15} aria-hidden="true" />{formatDate(event.event_at)}</p>
    </div>
    <span className="home-event-status">{status}</span>
    <div className="home-event-actions">
      <a className="button button-outline button-small" href={href} aria-label={action + ' ' + event.title}>{action}</a>
      {extraAction}
    </div>
  </li>
}

function ActivitySection({ id, title, icon, children }: {
  id: string; title: string; icon: ReactNode; children: ReactNode
}) {
  return <section id={id} className="paper home-section">
    <h2>{icon}{title}</h2>
    {children}
  </section>
}

function JoinFromLink() {
  const [error, setError] = useState('')

  function go(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const input = String(new FormData(event.currentTarget).get('invitation')).trim()
    let invitation: URL
    try {
      invitation = new URL(input, location.href)
    } catch {
      setError('請貼上主辦人分享的完整活動連結。')
      return
    }
    const path = (pathname: string) => pathname.replace(/index\.html$/, '')
    if (invitation.origin !== location.origin || path(invitation.pathname) !== path(location.pathname) ||
        parseRoute(invitation.hash).page !== 'event') {
      setError('請貼上這個網站的活動邀請連結。')
      return
    }
    setError('')
    location.hash = invitation.hash
  }

  return <section className="paper home-invite">
    <div className="icon-tile"><Link2 aria-hidden="true" /></div>
    <h2>加入交換禮物</h2>
    <p>收到邀請了嗎？開啟活動連結即可報名或查看審核進度。</p>
    <form className="form-stack" onSubmit={go}>
      <label>活動邀請連結<input name="invitation" placeholder="貼上活動連結" required autoComplete="off" /></label>
      <Notice error>{error}</Notice>
      <button className="button button-gold">開啟活動</button>
    </form>
  </section>
}

export function EventHome() {
  const { data, error, refresh } = useRemote(() => rpc<Home>('home'), 15_000)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [feedback, setFeedback] = useState('')

  async function deleteEvent(event: ShortEvent) {
    if (deleting || !confirm(`確定永久刪除「${event.title}」？活動資料和邀請連結將無法復原。`)) return
    setDeleting(true)
    setDeleteError('')
    setFeedback('')
    try {
      await rpc('delete', { p_event: event.id })
      await refresh()
      setFeedback('活動已刪除。')
    } catch (failure) {
      setDeleteError(message(failure))
    } finally {
      setDeleting(false)
    }
  }

  if (!data) return <Loading error={error} retry={refresh} />
  const applications = data.applications ?? []
  const summaries = [
    { id: 'home-joined', label: '我參加的活動', value: data.joined.length, icon: UsersRound },
    { id: 'home-applications', label: '等待核准', value: applications.filter(event => event.status === 'pending' && event.state === 'open').length, icon: Hourglass },
    { id: 'home-managed', label: '我主辦的活動', value: data.managed.filter(event => event.state !== 'closed').length, icon: Settings2 },
  ]
  return <>
    <header className="page-banner home-banner">
      <div className="shell page-banner-inner">
        <h1>我的聖誕活動<Snowflake aria-hidden="true" /></h1>
        <p>查看你的活動、報名進度與交換禮物任務。</p>
        {data.can_create && <a className="button button-wine" href="#/admin/new"><Gift size={19} aria-hidden="true" />建立活動</a>}
      </div>
    </header>
    <section className="home-summary" aria-label="活動總覽">
      {summaries.map(({ id, label, value, icon: Icon }) =>
        <button key={id} onClick={() => document.getElementById(id)?.scrollIntoView({ block: 'start' })}>
          <Icon size={24} aria-hidden="true" /><span>{label}</span><strong>{value}</strong>
        </button>)}
    </section>
    <div className="home-layout">
      <div className="home-lists">
        <ActivitySection id="home-joined" title="我參加的活動" icon={<UsersRound aria-hidden="true" />}>
          {data.joined.length ? <ul className="home-event-list">{data.joined.map(event =>
            <ActivityCard key={event.id} event={event} href={'#/event/' + event.id} status={states[event.state]}
              action={event.state === 'drawn' ? '查看任務' : '進入活動'} />
          )}</ul> : <p className="muted">已加入的活動會顯示在這裡。</p>}
        </ActivitySection>
        <ActivitySection id="home-applications" title="申請進度" icon={<Hourglass aria-hidden="true" />}>
          {applications.length ? <ul className="home-event-list">{applications.map(event =>
            <ActivityCard key={event.id} event={event} href={'#/event/' + event.id}
              status={event.status === 'rejected' ? '未通過' : event.state === 'open' ? '等待核准' : '收件已截止'}
              action="查看申請" />
          )}</ul> : <p className="muted">送出參加申請後，可在這裡看審核進度。</p>}
        </ActivitySection>
        <ActivitySection id="home-managed" title="我主辦的活動" icon={<Settings2 aria-hidden="true" />}>
          <Notice error>{deleteError}</Notice>
          <Notice>{feedback}</Notice>
          {data.managed.length ? <ul className="home-event-list">{data.managed.map(event =>
            <ActivityCard key={event.id} event={event} href={'#/admin/' + event.id} status={states[event.state]} action="管理活動"
              extraAction={event.state !== 'drawn' && <button className="text-button danger-text" type="button"
                disabled={deleting} aria-label={'刪除 ' + event.title} onClick={() => void deleteEvent(event)}>刪除</button>} />
          )}</ul> : <p className="muted">建立活動後，可在這裡回到主辦人後台。</p>}
        </ActivitySection>
      </div>
      <JoinFromLink />
    </div>
  </>
}
