import db from '@adonisjs/lucid/services/db'
import { AuthorizationConfigError } from '../errors.js'
import { assertWriteAuthorityPoolOption, writeAuthorityAcquireCeiling, type WriteAuthorityPoolOption } from '../define_config.js'

/**
 * **La reserva de conexiones para la AUTORIDAD de las escrituras** (2.5.3 · E3b, opción `writeAuthorityPool`).
 *
 * Con la opción encendida, las lecturas que deciden si una escritura procede (la barrera del freeze y su lease; con el
 * driver `database`, el catálogo de la escritura) no esperan una conexión del pool general —que pueden tener retenida
 * las transacciones del propio llamante—: van por una conexión con nombre que el paquete DERIVA de la primaria de Lucid,
 * `<origen>~authz-write-authority~<n>`, con su propio pool (`min: 0`, `max` de la opción).
 *
 * La costura es un objeto MARCADO, nunca un cliente: `WriteAuthorityPool` guarda el `Database`, el tamaño y la espera,
 * y el ÚNICO que lo traduce a algo utilizable es `writeLaneConnection(carril)`, que devuelve un NOMBRE de conexión. El
 * cliente se pide siempre a `authorityClient(db, nombre)` (modo `'write'`). Sin carril devuelve `undefined` y
 * `authorityClient(db, undefined)` es el comportamiento de hoy. No se exporta desde `index.ts`.
 *
 * **Identidad por referencia** (en CADA uso): el origen es `db.primaryConnectionName` leído en ese momento; si su nodo
 * del `ConnectionManager`, el objeto de config del nodo o la CONEXIÓN VIVA del nodo (la instancia que Lucid crea en cada
 * `connect`) ya no son los que se derivaron (`patch`, también con el MISMO objeto mutado en el sitio; `release` + `add`;
 * un cierre y una reconexión), se RE-DERIVA con un nombre nuevo y la reserva vieja se cierra y se suelta. Si el origen o la reserva ya no están
 * registrados, 500 `E_AUTHZ_CONFIG`: nunca se cae al pool general ni a la transacción del llamante.
 */
export class WriteAuthorityPool {
  /** El `Database` de Lucid del que se deriva (el `db` del contenedor salvo en los tests). */
  readonly db: any
  /** Conexiones de la reserva. */
  readonly max: number
  /** Espera de una conexión de la reserva (ms): la de la opción o el 80 % del plazo total más pequeño. */
  readonly acquireTimeoutMs: number
  /** `acquireTimeoutMs` vino en la opción (un valor explícito no se recorta en silencio). */
  readonly explicitAcquire: boolean

  constructor(option: WriteAuthorityPoolOption, freezeTimeoutMs: unknown, database: unknown = db) {
    assertWriteAuthorityPoolOption(option, freezeTimeoutMs)
    this.db = database
    this.max = option.max
    this.explicitAcquire = option.acquireTimeoutMs !== undefined
    this.acquireTimeoutMs = option.acquireTimeoutMs ?? Math.floor(0.8 * writeAuthorityAcquireCeiling(freezeTimeoutMs))
  }
}

/**
 * El carril de la config: `undefined` con la opción apagada (no se deriva nunca), o un `WriteAuthorityPool` validado.
 */
export function writeAuthorityPoolFrom(option: unknown, freezeTimeoutMs: unknown, database?: unknown): WriteAuthorityPool | undefined {
  if (option === undefined) return undefined
  return new WriteAuthorityPool(option as WriteAuthorityPoolOption, freezeTimeoutMs, database ?? db)
}

const RESERVE_MARK = '~authz-write-authority~'
const SQLITE_CLIENTS = new Set(['sqlite', 'sqlite3', 'better-sqlite3', 'libsql'])

/**
 * **`:memory:` por LISTA BLANCA** (condición 11): un cliente SQLite solo vale con `connection` objeto y un fichero de
 * verdad en `filename` (`url` con libsql): cadena no vacía, que no sea `:memory:`, no empiece por `file::memory:` y no
 * lleve `mode=memory` (en cualquier combinación de mayúsculas). Una base en memoria es UNA por conexión: la reserva
 * leería otra base vacía. Los demás clientes se aceptan sin mirar.
 */
function sqliteFileOf(config: any): string | null {
  const connection = config?.connection
  if (connection === null || typeof connection !== 'object') return null
  const target = String(config.client).toLowerCase() === 'libsql' ? connection.url : connection.filename
  if (typeof target !== 'string' || target.length === 0) return null
  const lower = target.toLowerCase()
  if (lower === ':memory:' || lower.startsWith('file::memory:') || lower.includes('mode=memory')) return null
  return target
}

