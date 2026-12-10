import test from 'node:test'
import assert from 'node:assert/strict'
import { bopomofo, countdown, countWishSymbols, defaultBudget, formatBudget, googleCallback, normalizeWish, parseRoute, taipeiInput, taipeiToISO } from '../src/model.mjs'

test('Google PKCE 回程保留部署子路徑與邀請 hash，清除 OAuth 參數', () => {
  const hash = '#/event/f1a33fa4-47f2-43a0-9d27-970ea4b1d27d'
  const site = 'https://example.com/bopomofo-secret-santa/'
  assert.equal(googleCallback(new URL(site + hash), null), null)
  assert.deepEqual(googleCallback(new URL(site + '?code=test-code'), hash), {
    code: 'test-code', location: '/bopomofo-secret-santa/' + hash,
  })
  assert.deepEqual(googleCallback(new URL(site + '#error=access_denied'), hash), {
    code: null, location: '/bopomofo-secret-santa/' + hash,
  })
  assert.deepEqual(googleCallback(new URL(site + '?code=test-code'), '//other.example/'), {
    code: 'test-code', location: '/bopomofo-secret-santa/#/',
  })
})

test('預算區間與舊有固定金額的顯示', () => {
  assert.equal(formatBudget(defaultBudget), 'NT$ 500–1,000')
  assert.equal(formatBudget({ min: 800, max: 800 }), 'NT$ 800')
})

test('注音字首與全形、半形分隔空白', () => {
  assert.equal(normalizeWish(bopomofo), bopomofo)
  assert.equal(normalizeWish('  ㄒㄈ　 ㄌㄓ　'), 'ㄒㄈ ㄌㄓ')
  assert.equal(countWishSymbols('  ㄒㄈ　 ㄌㄓ　'), 4)
  assert.equal(normalizeWish('ㄅ'.repeat(80)), 'ㄅ'.repeat(80))
  assert.equal(normalizeWish(Array(80).fill('ㄅ').join('　')), Array(80).fill('ㄅ').join(' '))
  for (const invalid of ['', '　 ', 'ㄅㄨㄅˊ', '保溫杯', 'ㄅB', 'ㄅ\nㄨ', 'ㄅ\tㄨ', 'ㄅ'.repeat(81)]) {
    assert.equal(normalizeWish(invalid), null)
  }
})

test('日曆欄位固定使用台北時間並保存秒數', () => {
  const local = '2026-12-25T19:30:14'
  assert.equal(taipeiToISO(local), '2026-12-25T11:30:14.000Z')
  assert.equal(taipeiInput(taipeiToISO(local)), local)
  assert.deepEqual(countdown(90061900), [1, 1, 1, 2])
  assert.deepEqual(countdown(0), [0, 0, 0, 0])
})

test('GitHub Pages hash 路徑接受 UUID，拒絕無效或包含額外資料的連結', () => {
  const uuid = 'f33df5a1-4da5-480a-b40d-b0e13d25128a'
  assert.deepEqual(parseRoute('#/event/' + uuid), { page: 'event', id: uuid })
  assert.deepEqual(parseRoute('#/stage/' + uuid), { page: 'stage', id: uuid })
  assert.deepEqual(parseRoute('#/event/' + uuid + '?secret=abc'), { page: 'invalid' })
  assert.deepEqual(parseRoute('#/event/invalid'), { page: 'invalid' })
})
