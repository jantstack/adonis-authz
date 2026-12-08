import type {
  AuthorizationDriverFactory,
  AuthzCatalogWriteEvent,
  AuthzWriteEvent,
  HolderTypeMap,
  RelationRef,
  RelationWriteEvent,
  RelationsDriverFactory,
  ScopeChainResolver,
  ScopeDescendantsResolver,
  ScopeEdgesEnumerator,
  ScopeOutbox,
} from './types.js'
import type { CatalogSource } from './catalog/catalog.js'
import { AuthorizationConfigError } from './errors.js'
import type { RelationsConfig } from './relations/define_relations_config.js'

/** La forma de `writeAuthorityPool` (2.5.3 · E3b): solo estas dos claves. */
export interface WriteAuthorityPoolOption {
  /** Conexiones de la reserva (entero de 1 a 32). */
  max: number
  /** Espera máxima de una conexión de la reserva (ms); por defecto, el 80 % del plazo total más pequeño. */
  acquireTimeoutMs?: number
}

/** Tope de `writeAuthorityPool.max`. */
export const WRITE_AUTHORITY_POOL_MAX = 32

/** El plazo de las sentencias del lease del freeze (`acquire`/`renew`/`release` no reciben `freezeTimeoutMs`). */
const FREEZE_LEASE_STATEMENT_TIMEOUT_MS = 5_000

/**
 * El techo ESTRICTO de `writeAuthorityPool.acquireTimeoutMs` que se conoce en la config raíz:
 * `min(freezeTimeoutMs ?? 5000, 5000)`. El `timeoutMs` del catálogo vive en el driver y se compara al resolverlo.
 */
export function writeAuthorityAcquireCeiling(freezeTimeoutMs: unknown): number {
  const freeze = typeof freezeTimeoutMs === 'number' && Number.isFinite(freezeTimeoutMs) && freezeTimeoutMs > 0 ? freezeTimeoutMs : 5_000
  return Math.min(freeze, FREEZE_LEASE_STATEMENT_TIMEOUT_MS)
}

/**
 * **Valida la forma de `writeAuthorityPool`** (2.5.3 · E3b, condiciones 3 y 8 del juez): `undefined` es «apagada»; lo
 * único que se acepta es un objeto PLANO con `max` (entero 1-32) y, opcional, `acquireTimeoutMs` (entero ≥ 1 y
 * estrictamente menor que `writeAuthorityAcquireCeiling(freezeTimeoutMs)`). Una transacción, un `QueryClient`, una
 * función, `true` o `null` no son la opción: la señal de la reserva nunca es un cliente (500 `E_AUTHZ_CONFIG`).
 */
export function assertWriteAuthorityPoolOption(value: unknown, freezeTimeoutMs: unknown, where = 'writeAuthorityPool'): void {
  if (value === undefined) return
  const proto = value !== null && typeof value === 'object' ? Object.getPrototypeOf(value) : undefined
  if (value === null || typeof value !== 'object' || Array.isArray(value) || (proto !== Object.prototype && proto !== null)) {
    throw new AuthorizationConfigError(
      `${where}: se esperaba { max, acquireTimeoutMs? } (un objeto plano) y llegó ` +
        `${value === null ? 'null' : typeof value === 'object' ? `una instancia de ${proto?.constructor?.name ?? 'otra clase'}` : typeof value}. ` +
        `La reserva de la autoridad la deriva el paquete de la conexión primaria: no acepta una transacción, un ` +
        `QueryClient ni una función.`
    )
  }
  const option = value as Record<string, unknown>
  for (const key of Object.keys(option)) {
    if (key === 'max' || key === 'acquireTimeoutMs') continue
    throw new AuthorizationConfigError(
      `${where}: la clave '${key}' no existe (claves válidas: max, acquireTimeoutMs). Ninguna clave del config se ` +
        `descarta en silencio.`
    )
  }
  const max = option.max
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > WRITE_AUTHORITY_POOL_MAX) {
    throw new AuthorizationConfigError(
      `${where}.max tiene que ser un entero de 1 a ${WRITE_AUTHORITY_POOL_MAX} (llegó ${JSON.stringify(max)}): son las ` +
        `conexiones de MÁS por proceso que puede abrir la reserva.`
    )
  }
  const acquire = option.acquireTimeoutMs
  if (acquire === undefined) return
  const ceiling = writeAuthorityAcquireCeiling(freezeTimeoutMs)
  if (typeof acquire !== 'number' || !Number.isInteger(acquire) || acquire < 1 || acquire >= ceiling) {
    throw new AuthorizationConfigError(
      `${where}.acquireTimeoutMs tiene que ser un entero >= 1 y ESTRICTAMENTE menor que ${ceiling} ms ` +
        `(min(freezeTimeoutMs, 5000)) (llegó ${JSON.stringify(acquire)}): con una espera igual o mayor que el plazo ` +
        `total de la lectura, una petición ya vencida (503) seguiría en la cola de la reserva. Quítalo para usar el ` +
        `defecto (el 80 % de ese mínimo).`
    )
  }
}

