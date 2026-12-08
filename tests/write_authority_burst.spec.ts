/**
 * **E3b · ráfagas con `writeAuthorityPool` encendida** (plan de E3b §4.3: CA-1 a CA-6, CA-14, CA-22).
 *
 * Hoy (2.5.2), N escrituras con `{ transaction }` a la vez y `pool.max = N` fallan TODAS con 503
 * `E_AUTHZ_BACKEND_TIMEOUT` (`freeze.read`) a `freezeTimeoutMs` en PostgreSQL y MySQL: la autoridad (la barrera del
 * freeze y el catálogo) pide una conexión del mismo pool que retienen las transacciones (medido en la fase 2 de E3b).
 * Con la opción encendida, la autoridad de las escrituras va por una reserva derivada de la primaria y las N entran.
 *
 * Montaje (plan §4.1): la primaria con `pool { min: 0, max: N }` ANTES de construir el manager; el árbol leído por la
 * transacción del llamante (receta D-9: `alsScopeResolver`) en PG/MySQL y en memoria en sqlite-file (allí una lectura
 * por la trx fija la foto y la escritura da `BUSY_SNAPSHOT`). En `:memory:` (pool 1) no hay ráfaga: encender la opción
 * es 500 (CA-15), y estos casos se saltan.
 *
 * Los casos que el `src/` de un commit aún no pasa llevan `.fails()` con el commit que los cura (`untilCured`); con
 * `E3B_SHOW_RED=1` salen rojos de verdad (los logs del rojo están en las notas de la implementación).
 */
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { v7 as uuidv7 } from 'uuid'
import { AsyncLocalStorage } from 'node:async_hooks'
import { AuthorizationManager } from '../src/manager.js'
import { DatabaseAuthorizationDriver } from '../src/drivers/database_driver.js'
import { DatabaseRelationsDriver } from '../src/drivers/database_relations_driver.js'
import { RelationsManager } from '../src/relations/manager.js'
import { contractDenyRelationsConfig } from '../src/testing/relations_contract.js'
import { sqlScopeOutbox } from '../src/scope_outbox.js'
import { hierarchicalScopeResolver } from '../src/hierarchical_resolver.js'
import { memoryScopeTree, resolveChainFrom } from '../src/testing/main.js'
import { APP_SCOPE } from '../src/types.js'
import type { ScopeRef } from '../src/types.js'
import { alsScopeResolver, sqlScopeTree } from './helpers/sql_scope_tree.js'
import { OpenFgaAuthorizationDriver } from '../src/drivers/openfga_driver.js'
import { writeAuthorityPoolFrom, writeLaneConnection } from '../src/shared/write_authority_pool.js'
import { CatalogCache, WRITE_VIEW } from '../src/catalog/catalog_cache.js'
import { OPENFGA_OPT_IN } from './helpers/openfga_opt_in.js'
import { TEST_MODEL_ID, generatedModel } from './helpers/fga_model.js'
import { FgaMemoryStore, installMemoryClient } from './helpers/fga_memory_client.js'
import {
  ENGINE,
  burstAll,
  burstSerial,
  capturingWarnings,
  closeReserves,
  drained,
  foreignReadMs,
  gatePool,
  knexOf,
  observeStatements,
  primaryTarn,
  reserveNames,
  resetAuthority,
  restorePrimaryPool,
  setPrimaryPool,
  sleep,
  stealPool,
  suitePrimaryConfig,
  track,
  untilCured,
  within,
} from './helpers/write_authority.js'

const SERVER = ENGINE === 'pg' || ENGINE === 'mysql'
const POOL = { max: 2 }
const FREEZE_MS = 1000

type Tree = 'als' | 'mem' | 'db'
type Op = 'grant' | 'relate' | 'attached'

const als = new AsyncLocalStorage<any>()

/** El resolutor del árbol: por la trx (D-9), en memoria, o por `db` (CA-4: lo que el consumidor NO debe hacer). */
async function treeFor(kind: Tree, org: ScopeRef) {
  if (kind === 'mem') {
    const tree = memoryScopeTree()
    await tree.attach(org, APP_SCOPE)
    return resolveChainFrom(tree)
  }
  await sqlScopeTree(db).attach(org, APP_SCOPE) // fila confirmada, visible por cualquier conexión
  if (kind === 'als') return alsScopeResolver(db, als)
  return hierarchicalScopeResolver({
    nodeOf: async (scope) => {
      const row: any = await db.from('demo_scopes').where('uuid', scope.uuid!).where('type', scope.type).first()
      return row ? { self: { type: row.type, uuid: String(row.uuid) }, parent: null } : undefined
    },
  })
}

interface Rig {
  warm(): Promise<void>
  run(trx: any): Promise<unknown>
}

