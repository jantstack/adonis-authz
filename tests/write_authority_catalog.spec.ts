/**
 * **E3b · el catálogo por carril** (plan de E3b §2.9 y §4.3: CA-8 nivel caché, CA-9).
 *
 * Con `writeAuthorityPool`, `CatalogCache` gana un carril de ESCRITURA (`[WRITE_VIEW](lane)`, `[WRITE_FRESH_VIEW](lane)`,
 * Symbols del módulo que no salen de `index.ts`): su propia carga y su propia comprobación en vuelo (`#writeLoading`,
 * `#writeChecking`), la versión y las tablas leídas por la reserva (`authorityClient(db, writeLaneConnection(lane))`)
 * con un `withDeadline` por sentencia, y el estado instalado compartido con el carril general. Lo que se fija:
 *  - CA-8: con el carril general EN VUELO y su pool agotado, la entrada de escritura responde por la reserva en < 1 s y
 *    la promesa general sigue pendiente (nunca se suma a ella);
 *  - CA-9(a): la instalación es MONÓTONA: una carga general lenta que leyó v1 no pisa la v2 que instaló el carril de
 *    escritura, no toca `#checkedAt` y su foto solo la recibe quien la pidió;
 *  - CA-9(b): K4 y O-6 (`tests/catalog_cache.spec.ts`) siguen valiendo en el carril de escritura.
 * CA-9(c) («apagada» intacta) son los casos de `tests/catalog_cache.spec.ts`, sin tocar.
 * Desde C5, CA-8 por las ENTRADAS del driver (`withWriteAuthorityPool`: `grant`, `deny` vía `findPermission`, `revoke` vía
 * `writeCatalog`) y CA-21(b), la cara `false` de la capacidad (aviso una vez por manager raíz, el catálogo de la escritura
 * por la primaria y la barrera por la reserva).
 *
 * En `:memory:` (pool 1) encender la opción es 500 (CA-15): estos casos se saltan; la pata `:memory:` de la guardia
 * `authority.write-lane` los juzga con una primaria de fichero.
 */
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { v7 as uuidv7 } from 'uuid'
import { CatalogCache, WRITE_FRESH_VIEW, WRITE_VIEW, withAuthzCatalogWrite } from '../src/catalog/catalog_cache.js'
import { writeAuthorityPoolFrom, writeLaneConnection } from '../src/shared/write_authority_pool.js'
import { DatabaseAuthorizationDriver } from '../src/drivers/database_driver.js'
import { AuthorizationManager } from '../src/manager.js'
import { memoryScopeTree, resolveChainFrom } from '../src/testing/main.js'
import { APP_SCOPE } from '../src/types.js'
import type { ScopeRef } from '../src/types.js'
import {
  ENGINE,
  RESERVE_MARK,
  capturingWarnings,
  closeReserves,
  gatePool,
  observeStatements,
  primaryTarn,
  resetAuthority,
  sleep,
  stealPool,
  suitePrimaryConfig,
  track,
  within,
} from './helpers/write_authority.js'

const POOL = { max: 2 }
const skipMemory = ENGINE === 'sqlite'
const MEMORY_WHY = 'pool 1: la opción da 500 (CA-15); la guardia lo juzga con una primaria de fichero'