/**
 * **La config de la reserva** (condición 13), reproduciendo `getWriteConfig()` de Lucid: sin `replicas`, la conexión de
 * `replicas.write` fusionada sobre la principal (tal cual si alguna es cadena o función) y su pool fusionado; encima, el
 * pool de la reserva: `min: 0` (en reposo no queda ninguna conexión abierta), `max` y `acquireTimeoutMillis` (knex toma
 * el menor entre ese y `acquireConnectionTimeout`). Se conserva todo lo demás, `afterCreate` incluido (`search_path`,
 * zona horaria, pragmas). Nunca muta el origen: copia superficial de la raíz y del pool.
 */
export function deriveWriteAuthorityConfig(origin: any, lane: { max: number; acquireTimeoutMs: number }, originName = db.primaryConnectionName): any {
  const { replicas, ...root } = origin ?? {}
  const write = replicas?.write
  let connection = root.connection
  if (write?.connection !== undefined) {
    connection =
      typeof write.connection === 'string' || typeof root.connection === 'string' || typeof write.connection === 'function' || typeof root.connection === 'function'
        ? write.connection
        : Object.assign({}, root.connection, write.connection)
  }
  const derived = {
    ...root,
    // Copia en profundidad (ronda de cierre · R1): la reserva no comparte con el origen ningún objeto de conexión, así
    // que mutar el origen en el sitio no cambia a medias la config de la reserva.
    connection: deepCopy(connection),
    pool: { ...root.pool, ...write?.pool, min: 0, max: lane.max, acquireTimeoutMillis: lane.acquireTimeoutMs },
  }
  if (SQLITE_CLIENTS.has(String(derived.client).toLowerCase()) && sqliteFileOf(derived) === null) {
    throw new AuthorizationConfigError(
      `writeAuthorityPool: la conexión primaria '${originName}' es SQLite sin un fichero (:memory:, vacío o no ` +
        `declarado como objeto con ${String(derived.client).toLowerCase() === 'libsql' ? 'url' : 'filename'}): una base en ` +
        `memoria es una por conexión y la reserva leería otra base vacía. Quita writeAuthorityPool o usa un fichero.`
    )
  }
  return derived
}

/** Copia en profundidad de objetos planos y listas; lo demás (funciones, `Buffer`, instancias) va por referencia. */
function deepCopy(value: any): any {
  if (Array.isArray(value)) return value.map(deepCopy)
  if (value === null || typeof value !== 'object') return value
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return value
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, deepCopy(inner)]))
}

/**
 * **Lo que usa la conexión de escritura VIVA** (segunda ronda de cierre · R2): la reserva se deriva de la instantánea que
 * Lucid y knex tomaron al conectar la primaria, no de `node.config`, que el consumidor puede haber mutado después sin
 * `patch()` (la primaria sigue en su base: knex copió la conexión al conectar). Por tipos públicos: `Connection.client`
 * (el knex de escritura de Lucid) y, en él, `client.config` (el objeto que Lucid le pasó al conectar: su raíz es una
 * copia hecha entonces) y `client.connectionSettings` (la copia en profundidad de la conexión que hizo knex; la
 * contraseña va como propiedad oculta) o la función de conexión que Lucid le pasó, si era una función. Si no se alcanza, 500
 * `E_AUTHZ_CONFIG`: nunca se cae a `node.config`.
 */
function liveWriteSource(live: any, nodeConfig: any, origin: string): any {
  const knexClient = live?.client?.client
  const config = knexClient?.config
  let connection: unknown
  if (typeof config?.connection === 'function') {
    connection = config.connection
  } else if (typeof knexClient?.connectionSettings === 'string') {
    connection = knexClient.connectionSettings
  } else if (knexClient?.connectionSettings !== null && typeof knexClient?.connectionSettings === 'object') {
    const settings = knexClient.connectionSettings
    const copy = deepCopy(settings)
    for (const key of Object.getOwnPropertyNames(settings)) if (!Object.hasOwn(copy, key)) copy[key] = deepCopy(settings[key])
    connection = copy
  }
  if (config === null || typeof config !== 'object' || connection === undefined) {
    throw new AuthorizationConfigError(
      `writeAuthorityPool: no se alcanza la configuración con la que está conectada la primaria '${origin}' (el knex de ` +
        `escritura de Lucid): la reserva de la autoridad se deriva de ella y no hay otra vía (nunca el pool general).`
    )
  }
  const { log: _log, debug: _debug, ...root } = config
  // Lucid cambia `client: 'libsql'` por su clase al conectar; la reserva se registra con el nombre, como el origen.
  const client = typeof root.client === 'function' && nodeConfig?.client === 'libsql' ? 'libsql' : root.client
  return { ...root, ...(nodeConfig?.debug !== undefined ? { debug: nodeConfig.debug } : {}), client, connection }
}

