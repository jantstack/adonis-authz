/**
 * **E3a · 2.5.2 — la AUTORIDAD se lee siempre de la conexión de ESCRITURA, también con `replicas`.**
 *
 * En Lucid un `QueryClient` sin `mode` es `'dual'`, y toda consulta que no escribe va a `getReadClient()`: con
 * `replicas` declaradas, a la RÉPLICA de lectura. Hasta 2.5.1 la barrera del freeze (`readFreezeRow`), la versión del
 * catálogo y su carga, el «¿ya existe?» de `grant`/`deny` sin transacción y las lecturas de la outbox de scopes iban por
 * `db` en dual: con una réplica retrasada, una escritura decidía con datos viejos si podía escribir (un `grant` entraba
 * con el motor congelado en la principal; un `deny` creía que ya existía lo que la principal acababa de quitar).
 *
 * El montaje (revisión del encargo, MEDIO 7): una conexión `replicada` con `replicas.write` = la base de la suite y
 * `replicas.read` = una base de TRABAJO con el MISMO esquema (`createAuthzSchema`), las filas `id = 1/2` sin freeze y
 * el mismo catálogo, pero con los datos «retrasados» (lo que cada caso escribe solo en la principal). La conexión se
 * vuelve primaria (`db.primaryConnectionName`) durante el caso y se restaura en `finally`. El árbol es el de memoria
 * (`memoryScopeTree`): no lee la base y no puede ser el guardia que decida.
 *
 * Regla de un solo guardia: en cada caso la lectura por la conexión de escritura es la ÚNICA defensa — la réplica
 * tiene todo lo demás igual (catálogo, freeze limpio), así que sin el arreglo la escritura no cae por otra causa.
 *
 * Solo PG y MySQL: en SQLite (`:memory:` y fichero) no hay servidor del que colgar una réplica — una segunda base
 * `:memory:` es OTRA base sin relación y un fichero no replica —, así que estos casos se omiten con ese motivo.
 */

import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { v7 as uuidv7 } from 'uuid'
import { AuthorizationManager } from '../src/manager.js'
import { RelationsManager } from '../src/relations/manager.js'
import { DatabaseAuthorizationDriver } from '../src/drivers/database_driver.js'
import { DatabaseRelationsDriver } from '../src/drivers/database_relations_driver.js'
import { syncAuthzCatalog } from '../src/catalog/catalog.js'
import { withAuthzCatalogWrite } from '../src/catalog/catalog_cache.js'
import { sqlScopeOutbox } from '../src/scope_outbox.js'
import { sqlDescendantsOf } from '../src/sql_descendants.js'
import { memoryScopeTree, resolveChainFrom } from '../src/testing/main.js'
import { contractRelationsConfig } from '../src/testing/relations_contract.js'
import { APP_SCOPE } from '../src/types.js'
import { openScratchDatabase, testEngine } from './helpers/app.js'
import { cleanAuthzTables, cleanScopeOutbox, createAuthzSchema, createScopeOutboxTable } from './helpers/schema.js'

const ON_SQLITE = testEngine() === 'sqlite' || testEngine() === 'sqlite-file'
const SQLITE_WHY =
  'réplicas: solo PG y MySQL — en SQLite no hay servidor del que colgar una réplica de lectura (otra :memory: es otra base; un fichero no replica)'
const TIMEOUT = 120_000
const REPLICATED = 'replicada'
const HOLDERS = { users: 'user' }
const CATALOG = {
  permissions: [{ slug: 'docs:read' }],
  roles: [{ slug: 'org-editor', scopeType: 'organization', permissions: ['docs:read'] }],
}
const CATALOG_TABLES = ['authz_permissions', 'authz_roles', 'authz_role_permissions'] as const

interface Replica {
  /** La base de la suite (la PRINCIPAL), por su nombre de conexión original: lo que escribe un caso «solo en la principal». */
  primary: any
  /** La base de trabajo que hace de réplica de lectura (retrasada). */
  replica: any
}

/**
 * Monta la réplica, ejecuta `fn` con la conexión `replicada` como primaria y lo desmonta (siempre): la primaria vuelve a
 * su nombre, la conexión se cierra y se suelta, y la base de trabajo se destruye (como hace el harness).
 */
