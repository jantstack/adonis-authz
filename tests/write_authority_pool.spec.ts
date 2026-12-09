/**
 * **E3b · la reserva de conexiones para la autoridad de las escrituras (`writeAuthorityPool`)**: la opción, su
 * derivación y su identidad (CA-7, CA-10, CA-11, CA-12, CA-13, CA-15, CA-18, CA-19, CA-23 del plan de E3b).
 *
 * Cada bloque entra en el commit que trae su módulo (corrección MEDIO-4 del coordinador): en C1 solo la FORMA de la
 * opción (CA-18, lo que valida `defineConfig`), que no importa nada nuevo. En C2, la derivación y la identidad por nombre
 * (CA-10 por nombre, CA-11 por nombre, CA-13(c, d), CA-15, el defecto de CA-18), sobre `writeLaneConnection` directamente.
 */
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { defineConfig } from '../src/define_config.js'
import { AuthorizationManager } from '../src/manager.js'
import { DatabaseAuthorizationDriver } from '../src/drivers/database_driver.js'
import { Container } from '@adonisjs/fold'
import AuthzProvider from '../providers/authz_provider.js'
import { deriveWriteAuthorityConfig, writeAuthorityPoolFrom, writeLaneConnection } from '../src/shared/write_authority_pool.js'
import { CatalogCache, WRITE_FRESH_VIEW, WRITE_VIEW } from '../src/catalog/catalog_cache.js'
import { syncAuthzCatalog } from '../src/catalog/catalog.js'
import {
  capturingWarnings,
  closeReserves,
  E3B_CATALOG,
  ENGINE,
  frozenScratch,
  knexOf,
  observeStatements,
  RESERVE_MARK,
  reserveNames,
  resetAuthority,
  sleep,
  suitePrimaryConfig,
  withFilePrimary,
  withOwnPrimary,
} from './helpers/write_authority.js'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { v7 as uuidv7 } from 'uuid'
import { RelationsManager } from '../src/relations/manager.js'
import { DatabaseRelationsDriver } from '../src/drivers/database_relations_driver.js'
import { contractDenyRelationsConfig } from '../src/testing/relations_contract.js'
import { sqlScopeOutbox } from '../src/scope_outbox.js'
import { memoryScopeTree, resolveChainFrom } from '../src/testing/main.js'
import { APP_SCOPE } from '../src/types.js'
import type { ScopeRef } from '../src/types.js'
import type { AuthorizationConfig } from '../src/define_config.js'

function baseConfig(extra: Record<string, unknown> = {}) {
  return {
    default: 'database',
    drivers: { database: () => new DatabaseAuthorizationDriver() },
    holderTypes: { users: 'user' },
    warnOnOptInSecurity: false,
    ...extra,
  } as any
}

/** 500 `E_AUTHZ_CONFIG` que habla de la OPCIÓN (no el «la clave no existe» de una clave desconocida en la raíz). */
function assertOptionRejected(assert: any, fn: () => unknown, label: string) {
  let caught: any = null
  try {
    fn()
  } catch (error) {
    caught = error
  }
  assert.isNotNull(caught, `${label}: tenía que ser 500 E_AUTHZ_CONFIG`)
  assert.equal(caught.code, 'E_AUTHZ_CONFIG', `${label}: ${caught?.message}`)
  assert.equal(caught.status, 500, label)
  assert.include(caught.message, 'writeAuthorityPool', label)
  assert.notInclude(caught.message, "la clave 'writeAuthorityPool' en la raíz no existe", `${label}: la clave tiene que existir`)
}

test.group('E3b · CA-18 · la forma de writeAuthorityPool (defineConfig y el constructor del manager)', () => {
  test('se aceptan { max } y { max, acquireTimeoutMs } bajo el techo; el config sale TAL CUAL (misma referencia, sin mutar)', ({ assert }) => {
    for (const [option, freezeTimeoutMs] of [
      [{ max: 2 }, undefined],
      [{ max: 1 }, undefined],
      [{ max: 32, acquireTimeoutMs: 4999 }, undefined],
      [{ max: 4, acquireTimeoutMs: 999 }, 1000],
      [{ max: 4, acquireTimeoutMs: 4999 }, 8000],
    ] as const) {
      const config = baseConfig({ writeAuthorityPool: option, ...(freezeTimeoutMs === undefined ? {} : { freezeTimeoutMs }) })
      const copy = JSON.parse(JSON.stringify(config.writeAuthorityPool))
      assert.strictEqual(defineConfig(config), config, `${JSON.stringify(option)}: defineConfig devuelve la misma referencia`)
      assert.deepEqual(config.writeAuthorityPool, copy, `${JSON.stringify(option)}: no se escribe ningún defecto en el config del consumidor`)
      new AuthorizationManager(config)
    }
  })

  test('max fuera de 1..32 o no entero, acquireTimeoutMs no entero, < 1 o ≥ min(freezeTimeoutMs, 5000), o una clave de más ⇒ 500 E_AUTHZ_CONFIG que nombra la opción', ({ assert }) => {
    const cases: Array<[string, unknown, number | undefined]> = [
      ['max 1.5', { max: 1.5 }, undefined],
      ['max 0', { max: 0 }, undefined],
      ['max 33', { max: 33 }, undefined],
      ['max -1', { max: -1 }, undefined],
      ["max '2'", { max: '2' }, undefined],
      ['sin max', { acquireTimeoutMs: 100 }, undefined],
      ['acquire 0', { max: 2, acquireTimeoutMs: 0 }, undefined],
      ['acquire -5', { max: 2, acquireTimeoutMs: -5 }, undefined],
      ['acquire 1.5', { max: 2, acquireTimeoutMs: 1.5 }, undefined],
      ['acquire = 5000 (techo por defecto)', { max: 2, acquireTimeoutMs: 5000 }, undefined],
      ['acquire = freezeTimeoutMs', { max: 2, acquireTimeoutMs: 1000 }, 1000],
      ['acquire > freezeTimeoutMs', { max: 2, acquireTimeoutMs: 1200 }, 1000],
      ['acquire = 5000 con freezeTimeoutMs 8000 (el lease manda)', { max: 2, acquireTimeoutMs: 5000 }, 8000],
      ['clave desconocida', { max: 2, min: 1 }, undefined],
      ['replicas', { max: 2, replicas: {} }, undefined],
    ]
    for (const [label, option, freezeTimeoutMs] of cases) {
      const config = baseConfig({ writeAuthorityPool: option, ...(freezeTimeoutMs === undefined ? {} : { freezeTimeoutMs }) })
      assertOptionRejected(assert, () => defineConfig(config), `defineConfig · ${label}`)
      assertOptionRejected(assert, () => new AuthorizationManager(config), `constructor · ${label}`)
    }
  })

  test('la opción NO es un cliente: una transacción, un QueryClient, una función, true o null ⇒ 500 E_AUTHZ_CONFIG', async ({ assert }) => {
    const trx = await db.transaction()
    try {
      const cases: Array<[string, unknown]> = [
        ['transacción de Lucid', trx],
        ['QueryClient', db.connection()],
        ['función', () => ({ max: 2 })],
        ['true', true],
        ['null', null],
        ['número', 2],
        ['array', [2]],
        ['instancia de otra clase', new (class Reserva { max = 2 })()],
      ]
      for (const [label, option] of cases) {
        assertOptionRejected(assert, () => defineConfig(baseConfig({ writeAuthorityPool: option })), `defineConfig · ${label}`)
      }
    } finally {
      await trx.rollback()
    }
  })
})

