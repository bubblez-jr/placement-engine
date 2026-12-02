// Load a TypeScript module from this repository in a plain Node script, by
// bundling it with esbuild into a temporary file (dependencies stay external).
import { build } from 'esbuild'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function importTs(entry) {
  const r = await build({
    entryPoints: [resolve(entry)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    packages: 'external',
    write: false,
    logLevel: 'warning',
  })
  // Written inside the repository so its node_modules resolve; removed straight after loading.
  const dir = mkdtempSync(join(resolve('node_modules'), '.load-ts-'))
  const file = join(dir, 'module.mjs')
  writeFileSync(file, r.outputFiles[0].text)
  try {
    return await import(pathToFileURL(file).href)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