/**
 * Config del sistema de autorización. Todo lo específico del consumidor
 * entra por aquí: qué drivers existen, cuál está activo, cómo se llaman sus
 * holders y qué hacer cuando el motor escribe.
 *
 *   export default defineConfig({
 *     default: env.get('AUTHZ_DRIVER', 'database'),
 *     holderTypes: { users: 'user', admins: 'admin' },
 *     drivers: {
 *       database: () => new DatabaseAuthorizationDriver({ resolveChain }),
 *       'mi-driver': () => new MiDriver(),
 *     },
 *     hooks: { onWrite: auditarEscritura },
 *   })
 *
 * Todo driver debe pasar la suite de contrato que publica el paquete
 * (`@jantstack/adonis-authz/testing`).
 */
export interface AuthorizationConfig {
  /** Nombre del driver activo (debe existir como key en `drivers`). */
  default: string
  drivers: Record<string, AuthorizationDriverFactory>

  /**
   * Holders del consumidor: morph name (`@MorphMap` del modelo) → tipo del
   * modelo FGA. Lo necesitan el driver `openfga` y los comandos
   * `openfga:provision`; el driver `database` lo ignora.
   */
  holderTypes?: HolderTypeMap

  /**
   * Conexión al servidor OpenFGA para las herramientas de línea de comandos
   * (el driver recibe estos mismos valores en su factory).
   */
  openfga?: {
    url?: string
    storeId?: string
    modelId?: string
    /** Nombre del store al provisionar. */
    storeName?: string
  }

