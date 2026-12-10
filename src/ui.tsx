import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CalendarDays, Clock3, Gift, Snowflake } from 'lucide-react'
import type { Budget, RevealChange } from './api'
import { formatBudget, formatDate } from './model.mjs'

export function useRemote<T>(load: () => Promise<T>, refreshEvery?: number) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const serial = useRef(0)

  async function refresh() {
    const current = ++serial.current
    try {
      const value = await load()
      if (current === serial.current) {
        setData(value)
        setError('')
      }
    } catch (failure) {
      if (current === serial.current) {
        setData(undefined)
        setError(message(failure))
      }
    }
  }

  useEffect(() => {
    void refresh()
    const update = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    const interval = refreshEvery === undefined ? undefined : window.setInterval(update, refreshEvery)
    if (interval !== undefined) document.addEventListener('visibilitychange', update)
    return () => {
      serial.current++
      if (interval !== undefined) {
        window.clearInterval(interval)
        document.removeEventListener('visibilitychange', update)
      }
    }
  }, [refreshEvery])

  return { data, error, refresh }
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : '暫時無法完成操作，請稍後再試。'
}

export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  if (!children) return null
  return <p role={error ? 'alert' : 'status'} className={error ? 'notice notice-error' : 'notice'}>{children}</p>
}

export function Loading({ error, retry }: { error?: string; retry?: () => void }) {
  return <section className="paper compact">
    <Notice error={!!error}>{error || '正在讀取活動資料…'}</Notice>
    {error && retry && <button className="button button-outline" onClick={retry}>再試一次</button>}
  </section>
}

export function PageBanner({ title, children }: { title: string; children?: ReactNode }) {
  return <header className="page-banner">
    <div className="shell page-banner-inner">
      <h1>{title}<Snowflake aria-hidden="true" /></h1>
      {children && <p>{children}</p>}
    </div>
  </header>
}

export function EventFacts({ date, budget, deadline }: { date: string; budget: Budget; deadline?: string }) {
  return <dl className={'facts ' + (deadline ? 'facts-three' : '')}>
    <div><dt><CalendarDays />交換日期</dt><dd>{formatDate(date)}</dd></div>
    <div><dt><Gift />禮物預算</dt><dd>{formatBudget(budget)}</dd></div>
    {deadline && <div><dt><Clock3 />願望截止</dt><dd>{formatDate(deadline)}</dd></div>}
  </dl>
}

export function RevealHistory({ changes }: { changes?: RevealChange[] }) {
  if (!changes?.length) return null
  return <details className="reveal-history">
    <summary>揭曉時間異動紀錄</summary>
    <ul>{changes.map(change => <li key={change.changed_at}>
      <strong>{change.kind === 'immediate' ? '立即揭曉' : '提前揭曉'}</strong>
      <span>原訂 {formatDate(change.previous_at)}，調整為 {formatDate(change.reveal_at)}（台北時間）</span>
    </li>)}</ul>
  </details>
}

export function Ornament({ open = false }: { open?: boolean }) {
  return <div aria-hidden="true" className={'ornament ' + (open ? 'ornament-open' : '')}>
    <Snowflake className="flake flake-one" />
    <span className="spark spark-one">✦</span>
    <span className="spark spark-two">✧</span>
    <div className="ornament-gift">
      <div className="ornament-box" />
      <div className="ornament-lid"><span className="ornament-bow" /></div>
    </div>
  </div>
}
