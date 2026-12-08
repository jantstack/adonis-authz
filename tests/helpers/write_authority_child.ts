/**
 * Proceso hijo de CA-19(b) (E3b): abre la base de la suite (`bootApp({ reuse })`), enciende `writeAuthorityPool`,
 * escribe (la reserva se deriva y se conecta) y llama a `teardown()` SIN `process.exit`. Si la reserva quedara fuera del
 * `ConnectionManager` de Lucid (un knex propio), su pool mantendría vivo el proceso y el padre lo vería por el timeout.
 */
import { v7 as uuidv7 } from 'uuid'
import { bootApp } from './app.js'

const reuse = JSON.parse(process.env.E3B_CHILD_REUSE ?? 'null')
const app = await bootApp({ reuse })
const { AuthorizationManager } = await import('../../src/manager.js')
const { DatabaseAuthorizationDriver } = await import('../../src/drivers/database_driver.js')
const { memoryScopeTree, resolveChainFrom } = await import('../../src/testing/main.js')
const { APP_SCOPE } = await import('../../src/types.js')
const tree = memoryScopeTree()
const org = { type: 'organization', uuid: uuidv7() }
await tree.attach(org, APP_SCOPE)
const manager = new AuthorizationManager({
  default: 'database',
  drivers: { database: () => new DatabaseAuthorizationDriver({ resolveChain: resolveChainFrom(tree) }) },
  holderTypes: { users: 'user' },
  scopes: { resolveChain: resolveChainFrom(tree) },
  warnOnOptInSecurity: false,
  writeAuthorityPool: { max: 2 },
} as any)
await manager.freezeStatus()
const reserves = [...(app.db as any).manager.connections.keys()].filter((k: string) => k.includes('~authz-write-authority~'))
await app.teardown()
console.log(`e3b-child:${reserves.length === 1 ? 'ok' : `sin reserva (${reserves.join(',')})`}`)