const lane = () => writeAuthorityPoolFrom(POOL, undefined)!
const reserve = (s: { connection: string }) => s.connection.includes(RESERVE_MARK)
const versionReads = (sqls: string[]) => sqls.filter((sql) => /from\s+[`"]?authz_catalog_version[`"]?/i.test(sql)).length
const catalogReads = (sqls: string[]) => sqls.filter((sql) => /from\s+[`"]?authz_(permissions|roles|role_permissions)[`"]?/i.test(sql)).length

/** Un permiso nuevo escrito como lo haría OTRO proceso (escritura y bump en una transacción; sin invalidar en memoria). */
function addPermissionElsewhere(slug: string): Promise<void> {
  return withAuthzCatalogWrite(async (trx) => {
    await trx.table('authz_permissions').insert({ uuid: uuidv7(), slug, description: null, created_at: new Date(), updated_at: new Date() })
  })
}

/**
 * **CA-8 (nivel caché):** el carril general EN VUELO (`'checking'`: una revalidación con `'always'`; `'loading'`: una
 * carga tras `invalidate()`) con el pool general agotado (robo); la entrada de escritura responde por la reserva.
 */
async function inFlightCell(assert: any, state: 'checking' | 'loading', entry: typeof WRITE_VIEW | typeof WRITE_FRESH_VIEW) {
  const cache = new CatalogCache({ timeoutMs: 3000 })
  const l = lane()
  await cache.view()
  if (state === 'loading') cache.invalidate()
  const release = await stealPool(primaryTarn())
  let general: ReturnType<typeof track> | null = null
  try {
    general = track(cache.view())
    await sleep(20)
    const seen = observeStatements()
    const answer = await within(cache[entry](l), 1000)
    seen.stop()
    const label = `${String(entry)} con #${state} en vuelo`
    assert.isFalse(answer.hung, `${label}: no respondió en 1 s (se sumó a la promesa del carril general)`)
    assert.isUndefined(answer.error, `${label}: ${answer.error?.code} ${answer.error?.message}`)
    assert.isAtLeast(answer.value?.version ?? -1, 0, label)
    assert.isFalse(general.settled, `${label}: la promesa general ya no estaba pendiente (el montaje no la dejó en vuelo)`)
    const own = seen.statements.filter((s) => !reserve(s))
    assert.deepEqual(own, [], `${label}: sentencias fuera de la reserva`)
    assert.isAtLeast(seen.statements.filter(reserve).length, 1, `${label}: ni una sentencia por la reserva`)
  } finally {
    release()
    await general?.promise.catch(() => undefined)
  }
}

/**
 * **CA-8 (nivel driver, C5):** lo mismo que `inFlightCell`, por una ENTRADA de escritura del driver con su vista
 * `withWriteAuthorityPool` y `{ transaction }` de una trx abierta ANTES del robo (la escritura va por ella).
 */
async function driverCell(assert: any, state: 'checking' | 'loading', op: 'grant' | 'deny' | 'revoke') {
  const cache = new CatalogCache({ timeoutMs: 3000 })
  const tree = memoryScopeTree()
  const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
  await tree.attach(org, APP_SCOPE)
  const base = new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree), catalog: cache })
  const writer = base.withWriteAuthorityPool(lane())
  const holder = { type: 'users', uuid: uuidv7() }
  if (op === 'revoke') await base.grant(holder, 'org-editor', org)
  await cache.view()
  if (state === 'loading') cache.invalidate()
  const trx: any = await db.transaction()
  const release = await stealPool(primaryTarn())
  let general: ReturnType<typeof track> | null = null
  try {
    general = track(cache.view())
    await sleep(20)
    const run =
      op === 'grant'
        ? writer.grant(holder, 'org-editor', org, { transaction: trx } as any)
        : op === 'deny'
          ? writer.deny(holder, 'docs:read', org, { transaction: trx } as any)
          : writer.revoke(holder, 'org-editor', org, { transaction: trx } as any)
    const answer = await within(run as Promise<unknown>, 1000)
    const label = `${op} con #${state} en vuelo`
    assert.isFalse(answer.hung, `${label}: no respondió en 1 s (el catálogo de la escritura se sumó al carril general)`)
    assert.isUndefined(answer.error, `${label}: ${answer.error?.code} ${answer.error?.message}`)
    assert.isFalse(general.settled, `${label}: la promesa general ya no estaba pendiente (el montaje no la dejó en vuelo)`)
  } finally {
    release()
    await trx.rollback().catch(() => undefined)
    await general?.promise.catch(() => undefined)
  }
}

test.group(`E3b · el catálogo por carril (${ENGINE})`, (group) => {
  group.each.setup(async () => {
    await resetAuthority()
    return async () => {
      await closeReserves()
      await resetAuthority()
    }
  })

  test('CA-8 · C2.1: [WRITE_VIEW] con la revalidación general (#checking) en vuelo y el pool general agotado: responde por la reserva en < 1 s', async ({ assert }) => {
    await inFlightCell(assert, 'checking', WRITE_VIEW)
  }).skip(skipMemory, MEMORY_WHY)

  test('CA-8 · C2.2: [WRITE_VIEW] con la carga general (#loading) en vuelo y el pool general agotado: responde por la reserva en < 1 s', async ({ assert }) => {
    await inFlightCell(assert, 'loading', WRITE_VIEW)
  }).skip(skipMemory, MEMORY_WHY)

  test('CA-8 · C2.4: [WRITE_FRESH_VIEW] con la carga general (#loading) en vuelo y el pool general agotado: no la espera y responde por la reserva en < 1 s', async ({ assert }) => {
    await inFlightCell(assert, 'loading', WRITE_FRESH_VIEW)
  }).skip(skipMemory, MEMORY_WHY)

  test('CA-8 · control: [WRITE_FRESH_VIEW] con la revalidación general (#checking) en vuelo: tampoco se suma', async ({ assert }) => {
    await inFlightCell(assert, 'checking', WRITE_FRESH_VIEW)
  }).skip(skipMemory, MEMORY_WHY)

  test('CA-9(a) · instalación monótona: una carga general lenta que leyó v1 no pisa la v2 que instaló el carril de escritura, no toca #checkedAt y su foto v1 solo la recibe quien la pidió', async ({ assert }) => {
    let tick = 0
    const cache = new CatalogCache({ revalidate: { everyMs: 100 }, now: () => tick })
    const l = lane()
    const aux = `e3b_aux_${uuidv7().slice(-8)}`
    ;(db as any).manager.add(aux, suitePrimaryConfig())
    // La carga general lee la versión (1.ª adquisición) y se queda esperando la 2.ª (las tablas).
    const gate = gatePool(primaryTarn(), 1)
    let slow: ReturnType<typeof track> | null = null
    try {
      slow = track(cache.view())
      const until = performance.now() + 5000
      while (gate.waiting < 1 && performance.now() < until) await sleep(5)
      assert.equal(gate.waiting, 1, 'montaje: la carga general leyó la versión y espera la siguiente conexión')
      const v1 = Number((await db.connection(aux).from('authz_catalog_version').where('id', 1).select('version'))[0].version)
      await db.connection(aux).from('authz_catalog_version').where('id', 1).increment('version', 1)
      tick = 10
      const fast = await cache[WRITE_VIEW](l)
      assert.equal(fast.version, v1 + 1, 'el carril de escritura carga e instala v2')
      tick = 50
      gate.open()
      const old: any = await slow.promise
      assert.equal(old.version, v1, 'la carga lenta devuelve SU foto (v1) a quien la pidió')
      tick = 60
      const seen = observeStatements()
      const served = await cache.view()
      seen.stop()
      assert.equal(served.version, v1 + 1, 'la carga lenta instaló v1 encima de v2 (instalación no monótona)')
      assert.equal(versionReads(seen.statements.map((s) => s.sql)), 0, 'dentro de la ventana: sin revalidar')
      tick = 115
      const again = observeStatements()
      await cache.view()
      again.stop()
      assert.equal(versionReads(again.statements.map((s) => s.sql)), 1, 'la carga lenta movió #checkedAt (la ventana se contó desde ella, no desde la instalación de v2)')
    } finally {
      gate.open()
      await slow?.promise.catch(() => undefined)
      await (db as any).manager.close(aux, true)
    }
  }).skip(skipMemory, MEMORY_WHY)

  test('CA-9(b) · K4 en el carril de escritura: [WRITE_FRESH_VIEW] contrasta la versión SIEMPRE (también dentro de { everyMs }) por la reserva: sin cambio, un SELECT y cero recargas; con cambio, un SELECT y la recarga', async ({ assert }) => {
    let tick = 0
    const cache = new CatalogCache({ revalidate: { everyMs: 60_000 }, now: () => tick })
    const l = lane()
    assert.isNull((await cache.view()).permission('docs:k4lane'), 'carga inicial')
    const observe = async (fn: () => Promise<unknown>) => {
      const seen = observeStatements()
      try {
        await fn()
      } finally {
        seen.stop()
      }
      return seen.statements
    }
    const same = await observe(() => cache[WRITE_FRESH_VIEW](l))
    assert.equal(versionReads(same.filter(reserve).map((s) => s.sql)), 1, 'sin cambio: un SELECT de versión por la reserva')
    assert.equal(catalogReads(same.map((s) => s.sql)), 0, 'sin cambio: cero recargas')
    assert.deepEqual(same.filter((s) => !reserve(s)), [], 'nada fuera de la reserva')
    await addPermissionElsewhere('docs:k4lane')
    tick = 1
    assert.isNull((await cache.view()).permission('docs:k4lane'), 'view(): la ventana sirve la foto vieja')
    let fresh: any = null
    const changed = await observe(async () => (fresh = await cache[WRITE_FRESH_VIEW](l)))
    assert.isNotNull(fresh.permission('docs:k4lane'), '[WRITE_FRESH_VIEW] ve la versión nueva DENTRO de la ventana')
    assert.equal(versionReads(changed.filter(reserve).map((s) => s.sql)), 1)
    assert.equal(catalogReads(changed.filter(reserve).map((s) => s.sql)), 3, 'y recarga por la reserva')
    assert.deepEqual(changed.filter((s) => !reserve(s)), [], 'nada fuera de la reserva')
  }).skip(skipMemory, MEMORY_WHY)

  test('CA-9(b) · O-6 en el carril de escritura: [WRITE_FRESH_VIEW] no se suma a la revalidación ni a la carga EN VUELO de view(): lee su propia versión por la reserva (ventana, always y en frío)', async ({ assert }) => {
    const l = lane()
    const observe = async (fn: () => Promise<unknown>) => {
      const seen = observeStatements()
      try {
        await fn()
      } finally {
        seen.stop()
      }
      return seen.statements
    }
    let tick = 0
    const windowed = new CatalogCache({ revalidate: { everyMs: 60_000 }, now: () => tick })
    await windowed.view()
    tick = 60_001
    const inFlight = await observe(() => Promise.all([windowed.view(), windowed[WRITE_FRESH_VIEW](l)]))
    assert.equal(versionReads(inFlight.map((s) => s.sql)), 2, 'con { everyMs }: la revalidación de view() en vuelo no sirve a la escritura')
    assert.equal(versionReads(inFlight.filter(reserve).map((s) => s.sql)), 1, 'la de la escritura, por la reserva')
    assert.equal(catalogReads(inFlight.map((s) => s.sql)), 0)

    const always = new CatalogCache()
    await always.view()
    const alwaysInFlight = await observe(() => Promise.all([always.view(), always[WRITE_FRESH_VIEW](l)]))
    assert.equal(versionReads(alwaysInFlight.map((s) => s.sql)), 2, "con 'always': tampoco")
    assert.equal(versionReads(alwaysInFlight.filter(reserve).map((s) => s.sql)), 1)

    // En frío, el carril de escritura NO espera la carga general (§2.9.3): hace la suya por la reserva.
    const cold = new CatalogCache({ revalidate: { everyMs: 60_000 }, now: () => tick })
    const loading = await observe(() => Promise.all([cold.view(), cold[WRITE_FRESH_VIEW](l)]))
    assert.equal(catalogReads(loading.filter((s) => !reserve(s)).map((s) => s.sql)), 3, 'una carga general')
    assert.equal(catalogReads(loading.filter(reserve).map((s) => s.sql)), 3, 'y la del carril de escritura, por la reserva')
    assert.equal(versionReads(loading.filter(reserve).map((s) => s.sql)), 1, 'que lee su propia versión')
  }).skip(skipMemory, MEMORY_WHY)

  test('CA-8 (driver) · C2.1/C2.2: grant { transaction } por la vista withWriteAuthorityPool con #checking o #loading del carril general en vuelo y el pool general agotado: entra en < 1 s', async ({ assert }) => {
    await driverCell(assert, 'checking', 'grant')
    await driverCell(assert, 'loading', 'grant')
  }).skip(skipMemory, MEMORY_WHY)

  test('CA-8 (driver) · C2.3: deny { transaction } (findPermission) por la vista con #checking o #loading en vuelo: entra en < 1 s', async ({ assert }) => {
    await driverCell(assert, 'checking', 'deny')
    await driverCell(assert, 'loading', 'deny')
  }).skip(skipMemory, MEMORY_WHY)

  test('CA-8 (driver) · C2.4: revoke { transaction } (el catálogo en fresco) por la vista con #loading en vuelo: entra en < 1 s', async ({ assert }) => {
    await driverCell(assert, 'loading', 'revoke')
  }).skip(skipMemory, MEMORY_WHY)

  test('CA-21(b) · cara false: un driver database que declara writeAuthorityPool: false y la opción encendida ⇒ UN aviso por manager raíz (nombra el driver y la opción; warnOnOptInSecurity: false lo calla), el catálogo de un grant por la primaria y la barrera por la reserva', async ({ assert }) => {
    const tree = memoryScopeTree()
    const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
    await tree.attach(org, APP_SCOPE)
    const withoutCapability = () => {
      const base = new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) })
      const view = Object.create(base)
      Object.defineProperty(view, 'capabilities', { value: Object.freeze({ ...base.capabilities, writeAuthorityPool: false }), enumerable: false })
      return view
    }
    const managerWith = (warn: boolean) =>
      new AuthorizationManager({
        default: 'database',
        drivers: { database: withoutCapability },
        holderTypes: { users: 'user' },
        scopes: { resolveChain: resolveChainFrom(tree) },
        warnOnOptInSecurity: warn,
        writeAuthorityPool: POOL,
      } as any)
    const manager = managerWith(true)
    const seen = observeStatements()
    const { warnings } = await capturingWarnings(async () => {
      await manager.grant({ type: 'users', uuid: uuidv7() }, 'org-editor', org)
      await manager.grant({ type: 'users', uuid: uuidv7() }, 'org-editor', org)
      await manager.forRequest().authorize({ type: 'users', uuid: uuidv7() }, 'docs:read', org)
    })
    seen.stop()
    const lane = warnings.filter((w) => w.includes('writeAuthorityPool'))
    assert.lengthOf(lane, 1, `un aviso por manager raíz: ${JSON.stringify(warnings)}`)
    assert.include(lane[0], "'database'")
    const catalog = seen.statements.filter((s) => /from\s+[`"]?authz_(permissions|roles|role_permissions)[`"]?/i.test(s.sql))
    assert.isAtLeast(catalog.length, 3, 'hubo carga del catálogo')
    assert.isFalse(catalog.some(reserve), `el catálogo de la escritura salió por la reserva: ${JSON.stringify(catalog.filter(reserve))}`)
    const barrier = seen.statements.filter((s) => /freeze_reason/.test(s.sql))
    assert.isAtLeast(barrier.length, 1)
    assert.isTrue(barrier.every(reserve), 'la barrera, por la reserva')
    const quiet = await capturingWarnings(() => managerWith(false).grant({ type: 'users', uuid: uuidv7() }, 'org-editor', org))
    assert.isEmpty(quiet.warnings.filter((w) => w.includes('writeAuthorityPool')), 'warnOnOptInSecurity: false lo calla')
  }).skip(skipMemory, MEMORY_WHY)

  test('el carril de escritura lee por la reserva derivada de la primaria actual (nunca por el knex de la primaria)', async ({ assert }) => {
    const cache = new CatalogCache()
    const l = lane()
    const seen = observeStatements()
    await cache[WRITE_VIEW](l)
    seen.stop()
    const name = writeLaneConnection(l)!
    assert.isAtLeast(seen.statements.length, 4, 'versión + tres tablas')
    assert.isTrue(seen.statements.every((s) => s.connection === name), JSON.stringify(seen.statements.map((s) => s.connection)))
  }).skip(skipMemory, MEMORY_WHY)
})
