import { spawnSync } from 'node:child_process'

const status = spawnSync(process.env.SUPABASE_CLI || 'supabase', ['status', '-o', 'env'], { encoding: 'utf8' })
if (status.status !== 0) throw Error('請先在此目錄啟動本機 Supabase（supabase start）。')

const values = Object.fromEntries(
  Array.from(status.stdout.matchAll(/^([A-Z_]+)="([^"\r\n]*)"$/gm), ([, key, value]) => [key, value]),
)
const mail = values.MAILPIT_URL || values.INBUCKET_URL
for (const address of [values.API_URL, values.DB_URL, mail]) {
  if (!address || !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(address).hostname)) {
    throw Error('整合測試僅支援本機 API、PostgreSQL 與郵件收件匣。')
  }
}
const key = values.PUBLISHABLE_KEY || values.ANON_KEY
if (!key) throw Error('本機 Supabase 未提供公開 API 金鑰。')

const run = spawnSync(process.execPath, ['./node_modules/@playwright/test/cli.js', 'test', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: {
    ...process.env, VITE_SUPABASE_URL: values.API_URL, VITE_SUPABASE_PUBLISHABLE_KEY: key, VITE_DEV_EMAIL_LOGIN: 'true',
    TEST_DATABASE_URL: values.DB_URL, TEST_MAIL_URL: mail,
  },
})
process.exitCode = run.status ?? 1