/* ════════════════════════════════════════════════════════════════════════
 * C2 · derivación e identidad (`src/shared/write_authority_pool.ts`)
 * ════════════════════════════════════════════════════════════════════════ */

/** El 500 de la reserva: `E_AUTHZ_CONFIG`, nombra la opción y, si se pide, el origen. */
function assertReserveRejected(assert: any, fn: () => unknown, label: string, origin?: string) {
  let caught: any = null
  try {
    fn()
  } catch (error) {
    caught = error
  }
  assert.isNotNull(caught, `${label}: tenía que ser 500 E_AUTHZ_CONFIG`)
  assert.equal(caught?.code, 'E_AUTHZ_CONFIG', `${label}: ${caught?.message}`)
  assert.equal(caught?.status, 500, label)
  assert.include(caught.message, 'writeAuthorityPool', label)
  if (origin !== undefined) assert.include(caught.message, `'${origin}'`, `${label}: nombra el origen`)
  return caught
}

/** Copia profunda que conserva las funciones POR REFERENCIA (para comparar la config de origen antes y después). */
function snapshot(value: any): any {
  if (typeof value === 'function' || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(snapshot)
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, snapshot(v)]))
}

const LANE = { max: 3, acquireTimeoutMs: 4000 }

test.group('E3b · CA-13(c, d) · la derivación de la config de la reserva (pura, sin base)', () => {
  test('(d) el pool efectivo es min: 0, max, acquireTimeoutMillis y el afterCreate del origen (===); el resto del pool y de la raíz se conserva', ({ assert }) => {
    const afterCreate = (_conn: unknown, done: (e: unknown, c: unknown) => void) => done(null, _conn)
    const origin = {
      client: 'pg',
      connection: { host: 'h', user: 'u', password: 'p', database: 'd' },
      pool: { min: 2, max: 10, afterCreate, idleTimeoutMillis: 1234, acquireTimeoutMillis: 60_000 },
      searchPath: ['e3b'],
      debug: false,
    }
    const derived = deriveWriteAuthorityConfig(origin, LANE)
    assert.deepEqual(derived.pool, { min: 0, max: 3, acquireTimeoutMillis: 4000, afterCreate, idleTimeoutMillis: 1234 })
    assert.strictEqual(derived.pool.afterCreate, afterCreate, 'el afterCreate del origen, por referencia')
    assert.deepEqual(derived.connection, origin.connection)
    assert.deepEqual(derived.searchPath, ['e3b'])
    assert.equal(derived.client, 'pg')
    assert.isFalse(Object.hasOwn(derived, 'replicas'))
    assert.notStrictEqual(derived, origin, 'nunca el mismo objeto')
    assert.notStrictEqual(derived.pool, origin.pool, 'nunca el mismo pool')
  })

  test('(b, puro) con replicas: la conexión de escritura fusionada sobre la principal (o tal cual si es cadena), el pool de replicas.write fusionado, y la config SIN replicas', ({ assert }) => {
    const write = { host: 'primaria', port: 5433 }
    const origin = {
      client: 'pg',
      connection: { host: 'x', user: 'u', password: 'p', database: 'd' },
      replicas: { write: { connection: write, pool: { max: 7, idleTimeoutMillis: 9 } }, read: { connection: [{ host: 'replica' }] } },
      pool: { min: 1, max: 4 },
    }
    const derived = deriveWriteAuthorityConfig(origin, LANE)
    assert.isFalse(Object.hasOwn(derived, 'replicas'), 'la reserva no tiene replicas')
    assert.deepEqual(derived.connection, { host: 'primaria', port: 5433, user: 'u', password: 'p', database: 'd' })
    assert.deepEqual(derived.pool, { min: 0, max: 3, acquireTimeoutMillis: 4000, idleTimeoutMillis: 9 })
    const asString = deriveWriteAuthorityConfig({ ...origin, replicas: { ...origin.replicas, write: { connection: 'postgres://primaria/d' } } }, LANE)
    assert.equal(asString.connection, 'postgres://primaria/d')
    const rootString = deriveWriteAuthorityConfig({ ...origin, connection: 'postgres://x/d' }, LANE)
    assert.deepEqual(rootString.connection, write)
  })

  test('R1 (ronda de cierre) · la config derivada NO comparte con el origen ningún objeto de conexión (copia en profundidad; las funciones, por referencia): mutar el origen en el sitio después de derivar no cambia la reserva', ({ assert }) => {
    const typeCast = () => null
    const ssl = { rejectUnauthorized: true, ca: ['a'] }
    const origin: any = { client: 'pg', connection: { host: 'h', database: 'a', ssl, typeCast }, pool: { min: 1, max: 4 } }
    const derived = deriveWriteAuthorityConfig(origin, LANE)
    assert.notStrictEqual(derived.connection, origin.connection, 'la conexión, nunca el mismo objeto')
    assert.notStrictEqual(derived.connection.ssl, ssl, 'ni sus objetos anidados')
    assert.notStrictEqual(derived.connection.ssl.ca, ssl.ca, 'ni sus listas')
    assert.strictEqual(derived.connection.typeCast, typeCast, 'las funciones, por referencia')
    origin.connection.database = 'b'
    ssl.ca.push('b')
    assert.equal(derived.connection.database, 'a')
    assert.deepEqual(derived.connection.ssl.ca, ['a'])
    const withReplicas = deriveWriteAuthorityConfig({ ...origin, replicas: { write: { connection: { host: 'w', ssl } } } }, LANE)
    assert.notStrictEqual(withReplicas.connection.ssl, ssl, 'con replicas.write, tampoco')
  })

  test('(c) la config de origen sale INTACTA (deepEqual antes y después, funciones por referencia; también congelada) y el nombre de la reserva no lleva usuario, contraseña, host ni base', async ({ assert }) => {
    const afterCreate = () => {}
    const origin = {
      client: 'pg',
      connection: { host: 'host-secreto', user: 'usuario-secreto', password: 'clave-secreta', database: 'base-secreta' },
      replicas: { write: { connection: { host: 'host-secreto' } }, read: { connection: [{ host: 'replica' }] } },
      pool: { min: 2, max: 10, afterCreate },
    }
    const before = snapshot(origin)
    deriveWriteAuthorityConfig(origin, LANE)
    assert.deepEqual(origin, before)
    const deepFreeze = (o: any): any => {
      if (o && typeof o === 'object') Object.values(Object.freeze(o)).forEach(deepFreeze)
      return o
    }
    deriveWriteAuthorityConfig(deepFreeze(snapshot(origin)), LANE)

    await withFilePrimary(async (name) => {
      const lane = writeAuthorityPoolFrom({ max: 2 }, undefined)!
      const reserve = writeLaneConnection(lane)!
      assert.match(reserve, new RegExp(`^${name}${RESERVE_MARK}\\d+$`))
      for (const secret of ['primary.sqlite', 'authz-e3b-primary', 'usuario', 'clave']) assert.notInclude(reserve, secret)
    })
  })
})

