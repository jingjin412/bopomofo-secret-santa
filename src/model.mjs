export const bopomofo = 'ㄅㄆㄇㄈㄉㄊㄋㄌㄍㄎㄏㄐㄑㄒㄓㄔㄕㄖㄗㄘㄙㄧㄨㄩㄚㄛㄜㄝㄞㄟㄠㄡㄢㄣㄤㄥㄦ'
export const zone = 'Asia/Taipei'
export const defaultBudget = { min: 500, max: 1000 }
export const defaultWishLimit = 6
export const maxWishSymbols = 80
export const maxWishInputLength = 240
export const defaultRules = [
  '抽籤後，請依照抽中的注音線索和活動預算準備一份禮物。',
  '交換當天由大家在現場選禮物。熱門禮物可能先被其他人選走，所以你最後帶走的禮物可能和自己的願望不同。',
].join('\n\n')

/** @param {{ min: number, max: number }} budget */
export function formatBudget({ min, max }) {
  const lower = min.toLocaleString('zh-TW')
  return 'NT$ ' + (min === max ? lower : lower + '–' + max.toLocaleString('zh-TW'))
}

/** @param {string} value */
export function countWishSymbols(value) {
  return value.match(/[ㄅ-ㄩ]/gu)?.length ?? 0
}

/** @param {string} value */
export function normalizeWish(value) {
  if (value.length > maxWishInputLength || !/^[ㄅ-ㄩ 　]+$/u.test(value) || countWishSymbols(value) > maxWishSymbols) return null
  return value.replace(/[ 　]+/gu, ' ').trim() || null
}

/** @param {string} iso */
export function taipeiInput(iso) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(new Date(iso)).replace(' ', 'T')
}

/** @param {string} value */
export function taipeiToISO(value) {
  return new Date(value + '+08:00').toISOString()
}

/** @param {string} iso */
export function formatDate(iso) {
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: zone, dateStyle: 'long', timeStyle: 'short', hourCycle: 'h23',
  }).format(new Date(iso))
}

/** @param {number} ms */
export function countdown(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return [Math.floor(seconds / 86400), Math.floor(seconds / 3600) % 24,
    Math.floor(seconds / 60) % 60, seconds % 60]
}

/** @param {string} hash */
export function parseRoute(hash) {
  if (!hash || hash === '#' || hash === '#/') return { page: 'home' }
  if (hash === '#/admin/new') return { page: 'new' }
  const match = /^#\/(event|admin|stage)\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(hash)
  return match ? { page: match[1].toLowerCase(), id: match[2].toLowerCase() } : { page: 'invalid' }
}

/**
 * @param {URL} url
 * @param {string | null} savedHash
 */
export function googleCallback(url, savedHash) {
  const code = url.searchParams.get('code')
  const fragment = new URLSearchParams(url.hash.slice(1))
  const failed = ['error', 'error_code', 'error_description'].some(key =>
    url.searchParams.has(key) || fragment.has(key)) || fragment.has('access_token')
  if (!url.searchParams.has('code') && !failed) return null
  const hash = savedHash && parseRoute(savedHash).page !== 'invalid' ? savedHash : '#/'
  return { code: failed ? null : code, location: url.pathname + hash }
}
