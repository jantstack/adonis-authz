/**
 * **E3b · la reserva de conexiones para la autoridad de las escrituras (`writeAuthorityPool`)**: la opción, su
 * derivación y su identidad (CA-7, CA-10, CA-11, CA-12, CA-13, CA-15, CA-18, CA-19, CA-23 del plan de E3b).
 *
 * Cada bloque entra en el commit que trae su módulo (corrección MEDIO-4 del coordinador): en C1 solo la FORMA de la
 * opción (CA-18, lo que valida `defineConfig`), que no importa nada nuevo.
 */
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { defineConfig } from '../src/define_config.js'
import { AuthorizationManager } from '../src/manager.js'
import { DatabaseAuthorizationDriver } from '../src/drivers/database_driver.js'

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