test.group('E3b · CA-15(a) · :memory: por lista blanca (pura, sin base)', () => {
  test('SQLite solo con un fichero: :memory: en cualquier forma, vacío, sin nombre, cadena o función ⇒ 500 E_AUTHZ_CONFIG; un fichero (también «memory» o mode=rw) y pg/mysql2 se aceptan', ({ assert }) => {
    const rejected: Array<[string, any]> = []
    for (const client of ['sqlite', 'sqlite3', 'better-sqlite3']) {
      for (const filename of [':memory:', ':MEMORY:', '', undefined, null, 'file::memory:', 'FILE::Memory:', 'file::memory:?cache=shared', 'file:x?mode=memory', 'file:x?cache=shared&mode=memory', 'file:x?MODE=Memory']) {
        rejected.push([`${client} · filename ${JSON.stringify(filename)}`, { client, connection: { filename } }])
      }
      rejected.push([`${client} · connection cadena`, { client, connection: '/tmp/x.sqlite' }])
      rejected.push([`${client} · connection función`, { client, connection: () => ({ filename: '/tmp/x.sqlite' }) }])
      rejected.push([`${client} · sin connection`, { client }])
    }
    for (const url of [':memory:', ':Memory:', '', undefined, null, 'file::memory:', 'file::memory:?cache=shared', 'file:x?mode=memory']) {
      rejected.push([`libsql · url ${JSON.stringify(url)}`, { client: 'libsql', connection: { url } }])
    }
    rejected.push(['libsql · un filename no cuenta (lee url)', { client: 'libsql', connection: { filename: '/tmp/x.sqlite' } }])
    for (const [label, origin] of rejected) {
      assertReserveRejected(assert, () => deriveWriteAuthorityConfig({ ...origin, pool: { min: 1, max: 1 } }, LANE, 'primaria'), label, 'primaria')
    }
    const accepted: Array<[string, any]> = [
      ['better-sqlite3 · /tmp/memory.sqlite', { client: 'better-sqlite3', connection: { filename: '/tmp/memory.sqlite' } }],
      ['sqlite3 · file:data.db?mode=rw', { client: 'sqlite3', connection: { filename: 'file:data.db?mode=rw' } }],
      ['sqlite · memory', { client: 'sqlite', connection: { filename: 'memory' } }],
      ['libsql · url de fichero', { client: 'libsql', connection: { url: 'file:/tmp/x.db' } }],
      ['pg · cadena', { client: 'pg', connection: 'postgres://h/d' }],
      ['pg · función', { client: 'pg', connection: () => ({ host: 'h' }) }],
      ['mysql2 · objeto', { client: 'mysql2', connection: { host: 'h', database: ':memory:' } }],
    ]
    for (const [label, origin] of accepted) {
      const derived = deriveWriteAuthorityConfig(origin, LANE)
      assert.equal(derived.pool.min, 0, label)
    }
  })
})

test.group('E3b · CA-18 · el defecto de acquireTimeoutMs (calculado, nunca escrito en el config)', () => {
  test('sin opción no hay reserva; el defecto es floor(0,8 × min(freezeTimeoutMs ?? 5000, 5000)): 4000 por defecto, 800 con freezeTimeoutMs 1000, 4000 con 8000; un valor explícito se guarda como explícito', ({ assert }) => {
    assert.isUndefined(writeAuthorityPoolFrom(undefined, undefined), 'apagada: no hay carril')
    assert.isUndefined(writeAuthorityPoolFrom(undefined, 1000))
    const option = { max: 2 }
    const byDefault = writeAuthorityPoolFrom(option, undefined)!
    assert.equal(byDefault.max, 2)
    assert.equal(byDefault.acquireTimeoutMs, 4000)
    assert.isFalse(byDefault.explicitAcquire)
    assert.deepEqual(option, { max: 2 }, 'el defecto no se escribe en la opción del consumidor')
    assert.equal(writeAuthorityPoolFrom({ max: 2 }, 1000)!.acquireTimeoutMs, 800)
    assert.equal(writeAuthorityPoolFrom({ max: 2 }, 8000)!.acquireTimeoutMs, 4000)
    const explicit = writeAuthorityPoolFrom({ max: 4, acquireTimeoutMs: 999 }, 1000)!
    assert.equal(explicit.acquireTimeoutMs, 999)
    assert.isTrue(explicit.explicitAcquire)
    assertReserveRejected(assert, () => writeAuthorityPoolFrom({ max: 2, acquireTimeoutMs: 1000 }, 1000), 'el builder valida igual que defineConfig')
    assertReserveRejected(assert, () => writeAuthorityPoolFrom(db.connection(), undefined), 'un cliente no es la opción')
  })
})