  /**
   * El árbol de scopes del consumidor: la ÚNICA costura entre su dominio y el
   * motor. `resolveChain(scope)` devuelve la cadena canónica `[scope tal
   * como está en tu tabla, ...ancestros]` (del más cercano a la raíz, `app`
   * al final), o `null` si el scope no existe (2.5-B · K1: la identidad de un
   * scope es la que devuelve el resolutor, nunca la forma con la que lo
   * escribió el llamante). El mismo resolutor se pasa a los drivers; aquí lo
   * usa el manager para validar `scopes.attached/moved` (padre existente,
   * sin ciclos) antes de tocar el driver.
   */
  scopes?: {
    resolveChain: ScopeChainResolver
    /**
     * Descendientes de un scope (2.1, B2). Solo lo usa `authorizedScopes`;
     * sin él esa primitiva lanza 500 `E_AUTHZ_NO_DESCENDANTS_RESOLVER` (nunca
     * una lista incompleta). `sqlDescendantsOf(...)` lo genera para una tabla
     * con columna padre (PG y SQLite).
     */
    descendantsOf?: ScopeDescendantsResolver
    /**
     * **El árbol entero, paginado** (3b-3a): lo que `authz:reconcile` usa
     * para reconstruir —y para PODAR— el árbol de un driver que lo guarda
     * como hechos propios (`openfga` en modo `facts`). `resolveChain`
     * responde por un scope; esto los enumera todos.
     *
     *   scopes: {
     *     resolveChain,
     *     enumerateEdges: sqlScopeEdges({
     *       table: 'organization_nodes', uuidColumn: 'uuid',
     *       parentColumn: 'parent_uuid', typeColumn: 'kind',
     *     }),
     *   }
     *
     * Solo lo usa `authz:reconcile`: sin él la migración del ÁRBOL no se
     * hace y el comando lo dice (500 `E_AUTHZ_CONFIG`) en vez de suponer que
     * el árbol del backend ya está bien.
     */
    enumerateEdges?: ScopeEdgesEnumerator
    /**
     * Tope de scopes que `authorizedScopes` devuelve (default 1000); superado
     * ⇒ 422 `E_AUTHZ_TOO_MANY_SCOPES`, nunca parcial. Se puede bajar por
     * llamada (`{ maxScopes }`).
     */
    maxScopes?: number
    /**
     * Tope de nodos por llamada a `descendantsOf` (default 10 000): es el
     * `maxNodes` que recibe el resolutor, y si devuelve más el manager lanza
     * 422 `E_AUTHZ_TOO_MANY_SCOPES`. Ni esta cota ni `maxScopes` pueden
     * superar `MAX_SCOPE_BOUND` (10 000 000; 500 `E_AUTHZ_CONFIG` si lo
     * hacen, 2.5-B · ⚪6).
     */
    maxDescendants?: number
    /**
     * **Techo de profundidad del árbol, opt-in** (2.4.0-alpha.5 · R0; panel
     * relay, cuestión 5). Profundidad = saltos `parent` hasta `app`. Con la
     * opción, `scopes.attached`/`scopes.moved` rechazan con 422
     * `E_AUTHZ_SCOPE_DEPTH_LIMIT` un hijo que quedaría a más de `maxDepth`
     * saltos —la cadena del padre + 1— ANTES de escribir o encolar, y con
     * cero I/O de más (la cadena del padre ya se resuelve para el anti-ciclo).
     * Sin la opción no existe: `database` no tiene techo y no paga nada.
     *
     * Para qué: el modelo `facts` de `openfga` resuelve de forma fiable hasta
     * `FACTS_MAX_RESOLVE_DEPTH` (22) saltos y más allá responde 503 —un DoS
     * al alcance de quien pueda anidar sub-scopes— y además cada `attached`
     * del relay cuesta ∝ la profundidad del vecino (medido: ×5,8 de 1 a 34).
     * Declararlo aquí (y no como capacidad del driver, que es booleana por
     * doctrina) es lo que hace que el árbol no crezca hasta donde su PDP no
     * decide. Es el MISMO mando que usa `authz:reconcile` para reportar como
     * deriva las cadenas que lo superan (`drift.tooDeep`).
     *
     * **PARCIAL, a propósito**: mira el DESTINO del hijo, no la altura del
     * subárbol que se mueve —un `moved` de un subárbol de altura h deja sus
     * hojas a `chain + h`—; medir eso exige `descendantsOf` en el camino de
     * escritura, que está prohibido. Entero ≥ 1 (500 `E_AUTHZ_CONFIG` si no).
     */
    maxDepth?: number
    /**
     * **La outbox del árbol** (3b-2d, panel 2 cruce 4 · S5). Con ella,
     * `manager.scopes.attached/moved/detached` NO escriben en el backend:
     * ENCOLAN el cambio —pásale tu transacción en
     * `{ transaction }`— y lo aplica después `node ace authz:scopes:relay`.
     *
     * Sin ella, el paquete escribe en el backend dentro de TU transacción y
     * un `rollback` posterior no lo deshace: el árbol del backend queda
     * adelantado al tuyo y, en `hierarchy: 'facts'` (donde FGA es el PDP),
     * eso es una escalada persistente e invisible desde tu base. Por eso el
     * driver `facts` se niega a construirse sin outbox y sin
     * `acceptScopeDriftRisk: true`.
     *
     * El paquete no impone tabla: `sqlScopeOutbox(...)` implementa el puerto
     * sobre Lucid y `stubs/scopes_outbox_migration.stub` es la migración que
     * puedes copiar, pero cualquier implementación del puerto vale.
     *
     * Lo que la outbox NO arregla: durante el lag del relay (segundos) el
     * backend decide con el árbol VIEJO. Es un fail-open temporal —el tenant
     * antiguo conserva acceso tras un `moved`, los denies heredados no
     * aplican tras un `attached`—. No hay 2PC.
     */
    outbox?: ScopeOutbox
    /**
     * «Sé que sin outbox un `rollback` de mi transacción deja el árbol del
     * backend adelantado al mío, y lo asumo» (3b-2e · E3). Es la salida
     * explícita del gate del MANAGER, que es quien encola: declarar la outbox
     * solo en el driver dejaba el gate del driver contento y la mitigación
     * APAGADA. Tiene que ser el booleano `true`: un valor «truthy» no es una
     * aceptación.
     */
    acceptScopeDriftRisk?: boolean
  }

  /**
   * Catálogos de roles/permisos del consumidor (uno por módulo: plataforma,
   * tenant…). Los usan `authz:catalog:sync` (los sincroniza en orden, con
   * poda de vínculos) y `authz:catalog:diff` (falla en CI si la base no
   * coincide con el config). Funciones y no valores: un catálogo puede vivir
   * en otro archivo y cargarse perezosamente.
   */
  catalogs?: CatalogSource[]

