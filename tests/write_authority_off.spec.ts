/**
 * **E3b · CA-17 · «apagada = hoy»: la FOTO de las sentencias** (condición 10 del juez, T-M1 del tester).
 *
 * La foto se sacó con `src/` en `3564e4c` (2.5.2), ANTES de tocar el código de E3b (`E3B_OFF_PHOTO_WRITE=1`, una vez por
 * motor; el log está en las notas de la implementación). Sin esa variable el caso COMPARA: con `writeAuthorityPool`
 * apagada, cada operación tiene que hacer las MISMAS sentencias, por la MISMA conexión (`trx` = la transacción del
 * llamante, `fuera` = el pool del motor) y en el MISMO orden; ningún knex más habla; y `db.manager.connections` no gana
 * ni pierde ninguna conexión (no se deriva nada).
 *
 * Por operación, en las dos variantes cuando la operación admite `{ transaction }`:
 *  - roles: `grant`, `revoke`, `deny`, `removeDeny`;
 *  - relaciones: `relate`, `unrelate`, `deny`, `removeDeny`;
 *  - árbol: `scopes.attached`, `scopes.moved`, `scopes.detached` (encolados en la outbox SQL);
 *  - freeze: `freeze`, `unfreeze`, `freezeStatus`;
 *  - lectura: `authorize`.
 *
 * `fuera` no lleva el número de conexión del pool: con `pool.min = 2` la conexión que da tarn a cada sentencia en serie
 * no es determinista y la foto se movería sola (desviación del plan, declarada en el informe). Lo que la foto fija es el
 * número de knex distintos que hablaron (uno: el de la primaria).
 *
 * En `:memory:` (pool 1) la variante con `{ transaction }` es el 503 de la barrera a `freezeTimeoutMs` (aquí 300 ms):
 * también es «hoy» y también se fija.
 */
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { v7 as uuidv7 } from 'uuid'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { AuthorizationManager } from '../src/manager.js'
import { DatabaseAuthorizationDriver } from '../src/drivers/database_driver.js'
import { DatabaseRelationsDriver } from '../src/drivers/database_relations_driver.js'
import { RelationsManager } from '../src/relations/manager.js'
import { contractDenyRelationsConfig } from '../src/testing/relations_contract.js'
import { syncAuthzCatalog } from '../src/catalog/catalog.js'
import { sqlScopeOutbox } from '../src/scope_outbox.js'
import { memoryScopeTree, resolveChainFrom } from '../src/testing/main.js'
import { APP_SCOPE } from '../src/types.js'
import type { ScopeRef } from '../src/types.js'
import { cleanAuthzTables, cleanScopeOutbox } from './helpers/schema.js'
import { testEngine } from './helpers/app.js'

const ENGINE = testEngine()
const ROOT = new URL('../', import.meta.url).pathname
const FIXTURE = `${ROOT}tests/fixtures/write_authority_off/${ENGINE}.json`
const WRITE = process.env.E3B_OFF_PHOTO_WRITE === '1'
const FREEZE_TIMEOUT_MS = 300
const CATALOG = {
  permissions: [{ slug: 'docs:read' }],
  roles: [{ slug: 'org-editor', scopeType: 'organization', permissions: ['docs:read'] }],
}