async function rig(op: Op, tree: Tree, options: { catalog?: 'every' | 'always'; pool?: unknown } = {}): Promise<Rig> {
  const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
  const pool = options.pool === undefined ? { writeAuthorityPool: POOL } : options.pool === null ? {} : { writeAuthorityPool: options.pool }
  if (op === 'relate') {
    const config = contractDenyRelationsConfig()
    const driver = new DatabaseRelationsDriver(config, { transactionalWrites: true } as any)
    const manager = new RelationsManager(driver, config, { driverName: 'database', freezeTimeoutMs: FREEZE_MS, ...pool } as any)
    const partition: ScopeRef = { type: 'unit', uuid: uuidv7() }
    return {
      warm: async () => {},
      run: (trx) => manager.relate({ type: 'user', uuid: uuidv7() } as any, 'viewer', { type: 'document', id: uuidv7() } as any, partition, { transaction: trx } as any),
    }
  }
  const resolver = await treeFor(tree, org)
  const driver = new DatabaseAuthorizationDriver({
    resolveChain: resolver,
    ...(options.catalog === 'every' ? { catalogRevalidate: { everyMs: 60_000 } } : {}),
  } as any)
  const manager = new AuthorizationManager({
    default: 'database',
    drivers: { database: () => driver },
    holderTypes: { users: 'user' },
    scopes: { resolveChain: resolver, ...(op === 'attached' ? { outbox: sqlScopeOutbox() } : {}) },
    warnOnOptInSecurity: false,
    freezeTimeoutMs: FREEZE_MS,
    ...pool,
  } as any)
  if (op === 'grant') {
    return {
      // Precarga el memo (fuera de cualquier trx, con el pool libre).
      warm: async () => {
        await manager.grant({ type: 'users', uuid: uuidv7() }, 'org-editor', org)
      },
      run: (trx) => als.run(trx, () => manager.grant({ type: 'users', uuid: uuidv7() }, 'org-editor', org, { transaction: trx } as any)),
    }
  }
  return {
    warm: async () => {},
    run: (trx) => als.run(trx, () => manager.scopes.attached({ type: 'unit', uuid: uuidv7() }, org, { transaction: trx } as any)),
  }
}

function summary(outcomes: Array<{ ok: boolean; code?: string; operation?: string; ms: number }>): string {
  return JSON.stringify(outcomes.map((o) => (o.ok ? `ok@${Math.round(o.ms)}` : `${o.code}/${o.operation ?? ''}@${Math.round(o.ms)}`)))
}

/** Una ráfaga PG/MySQL con `pool.max = n`: las n entran, ninguna 5xx, y luego una lectura ajena responde en < 1 s. */
async function assertBurstEnters(assert: any, op: Op, n: number, tree: Tree, catalog?: 'every' | 'always') {
  await resetAuthority()
  setPrimaryPool(n, catalog === 'always' ? 3000 : undefined)
  const r = await rig(op, tree, { catalog })
  await r.warm()
  await drained()
  const outcomes = await burstAll(n, (trx) => r.run(trx))
  assert.isTrue(
    outcomes.every((o) => o.ok),
    `${op} · N = pool.max = ${n} · árbol ${tree}${catalog ? ` · catálogo ${catalog}` : ''}: las ${n} tienen que entrar: ${summary(outcomes)}`
  )
  assert.isBelow(await foreignReadMs(), 1000, 'tras confirmar las N, una lectura ajena responde en menos de 1 s')
}

/** Una ráfaga sqlite-file: N trx que retienen su conexión sin leer, N escrituras en serie; ninguna es un freeze.read vencido. */
async function assertSerialEnters(assert: any, op: Op, n: number) {
  await resetAuthority()
  setPrimaryPool(n)
  const r = await rig(op, 'mem', { catalog: 'every' })
  await r.warm()
  await drained()
  const outcomes = await burstSerial(n, (trx) => r.run(trx))
  assert.isTrue(outcomes.every((o) => o.ok), `${op} · sqlite-file · N = pool.max = ${n}, en serie: ${summary(outcomes)}`)
}