async function withReplica<T>(fn: (bases: Replica) => Promise<T>): Promise<T> {
  const original = db.primaryConnectionName
  const suite: any = db.manager.get(original)!.config
  const primary = db.connection(original)
  const scratch = await openScratchDatabase()
  try {
    await createAuthzSchema(scratch.db)
    await createScopeOutboxTable(scratch.db)
    // El MISMO catálogo y la MISMA versión que la principal: la réplica está al día en todo lo que el caso no cambia.
    for (const table of CATALOG_TABLES) {
      const rows: any[] = await primary.from(table).select('*')
      if (rows.length > 0) await scratch.db.table(table).multiInsert(rows)
    }
    const [{ version }] = await primary.from('authz_catalog_version').where('id', 1).select('version')
    await scratch.db.from('authz_catalog_version').where('id', 1).update({ version })
    db.manager.add(REPLICATED, {
      ...suite,
      replicas: { write: { connection: suite.connection }, read: { connection: [(scratch.connection as any).connection] } },
    } as any)
    db.primaryConnectionName = REPLICATED
    try {
      return await fn({ primary, replica: scratch.db })
    } finally {
      db.primaryConnectionName = original
      await db.manager.close(REPLICATED, true)
    }
  } finally {
    await scratch.drop()
  }
}

/** Un manager sobre el driver `database` REAL (construido DESPUÉS de montar la réplica). */
function databaseWorker(extra: Record<string, unknown> = {}) {
  const tree = memoryScopeTree()
  const driver = new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) })
  const manager = new AuthorizationManager({
    default: 'database',
    drivers: { database: () => driver },
    holderTypes: HOLDERS,
    scopes: { resolveChain: resolveChainFrom(tree) },
    warnOnOptInSecurity: false,
    ...extra,
  } as any)
  return { manager, driver, tree }
}

/** Un driver de laboratorio para el relay: cuenta lo que se le aplica (sin `hierarchyFacts`: el padre encolado). */
function spyDriver(): any {
  const calls: string[] = []
  return {
    calls,
    withClock() {
      return this
    },
    async authorize() {
      return true
    },
    async onScopeAttached() {
      calls.push('onScopeAttached')
    },
    async onScopeMoved() {
      calls.push('onScopeMoved')
    },
    async onScopeDetached() {
      calls.push('onScopeDetached')
    },
    async purgeScope() {
      calls.push('purgeScope')
    },
  }
}

/** Freeze VIVO escrito SOLO en la principal (como lo deja `authz:freeze`); la réplica sigue sin él. */
async function freezePrimary(primary: any): Promise<void> {
  await primary
    .from('authz_catalog_version')
    .where('id', 2)
    .update({ freeze_reason: 'cutover (réplicas)', freeze_holder: 'operator:1:e3a', freeze_until_ms: null })
}

async function caught(fn: () => Promise<unknown>): Promise<any> {
  return fn().then(
    () => null,
    (error) => error
  )
}

