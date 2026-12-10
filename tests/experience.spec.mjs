import { randomUUID } from 'node:crypto'
import { expect, test, devices } from '@playwright/test'
import pg from 'pg'
import { defaultWishLimit, taipeiInput } from '../src/model.mjs'

const api = process.env.VITE_SUPABASE_URL
const mail = process.env.TEST_MAIL_URL
const key = process.env.VITE_SUPABASE_PUBLISHABLE_KEY

async function codeFromMail(email, used) {
  const search = await fetch(mail + '/api/v1/search?query=' + encodeURIComponent('to:' + email))
  if (!search.ok) throw Error('本機收件匣無法搜尋郵件。')
  const body = await search.json()
  for (const row of body.messages) {
    if (used.has(row.ID)) continue
    const detail = await fetch(mail + '/api/v1/message/' + row.ID)
    const message = await detail.json()
    const code = (message.Text + ' ' + message.HTML).match(/\b\d{6}\b/)?.[0]
    if (code) {
      used.add(row.ID)
      return code
    }
  }
}

async function login(page, route, email, used) {
  await page.goto(route)
  await page.getByLabel('電子郵件', { exact: true }).fill(email)
  const send = page.waitForResponse(response => response.url().includes('/auth/v1/otp') && response.request().method() === 'POST')
  await page.getByRole('button', { name: '寄送驗證碼', exact: true }).click()
  expect((await send).ok()).toBe(true)
  await expect(page.getByLabel('電子郵件驗證碼')).toBeVisible()
  let code
  await expect.poll(async () => {
    code = await codeFromMail(email, used)
    return !!code
  }, { timeout: 20000 }).toBe(true)
  await page.getByLabel('電子郵件驗證碼').fill(code)
  const response = page.waitForResponse(item => item.url().includes('/auth/v1/verify') && item.request().method() === 'POST')
  await page.getByRole('button', { name: '驗證並登入' }).click()
  const verification = await response
  expect(verification.ok()).toBe(true)
  return (await verification.json()).access_token
}

async function rpc(name, body, accessToken) {
  const response = await fetch(api + '/rest/v1/rpc/santa_' + name, {
    method: 'POST', headers: {
      'Content-Type': 'application/json', apikey: key,
      ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {}),
    },
    body: JSON.stringify(body),
  })
  return { ok: response.ok, body: response.status === 204 ? null : await response.json() }
}

test('訪客首頁、無效邀請與匿名 API', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /今年聖誕/ })).toBeVisible()
  await page.getByRole('button', { name: '登入交換禮物' }).click()
  await expect(page.getByRole('button', { name: '使用 Google 帳戶登入' })).toBeFocused()
  await page.goto('/#/event/not-an-event')
  await expect(page.getByRole('heading', { name: '活動連結無效' })).toBeVisible()
  const event = randomUUID()
  await page.goto('/#/event/' + event)
  await expect(page.getByRole('heading', { name: '登入以開啟邀請' })).toBeVisible()
  expect((await rpc('reveal', { p_event: event })).ok).toBe(false)
  expect((await rpc('event', { p_event: event })).ok).toBe(false)
})

