import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// `npm run build` → normal multi-file build for Vercel.
// `npm run build:demo` → one self-contained HTML file (dist-demo/index.html)
// for sharing a click-through demo without hosting.
//
// Hosted mode (real sign-in, the shared database) is switched on only by
// build-time configuration: VITE_BACKEND=hosted with VITE_SUPABASE_URL and
// VITE_SUPABASE_ANON_KEY. Without it the build is the demo, and the hosted
// code is not in the bundle at all (`__HOSTED__` is the constant false, so the
// dynamic import of src/hosted/ is removed). The single-file demo is never hosted.
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), 'VITE_'), ...process.env }
  const hosted = mode !== 'demo' && mode !== 'test' && env.VITE_BACKEND === 'hosted'
  if (env.VITE_BACKEND && env.VITE_BACKEND !== 'hosted' && env.VITE_BACKEND !== 'demo')
    throw new Error(`VITE_BACKEND must be "hosted" or unset, not "${env.VITE_BACKEND}".`)
  if (hosted) {
    const missing = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY'].filter(k => !(env[k] ?? '').trim())
    if (missing.length) throw new Error(`VITE_BACKEND=hosted needs ${missing.join(' and ')}. Refusing to build a hosted app that cannot sign anyone in.`)
    if (!/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(env.VITE_SUPABASE_URL!))
      throw new Error('VITE_SUPABASE_URL must be an https:// address.')
  }
  return {
    plugins: [react(), tailwindcss(), ...(mode === 'demo' ? [viteSingleFile()] : [])],
    define: { __HOSTED__: JSON.stringify(hosted) },
    build: mode === 'demo' ? { outDir: 'dist-demo', assetsInlineLimit: 100_000_000, chunkSizeWarningLimit: 10_000 } : { chunkSizeWarningLimit: 2_000 },
    test: { environment: 'node', include: ['tests/**/*.test.ts'], exclude: ['tests/db/**', 'node_modules/**'] },
  }
})