test.group('E3b · CA-10 · la identidad de la reserva por nombre (writeLaneConnection, sin escribir)', () => {
  test('nombre <origen>~authz-write-authority~<n> registrado en Lucid con la config derivada; el mismo carril (o otro con la misma clave) da el mismo nombre; con otro max, otra reserva y UN aviso', async ({ assert }) => {
    await withFilePrimary(async (origin, filename) => {
      assert.isUndefined(writeLaneConnection(undefined), 'sin carril no hay nombre (el comportamiento de hoy)')
      const manager = (db as any).manager
      const lane = writeAuthorityPoolFrom({ max: 2 }, undefined)!
      const { value: name, warnings } = await capturingWarnings(() => writeLaneConnection(lane)!)
      assert.deepEqual(warnings, [])
      assert.match(name, new RegExp(`^${origin}${RESERVE_MARK}\\d+$`))
      assert.isTrue(manager.has(name))
      const config = manager.get(name).config
      assert.deepEqual(config.connection, { filename })
      assert.equal(config.pool.min, 0)
      assert.equal(config.pool.max, 2)
      assert.equal(config.pool.acquireTimeoutMillis, 4000)
      assert.isFalse(manager.isConnected(name), 'min: 0 y conexión perezosa: derivar no abre nada')
      assert.equal(writeLaneConnection(lane), name, 'el mismo carril, el mismo nombre')
      assert.equal(writeLaneConnection(writeAuthorityPoolFrom({ max: 2 }, undefined)), name, 'otro carril con la misma clave comparte la reserva')
      const other = await capturingWarnings(() => writeLaneConnection(writeAuthorityPoolFrom({ max: 4 }, undefined))!)
      assert.notEqual(other.value, name, 'otro max: otra reserva')
      assert.equal(manager.get(other.value).config.pool.max, 4)
      assert.lengthOf(other.warnings, 1, 'dos tamaños de reserva para la misma conexión: un aviso')
      assert.include(other.warnings[0], 'writeAuthorityPool')
      assert.include(other.warnings[0], `'${origin}'`)
      const again = await capturingWarnings(() => writeLaneConnection(writeAuthorityPoolFrom({ max: 4 }, undefined)))
      assert.deepEqual(again.warnings, [], 'el aviso es uno, no uno por uso')
    })
  })

  test('(e) un consumidor ya registró <origen>~authz-write-authority~0 apuntando a otra base: la reserva toma otro nombre y su config es la del origen', async ({ assert }) => {
    await withFilePrimary(async (origin, filename) => {
      const manager = (db as any).manager
      const foreign = { client: 'better-sqlite3', connection: { filename: `${filename}.ajena` }, useNullAsDefault: true }
      manager.add(`${origin}${RESERVE_MARK}0`, foreign)
      const name = writeLaneConnection(writeAuthorityPoolFrom({ max: 2 }, undefined))!
      assert.notEqual(name, `${origin}${RESERVE_MARK}0`)
      assert.strictEqual(manager.get(`${origin}${RESERVE_MARK}0`).config, foreign, 'la del consumidor no se toca')
      assert.deepEqual(manager.get(name).config.connection, { filename }, 'la reserva lee la base del ORIGEN')
    })
  })

  test('(a, b) patch() del origen, o release + add con otra base: se RE-DERIVA (nombre nuevo, config nueva) y la reserva vieja se cierra y se suelta', async ({ assert }) => {
    await withFilePrimary(async (origin, filename) => {
      const manager = (db as any).manager
      const lane = writeAuthorityPoolFrom({ max: 2 }, undefined)!
      const first = writeLaneConnection(lane)!
      const patched = { ...manager.get(origin).config, connection: { filename: `${filename}.patch` } }
      manager.patch(origin, patched)
      const second = writeLaneConnection(lane)!
      assert.notEqual(second, first, 'patch: otro nombre')
      assert.deepEqual(manager.get(second).config.connection, { filename: `${filename}.patch` })
      await new Promise((resolve) => setImmediate(resolve))
      assert.isFalse(manager.has(first), 'la reserva vieja se suelta')
      await manager.release(origin)
      manager.add(origin, { ...patched, connection: { filename: `${filename}.otra` } })
      const third = writeLaneConnection(lane)!
      assert.notEqual(third, second, 'release + add: otro nombre')
      assert.deepEqual(manager.get(third).config.connection, { filename: `${filename}.otra` })
      await new Promise((resolve) => setImmediate(resolve))
      assert.isFalse(manager.has(second))
      assert.equal(writeLaneConnection(lane), third, 'sin cambios, el mismo nombre')
    })
  })

  test('(c) el origen se RE-LEE en cada uso: cambiar db.primaryConnectionName da una reserva del nuevo origen', async ({ assert }) => {
    await withFilePrimary(async (first) => {
      const lane = writeAuthorityPoolFrom({ max: 2 }, undefined)!
      assert.match(writeLaneConnection(lane)!, new RegExp(`^${first}${RESERVE_MARK}`))
      await withFilePrimary(async (second, filename) => {
        const name = writeLaneConnection(lane)!
        assert.match(name, new RegExp(`^${second}${RESERVE_MARK}`))
        assert.deepEqual((db as any).manager.get(name).config.connection, { filename })
      })
      assert.match(writeLaneConnection(lane)!, new RegExp(`^${first}${RESERVE_MARK}`))
    })
  })

  test('CA-11 (nombre) · el origen soltado o la reserva soltada por otro ⇒ 500 E_AUTHZ_CONFIG que nombra el origen y la opción, sin caer al pool general', async ({ assert }) => {
    await withFilePrimary(async (origin) => {
      const manager = (db as any).manager
      const lane = writeAuthorityPoolFrom({ max: 2 }, undefined)!
      const name = writeLaneConnection(lane)!
      await manager.release(name)
      assertReserveRejected(assert, () => writeLaneConnection(lane), 'reserva soltada', origin)
      const config = manager.get(origin).config
      await manager.release(origin)
      assertReserveRejected(assert, () => writeLaneConnection(lane), 'origen soltado', origin)
      manager.add(origin, config)
    })
  })

  test('CA-15(b) · el contenedor deriva al resolver authz.manager SOLO con la opción: apagada no cambia db.manager.connections; encendida, en :memory: es 500 E_AUTHZ_CONFIG y en un motor de fichero o servidor registra UNA reserva sin conectarla', async ({ assert }) => {
    const manager = (db as any).manager
    const keys = () => [...manager.connections.keys()].sort()
    const resolve = async (config: any) => {
      const container = new Container()
      const app = { container, config: { get: (key: string) => (key === 'authorization' ? config : undefined) } }
      new AuthzProvider(app as any).register()
      return container.make('authz.manager')
    }
    const before = keys()
    await resolve(baseConfig())
    assert.deepEqual(keys(), before, 'apagada: ni una conexión nueva al resolver')
    if (ENGINE === 'sqlite') {
      let caught: any = null
      try {
        await resolve(baseConfig({ writeAuthorityPool: { max: 2 } }))
      } catch (error) {
        caught = error
      }
      assert.equal(caught?.code, 'E_AUTHZ_CONFIG', String(caught?.message))
      assert.include(caught.message, 'writeAuthorityPool')
      assert.include(caught.message, ':memory:')
      assert.deepEqual(keys(), before, ':memory: no registra nada')
    } else {
      await resolve(baseConfig({ writeAuthorityPool: { max: 2 } }))
      const added = keys().filter((k) => !before.includes(k))
      assert.isAtMost(added.length, 1)
      const name = reserveNames().find((k) => k.startsWith(`${db.primaryConnectionName}${RESERVE_MARK}`))
      assert.isDefined(name, 'la reserva de la primaria existe')
      assert.isFalse(manager.isConnected(name!), 'derivar no conecta')
    }
  })
})

/* ════════════════════════════════════════════════════════════════════════
 * C3 · la barrera, el lease y `freezeStatus` por la reserva (con escrituras)
 * ════════════════════════════════════════════════════════════════════════ */

const SERVER = ENGINE === 'pg' || ENGINE === 'mysql'
const POOL = { max: 2 }

/** Un manager de roles `database` sobre un árbol en memoria, con la opción encendida (o la que se pase). */
async function rolesOn(extra: Record<string, unknown> = {}) {
  const tree = memoryScopeTree()
  const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
  await tree.attach(org, APP_SCOPE)
  const manager = new AuthorizationManager({
    default: 'database',
    drivers: { database: () => new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) }) },
    holderTypes: { users: 'user' },
    scopes: { resolveChain: resolveChainFrom(tree) },
    warnOnOptInSecurity: false,
    writeAuthorityPool: POOL,
    ...extra,
  } as any)
  return { manager, org, grant: (options?: unknown) => manager.grant({ type: 'users', uuid: uuidv7() }, 'org-editor', org, options as any) }
}

function relationsOn(extra: Record<string, unknown> = {}) {
  const rc = contractDenyRelationsConfig()
  const manager = new RelationsManager(new DatabaseRelationsDriver(rc, { transactionalWrites: true } as any), rc, {
    driverName: 'database',
    writeAuthorityPool: POOL,
    ...extra,
  } as any)
  const partition: ScopeRef = { type: 'unit', uuid: uuidv7() }
  return { manager, relate: (options?: unknown) => manager.relate({ type: 'user', uuid: uuidv7() } as any, 'viewer', { type: 'document', id: uuidv7() } as any, partition, options as any) }
}