  /**
   * Reloj de pared del motor (2.5 · J1): el `now()` con el que TODO driver
   * resuelto por este manager decide la caducidad (`expires_at` en SQL,
   * `current_time` de FGA, filtros en cliente, los tres estados del
   * re-grant). Default: `new Date()` en el driver. El manager lo aplica al
   * resolver el driver (`driver.withClock(clock)`) y todas sus vistas de
   * `forRequest()` lo comparten; un driver sin `withClock` con `clock`
   * declarado es 500 `E_AUTHZ_CONFIG` (nunca un reloj ignorado en silencio).
   * Para tests del consumidor y para un reloj corregido (NTP en el proceso);
   * NO es el reloj monótono de `forRequest({ maxAgeMs })`.
   */
  clock?: () => Date

  /**
   * Deadline TOTAL (ms, default 5000) de la lectura de la **barrera del
   * freeze** que precede a toda escritura (fila `id = 2` de
   * `authz_catalog_version`, 2.3). La barrera se lee SIEMPRE por la conexión
   * del motor, nunca por la transacción del llamante (L-1 · 🟠 8: la
   * autoridad no comparte snapshot con quien escribe), así que
   * `{ transaction }` en `scopes.*` exige **pool ≥ 2**: con pool 1 (SQLite
   * `:memory:`) la barrera no consigue conexión mientras el llamante sostiene
   * la suya y la escritura sale 503 `E_AUTHZ_BACKEND_TIMEOUT` al vencer este
   * deadline — fail-closed, jamás un cuelgue ni un bypass. El mismo valor lo
   * hereda el `RelationsManager` del provider.
   */
  freezeTimeoutMs?: number

  /**
   * **Reserva de conexiones para la AUTORIDAD de las escrituras** (2.5.3 · E3b, opt-in, apagada por defecto). Con
   * `{ transaction }`, la escritura va por la transacción del llamante y la autoridad (la barrera del freeze y el
   * catálogo) por OTRA conexión del mismo pool: N escrituras a la vez, cada una con su transacción abierta y
   * `pool.max = N`, esperan todas una conexión que ninguna suelta (503 a `freezeTimeoutMs`, medido en PostgreSQL y
   * MySQL). Encendida, el paquete deriva de la conexión PRIMARIA (su config de escritura, sin `replicas`, con su
   * `pool.afterCreate`) un pool pequeño (`min: 0`, `max`) registrado en Lucid como
   * `<primaria>~authz-write-authority~<n>`, y por él lee SOLO la autoridad de las escrituras. Nada más cambia de
   * carril: `authorize` y las demás lecturas siguen en el pool general.
   *
   * - `max`: entero de 1 a 32 (conexiones de más por proceso, como mucho).
   * - `acquireTimeoutMs`: espera máxima de una conexión de la reserva; entero ≥ 1 y ESTRICTAMENTE menor que
   *   `min(freezeTimeoutMs, 5000)` (y que el `timeoutMs` del catálogo del driver). Por defecto, el 80 % de ese mínimo.
   *
   * Cualquier otra forma —una transacción, un `QueryClient`, una función, `true`, `null`, otra clave— es 500
   * `E_AUTHZ_CONFIG`. SQLite en memoria la rechaza (500): la base vive dentro de una sola conexión.
   */
  writeAuthorityPool?: WriteAuthorityPoolOption

  /**
   * Toda escritura (`grant`, `revoke`, `deny`, `removeDeny`, `scopes.*`)
   * tiene que llevar `actor` (2.1, B7); sin él, 422 `E_AUTHZ_ACTOR_REQUIRED`
   * antes de tocar el driver. Default `false`: opt-in, y el manager lo avisa
   * al construirse (ver `warnOnOptInSecurity`).
   */
  requireActor?: boolean

  /**
   * **Puerta 2 de `{ transaction }`** (L-2, opt-in): con `true`, el driver
   * ACTIVO tiene que declarar `capabilities.transactionalWrites: true` o el
   * manager falla **al resolverlo** (500 `E_AUTHZ_CONFIG`) — toda lectura y
   * escritura, `manager.driver()` incluido: el despliegue no arranca. Es lo
   * que convierte «`{ transaction }` a un driver `openfga` es 500 por
   * llamada» (puerta 1, siempre activa) en un fallo en toda la flota en vez
   * de en una ruta poco transitada. Default `false`: el roadmap decía «el
   * manager falla al construirse si el driver no la soporta» y eso haría
   * `openfga` inconstruible en cualquier app que solo lo tenga registrado;
   * quien quiera fallar al arrancar, lo pide. Lo hereda el `RelationsManager`
   * del provider salvo `relations.requireTransactionalWrites`.
   */
  requireTransactionalWrites?: boolean

