/**
 * Montajes comunes de los casos de E3b (`writeAuthorityPool`, plan §4.1): la primaria con un pool P, las transacciones
 * del llamante abiertas antes de la ráfaga, el «robo» de un pool entero, el observador de sentencias por knex y las
 * reservas derivadas (`<origen>~authz-write-authority~<n>`).
 *
 * Reglas que siguen todos los casos (corrección MEDIO-5 del coordinador): una reserva se CIERRA al terminar
 * (`db.manager.close(nombre)`), nunca se suelta (`release`): el registro de reservas es por `ConnectionManager` y el `db`
 * de la suite es uno solo; soltarla dejaría a los casos siguientes con un 500 «la reserva no está registrada».
 */
import db from '@adonisjs/lucid/services/db'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncAuthzCatalog } from '../../src/catalog/catalog.js'
import { cleanAuthzTables, cleanScopeOutbox, createAuthzSchema } from './schema.js'
import { cleanSqlScopeTree } from './sql_scope_tree.js'
import { openScratchDatabase, testEngine } from './app.js'

export const ENGINE = testEngine()
export const RESERVE_MARK = '~authz-write-authority~'
export const E3B_CATALOG = {
  permissions: [{ slug: 'docs:read' }, { slug: 'docs:write' }],
  roles: [{ slug: 'org-editor', scopeType: 'organization', permissions: ['docs:read'] }],
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Un caso que el `src/` de este commit todavía NO pasa (plan §4.1, «casos rojos»): se registra con `.fails()` y el
 * motivo. Con `E3B_SHOW_RED=1` el `.fails()` no se pone y el caso sale ROJO de verdad: así se sacan los logs del rojo.
 */
export function untilCured<T extends { fails(reason?: string): T }>(t: T, reason: string, when = true): T {
  if (!when || process.env.E3B_SHOW_RED === '1') return t
  return t.fails(reason)
}

export async function resetAuthority(): Promise<void> {
  await cleanAuthzTables()
  await syncAuthzCatalog(E3B_CATALOG as any)
  await cleanSqlScopeTree(db)
  await cleanScopeOutbox(db)
}

/* ── La primaria con un pool P ── */

let ORIGINAL_PRIMARY: any = null

/** `patch` de la primaria con `pool { min: 0, max }` (y `acquireConnectionTimeout` si se pide), conservando el resto. */
export function setPrimaryPool(max: number, acquireConnectionTimeout?: number): void {
  const name = db.primaryConnectionName
  const node: any = (db as any).manager.get(name)
  ORIGINAL_PRIMARY ??= node.config
  const config = { ...ORIGINAL_PRIMARY, pool: { ...(ORIGINAL_PRIMARY.pool ?? {}), min: 0, max } }
  if (acquireConnectionTimeout !== undefined) config.acquireConnectionTimeout = acquireConnectionTimeout
  ;(db as any).manager.patch(name, config)
  ;(db as any).manager.connect(name)
}

/** Vuelve a la config ORIGINAL de la primaria (el mismo objeto). */
export function restorePrimaryPool(): void {
  if (!ORIGINAL_PRIMARY) return
  const name = db.primaryConnectionName
  ;(db as any).manager.patch(name, ORIGINAL_PRIMARY)
  ;(db as any).manager.connect(name)
  ORIGINAL_PRIMARY = null
}

export function primaryKnex(): any {
  const name = db.primaryConnectionName
  ;(db as any).manager.connect(name)
  return (db as any).manager.get(name).connection.client
}

export function primaryTarn(): any {
  return primaryKnex().client.pool
}

/** Espera a que el pool de la primaria quede sin conexiones en uso ni esperas (como mucho `limitMs`). */
export async function drained(limitMs = 10_000): Promise<number> {
  const start = performance.now()
  while (performance.now() - start < limitMs) {
    const pool = primaryTarn()
    if (pool.numUsed() === 0 && pool.numPendingAcquires() === 0) return performance.now() - start
    await sleep(20)
  }
  return -1
}

/* ── Las reservas ── */

export function reserveNames(): string[] {
  return ([...(db as any).manager.connections.keys()] as string[]).filter((k) => k.includes(RESERVE_MARK))
}

/** Cierra (sin soltar) todas las reservas derivadas: estado conocido para el caso siguiente. */
export async function closeReserves(): Promise<void> {
  for (const name of reserveNames()) await (db as any).manager.close(name)
}

export function knexOf(name: string): any {
  return (db as any).manager.get(name)?.connection?.client
}

/**
 * **Una primaria PROPIA** (plan §4.1; técnica de `withReplica`): registra `config` con un nombre único, la hace primaria
 * (`db.primaryConnectionName`) y ejecuta `fn`. Al salir vuelve la primaria de la suite, cierra Y SUELTA esa conexión y sus
 * reservas (son suyas: nombre único, nadie más las usa). Así un caso puede hacer `patch`, `release` + `add` o cambiar de
 * origen sin tocar la conexión de la suite.
 */
export async function withOwnPrimary<T>(config: Record<string, unknown>, fn: (origin: string) => Promise<T>, prefix = 'e3b_own'): Promise<T> {
  const manager = (db as any).manager
  const original = db.primaryConnectionName
  const origin = `${prefix}_${randomBytes(4).toString('hex')}`
  manager.add(origin, config)
  db.primaryConnectionName = origin
  try {
    return await fn(origin)
  } finally {
    db.primaryConnectionName = original
    for (const name of [...manager.connections.keys()] as string[]) {
      if (name === origin || name.startsWith(`${origin}${RESERVE_MARK}`)) await manager.close(name, true)
    }
  }
}

/** Una COPIA (objeto nuevo) de la config de la conexión primaria de la suite. */
export function suitePrimaryConfig(): Record<string, unknown> {
  const config = (db as any).manager.get(db.primaryConnectionName).config
  return { ...config, ...(config.pool ? { pool: { ...config.pool } } : {}) }
}

/**
 * **La primaria de FICHERO** (plan, «Para el coordinador» 4): una primaria propia SQLite en un fichero `mkdtemp`. Sirve
 * en los cuatro motores, también en `:memory:` (la pata de la guardia). Borra el directorio al salir.
 */
export async function withFilePrimary<T>(
  fn: (origin: string, filename: string) => Promise<T>,
  extra: Record<string, unknown> = {}
): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'authz-e3b-primary-'))
  const filename = path.join(dir, 'primary.sqlite')
  try {
    return await withOwnPrimary(
      { client: 'better-sqlite3', connection: { filename }, useNullAsDefault: true, pool: { min: 0, max: 2 }, ...extra },
      (origin) => fn(origin, filename),
      'e3b_file'
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * OTRA base del motor de la suite con el esquema del paquete y la fila del freeze CONGELADA por un operador (o libre con
 * `frozen: false`). Devuelve la base y la config de su conexión; `drop()` la destruye.
 */
export async function frozenScratch(frozen = true): Promise<{ db: any; config: Record<string, unknown>; drop(): Promise<void> }> {
  const scratch = await openScratchDatabase()
  await createAuthzSchema(scratch.db)
  if (frozen) {
    await scratch.db
      .from('authz_catalog_version')
      .where('id', 2)
      .update({ freeze_reason: 'otra base congelada (E3b)', freeze_holder: 'operator:1:e3b0', freeze_until_ms: null })
  }
  return { db: scratch.db, config: scratch.connection, drop: () => scratch.drop() }
}

/** Espía `console.warn` mientras corre `fn`; devuelve los avisos. */
export async function capturingWarnings<T>(fn: () => Promise<T> | T): Promise<{ value: T; warnings: string[] }> {
  const warnings: string[] = []
  const previous = console.warn
  console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '))
  try {
    return { value: await fn(), warnings }
  } finally {
    console.warn = previous
  }
}

/* ── El «robo» de un pool entero ── */

/** Toma con `pool.acquire()` de tarn TODAS las conexiones libres del pool; devuelve cómo soltarlas. */
export async function stealPool(tarn: any): Promise<() => void> {
  const free = Number(tarn.max) - Number(tarn.numUsed()) - Number(tarn.numPendingAcquires())
  const taken = await Promise.all(Array.from({ length: Math.max(0, free) }, () => tarn.acquire().promise))
  let released = false
  return () => {
    if (released) return
    released = true
    for (const resource of taken) tarn.release(resource)
  }
}

/**
 * **Una compuerta en el pool** (C4): las adquisiciones de `tarn` a partir de la `pass`-ésima esperan a `open()` ANTES de
 * pedir la conexión (no la retienen mientras esperan). Sirve para dejar EN VUELO una carga del carril general después
 * de que haya leído la versión (`pass = 1`) o entera (`pass = 0`), sin depender de tiempos.
 */
export function gatePool(tarn: any, pass = 0): { readonly waiting: number; open(): void } {
  const original = tarn.acquire
  let seen = 0
  let waiting = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  tarn.acquire = function (...args: unknown[]) {
    if (seen++ < pass) return original.apply(tarn, args)
    waiting++
    return { promise: gate.then(() => original.apply(tarn, args).promise), abort() {} }
  }
  return {
    get waiting() {
      return waiting
    },
    open() {
      tarn.acquire = original
      release()
    },
  }
}

/** `promise` dentro de `ms`: su valor y lo que tardó, o `{ hung: true }` (la promesa sigue viva). */
export async function within<T>(promise: Promise<T>, ms: number): Promise<{ value?: T; error?: any; hung: boolean; ms: number }> {
  const started = performance.now()
  const settled = promise.then(
    (value) => ({ value, hung: false }),
    (error) => ({ error, hung: false })
  )
  const result = await Promise.race([settled, sleep(ms).then(() => ({ hung: true }))])
  return { ...result, ms: performance.now() - started }
}

/** Marca si una promesa ya se resolvió (sin cambiarla). */
export function track<T>(promise: Promise<T>): { promise: Promise<T>; readonly settled: boolean } {
  let settled = false
  const wrapped = promise.finally(() => {
    settled = true
  })
  wrapped.catch(() => undefined)
  return {
    promise: wrapped,
    get settled() {
      return settled
    },
  }
}

/* ── El observador de sentencias, por knex (y por conexión con nombre) ── */

export interface ObservedStatement {
  /** Nombre de la conexión de Lucid de la que salió (`primary`, `primary~authz-write-authority~0`, …). */
  connection: string
  /** ¿Fue por una transacción de knex? */
  trx: boolean
  sql: string
}

/**
 * Escucha el evento `query` de TODOS los knex de las conexiones conectadas, y de las que se conecten mientras dura (vía
 * `db:connection:connect` del emisor de Lucid: una reserva que se deriva a mitad también se ve).
 */
export function observeStatements(): { statements: ObservedStatement[]; on(connection: string): ObservedStatement[]; stop(): void } {
  const statements: ObservedStatement[] = []
  const stops: Array<() => void> = []
  const attached = new Set<any>()
  const attach = (name: string, client: any) => {
    if (!client || attached.has(client)) return
    attached.add(client)
    const onQuery = (q: any) => statements.push({ connection: name, trx: Boolean(q.__knexTxId), sql: String(q.sql).replace(/\s+/g, ' ').trim() })
    client.on('query', onQuery)
    stops.push(() => client.removeListener('query', onQuery))
  }
  for (const [name, node] of (db as any).manager.connections as Map<string, any>) {
    attach(name, node?.connection?.client)
    if (node?.connection?.readClient !== node?.connection?.client) attach(`${name}:read`, node?.connection?.readClient)
  }
  const emitter: any = (db as any).manager.emitter ?? (db as any).emitter
  const onConnect = (connection: any) => {
    attach(connection.name, connection.client)
    if (connection.readClient !== connection.client) attach(`${connection.name}:read`, connection.readClient)
  }
  const off = emitter?.on?.('db:connection:connect', onConnect)
  stops.push(() => (typeof off === 'function' ? off() : emitter?.off?.('db:connection:connect', onConnect)))
  return {
    statements,
    on: (connection: string) => statements.filter((s) => s.connection === connection),
    stop: () => {
      for (const stop of stops) stop()
    },
  }
}

/* ── La ráfaga ── */

export interface Outcome {
  ok: boolean
  ms: number
  code?: string
  status?: number
  operation?: string
  message?: string
}

export function describe(error: any): Outcome {
  return {
    ok: false,
    ms: 0,
    code: error?.code,
    status: error?.status,
    operation: error?.operation,
    message: String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 200),
  }
}

/**
 * **Ráfaga PG/MySQL** (plan §4.1): `n` transacciones abiertas, cada una con un `select 1` hecho (ya tiene su conexión),
 * ANTES de que ninguna escritura llame al motor; luego `Promise.all` de las `n` escrituras con `{ transaction }`. Cada
 * una confirma si entró y deshace si no. Si alguna no termina en `observeMs`, se sueltan las transacciones que queden.
 */
export async function burstAll(n: number, run: (trx: any, i: number) => Promise<unknown>, observeMs = 8_000): Promise<Outcome[]> {
  const trxs: any[] = await Promise.all(Array.from({ length: n }, () => db.transaction()))
  await Promise.all(trxs.map((t) => t.rawQuery('select 1')))
  const started = performance.now()
  const outcomes: Array<Outcome | null> = new Array(n).fill(null)
  const running = trxs.map((trx, i) =>
    run(trx, i).then(
      async () => {
        outcomes[i] = { ok: true, ms: performance.now() - started }
        await trx.commit()
      },
      async (error) => {
        outcomes[i] = { ...describe(error), ms: performance.now() - started }
        await trx.rollback().catch(() => undefined)
      }
    )
  )
  const all = Promise.all(running)
  const hung = await Promise.race([all.then(() => false), sleep(observeMs).then(() => true)])
  if (hung) {
    await Promise.all(trxs.map((t) => (t.isCompleted ? undefined : t.rollback().catch(() => undefined))))
    await Promise.race([all, sleep(70_000)])
  }
  return outcomes.map((o) => o ?? { ok: false, ms: observeMs, code: 'HUNG' })
}

/**
 * **Ráfaga sqlite-file** (plan §4.1; el motor serializa a los escritores): `n` transacciones abiertas que retienen su
 * conexión SIN leer, y las `n` escrituras EN SERIE, cada una confirmando antes de la siguiente.
 */
export async function burstSerial(n: number, run: (trx: any, i: number) => Promise<unknown>): Promise<Outcome[]> {
  const trxs: any[] = await Promise.all(Array.from({ length: n }, () => db.transaction()))
  const outcomes: Outcome[] = []
  try {
    for (let i = 0; i < n; i++) {
      const started = performance.now()
      try {
        await run(trxs[i], i)
        outcomes.push({ ok: true, ms: performance.now() - started })
        await trxs[i].commit()
      } catch (error) {
        outcomes.push({ ...describe(error), ms: performance.now() - started })
        await trxs[i].rollback().catch(() => undefined)
      }
    }
  } finally {
    await Promise.all(trxs.map((t) => (t.isCompleted ? undefined : t.rollback().catch(() => undefined))))
  }
  return outcomes
}

/** Una lectura AJENA (por el pool general) con su tiempo. */
export async function foreignReadMs(): Promise<number> {
  const started = performance.now()
  await db.from('authz_catalog_version').where('id', 1).select('version')
  return performance.now() - started
}
