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
import { capturingWarnings, ENGINE, RESERVE_MARK, reserveNames, withFilePrimary } from './helpers/write_authority.js'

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