test('Google 登入送出 PKCE 並在取消後返回原邀請連結', async ({ page, baseURL }) => {
  const invitation = '#/event/' + randomUUID()
  await page.goto('/' + invitation)
  const authorization = page.waitForRequest(request => new URL(request.url()).pathname === '/auth/v1/authorize')
  await page.getByRole('button', { name: '使用 Google 帳戶登入' }).click()
  const redirect = new URL((await authorization).url())
  expect(redirect.searchParams.get('provider')).toBe('google')
  expect(redirect.searchParams.get('code_challenge_method')?.toLowerCase()).toBe('s256')
  expect(redirect.searchParams.get('code_challenge')).toBeTruthy()
  expect(redirect.searchParams.get('redirect_to')).toBe(baseURL + '/')
  await page.waitForURL(url => url.pathname === '/auth/v1/authorize')
  await page.goto('/?error=access_denied&error_description=provider-detail')
  await expect(page.getByRole('heading', { name: '登入以開啟邀請' })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('Google 登入未完成')
  expect(new URL(page.url()).hash).toBe(invitation)
  expect(new URL(page.url()).search).toBe('')
})

test('真實 OTP、手機注音、申請審核、抽籤、定時揭曉與投影', async ({ browser, baseURL }) => {
  const hostContext = await browser.newContext({ baseURL })
  const phone = await browser.newContext({ ...devices['Pixel 7'], baseURL })
  const hostPage = await hostContext.newPage()
  const phonePage = await phone.newPage()
  const db = new pg.Client(process.env.TEST_DATABASE_URL)
  const seed = randomUUID().slice(0, 12)
  const hostEmail = 'host-' + seed + '@example.com'
  const playerEmail = 'player-' + seed + '@example.com'
  const used = new Set()
  let event
  let cleanupEvent
  await db.connect()
  try {
    const hostToken = await login(hostPage, '/', hostEmail, used)
    await expect(hostPage.getByRole('heading', { name: '我的聖誕活動' })).toBeVisible()
    const fixtureTime = new Date(Date.now() + 15 * 60000).toISOString()
    const disposable = await rpc('save_event', {
      p_event: null, p_title: '建錯的測試活動', p_event_at: fixtureTime, p_budget: 500,
      p_rules: '測試規則', p_deadline: fixtureTime, p_reveal_at: fixtureTime,
    }, hostToken)
    expect(disposable.ok).toBe(true)
    cleanupEvent = disposable.body
    const cleanupArgs = { p_event: cleanupEvent }
    expect((await rpc('apply', {
      ...cleanupArgs, p_name: '測試成員', p_wish: 'ㄅ', p_passphrase: null,
    }, hostToken)).ok).toBe(true)
    const playerToken = await login(phonePage, '/#/event/' + cleanupEvent, playerEmail, used)
    expect((await rpc('apply', {
      ...cleanupArgs, p_name: '測試手機', p_wish: 'ㄆ', p_passphrase: null,
    }, playerToken)).ok).toBe(true)
    const { applications } = (await rpc('admin', cleanupArgs, hostToken)).body
    for (const application of applications) {
      expect((await rpc('review_application', {
        ...cleanupArgs, p_application: application.id, p_approve: true,
      }, hostToken)).ok).toBe(true)
    }
    await phonePage.clock.install()
    await phonePage.goto('/')
    const joinedEvent = phonePage.getByRole('link', { name: '進入活動 建錯的測試活動' })
    await expect(joinedEvent).toBeVisible()
    await hostPage.goto('/#/admin/' + cleanupEvent)
    hostPage.once('dialog', dialog => dialog.accept())
    await hostPage.getByRole('button', { name: '移除 測試成員' }).click()
    await expect(hostPage.getByRole('button', { name: '移除 測試成員' })).toHaveCount(0)
    await hostPage.getByRole('link', { name: '我的活動', exact: true }).click()
    const deleteButton = hostPage.getByRole('button', { name: '刪除 建錯的測試活動' })
    hostPage.once('dialog', dialog => dialog.dismiss())
    await deleteButton.click()
    await expect(deleteButton).toBeVisible()
    hostPage.once('dialog', dialog => dialog.accept())
    await deleteButton.click()
    await expect(hostPage.getByText('活動已刪除。')).toBeVisible()
    await expect(deleteButton).toHaveCount(0)
    await phonePage.clock.runFor(15_000)
    await expect(joinedEvent).toHaveCount(0)
    await expect(phonePage.getByText('已加入的活動會顯示在這裡。')).toBeVisible()
    cleanupEvent = undefined
    await hostPage.getByRole('link', { name: '建立活動' }).click()
    await hostPage.getByLabel('活動名稱').fill('實驗室聖誕交換')
    const future = taipeiInput(new Date(Date.now() + 15 * 60000).toISOString())
    for (const field of ['交換日期', '願望提交截止', '配對揭曉時間']) {
      await hostPage.getByLabel(field, { exact: true }).fill(future)
    }
    await expect(hostPage.getByLabel('禮物預算下限（新台幣）')).toHaveValue('500')
    await expect(hostPage.getByLabel('禮物預算上限（新台幣）')).toHaveValue('1000')
    await expect(hostPage.getByLabel('活動規則')).toHaveValue('抽籤後，請依照抽中的注音線索和活動預算準備一份禮物。')
    const wishLimit = hostPage.getByLabel('每份願望最多幾個注音')
    await expect(wishLimit).toHaveValue(String(defaultWishLimit))
    await wishLimit.fill('4')
    await hostPage.getByLabel('申請密語（選填）').fill('測試雪花')
    await hostPage.getByRole('button', { name: '建立活動' }).click()
    await expect(hostPage.getByRole('heading', { name: '實驗室聖誕交換' })).toBeVisible()
    const adminURL = hostPage.url()
    event = new URL(adminURL).hash.split('/').at(-1)
    const args = { p_event: event }
    const inviteURL = await hostPage.getByLabel('參加者邀請連結').inputValue()
    await expect(hostPage.getByText('0／0 人已提交')).toBeVisible()
    await expect(hostPage.getByRole('button', { name: '啟動抽籤' })).toBeDisabled()
    expect((await rpc('draw', args, hostToken)).body.message).toBe('NEED_TWO')
    await hostPage.getByRole('link', { name: '以參加者身分申請' }).click()
    await hostPage.getByLabel('申請密語', { exact: true }).fill('測試雪花')
    await hostPage.getByRole('button', { name: '驗證密語' }).click()
    await hostPage.getByLabel('姓名或暱稱').fill('松鼠')
    await hostPage.getByLabel('我的注音願望').fill('ㄅㄨㄅ')
    await hostPage.getByRole('button', { name: '送出參加申請' }).click()
    await expect(hostPage.getByRole('heading', { name: '等待主辦人核准' })).toBeVisible()

    await phonePage.goto(inviteURL)
    await expect(phonePage.getByLabel('姓名或暱稱')).toHaveCount(0)
    await phonePage.getByLabel('申請密語', { exact: true }).fill('測試松果')
    await phonePage.getByRole('button', { name: '驗證密語' }).tap()
    await expect(phonePage.getByRole('alert')).toContainText('密語不正確')
    await phonePage.getByLabel('申請密語', { exact: true }).fill('測試雪花')
    await phonePage.getByRole('button', { name: '驗證密語' }).tap()
    await phonePage.getByLabel('姓名或暱稱').fill('小鹿')
    const wish = phonePage.getByLabel('我的注音願望')
    await wish.fill('護手霜')
    await phonePage.getByRole('button', { name: '送出參加申請' }).click()
    await expect(phonePage.getByRole('alert')).toContainText('請輸入注音字首')
    await wish.fill('ㄅ ㄆ　ㄇ ㄈ ㄉ')
    await expect(phonePage.getByText('已填 5／4 個注音，空白不計。')).toBeVisible()
    await phonePage.getByRole('button', { name: '送出參加申請' }).tap()
    await expect(phonePage.getByRole('alert')).toContainText('每份願望最多 4 個注音')
    await wish.clear()
    await phonePage.getByRole('button', { name: '網頁注音鍵盤' }).tap()
    const keyboard = phonePage.getByRole('group', { name: '注音鍵盤' })
    for (const symbol of ['ㄏ', 'ㄕ', 'ㄕ']) await keyboard.getByRole('button', { name: symbol, exact: true }).tap()
    await expect(wish).toHaveValue('ㄏㄕㄕ')
    await wish.dispatchEvent('compositionstart')
    await wish.press('Enter')
    await expect(phonePage.getByRole('heading', { name: '申請參加交換禮物' })).toBeVisible()
    await wish.dispatchEvent('compositionend')
    await wish.fill('ㄏ　ㄕㄕ')
    await phonePage.getByRole('button', { name: '送出參加申請' }).tap()
    await expect(phonePage.getByRole('heading', { name: '等待主辦人核准' })).toBeVisible()
    await phonePage.goto('/')
    await expect(phonePage.getByRole('heading', { name: '我的聖誕活動' })).toBeVisible()
    await expect(phonePage.getByRole('link', { name: '查看申請 實驗室聖誕交換' })).toBeVisible()
    expect(await phonePage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phonePage.viewportSize().width)
    expect((await rpc('result', args, playerToken)).ok).toBe(false)
    const pending = (await rpc('admin', args, hostToken)).body
    expect(pending.roster).toEqual([])
    expect(pending.applications).toHaveLength(2)
    expect(JSON.stringify(pending.applications)).not.toMatch(/ㄅㄨㄅ|ㄏ ㄕㄕ/)
    await hostPage.goto(adminURL)
    await hostPage.getByRole('button', { name: '核准 松鼠', exact: true }).click()
    await hostPage.getByRole('button', { name: '核准 小鹿', exact: true }).click()
    await expect(hostPage.getByText('2／2 人已提交')).toBeVisible()
    await phonePage.reload()
    await phonePage.getByRole('link', { name: '進入活動 實驗室聖誕交換' }).tap()
    await expect(phonePage.getByText('你的願望已提交')).toBeVisible()
    expect(await phonePage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phonePage.viewportSize().width)
    const playerView = await rpc('event', args, playerToken)
    expect(playerView.body.wish).toBe('ㄏ ㄕㄕ')
    expect(JSON.stringify(playerView.body)).not.toMatch(/ㄅㄨㄅ|松鼠/)
    expect((await rpc('event', { p_event: randomUUID() }, playerToken)).ok).toBe(false)

    await hostPage.goto(adminURL)
    await expect(hostPage.getByText('2／2 人已提交')).toBeVisible()
    await hostPage.getByText('編輯活動設定').click()
    await expect(wishLimit).toHaveValue('4')
    await expect(wishLimit).toHaveAttribute('readonly', '')
    const concurrentDraws = []
    hostPage.once('dialog', dialog => {
      concurrentDraws.push(rpc('draw', args, hostToken), rpc('draw', args, hostToken))
      return dialog.accept()
    })
    await hostPage.getByRole('button', { name: '啟動抽籤' }).click()
    await expect(hostPage.getByRole('heading', { name: '配對名單已封存' })).toBeVisible()
    for (const draw of await Promise.all(concurrentDraws)) expect(draw.ok).toBe(true)
    const readDraw = () => db.query(`
      select e.drawn_at, count(a.giver_id)::integer as assignments
      from santa_private.events e left join santa_private.assignments a on a.event_id = e.id
      where e.id = $1 group by e.id
    `, [event])
    const firstDraw = (await readDraw()).rows[0]
    expect(firstDraw.assignments).toBe(2)
    await hostPage.clock.setFixedTime(new Date(Date.now() + 3 * 86400000))
    await expect(hostPage.getByRole('button', { name: '揭開聖誕秘密' })).toHaveCount(0)
    expect((await rpc('reveal', args, hostToken)).body.message).toBe('REVEAL_LOCKED')
    expect((await rpc('reveal', args, playerToken)).ok).toBe(false)
    expect((await rpc('advance_reveal', { ...args, p_reveal_at: null }, playerToken)).ok).toBe(false)
    await hostPage.getByText('編輯揭曉時間', { exact: true }).click()
    const earlier = taipeiInput(new Date(Date.now() + 5 * 60_000).toISOString())
    await hostPage.getByLabel('提前至（台北時間）').fill(earlier)
    await hostPage.getByRole('button', { name: '儲存較早的時間' }).click()
    await expect(hostPage.getByText('揭曉時間異動紀錄')).toBeVisible()
    expect((await rpc('reveal', args, hostToken)).body.message).toBe('REVEAL_LOCKED')
    const blockedTable = await fetch(api + '/rest/v1/assignments?select=*', {
      headers: { apikey: key, Authorization: 'Bearer ' + hostToken, 'Accept-Profile': 'santa_private' },
    })
    expect(blockedTable.ok).toBe(false)
    expect((await rpc('result', { ...args, p_giver: randomUUID() }, playerToken)).ok).toBe(false)
    expect((await rpc('draw', args, hostToken)).ok).toBe(true)
    expect((await readDraw()).rows[0]).toEqual(firstDraw)
    const personal = (await rpc('result', args, playerToken)).body
    expect(personal.bopomofo).toBe('ㄅㄨㄅ')
    expect(personal.budget).toEqual({ min: 500, max: 1000 })
    expect(Object.keys(personal).sort()).toEqual(['bopomofo', 'budget', 'event_at', 'rules'])
    expect((await rpc('result', args, hostToken)).body.bopomofo).toBe('ㄏ ㄕㄕ')

    await phonePage.reload()
    await expect(phonePage.getByText('揭曉時間異動紀錄')).toBeVisible()
    await phonePage.getByRole('button', { name: '拆開我的神祕任務' }).tap()
    await expect(phonePage.getByLabel('抽中的注音願望')).toHaveText('ㄅㄨㄅ')
    await expect(phonePage.getByText('NT$ 500–1,000')).toBeVisible()
    await expect(phonePage.getByText('抽籤後，請依照抽中的注音線索和活動預算準備一份禮物。')).toBeVisible()
    await expect(phonePage.getByText('松鼠')).toHaveCount(0)
    await phonePage.getByRole('button', { name: '登出' }).tap()
    await expect(phonePage.getByRole('heading', { name: '登入以開啟邀請' })).toBeVisible()
    const signedInAgain = await login(phonePage, inviteURL, playerEmail, used)
    await phonePage.getByRole('button', { name: '拆開我的神祕任務' }).tap()
    await expect(phonePage.getByLabel('抽中的注音願望')).toHaveText('ㄅㄨㄅ')
    expect((await rpc('result', args, signedInAgain)).body).toEqual(personal)

    hostPage.once('dialog', dialog => dialog.dismiss())
    await hostPage.getByRole('button', { name: '立即揭曉' }).click()
    expect((await rpc('reveal', args, hostToken)).body.message).toBe('REVEAL_LOCKED')
    hostPage.once('dialog', dialog => dialog.accept())
    await hostPage.getByRole('button', { name: '立即揭曉' }).click()
    const pairs = hostPage.getByRole('table', { name: '' }).filter({ hasText: '原始注音願望' })
    await expect(pairs.getByRole('columnheader', { name: '許願者' })).toBeVisible()
    await expect(pairs.getByText('ㄏ ㄕㄕ')).toBeVisible()
    await expect(pairs.getByText('ㄅㄨㄅ')).toBeVisible()
    expect((await rpc('reveal', args, signedInAgain)).ok).toBe(false)
    const delivered = hostPage.getByRole('checkbox', { name: '標記 松鼠 已交付' })
    await delivered.check()
    await expect(delivered).toBeChecked()
    await expect(delivered).toBeEnabled()
    const revealed = (await rpc('reveal', args, hostToken)).body
    expect(revealed.find(pair => pair.giver === '松鼠').delivered).toBe(true)
    await hostPage.getByRole('link', { name: '投影模式' }).click()
    await expect(hostPage.getByText('配對 1／2')).toBeVisible()
    await expect(hostPage.getByText('松鼠')).toHaveCount(0)
    await hostPage.getByRole('button', { name: '揭曉這組配對' }).click()
    await expect(hostPage.getByRole('heading', { name: new RegExp(revealed[0].giver + '.*' + revealed[0].recipient) })).toBeVisible()
    await hostPage.getByRole('button', { name: '下一組' }).click()
    await expect(hostPage.getByText('配對 2／2')).toBeVisible()
    await expect(hostPage.getByText('小鹿')).toHaveCount(0)
    await hostPage.getByRole('button', { name: '揭曉這組配對' }).click()
    await expect(hostPage.getByRole('heading', { name: new RegExp(revealed[1].giver + '.*' + revealed[1].recipient) })).toBeVisible()
    await phonePage.goto(hostPage.url())
    await expect(phonePage.getByRole('alert')).toContainText('找不到可存取的活動')
  } finally {
    await hostContext.close()
    await phone.close()
    await db.query('delete from santa_private.events where id = any($1::uuid[]) and owner_id = (select id from auth.users where email = $2)',
      [[event, cleanupEvent].filter(Boolean), hostEmail])
    await db.query('delete from auth.users where email = any($1)', [[hostEmail, playerEmail]])
    await db.end()
  }
})