  /**
   * Las SEIS escrituras (`grant`, `revoke`, `deny`, `removeDeny`,
   * `scopes.attached/moved/detached`) tienen que declarar `within` (2.1, B1;
   * 2D · F2; en `moved`/`attached` contra destino Y origen, 2E · H1): sin él,
   * 422 `E_AUTHZ_WITHIN_REQUIRED`. `within` se toma de la SESIÓN (tenant
   * autenticado), nunca de la misma entrada que el scope. `'non-root'` exige
   * además que `within` no sea `APP_SCOPE` (422 `E_AUTHZ_WITHIN_ROOT_FORBIDDEN`):
   * la raíz contiene todo y como contención no dice nada; la plataforma, que
   * sí escribe en la raíz, usa `manager.driver()` o una config sin el flag.
   * Default `false` (auditor E2, aceptado y nombrado): la contención es
   * opt-in en 2.1; con `false` un call-site que no la declare escribe donde
   * le digan. Ponlo en `true`/`'non-root'` en cuanto todos los call-sites de
   * tenant la pasen.
   */
  requireWithin?: boolean | 'non-root'

  /**
   * El manager avisa por `console.warn` UNA vez por config cuando
   * `requireWithin`/`requireActor` no están en `true` (seguridad opt-in).
   * `false` lo silencia: es la forma de decir "lo sé y lo asumo".
   */
  warnOnOptInSecurity?: boolean

  /**
   * Lista BLANCA de permisos que la API de delegación puede meter en un rol
   * local (3B · B3): `defineScopedRole`/`updateScopedRole` rechazan (422
   * `E_AUTHZ_PERMISSION_NOT_DELEGABLE`) cualquier permiso fuera de ella,
   * aunque el actor lo tenga. Default `[]`: nadie delega nada hasta que la
   * plataforma declare qué se puede delegar (los permisos de plataforma
   * —`app:*`, ajustes de organización— no deberían estar). Además el actor
   * tiene que tener cada permiso EFECTIVO en el owner (sin deny).
   */
  delegablePermissions?: string[]

  /**
   * **ReBAC genérico** (Fase 4, `relations/`). Los drivers del puerto
   * `RelationsDriver`, por clave, análogos a `drivers` de roles, más la CONFIG
   * de relaciones (`defineRelationsConfig`) que declara los tipos y sus
   * relaciones. La factory del driver `openfga` de relaciones entra por el
   * subpath `/openfga` DENTRO de ella, como la de roles, así que ningún comando
   * importa el SDK.
   *
   *   const relationsConfig = defineRelationsConfig({
   *     objectTypes: [{ type: 'document', relations: [{ name: 'viewer' }] }],
   *     holderTypes: ['user'],
   *   })
   *   relations: {
   *     config: relationsConfig,
   *     default: env.get('AUTHZ_DRIVER', 'database'),
   *     drivers: {
   *       database: () => new DatabaseRelationsDriver(relationsConfig),
   *       openfga: () => new OpenFgaRelationsDriver(relationsConfig, { ... }),
   *     },
   *   }
   *
   * Con `config` declarado, el paquete cablea el `RelationsManager` como
   * singleton (servicio `@jantstack/adonis-authz/services/relations`, análogo
   * al de roles) y `openfga:provision` incluye los tipos de relación en el
   * modelo `facts` que publica (así un store recién aprovisionado ya acepta
   * tuplas de relación sin un `authz:catalog:sync` previo). `drivers` los usa
   * además `authz:relations:reconcile` para el ORIGEN y el DESTINO de una
   * migración de tuplas.
   */
  relations?: {
    /**
     * La config de relaciones (`defineRelationsConfig(...)`): los tipos de
     * objeto y sus relaciones. Es lo que el `RelationsManager` de servicio usa
     * para F-05 (rechazar un tipo/relación no declarado) y lo que
     * `openfga:provision` mete en el modelo `facts`. Es la MISMA instancia que
     * las factories de `drivers` capturan para construir sus drivers.
     */
    config?: RelationsConfig
    /**
     * Clave del driver de relaciones ACTIVO (en `drivers`) que el singleton de
     * servicio resuelve. Default: el `default` de roles (los drivers de
     * relaciones se nombran igual que los de roles).
     */
    default?: string
    drivers?: Record<string, RelationsDriverFactory>
    /**
     * La puerta 2 de `{ transaction }` para el puerto de RELACIONES (L-2):
     * con `true`, el driver de relaciones activo tiene que declarar
     * `transactionalWrites: true` o `buildRelationsManager` falla al
     * resolverlo (500 `E_AUTHZ_CONFIG`). Default: el
     * `requireTransactionalWrites` del raíz (una sola política, como
     * `requireActor`); `false` aquí lo anula solo para este puerto.
     */
    requireTransactionalWrites?: boolean
    /**
     * **Gate de policy del consumidor sobre cada tupla (R-13)** — cableado al
     * `RelationsManager` de servicio desde 2.4.0-alpha.3 (hasta entonces solo
     * existía construyendo el manager a mano). SÍNCRONO, PURO y sin `actor` a
     * propósito: recibe la referencia completa (sujeto, relación, objeto,
     * partición, operación, `expiresAt`) y LANZA para rechazarla; corre
     * después de F-05 y ANTES de tocar el driver (cero llamadas, cero
     * eventos). **Devolver una promesa es 500 `E_AUTHZ_CONFIG`** antes de
     * escribir, no un rechazo ignorado: un `assertWrite: async (ref) => …`
     * compila (una función que devuelve `Promise<void>` es asignable a
     * `void`) y hasta alpha.3 la promesa se descartaba y la escritura
     * ENTRABA. La policy que necesita actor, BD o `await` va en tu servicio,
     * antes de llamar a `relate`/`unrelate`. Las purgas no pasan por aquí.
     * Vive en `relations` y no en `hooks`: un solo home para el puerto.
     */
    assertWrite?: (ref: RelationRef) => void
    /**
     * **Auditoría de las CUATRO escrituras de relaciones** (`relate`,
     * `unrelate`, `purgeObject`, `purgeSubject`) por el servicio
     * `authz.relations`, con las MISMAS garantías que `hooks.onWrite`
     * (2.4.0-alpha.3): se llama cuando el driver vuelve, con el `actor` ya
     * validado; si lanza (sync o async) se registra y NO tumba la escritura
     * ya aplicada; con `{ transaction }` el evento lleva `transactional:
     * true`; y una escritura que vence el deadline notifica `indeterminate:
     * true` ANTES de propagar el 503 (invariante 13). Ver `RelationWriteEvent`.
     */
    onRelationWrite?: (event: RelationWriteEvent) => void | Promise<void>
    /**
     * `actor` obligatorio en las CUATRO escrituras de relaciones — purgas
     * incluidas desde 2.4.0-alpha.3 — solo para este puerto. Default: el
     * `requireActor` del raíz (`relations.requireActor ?? requireActor`, el
     * MISMO patrón que `requireTransactionalWrites`): sin declararlo se
     * hereda; `true` aquí lo exige aunque el raíz no; `false` aquí lo anula
     * aunque el raíz lo exija (el opt-out explícito por puerto).
     */
    requireActor?: boolean
  }