interface Statement {
  conn: 'trx' | 'fuera'
  knex: string
  sql: string
}
interface Photo {
  op: string
  outcome: string
  statements: Statement[]
  knexes: number
  connectionsAdded: string[]
  connectionsRemoved: string[]
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

function normalize(sql: unknown): string {
  return String(sql).replace(UUID, '<uuid>').replace(/\s+/g, ' ').trim()
}

/** Todos los knex de TODAS las conexiones conectadas del `db` global (escritura y lectura), con su etiqueta. */
function knexes(): Array<{ tag: string; client: any }> {
  const out: Array<{ tag: string; client: any }> = []
  for (const [name, node] of (db as any).manager.connections as Map<string, any>) {
    const connection = node?.connection
    if (!connection?.client) continue
    out.push({ tag: `${name}:w`, client: connection.client })
    if (connection.readClient && connection.readClient !== connection.client) out.push({ tag: `${name}:r`, client: connection.readClient })
  }
  return out
}

function tarn(): any {
  return (db as any).manager.get(db.primaryConnectionName).connection.client.client.pool
}

async function drained(limitMs = 10_000): Promise<void> {
  const pool = tarn()
  const start = performance.now()
  while (performance.now() - start < limitMs) {
    if (pool.numUsed() === 0 && pool.numPendingAcquires() === 0) return
    await new Promise((r) => setTimeout(r, 20))
  }
}

/** Corre `fn` capturando sus sentencias por knex; `trx` (si la hay) se abre ANTES y se deshace DESPUÉS de la captura. */
async function photo(op: string, fn: (trx: any | undefined) => Promise<unknown>, withTrx: boolean): Promise<Photo> {
  await drained()
  let trx: any
  if (withTrx) {
    trx = await db.transaction()
    // En `:memory:` (pool 1) la trx ya tiene la única conexión; en el resto, la toma aquí.
    await trx.rawQuery('select 1')
  }
  const before = [...(db as any).manager.connections.keys()] as string[]
  const statements: Statement[] = []
  const talked = new Set<string>()
  const listeners = knexes().map(({ tag, client }) => {
    const onQuery = (q: any) => {
      talked.add(tag)
      statements.push({ conn: q.__knexTxId ? 'trx' : 'fuera', knex: tag, sql: normalize(q.sql) })
    }
    client.on('query', onQuery)
    return () => client.removeListener('query', onQuery)
  })
  let outcome = 'ok'
  try {
    await fn(trx)
  } catch (error: any) {
    outcome = `${error?.code ?? error?.name ?? 'error'}`
  }
  for (const stop of listeners) stop()
  const after = [...(db as any).manager.connections.keys()] as string[]
  if (trx && !trx.isCompleted) await trx.rollback().catch(() => undefined)
  await drained()
  return {
    op,
    outcome,
    statements,
    knexes: talked.size,
    connectionsAdded: after.filter((k) => !before.includes(k)),
    connectionsRemoved: before.filter((k) => !after.includes(k)),
  }
}

function rolesManager(extra: Record<string, unknown> = {}) {
  const tree = memoryScopeTree()
  const resolver = resolveChainFrom(tree)
  const driver = new DatabaseAuthorizationDriver({ resolveChain: resolver })
  const manager = new AuthorizationManager({
    default: 'database',
    drivers: { database: () => driver },
    holderTypes: { users: 'user' },
    scopes: { resolveChain: resolver, ...extra },
    warnOnOptInSecurity: false,
    freezeTimeoutMs: FREEZE_TIMEOUT_MS,
  } as any)
  return { tree, manager, driver }
}

function relationsManager() {
  const config = contractDenyRelationsConfig()
  const driver = new DatabaseRelationsDriver(config, { transactionalWrites: true } as any)
  return new RelationsManager(driver, config, { driverName: 'database', freezeTimeoutMs: FREEZE_TIMEOUT_MS } as any)
}

async function reset() {
  await cleanAuthzTables()
  await cleanScopeOutbox(db)
  await syncAuthzCatalog(CATALOG as any)
}

/** La secuencia completa de la foto, en un orden fijo. */
async function takePhotos(): Promise<Photo[]> {
  const photos: Photo[] = []
  const user = () => ({ type: 'users', uuid: uuidv7() })
  for (const withTrx of [false, true]) {
    const tag = withTrx ? 'trx' : 'fuera'
    const opts = (trx: any) => (trx ? { transaction: trx } : undefined)

    // ── roles ──
    await reset()
    {
      const { tree, manager } = rolesManager()
      const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      photos.push(await photo(`roles.grant/${tag}`, (trx) => manager.grant(user(), 'org-editor', org, opts(trx) as any), withTrx))
    }
    await reset()
    {
      const { tree, manager } = rolesManager()
      const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      const subject = user()
      await new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) }).grant(subject, 'org-editor', org)
      photos.push(await photo(`roles.revoke/${tag}`, (trx) => manager.revoke(subject, 'org-editor', org, opts(trx) as any), withTrx))
    }
    await reset()
    {
      const { tree, manager } = rolesManager()
      const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      photos.push(await photo(`roles.deny/${tag}`, (trx) => manager.deny(user(), 'docs:read', org, opts(trx) as any), withTrx))
    }
    await reset()
    {
      const { tree, manager } = rolesManager()
      const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      const subject = user()
      await new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) }).deny(subject, 'docs:read', org)
      photos.push(await photo(`roles.removeDeny/${tag}`, (trx) => manager.removeDeny(subject, 'docs:read', org, opts(trx) as any), withTrx))
    }

    // ── relaciones ──
    const partition: ScopeRef = { type: 'unit', uuid: uuidv7() }
    const subject = () => ({ type: 'user', uuid: uuidv7() }) as any
    const doc = () => ({ type: 'document', id: uuidv7() }) as any
    await reset()
    {
      const manager = relationsManager()
      photos.push(await photo(`relations.relate/${tag}`, (trx) => manager.relate(subject(), 'viewer', doc(), partition, opts(trx) as any), withTrx))
    }
    await reset()
    {
      const s = subject()
      const o = doc()
      await relationsManager().relate(s, 'viewer', o, partition)
      const manager = relationsManager()
      photos.push(await photo(`relations.unrelate/${tag}`, (trx) => manager.unrelate(s, 'viewer', o, partition, opts(trx) as any), withTrx))
    }
    await reset()
    {
      const manager = relationsManager()
      photos.push(await photo(`relations.deny/${tag}`, (trx) => manager.deny(subject(), 'viewer', doc(), partition, opts(trx) as any), withTrx))
    }
    await reset()
    {
      const s = subject()
      const o = doc()
      await relationsManager().deny(s, 'viewer', o, partition)
      const manager = relationsManager()
      photos.push(await photo(`relations.removeDeny/${tag}`, (trx) => manager.removeDeny(s, 'viewer', o, partition, opts(trx) as any), withTrx))
    }

    // ── árbol (encolado en la outbox SQL) ──
    const outbox = () => sqlScopeOutbox(withTrx ? {} : { requireTransaction: false })
    await reset()
    {
      const { tree, manager } = rolesManager({ outbox: outbox() })
      const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      const unit: ScopeRef = { type: 'unit', uuid: uuidv7() }
      photos.push(await photo(`scopes.attached/${tag}`, (trx) => manager.scopes.attached(unit, org, opts(trx) as any), withTrx))
    }
    await reset()
    {
      const { tree, manager } = rolesManager({ outbox: outbox() })
      const orgA: ScopeRef = { type: 'organization', uuid: uuidv7() }
      const orgB: ScopeRef = { type: 'organization', uuid: uuidv7() }
      await tree.attach(orgA, APP_SCOPE)
      await tree.attach(orgB, APP_SCOPE)
      const unit: ScopeRef = { type: 'unit', uuid: uuidv7() }
      await tree.attach(unit, orgA)
      photos.push(await photo(`scopes.moved/${tag}`, (trx) => manager.scopes.moved(unit, orgB, opts(trx) as any), withTrx))
    }
    await reset()
    {
      const { tree, manager } = rolesManager({ outbox: outbox() })
      const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      const unit: ScopeRef = { type: 'unit', uuid: uuidv7() }
      await tree.attach(unit, org)
      photos.push(await photo(`scopes.detached/${tag}`, (trx) => manager.scopes.detached(unit, opts(trx) as any), withTrx))
    }
  }

  // ── freeze y lectura (no admiten `{ transaction }`) ──
  await reset()
  {
    const { manager } = rolesManager()
    let token: any
    photos.push(
      await photo('freeze.freeze', async () => {
        token = await manager.freeze('foto e3b', { leaseMs: 60_000 })
      }, false)
    )
    photos.push(await photo('freeze.freezeStatus', () => manager.freezeStatus(), false))
    photos.push(await photo('freeze.unfreeze', () => manager.unfreeze(token), false))
  }
  await reset()
  {
    const { tree, manager } = rolesManager()
    const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
    await tree.attach(org, APP_SCOPE)
    photos.push(await photo('read.authorize', () => manager.authorize(user(), 'docs:read', org), false))
  }
  await reset()
  return photos
}

