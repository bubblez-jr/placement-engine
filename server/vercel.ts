import { handleApi, liveDeps } from './handler'

// The entry point bundled into api/_lib/hosted.bundle.js (npm run build:server)
// for the Vercel function api/v1.ts. Bundled because Node's ES modules need
// file extensions on imports and the shared engine code (src/) is written
// for the bundler; pg and jose stay as ordinary dependencies.
export function handle(request: Request, env: Record<string, string | undefined>): Promise<Response> {
  return handleApi(request, liveDeps(env))
}