  /**
   * Hooks del consumidor. `onWrite` se llama tras cada escritura del motor
   * (grant/extended/revoke/deny/removeDeny/scope_purged) — el sitio natural
   * para auditar o emitir eventos. `onCatalogWrite` (3B · B3) tras cada
   * escritura del CATÁLOGO por la API de delegación (`role_defined`,
   * `role_updated`, `role_purged`), siempre con actor. Ninguno debe lanzar:
   * una escritura ya aplicada no se revierte por un side-effect fallido (se
   * registra y se sigue).
   */
  hooks?: {
    onWrite?: (event: AuthzWriteEvent) => Promise<void>
    onCatalogWrite?: (event: AuthzCatalogWriteEvent) => Promise<void>
  }
}

/**
 * **La clave del driver de RELACIONES activo** (2.4.0-alpha.10): `relations.default`
 * y, si falta, el `default` de roles — las relaciones cambian de driver con él.
 * UN solo sitio para esta regla: la usan el provider (qué driver sirve
 * `services/relations`) y el guard de la dirección rancia de
 * `authz:relations:reconcile` (qué destino es el activo). Dos copias eran dos
 * respuestas.
 */
export function activeRelationsDriverKey(config: Pick<AuthorizationConfig, 'default' | 'relations'>): string {
  return config.relations?.default ?? config.default
}

/**
 * **Listas blancas por nivel de `AuthorizationConfig`** (plan 2.5 · lote B · B2,
 * gemelo en roles de la propiedad universal del linaje L5: «ninguna clave de
 * una spec de config se descarta»). Hasta `2.5.0-alpha.1` `defineConfig` era la
 * identidad: `requireWithing: true` (typo) no exigía nada y nadie lo decía. Una
 * clave nueva del paquete entra AQUÍ en el mismo commit que su efecto.
 */
