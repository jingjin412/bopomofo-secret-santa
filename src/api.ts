import { createClient } from '@supabase/supabase-js'
import { googleCallback, parseRoute } from './model.mjs'

const url = import.meta.env.VITE_SUPABASE_URL?.trim()
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
export const client = url && key ? createClient(url, key, {
  auth: { detectSessionInUrl: false, flowType: 'pkce' },
  global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
}) : null
export const devEmailLogin = import.meta.env.DEV && import.meta.env.VITE_DEV_EMAIL_LOGIN === 'true'
  && !!url && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)

const googleReturnKey = 'santa:google-return'

export async function signInWithGoogle() {
  if (!client) throw new Error('網站尚未設定 Supabase 連線。')
  const hash = window.location.hash
  sessionStorage.setItem(googleReturnKey, parseRoute(hash).page === 'invalid' ? '#/' : hash || '#/')
  const redirect = new URL(window.location.href)
  redirect.search = ''
  redirect.hash = ''
  const { error } = await client.auth.signInWithOAuth({
    provider: 'google', options: { redirectTo: redirect.href, queryParams: { prompt: 'select_account' } },
  })
  if (error) {
    sessionStorage.removeItem(googleReturnKey)
    throw new Error('目前無法開啟 Google 登入，請稍後再試。')
  }
}

export function takeGoogleCallback() {
  const current = new URL(window.location.href)
  const initial = googleCallback(current, null)
  if (!initial) return null
  let saved: string | null = null
  try {
    saved = sessionStorage.getItem(googleReturnKey)
    sessionStorage.removeItem(googleReturnKey)
  } catch {
    // The callback can still recover a session if only the return route was lost.
  }
  const callback = googleCallback(current, saved) ?? initial
  window.history.replaceState(window.history.state, '', current.origin + callback.location)
  return callback
}

export type State = 'open' | 'sealed' | 'drawn' | 'closed'
export type Budget = { min: number; max: number }
export type Settings = { title: string; event_at: string; budget: Budget; rules: string; deadline: string; wish_limit: number }
export type ShortEvent = Pick<Settings, 'title' | 'event_at'> & { id: string; state: State }
export type Home = {
  can_create: boolean; managed: ShortEvent[]; joined: ShortEvent[]
  applications: (ShortEvent & { status: 'pending' | 'rejected' })[]
}
export type Participant = Settings & {
  state: State; name: string | null; wish: string | null; expected: number; submitted: number
  application?: 'new' | 'pending' | 'rejected'
  passphrase_required?: boolean
}
export type Invite = { id: string; email: string | null; name: string | null; submitted: boolean }
export type Application = { id: string; name: string; status: 'pending' | 'rejected' }
export type Admin = Settings & {
  state: State; reveal_at: string; server_now: string; can_reveal: boolean; roster: Invite[]
  own_invite: 'missing' | 'invited' | 'joined'
  approval_required: boolean
  passphrase_required: boolean
  applications: Application[]
}
export type Result = { bopomofo: string; budget: Budget; event_at: string; rules: string }
export type Pair = { id: string; giver: string; recipient: string; bopomofo: string; delivered: boolean }
export type RevealChange = {
  previous_at: string; reveal_at: string; changed_at: string; kind: 'immediate' | 'rescheduled'
}

const messages: Record<string, string> = {
  AUTH_REQUIRED: '請先使用已驗證的電子郵件登入。',
  FORBIDDEN: '這個帳號尚未取得建立活動的權限。',
  EVENT_UNAVAILABLE: '找不到可存取的活動。請確認邀請連結與登入的電子郵件。',
  ORGANIZER_INVITE_REQUIRED: '你是這場活動的主辦人。想一起參加的話，請回後台按「將我的信箱加入名單」。',
  EVENT_CLOSED: '這場活動已關閉。',
  REVEAL_FROZEN: '抽籤完成後，請在「配對名單已封存」區塊提前揭曉。',
  REVEAL_UNAVAILABLE: '抽籤完成後、活動關閉前，才能操作揭曉。',
  REVEAL_ALREADY_OPEN: '配對已解鎖，揭曉時間已確定。',
  INVALID_EARLY_REVEAL: '請選擇未來且早於目前安排的揭曉時間。',
  SUBMISSIONS_CLOSED: '願望收件已截止。',
  INVALID_SETTINGS: '請確認活動名稱、日期、預算與規則。',
  INVALID_BUDGET: '請輸入有效的預算。上限必須大於或等於下限。',
  INVALID_PASSPHRASE: '密語最多 64 字。請選擇更新或取消密語。',
  APPROVAL_REQUIRED: '這場活動使用申請制，請分享活動連結給參加者。',
  INVALID_REVIEW: '目前無法核准這筆申請。請重新整理後再試。',
  INVALID_EMAILS: '請確認每個電子郵件的格式。一次最多可匯入 200 筆。',
  ROSTER_LIMIT: '每場活動最多可邀請 200 人。',
  ROSTER_LOCKED: '抽籤完成或活動關閉後，名單已鎖定。',
  SUBMITTED_MEMBER: '這位參加者已提交願望。',
  INVALID_NAME: '請輸入 1 至 60 字的姓名或暱稱。',
  INVALID_WISH: '請只輸入注音字首及分隔空白。',
  INVALID_WISH_LIMIT: '願望注音上限請填 1 至 80 的整數。',
  WISH_TOO_LONG: '注音數量已超過本場活動的上限。',
  WISH_LIMIT_LOCKED: '已有願望提交或已截止收件，注音上限已鎖定。',
  NEED_TWO: '至少需要兩位有效參加者。',
  WISHES_MISSING: '所有名單上的參加者都必須提交願望，才能抽籤。',
  REVEAL_MUST_BE_FUTURE: '請先將配對揭曉時間設為未來時間，再抽籤。',
  RESULT_UNAVAILABLE: '目前沒有可查看的個人抽籤結果。',
  REVEAL_LOCKED: '配對仍在封存中，請等到揭曉時間。',
  EVENT_IN_PROGRESS: '請等交換活動與配對揭曉時間都已到達，再關閉活動。',
  CLOSE_FIRST: '請先關閉活動，再刪除資料。',
}

type ApplicationGate = 'ok' | 'bad_passphrase' | 'rate_limited'
export async function applyRequest(method: 'application_gate' | 'apply', args: Record<string, unknown>) {
  const status = await rpc<ApplicationGate>(method, args)
  if (status === 'rate_limited') throw new Error('嘗試次數過多，請等 5 分鐘後再試。')
  if (status === 'bad_passphrase') throw new Error('密語不正確。請向主辦人確認最新的密語。')
  if (status !== 'ok') throw new Error('目前無法完成申請，請稍後再試。')
}

export async function rpc<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!client) throw new Error('網站尚未設定 Supabase 連線。')
  const { data, error } = await client.rpc('santa_' + method, args)
  if (error) throw new Error(messages[error.message] ?? '暫時無法完成操作，請稍後再試。')
  return data as T
}