interface Entry {
  /** El nodo del `ConnectionManager`, su objeto de config y su conexión viva tal como estaban al derivar. */
  node: object
  config: object
  live: object
  /** `max:acquireTimeoutMs` → nombre de la reserva. */
  names: Map<string, string>
}

interface Registry {
  /** Contador del nombre: nunca se reutiliza (una reserva vieja se suelta sin esperar). */
  next: number
  origins: Map<string, Entry>
}

const registries = new WeakMap<object, Registry>()

/**
 * **El nombre de la conexión del carril** (punto de paso único de E3b): `undefined` sin carril; con carril, la reserva
 * del origen ACTUAL, re-derivada si el origen cambió por referencia. 500 `E_AUTHZ_CONFIG` si el origen o la reserva no
 * están registrados en Lucid.
 */
export function writeLaneConnection(lane: WriteAuthorityPool | undefined): string | undefined {
  if (lane === undefined) return undefined
  const manager = lane.db.manager
  const origin: string = lane.db.primaryConnectionName
  const node = manager.get(origin)
  if (node === undefined) {
    throw new AuthorizationConfigError(
      `writeAuthorityPool: la conexión primaria '${origin}' no está registrada en Lucid (¿se soltó con release?): ` +
        `la reserva de la autoridad se deriva de ella y no hay otra vía (nunca el pool general).`
    )
  }
  // La conexión VIVA del origen (ronda de cierre · R1): Lucid crea una instancia nueva en cada `connect` tras un `patch`
  // o un cierre, aunque conserve el nodo y el objeto de config (mutado en el sitio). Se conecta aquí —lo mismo que haría
  // la primera consulta por la primaria— para que la identidad se ate a la conexión que sirve AHORA, antes de cualquier SQL.
  manager.connect(origin)
  const live = node.connection
  if (live === undefined || live === null) {
    throw new AuthorizationConfigError(
      `writeAuthorityPool: la conexión primaria '${origin}' no tiene una conexión viva en Lucid: la reserva de la ` +
        `autoridad se deriva de ella y no hay otra vía (nunca el pool general).`
    )
  }
  let registry = registries.get(manager)
  if (registry === undefined) {
    registry = { next: 0, origins: new Map() }
    registries.set(manager, registry)
  }
  let entry = registry.origins.get(origin)
  if (entry !== undefined && (entry.node !== node || entry.config !== node.config || entry.live !== live)) {
    for (const old of entry.names.values()) manager.close(old, true).catch(() => undefined)
    entry = undefined
  }
  if (entry === undefined) {
    entry = { node, config: node.config, live, names: new Map() }
    registry.origins.set(origin, entry)
  }
  const key = `${lane.max}:${lane.acquireTimeoutMs}`
  let name = entry.names.get(key)
  if (name === undefined) {
    const derived = deriveWriteAuthorityConfig(liveWriteSource(live, node.config, origin), lane, origin)
    do name = `${origin}${RESERVE_MARK}${registry.next++}`
    while (manager.has(name))
    manager.add(name, derived)
    if (entry.names.size > 0) {
      console.warn(
        `authz: writeAuthorityPool con dos tamaños de reserva para la misma conexión '${origin}' ` +
          `(${[...entry.names.keys(), key].join(' y ')}; max:acquireTimeoutMs): son ${lane.max} conexiones más. ` +
          `Usa la misma opción en todos los managers para compartir una sola reserva.`
      )
    }
    entry.names.set(key, name)
  }
  if (!manager.has(name)) {
    throw new AuthorizationConfigError(
      `writeAuthorityPool: la reserva '${name}' de la conexión '${origin}' ya no está registrada en Lucid (¿se soltó ` +
        `con release?): no hay otra vía para la autoridad (nunca el pool general).`
    )
  }
  return name
}

/**
 * Al resolver un manager del contenedor (provider): con la opción encendida se deriva YA, para que una primaria
 * `:memory:` no arranque (500); apagada no se deriva nunca.
 */
export function deriveWriteAuthorityOnResolve(config: any): void {
  if (config?.writeAuthorityPool === undefined) return
  writeLaneConnection(writeAuthorityPoolFrom(config.writeAuthorityPool, config.freezeTimeoutMs))
}