export const AUTHORIZATION_CONFIG_KEYS = Object.freeze({
  root: Object.freeze([
    'default',
    'drivers',
    'holderTypes',
    'openfga',
    'scopes',
    'catalogs',
    'clock',
    'freezeTimeoutMs',
    'writeAuthorityPool',
    'requireActor',
    'requireTransactionalWrites',
    'requireWithin',
    'warnOnOptInSecurity',
    'delegablePermissions',
    'relations',
    'hooks',
  ] as const),
  openfga: Object.freeze(['url', 'storeId', 'modelId', 'storeName'] as const),
  scopes: Object.freeze([
    'resolveChain',
    'descendantsOf',
    'enumerateEdges',
    'maxScopes',
    'maxDescendants',
    'maxDepth',
    'outbox',
    'acceptScopeDriftRisk',
  ] as const),
  relations: Object.freeze([
    'config',
    'default',
    'drivers',
    'requireTransactionalWrites',
    'assertWrite',
    'onRelationWrite',
    'requireActor',
  ] as const),
  hooks: Object.freeze(['onWrite', 'onCatalogWrite'] as const),
})

/**
 * **Guardia de TIPO en compilación** (cierre 1 del lote B · 🟡 6; L5, la «entrada
 * en la guardia» que el lote B dejó en prosa): cada lista blanca cubre
 * EXACTAMENTE las claves de su nivel del tipo. `Record<Exclude<keyof T, Known>,
 * never> = {}` solo compila si `Exclude<…>` es `never` — un campo nuevo de
 * `AuthorizationConfig` (o de `openfga`/`scopes`/`relations`/`hooks`) que no
 * entre en su lista ROMPE `npm run typecheck`; y el `satisfies` rompe si la
 * lista nombra una clave que el tipo no tiene. Es el compilador, no prosa.
 */
type KnownRootKey = (typeof AUTHORIZATION_CONFIG_KEYS.root)[number]
type KnownOpenFgaKey = (typeof AUTHORIZATION_CONFIG_KEYS.openfga)[number]
type KnownScopesKey = (typeof AUTHORIZATION_CONFIG_KEYS.scopes)[number]
type KnownRelationsKey = (typeof AUTHORIZATION_CONFIG_KEYS.relations)[number]
type KnownHooksKey = (typeof AUTHORIZATION_CONFIG_KEYS.hooks)[number]
type OpenFgaBlock = NonNullable<AuthorizationConfig['openfga']>
type ScopesBlock = NonNullable<AuthorizationConfig['scopes']>
type RelationsBlock = NonNullable<AuthorizationConfig['relations']>
type HooksBlock = NonNullable<AuthorizationConfig['hooks']>
const _exhaustiveRoot: Record<Exclude<keyof AuthorizationConfig, KnownRootKey>, never> = {}
const _exhaustiveOpenFga: Record<Exclude<keyof OpenFgaBlock, KnownOpenFgaKey>, never> = {}
const _exhaustiveScopes: Record<Exclude<keyof ScopesBlock, KnownScopesKey>, never> = {}
const _exhaustiveRelations: Record<Exclude<keyof RelationsBlock, KnownRelationsKey>, never> = {}
const _exhaustiveHooks: Record<Exclude<keyof HooksBlock, KnownHooksKey>, never> = {}
void _exhaustiveRoot, _exhaustiveOpenFga, _exhaustiveScopes, _exhaustiveRelations, _exhaustiveHooks
AUTHORIZATION_CONFIG_KEYS.root satisfies readonly (keyof AuthorizationConfig)[]
AUTHORIZATION_CONFIG_KEYS.openfga satisfies readonly (keyof OpenFgaBlock)[]
AUTHORIZATION_CONFIG_KEYS.scopes satisfies readonly (keyof ScopesBlock)[]
AUTHORIZATION_CONFIG_KEYS.relations satisfies readonly (keyof RelationsBlock)[]
AUTHORIZATION_CONFIG_KEYS.hooks satisfies readonly (keyof HooksBlock)[]

/** ⚪ 13 (gemelo roles): un BLOQUE conocido con un valor que no es un objeto plano (`scopes: true`) es 500, no silencio. */
function assertConfigBlock(value: unknown, path: string): void {
  if (value === undefined) return
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AuthorizationConfigError(
      `defineConfig: '${path}' tiene que ser un objeto (llegó ${JSON.stringify(value)}). Un valor que no es objeto en ` +
        `una clave conocida no es «nada»: se ignoraría en silencio (plan 2.5 · B2).`
    )
  }
}

/**
 * **Lápidas: claves que NO existen aquí pero que la letra de una decisión firmada nombra así** (cierre-2 de R1 · D1 (a),
 * decisión del dueño 2026-10-20: «`relations.maxGroupDepth` ⇒ 500 con mensaje que apunta a `defineRelationsConfig`»).
 * La decisión (5) escribió `relations.maxGroupDepth`; el mando vive en `defineRelationsConfig` (la config que capturan
 * las factories de los drivers, `manager.driver()` y `runRelationsReconcile`) y se lee como `relations.config.maxGroupDepth`.
 * Sin alias (una clave hermana se validaría y no gobernaría tres de las cuatro rutas): la ruta literal es el MISMO 500
 * de clave desconocida, con la receta del sitio bueno en vez de la lista de claves.
 */
