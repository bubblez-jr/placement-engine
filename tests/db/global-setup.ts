import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import pg from 'pg'
import type { TestProject } from 'vitest/node'

// Creates one fresh database for the run: the Supabase stand-in (test only),
// then the real migrations, applied twice to show they can be re-run as a set,
// as a non-superuser owner (Supabase's `postgres` role is not a superuser).

export const MIGRATIONS_DIR = resolve('supabase/migrations')

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter(f => f.endsWith('.sql'))
    .sort()
    .map(f => join(MIGRATIONS_DIR, f))
}

function withDb(url: string, db: string, user?: string, password?: string): string {
  const u = new URL(url)
  u.pathname = `/${db}`
  if (user) {
    u.username = user
    u.password = password ?? ''
  }
  return u.toString()
}

export default async function setup(project: TestProject) {
  const admin = process.env.TEST_DATABASE_URL
  if (!admin) throw new Error('TEST_DATABASE_URL is not set: run the database suite with `npm run test:db`.')
  const dbName = `placement_test_${process.pid}`
  const root = new pg.Client({ connectionString: admin })
  await root.connect()
  await root.query(`drop database if exists ${dbName}`)
  await root.query(`do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'placement_owner') then create role placement_owner login createrole password 'owner-test'; end if;
    end $$`)
  await root.query(`create database ${dbName} owner placement_owner`)
  await root.end()

  const superUrl = withDb(admin, dbName)
  const ownerUrl = withDb(admin, dbName, 'placement_owner', 'owner-test')
  const s = new pg.Client({ connectionString: superUrl })
  await s.connect()
  await s.query(readFileSync(resolve('tests/db/supabase-compat.sql'), 'utf8'))
  await s.end()

  const o = new pg.Client({ connectionString: ownerUrl })
  await o.connect()
  for (let pass = 0; pass < 2; pass++) for (const f of migrationFiles()) await o.query(readFileSync(f, 'utf8'))
  await o.query(`alter role placement_api login password 'api-test'`)
  await o.end()

  project.provide('dbSuperUrl', superUrl)
  project.provide('dbOwnerUrl', ownerUrl)
  project.provide('dbApiUrl', withDb(admin, dbName, 'placement_api', 'api-test'))
  project.provide('dbName', dbName)

  return async () => {
    if (process.env.KEEP_TEST_DB) return
    const r = new pg.Client({ connectionString: admin })
    await r.connect()
    await r.query(`drop database if exists ${dbName} with (force)`)
    await r.end()
  }
}

declare module 'vitest' {
  export interface ProvidedContext {
    dbSuperUrl: string
    dbOwnerUrl: string
    dbApiUrl: string
    dbName: string
  }
}
