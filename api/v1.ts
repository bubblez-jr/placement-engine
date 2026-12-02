import { handle } from './_lib/hosted.bundle.js'

// Vercel function (Node.js runtime, London region: see vercel.json): the
// hosted-mode API. One operation per request, named in the query string
// (/api/v1?op=decide); the route table is server/routes.ts. With no hosted
// configuration (DATABASE_URL, SUPABASE_URL) every operation answers 503 and
// nothing is read or written, so the public demo is unaffected.

declare const process: { env: Record<string, string | undefined> }

export function GET(request: Request): Promise<Response> {
  return handle(request, process.env)
}

export function POST(request: Request): Promise<Response> {
  return handle(request, process.env)
}