/** Las lecturas de la fila del freeze (la barrera, `freezeStatus`) que vio el observador. */
function freezeReads(statements: Array<{ connection: string; sql: string }>) {
  return statements.filter((s) => /^select/i.test(s.sql) && /freeze_reason/.test(s.sql))
}

async function caught(fn: () => Promise<unknown>): Promise<any> {
  try {
    await fn()
    return null
  } catch (error) {
    return error
  }
}

test.group('E3b · C3 · la barrera del freeze y su lease por la reserva', (group) => {
  group.each.setup(async () => {
    await resetAuthority()
    return async () => {
      await closeReserves()
      await resetAuthority()
    }
  })

  test('CA-7(a) · unas opciones de escritura con «lane» o «writeAuthorityPool» de más no cambian el knex de la barrera: sigue siendo la reserva del manager', async ({ assert }) => {
    const roles = await rolesOn()
    const relations = relationsOn()
    const mine = writeLaneConnection(writeAuthorityPoolFrom(POOL, undefined))!
    const foreign = writeAuthorityPoolFrom({ max: 7 }, undefined)
    const smuggled = { lane: foreign, writeAuthorityPool: { max: 9 } }
    const seen = observeStatements()
    const trx = await db.transaction()
    try {
      await roles.grant({ transaction: trx, ...smuggled })
      await relations.relate({ transaction: trx, ...smuggled })
    } finally {
      await trx.rollback()
      seen.stop()
    }
    const reads = freezeReads(seen.statements)
    assert.lengthOf(reads, 2, `una barrera por escritura: ${JSON.stringify(reads)}`)
    assert.isTrue(reads.every((s) => s.connection === mine), `la barrera, por la reserva del manager (${mine}): ${JSON.stringify(reads)}`)
    assert.isFalse(reserveNames().some((n) => (db as any).manager.get(n)?.config?.pool?.max === 7), 'el carril de las opciones no se derivó')
    void foreign
  }).skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')

  test('CA-7(b, c) · ni index.ts ni los exports del paquete sacan el carril (WriteAuthorityPool, writeLaneConnection, el módulo); el tipo público de la opción es { max: number; acquireTimeoutMs?: number }', async ({ assert }) => {
    const root = new URL('../', import.meta.url)
    const index = readFileSync(new URL('index.ts', root), 'utf8')
    for (const name of ['write_authority_pool', 'WriteAuthorityPool', 'writeLaneConnection', 'writeAuthorityPoolFrom', 'deriveWriteAuthorityConfig', 'WRITE_VIEW']) {
      assert.notInclude(index, name, `index.ts no exporta ${name}`)
    }
    const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
    assert.notInclude(JSON.stringify(pkg.exports), 'write_authority_pool', 'ningún subpath de exports lleva al módulo del carril')
    const mod = await import('../index.js')
    for (const name of ['WriteAuthorityPool', 'writeLaneConnection', 'writeAuthorityPoolFrom']) assert.notProperty(mod, name)
    type Option = NonNullable<AuthorizationConfig['writeAuthorityPool']>
    type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
    const shape: Same<Option, { max: number; acquireTimeoutMs?: number }> = true
    assert.isTrue(shape)
  })

  test('CA-10(a) · PG: patch() del origen con un afterCreate que fija search_path a un esquema CONGELADO: la siguiente escritura es 503 E_AUTHZ_FROZEN (se re-derivó) y la reserva vieja queda cerrada y suelta', async ({ assert }) => {
    await db.rawQuery('DROP SCHEMA IF EXISTS e3b_otro CASCADE')
    await db.rawQuery('CREATE SCHEMA e3b_otro')
    await db.rawQuery('CREATE TABLE e3b_otro.authz_catalog_version (LIKE public.authz_catalog_version INCLUDING ALL)')
    await db.rawQuery('INSERT INTO e3b_otro.authz_catalog_version SELECT * FROM public.authz_catalog_version')
    await db.rawQuery(`UPDATE e3b_otro.authz_catalog_version SET freeze_reason = 'esquema congelado', freeze_holder = 'operator:1:e3b0', freeze_until_ms = NULL WHERE id = 2`)
    try {
      await withOwnPrimary(suitePrimaryConfig(), async (origin) => {
        const roles = await rolesOn()
        await roles.grant()
        const warm = reserveNames().find((n) => n.startsWith(`${origin}${RESERVE_MARK}`))!
        assert.isTrue((db as any).manager.isConnected(warm), 'la reserva vieja está caliente')
        const config: any = (db as any).manager.get(origin).config
        ;(db as any).manager.patch(origin, {
          ...config,
          pool: { ...config.pool, afterCreate: (conn: any, done: any) => conn.query('SET search_path TO e3b_otro, public', (e: unknown) => done(e, conn)) },
        })
        const error = await caught(() => roles.grant())
        assert.equal(error?.code, 'E_AUTHZ_FROZEN', `tras el patch la barrera lee el esquema congelado: ${error?.message}`)
        assert.isFalse((db as any).manager.has(warm), 'la reserva vieja se cerró y se soltó')
      })
    } finally {
      await db.rawQuery('DROP SCHEMA IF EXISTS e3b_otro CASCADE')
    }
  }).skip(ENGINE !== 'pg', 'solo PG (esquemas); la variante MySQL con USE en afterCreate no se intenta: ver el informe')

  test('CA-10(b) · release + add del origen con OTRA base congelada: 503 E_AUTHZ_FROZEN (la reserva se re-derivó de la base nueva)', async ({ assert }) => {
    const scratch = await frozenScratch()
    try {
      await withOwnPrimary(suitePrimaryConfig(), async (origin) => {
        const roles = await rolesOn()
        const relations = relationsOn()
        await roles.grant()
        await relations.relate()
        await (db as any).manager.release(origin)
        ;(db as any).manager.add(origin, scratch.config)
        for (const [label, write] of [['grant', () => roles.grant()], ['relate', () => relations.relate()]] as const) {
          const error = await caught(write)
          assert.equal(error?.code, 'E_AUTHZ_FROZEN', `${label}: ${error?.message}`)
        }
      })
    } finally {
      await scratch.drop()
    }
  }).skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')

  test('CA-10(c) · cambiar db.primaryConnectionName a otra conexión (una base congelada): la barrera sale por una reserva del NUEVO origen', async ({ assert }) => {
    const scratch = await frozenScratch()
    try {
      const roles = await rolesOn()
      await roles.grant()
      await withOwnPrimary(scratch.config, async (origin) => {
        const seen = observeStatements()
        const error = await caught(() => roles.grant())
        seen.stop()
        assert.equal(error?.code, 'E_AUTHZ_FROZEN', String(error?.message))
        const reads = freezeReads(seen.statements)
        assert.isAtLeast(reads.length, 1)
        assert.isTrue(reads.every((s) => s.connection.startsWith(`${origin}${RESERVE_MARK}`)), JSON.stringify(reads))
      })
    } finally {
      await scratch.drop()
    }
  }).skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')

  test('CA-10(d) · el titular de un freeze vivo, con el origen cambiado por patch a otra base: la renovación no escribe nunca en la vieja, y una escritura en la base nueva congelada no entra', async ({ assert }) => {
    const scratch = await frozenScratch()
    const suite = db.connection(db.primaryConnectionName)
    try {
      await withOwnPrimary(suitePrimaryConfig(), async (origin) => {
        const holder = await rolesOn()
        const token = await holder.manager.freeze('lease E3b (d)', { leaseMs: 600 })
        await sleep(300)
        const config: any = (db as any).manager.get(origin).config
        ;(db as any).manager.patch(origin, { ...scratch.config })
        const before: any = await suite.from('authz_catalog_version').where('id', 2).first()
        await sleep(900)
        const after: any = await suite.from('authz_catalog_version').where('id', 2).first()
        assert.equal(String(after.freeze_until_ms), String(before.freeze_until_ms), 'la renovación no escribió en la base vieja')
        assert.equal(Number(after.freeze_fence), token.fence)
        const error = await caught(() => relationsOn().relate())
        assert.equal(error?.code, 'E_AUTHZ_FROZEN', `la base nueva está congelada: ${error?.message}`)
        ;(db as any).manager.patch(origin, config)
      })
    } finally {
      await scratch.drop()
    }
  })
    .skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')
    .timeout(20_000)

  test('CA-10(e) · un consumidor ya registró <origen>~authz-write-authority~0 apuntando a otra base (congelada): la reserva toma otro nombre y la escritura lee la base correcta (entra)', async ({ assert }) => {
    const scratch = await frozenScratch()
    try {
      await withOwnPrimary(suitePrimaryConfig(), async (origin) => {
        ;(db as any).manager.add(`${origin}${RESERVE_MARK}0`, scratch.config)
        const roles = await rolesOn()
        await roles.grant()
        assert.notEqual(writeLaneConnection(writeAuthorityPoolFrom(POOL, undefined)), `${origin}${RESERVE_MARK}0`)
      })
    } finally {
      await scratch.drop()
    }
  }).skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')

  /**
   * **R1 (ronda de cierre, H-1 del tester).** El consumidor muta EN EL SITIO el objeto de config de la primaria (otra
   * base, congelada) y llama a `patch()` con el MISMO objeto: Lucid reconecta la primaria contra la base nueva y conserva
   * nodo y objeto. Es el caso donde la identidad por la conexión VIVA del nodo es la ÚNICA defensa: nodo y config son los
   * de la derivación (la identidad por nodo/config no ve nada) y la propiedad `connection` se REASIGNA (así ni compartir
   * el objeto anidado con la reserva lo taparía).
   */
  /**
   * **R2 (segunda ronda de cierre, MEDIO del re-ataque).** La primaria YA está conectada a una base congelada; el
   * consumidor muta en el sitio su objeto de config hacia la base de la suite (libre) SIN `patch()`: la primaria sigue en
   * la congelada (knex copió la conexión al conectar). La reserva se deriva DESPUÉS por primera vez. Es el caso donde
   * derivar de la conexión VIVA es la ÚNICA defensa: no hay re-derivación (es la primera), así que la identidad no entra.
   */
  test('CA-10(g) · R2: primaria conectada a una base congelada, su config mutada en el sitio SIN patch() hacia otra base y la reserva derivada después: las escrituras con { transaction } dan E_AUTHZ_FROZEN como apagada y freezeStatus ve el freeze', async ({ assert }) => {
    const scratch = await frozenScratch()
    try {
      const own: any = { ...(scratch.config as any) }
      own.connection = { ...own.connection }
      const free = { ...(suitePrimaryConfig() as any).connection }
      await withOwnPrimary(own, async (origin) => {
        await db.connection(origin).rawQuery('select 1')
        own.connection = free
        assert.strictEqual((db as any).manager.get(origin).config, own, 'sin patch(): el nodo conserva el mismo objeto, ya mutado')
        const off = { roles: await rolesOn({ writeAuthorityPool: undefined }), relations: relationsOn({ writeAuthorityPool: undefined }) }
        const on = { roles: await rolesOn(), relations: relationsOn() }
        for (const [face, rig] of [['apagada', off], ['encendida', on]] as const) {
          for (const [label, write] of [['grant', (o: unknown) => rig.roles.grant(o)], ['relate', (o: unknown) => rig.relations.relate(o)]] as const) {
            const trx = await db.transaction()
            try {
              const error = await caught(() => write({ transaction: trx }))
              assert.equal(error?.code, 'E_AUTHZ_FROZEN', `${face} · ${label} {transaction}: ${error?.code} ${error?.message}`)
            } finally {
              await trx.rollback()
            }
          }
          assert.isNotNull(await rig.roles.manager.freezeStatus(), `${face}: freezeStatus ve el freeze de la base donde se escribe`)
        }
      })
    } finally {
      await scratch.drop()
    }
  }).skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')

  test('CA-10(f) · R1: el MISMO objeto de config mutado en el sitio + patch() a otra base congelada: con la opción, las escrituras con { transaction } dan E_AUTHZ_FROZEN como apagada y freezeStatus ve el freeze', async ({ assert }) => {
    const scratch = await frozenScratch()
    try {
      const own: any = suitePrimaryConfig()
      if (own.connection !== null && typeof own.connection === 'object') own.connection = { ...own.connection }
      await withOwnPrimary(own, async (origin) => {
        const on = { roles: await rolesOn(), relations: relationsOn() }
        const off = { roles: await rolesOn({ writeAuthorityPool: undefined }), relations: relationsOn({ writeAuthorityPool: undefined }) }
        await on.roles.grant()
        await on.relations.relate()
        assert.isNull(await on.roles.manager.freezeStatus(), 'antes: la base de la suite no está congelada')
        own.connection = (scratch.config as any).connection
        ;(db as any).manager.patch(origin, own)
        assert.strictEqual((db as any).manager.get(origin).config, own, 'el MISMO objeto (la identidad por config no lo ve)')
        for (const [face, rig] of [['apagada', off], ['encendida', on]] as const) {
          for (const [label, write] of [['grant', (o: unknown) => rig.roles.grant(o)], ['relate', (o: unknown) => rig.relations.relate(o)]] as const) {
            const trx = await db.transaction()
            try {
              const error = await caught(() => write({ transaction: trx }))
              assert.equal(error?.code, 'E_AUTHZ_FROZEN', `${face} · ${label} {transaction}: ${error?.code} ${error?.message}`)
            } finally {
              await trx.rollback()
            }
          }
          assert.isNotNull(await rig.roles.manager.freezeStatus(), `${face}: freezeStatus ve el freeze de la base nueva`)
        }
      })
    } finally {
      await scratch.drop()
    }
  }).skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')

  test('CA-11 · con el origen soltado, la barrera de roles, la de relaciones y freezeStatus son 500 E_AUTHZ_CONFIG que nombra el origen y la opción, con CERO sentencias (nunca 503)', async ({ assert }) => {
    await withFilePrimary(async (origin) => {
      const roles = await rolesOn()
      const relations = relationsOn()
      await (db as any).manager.release(origin)
      const seen = observeStatements()
      for (const [label, run] of [
        ['grant', () => roles.grant()],
        ['relate', () => relations.relate()],
        ['freezeStatus', () => roles.manager.freezeStatus()],
      ] as const) {
        const error = await caught(run)
        assert.equal(error?.code, 'E_AUTHZ_CONFIG', `${label}: ${error?.code} ${error?.message}`)
        assert.equal(error?.status, 500, label)
        assert.include(error.message, `'${origin}'`, label)
        assert.include(error.message, 'writeAuthorityPool', label)
      }
      seen.stop()
      assert.deepEqual(seen.statements, [], 'ni una sentencia en ningún knex')
    })
  })

  test('CA-11 ([WRITE_VIEW], C4) · con el origen soltado, la carga del catálogo por el carril de escritura es 500 E_AUTHZ_CONFIG que nombra el origen y la opción, con CERO sentencias (nunca 503)', async ({ assert }) => {
    await withFilePrimary(async (origin) => {
      const lane = writeAuthorityPoolFrom(POOL, undefined)!
      const cache = new CatalogCache()
      await (db as any).manager.release(origin)
      const seen = observeStatements()
      for (const [label, run] of [
        ['[WRITE_VIEW]', () => cache[WRITE_VIEW](lane)],
        ['[WRITE_FRESH_VIEW]', () => cache[WRITE_FRESH_VIEW](lane)],
      ] as const) {
        const error = await caught(run)
        assert.equal(error?.code, 'E_AUTHZ_CONFIG', `${label}: ${error?.code} ${error?.message}`)
        assert.equal(error?.status, 500, label)
        assert.include(error.message, `'${origin}'`, label)
        assert.include(error.message, 'writeAuthorityPool', label)
      }
      seen.stop()
      assert.deepEqual(seen.statements, [], 'ni una sentencia en ningún knex')
    })
  })

  test('CA-12 · D-13 en negativo: relaciones y outbox en una conexión X distinta de la primaria; con la opción no hay reserva de X, ninguna versión del catálogo sale por X y la barrera sale por la reserva de la primaria', async ({ assert }) => {
    const x = `e3b_x_${uuidv7().slice(-8)}`
    ;(db as any).manager.add(x, suitePrimaryConfig())
    try {
      const rc = contractDenyRelationsConfig()
      const relations = new RelationsManager(new DatabaseRelationsDriver(rc, { transactionalWrites: true, connection: x } as any), rc, {
        driverName: 'database',
        writeAuthorityPool: POOL,
      } as any)
      const tree = memoryScopeTree()
      const org: ScopeRef = { type: 'organization', uuid: uuidv7() }
      await tree.attach(org, APP_SCOPE)
      const withOutbox = new AuthorizationManager({
        default: 'database',
        drivers: { database: () => new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) }) },
        holderTypes: { users: 'user' },
        scopes: { resolveChain: resolveChainFrom(tree), outbox: sqlScopeOutbox({}, db.connection(x) as any) },
        warnOnOptInSecurity: false,
        writeAuthorityPool: POOL,
      } as any)
      const seen = observeStatements()
      await relations.relate({ type: 'user', uuid: uuidv7() } as any, 'viewer', { type: 'document', id: uuidv7() } as any, { type: 'unit', uuid: uuidv7() })
      const trx = await db.connection(x).transaction()
      try {
        await withOutbox.scopes.attached({ type: 'unit', uuid: uuidv7() }, org, { transaction: trx } as any)
      } finally {
        await trx.rollback()
      }
      seen.stop()
      assert.deepEqual(reserveNames().filter((n) => n.startsWith(`${x}${RESERVE_MARK}`)), [], 'ninguna reserva de X')
      assert.deepEqual(seen.on(x).filter((s) => /authz_catalog_version/.test(s.sql)), [], 'ninguna versión del catálogo ni fila del freeze por X')
      const reads = freezeReads(seen.statements)
      assert.lengthOf(reads, 2)
      assert.isTrue(reads.every((s) => s.connection.startsWith(`${db.primaryConnectionName}${RESERVE_MARK}`)), JSON.stringify(reads))
    } finally {
      await (db as any).manager.close(x, true)
    }
  }).skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')

  test('CA-13(a) · PG: la primaria con un afterCreate que fija search_path a un esquema donde el freeze está congelado: la escritura es 503 E_AUTHZ_FROZEN (la reserva conserva el afterCreate)', async ({ assert }) => {
    await db.rawQuery('DROP SCHEMA IF EXISTS e3b_ac CASCADE')
    await db.rawQuery('CREATE SCHEMA e3b_ac')
    await db.rawQuery('CREATE TABLE e3b_ac.authz_catalog_version (LIKE public.authz_catalog_version INCLUDING ALL)')
    await db.rawQuery('INSERT INTO e3b_ac.authz_catalog_version SELECT * FROM public.authz_catalog_version')
    await db.rawQuery(`UPDATE e3b_ac.authz_catalog_version SET freeze_reason = 'esquema congelado', freeze_holder = 'operator:1:e3b0', freeze_until_ms = NULL WHERE id = 2`)
    try {
      const config: any = suitePrimaryConfig()
      config.pool = { ...config.pool, afterCreate: (conn: any, done: any) => conn.query('SET search_path TO e3b_ac, public', (e: unknown) => done(e, conn)) }
      await withOwnPrimary(config, async () => {
        const error = await caught(() => relationsOn().relate())
        assert.equal(error?.code, 'E_AUTHZ_FROZEN', String(error?.message))
      })
    } finally {
      await db.rawQuery('DROP SCHEMA IF EXISTS e3b_ac CASCADE')
    }
  }).skip(ENGINE !== 'pg', 'solo PG (esquemas)')

  test('CA-13(b) · réplica declarada SIN freeze y primaria congelada: la escritura es 503 E_AUTHZ_FROZEN, la config de la reserva no tiene replicas y ninguna sentencia sale por el knex de la réplica', async ({ assert }) => {
    const replica = await frozenScratch(false)
    try {
      const suite: any = suitePrimaryConfig()
      await db.from('authz_catalog_version').where('id', 2).update({ freeze_reason: 'primaria congelada', freeze_holder: 'operator:1:e3b0', freeze_until_ms: null })
      await withOwnPrimary(
        { ...suite, replicas: { write: { connection: suite.connection }, read: { connection: [(replica.config as any).connection] } } },
        async (origin) => {
          const seen = observeStatements()
          const error = await caught(() => relationsOn().relate())
          seen.stop()
          assert.equal(error?.code, 'E_AUTHZ_FROZEN', String(error?.message))
          const name = reserveNames().find((n) => n.startsWith(`${origin}${RESERVE_MARK}`))!
          assert.isFalse(Object.hasOwn((db as any).manager.get(name).config, 'replicas'))
          assert.deepEqual(seen.on(`${origin}:read`), [], 'nada por la réplica')
        }
      )
    } finally {
      await replica.drop()
    }
  }).skip(!SERVER, 'PG y MySQL')

  test('CA-19(a) · min: 0: antes de la primera escritura la reserva tiene 0 conexiones; tras una ráfaga, como mucho max', async ({ assert }) => {
    await withOwnPrimary(suitePrimaryConfig(), async (origin) => {
      const roles = await rolesOn()
      const name = writeLaneConnection(writeAuthorityPoolFrom(POOL, undefined))!
      assert.isFalse((db as any).manager.isConnected(name), 'derivada y sin conectar: 0 conexiones')
      await Promise.all(Array.from({ length: 6 }, () => roles.grant()))
      const tarn = knexOf(name).client.pool
      assert.isAtMost(tarn.numUsed() + tarn.numFree(), POOL.max)
      assert.match(name, new RegExp(`^${origin}`))
    })
  }).skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')

  test('CA-19(b) · cierre limpio: closeAll() de Lucid cierra la reserva; y un proceso hijo que enciende la reserva, escribe y llama a teardown() (sin process.exit) termina solo en menos de 20 s', async ({ assert }) => {
    await withOwnPrimary(suitePrimaryConfig(), async () => {
      const roles = await rolesOn()
      await roles.grant()
      const name = writeLaneConnection(writeAuthorityPoolFrom(POOL, undefined))!
      assert.isTrue((db as any).manager.isConnected(name))
      // `closeAll` recorre TODAS las conexiones registradas: se comprueba sobre las de este caso (la suite sigue).
      await (db as any).manager.close(name)
      assert.isFalse((db as any).manager.isConnected(name))
    })
    if (!SERVER) return
    const node: any = (db as any).manager.get(db.primaryConnectionName)
    const started = performance.now()
    const done = spawnSync(process.execPath, ['--import', '@poppinss/ts-exec', 'tests/helpers/write_authority_child.ts'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 20_000,
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      env: { ...process.env, E3B_CHILD_REUSE: JSON.stringify({ engine: ENGINE, connection: node.config, database: 'reuse' }) },
    })
    const output = `${done.stdout ?? ''}${done.stderr ?? ''}`
    assert.isNull(done.signal, `el hijo no terminó solo en 20 s (lo mató el timeout): ${output}`)
    assert.equal(done.status, 0, output)
    assert.include(output, 'e3b-child:ok', output)
    assert.isBelow(performance.now() - started, 20_000)
  })
    .skip(ENGINE === 'sqlite', 'pool 1: la opción da 500 (CA-15)')
    .timeout(40_000)

  test('CA-18 (catálogo, C5) · un acquireTimeoutMs EXPLÍCITO mayor o igual que el timeoutMs del driver es 500 E_AUTHZ_CONFIG al resolver el driver; el de por defecto se recorta sin error a floor(0,8 × min) en el carril de ese memo', async ({ assert }) => {
    const explicit = new AuthorizationManager({
      default: 'database',
      drivers: { database: () => new DatabaseAuthorizationDriver({ timeoutMs: 1000 }) },
      holderTypes: { users: 'user' },
      warnOnOptInSecurity: false,
      writeAuthorityPool: { max: 2, acquireTimeoutMs: 1000 },
    } as any)
    const error = await caught(() => explicit.driver())
    assert.equal(error?.code, 'E_AUTHZ_CONFIG', `${error?.code} ${error?.message}`)
    assert.include(String(error?.message), 'writeAuthorityPool')
    assert.include(String(error?.message), 'timeoutMs')
    const below = new AuthorizationManager({
      default: 'database',
      drivers: { database: () => new DatabaseAuthorizationDriver({ timeoutMs: 1000 }) },
      holderTypes: { users: 'user' },
      warnOnOptInSecurity: false,
      writeAuthorityPool: { max: 2, acquireTimeoutMs: 999 },
    } as any)
    await below.driver()
    const defaulted = new AuthorizationManager({
      default: 'database',
      drivers: { database: () => new DatabaseAuthorizationDriver({ timeoutMs: 1000 }) },
      holderTypes: { users: 'user' },
      warnOnOptInSecurity: false,
      writeAuthorityPool: { max: 2 },
    } as any)
    await defaulted.driver()
    if (ENGINE === 'sqlite') return
    // El recorte: el carril de un memo con timeoutMs 1000 usa una reserva con acquireTimeoutMillis 800, sin error.
    const cache = new CatalogCache({ timeoutMs: 1000 })
    const seen = observeStatements()
    await cache[WRITE_VIEW](writeAuthorityPoolFrom({ max: 2 }, undefined)!)
    seen.stop()
    const used = [...new Set(seen.statements.map((s) => s.connection))]
    assert.lengthOf(used, 1)
    assert.equal((db as any).manager.get(used[0]).config.pool.acquireTimeoutMillis, 800, 'floor(0,8 × min(4000, 1000))')
    const loud = await caught(() => cache[WRITE_VIEW](writeAuthorityPoolFrom({ max: 2, acquireTimeoutMs: 1000 }, undefined)!))
    assert.equal(loud?.code, 'E_AUTHZ_CONFIG', 'el explícito, en el primer uso del memo: 500')
  })

  test('CA-23(b) · beginGlobalTransaction: un catálogo sembrado SOLO dentro de la trx global da, en una escritura con la opción, el 503 catalog.version con la letra «no tiene una versión legible del catálogo» (la reserva no ve lo no confirmado)', async ({ assert }) => {
    const roles = await rolesOn()
    await db.from('authz_catalog_version').where('id', 1).delete()
    await (db as any).beginGlobalTransaction()
    let error: any = null
    try {
      await syncAuthzCatalog(E3B_CATALOG as any)
      error = await caught(() => roles.grant())
    } finally {
      await (db as any).rollbackGlobalTransaction()
    }
    assert.equal(error?.code, 'E_AUTHZ_BACKEND_UNAVAILABLE', `${error?.code} ${error?.message}`)
    assert.include(String(error?.message), 'no tiene una versión legible del catálogo')
  }).skip(!SERVER, 'PG y MySQL (sqlite-file: la trx global retiene el fichero; se salta con este motivo)')

  test('CA-23(a) · beginGlobalTransaction: con la opción encendida, un freeze tomado dentro de la trx global de Lucid se CONFIRMA (tras el rollback global la fila sigue congelada vista desde otra conexión)', async ({ assert }) => {
    const roles = await rolesOn()
    await (db as any).beginGlobalTransaction()
    let token: any = null
    try {
      token = await roles.manager.freeze('global E3b', { leaseMs: null, kind: 'operator' })
    } finally {
      await (db as any).rollbackGlobalTransaction()
    }
    const row: any = await db.connection(writeLaneConnection(writeAuthorityPoolFrom(POOL, undefined))).from('authz_catalog_version').where('id', 2).first()
    assert.equal(row.freeze_reason, 'global E3b', 'el freeze no se deshizo con la trx global')
    if (token) await roles.manager.unfreeze(token)
  }).skip(!SERVER, 'PG y MySQL (sqlite-file: la trx global retiene el fichero; se salta con este motivo)')
})