test.group('E3a · réplicas · la autoridad se lee de la conexión de ESCRITURA (PG/MySQL)', (group) => {
  group.each.setup(async () => {
    await cleanAuthzTables()
    await cleanScopeOutbox(db)
    await syncAuthzCatalog(CATALOG)
    return async () => {
      await cleanAuthzTables()
      await cleanScopeOutbox(db)
    }
  })

  test('(a) grant con el motor congelado en la PRINCIPAL ⇒ 503 E_AUTHZ_FROZEN aunque la réplica diga «no congelado», y no escribe', async ({
    assert,
  }) => {
    await withReplica(async ({ primary, replica }) => {
      const { manager, tree } = databaseWorker()
      const org = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      await freezePrimary(primary)
      const [row] = await replica.from('authz_catalog_version').where('id', 2).select('freeze_reason')
      assert.isNull(row.freeze_reason, 'montaje: la réplica no tiene el freeze')
      const subject = { type: 'users', uuid: uuidv7() }
      const error = await caught(() => manager.grant(subject, 'org-editor', org))
      assert.equal(error?.code, 'E_AUTHZ_FROZEN', `el grant entró con el motor congelado en la principal (${error?.code ?? 'sin error'})`)
      assert.equal(error?.status, 503)
      const written: any[] = await primary.from('authz_assignments').where('holder_uuid', subject.uuid).select('uuid')
      assert.lengthOf(written, 0, 'la asignación se escribió en la principal')
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(b1) un cambio del catálogo de OTRO proceso (withAuthzCatalogWrite en la principal): la siguiente escritura lee la versión de la principal, recarga y el rol nuevo se asigna', async ({
    assert,
  }) => {
    await withReplica(async ({ primary }) => {
      const { manager, driver, tree } = databaseWorker()
      const org = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      // El memo de ESTE proceso, cargado con la versión de hoy.
      await manager.grant({ type: 'users', uuid: uuidv7() }, 'org-editor', org)
      const before = (await driver.catalog.view()).version
      // Lo que deja en la principal un sync de otro proceso: el rol nuevo y la versión subida (sin tocar este proceso).
      const roleUuid = uuidv7()
      await withAuthzCatalogWrite(
        async (trx) => {
          const [permission] = await trx.from('authz_permissions').where('slug', 'docs:read').select('uuid')
          const now = new Date()
          await trx.table('authz_roles').insert({
            uuid: roleUuid,
            slug: 'org-auditor',
            name: 'org-auditor',
            scope_type: 'organization',
            rank: 0,
            owner_scope_key: 'global',
            created_at: now,
            updated_at: now,
          })
          await trx.table('authz_role_permissions').insert({ uuid: uuidv7(), role_uuid: roleUuid, permission_uuid: permission.uuid, created_at: now })
        },
        { connection: primary.connectionName }
      )
      const [{ version }] = await primary.from('authz_catalog_version').where('id', 1).select('version')
      assert.isAbove(Number(version), before, 'montaje: la principal va por delante')
      const subject = { type: 'users', uuid: uuidv7() }
      const error = await caught(() => manager.grant(subject, 'org-auditor', org))
      assert.isNull(error, `el grant del rol nuevo no entró: se leyó la versión de la RÉPLICA y se sirvió el memo viejo (${error?.code})`)
      assert.equal((await driver.catalog.view()).version, Number(version), 'la versión de la vista no es la de la principal')
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(b2) tras syncAuthzCatalog en la principal (este proceso), un grant de un rol creado por ese sync entra: el catálogo se CARGA de la principal', async ({
    assert,
  }) => {
    await withReplica(async ({ primary }) => {
      await syncAuthzCatalog({
        permissions: CATALOG.permissions,
        roles: [...CATALOG.roles, { slug: 'org-viewer', scopeType: 'organization', permissions: ['docs:read'] }],
      })
      const [{ version }] = await primary.from('authz_catalog_version').where('id', 1).select('version')
      const { manager, driver, tree } = databaseWorker()
      const org = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      const error = await caught(() => manager.grant({ type: 'users', uuid: uuidv7() }, 'org-viewer', org))
      assert.isNull(error, `el grant del rol creado por el sync no entró: el catálogo se cargó de la RÉPLICA (${error?.code})`)
      assert.equal((await driver.catalog.view()).version, Number(version), 'la versión de la vista no es la de la principal')
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(c) removeDeny en la principal y deny dentro del retraso ⇒ el deny se ESCRIBE (el «¿ya existe?» sin transacción no lee la réplica)', async ({
    assert,
  }) => {
    await withReplica(async ({ primary, replica }) => {
      const { manager, tree } = databaseWorker()
      const org = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      const subject = { type: 'users', uuid: uuidv7() }
      // El deny, en las dos (la réplica estaba al día).
      const [permission] = await primary.from('authz_permissions').where('slug', 'docs:read').select('uuid')
      const deny = {
        uuid: uuidv7(),
        holder_type: subject.type,
        holder_uuid: subject.uuid,
        permission_uuid: permission.uuid,
        scope_type: org.type,
        scope_uuid: org.uuid,
        created_at: new Date(),
      }
      await primary.table('authz_denies').insert(deny)
      await replica.table('authz_denies').insert(deny)
      // Se quita en la principal; la réplica todavía no lo ha visto.
      await manager.removeDeny(subject, 'docs:read', org)
      assert.lengthOf(await primary.from('authz_denies').where('holder_uuid', subject.uuid).select('uuid'), 0)
      assert.lengthOf(await replica.from('authz_denies').where('holder_uuid', subject.uuid).select('uuid'), 1, 'montaje: la réplica va retrasada')
      // Y se vuelve a poner dentro del retraso.
      await manager.deny(subject, 'docs:read', org)
      const rows: any[] = await primary.from('authz_denies').where('holder_uuid', subject.uuid).select('uuid')
      assert.lengthOf(rows, 1, 'el deny NO se escribió: el «¿ya existe?» leyó la réplica y la escritura se perdió (authorize concedería)')
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(d) una escritura de RELACIONES con el motor congelado en la principal ⇒ 503 E_AUTHZ_FROZEN, sin escribir', async ({ assert }) => {
    await withReplica(async ({ primary }) => {
      const config = contractRelationsConfig()
      const relations = new RelationsManager(new DatabaseRelationsDriver(config, { transactionalWrites: false }), config)
      await freezePrimary(primary)
      const subject = { type: 'user', uuid: uuidv7() }
      const error = await caught(() => relations.relate(subject, 'owner', { type: 'document', id: uuidv7() }, APP_SCOPE))
      assert.equal(error?.code, 'E_AUTHZ_FROZEN', `relate entró con el motor congelado en la principal (${error?.code ?? 'sin error'})`)
      assert.lengthOf(await primary.from('authz_relations').where('subject_uuid', subject.uuid).select('uuid'), 0)
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(e1) scopes.attached con outbox: el relevo NO reaplica lo que la principal ya marcó aplicado (pending no lee la réplica)', async ({
    assert,
  }) => {
    await withReplica(async ({ primary, replica }) => {
      const driver = spyDriver()
      const outbox = sqlScopeOutbox({ requireTransaction: false })
      const manager = new AuthorizationManager({
        default: 'spy',
        drivers: { spy: () => driver },
        holderTypes: HOLDERS,
        scopes: { resolveChain: resolveChainFrom(memoryScopeTree()), outbox },
        warnOnOptInSecurity: false,
      } as any)
      const child = { type: 'organization', uuid: uuidv7() }
      await manager.scopes.attached(child, APP_SCOPE)
      // La fila encolada existe en las dos (la réplica la vio llegar)…
      const [row] = await primary.from('authz_scope_outbox').select('*')
      await replica.table('authz_scope_outbox').insert(row)
      // …y la pasada anterior la APLICÓ en la principal; la réplica aún la ve pendiente.
      const first = await manager.relayScopeChanges()
      assert.lengthOf(first.applied, 1, 'montaje: la primera pasada aplica la entrada')
      assert.isNotNull((await primary.from('authz_scope_outbox').where('id', row.id).select('applied_at'))[0].applied_at)
      assert.isNull((await replica.from('authz_scope_outbox').where('id', row.id).select('applied_at'))[0].applied_at, 'montaje: la réplica va retrasada')
      driver.calls.length = 0
      const second = await manager.relayScopeChanges()
      assert.lengthOf(second.applied, 0, 'la segunda pasada REAPLICÓ una entrada ya aplicada en la principal (pending leyó la réplica)')
      assert.deepEqual(driver.calls, [])
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(f) una outbox con un QueryClient de Lucid INYECTADO (sqlScopeOutbox({}, db.connection(<replicada>)), dual): el relevo tampoco reaplica lo ya aplicado en la principal', async ({
    assert,
  }) => {
    await withReplica(async ({ primary, replica }) => {
      // Ronda de E3a (M2 del auditor): el ayudante devolvía tal cual un QueryClient en dual (no tiene `connection()`), y
      // con él toda lectura de la outbox iba a la réplica.
      const driver = spyDriver()
      const outbox = sqlScopeOutbox({ requireTransaction: false }, db.connection(REPLICATED) as any)
      const manager = new AuthorizationManager({
        default: 'spy',
        drivers: { spy: () => driver },
        holderTypes: HOLDERS,
        scopes: { resolveChain: resolveChainFrom(memoryScopeTree()), outbox },
        warnOnOptInSecurity: false,
      } as any)
      const child = { type: 'organization', uuid: uuidv7() }
      await manager.scopes.attached(child, APP_SCOPE)
      const [row] = await primary.from('authz_scope_outbox').select('*')
      await replica.table('authz_scope_outbox').insert(row)
      const first = await manager.relayScopeChanges()
      assert.lengthOf(first.applied, 1, 'montaje: la primera pasada aplica la entrada')
      assert.isNull((await replica.from('authz_scope_outbox').where('id', row.id).select('applied_at'))[0].applied_at, 'montaje: la réplica va retrasada')
      driver.calls.length = 0
      const second = await manager.relayScopeChanges()
      assert.lengthOf(second.applied, 0, 'la segunda pasada REAPLICÓ una entrada ya aplicada en la principal (la outbox inyectada leyó la réplica)')
      assert.deepEqual(driver.calls, [])
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(e2) requeue: la sonda anti-reversión (laterApplied) y el censo leen la principal — un moved aparcado ANTERIOR a otro ya aplicado en la principal se NIEGA (E_AUTHZ_REQUEUE_REFUSED) sin tocar la cola', async ({
    assert,
  }) => {
    await withReplica(async ({ primary, replica }) => {
      const maxAttempts = 5
      const outbox = sqlScopeOutbox({ requireTransaction: false, maxAttempts })
      const manager = new AuthorizationManager({
        default: 'spy',
        drivers: { spy: () => spyDriver() },
        holderTypes: HOLDERS,
        scopes: { resolveChain: resolveChainFrom(memoryScopeTree()), outbox },
        warnOnOptInSecurity: false,
      } as any)
      const child = { type: 'unit', uuid: uuidv7() }
      const a = { type: 'organization', uuid: uuidv7() }
      const b = { type: 'organization', uuid: uuidv7() }
      const base = { child_type: child.type, child_uuid: child.uuid, actor_type: null, actor_uuid: null, last_error: null, created_at: new Date() }
      // #1 moved X → A, APARCADA (en las dos); #2 moved X → B, posterior: APLICADA en la principal, pendiente en la réplica.
      await primary.table('authz_scope_outbox').insert({ ...base, op: 'moved', parent_type: a.type, parent_uuid: a.uuid, attempts: maxAttempts, applied_at: null })
      await primary.table('authz_scope_outbox').insert({ ...base, op: 'moved', parent_type: b.type, parent_uuid: b.uuid, attempts: 0, applied_at: new Date() })
      const rows: any[] = await primary.from('authz_scope_outbox').orderBy('id', 'asc').select('*')
      assert.lengthOf(rows, 2)
      await replica.table('authz_scope_outbox').insert(rows[0])
      await replica.table('authz_scope_outbox').insert({ ...rows[1], applied_at: null })
      const error = await caught(() => manager.requeueScopeChanges([rows[0].id]))
      assert.equal(
        error?.code,
        'E_AUTHZ_REQUEUE_REFUSED',
        `el requeue no vio el moved posterior ya aplicado en la principal (laterApplied leyó la réplica): ${error?.code ?? 'REENCOLÓ'} ${error?.message ?? ''}`
      )
      const [after] = await primary.from('authz_scope_outbox').where('id', rows[0].id).select('attempts')
      assert.equal(Number(after.attempts), maxAttempts, 'la entrada aparcada se reencoló en la principal (el moved viejo se reaplicaría tras el nuevo)')
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)
})

/* ════════════════════════════════════════════════════════════════════════
 * Ronda A1 (decisión de José: dentro de 2.5.2) — la DELEGACIÓN de roles locales y las otras lecturas que deciden una
 * escritura (`countRoleAssignments`, la existencia de `purgeRole`, las lecturas de destino de `reconcile --to=database`)
 * leen de la conexión de ESCRITURA. `authorize` y los `list*` siguen en dual (se fija abajo, caso (p)).
 * ════════════════════════════════════════════════════════════════════════ */

const DELEGABLE = ['docs:read', 'docs:write']
const DELEGATION_CATALOG = {
  permissions: [{ slug: 'docs:read' }, { slug: 'docs:write' }],
  roles: [
    { slug: 'org-editor', scopeType: 'organization', permissions: ['docs:read'] },
    { slug: 'org-admin', scopeType: 'organization', rank: 50, permissions: DELEGABLE },
  ],
}

/** Copia a la réplica las filas de `table` que casan con `where` en la principal (la réplica «las vio llegar»). */
async function mirror(primary: any, replica: any, table: string, where: Record<string, unknown>): Promise<number> {
  const rows: any[] = await primary.from(table).where(where).select('*')
  for (const row of rows) await replica.table(table).insert(row)
  return rows.length
}

/** El admin con `org-admin` en `org`, en la principal y COPIADO a la réplica (las dos al día). */
async function adminInBoth(manager: AuthorizationManager, bases: Replica, org: { type: string; uuid: string }) {
  const admin = { type: 'users', uuid: uuidv7() }
  await manager.grant(admin, 'org-admin', org)
  const copied = await mirror(bases.primary, bases.replica, 'authz_assignments', { holder_uuid: admin.uuid })
  if (copied !== 1) throw new Error(`montaje: se esperaba 1 asignación del admin, hay ${copied}`)
  return admin
}

test.group('E3a · ronda A1 · la DELEGACIÓN y las lecturas que deciden escrituras leen de la ESCRITURA (PG/MySQL)', (group) => {
  group.each.setup(async () => {
    await cleanAuthzTables()
    await syncAuthzCatalog(DELEGATION_CATALOG)
    return async () => {
      await cleanAuthzTables()
    }
  })

  test('(g1) defineScopedRole: el admin pierde org-admin en la PRINCIPAL y la réplica aún no se ha enterado ⇒ 422 y NADA escrito', async ({ assert }) => {
    await withReplica(async (bases) => {
      const { manager, tree } = databaseWorker({ delegablePermissions: DELEGABLE })
      const org = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      const admin = await adminInBoth(manager, bases, org)
      await manager.revoke(admin, 'org-admin', org)
      assert.lengthOf(await bases.replica.from('authz_assignments').where('holder_uuid', admin.uuid).select('uuid'), 1, 'montaje: la réplica va retrasada')
      const error = await caught(() =>
        manager.defineScopedRole(admin, org, { slug: 'e3a-lead', scopeType: 'organization', rank: 10, permissions: ['docs:read'] } as any)
      )
      assert.equal(error?.status, 422, `defineScopedRole delegó con los roles de la RÉPLICA (el admin ya no los tiene en la principal): ${error?.code ?? 'ESCRIBIÓ'}`)
      assert.include(['E_AUTHZ_PERMISSION_NOT_DELEGABLE', 'E_AUTHZ_RANK_EXCEEDED'], error?.code)
      assert.lengthOf(await bases.primary.from('authz_roles').where('slug', 'e3a-lead').select('uuid'), 0, 'el rol se escribió en la principal')
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(g2) defineScopedRole: un deny reciente SOLO en la principal (docs:write) ⇒ 422 E_AUTHZ_PERMISSION_NOT_DELEGABLE y NADA escrito', async ({ assert }) => {
    await withReplica(async (bases) => {
      const { manager, tree } = databaseWorker({ delegablePermissions: DELEGABLE })
      const org = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      const admin = await adminInBoth(manager, bases, org)
      await manager.deny(admin, 'docs:write', org)
      assert.lengthOf(await bases.replica.from('authz_denies').where('holder_uuid', admin.uuid).select('uuid'), 0, 'montaje: la réplica no tiene el deny')
      const error = await caught(() =>
        manager.defineScopedRole(admin, org, { slug: 'e3a-writer', scopeType: 'organization', rank: 10, permissions: ['docs:write'] } as any)
      )
      assert.equal(error?.code, 'E_AUTHZ_PERMISSION_NOT_DELEGABLE', `defineScopedRole delegó un permiso DENEGADO en la principal (leyó los denies de la réplica): ${error?.code ?? 'ESCRIBIÓ'}`)
      assert.lengthOf(await bases.primary.from('authz_roles').where('slug', 'e3a-writer').select('uuid'), 0, 'el rol se escribió en la principal')
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(g3) updateScopedRole (con permisos: la foto; y solo el nombre: rolesInChain): el admin pierde org-admin en la principal ⇒ 422 E_AUTHZ_RANK_EXCEEDED y el rol NO cambia', async ({ assert }) => {
    await withReplica(async (bases) => {
      const { manager, tree } = databaseWorker({ delegablePermissions: DELEGABLE })
      const org = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      const admin = await adminInBoth(manager, bases, org)
      const role = await manager.defineScopedRole(admin, org, { slug: 'e3a-upd', scopeType: 'organization', rank: 10, permissions: ['docs:read'] } as any)
      await manager.revoke(admin, 'org-admin', org)
      const withPermissions = await caught(() => manager.updateScopedRole(admin, role.uuid, { permissions: ['docs:read', 'docs:write'] }))
      assert.equal(withPermissions?.code, 'E_AUTHZ_RANK_EXCEEDED', `updateScopedRole (permisos) decidió con los roles de la RÉPLICA: ${withPermissions?.code ?? 'ESCRIBIÓ'}`)
      const nameOnly = await caught(() => manager.updateScopedRole(admin, role.uuid, { name: 'renombrado' } as any))
      assert.equal(nameOnly?.code, 'E_AUTHZ_RANK_EXCEEDED', `updateScopedRole (nombre) decidió con los roles de la RÉPLICA: ${nameOnly?.code ?? 'ESCRIBIÓ'}`)
      const links: any[] = await bases.primary.from('authz_role_permissions').where('role_uuid', role.uuid).select('uuid')
      assert.lengthOf(links, 1, 'los permisos del rol cambiaron en la principal')
      const [row] = await bases.primary.from('authz_roles').where('uuid', role.uuid).select('name')
      assert.notEqual(row.name, 'renombrado', 'el rol se renombró en la principal')
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(g4) deleteScopedRole: el admin pierde org-admin en la principal ⇒ 422 E_AUTHZ_RANK_EXCEEDED y el rol sigue', async ({ assert }) => {
    await withReplica(async (bases) => {
      const { manager, tree } = databaseWorker({ delegablePermissions: DELEGABLE })
      const org = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      const admin = await adminInBoth(manager, bases, org)
      const role = await manager.defineScopedRole(admin, org, { slug: 'e3a-del', scopeType: 'organization', rank: 10, permissions: ['docs:read'] } as any)
      await manager.revoke(admin, 'org-admin', org)
      const error = await caught(() => manager.deleteScopedRole(admin, role.uuid))
      assert.equal(error?.code, 'E_AUTHZ_RANK_EXCEEDED', `deleteScopedRole decidió con los roles de la RÉPLICA: ${error?.code ?? 'BORRÓ'}`)
      assert.lengthOf(await bases.primary.from('authz_roles').where('uuid', role.uuid).select('uuid'), 1, 'el rol se purgó en la principal')
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(g5) el NIVEL bajo el owner (sqlDescendantsOf): la unit ya no cuelga de la org en la principal y la réplica aún la ve ⇒ 422 E_AUTHZ_ROLE_LEVEL_ABOVE_OWNER y NADA escrito', async ({ assert }) => {
    const table = 'e3a_scopes'
    const create = async (client: any) => {
      await client.schema.createTable(table, (t: any) => {
        t.string('uuid', 64).primary()
        t.string('type', 20).notNullable()
        t.string('parent_uuid', 64).nullable()
      })
    }
    await create(db.connection())
    try {
      await withReplica(async (bases) => {
        await create(bases.replica.connection())
        const org = { type: 'organization', uuid: uuidv7() }
        const unit = { type: 'unit', uuid: uuidv7() }
        // La principal: la org, y la unit ya movida fuera (sin padre). La réplica: la unit todavía colgando de la org.
        await bases.primary.table(table).insert([{ uuid: org.uuid, type: org.type, parent_uuid: null }, { uuid: unit.uuid, type: unit.type, parent_uuid: null }])
        await bases.replica.table(table).insert([{ uuid: org.uuid, type: org.type, parent_uuid: null }, { uuid: unit.uuid, type: unit.type, parent_uuid: org.uuid }])
        const tree = memoryScopeTree()
        await tree.attach(org, APP_SCOPE)
        const driver = new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) })
        const manager = new AuthorizationManager({
          default: 'database',
          drivers: { database: () => driver },
          holderTypes: HOLDERS,
          scopes: {
            resolveChain: resolveChainFrom(tree),
            descendantsOf: sqlDescendantsOf({ table, uuidColumn: 'uuid', parentColumn: 'parent_uuid', typeColumn: 'type' }),
          },
          delegablePermissions: DELEGABLE,
          warnOnOptInSecurity: false,
        } as any)
        const admin = await adminInBoth(manager, bases, org)
        const error = await caught(() =>
          manager.defineScopedRole(admin, org, { slug: 'e3a-unit', scopeType: 'unit', rank: 10, permissions: ['docs:read'] } as any)
        )
        assert.equal(error?.code, 'E_AUTHZ_ROLE_LEVEL_ABOVE_OWNER', `el nivel se juzgó con el árbol de la RÉPLICA: ${error?.code ?? 'ESCRIBIÓ'}`)
        assert.lengthOf(await bases.primary.from('authz_roles').where('slug', 'e3a-unit').select('uuid'), 0, 'el rol se escribió en la principal')
      })
    } finally {
      await db.connection().schema.dropTableIfExists(table)
    }
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(i) countRoleAssignments: una asignación que SOLO tiene la principal cuenta (la réplica diría 0: «no concede»)', async ({ assert }) => {
    await withReplica(async (bases) => {
      const { manager, driver, tree } = databaseWorker()
      const org = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      await manager.grant({ type: 'users', uuid: uuidv7() }, 'org-editor', org)
      const [role] = await bases.primary.from('authz_roles').where('slug', 'org-editor').select('uuid')
      assert.deepEqual(await driver.countRoleAssignments([String(role.uuid)]), [1], 'countRoleAssignments contó en la RÉPLICA (0): prune-orphans diría «no concede»')
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(j) purgeRole: un rol que SOLO tiene la principal se purga (la réplica diría E_AUTHZ_UNKNOWN_ROLE)', async ({ assert }) => {
    await withReplica(async (bases) => {
      const { driver } = databaseWorker()
      const roleUuid = uuidv7()
      const now = new Date()
      await withAuthzCatalogWrite(
        async (trx) => {
          await trx.table('authz_roles').insert({ uuid: roleUuid, slug: 'e3a-purge', name: 'e3a-purge', scope_type: 'organization', rank: 0, owner_scope_key: 'global', created_at: now, updated_at: now })
        },
        { connection: bases.primary.connectionName }
      )
      const error = await caught(() => driver.purgeRole(roleUuid))
      assert.isNull(error, `purgeRole miró la existencia en la RÉPLICA: ${error?.code ?? ''}`)
      assert.lengthOf(await bases.primary.from('authz_roles').where('uuid', roleUuid).select('uuid'), 0, 'el rol sigue en la principal')
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(k) reconcile --to=database (dryRun): el destino se lee de la PRINCIPAL — un hecho que ya está ahí es «unchanged», no «written»', async ({ assert }) => {
    await withReplica(async (bases) => {
      const { manager, driver, tree } = databaseWorker()
      const org = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      const holder = { type: 'users', uuid: uuidv7() }
      await manager.grant(holder, 'org-editor', org)
      const [role] = await bases.primary.from('authz_roles').where('slug', 'org-editor').select('uuid')
      const source = {
        enumerateEdges: async () => ({ edges: [] }),
        resolveChain: resolveChainFrom(tree),
        factsOrigin: { name: 'e3a-origen', authzTables: false },
        facts: async () => ({ facts: [{ kind: 'assignment', holder, scope: org, roleUuid: String(role.uuid), expiresAt: null, detail: 'e3a' }], skipped: [] }),
      }
      const report: any = await driver.reconcile(source as any, { dryRun: true })
      assert.deepInclude(
        report.phases.facts,
        { written: 0, unchanged: 1 },
        `el destino se leyó de la RÉPLICA (no tiene la asignación): ${JSON.stringify(report.phases.facts)}`
      )
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)

  test('(p) lo que NO cambia: authorize y listScopes siguen leyendo los HECHOS de la réplica (un revoke en la principal todavía concede durante el retraso)', async ({ assert }) => {
    await withReplica(async (bases) => {
      const { manager, driver, tree } = databaseWorker()
      const org = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      const holder = { type: 'users', uuid: uuidv7() }
      await manager.grant(holder, 'org-editor', org)
      await mirror(bases.primary, bases.replica, 'authz_assignments', { holder_uuid: holder.uuid })
      await manager.revoke(holder, 'org-editor', org)
      assert.lengthOf(await bases.primary.from('authz_assignments').where('holder_uuid', holder.uuid).select('uuid'), 0, 'montaje: revocado en la principal')
      assert.isTrue(await manager.authorize(holder, 'docs:read', org), 'authorize dejó de leer los hechos de la réplica (2.5.2 no cambia las lecturas de decisión)')
      assert.deepEqual(await manager.listScopes(holder, 'docs:read'), [org], 'listScopes dejó de leer los hechos de la réplica')
      // Reataque de la ronda A1 (B1): authorizeMany y authorizedScopes tampoco cambian (meter 'authorizedScopes' en
      // WRITE_DECIDING_PRIMITIVES seguía verde). El mismo driver, con un descendantsOf para authorizedScopes.
      assert.deepEqual(await manager.authorizeMany(holder, 'docs:read', [org]), [true], 'authorizeMany dejó de leer los hechos de la réplica')
      const withDescendants = new AuthorizationManager({
        default: 'database',
        drivers: { database: () => driver },
        holderTypes: HOLDERS,
        scopes: { resolveChain: resolveChainFrom(tree), descendantsOf: async () => [] },
        warnOnOptInSecurity: false,
      } as any)
      assert.deepEqual(
        await withDescendants.authorizedScopes(holder, 'docs:read', 'organization'),
        { kind: 'some', scopes: [org] },
        'authorizedScopes dejó de leer los hechos de la réplica'
      )
    })
  })
    .skip(ON_SQLITE, SQLITE_WHY)
    .timeout(TIMEOUT)
})

/**
 * **Segunda ronda de E3a · N1 del reataque** — un `QueryClient` de OTRO `Database` (no el singleton `db`) se queda en SU
 * base. El arreglo de M2 redirigía cualquier cliente en `'dual'` al `db` global por NOMBRE de conexión: con un segundo
 * `Database` que también llama `primary` a su conexión, la outbox escribía y leía la cola de la base global. Este grupo
 * no necesita réplica: corre en los CUATRO motores (en `sqlite` el segundo `Database` es otra `:memory:`; en
 * `sqlite-file`, otro fichero; en PG/MySQL, otra base del mismo servidor — `openScratchDatabase`).
 */
test.group('E3a · segunda ronda · N1 — un QueryClient de OTRO Database se queda en su base (todos los motores)', (group) => {
  group.each.setup(async () => {
    await cleanScopeOutbox(db)
    return async () => {
      await cleanScopeOutbox(db)
    }
  })

  test('sqlScopeOutbox({ requireTransaction: false }, otroDb.connection(<mismo nombre que la global>)): enqueue y pending escriben y leen en la base de ESE Database, no en la global', async ({
    assert,
  }) => {
    const other = await openScratchDatabase()
    try {
      await createScopeOutboxTable(other.db)
      const name = other.db.primaryConnectionName
      assert.equal(name, db.primaryConnectionName, 'montaje: el otro Database llama a su conexión igual que la global')
      assert.notStrictEqual(other.db.manager.get(name)!.connection, db.manager.get(name)!.connection, 'montaje: son dos conexiones crudas distintas')
      const outbox = sqlScopeOutbox({ requireTransaction: false }, other.db.connection(name) as any)
      const child = { type: 'organization', uuid: uuidv7() }
      await outbox.enqueue({ op: 'attached', child, parent: APP_SCOPE }, {} as any)
      const mine: any[] = await other.db.from('authz_scope_outbox').where('child_uuid', child.uuid).select('id')
      const global: any[] = await db.from('authz_scope_outbox').where('child_uuid', child.uuid).select('id')
      assert.lengthOf(global, 0, 'la outbox de OTRO Database escribió en la base GLOBAL (se redirigió al db global por el nombre de la conexión)')
      assert.lengthOf(mine, 1, 'la entrada no está en la base de su Database')
      const pending = await outbox.pending(10)
      assert.deepEqual(
        pending.map((entry) => entry.change.child.uuid),
        [child.uuid],
        'pending no leyó la cola de su Database'
      )
    } finally {
      await other.drop()
    }
  }).timeout(TIMEOUT)
})