const MISPLACED_CONFIG_KEYS: Readonly<Record<string, string>> = Object.freeze({
  'relations.maxGroupDepth':
    "defineConfig: la clave 'relations.maxGroupDepth' no existe. El techo de anidación de grupos va en la config de " +
    'RELACIONES: defineRelationsConfig({ objectTypes, maxGroupDepth, database: { enforceGroupDepth } }), y ese objeto en ' +
    'relations.config. Es la config que capturan los drivers (las factories de relations.drivers), manager.driver() y ' +
    'runRelationsReconcile (authz:relations:reconcile): una clave hermana de relations no llegaría a ninguno y el límite ' +
    'no se aplicaría.',
  'relations.enforceGroupDepth':
    "defineConfig: la clave 'relations.enforceGroupDepth' no existe. El opt-in del techo de anidación de grupos en " +
    'database va en la config de RELACIONES: defineRelationsConfig({ objectTypes, maxGroupDepth, database: { ' +
    'enforceGroupDepth: true } }), y ese objeto en relations.config (la que capturan los drivers).',
})

function assertKnownConfigKeys(value: unknown, known: readonly string[], path: string): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (known.includes(key)) continue
    // Cierre-3 · R-6: `Object.hasOwn` — una clave `constructor`/`toString` (o un `__proto__` propio de un JSON) leía el
    // prototipo de la tabla y el 500 llevaba de mensaje `function Object() { [native code] }`.
    const dotted = path === '' ? key : `${path}.${key}`
    const tombstone = Object.hasOwn(MISPLACED_CONFIG_KEYS, dotted) ? MISPLACED_CONFIG_KEYS[dotted] : undefined
    if (tombstone !== undefined) throw new AuthorizationConfigError(tombstone)
    const where = path === '' ? `'${key}' en la raíz` : `'${path}.${key}'`
    throw new AuthorizationConfigError(
      `defineConfig: la clave ${where} no existe (claves válidas en ${path === '' ? 'la raíz' : path}: ${known.join(', ')}). ` +
        `Ninguna clave del config se descarta en silencio (plan 2.5 · B2): un typo ('requireWithing') sería una ` +
        `política que crees activa y no lo está. Quítala o corrige el nombre.`
    )
  }
}

/**
 * Valida la FORMA del config (claves conocidas por nivel: la raíz y los
 * bloques `openfga`/`scopes`/`relations`/`hooks`) y lo devuelve tal cual
 * (misma referencia). Lo demás —drivers, catálogos, políticas— lo valida el
 * manager al resolver.
 */
export function defineConfig<T extends AuthorizationConfig>(config: T): T {
  assertAuthorizationConfigShape(config)
  return config
}

/**
 * **El punto de paso ÚNICO de la forma del config de roles** (cierre 1 del lote
 * B · 🟡 6, auditor: «en roles el punto de paso NO es único»). Hasta el cierre
 * solo `defineConfig` validaba las claves: un `config/authorization.ts` que
 * exportara el objeto a pelo (`{ … } satisfies AuthorizationConfig`) o un
 * `new AuthorizationManager({ requireWithing: true })` se tragaba el typo. La
 * llaman `defineConfig`, el constructor de `AuthorizationManager` (que cubre el
 * provider: `new AuthorizationManager(config)`) y `buildRelationsManager` (el
 * servicio de relaciones, que no construye el manager de roles). Idempotente y
 * barata (claves, no valores).
 */
export function assertAuthorizationConfigShape(config: unknown): void {
  if (!config || typeof config !== 'object') {
    throw new AuthorizationConfigError(`defineConfig: se esperaba un objeto y llegó ${typeof config}.`)
  }
  const c = config as AuthorizationConfig
  assertKnownConfigKeys(c, AUTHORIZATION_CONFIG_KEYS.root, '')
  for (const block of ['openfga', 'scopes', 'relations', 'hooks'] as const) {
    assertConfigBlock(c[block], block)
    assertKnownConfigKeys(c[block], AUTHORIZATION_CONFIG_KEYS[block], block)
  }
  // 2.5.3 · E3b: la forma de la reserva (y su techo conocido en la raíz) se valida con el resto del config.
  assertWriteAuthorityPoolOption(c.writeAuthorityPool, c.freezeTimeoutMs)
}