test.group(`E3b · ráfagas con writeAuthorityPool (${ENGINE})`, (group) => {
  group.each.setup(async () => {
    await resetAuthority()
    return async () => {
      restorePrimaryPool()
      await closeReserves()
      await resetAuthority()
    }
  })

  /* ── CA-1 · grant ── */
  test('CA-1(a) · grant {transaction}: N = pool.max ∈ {2, 4, 5} a la vez, catálogo caliente con { everyMs } (solo la barrera fuera de la trx), árbol por la trx: entran las N', async ({ assert }) => {
    for (const n of [2, 4, 5]) await assertBurstEnters(assert, 'grant', n, 'als', 'every')
  }).skip(!SERVER, 'PG/MySQL: Promise.all (sqlite-file serializa: CA-1s)').timeout(90_000)
  test("CA-1(b) · grant {transaction}: N = pool.max ∈ {2, 4, 5} a la vez, catálogo 'always' (barrera y versión fuera de la trx), árbol por la trx: entran las N", async ({ assert }) => {
    for (const n of [2, 4, 5]) await assertBurstEnters(assert, 'grant', n, 'als', 'always')
  }).skip(!SERVER, 'PG/MySQL: Promise.all (sqlite-file serializa: CA-1s)').timeout(90_000)
  test('CA-1s · grant {transaction} en sqlite-file: N = pool.max ∈ {2, 5} trx retienen su conexión sin leer; las N escrituras EN SERIE entran (ninguna freeze.read vencida)', async ({ assert }) => {
    for (const n of [2, 5]) await assertSerialEnters(assert, 'grant', n)
  }).skip(ENGINE !== 'sqlite-file', 'solo sqlite-file').timeout(60_000)

  /* ── CA-2 · relate ── */
  test('CA-2 · relate {transaction}: N = pool.max ∈ {2, 4, 5} a la vez: entran las N', async ({ assert }) => {
    for (const n of [2, 4, 5]) await assertBurstEnters(assert, 'relate', n, 'mem')
  }).skip(!SERVER, 'PG/MySQL: Promise.all (sqlite-file serializa: CA-2s)').timeout(90_000)
  test('CA-2s · relate {transaction} en sqlite-file: N = pool.max ∈ {2, 5}, en serie: entran las N', async ({ assert }) => {
    for (const n of [2, 5]) await assertSerialEnters(assert, 'relate', n)
  }).skip(ENGINE !== 'sqlite-file', 'solo sqlite-file').timeout(60_000)

  /* ── CA-3 · scopes.attached ── */
  test('CA-3 · scopes.attached {transaction} (encolado en la outbox SQL): N = pool.max ∈ {2, 4, 5} a la vez, árbol por la trx: entran las N', async ({ assert }) => {
    for (const n of [2, 4, 5]) await assertBurstEnters(assert, 'attached', n, 'als')
  }).skip(!SERVER, 'PG/MySQL: Promise.all (sqlite-file serializa: CA-3s)').timeout(90_000)
  test('CA-3s · scopes.attached {transaction} en sqlite-file: N = pool.max ∈ {2, 5}, en serie: entran las N', async ({ assert }) => {
    for (const n of [2, 5]) await assertSerialEnters(assert, 'attached', n)
  }).skip(ENGINE !== 'sqlite-file', 'solo sqlite-file').timeout(60_000)

  /* ── CA-4 · caracterización: el árbol leído por `db` ── */
  test('CA-4 · caracterización (deber D-9): con la opción encendida pero el árbol leído por db, la ráfaga de CA-1(a) sigue roja, y con E_AUTHZ_RESOLVER_FAILED (no con la barrera)', async ({ assert }) => {
    for (const n of [2, 4]) {
      await resetAuthority()
      setPrimaryPool(n, 1500)
      const r = await rig('grant', 'db', { catalog: 'every' })
      await r.warm()
      await drained()
      const outcomes = await burstAll(n, (trx) => r.run(trx))
      const failed = outcomes.filter((o) => !o.ok)
      assert.isAtLeast(failed.length, 1, `N = ${n}: el árbol por db sigue pidiendo el pool general (la ráfaga no entra entera): ${summary(outcomes)}`)
      assert.isTrue(
        failed.every((o) => o.code === 'E_AUTHZ_RESOLVER_FAILED'),
        `N = ${n}: el fallo es del árbol del consumidor (E_AUTHZ_RESOLVER_FAILED), no de la autoridad: ${summary(outcomes)}`
      )
      // Las que entran lo hacen DESPUÉS de que un fallo deshiciera su trx y soltara una conexión (con N = 4, visto en PG).
      const firstFailure = Math.min(...failed.map((o) => o.ms))
      assert.isTrue(outcomes.every((o) => !o.ok || o.ms >= firstFailure), `N = ${n}: ninguna entra antes del primer fallo: ${summary(outcomes)}`)
    }
  }).skip(!SERVER, 'PG/MySQL').timeout(90_000)

  /* ── CA-5 · el freeze sigue mandando con la reserva encendida ── */
  test('CA-5 · una trx abierta ANTES del freeze, que ya leyó, recibe 503 E_AUTHZ_FROZEN al escribir con { transaction } con la opción encendida (también con la reserva caliente: una escritura previa ya la usó)', async ({ assert }) => {
    const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
    const tree = memoryScopeTree()
    await tree.attach(org, APP_SCOPE)
    const config = (extra: Record<string, unknown> = {}) =>
      ({
        default: 'database',
        drivers: { database: () => new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) }) },
        holderTypes: { users: 'user' },
        scopes: { resolveChain: resolveChainFrom(tree) },
        warnOnOptInSecurity: false,
        writeAuthorityPool: POOL,
        ...extra,
      }) as any
    const writer = new AuthorizationManager(config())
    const operator = new AuthorizationManager(config())
    const relations = (() => {
      const rc = contractDenyRelationsConfig()
      return new RelationsManager(new DatabaseRelationsDriver(rc, { transactionalWrites: true } as any), rc, { driverName: 'database', writeAuthorityPool: POOL } as any)
    })()
    const partition: ScopeRef = { type: 'unit', uuid: uuidv7() }
    // Reserva CALIENTE: una escritura previa ya la usó (con una conexión que leyó la fila ANTES del freeze).
    await writer.grant({ type: 'users', uuid: uuidv7() }, 'org-editor', org)
    await relations.relate({ type: 'user', uuid: uuidv7() } as any, 'viewer', { type: 'document', id: uuidv7() } as any, partition)
    const options = SERVER ? { isolationLevel: 'repeatable read' as const } : undefined
    // `db.transaction(options)` pierde las opciones (Lucid las pasa como callback): se piden al QueryClient.
    const trx: any = await db.connection().transaction(undefined as any, options)
    let token: any = null
    try {
      await trx.from('authz_catalog_version').where('id', 2).first()
      token = await operator.freeze('cutover E3b', { leaseMs: null, kind: 'operator' })
      const seen: any = await trx.from('authz_catalog_version').where('id', 2).first()
      if (SERVER) assert.isNull(seen.freeze_reason, `${ENGINE}: la foto de la trx no ve el freeze (es el mecanismo del bypass)`)
      for (const [label, write] of [
        ['grant', () => writer.grant({ type: 'users', uuid: uuidv7() }, 'org-editor', org, { transaction: trx } as any)],
        ['relate', () => relations.relate({ type: 'user', uuid: uuidv7() } as any, 'viewer', { type: 'document', id: uuidv7() } as any, partition, { transaction: trx } as any)],
      ] as const) {
        let caught: any = null
        try {
          await write()
        } catch (error) {
          caught = error
        }
        assert.equal(caught?.code, 'E_AUTHZ_FROZEN', `${label}: con la opción encendida el freeze manda: ${caught?.message}`)
        assert.equal(caught?.status, 503)
      }
    } finally {
      await trx.rollback().catch(() => undefined)
      if (token) await operator.unfreeze(token)
    }
  })
    .skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')
    .timeout(30_000)

  /* ── CA-6 · la renovación del lease va por la reserva ── */
  test('CA-6 · lease de 600 ms con el pool general agotado 1,5 s: la renovación va por la reserva (UPDATE en su knex), el freeze no se pierde y la escritura siguiente es 503 E_AUTHZ_FROZEN', async ({ assert }) => {
    setPrimaryPool(2)
    const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
    const tree = memoryScopeTree()
    await tree.attach(org, APP_SCOPE)
    const make = () =>
      new AuthorizationManager({
        default: 'database',
        drivers: { database: () => new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) }) },
        holderTypes: { users: 'user' },
        scopes: { resolveChain: resolveChainFrom(tree) },
        warnOnOptInSecurity: false,
        writeAuthorityPool: POOL,
      } as any)
    const holder = make()
    const other = make()
    const token = await holder.freeze('lease corto E3b', { leaseMs: 600 })
    const seen = observeStatements()
    const release = await stealPool(primaryTarn())
    try {
      await sleep(1500)
    } finally {
      release()
    }
    seen.stop()
    try {
      const renewals = seen.statements.filter((s) => s.connection.includes('~authz-write-authority~') && /^update/i.test(s.sql))
      assert.isAtLeast(renewals.length, 1, `la renovación tiene que ir por la reserva: ${JSON.stringify(reserveNames())}`)
      const status = await holder.freezeStatus()
      assert.isNotNull(status, 'el freeze sigue vivo (no caducó con el pool general agotado)')
      assert.equal(status!.fence, token.fence)
      let caught: any = null
      try {
        await other.grant({ type: 'users', uuid: uuidv7() }, 'org-editor', org)
      } catch (error) {
        caught = error
      }
      assert.equal(caught?.code, 'E_AUTHZ_FROZEN', `la escritura siguiente: ${caught?.message}`)
    } finally {
      await holder.unfreeze(token).catch(() => undefined)
    }
  })
    .skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')
    .timeout(30_000)

  /* ── CA-20(a) · plazos: la reserva retenida entera ── */
  test('CA-20(a) · la reserva retenida entera, freezeTimeoutMs 1000 y acquireTimeoutMs por defecto (800): la escritura es 503 E_AUTHZ_BACKEND_TIMEOUT freeze.read entre 750 y 1200 ms, y la cola de la reserva vuelve a 0 en menos de acquireTimeoutMs + 200 ms', async ({ assert }) => {
    const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
    const tree = memoryScopeTree()
    await tree.attach(org, APP_SCOPE)
    const manager = new AuthorizationManager({
      default: 'database',
      drivers: { database: () => new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) }) },
      holderTypes: { users: 'user' },
      scopes: { resolveChain: resolveChainFrom(tree) },
      warnOnOptInSecurity: false,
      freezeTimeoutMs: FREEZE_MS,
      writeAuthorityPool: POOL,
    } as any)
    const lane = writeAuthorityPoolFrom(POOL, FREEZE_MS)!
    assert.equal(lane.acquireTimeoutMs, 800)
    const name = writeLaneConnection(lane)!
    ;(db as any).manager.connect(name)
    const tarn = knexOf(name).client.pool
    const release = await stealPool(tarn)
    let error: any = null
    let elapsed = 0
    try {
      const started = performance.now()
      try {
        await manager.grant({ type: 'users', uuid: uuidv7() }, 'org-editor', org)
      } catch (e) {
        error = e
      }
      elapsed = performance.now() - started
      assert.equal(error?.code, 'E_AUTHZ_BACKEND_TIMEOUT', String(error?.message))
      assert.include(String(error?.message), '(freeze.read)')
      assert.isAtLeast(elapsed, 750)
      assert.isAtMost(elapsed, 1200)
      const deadline = performance.now() + 800 + 200
      while (tarn.numPendingAcquires() > 0 && performance.now() < deadline) await sleep(20)
      assert.equal(tarn.numPendingAcquires(), 0, 'ninguna espera huérfana en la cola de la reserva')
    } finally {
      release()
    }
  })
    .skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')
    .timeout(20_000)

  /* ── CA-16 · D-7 en las dos direcciones (C4) ── */
  /** Una carga del carril de escritura EN VUELO (la reserva con la compuerta cerrada) sobre el memo `cache`. */
  async function laneLoadInFlight(cache: CatalogCache) {
    const l = writeAuthorityPoolFrom(POOL, FREEZE_MS)!
    const name = writeLaneConnection(l)!
    ;(db as any).manager.connect(name)
    const gate = gatePool(knexOf(name).client.pool)
    const pending = track(cache[WRITE_VIEW](l))
    const until = performance.now() + 5000
    while (gate.waiting < 1 && performance.now() < until) await sleep(5)
    return { gate, pending, name }
  }

  test('CA-16(a) · con una carga del carril de escritura en vuelo, las LECTURAS (authorize, authorizeMany, hasRole, listScopes, listRoles, listSubjects, listDenies, effectivePermissions, una vista de forRequest) hacen CERO sentencias en la reserva y no esperan', async ({ assert }) => {
    const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
    const tree = memoryScopeTree()
    await tree.attach(org, APP_SCOPE)
    const cache = new CatalogCache()
    const manager = new AuthorizationManager({
      default: 'database',
      drivers: { database: () => new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree), catalog: cache }) },
      holderTypes: { users: 'user' },
      scopes: { resolveChain: resolveChainFrom(tree) },
      warnOnOptInSecurity: false,
      freezeTimeoutMs: FREEZE_MS,
      writeAuthorityPool: POOL,
    } as any)
    const alice = { type: 'users', uuid: uuidv7() }
    await new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) }).grant(alice, 'org-editor', org)
    const { gate, pending, name } = await laneLoadInFlight(cache)
    try {
      assert.equal(gate.waiting, 1, 'montaje: la carga del carril de escritura espera su conexión')
      const seen = observeStatements()
      const reads: Array<[string, () => Promise<unknown>]> = [
        ['authorize', () => manager.authorize(alice, 'docs:read', org)],
        ['authorizeMany', () => manager.authorizeMany(alice, 'docs:read', [org, APP_SCOPE])],
        ['hasRole', () => manager.hasRole(alice, 'org-editor', org)],
        ['listScopes', () => manager.listScopes(alice, 'docs:read')],
        ['listRoles', () => manager.listRoles(alice, org)],
        ['listSubjects', () => manager.listSubjects('org-editor', org)],
        ['listDenies', () => manager.listDenies(alice, org)],
        ['effectivePermissions', () => manager.effectivePermissions(alice, org)],
        ['forRequest().authorize', () => (manager.forRequest() as any).authorize(alice, 'docs:read', org)],
      ]
      const slow: string[] = []
      for (const [label, run] of reads) {
        const answer = await within(run(), 2000)
        if (answer.hung) slow.push(`${label}: no respondió en 2 s`)
        else if (answer.error) slow.push(`${label}: ${answer.error?.code} ${answer.error?.message}`)
      }
      seen.stop()
      assert.deepEqual(slow, [], 'las lecturas no esperan a la reserva')
      assert.deepEqual(seen.on(name), [], 'ni una sentencia de una lectura en la reserva')
      assert.isFalse(pending.settled, 'la carga del carril de escritura seguía en vuelo')
    } finally {
      gate.open()
      await pending.promise.catch(() => undefined)
    }
  })
    .skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')
    .timeout(30_000)

  test('CA-16(b) · C2.6: con una carga del carril de escritura RETENIDA (la reserva bloqueada) y el pool general libre, un authorize en frío termina en < 500 ms con su propia carga general', async ({ assert }) => {
    const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
    const tree = memoryScopeTree()
    await tree.attach(org, APP_SCOPE)
    const cache = new CatalogCache()
    const driver = new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree), catalog: cache })
    const { gate, pending } = await laneLoadInFlight(cache)
    try {
      assert.equal(gate.waiting, 1, 'montaje: la carga del carril de escritura espera su conexión')
      const answer = await within(driver.authorize({ type: 'users', uuid: uuidv7() }, 'docs:read', org), 2000)
      assert.isFalse(answer.hung, 'authorize se sumó a la promesa de la reserva')
      assert.isUndefined(answer.error, `${answer.error?.code} ${answer.error?.message}`)
      assert.isBelow(answer.ms, 500)
      assert.isFalse(pending.settled, 'la carga del carril de escritura seguía en vuelo')
    } finally {
      gate.open()
      await pending.promise.catch(() => undefined)
    }
  })
    .skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')
    .timeout(30_000)

  /* ── CA-20(b, c) · plazos del carril del catálogo (C4) ── */
  test("CA-20(b) · la reserva retenida entera: [WRITE_VIEW] con 'always' es 503 catalog.version en como mucho timeoutMs + 200 ms (no a los 60 s)", async ({ assert }) => {
    const l = writeAuthorityPoolFrom(POOL, FREEZE_MS)!
    const name = writeLaneConnection(l)!
    ;(db as any).manager.connect(name)
    const release = await stealPool(knexOf(name).client.pool)
    try {
      const cache = new CatalogCache({ timeoutMs: 1000 })
      const answer = await within(cache[WRITE_VIEW](l), 5000)
      assert.isFalse(answer.hung)
      assert.equal(answer.error?.code, 'E_AUTHZ_BACKEND_TIMEOUT', `${answer.error?.code} ${answer.error?.message}`)
      assert.include(String(answer.error?.message), '(catalog.version)')
      assert.isAtMost(answer.ms, 1200)
    } finally {
      release()
    }
  })
    .skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')
    .timeout(20_000)

  test('CA-20(c) · la reserva se libera a 0,5× del plazo y la sentencia queda bloqueada por un candado: la lectura del carril del catálogo es 503 en como mucho timeoutMs + 200 ms, no a 1,5× (withDeadline por sentencia, espera incluida)', async ({ assert }) => {
    const aux = `e3b_lock_${uuidv7().slice(-8)}`
    ;(db as any).manager.add(aux, suitePrimaryConfig())
    const locker: any = await db.connection(aux).transaction()
    const l = writeAuthorityPoolFrom(POOL, FREEZE_MS)!
    const name = writeLaneConnection(l)!
    ;(db as any).manager.connect(name)
    const release = await stealPool(knexOf(name).client.pool)
    try {
      if (ENGINE === 'pg') await locker.rawQuery('LOCK TABLE authz_catalog_version IN ACCESS EXCLUSIVE MODE')
      else await locker.rawQuery('LOCK TABLES authz_catalog_version WRITE')
      const cache = new CatalogCache({ timeoutMs: 1000 })
      setTimeout(release, 500)
      const answer = await within(cache[WRITE_VIEW](l), 5000)
      assert.isFalse(answer.hung)
      assert.equal(answer.error?.code, 'E_AUTHZ_BACKEND_TIMEOUT', `${answer.error?.code} ${answer.error?.message}`)
      assert.isAtMost(answer.ms, 1200, 'el plazo cuenta desde la llamada (espera de la reserva incluida), no desde la conexión')
    } finally {
      release()
      if (ENGINE === 'mysql') await locker.rawQuery('UNLOCK TABLES').catch(() => undefined)
      await locker.rollback().catch(() => undefined)
      await sleep(600)
      await (db as any).manager.close(aux, true)
    }
  })
    .skip(!SERVER, 'PG/MySQL: candado de tabla')
    .timeout(20_000)

  /* ── CA-22 · openfga con la opción encendida: la barrera por la reserva ── */
  test('CA-22 (barrera) · manager de roles con el driver openfga (cliente en memoria) y la opción encendida, sin hook onWrite: la barrera de un revoke sale por la reserva y ninguna sentencia de catálogo sale por ella', async ({ assert }) => {
    const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
    const tree = memoryScopeTree()
    await tree.attach(org, APP_SCOPE)
    const holders = { users: 'user' }
    const driver: any = new OpenFgaAuthorizationDriver({
      ...OPENFGA_OPT_IN,
      apiUrl: 'http://127.0.0.1:1',
      storeId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      modelId: TEST_MODEL_ID,
      holderTypes: holders,
      resolveChain: resolveChainFrom(tree),
      acceptScopeDriftRisk: true,
      logger: { warn: () => {} },
    } as any)
    installMemoryClient(driver, new FgaMemoryStore({ model: generatedModel(holders, ['docs:read', 'docs:write']) }).client('e3b'))
    const manager = new AuthorizationManager({
      default: 'openfga',
      drivers: { openfga: () => driver },
      holderTypes: holders,
      scopes: { resolveChain: resolveChainFrom(tree) },
      warnOnOptInSecurity: false,
      writeAuthorityPool: POOL,
    } as any)
    const seen = observeStatements()
    await manager.revoke({ type: 'users', uuid: uuidv7() }, 'org-editor', org).catch(() => undefined)
    seen.stop()
    const reserve = (s: { connection: string }) => s.connection.includes('~authz-write-authority~')
    const barrier = seen.statements.filter((s) => /^select/i.test(s.sql) && /freeze_reason/.test(s.sql))
    assert.isAtLeast(barrier.length, 1, 'hubo barrera')
    assert.isTrue(barrier.every(reserve), `la barrera, por la reserva: ${JSON.stringify(barrier)}`)
    const catalogOnReserve = seen.statements.filter((s) => reserve(s) && !/freeze_reason/.test(s.sql))
    assert.deepEqual(catalogOnReserve, [], 'ninguna sentencia de catálogo de openfga por la reserva')
  }).skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')

  test('CA-22 (aviso, C5) · manager de roles con el driver openfga (no declara la capacidad) y la opción encendida: UN aviso por manager raíz que nombra el driver y la opción', async ({ assert }) => {
    const tree = memoryScopeTree()
    const holders = { users: 'user' }
    const driver: any = new OpenFgaAuthorizationDriver({
      ...OPENFGA_OPT_IN,
      apiUrl: 'http://127.0.0.1:9',
      storeId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      modelId: TEST_MODEL_ID,
      holderTypes: holders,
      resolveChain: resolveChainFrom(tree),
      acceptScopeDriftRisk: true,
      logger: { warn: () => {} },
    } as any)
    installMemoryClient(driver, new FgaMemoryStore({ model: generatedModel(holders, ['docs:read', 'docs:write']) }).client('e3b-aviso'))
    const manager = new AuthorizationManager({
      default: 'openfga',
      drivers: { openfga: () => driver },
      holderTypes: holders,
      scopes: { resolveChain: resolveChainFrom(tree), acceptScopeDriftRisk: true },
      writeAuthorityPool: POOL,
    } as any)
    const { warnings } = await capturingWarnings(async () => {
      await manager.driver()
      await manager.driver()
      await manager.forRequest().capabilities()
    })
    const lane = warnings.filter((w) => w.includes('writeAuthorityPool'))
    assert.lengthOf(lane, 1, JSON.stringify(warnings))
    assert.include(lane[0], "'openfga'")
  })

  /* ── CA-14 · la reserva no retiene y pide: batería con max: 1 y el pool general agotado ── */
  async function battery(assert: any, kind: 'roles' | 'rest') {
    const P = 2
    setPrimaryPool(P, 3000)
    const tree = memoryScopeTree()
    const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
    const orgB: ScopeRef = { type: 'organization', uuid: uuidv7() }
    const unit: ScopeRef = { type: 'unit', uuid: uuidv7() }
    await tree.attach(org, APP_SCOPE)
    await tree.attach(orgB, APP_SCOPE)
    await tree.attach(unit, org)
    const events: unknown[] = []
    const roles = () =>
      new AuthorizationManager({
        default: 'database',
        // Catálogo 'always' y en FRÍO: un driver nuevo por operación.
        drivers: { database: () => new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) }) },
        holderTypes: { users: 'user' },
        scopes: { resolveChain: resolveChainFrom(tree), outbox: sqlScopeOutbox() },
        hooks: { onWrite: (event: unknown) => void events.push(event) },
        requireWithin: true,
        warnOnOptInSecurity: false,
        freezeTimeoutMs: FREEZE_MS,
        writeAuthorityPool: { max: 1 },
      } as any)
    const rc = contractDenyRelationsConfig()
    const relations = () =>
      new RelationsManager(new DatabaseRelationsDriver(rc, { transactionalWrites: true } as any), rc, {
        driverName: 'database',
        freezeTimeoutMs: FREEZE_MS,
        writeAuthorityPool: { max: 1 },
      } as any)
    const within = { within: APP_SCOPE }
    const granted = { type: 'users', uuid: uuidv7() }
    const denied = { type: 'users', uuid: uuidv7() }
    const partition: ScopeRef = { type: 'unit', uuid: uuidv7() }
    const related = { s: { type: 'user', uuid: uuidv7() } as any, o: { type: 'document', id: uuidv7() } as any }
    const relDenied = { s: { type: 'user', uuid: uuidv7() } as any, o: { type: 'document', id: uuidv7() } as any }
    // Montaje con el pool libre: lo que revoke/removeDeny/unrelate van a quitar.
    await new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) }).grant(granted, 'org-editor', org)
    await new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) }).deny(denied, 'docs:read', org)
    await relations().relate(related.s, 'viewer', related.o, partition)
    await relations().deny(relDenied.s, 'viewer', relDenied.o, partition)
    await drained()
    const operations: Array<[string, (trx: any) => Promise<unknown>]> =
      kind === 'roles'
        ? [
            ['grant', (trx) => roles().grant({ type: 'users', uuid: uuidv7() }, 'org-editor', org, { transaction: trx, ...within } as any)],
            ['revoke', (trx) => roles().revoke(granted, 'org-editor', org, { transaction: trx, ...within } as any)],
            ['deny', (trx) => roles().deny({ type: 'users', uuid: uuidv7() }, 'docs:read', org, { transaction: trx, ...within } as any)],
            ['removeDeny', (trx) => roles().removeDeny(denied, 'docs:read', org, { transaction: trx, ...within } as any)],
          ]
        : [
            ['relate', (trx) => relations().relate({ type: 'user', uuid: uuidv7() } as any, 'viewer', { type: 'document', id: uuidv7() } as any, partition, { transaction: trx } as any)],
            ['unrelate', (trx) => relations().unrelate(related.s, 'viewer', related.o, partition, { transaction: trx } as any)],
            ['relations.deny', (trx) => relations().deny({ type: 'user', uuid: uuidv7() } as any, 'viewer', { type: 'document', id: uuidv7() } as any, partition, { transaction: trx } as any)],
            ['relations.removeDeny', (trx) => relations().removeDeny(relDenied.s, 'viewer', relDenied.o, partition, { transaction: trx } as any)],
            ['scopes.attached', (trx) => roles().scopes.attached({ type: 'unit', uuid: uuidv7() }, org, { transaction: trx, ...within } as any)],
            ['scopes.moved', (trx) => roles().scopes.moved(unit, orgB, { transaction: trx, ...within } as any)],
            ['scopes.detached', (trx) => roles().scopes.detached(unit, { transaction: trx, ...within } as any)],
          ]
    const failures: string[] = []
    for (const [label, run] of operations) {
      // El pool general AGOTADO por transacciones del llamante (sqlite-file: sin leer).
      const trxs: any[] = await Promise.all(Array.from({ length: P }, () => db.transaction()))
      if (SERVER) await Promise.all(trxs.map((t) => t.rawQuery('select 1')))
      const started = performance.now()
      try {
        await run(trxs[0])
        const ms = performance.now() - started
        if (ms >= 2000) failures.push(`${label}: ${Math.round(ms)} ms`)
      } catch (error: any) {
        failures.push(`${label}: ${error?.code} ${error?.operation ?? ''} @${Math.round(performance.now() - started)} ms`)
      } finally {
        await Promise.all(trxs.map((t) => t.rollback().catch(() => undefined)))
        await drained()
      }
    }
    assert.deepEqual(failures, [], 'cada operación con { transaction } se cumple en menos de 2 s con la reserva max: 1 y el pool general agotado')
  }

  test("CA-14 · roles (grant, revoke, deny, removeDeny) con { transaction }, reserva max: 1, pool general agotado, catálogo 'always' en frío, hook onWrite y requireWithin: cada una se cumple en < 2 s", async ({ assert }) => {
    await battery(assert, 'roles')
  })
    .skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')
    .timeout(60_000)
  test('CA-14 · relaciones (relate, unrelate, deny, removeDeny) y scopes.* (attached, moved, detached) con { transaction }, reserva max: 1, pool general agotado, hook onWrite y requireWithin: cada una se cumple en < 2 s', async ({ assert }) => {
    await battery(assert, 'rest')
  })
    .skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')
    .timeout(60_000)
})
