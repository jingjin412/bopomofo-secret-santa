import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const key = loadEnv(mode, process.cwd(), 'VITE_').VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
  if (key && !key.startsWith('sb_publishable_')) {
    let role
    try {
      role = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role
    } catch {
      // Legacy public keys are JWTs with the anon role.
    }
    if (role !== 'anon') throw Error('VITE_SUPABASE_PUBLISHABLE_KEY 只能使用公開的 publishable key 或 legacy anon key。')
  }
  return {
    base: './',
    esbuild: { jsx: 'automatic' },
    server: { host: '127.0.0.1' },
    preview: { host: '127.0.0.1' },
  }
})