test.group(`E3b · CA-17 · apagada = hoy: la foto de sentencias (${ENGINE})`, () => {
  test('con writeAuthorityPool APAGADA, cada operación hace las mismas sentencias, por la misma conexión y en el mismo orden que 2.5.2; un solo knex; db.manager.connections no cambia', async ({
    assert,
  }) => {
    const photos = await takePhotos()
    for (const p of photos) {
      assert.deepEqual(p.connectionsAdded, [], `${p.op}: apagada no deriva ninguna conexión`)
      assert.deepEqual(p.connectionsRemoved, [], `${p.op}: apagada no suelta ninguna conexión`)
      assert.isAtMost(p.knexes, 1, `${p.op}: apagada habla un solo knex (la primaria)`)
    }
    if (WRITE) {
      mkdirSync(`${ROOT}tests/fixtures/write_authority_off`, { recursive: true })
      writeFileSync(FIXTURE, `${JSON.stringify(photos, null, 2)}\n`)
      console.log(`E3B-OFF-PHOTO|${ENGINE}|escrita ${FIXTURE} (${photos.length} operaciones)`)
      return
    }
    const expected: Photo[] = JSON.parse(readFileSync(FIXTURE, 'utf8'))
    assert.deepEqual(
      photos.map((p) => p.op),
      expected.map((p) => p.op),
      'las operaciones de la foto'
    )
    for (let i = 0; i < expected.length; i++) {
      assert.deepEqual(photos[i], expected[i], `${expected[i].op}: no es la foto de 2.5.2`)
    }
  }).timeout(120_000)
})
