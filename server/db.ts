import pg from 'pg'

// Every query the API makes runs inside asCaller(): one transaction, as the
// least-privileged application role, with the caller's verified claims set
// for the transaction only. Row-level security reads those claims, so a query
// that forgets to filter by council still sees only the caller's council.

export type Db = pg.Pool
export type Tx = pg.PoolClient

export class MisconfiguredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MisconfiguredError'
  }
}

const checked = new WeakSet<pg.PoolClient>()

/**
 * Refuse a connection that could see past row-level security: a superuser or
 * a role that bypasses it. The API must connect as `placement_api`.
 */
async function checkConnection(client: pg.PoolClient): Promise<void> {
  if (checked.has(client)) return
  const r = await client.query<{ who: string; strong: boolean; inherits: boolean }>(
    `select session_user as who, (r.rolsuper or r.rolbypassrls) as strong, r.rolinherit as inherits from pg_roles r where r.rolname = session_user`,
  )
  const row = r.rows[0]
  if (!row || row.strong)
    throw new MisconfiguredError('The API database connection must not be a superuser or bypass row-level security: connect as placement_api.')
  if (row.inherits)
    throw new MisconfiguredError('The API database role must be NOINHERIT, so it holds no privileges outside a transaction: connect as placement_api.')
  checked.add(client)
}

export function createDb(connectionString: string, max = 3): Db {
  const pool = new pg.Pool({ connectionString, max, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 8_000, application_name: 'placement-api' })
  // An idle connection closed by the database or the pooler is not an error for any request: the pool replaces it.
  pool.on('error', () => undefined)
  return pool
}

export interface CallerTx {
  /** Verified token claims, exactly as the database's policies will read them */
  claims: Record<string, unknown>
  write: boolean
}

export async function asCaller<T>(db: Db, caller: CallerTx, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await db.connect()
  let open = false
  try {
    await checkConnection(client)
    await client.query(caller.write ? 'begin isolation level read committed' : 'begin isolation level repeatable read read only')
    open = true
    await client.query('set local role placement_app')
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(caller.claims)])
    const out = await fn(client)
    await client.query('commit')
    open = false
    return out
  } catch (e) {
    if (open) await client.query('rollback').catch(() => undefined)
    throw e
  } finally {
    client.release()
  }
}

/** The daily anchor: as placement_anchor, which may only run the anchor function. */
export async function asAnchor(db: Db): Promise<number> {
  const client = await db.connect()
  try {
    await checkConnection(client)
    await client.query('begin')
    await client.query('set local role placement_anchor')
    const r = await client.query<{ n: number }>('select placement.anchor_heads() as n')
    await client.query('commit')
    return r.rows[0].n
  } catch (e) {
    await client.query('rollback').catch(() => undefined)
    throw e
  } finally {
    client.release()
  }
}
