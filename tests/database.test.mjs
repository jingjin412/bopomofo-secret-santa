import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import EmbeddedPostgres from 'embedded-postgres'
import { bopomofo, defaultWishLimit } from '../src/model.mjs'

let cluster
let owner
let directory
let admin
let outsider
let unconfirmed
let legacyEvent
const migrations = new URL('../supabase/migrations/', import.meta.url)

async function availablePort() {
  const server = createServer()
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  return port
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'santa-pg-'))
  cluster = new EmbeddedPostgres({
    databaseDir: join(directory, 'db'), port: await availablePort(), password: randomUUID(),
    authMethod: 'scram-sha-256', postgresFlags: ['-h', '127.0.0.1', '-k', directory],
    initdbFlags: ['--locale=C', '--encoding=UTF8'], onLog() {},
  })
  await cluster.initialise()
  await cluster.start()
  owner = cluster.getPgClient()
  await owner.connect()
  // The migration runs on real PostgreSQL with Supabase's request roles and auth.uid() contract.
  // The separate stack tests use GoTrue and PostgREST themselves.
  await owner.query(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
  `)
  const [original, ...upgrades] = (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()
  await owner.query(await readFile(new URL(original, migrations), 'utf8'))
  admin = await identity()
  outsider = await identity()
  unconfirmed = await identity(false)
  await owner.query('insert into santa_private.organizers values ($1)', [admin.id])
  legacyEvent = await rpc(admin, 'save_event', null, '原有活動', future(), 800, '原有規則', future(), future(2))
  for (const migration of upgrades) await owner.query(await readFile(new URL(migration, migrations), 'utf8'))
})

after(async () => {
  try {
    await owner?.end()
    if (owner) await cluster.stop()
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true })
  }
})

async function identity(confirmed = true) {
  const id = randomUUID()
  const email = id + '@lab.example.test'
  await owner.query('insert into auth.users values ($1, $2, $3)', [id, email, confirmed ? new Date() : null])
  return { id, email }
}

async function as(user, run, role = user ? 'authenticated' : 'anon') {
  const connection = cluster.getPgClient()
  await connection.connect()
  try {
    await connection.query('begin')
    await connection.query('set local role ' + role)
    await connection.query("select set_config('request.jwt.claim.sub', $1, true)", [user?.id ?? ''])
    const response = await run(connection)
    await connection.query('commit')
    return response
  } catch (error) {
    await connection.query('rollback')
    throw error
  } finally {
    await connection.end()
  }
}

async function call(connection, method, ...args) {
  const placeholders = args.map((_, index) => '$' + (index + 1)).join(',')
  return (await connection.query('select public.santa_' + method + '(' + placeholders + ') as response', args))
    .rows[0].response
}

const rpc = (user, method, ...args) => as(user, connection => call(connection, method, ...args))
const deny = (operation, expected) => assert.rejects(operation, error => error.message === expected)
const future = (hours = 1) => new Date(Date.now() + hours * 3600000)
const past = () => future(-1)

async function eventWith(count, options = {}) {
  const { organizer = admin, eventAt = future(), deadline = future(), revealAt = future(2) } = options
  const event = await rpc(organizer, 'save_event', null, '測試活動', eventAt, 800, '測試規則', deadline, revealAt)
  // Exercise the preserved, pre-upgrade invitation workflow.
  await owner.query('update santa_private.events set approval_required = false where id = $1', [event])
  const people = []
  for (let index = 0; index < count; index++) people.push(index === 0 && options.includeAdmin ? organizer : await identity())
  if (people.length) {
    await rpc(organizer, 'add_invites', event, people.map(person => person.email))
  }
  return { event, people, eventAt, deadline, revealAt }
}

async function joinAndSubmit(event, people, wishes) {
  for (const [index, person] of people.entries()) {
    await rpc(person, 'join', event, '參加者 ' + index)
    if (wishes[index]) await rpc(person, 'submit', event, wishes[index])
  }
}

async function savedPairs(event) {
  return (await owner.query(`
    select g.user_id as giver, r.user_id as recipient, w.bopomofo
    from santa_private.assignments a
    join santa_private.invites g on (g.event_id, g.id) = (a.event_id, a.giver_id)
    join santa_private.invites r on (r.event_id, r.id) = (a.event_id, a.recipient_id)
    join santa_private.wishes w on (w.event_id, w.participant_id) = (a.event_id, a.recipient_id)
    where a.event_id = $1 order by g.user_id
  `, [event])).rows
}

test('預算區間保留既有金額，並在儲存與顯示時維持上下限', async () => {
  assert.deepEqual((await rpc(admin, 'admin', legacyEvent)).budget, { min: 800, max: 800 })

  const event = await rpc(admin, 'save_event', null, '測試區間', future(), 500, '原有規則', future(), future(2), 1000)
  await owner.query('update santa_private.events set approval_required = false where id = $1', [event])
  await rpc(admin, 'add_invites', event, [outsider.email])
  assert.deepEqual((await rpc(outsider, 'event', event)).budget, { min: 500, max: 1000 })
  await deny(rpc(admin, 'save_event', event, '測試區間', future(), 1000, '原有規則', future(), future(2), 500), 'INVALID_BUDGET')
  assert.deepEqual((await rpc(admin, 'admin', event)).budget, { min: 500, max: 1000 })
})

test('主辦人須受邀才能進入參加者頁面，外部帳號仍無法得知活動是否存在', async () => {
  const { event } = await eventWith(0)
  assert.equal((await rpc(admin, 'admin', event)).own_invite, 'missing')
  await deny(rpc(admin, 'event', event), 'ORGANIZER_INVITE_REQUIRED')
  await deny(rpc(outsider, 'event', event), 'EVENT_UNAVAILABLE')
  await rpc(admin, 'add_invites', event, [admin.email, outsider.email])
  assert.equal((await rpc(admin, 'admin', event)).own_invite, 'invited')
  assert.equal((await rpc(admin, 'event', event)).name, null)
  await rpc(admin, 'join', event, '主辦人兼參加者')
  assert.equal((await rpc(admin, 'admin', event)).own_invite, 'joined')
  await rpc(admin, 'seal', event)
  assert.equal((await rpc(admin, 'event', event)).name, '主辦人兼參加者')
  await deny(rpc(outsider, 'event', event), 'SUBMISSIONS_CLOSED')
})

test('新活動可自行建立，正確密語仍須審核；待審和拒絕都排除於抽籤', async () => {
  const organizer = await identity()
  const player = await identity()
  const rejected = await identity()
  const pending = await identity()
  const wrong = await identity()
  const date = future(1)
  const deadline = future(1)
  const reveal = future(2)
  const create = phrase => rpc(organizer, 'save_event', null, '申請制', date, 500, '規則', deadline, reveal, 1000, 6, phrase)
  const event = await create('測試雪花')
  const noPassphrase = await create(null)
  assert.equal((await rpc(organizer, 'home')).can_create, true)
  assert.equal((await rpc(player, 'event', event)).passphrase_required, true)
  assert.equal((await rpc(player, 'event', noPassphrase)).passphrase_required, false)
  assert.equal(await rpc(player, 'apply', noPassphrase, '無密語', 'ㄆ', null), 'ok')
  assert.equal((await rpc(player, 'event', noPassphrase)).application, 'pending')
  await deny(rpc(organizer, 'add_invites', event, [player.email]), 'APPROVAL_REQUIRED')
  await deny(rpc(player, 'join', event, '跳過審核'), 'EVENT_UNAVAILABLE')

  for (let index = 0; index < 8; index++) {
    assert.equal(await rpc(wrong, 'apply', event, '錯誤密語', 'ㄅ', '測試松果'), 'bad_passphrase')
  }
  assert.equal(await rpc(wrong, 'application_gate', event, '測試雪花'), 'rate_limited')
  assert.equal(await rpc(player, 'apply', event, '甲', 'ㄆ', null), 'bad_passphrase')
  assert.equal(await rpc(player, 'application_gate', event, '測試雪花'), 'ok')
  assert.equal(await rpc(player, 'apply', event, '甲', 'ㄆ', '測試雪花'), 'ok')
  assert.equal(await rpc(player, 'apply', event, '重複', 'ㄈ', '測試雪花'), 'ok')
  await rpc(organizer, 'apply', event, '乙', 'ㄅ', '測試雪花')
  await rpc(rejected, 'apply', event, '丙', 'ㄇ', '測試雪花')
  await rpc(pending, 'apply', event, '丁', 'ㄉ', '測試雪花')
  assert.equal((await rpc(player, 'event', event)).application, 'pending')
  await deny(rpc(player, 'submit', event, 'ㄅ'), 'EVENT_UNAVAILABLE')
  await deny(rpc(player, 'result', event), 'RESULT_UNAVAILABLE')
  const review = await rpc(organizer, 'admin', event)
  assert.equal(review.roster.length, 0)
  assert.equal(review.applications.length, 4)
  for (const row of review.applications) assert.deepEqual(Object.keys(row).sort(), ['id', 'name', 'status'])
  assert.ok(!JSON.stringify(review).includes('測試雪花'))
  const idOf = name => review.applications.find(application => application.name === name).id
  await deny(rpc(player, 'review_application', event, idOf('甲'), true), 'EVENT_UNAVAILABLE')
  await deny(rpc(organizer, 'draw', event), 'NEED_TWO')
  await rpc(organizer, 'review_application', event, idOf('丙'), false)
  await rpc(organizer, 'review_application', event, idOf('丙'), true)
  assert.equal((await rpc(rejected, 'event', event)).application, 'rejected')
  await Promise.all([
    rpc(organizer, 'review_application', event, idOf('甲'), true),
    rpc(organizer, 'review_application', event, idOf('甲'), true),
  ])
  await rpc(organizer, 'review_application', event, idOf('乙'), true)
  const approved = await rpc(organizer, 'admin', event)
  assert.equal(approved.roster.length, 2)
  assert.ok(approved.roster.every(row => row.submitted && row.email === null))
  assert.equal((await rpc(player, 'event', event)).wish, 'ㄆ')
  await rpc(organizer, 'draw', event)
  assert.equal((await rpc(player, 'result', event)).bopomofo, 'ㄅ')
  assert.equal((await rpc(pending, 'event', event)).application, 'pending')
  await deny(rpc(pending, 'result', event), 'RESULT_UNAVAILABLE')
  await deny(rpc(organizer, 'review_application', event, idOf('丁'), true), 'SUBMISSIONS_CLOSED')
})

test('兩個群組的主辦人、參加者和待審資料都由伺服器依活動與帳號隔離', async () => {
  const hostB = await identity()
  const playerA = await identity()
  const playerB = await identity()
  const date = future()
  const reveal = future(2)
  const create = (host, title) => rpc(host, 'save_event', null, title, date, 500, '規則', date, reveal)
  const eventA = await create(admin, '甲組')
  const eventB = await create(hostB, '乙組')
  await rpc(playerA, 'apply', eventA, '甲組成員', 'ㄅ', null)
  await rpc(playerB, 'apply', eventB, '乙組成員', 'ㄆ', null)
  await rpc(hostB, 'apply', eventB, '乙組主辦', 'ㄇ', null)
  const a = await rpc(admin, 'admin', eventA)
  const b = await rpc(hostB, 'admin', eventB)

  assert.deepEqual((await rpc(playerA, 'home')).applications.map(event => event.id), [eventA])
  assert.deepEqual((await rpc(playerB, 'home')).applications.map(event => event.id), [eventB])
  assert.ok(!(await rpc(admin, 'home')).managed.some(event => event.id === eventB))
  assert.deepEqual(a.applications.map(application => application.name), ['甲組成員'])
  assert.ok(b.applications.every(application => Object.keys(application).length === 3 && !('bopomofo' in application)))
  for (const actor of [admin, playerA]) {
    await deny(rpc(actor, 'admin', eventB), 'EVENT_UNAVAILABLE')
    await deny(rpc(actor, 'review_application', eventB, b.applications[0].id, true), 'EVENT_UNAVAILABLE')
    await deny(rpc(actor, 'draw', eventB), 'EVENT_UNAVAILABLE')
    await deny(rpc(actor, 'advance_reveal', eventB, null), 'EVENT_UNAVAILABLE')
    await deny(rpc(actor, 'reveal_history', eventB), 'EVENT_UNAVAILABLE')
  }
  const unrelatedEvent = await rpc(playerA, 'event', eventB)
  assert.equal(unrelatedEvent.application, 'new')
  assert.equal(unrelatedEvent.name, null)
  assert.equal(unrelatedEvent.wish, null)
  assert.equal(unrelatedEvent.submitted, 0)

  // A request ID belongs to a single event even when another host supplies it.
  await rpc(admin, 'review_application', eventA, b.applications[0].id, true)
  assert.equal((await rpc(admin, 'admin', eventA)).roster.length, 0)
  for (const application of b.applications) {
    await rpc(hostB, 'review_application', eventB, application.id, true)
  }
  await rpc(hostB, 'draw', eventB)
  await deny(rpc(hostB, 'reveal', eventB), 'REVEAL_LOCKED')
  await deny(rpc(playerB, 'reveal', eventB), 'EVENT_UNAVAILABLE')
  await deny(rpc(playerA, 'result', eventB), 'RESULT_UNAVAILABLE')
  assert.equal((await rpc(playerB, 'result', eventB)).bopomofo, 'ㄇ')
  await rpc(hostB, 'advance_reveal', eventB, null)
  await deny(rpc(admin, 'reveal', eventB), 'EVENT_UNAVAILABLE')
  await deny(rpc(playerA, 'result', eventB), 'RESULT_UNAVAILABLE')
  assert.equal((await rpc(hostB, 'reveal', eventB)).length, 2)
})

test('已核准成員可在抽籤前移除，並且無法再次申請或抽中其願望', async () => {
  const host = await identity()
  const players = [await identity(), await identity(), await identity()]
  const event = await rpc(host, 'save_event', null, '名單管理', future(), 500, '規則', future(), future(2))
  for (const [index, player] of players.entries()) {
    await rpc(player, 'apply', event, `參加者 ${index}`, ['ㄅ', 'ㄆ', 'ㄇ'][index], null)
  }
  for (const application of (await rpc(host, 'admin', event)).applications) {
    await rpc(host, 'review_application', event, application.id, true)
  }
  const roster = (await rpc(host, 'admin', event)).roster
  const removed = roster.find(person => person.name === '參加者 0')
  await deny(rpc(players[0], 'remove_invite', event, removed.id), 'EVENT_UNAVAILABLE')
  await rpc(host, 'remove_invite', event, removed.id)
  await rpc(host, 'remove_invite', event, removed.id)
  await rpc(players[0], 'apply', event, '再次申請', 'ㄉ', null)
  const view = await rpc(players[0], 'event', event)
  assert.equal(view.application, 'rejected')
  assert.equal(view.wish, null)
  assert.deepEqual((await rpc(players[0], 'home')).joined, [])
  await deny(rpc(players[0], 'submit', event, 'ㄉ'), 'EVENT_UNAVAILABLE')
  await rpc(host, 'draw', event)
  await deny(rpc(host, 'remove_invite', event, roster.find(person => person.name === '參加者 1').id), 'ROSTER_LOCKED')
  await deny(rpc(players[0], 'result', event), 'RESULT_UNAVAILABLE')
  assert.equal((await rpc(players[1], 'result', event)).bopomofo, 'ㄇ')
  assert.equal((await rpc(players[2], 'result', event)).bopomofo, 'ㄆ')
})

test('主辦人可直接刪除未抽籤活動，相關申請、名單與願望一併移除', async () => {
  const host = await identity()
  const approved = await identity()
  const pending = await identity()
  const event = await rpc(host, 'save_event', null, '建錯的活動', future(), 500, '規則', future(), future(2))
  await rpc(approved, 'apply', event, '新成員', 'ㄅ', null)
  const [application] = (await rpc(host, 'admin', event)).applications
  await rpc(host, 'review_application', event, application.id, true)
  await rpc(pending, 'apply', event, '待審成員', 'ㄆ', null)
  await deny(rpc(approved, 'delete', event), 'EVENT_UNAVAILABLE')
  await rpc(host, 'delete', event)
  assert.deepEqual((await rpc(host, 'home')).managed, [])
  assert.deepEqual((await rpc(approved, 'home')).joined, [])
  assert.deepEqual((await rpc(pending, 'home')).applications, [])
  await deny(rpc(approved, 'event', event), 'EVENT_UNAVAILABLE')
  for (const table of ['invites', 'wishes', 'applications']) {
    assert.equal((await owner.query('select 1 from santa_private.' + table + ' where event_id = $1', [event])).rowCount, 0)
  }
})

test('主辦人可設定注音上限，後端排除分隔空白並於第一次提交後鎖定', async () => {
  assert.equal((await rpc(admin, 'admin', legacyEvent)).wish_limit, 80)
  const { event, people, eventAt, deadline, revealAt } = await eventWith(2)
  assert.equal((await rpc(admin, 'admin', event)).wish_limit, defaultWishLimit)
  const save = limit => rpc(admin, 'save_event', event, '設定上限', eventAt, 500, '規則', deadline, revealAt, 1000, limit)
  await deny(save(0), 'INVALID_WISH_LIMIT')
  await deny(save(81), 'INVALID_WISH_LIMIT')
  await save(80)
  await rpc(people[0], 'join', event, '參加者')
  await rpc(people[1], 'join', event, '另一位參加者')
  await save(4)
  assert.equal((await rpc(people[0], 'event', event)).wish_limit, 4)
  await deny(rpc(people[0], 'submit', event, ' ㄅ　ㄆ ㄇ  ㄈ　ㄉ '), 'WISH_TOO_LONG')
  await rpc(people[0], 'submit', event, '　ㄅ　ㄆ ㄇ    ㄈ　')
  assert.equal((await rpc(people[0], 'event', event)).wish, 'ㄅ ㄆ ㄇ ㄈ')
  await deny(save(6), 'WISH_LIMIT_LOCKED')
  await save(4)
  assert.equal((await rpc(people[1], 'event', event)).wish_limit, 4)
})

for (const count of [2, 3, 5, 8, 20]) {
  test(count + ' 人的正式抽籤為錯排，每份願望恰好被抽中一次', async () => {
    const { event, people } = await eventWith(count)
    const wishes = people.map((_, index) => 'ㄅ' + bopomofo[index])
    await joinAndSubmit(event, people, wishes)
    await rpc(admin, 'draw', event)
    const pairs = await savedPairs(event)
    assert.equal(pairs.length, count)
    assert.equal(new Set(pairs.map(pair => pair.giver)).size, count)
    assert.equal(new Set(pairs.map(pair => pair.recipient)).size, count)
    for (const pair of pairs) {
      assert.notEqual(pair.giver, pair.recipient)
      assert.equal(pair.bopomofo, wishes[people.findIndex(person => person.id === pair.recipient)])
    }
    assert.deepEqual(pairs.map(pair => pair.bopomofo).sort(), wishes.sort())
  })
}

test('只有主辦人可提前或立即揭曉，解鎖後無法改期，抽籤結果保持一致', async () => {
  const { event, people } = await eventWith(2)
  const [first, second] = people
  await joinAndSubmit(event, people, ['ㄅ', 'ㄆ'])
  await deny(rpc(admin, 'advance_reveal', event, null), 'REVEAL_UNAVAILABLE')
  await rpc(admin, 'draw', event)
  const original = await savedPairs(event)
  const personal = await rpc(first, 'result', event)

  await deny(rpc(first, 'advance_reveal', event, null), 'EVENT_UNAVAILABLE')
  await deny(rpc(outsider, 'reveal_history', event), 'EVENT_UNAVAILABLE')
  await deny(rpc(admin, 'advance_reveal', event, future(3)), 'INVALID_EARLY_REVEAL')
  await deny(rpc(admin, 'advance_reveal', event, past()), 'INVALID_EARLY_REVEAL')

  const earlier = future(1)
  await rpc(admin, 'advance_reveal', event, earlier)
  assert.equal(Date.parse((await rpc(admin, 'admin', event)).reveal_at), earlier.getTime())
  const scheduled = await rpc(second, 'reveal_history', event)
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].kind, 'rescheduled')
  assert.deepEqual(Object.keys(scheduled[0]).sort(), ['changed_at', 'kind', 'previous_at', 'reveal_at'])
  await deny(rpc(admin, 'reveal', event), 'REVEAL_LOCKED')

  const requests = await Promise.allSettled([rpc(admin, 'advance_reveal', event, null), rpc(admin, 'advance_reveal', event, null)])
  assert.equal(requests.filter(request => request.status === 'fulfilled').length, 1)
  assert.equal(requests.find(request => request.status === 'rejected').reason.message, 'REVEAL_ALREADY_OPEN')
  assert.equal((await rpc(admin, 'reveal', event)).length, 2)
  assert.deepEqual((await rpc(first, 'reveal_history', event)).map(change => change.kind), ['immediate', 'rescheduled'])
  await deny(rpc(admin, 'advance_reveal', event, future()), 'REVEAL_ALREADY_OPEN')
  await deny(rpc(first, 'reveal', event), 'EVENT_UNAVAILABLE')
  assert.deepEqual(await savedPairs(event), original)
  assert.deepEqual(await rpc(first, 'result', event), personal)
})

test('兩人願望完全相同時，仍依參加者 ID 錯排', async () => {
  const { event, people } = await eventWith(2)
  await joinAndSubmit(event, people, ['ㄅㄨㄅ', 'ㄅㄨㄅ'])
  await rpc(admin, 'draw', event)
  const pairs = await savedPairs(event)
  assert.equal(pairs.length, 2)
  assert.ok(pairs.every(pair => pair.giver !== pair.recipient && pair.bopomofo === 'ㄅㄨㄅ'))
})

test('產生器涵蓋四人全部九種合法配對，包含兩組互抽', async () => {
  const ids = Array.from({ length: 4 }, randomUUID)
  const { rows } = await owner.query('select santa_private.derange($1::uuid[]) as ids from generate_series(1, 500)', [ids])
  const permutations = new Set()
  for (const row of rows) {
    assert.equal(new Set(row.ids).size, 4)
    assert.ok(row.ids.every((value, index) => value !== ids[index]))
    permutations.add(row.ids.join())
  }
  assert.equal(permutations.size, 9)
})

test('名單、願望驗證與截止條件由後端執行', async () => {
  const { event, people, deadline, eventAt, revealAt } = await eventWith(3)
  await deny(rpc(outsider, 'join', event, '陌生人'), 'EVENT_UNAVAILABLE')
  await deny(rpc(outsider, 'save_event', event, '測試', future(), 300, '規則', future(), future()), 'EVENT_UNAVAILABLE')
  await rpc(admin, 'add_invites', event, [people[0].email.toUpperCase()])
  await deny(rpc(people[0], 'submit', event, 'ㄅ'), 'EVENT_UNAVAILABLE')
  await rpc(people[0], 'join', event, '原暱稱')
  await rpc(people[0], 'join', event, '重複註冊')
  assert.equal((await rpc(people[0], 'event', event)).name, '原暱稱')
  for (const invalid of ['保溫杯', 'ㄅˊ', '　', 'ㄅ\nㄅ', 'ㄅ\tㄅ', 'ㄅ'.repeat(241), null]) {
    await deny(rpc(people[0], 'submit', event, invalid), 'INVALID_WISH')
  }
  await rpc(people[0], 'submit', event, '  ㄅㄨ　ㄅ  ')
  assert.equal((await rpc(people[0], 'event', event)).wish, 'ㄅㄨ ㄅ')
  await rpc(people[0], 'submit', event, 'ㄏㄕㄕ')
  await deny(rpc(admin, 'draw', event), 'WISHES_MISSING')
  assert.deepEqual(await savedPairs(event), [])
  const roster = (await rpc(admin, 'admin', event)).roster
  assert.equal(roster.length, 3)
  const first = roster.find(person => person.email === people[0].email)
  await deny(rpc(admin, 'remove_invite', event, first.id), 'SUBMITTED_MEMBER')
  await rpc(admin, 'remove_invite', event, roster.find(person => person.email === people[2].email).id)
  await deny(rpc(people[2], 'event', event), 'EVENT_UNAVAILABLE')
  await joinAndSubmit(event, [people[1]], ['ㄒㄈㄌㄓ'])
  await rpc(admin, 'save_event', event, '調整設定', eventAt, 900, '新規則', past(), revealAt)
  await deny(rpc(people[0], 'submit', event, 'ㄆ'), 'SUBMISSIONS_CLOSED')
  await deny(rpc(admin, 'save_event', event, '調整設定', eventAt, 900, '新規則', deadline, revealAt), 'SUBMISSIONS_CLOSED')
  await rpc(admin, 'draw', event)
  assert.equal((await savedPairs(event)).length, 2)
})

test('少於兩人無法抽籤，手動提前收件後禁止修改', async () => {
  const { event, people } = await eventWith(1)
  await joinAndSubmit(event, people, ['ㄅ'])
  await rpc(admin, 'seal', event)
  await deny(rpc(people[0], 'submit', event, 'ㄆ'), 'SUBMISSIONS_CLOSED')
  await deny(rpc(admin, 'add_invites', event, [outsider.email]), 'SUBMISSIONS_CLOSED')
  await deny(rpc(admin, 'draw', event), 'NEED_TWO')
})

test('交易回滾、同時抽籤與重複請求都維持一致', async () => {
  const { event, people } = await eventWith(5)
  await joinAndSubmit(event, people, ['ㄅ', 'ㄆ', 'ㄇ', 'ㄈ', 'ㄉ'])
  await deny(as(admin, async connection => {
    await call(connection, 'draw', event)
    throw Error('測試交易回滾')
  }), '測試交易回滾')
  assert.deepEqual(await savedPairs(event), [])
  assert.equal((await rpc(admin, 'admin', event)).state, 'open')

  let firstDrawn
  const first = new Promise(resolve => { firstDrawn = resolve })
  await Promise.all([
    as(admin, async connection => {
      await call(connection, 'draw', event)
      firstDrawn()
      await connection.query('select pg_sleep(0.15)')
    }),
    first.then(() => rpc(admin, 'draw', event)),
  ])
  const original = await savedPairs(event)
  assert.equal(original.length, 5)
  const times = () => owner.query('select drawn_at, sealed_at from santa_private.events where id = $1', [event])
  const before = (await times()).rows
  await Promise.all([rpc(admin, 'draw', event), rpc(admin, 'draw', event)])
  assert.deepEqual(await savedPairs(event), original)
  assert.deepEqual((await times()).rows, before)
})

test('登入與活動範圍、最小個人回傳、主辦人及直接資料存取限制', async () => {
  const { event, people } = await eventWith(3, { includeAdmin: true })
  const [host, member, third] = people
  await joinAndSubmit(event, people, ['ㄅㄉ', 'ㄆㄊ', 'ㄇㄋ'])
  await deny(rpc(unconfirmed, 'event', event), 'AUTH_REQUIRED')
  await deny(rpc(member, 'event', randomUUID()), 'EVENT_UNAVAILABLE')
  await deny(rpc(outsider, 'event', event), 'EVENT_UNAVAILABLE')
  await deny(rpc(outsider, 'result', event), 'RESULT_UNAVAILABLE')
  await assert.rejects(rpc(null, 'event', event), { code: '42501' })
  assert.equal((await rpc(member, 'event', event)).wish, 'ㄆㄊ')
  assert.equal((await rpc(third, 'event', event)).wish, 'ㄇㄋ')
  await deny(rpc(member, 'admin', event), 'EVENT_UNAVAILABLE')
  await deny(rpc(member, 'draw', event), 'EVENT_UNAVAILABLE')
  await deny(rpc(member, 'reveal', event), 'EVENT_UNAVAILABLE')
  await deny(rpc(host, 'reveal', event), 'REVEAL_LOCKED')
  const summary = await rpc(host, 'admin', event)
  for (const row of summary.roster) assert.deepEqual(Object.keys(row).sort(), ['email', 'id', 'name', 'submitted'])

  await rpc(host, 'draw', event)
  for (const person of [host, member, third]) {
    const result = await rpc(person, 'result', event)
    assert.deepEqual(Object.keys(result).sort(), ['bopomofo', 'budget', 'event_at', 'rules'])
    assert.deepEqual(result.budget, { min: 800, max: 800 })
    assert.deepEqual(await rpc(person, 'result', event), result)
    assert.notEqual(result.bopomofo, (await rpc(person, 'event', event)).wish)
    for (const table of ['wishes', 'assignments', 'invites']) {
      await assert.rejects(as(person, db => db.query('select * from santa_private.' + table)), { code: '42501' })
    }
    await assert.rejects(as(person, db => db.query('select public.santa_result($1, $2)', [event, third.id])), { code: '42883' })
  }
  // A deliberate test-only table grant still yields no rows because RLS has no allow policy.
  await owner.query('grant usage on schema santa_private to authenticated; grant select on santa_private.wishes to authenticated')
  try {
    assert.deepEqual((await as(member, db => db.query('select * from santa_private.wishes'))).rows, [])
  } finally {
    await owner.query('revoke usage on schema santa_private from authenticated; revoke select on santa_private.wishes from authenticated')
  }
})

test('揭曉前、精確邊界與之後的授權，交付及刪除生命週期', async () => {
  const { event, people, revealAt, deadline, eventAt } = await eventWith(3, { includeAdmin: true })
  await joinAndSubmit(event, people, ['ㄅ', 'ㄆ', 'ㄇ'])
  await rpc(admin, 'draw', event)
  const giver = (await rpc(admin, 'admin', event)).roster.find(person => person.email === admin.email)
  await deny(rpc(admin, 'reveal', event), 'REVEAL_LOCKED')
  await deny(rpc(admin, 'delivery', event, giver.id, true), 'REVEAL_LOCKED')
  await deny(rpc(admin, 'save_event', event, '改時間', eventAt, 800, '測試規則', deadline, past()), 'REVEAL_FROZEN')
  await deny(rpc(admin, 'close', event), 'EVENT_IN_PROGRESS')
  await deny(rpc(admin, 'delete', event), 'CLOSE_FIRST')
  await deny(rpc(people[1], 'reveal', event), 'EVENT_UNAVAILABLE')
  assert.equal((await rpc(admin, 'admin', event)).can_reveal, false)

  const boundary = await owner.query(`
    select santa_private.can_reveal(e, e.reveal_at - interval '1 microsecond') as before,
           santa_private.can_reveal(e, e.reveal_at) as exact,
           santa_private.can_reveal(e, e.reveal_at + interval '1 microsecond') as after
    from santa_private.events e where id = $1
  `, [event])
  assert.deepEqual(boundary.rows[0], { before: false, exact: true, after: true })
  // Advance the fixture's gate using the isolated database owner and its clock.
  await owner.query(`
    update santa_private.events set reveal_at = clock_timestamp(), event_at = clock_timestamp() where id = $1
  `, [event])
  assert.ok(revealAt > new Date())
  assert.equal((await rpc(admin, 'admin', event)).can_reveal, true)
  const rows = await rpc(admin, 'reveal', event)
  assert.equal(rows.length, 3)
  assert.deepEqual(Object.keys(rows[0]).sort(), ['bopomofo', 'delivered', 'giver', 'id', 'recipient'])
  await deny(rpc(people[1], 'reveal', event), 'EVENT_UNAVAILABLE')
  await deny(rpc(people[1], 'delivery', event, giver.id, true), 'EVENT_UNAVAILABLE')
  await rpc(admin, 'delivery', event, giver.id, true)
  assert.equal((await rpc(admin, 'reveal', event)).find(person => person.id === giver.id).delivered, true)

  await rpc(admin, 'close', event)
  await deny(rpc(people[1], 'result', event), 'RESULT_UNAVAILABLE')
  await deny(rpc(admin, 'reveal', event), 'REVEAL_LOCKED')
  assert.equal((await savedPairs(event)).length, 3)
  await rpc(admin, 'delete', event)
  for (const table of ['invites', 'wishes', 'assignments']) {
    assert.deepEqual((await owner.query('select * from santa_private.' + table + ' where event_id = $1', [event])).rows, [])
  }
})
