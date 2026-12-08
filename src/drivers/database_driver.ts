import db from '@adonisjs/lucid/services/db'
import { v7 as uuidv7 } from 'uuid'
import type {
  AuthorizationDriver,
  AuthorizationDriverCapabilities,
  CatalogRoleRef,
  DenyRef,
  GrantOptions,
  GrantOutcome,
  NormalizedRoleQuery,
  ReconcileOptions,
  ReconcileReport,
  ReconcileSkip,
  ReconcileSource,
  RoleQuery,
  ScopeRef,
  ScopeType,
  SnapshotAnswer,
  SnapshotReads,
  SubjectRef,
  WriteOptions,
} from '../types.js'
import type { ScopeChainResolver } from '../types.js'
import { APP_SCOPE_TYPE } from '../types.js'
import { assertCatalogUuid, assertIdentity, assertScope, assertSnapshotReads, chainKeysFrom, normalizeRoleQuery, scopeKey } from '../identity.js'
import { resolveGrantExpiry, sameInstant } from '../expiry.js'
import {
  AuthorizationBackendError,
  AuthorizationConfigError,
  AuthorizationInternalError,
  InvalidIdentityError,
  MassReconcileRefusedError,
  ReconcileTooLargeError,
  RoleNotVisibleError,
  UnknownPermissionError,
  UnknownRoleError,
  UnsupportedOperationError,
  WriteConflictError,
} from '../errors.js'
import {
  RECONCILE_MAX_DETAILS,
  emptyReconcilePhases,
  reconcileBatchSize,
  reconcileMaxTuples,
  sumReconcilePhases,
} from '../reconcile.js'
import {
  assertKnownScope,
  canonicalScope,
  canonicalScopeTargets,
  guardSql,
  isUniqueViolation,
  resolveChain,
  rootOnlyResolver,
} from '../shared/backend_guard.js'
import { assertCallerTransaction } from '../shared/transaction_guard.js'
import { authorityClient } from '../shared/authority_client.js'
import { assertAssignableAt } from '../catalog/catalog.js'
import { CatalogCache, GLOBAL_OWNER_KEY, WRITE_FRESH_VIEW, WRITE_VIEW, assertCatalogOptions, isRoleVisibleWith, withAuthzCatalogWrite } from '../catalog/catalog_cache.js'
import { WriteAuthorityPool } from '../shared/write_authority_pool.js'
import type { CatalogRevalidate, CatalogRole, CatalogView } from '../catalog/catalog_cache.js'
import { isClock, systemClock } from '../clock.js'
import type { Clock } from '../clock.js'
import { sqlExpiryCodec } from '../shared/sql_expiry.js'
import type { ExpiryCodec } from '../shared/sql_expiry.js'

export type QueryBuilder = ReturnType<typeof db.from>

/**
 * Por dónde ESCRIBE una operación de hechos (L-3): el `db` de Lucid (cada
 * sentencia se confirma sola) o la transacción ABIERTA del llamante, que
 * tiene la misma forma. La autoridad (catálogo, `resolveChain`, la barrera
 * del freeze en el manager) nunca pasa por aquí.
 */
type WriteClient = Pick<typeof db, 'from' | 'table'>

/**
 * UUID centinela para el scope 'app' en las columnas scope_uuid (NOT NULL):
 * permite que el unique de assignments/denies cubra también el nivel app
 * (los NULL serían "distintos" para el motor SQL). Detalle de almacenamiento
 * de ESTE driver — la API pública sigue usando uuid null para app.
 */
export const APP_SCOPE_DB_UUID = '00000000-0000-0000-0000-000000000000'

function toDbScopeUuid(scope: ScopeRef): string {
  // Defensa en profundidad (L0.10/L0.15): es el único punto donde el scope
  // se serializa a columnas, así que aquí se garantiza que `app` no lleve
  // uuid y que ningún otro tipo use el centinela de la raíz.
  assertScope(scope)
  return scope.uuid ?? APP_SCOPE_DB_UUID
}

/**
 * La vuelta de `toDbScopeUuid`: el centinela de la raíz vuelve a ser `null`.
 * **Exportada desde 3b-3b**: `authz:reconcile --to=openfga` lee estas mismas
 * columnas y hacía `row.scope_uuid ?? null`, que con la columna NOT NULL
 * nunca es null — un grant o un deny en la RAÍZ reventaban la migración con
 * un 422 a mitad de pasada (`el scope 'app' no admite uuid`). Lo cazó el
 * contrato de migración, cuya siembra fija sí concede en `app`.
 */
export function fromDbScopeUuid(uuid: string): string | null {
  return uuid === APP_SCOPE_DB_UUID ? null : uuid
}

/**
 * Clave de agrupación por scope de las filas de `authz_*` (3D · N5: UNA sola
 * codificación en el driver). No es `scopeKey` de `identity.ts`: aquí el
 * uuid es el de la COLUMNA (con el centinela de la raíz), porque es lo que
 * devuelven las consultas. `\u001f` separa: ningún componente lo admite.
 */
function dbScopeKey(scope: ScopeRef): string {
  return `${scope.type}\u001f${toDbScopeUuid(scope)}`
}

function rowScopeKey(row: { scope_type: string; scope_uuid: string }): string {
  return `${row.scope_type}\u001f${row.scope_uuid}`
}

/* ── `authz:reconcile --to=database` (3b-3b): claves e identidad de fila ── */

/** Lo que identifica una asignación (el unique de la tabla, sin la caducidad). */
interface AssignmentRow {
  holder_type: string
  holder_uuid: string
  role_uuid: string
  scope_type: string
  scope_uuid: string
}

/** Lo que identifica un deny (su unique). */
interface DenyRow {
  holder_type: string
  holder_uuid: string
  permission_uuid: string
  scope_type: string
  scope_uuid: string
}

/**
 * Clave de comparación de una asignación. **Es exactamente el unique
 * `authz_asg_holder_role_scope_uq`** y NO incluye `expires_at`: cambiar la
 * caducidad es un UPDATE de la misma fila, no una fila nueva (invariante 6).
 * Que la clave del diff sea la del índice es lo que hace que la migración no
 * pueda dejar dos filas del mismo hecho ni chocar con el unique al insertar.
 */
function assignmentKey(row: AssignmentRow): string {
  return [row.holder_type, row.holder_uuid, row.role_uuid, row.scope_type, row.scope_uuid].join('\u001f')
}

function denyKey(row: DenyRow): string {
  return [row.holder_type, row.holder_uuid, row.permission_uuid, row.scope_type, row.scope_uuid].join('\u001f')
}

/**
 * La caducidad que dura MÁS (`null` = para siempre). Es la regla con la que
 * se resuelve un colapso de dos hechos del origen en una sola fila: el
 * origen concedía mientras CUALQUIERA de los dos siguiera vivo, así que la
 * unión es lo que conserva la respuesta.
 */
function longerExpiry(a: Date | null, b: Date | null): Date | null {
  if (a === null || b === null) return null
  return a >= b ? a : b
}

/** Cómo se NOMBRA una fila del destino en `details`: sin esto un motivo no se arregla. */
function reconcileRowLabel(row: any): string {
  const what = row.role_uuid ? `→ ${row.role_uuid}` : `⊘ ${row.permission_uuid}`
  return `${row.holder_type}:${row.holder_uuid} ${what} @ ${row.scope_type}:${row.scope_uuid}`
}

/**
 * El rol `(slug, scopeType)` que existe en el scope cuya cadena empieza por
 * `chainKeys`, o 422: `E_AUTHZ_ROLE_NOT_VISIBLE` si hay roles con ese nombre
 * pero todos son locales a otro contenedor; `E_AUTHZ_UNKNOWN_ROLE` si no hay
 * ninguno. Compartido por ambos drivers (3B · B2).
 */
export function visibleRoleOrFail(catalog: CatalogView, slug: string, scope: ScopeRef, chainKeys: readonly string[]): CatalogRole {
  const visible = catalog.roleVisible(slug, scope.type, chainKeys)
  if (visible) return visible
  const named = catalog.rolesNamed(slug, scope.type)
  if (named.length === 0) throw new UnknownRoleError(slug, scope.type)
  // 3E · Q2 (auditor A6): NO se nombran los owners. Si ninguno es visible
  // desde este scope, todos son locales a un contenedor que NO está en la
  // cadena preguntada: imprimir sus claves regalaba a un tenant los
  // identificadores de scope de otro (un 422 es lo que un framework devuelve
  // tal cual al cliente). Lo que el llamante necesita saber —que el nombre
  // existe pero no aquí— cabe sin ellos.
  throw new RoleNotVisibleError(
    `El rol '${slug}' (nivel '${scope.type}') no existe en ${scope.type}:${scope.uuid ?? ''}: hay ${named.length} ` +
      `${named.length === 1 ? 'rol' : 'roles'} con ese nombre en el catálogo, ${named.length === 1 ? 'local' : 'locales'} ` +
      `a un scope que no está en la cadena de este. Un rol local solo se asigna en su owner o en sus descendientes.`
  )
}

/**
 * EL rol al que apunta un `RoleQuery` en un scope concreto (3D · M1), para
 * las rutas que direccionan un rol exacto (`grant`, `listSubjects`):
 *
 *  - `{ uuid }`: resolución EXACTA, sin ambigüedad posible. Fuera del
 *    catálogo ⇒ 422 `E_AUTHZ_UNKNOWN_ROLE`; declarado para otro nivel o con
 *    el owner fuera de la cadena ⇒ 422 `E_AUTHZ_ROLE_NOT_VISIBLE` (no existe
 *    AQUÍ, que es lo mismo que decía la ruta por slug).
 *  - slug (con nivel opcional): `visibleRoleOrFail`, que ahora falla cerrado
 *    si hay más de un homónimo visible (422 `E_AUTHZ_AMBIGUOUS_ROLE`).
 *
 * Compartido por ambos drivers.
 */
export function resolveRoleQuery(catalog: CatalogView, role: RoleQuery, scope: ScopeRef, chainKeys: readonly string[]): CatalogRole {
  const query = normalizeRoleQuery(role)
  if (query.uuid !== undefined) {
    const declared = catalog.roleByUuid(query.uuid)
    if (!declared) throw new UnknownRoleError(query.uuid)
    if (declared.scopeType !== scope.type || !isRoleVisibleWith(declared, chainKeys)) {
      // 3E · Q2: el uuid de un rol de OTRO árbol no devuelve su slug ni su
      // owner (sería una sonda: pruebo uuids y aprendo el catálogo ajeno).
      // Cuando el owner SÍ está en la cadena, el rol es del llamante y
      // nombrarlo le dice exactamente qué pasa (nivel equivocado).
      throw new RoleNotVisibleError(
        isRoleVisibleWith(declared, chainKeys)
          ? `El rol '${declared.slug}' (${declared.uuid}, owner ${declared.owner}) está declarado para el nivel ` +
              `'${declared.scopeType}' y no existe en ${scope.type}:${scope.uuid ?? ''}.`
          : `El rol ${declared.uuid} no existe en ${scope.type}:${scope.uuid ?? ''}: es local a un scope que no está ` +
              `en la cadena de ese scope.`
      )
    }
    return declared
  }
  if (query.scopeType !== undefined && query.scopeType !== scope.type) {
    // `{ slug, scopeType }` apunta a un rol de OTRO nivel: en un scope de tipo
    // `scope.type` ese rol no existe (un rol vive en su nivel, D5/L0.6).
    throw new UnknownRoleError(query.slug, scope.type)
  }
  return visibleRoleOrFail(catalog, query.slug, scope, chainKeys)
}

/**
 * EL rol al que apunta un `RoleQuery` en un scope, para el camino de LECTURA
 * (`listSubjects`): `null` si el catálogo no declara ninguno que exista ahí
 * (invariante 5: desconocido no lanza). La AMBIGÜEDAD sí lanza (3D · M1):
 * elegir uno de dos homónimos era enumerar los holders del otro tenant.
 */
export function visibleRoleFor(
  catalog: CatalogView,
  query: NormalizedRoleQuery,
  scope: ScopeRef,
  chainKeys: readonly string[]
): CatalogRole | null {
  if (query.uuid !== undefined) {
    const declared = catalog.roleByUuid(query.uuid)
    if (!declared || declared.scopeType !== scope.type || !isRoleVisibleWith(declared, chainKeys)) return null
    return declared
  }
  if (query.scopeType !== undefined && query.scopeType !== scope.type) return null
  return catalog.roleVisible(query.slug, scope.type, chainKeys)
}

/**
 * Los roles a los que un `RoleQuery` puede referirse en un scope, para
 * `revoke` (3D · M1): por uuid, ESE rol (422 si el catálogo no lo declara);
 * por slug, TODOS los homónimos `(slug, nivel)` — quitar nunca concede y el
 * scope puede no existir ya para el árbol (D8), así que no se resuelve la
 * ambigüedad: se quitan todos. 422 `E_AUTHZ_UNKNOWN_ROLE` si no hay ninguno.
 */
export function rolesToRevoke(catalog: CatalogView, role: RoleQuery, scope: ScopeRef): CatalogRole[] {
  const query = normalizeRoleQuery(role)
  if (query.uuid !== undefined) {
    const declared = catalog.roleByUuid(query.uuid)
    if (!declared) throw new UnknownRoleError(query.uuid)
    return [declared]
  }
  const level = query.scopeType ?? scope.type
  const named = catalog.rolesNamed(query.slug, level)
  if (named.length === 0) throw new UnknownRoleError(query.slug, level)
  return named
}

/**
 * Los niveles de la cadena donde una asignación de ESE rol contaría, para
 * `hasRole` (3D · M1): los scopes del tipo del rol desde los que el rol es
 * visible por owner. `null` = el catálogo no declara nada que responda (la
 * membresía es `false`, nunca un throw: invariante 5).
 */
export function hasRoleTargets(
  catalog: CatalogView,
  role: RoleQuery,
  chain: ScopeRef[]
): Array<{ scope: ScopeRef; roleUuid: string }> {
  const query = normalizeRoleQuery(role)
  const keysFrom = chainKeysFrom(chain)
  if (query.uuid !== undefined) {
    const declared = catalog.roleByUuid(query.uuid)
    if (!declared) return []
    return chain.flatMap((s, i) =>
      s.type === declared.scopeType && isRoleVisibleWith(declared, keysFrom[i]) ? [{ scope: s, roleUuid: declared.uuid }] : []
    )
  }
  return chain.flatMap((s, i) => {
    if (query.scopeType !== undefined && s.type !== query.scopeType) return []
    const declared = catalog.roleVisible(query.slug, s.type, keysFrom[i])
    return declared ? [{ scope: s, roleUuid: declared.uuid }] : []
  })
}

/**
 * Control de COMPOSICIÓN en la escritura (3B · B5, defensa en profundidad):
 * un rol de nivel L que lleve un permiso cuyo `assignableAt` no incluye L no
 * se asigna (422 `E_AUTHZ_ROLE_NOT_ASSIGNABLE_AT`). El sync y
 * `defineScopedRole` ya lo rechazan al componer; aquí se cierra el vínculo
 * escrito a mano. `authorize` NUNCA lo mira: lo ya asignado sigue
 * concediendo (invariante 1).
 */
export function assertRoleAssignableAt(catalog: CatalogView, role: CatalogRole): void {
  // La regla es UNA (3D · N5): la misma que aplican `syncAuthzCatalog` y
  // `defineScopedRole` al componer (`assertAssignableAt`, `catalog.ts`).
  for (const permission of catalog.rolePermissionsOf(role.uuid)) {
    assertAssignableAt(role, permission, catalog.permission(permission)?.assignableAt ?? null)
  }
}

/**
 * EL rol de un uuid, si EXISTE en un scope de nivel `scopeType` cuya cadena
 * tiene esas claves: declarado para ese nivel (D5/L0.6) y global o con el
 * owner en la cadena desde ahí (3B · B2). `null` si no. Es la regla de
 * visibilidad por uuid, en UN sitio (3D · N5): la usan `listRoles`,
 * `rolesInChain`, `listRoleScopes`/`listScopes` (`visibleAt`) en `database`
 * y `declaredRole` en `openfga`.
 */
export function declaredRoleAt(
  catalog: CatalogView,
  roleUuid: string,
  scopeType: ScopeType,
  chainKeys: readonly string[]
): CatalogRole | null {
  const declared = catalog.roleByUuid(roleUuid)
  if (!declared || declared.scopeType !== scopeType) return null
  return isRoleVisibleWith(declared, chainKeys) ? declared : null
}

/**
 * Filtro (scope_type, scope_uuid) ∈ scopes (centinela para el nivel app).
 *
 * Con `scopes` VACÍO no hay filtro que construir, y "sin filtro" en SQL es
 * "todas las filas": la consulta de denies sobre-bloquearía (cerrado) pero la
 * de asignaciones concedería en CUALQUIER scope (abierto) — L0.1. Hoy ningún
 * call-site pasa un conjunto vacío (la cadena siempre contiene el scope), pero
 * `descendantsOf`/`authorizedScopes` (Fase 2) lo harán alcanzable:
 *  - lectura ⇒ `null`: nada puede coincidir, el llamante responde vacío/false
 *    SIN ejecutar la consulta;
 *  - escritura ⇒ 500: escribir "en ningún scope" es un bug de programación.
 * Exportada (no método privado) para poder fijarlo con un test.
 */
export function whereScopeIn(
  query: QueryBuilder,
  column: string,
  scopes: ScopeRef[],
  intent: 'write'
): QueryBuilder
export function whereScopeIn(
  query: QueryBuilder,
  column: string,
  scopes: ScopeRef[],
  intent: 'read'
): QueryBuilder | null
export function whereScopeIn(
  query: QueryBuilder,
  column: string,
  scopes: ScopeRef[],
  intent: 'read' | 'write'
): QueryBuilder | null {
  if (scopes.length === 0) {
    if (intent === 'write') {
      throw new AuthorizationInternalError(
        `whereScopeIn: una escritura sin scopes no tiene destino (columna '${column}')`
      )
    }
    return null
  }
  return query.where((outer) => {
    for (const s of scopes) {
      outer.orWhere((inner) => {
        inner.where(`${column}_type`, s.type).where(`${column}_uuid`, toDbScopeUuid(s))
      })
    }
  })
}

/**
 * Las partes posibles de la FOTO de una decisión (rotación 2 · cierre 3, `readFoto`): `grant` = asignaciones que
 * conceden UN permiso (con el vínculo rol→permiso por `JOIN`), `role` = asignaciones sin filtrar por permiso
 * (`rolesInChain`) y `deny` = denies. El literal de `foto_kind` sale de esta tabla CERRADA, jamás de un dato.
 */
const FOTO_KINDS = { grant: 'grant', deny: 'deny', role: 'role' } as const

/**
 * **De dónde se leen los HECHOS de una foto** (2.5.2, ronda A1). Por defecto, el `db` en dual: con `replicas`, la
 * réplica — así leen `authorize`, los `list*`, `effectivePermissions` y `authorizedScopes`, y así siguen (no cambian en
 * 2.5.2). La vista de AUTORIDAD (`authorityFactsView`) los lee de la conexión de ESCRITURA (`authorityClient`): es la que
 * usa la policy de delegación de roles locales, que decide una escritura con ellos.
 */
function factsFrom(authority: boolean): any {
  return authority ? authorityClient(db) : db
}

/**
 * Una VISTA por prototipo del driver (el patrón de `withClock`/`withChainResolver`) cuyas lecturas de hechos van por la
 * conexión de ESCRITURA. No es un miembro del prototipo: el driver sigue teniendo los mismos métodos.
 */
function authorityFactsView<T extends object>(driver: T): T {
  const view = Object.create(driver)
  view.factsAuthority = true
  return view
}
type FotoKind = keyof typeof FOTO_KINDS

/** Una parte de la foto: su consulta SIN `select` y las columnas que la describen (`scope` es el prefijo `<x>_type`/`<x>_uuid`). */
interface FotoPart {
  kind: FotoKind
  query: QueryBuilder
  scope: string
  role?: string
  permission?: string
}

/** Una fila de la foto, ya con los nombres de las tablas de hechos. */
interface FotoRow {
  scope_type: string
  scope_uuid: string
  role_uuid: string | null
  permission_uuid: string | null
}

type Foto = Record<FotoKind, FotoRow[]>

export interface DatabaseDriverOptions {
  /** Jerarquía del consumidor: la cadena canónica de cada scope (ver `ScopeChainResolver`). */
  resolveChain?: ScopeChainResolver
  /**
   * Deadline de cada consulta SQL en ms (default 5000). Vencido ⇒ 503
   * `E_AUTHZ_BACKEND_TIMEOUT`. Sin deadline, una base saturada convertía cada
   * request autorizada en un socket retenido para siempre (L0.13).
   */
  timeoutMs?: number
  /**
   * Lo que este despliegue DECLARA sobre `{ transaction }` (L-3, panel
   * `{trx}`). Default `true`: `grant`/`revoke`/`deny`/`removeDeny` escriben
   * dentro de la transacción ABIERTA del llamante (`TransactionClientContract`
   * de la conexión primaria de Lucid, `assertCallerTransaction`), «los dos o
   * ninguno». Eso **exige pool ≥ 2**: la autoridad (barrera del freeze,
   * catálogo, `resolveChain`) se lee por la conexión del motor mientras el
   * llamante sostiene la suya, y con pool 1 (SQLite `:memory:`) la barrera
   * sale 503 `E_AUTHZ_BACKEND_TIMEOUT` a `freezeTimeoutMs` — fail-closed,
   * nunca un bypass, pero un 503 tardío. Un despliegue con pool 1 declara
   * `false` aquí y la puerta 1 del manager responde 500 `E_AUTHZ_UNSUPPORTED`
   * al instante y con cero sentencias. Declarar `true` con pool 1 no concede
   * nada: solo cambia un 500 inmediato por un 503 a `freezeTimeoutMs`.
   */
  transactionalWrites?: boolean
  /**
   * Memo del catálogo compartido con otro driver del mismo proceso (2A). Si
   * se omite, el driver construye el suyo. Se revalida contra la versión
   * compartida de la base (`authz_catalog_version`) según `catalogRevalidate`.
   */
  catalog?: CatalogCache
  /**
   * Cuándo contrastar el memo con la versión compartida (2D · F1): `'always'`
   * (default; un SELECT por clave primaria por pregunta) o `{ everyMs }`
   * (opt-in: ventana acotada en la que un sync de OTRO proceso aún no se ve).
   * Solo aplica al memo que construye este driver.
   */
  catalogRevalidate?: CatalogRevalidate
  /**
   * Reloj de pared con el que el driver DECIDE la caducidad (2.5 · J1):
   * `expires_at > now()` en cada lectura y los tres estados del re-grant.
   * Default `() => new Date()`. Inyectable para fijar el instante en tests;
   * en producción lo normal es no tocarlo (o pasar `clock` en el config del
   * manager, que lo aplica con `withClock`). Los sellos de auditoría
   * (`created_at`) NO lo usan (2.5-B · K5): son «cuándo se escribió», no
   * una decisión, y con `TIMESTAMP` de MySQL un reloj inyectado en 2040
   * hacía imposible escribir.
   */
  now?: Clock
}

export const DEFAULT_TIMEOUT_MS = 5_000

/**
 * Driver `database`: motor de autorización propio sobre las tablas `authz_*`.
 * Default autosuficiente del chasis (cero piezas extra en el appliance).
 *
 * Resolución de `authorize`: NO hay deny en la cadena de scopes Y alguna
 * asignación vigente (expires_at null o futuro) en la cadena concede el
 * permiso vía su rol. La cadena es `[scope, ...ancestros]` — herencia solo
 * hacia abajo. Solo SQL estándar vía query builder (regla M6: nada
 * específico de un motor).
 *
 * Toda consulta pasa por `sql()`: un fallo del cliente SQL (conexión, tabla,
 * deadline) sale como `AuthorizationBackendError` 503, nunca como el error
 * crudo de knex (L0.11).
 */
export class DatabaseAuthorizationDriver implements AuthorizationDriver {
  /**
   * Lo que este driver declara (3b-2e · E2). El árbol es del consumidor
   * (`resolveChain`), así que no hay hechos de jerarquía ni deriva que
   * mitigar; `authorize` es UNA consulta SQL de hechos (la foto, rotación 2 · cierre 3) más el catálogo y el árbol, no un `Check`; la membresía la resuelve
   * el propio SQL contra la cadena que le pasan; los `list*` no enumeran
   * herencia (invariante 7); y `purgeRole` está implementado en una
   * transacción.
   */
  readonly capabilities: Readonly<AuthorizationDriverCapabilities>
  /**
   * Con `transactionalWrites: false` declarado por el despliegue, un
   * `{ transaction }` que llegara igual (un llamante que se salta el manager)
   * se rechaza aquí también: no se ignora en silencio.
   */
  private readonly transactionalWrites: boolean
  /**
   * Resolutor de jerarquía inyectado por el consumidor (el chasis pasa el
   * suyo, que conoce organizations/units, en `config/authorization.ts`).
   * Sin él, el driver solo conoce la raíz (L0.3: ya no hay default plano).
   */
  private chainResolver: ScopeChainResolver
  private timeoutMs: number
  /** Reloj de pared del driver (J1): el ÚNICO `now` de todas sus DECISIONES temporales (no de los sellos, K5). */
  private now: Clock
  /**
   * Cómo viaja `expires_at` con este motor (2.5-B · K2): cadena UTC explícita
   * en MySQL (sin depender de `timezone`/`TZ`), identidad en el resto. Se
   * decide por dialecto en el primer uso (la conexión puede no estar lista al
   * construir el driver).
   */
  private expiryCodec: ExpiryCodec | null = null
  /**
   * `true` solo en la vista de AUTORIDAD (`authorityFactsView`, ronda A1): las partes de la foto leen los hechos de la
   * conexión de ESCRITURA. En el driver, `false`: los hechos de `authorize`/`list*` siguen por el `db` en dual.
   */
  private factsAuthority = false
  /**
   * El carril de la reserva (2.5.3 · E3b), solo en la vista `withWriteAuthorityPool`: el catálogo de `grant`, `revoke`,
   * `deny` y `removeDeny` se lee por la reserva. En el driver, `undefined`: el catálogo de hoy. Las lecturas nunca lo usan.
   */
  private writeLane: WriteAuthorityPool | undefined = undefined
  /**
   * Memo del catálogo (2A): `findPermission`/`findRole` leen de aquí; los
   * hechos (asignaciones, denies y el join con los vínculos) siguen en SQL en
   * cada pregunta. Se revalida contra `authz_catalog_version` (2D · F1);
   * `catalog.invalidate()` fuerza la recarga de ESTE memo.
   */
  readonly catalog: CatalogCache

  constructor(options: DatabaseDriverOptions = {}) {
    this.chainResolver = options.resolveChain ?? rootOnlyResolver
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    if (options.now !== undefined && !isClock(options.now)) {
      throw new AuthorizationConfigError(
        `DatabaseAuthorizationDriver: 'now' debe ser una función () => Date (llegó ${typeof options.now})`
      )
    }
    this.now = options.now ?? systemClock
    this.transactionalWrites = options.transactionalWrites ?? true
    this.capabilities = Object.freeze({
      hierarchyFacts: false,
      singleCheckAuthorize: false,
      roleInheritanceNative: false,
      listObjectsInherited: false,
      purgeRole: true,
      countRoleAssignments: true,
      // 3b-2k · K1: `authorize` resuelve la cadena y usa `chain[0]`, así que un
      // alias del uuid que el árbol funde con la fila real encuentra sus hechos.
      canonicalScopeReads: true,
      // 3b-3b: sus hechos son `authz_assignments`/`authz_denies` —el esquema
      // PUBLICADO del paquete—, así que el destino los lee de ahí y no por el
      // puerto. No es «no sabe»: es que no hace falta un método para leer una
      // tabla documentada. Un driver de terceros que quiera ser origen sí lo
      // necesita, y por eso la capacidad tiene sus dos caras.
      enumerateFacts: false,
      // L-3: `grant`/`revoke`/`deny`/`removeDeny` escriben por la transacción
      // ABIERTA del llamante (`writer()`: `assertCallerTransaction` contra la
      // conexión primaria de Lucid). Lo que NO viaja por ella: el catálogo,
      // `resolveChain` y la barrera del freeze (autoridad). Un despliegue con
      // pool 1 lo declara `false` (ver `DatabaseDriverOptions`).
      transactionalWrites: this.transactionalWrites,
      // Estrategia 2.5.0 · firma 4 (D15): `false` EXPLÍCITO — `database` es el driver ESTABLE de 2.5.0 (el experimental
      // es `openfga`). Explícito para que la copia de `authorization.capabilities()` y este objeto digan lo mismo.
      experimental: false,
      // Rotación 2 · cierre 3 (D15, L12): toda decisión que combina concesión y deny se lee en UNA sentencia
      // (`readFoto`), y `readSnapshot` da esa foto a las composiciones del manager.
      snapshotDecisions: true,
      // 2.5.3 · E3b (D15): el catálogo de sus escrituras sabe ir por la reserva (`withWriteAuthorityPool`). Un `catalog`
      // inyectado sin el carril de escritura se trata como un driver sin la capacidad.
      writeAuthorityPool: options.catalog === undefined || typeof (options.catalog as any)[WRITE_VIEW] === 'function',
    })
    assertCatalogOptions('DatabaseAuthorizationDriver', options)
    this.catalog =
      options.catalog ??
      new CatalogCache({ driver: 'database', timeoutMs: this.timeoutMs, revalidate: options.catalogRevalidate })
  }

  /**
   * **El catálogo de una ESCRITURA** (K4; asentar · cierre 2, D-1): con la versión contrastada en fresco SIEMPRE
   * (`CatalogCache.freshView`), ignore o no la ventana `{ everyMs }`. Un `catalog` inyectado que no lo traiga cae en
   * `view()` (el contrato del memo es suyo). Gemelo de `OpenFgaAuthorizationDriver.writeCatalog`.
   */
  private writeCatalog(): Promise<CatalogView> {
    if (this.writeLane !== undefined) return this.catalog[WRITE_FRESH_VIEW](this.writeLane)
    const catalog = this.catalog as { freshView?: () => Promise<CatalogView>; view(): Promise<CatalogView> }
    return typeof catalog.freshView === 'function' ? catalog.freshView() : catalog.view()
  }

  /**
   * Vista de este driver con OTRO resolutor de la cadena y el mismo estado
   * (conexión, memo del catálogo, deadline). Es lo que usa
   * `AuthorizationManager.forRequest()` para leer con un resolutor memoizado
   * sin tocar el driver compartido: el objeto devuelto hereda del original
   * por prototipo y solo sobrescribe el resolutor.
   */
  withChainResolver(resolveChain: ScopeChainResolver): AuthorizationDriver {
    const view: this = Object.create(this)
    view.chainResolver = resolveChain
    return view
  }

  /**
   * Vista de este driver con OTRO reloj de pared (2.5 · J1) y el mismo estado
   * (conexión, memo, deadline, resolutor). Es lo que aplica el manager con
   * `config.clock` y lo que el juez usa para fijar el instante. Misma
   * técnica que `withChainResolver`: herencia por prototipo, un campo.
   */
  withClock(now: Clock): AuthorizationDriver {
    if (!isClock(now)) {
      throw new AuthorizationConfigError(`withClock: now debe ser una función () => Date (llegó ${typeof now})`)
    }
    const view: this = Object.create(this)
    view.now = now
    return view
  }

  /**
   * **Vista de este driver cuyas ESCRITURAS leen el catálogo por la reserva** (2.5.3 · E3b; capacidad
   * `writeAuthorityPool`): `grant`, `revoke` (en fresco), `deny` y `removeDeny` (`findPermission`). Las lecturas siguen
   * por el catálogo de hoy. Es lo que aplica el manager con la opción `writeAuthorityPool` encendida; misma técnica que
   * `withClock`: herencia por prototipo, un campo. `lane` es el carril interno del paquete, nunca un cliente: otra cosa
   * es 500. Un `acquireTimeoutMs` EXPLÍCITO que no sea menor que el `timeoutMs` del driver es 500 aquí, al resolver el
   * driver (el de por defecto lo recorta el memo, sin error).
   */
  withWriteAuthorityPool(lane: WriteAuthorityPool): AuthorizationDriver {
    if (!(lane instanceof WriteAuthorityPool)) {
      throw new AuthorizationConfigError(
        `withWriteAuthorityPool: el carril tiene que ser el de la opción writeAuthorityPool del paquete, nunca un cliente ` +
          `ni una transacción (llegó ${lane === null ? 'null' : typeof lane})`
      )
    }
    if (this.capabilities.writeAuthorityPool !== true) {
      throw new AuthorizationConfigError(
        `withWriteAuthorityPool: este driver 'database' tiene un catalog inyectado sin el carril de escritura; no declara la ` +
          `capacidad writeAuthorityPool`
      )
    }
    if (lane.explicitAcquire && lane.acquireTimeoutMs >= this.timeoutMs) {
      throw new AuthorizationConfigError(
        `writeAuthorityPool.acquireTimeoutMs (${lane.acquireTimeoutMs}) tiene que ser menor que el timeoutMs del driver ` +
          `'database' (${this.timeoutMs}): la espera de la reserva va dentro del plazo de cada lectura del catálogo. Bájalo o ` +
          `quítalo (el de por defecto se ajusta solo).`
      )
    }
    const view: this = Object.create(this)
    view.writeLane = lane
    return view
  }

  /**
   * `[scope canónico, ...ancestros]`, o `null` si el scope no existe
   * (lecturas: denegar). `chain[0]` —la fila del consumidor, no lo que
   * escribió el llamante— es la identidad con la que se leen y escriben los
   * hechos de ese scope (2.5-B · K1): un alias del uuid que el árbol funde
   * con la fila real (tipo `uuid` de PG, collation `*_ci`) llega aquí ya
   * canónico y el deny escrito canónico casa.
   */
  private chain(scope: ScopeRef, operation: string): Promise<ScopeRef[] | null> {
    return resolveChain(this.chainResolver, scope, operation)
  }

  /** La cadena o 422: una escritura no puede ir a un scope que nadie reconoce. */
  private knownScope(scope: ScopeRef, operation: string): Promise<ScopeRef[]> {
    return assertKnownScope(this.chainResolver, scope, operation)
  }

  /** El scope canónico para `purgeScope` (ver `canonicalScope`). */
  private canonicalOrSelf(scope: ScopeRef, operation: string): Promise<ScopeRef> {
    return canonicalScope(this.chainResolver, scope, operation)
  }

  /** Los destinos de un delete de hechos (`revoke`/`removeDeny`): canónico, o el fan-out de alias (3b-8 · A4). */
  private canonicalTargets(scope: ScopeRef, operation: string): Promise<ScopeRef[]> {
    return canonicalScopeTargets(this.chainResolver, scope, operation)
  }

  /**
   * Ejecuta una consulta clasificando su fallo (503 con código propio). `fn`
   * devuelve el BUILDER sin ejecutar: el guard le fija el deadline y luego lo
   * ejecuta. Por eso no se usa `.first()` de Lucid (ejecuta al instante, sin
   * dejar poner el timeout): `first()` de abajo hace `limit(1)` y toma la fila.
   */
  private sql<T>(operation: string, fn: () => Promise<T>): Promise<T> {
    return guardSql('database', operation, this.timeoutMs, fn)
  }

  private async first(operation: string, fn: () => QueryBuilder): Promise<any | null> {
    const rows = await this.sql(operation, () => fn().limit(1))
    return rows[0] ?? null
  }

  /**
   * **La FOTO de una decisión: el punto de paso ÚNICO** (rotación 2 · cierre 3; 4.ª aparición del linaje L12 «lector
   * rasgado», la primera en `database`). Propiedad universal: *toda DECISIÓN de `database` que combina concesión y deny
   * se lee en UNA foto*. Hasta aquí `authorize` leía los denies y las asignaciones en DOS sentencias, y una escritura
   * que caía entre las dos daba una respuesta que NINGÚN estado real daba (un `deny` y después un `grant` ⇒ `true` una
   * vez; repro `.claude/reproducciones/database-authorize-rasgado.spec.ts`).
   *
   * La foto es **UNA sentencia**: las partes van unidas con `UNION ALL` y cada fila dice de qué parte es
   * (`foto_kind`). Una sentencia ve UN estado en los tres motores y en cualquier aislamiento —PostgreSQL toma la foto
   * por SENTENCIA en READ COMMITTED, InnoDB una vista de lectura por sentencia, SQLite una transacción de lectura
   * implícita—, así que no hace falta abrir una transacción REPEATABLE READ como `withSourceSnapshot` del reconcile:
   * eso costaría BEGIN/COMMIT por pregunta en el camino caliente y, con un pool de 1 (`:memory:`), retendría la única
   * conexión mientras el catálogo o un `resolveChain` SQL del consumidor esperan otra. Elegido por eso: una ida y
   * vuelta (antes dos), sin conexión retenida y sin nivel por motor.
   *
   * Lo que va DENTRO de la foto: los HECHOS (asignaciones —con el vínculo rol→permiso por `JOIN` cuando la parte lo
   * filtra— y denies). Lo que va FUERA, antes o después: el catálogo (memo contrastado con la versión compartida,
   * invariante 14) y la cadena del consumidor (`resolveChain`). «Cadena frente a hechos» (un `scopes.moved` entre el
   * `resolveChain` y la foto) depende del resolutor del consumidor y está DECLARADO en README «Limits» (fila «Torn
   * read»), no se arregla aquí.
   *
   * Columnas comunes de cada parte: `foto_kind`, `foto_scope_type`, `foto_scope_uuid`, `foto_role` y
   * `foto_permission` (`null` en la parte que no la tiene). Solo SQL estándar del query builder (M6). Una sola parte
   * es una sola `SELECT`, sin `UNION`. La guardia `database.decision.snapshot` cuenta las sentencias que tocan
   * `authz_assignments`/`authz_denies` por decisión: con dos, rojo.
   */
  private async readFoto(operation: string, parts: Array<FotoPart | null>): Promise<Foto> {
    const foto: Foto = { grant: [], deny: [], role: [] }
    const live = parts.filter((part): part is FotoPart => part !== null)
    if (live.length === 0) return foto
    const selects = live.map((part) =>
      part.query.select(
        db.raw(`'${FOTO_KINDS[part.kind]}' as foto_kind`),
        `${part.scope}_type as foto_scope_type`,
        `${part.scope}_uuid as foto_scope_uuid`,
        part.role ? `${part.role} as foto_role` : db.raw('null as foto_role'),
        part.permission ? `${part.permission} as foto_permission` : db.raw('null as foto_permission')
      )
    )
    const [head, ...rest] = selects
    const rows: any[] = await this.sql(operation, () => (rest.length ? head.unionAll(rest) : head))
    for (const row of rows) {
      const kind = row.foto_kind as FotoKind
      if (!(kind in foto)) {
        throw new AuthorizationInternalError(`database.${operation}: la foto devolvió una fila de una parte desconocida (${String(kind)})`)
      }
      foto[kind].push({
        scope_type: row.foto_scope_type,
        scope_uuid: row.foto_scope_uuid,
        role_uuid: row.foto_role ?? null,
        permission_uuid: row.foto_permission ?? null,
      })
    }
    return foto
  }

  /**
   * Por dónde escribe `operation` (L-3): la transacción ABIERTA del llamante
   * si llegó en `options.transaction` —validada contra la conexión de este
   * driver, la primaria de Lucid, por la que escribe todo lo demás: otra
   * conexión, un `QueryClient` o el `db` entero son 500 `E_AUTHZ_CONFIG`
   * ANTES de tocar nada—, o `db`. `external` dice cuál de los dos.
   *
   * Solo la ESCRITURA va por ella. La lectura de «¿ya existe?» de
   * `grant`/`deny` también, porque forma parte de la misma escritura (tiene
   * que ver lo que TU transacción ya escribió: un `grant` y su re-grant en la
   * misma transacción); el catálogo y `resolveChain` no (autoridad, L-1).
   */
  private writer(operation: string, options: WriteOptions | undefined): { client: WriteClient; external: boolean } {
    // Sin transacción, la conexión de ESCRITURA (2.5.2 · E3a): el «¿ya existe?» de `grant`/`deny` decide la escritura,
    // y por el `db` en dual, con `replicas`, leía la réplica (un `deny` recién quitado en la principal «ya existía»).
    if (options?.transaction === undefined || options.transaction === null) return { client: authorityClient(db), external: false }
    if (!this.transactionalWrites) {
      throw new UnsupportedOperationError(
        'transactionalWrites',
        operation,
        'database',
        'Este despliegue declara transactionalWrites: false en las opciones del driver (pool 1): { transaction } ' +
          'no se admite. Quita la opción (exige pool ≥ 2) o no pases transaction.'
      )
    }
    const trx = assertCallerTransaction(`database.${operation}`, options.transaction, { connection: db.primaryConnectionName })
    return { client: trx as unknown as WriteClient, external: true }
  }

  /**
   * Un INSERT que falla DENTRO de la transacción del llamante no se absorbe
   * (L-3). Fuera de ella `grant`/`deny` releen y se quedan con lo del ganador
   * (K4); dentro no se puede: en PostgreSQL la transacción ya está ABORTADA
   * (toda sentencia posterior es `25P02` hasta el rollback) y en REPEATABLE
   * READ (MySQL por defecto) la relectura no vería al ganador. Así que un
   * choque del UNIQUE sale como **409 `E_AUTHZ_WRITE_CONFLICT`** —«envenena
   * tu transacción: haz rollback y reintenta»—, un deadline vencido sigue
   * siendo el 503 `E_AUTHZ_BACKEND_TIMEOUT` que ya clasificó `sql()` (con
   * `onWrite` `indeterminate: true` en el manager) y cualquier otro fallo, su
   * 503. Nunca una segunda sentencia sobre una transacción que puede estar
   * abortada.
   */
  private poisoned(operation: string, error: unknown): never {
    if (isUniqueViolation(error)) {
      throw new WriteConflictError(
        `database.${operation}: el hecho lo escribió otra transacción mientras la tuya estaba abierta (choque del ` +
          'UNIQUE dentro de tu transacción). No se puede absorber ahí dentro: la transacción queda envenenada ' +
          '(en PostgreSQL, abortada). Haz rollback y reintenta.',
        { cause: error }
      )
    }
    throw error
  }

  private get expiry(): ExpiryCodec {
    // Decidir el dialecto no cuesta ninguna consulta: una vista por
    // prototipo (`withClock`/`withChainResolver`) hereda el codec del driver
    // si ya lo tiene y, si no, lo decide una vez para sí.
    this.expiryCodec ??= sqlExpiryCodec(db.connection())
    return this.expiryCodec
  }

  /** Asignación vigente: sin expiración o con expiración futura (estricta: la que vence AHORA ya no cuenta). */
  private whereActive(query: QueryBuilder, column: string = 'expires_at'): QueryBuilder {
    const now = this.expiry.bind(this.now())
    return query.where((builder) => {
      builder.whereNull(column).orWhere(column, '>', now as any)
    })
  }

  // Catálogo desde el memo (2A): una carga por proceso/driver, no una
  // consulta por pregunta. Un fallo de carga sale como 503, igual que antes.
  private async findPermission(slug: string, lane?: WriteAuthorityPool): Promise<{ uuid: string } | null> {
    // E3b: `deny`/`removeDeny` pasan el carril de su vista; las lecturas, nada (el memo de hoy).
    const catalog = lane === undefined ? await this.catalog.view() : await this.catalog[WRITE_VIEW](lane)
    return catalog.permission(slug)
  }

  /**
   * Filtro «asignación VISIBLE en algún nivel de la cadena» (3B · B2), en
   * SQL, sobre `authz_assignments as a` unida a `authz_roles as r`: por cada
   * nivel `i`, el scope exacto Y el rol declarado para ese nivel Y (global O
   * owner en `chain.slice(i)`). Sustituye a `whereScopeIn(chain)` en la
   * consulta de `authorize`: mismo número de consultas, ahora con el owner
   * decidido en la base (`owner_scope_key IN (...) OR 'global'`). La cadena
   * viene validada (nunca vacía); L0.1 se conserva por si acaso.
   */
  private whereVisibleAssignmentIn(query: QueryBuilder, chain: ScopeRef[]): QueryBuilder | null {
    if (chain.length === 0) return null
    const keysFrom = chainKeysFrom(chain)
    return query.where((outer) => {
      chain.forEach((s, i) => {
        outer.orWhere((level) => {
          level
            .where('a.scope_type', s.type)
            .where('a.scope_uuid', toDbScopeUuid(s))
            .where('r.scope_type', s.type)
            .where((owner) => {
              owner.where('r.owner_scope_key', GLOBAL_OWNER_KEY).orWhereIn('r.owner_scope_key', keysFrom[i])
            })
        })
      })
    })
  }

  async authorize(subject: SubjectRef, permission: string, scope: ScopeRef): Promise<boolean> {
    assertIdentity({ subject, permission, scope })
    const perm = await this.findPermission(permission)
    if (!perm) return false

    const chain = await this.chain(scope, 'authorize')
    if (!chain) return false

    const deniedQuery = whereScopeIn(
      db
        .from('authz_denies')
        .where('holder_type', subject.type)
        .where('holder_uuid', subject.uuid)
        .where('permission_uuid', perm.uuid),
      'scope',
      chain,
      'read'
    )
    if (!deniedQuery) return false

    // Una asignación vigente, en la cadena, cuyo rol concede el permiso Y es
    // visible en su nivel (global u owner ancestro-o-igual del scope de la
    // asignación, 3B · B2). `assignableAt`/`rank` no entran: composición.
    const grantedQuery = this.whereVisibleAssignmentIn(
      db
        .from('authz_assignments as a')
        .join('authz_role_permissions as rp', 'rp.role_uuid', 'a.role_uuid')
        .join('authz_roles as r', 'r.uuid', 'a.role_uuid')
        .where('rp.permission_uuid', perm.uuid)
        .where('a.holder_type', subject.type)
        .where('a.holder_uuid', subject.uuid),
      chain
    )
    if (!grantedQuery) return false

    // Los denies y las asignaciones en UNA foto (rotación 2 · cierre 3, L12): deny en la cadena ⇒ false; si no, una
    // asignación vigente que concede ⇒ true. Nunca dos sentencias: ver `readFoto`.
    const foto = await this.readFoto('authorize', [
      { kind: 'deny', query: deniedQuery, scope: 'scope', permission: 'permission_uuid' },
      { kind: 'grant', query: this.whereActive(grantedQuery, 'a.expires_at'), scope: 'a.scope', role: 'a.role_uuid' },
    ])
    return foto.deny.length === 0 && foto.grant.length > 0
  }

  async grant(
    subject: SubjectRef,
    role: RoleQuery,
    scope: ScopeRef,
    options: GrantOptions = {}
  ): Promise<GrantOutcome> {
    assertIdentity({ subject, role, scope, expiresAt: options.expiresAt })
    // Se escribe bajo la identidad canónica del árbol (K1), nunca bajo la
    // forma del llamante; y el rol tiene que EXISTIR en ese scope (3B · B2:
    // global, o local a un ancestro-o-igual), con una composición legal (B5).
    const chain = await this.knownScope(scope, 'grant')
    const [target] = chain
    const catalog = this.writeLane === undefined ? await this.catalog.view() : await this.catalog[WRITE_VIEW](this.writeLane)
    const declared = resolveRoleQuery(catalog, role, target, chainKeysFrom(chain)[0])
    assertRoleAssignableAt(catalog, declared)
    const roleUuid = declared.uuid
    // L-3: la ESCRITURA (y la lectura «¿ya existe?» que forma parte de ella)
    // va por la transacción del llamante si llegó; todo lo de arriba
    // (árbol, catálogo) fue por la conexión del motor.
    const { client, external } = this.writer('grant', options)

    const findExisting = () =>
      whereScopeIn(
        client
          .from('authz_assignments')
          .where('holder_type', subject.type)
          .where('holder_uuid', subject.uuid)
          .where('role_uuid', roleUuid),
        'scope',
        [target],
        'write'
      ).select('uuid', this.expiry.select('expires_at') as any)

    // Dos carreras posibles, ambas acotadas (2.5-B · K4): la fila que se
    // leyó desaparece antes del UPDATE (una purga concurrente) ⇒ se vuelve a
    // empezar como inserción; el INSERT choca con el unique (otro grant
    // concurrente) ⇒ se relee y se refresca lo del ganador. Ninguna deja un
    // «hecho» que no está escrito. Más de tres vueltas es contención
    // patológica: 503, nunca un bucle.
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await this.first('grant.find', findExisting)
      if (existing) {
        const refreshed = await this.refreshAssignment(existing, options.expiresAt, client)
        if (refreshed) return refreshed
        continue
      }

      // No había nada: la caducidad es la pedida, o ninguna.
      const expiresAt = options.expiresAt ?? null
      try {
        await this.sql('grant.insert', () =>
          client.table('authz_assignments').insert({
            uuid: uuidv7(),
            holder_type: subject.type,
            holder_uuid: subject.uuid,
            role_uuid: roleUuid,
            scope_type: target.type,
            scope_uuid: toDbScopeUuid(target),
            expires_at: this.expiry.toDb(expiresAt),
            // Sello de auditoría, no decisión (2.5-B · K5): reloj del sistema.
            created_at: systemClock(),
          })
        )
        return { existed: false, expiresAt }
      } catch (error) {
        // Dentro de la transacción del llamante no hay relectura que valga
        // (L-3, `poisoned`): 409 si fue el UNIQUE, si no el error tal cual.
        if (external) this.poisoned('grant', error)
        // Carrera check-then-insert: el unique (que cubre también el nivel app
        // vía centinela) la detecta — el perdedor degrada a re-grant sobre lo
        // que escribió el ganador (con la misma semántica de tres estados).
        // Si no era una carrera, el fallo del insert (ya clasificado) se propaga.
        const raced = await this.first('grant.race', findExisting)
        if (!raced) throw error
        const refreshed = await this.refreshAssignment(raced, options.expiresAt, client)
        if (refreshed) return refreshed
      }
    }
    throw new AuthorizationBackendError(
      'database',
      'grant',
      new Error(`la asignación de ${subject.type}:${subject.uuid} aparece y desaparece entre lecturas (contención); no se pudo dejar escrita`)
    )
  }

  /**
   * Re-grant sobre una asignación existente (L0.4): omitido preserva una
   * caducidad vigente (o revive una expirada sin caducidad), `null` la quita,
   * `Date` la fija. Solo se escribe si la caducidad cambia de verdad; si el
   * UPDATE no toca ninguna fila (otro proceso la borró entre la lectura y la
   * escritura, K4) devuelve `null`: no hay «existed: true» sobre nada.
   */
  private async refreshAssignment(
    row: { uuid: string; expires_at: unknown },
    requested: Date | null | undefined,
    client: WriteClient
  ): Promise<GrantOutcome | null> {
    const previous = this.expiry.fromDb(row.expires_at)
    const expiresAt = resolveGrantExpiry(previous, requested, this.now())
    if (!sameInstant(previous, expiresAt)) {
      const updated: unknown = await this.sql('grant.update', () =>
        client.from('authz_assignments').where('uuid', row.uuid).update({ expires_at: this.expiry.toDb(expiresAt) })
      )
      if (Number(Array.isArray(updated) ? updated[0] : updated) === 0) return null
    }
    return { existed: true, previousExpiresAt: previous, expiresAt }
  }

  async revoke(subject: SubjectRef, role: RoleQuery, scope: ScopeRef, options?: WriteOptions): Promise<void> {
    assertIdentity({ subject, role, scope })
    // Rol fuera del catálogo para ese nivel ⇒ 422, como en `grant` (D10). El
    // no-op es para una asignación inexistente de un rol válido. Se quitan
    // los hechos de TODOS los roles con ese nombre en el scope exacto (3B):
    // a lo sumo uno es visible ahí y los demás serían filas huérfanas; el
    // scope puede no existir ya para el árbol (D8), así que no se filtra por
    // visibilidad — quitar nunca concede.
    // Asentar · cierre 2 (D-1 del re-ataque; gemelo del 🟡 5 de `openfga`, K4): el catálogo de una ESCRITURA, con la
    // versión en fresco. Con el memo de `{ everyMs }` un local recién definido en otro proceso que ensombrece al global
    // no salía en `rolesToRevoke`: el DELETE no tocaba su fila y la asignación local seguía concediendo (un «revocado»
    // falso, mudo y persistente).
    const named = rolesToRevoke(await this.writeCatalog(), role, scope)
    // Sin cadena con la que canonizar, TODAS las ortografías de las que el
    // uuid puede ser alias (3b-8 · A4, mismo fan-out que `scopes.detached`):
    // con una sola, un alias hacía del DELETE un no-op silencioso y la fila
    // canónica seguía concediendo si el scope se restauraba.
    const targets = await this.canonicalTargets(scope, 'revoke')
    const { client } = this.writer('revoke', options)

    await this.sql('revoke', () =>
      whereScopeIn(
        client
          .from('authz_assignments')
          .where('holder_type', subject.type)
          .where('holder_uuid', subject.uuid)
          .whereIn(
            'role_uuid',
            named.map((r) => r.uuid)
          ),
        'scope',
        targets,
        'write'
      ).delete()
    )
  }

  async hasRole(subject: SubjectRef, role: RoleQuery, scope: ScopeRef): Promise<boolean> {
    assertIdentity({ subject, role, scope })
    const catalog = await this.catalog.view()
    const chain = await this.chain(scope, 'hasRole')
    if (!chain) return false
    // Identidad por uuid (3A · A2): en cada nivel de la cadena cuenta SOLO el
    // rol que el catálogo declara con ese slug para el tipo de ESE nivel
    // (L0.6) —con `{ slug, scopeType }` se recortan los niveles a ese tipo—
    // y la asignación se busca por `(scope, role_uuid)`, no por el slug de
    // un join: dos roles con el mismo slug y owner distinto (3B) no se
    // confunden. Sin rol declarado en ningún nivel no hay consulta que hacer.
    const targets = hasRoleTargets(catalog, role, chain)
    if (targets.length === 0) return false
    const query = db
      .from('authz_assignments as a')
      .where('a.holder_type', subject.type)
      .where('a.holder_uuid', subject.uuid)
      .where((outer) => {
        for (const { scope: s, roleUuid } of targets) {
          outer.orWhere((inner) => {
            inner.where('a.scope_type', s.type).where('a.scope_uuid', toDbScopeUuid(s)).where('a.role_uuid', roleUuid)
          })
        }
      })
    const found = await this.first('hasRole', () => this.whereActive(query, 'a.expires_at'))
    return Boolean(found)
  }

  async deny(subject: SubjectRef, permission: string, scope: ScopeRef, options?: WriteOptions): Promise<void> {
    assertIdentity({ subject, permission, scope })
    const perm = await this.findPermission(permission, this.writeLane)
    if (!perm) throw new UnknownPermissionError(permission)
    const [target] = await this.knownScope(scope, 'deny')
    const { client, external } = this.writer('deny', options)

    const findExisting = () =>
      whereScopeIn(
        client
          .from('authz_denies')
          .where('holder_type', subject.type)
          .where('holder_uuid', subject.uuid)
          .where('permission_uuid', perm.uuid),
        'scope',
        [target],
        'write'
      )

    const existing = await this.first('deny.find', findExisting)
    if (existing) return

    try {
      await this.sql('deny.insert', () =>
        client.table('authz_denies').insert({
          uuid: uuidv7(),
          holder_type: subject.type,
          holder_uuid: subject.uuid,
          permission_uuid: perm.uuid,
          scope_type: target.type,
          scope_uuid: toDbScopeUuid(target),
          created_at: systemClock(),
        })
      )
    } catch (error) {
      // Dentro de la transacción del llamante no se relee (L-3, `poisoned`).
      if (external) this.poisoned('deny', error)
      // Carrera: si otro proceso insertó el mismo deny, el unique lo detecta
      // y el resultado deseado ya existe.
      const raced = await this.first('deny.race', findExisting)
      if (!raced) throw error
    }
  }

  async removeDeny(subject: SubjectRef, permission: string, scope: ScopeRef, options?: WriteOptions): Promise<void> {
    assertIdentity({ subject, permission, scope })
    const perm = await this.findPermission(permission, this.writeLane)
    if (!perm) throw new UnknownPermissionError(permission)
    // Mismo fan-out que `revoke` (3b-8 · A4): quitar un deny de menos por un
    // alias sería un deny fantasma que nadie puede levantar.
    const targets = await this.canonicalTargets(scope, 'removeDeny')
    const { client } = this.writer('removeDeny', options)

    await this.sql('removeDeny', () =>
      whereScopeIn(
        client
          .from('authz_denies')
          .where('holder_type', subject.type)
          .where('holder_uuid', subject.uuid)
          .where('permission_uuid', perm.uuid),
        'scope',
        targets,
        'write'
      ).delete()
    )
  }

  async listSubjects(role: RoleQuery, scope: ScopeRef): Promise<SubjectRef[]> {
    assertIdentity({ role, scope })
    // Un rol que el catálogo no declara para ese nivel (en ningún owner) no
    // tiene holders (D5): nada que leer, ni árbol ni hechos. Un scope que el
    // árbol no conoce no existe para el motor (D8, K1): nada; uno que conoce
    // se lee bajo su identidad canónica, y el rol tiene que existir AHÍ (3B ·
    // B2: global o local a un ancestro-o-igual); se busca por su uuid (3A).
    const catalog = await this.catalog.view()
    const asked = normalizeRoleQuery(role)
    // Atajo D5: nada que leer (ni árbol ni hechos) si el catálogo no declara
    // NINGÚN rol que pueda responder — por uuid, si no existe; por slug, si
    // nadie lo declara para ese nivel.
    if (asked.uuid !== undefined ? catalog.roleByUuid(asked.uuid) === null : catalog.rolesNamed(asked.slug, asked.scopeType ?? scope.type).length === 0) {
      return []
    }
    const chain = await this.chain(scope, 'listSubjects')
    if (!chain) return []
    const declared = visibleRoleFor(catalog, asked, scope, chainKeysFrom(chain)[0])
    if (!declared) return []
    const query = whereScopeIn(
      db.from('authz_assignments as a').where('a.role_uuid', declared.uuid),
      'a.scope',
      [chain[0]],
      'read'
    )
    if (!query) return []
    const rows = await this.sql('listSubjects', () =>
      this.whereActive(query, 'a.expires_at').distinct('a.holder_type', 'a.holder_uuid')
    )

    return rows.map((row: any) => ({ type: row.holder_type, uuid: row.holder_uuid }))
  }

  async listRoles(subject: SubjectRef, scope: ScopeRef): Promise<string[]> {
    assertIdentity({ subject, scope })
    // Un scope que el árbol no conoce no existe para el motor (D8): nada.
    const chain = await this.chain(scope, 'listRoles')
    if (!chain) return []
    const query = whereScopeIn(
      db
        .from('authz_assignments as a')
        .where('a.holder_type', subject.type)
        .where('a.holder_uuid', subject.uuid),
      'a.scope',
      [chain[0]],
      'read'
    )
    if (!query) return []
    const rows = await this.sql('listRoles', () =>
      this.whereActive(query, 'a.expires_at').distinct('a.role_uuid')
    )
    // Del uuid al slug por el memo (3A · A2): un rol retirado del catálogo no
    // es membresía (D5), uno declarado para OTRO nivel tampoco, ni uno local
    // a un scope que ya no está en la cadena (3B · B2: la unit se movió).
    const catalog = await this.catalog.view()
    const keys = chainKeysFrom(chain)[0]
    const slugs = new Set<string>()
    for (const row of rows) {
      const declared = declaredRoleAt(catalog, row.role_uuid, chain[0].type, keys)
      if (declared) slugs.add(declared.slug)
    }
    return [...slugs]
  }

  /**
   * Roles directos vigentes del holder en cada scope de la cadena (2D · G5):
   * UNA consulta con `whereScopeIn(chain)` en vez de un `listRoles` por
   * nivel. El filtro por catálogo (D5) es el memo, por uuid (3A · A2): el
   * rol tiene que existir y estar declarado para el nivel de la asignación.
   * La cadena viene ya resuelta por el manager.
   */
  async rolesInChain(
    subject: SubjectRef,
    chain: ScopeRef[],
    options?: { authority?: boolean }
  ): Promise<Array<{ scope: ScopeRef; role: CatalogRoleRef }>> {
    // Ronda A1: con `authority` (la policy de delegación) los hechos salen de la conexión de ESCRITURA.
    if (options?.authority === true && !this.factsAuthority) return authorityFactsView(this).rolesInChain(subject, chain)
    assertIdentity({ subject })
    for (const scope of chain) assertScope(scope)
    const foto = await this.readFoto('rolesInChain', [this.rolesInChainPart(subject, chain)])
    return this.rolesInChainFrom(foto.role, chain)
  }

  /** La parte de la foto de `rolesInChain`: asignaciones vigentes del holder en los scopes de la cadena (`null` sin cadena). */
  private rolesInChainPart(subject: SubjectRef, chain: ScopeRef[]): FotoPart | null {
    const query = whereScopeIn(
      factsFrom(this.factsAuthority)
        .from('authz_assignments as a')
        .where('a.holder_type', subject.type)
        .where('a.holder_uuid', subject.uuid),
      'a.scope',
      chain,
      'read'
    )
    if (!query) return null
    return { kind: 'role', query: this.whereActive(query, 'a.expires_at'), scope: 'a.scope', role: 'a.role_uuid' }
  }

  /** De las filas de la foto a la respuesta de `rolesInChain` (catálogo DESPUÉS de la foto: es memo, no hechos). */
  private async rolesInChainFrom(rows: FotoRow[], chain: ScopeRef[]): Promise<Array<{ scope: ScopeRef; role: CatalogRoleRef }>> {
    const catalog = await this.catalog.view()
    const keysFrom = chainKeysFrom(chain)
    const levelOf = new Map(chain.map((s, i) => [dbScopeKey(s), i]))
    const result: Array<{ scope: ScopeRef; role: CatalogRoleRef }> = []
    const seen = new Set<string>()
    for (const row of rows) {
      // Visible desde el nivel de la ASIGNACIÓN (3B · B2): owner global o en la cadena desde ahí.
      const level = levelOf.get(rowScopeKey(row))
      if (level === undefined) continue
      const declared = declaredRoleAt(catalog, row.role_uuid!, row.scope_type, keysFrom[level])
      if (!declared) continue
      // Dedupe por IDENTIDAD (3D · M1: el uuid, no el slug): dos homónimos
      // asignados en el mismo scope son dos roles y cuentan los dos.
      const dedupe = `${rowScopeKey(row)}\u001f${declared.uuid}`
      if (seen.has(dedupe)) continue
      seen.add(dedupe)
      result.push({ scope: { type: row.scope_type, uuid: fromDbScopeUuid(row.scope_uuid) }, role: declared })
    }
    return result
  }

  async listRoleScopes(subject: SubjectRef, scopeType: ScopeType): Promise<ScopeRef[]> {
    assertIdentity({ subject, scopeType })
    const rows = await this.sql('listRoleScopes', () =>
      this.whereActive(
        db
          .from('authz_assignments as a')
          .where('a.holder_type', subject.type)
          .where('a.holder_uuid', subject.uuid)
          .where('a.scope_type', scopeType),
        'a.expires_at'
      ).distinct('a.scope_type', 'a.scope_uuid', 'a.role_uuid')
    )
    // Por scope: los roles asignados; cuenta si el árbol lo conoce (D8, una
    // consulta al resolutor por scope, que el memo por request amortiza) Y
    // alguno de sus roles existe ahí (D5; 3B · B2: declarado para ese nivel y
    // global u owner en la cadena).
    const catalog = await this.catalog.view()
    const byScope = new Map<string, { scope: ScopeRef; roles: string[] }>()
    for (const row of rows) {
      const k = rowScopeKey(row)
      if (!byScope.has(k)) byScope.set(k, { scope: { type: row.scope_type, uuid: fromDbScopeUuid(row.scope_uuid) }, roles: [] })
      byScope.get(k)!.roles.push(row.role_uuid)
    }
    const result: ScopeRef[] = []
    for (const { scope, roles } of byScope.values()) {
      const chain = await this.chain(scope, 'listRoleScopes')
      if (!chain) continue
      const keys = chainKeysFrom(chain)[0]
      if (roles.some((uuid) => this.visibleAt(catalog, uuid, scope, keys))) result.push(scope)
    }
    return result
  }

  /** ¿El rol (por uuid) existe en el scope cuya cadena tiene esas claves? (3B · B2, `declaredRoleAt`) */
  private visibleAt(catalog: CatalogView, roleUuid: string, scope: ScopeRef, chainKeys: readonly string[]): boolean {
    return declaredRoleAt(catalog, roleUuid, scope.type, chainKeys) !== null
  }

  async listScopes(subject: SubjectRef, permission: string): Promise<ScopeRef[]> {
    assertIdentity({ subject, permission })
    const perm = await this.findPermission(permission)
    if (!perm) return []
    // Las asignaciones que conceden y los denies del permiso en UNA foto (rotación 2 · cierre 3, L12): antes eran dos
    // sentencias y un offboarding (revoke, luego removeDeny) entre ellas listaba un scope que ningún estado concedía.
    const foto = await this.readFoto('listScopes', [this.grantsOfPart(subject, perm.uuid), this.deniesPart(subject, perm.uuid)])
    return this.listScopesFrom(foto.grant, foto.deny)
  }

  /** La parte «asignaciones vigentes del holder cuyo rol concede el permiso», en todo scope (la de `listScopes`). */
  private grantsOfPart(subject: SubjectRef, permissionUuid: string): FotoPart {
    const query = this.whereActive(
      factsFrom(this.factsAuthority)
        .from('authz_assignments as a')
        .join('authz_role_permissions as rp', 'rp.role_uuid', 'a.role_uuid')
        .where('rp.permission_uuid', permissionUuid)
        .where('a.holder_type', subject.type)
        .where('a.holder_uuid', subject.uuid),
      'a.expires_at'
    )
    return { kind: 'grant', query, scope: 'a.scope', role: 'a.role_uuid', permission: 'rp.permission_uuid' }
  }

  /** La parte «denies del holder» (de UN permiso si se da; si no, todos), en todo scope. */
  private deniesPart(subject: SubjectRef, permissionUuid?: string): FotoPart {
    const query = factsFrom(this.factsAuthority).from('authz_denies').where('holder_type', subject.type).where('holder_uuid', subject.uuid)
    if (permissionUuid !== undefined) query.where('permission_uuid', permissionUuid)
    return { kind: 'deny', query, scope: 'scope', permission: 'permission_uuid' }
  }

  /**
   * De la foto a la respuesta de `listScopes` (árbol y catálogo DESPUÉS de la foto). `denies` son los del permiso: por
   * scope, el conjunto de roles que conceden; el scope se lista si el árbol lo conoce, alguno de esos roles existe ahí
   * (3B · B2) y ningún deny de la cadena lo bloquea — exactamente lo que `authorize` diría.
   */
  private async listScopesFrom(grants: FotoRow[], denies: FotoRow[]): Promise<ScopeRef[]> {
    const deniedKeys = new Set(denies.map((d) => `${d.scope_type}:${fromDbScopeUuid(d.scope_uuid) ?? ''}`))
    const catalog = await this.catalog.view()
    const byScope = new Map<string, { scope: ScopeRef; roles: string[] }>()
    for (const row of grants) {
      const k = rowScopeKey(row)
      if (!byScope.has(k)) byScope.set(k, { scope: { type: row.scope_type, uuid: fromDbScopeUuid(row.scope_uuid) }, roles: [] })
      byScope.get(k)!.roles.push(row.role_uuid!)
    }
    const result: ScopeRef[] = []
    for (const { scope: candidate, roles } of byScope.values()) {
      // Un scope que el árbol ya no conoce no concede (authorize daría false):
      // no se lista, igual que uno denegado.
      const chain = await this.chain(candidate, 'listScopes')
      if (!chain) continue
      const keys = chainKeysFrom(chain)[0]
      if (!roles.some((uuid) => this.visibleAt(catalog, uuid, candidate, keys))) continue
      const blocked = chain.some((s) => deniedKeys.has(`${s.type}:${s.uuid ?? ''}`))
      if (!blocked) result.push(candidate)
    }
    return result
  }

  /**
   * Denies directos del holder (2.1, B5): del scope exacto o todos. Solo los
   * de permisos que el catálogo declara (memo); los de scopes que el árbol
   * no conoce no se listan (D8), como en `listRoleScopes`.
   */
  async listDenies(subject: SubjectRef, scope?: ScopeRef, options?: { authority?: boolean }): Promise<DenyRef[]> {
    // Ronda A1: con `authority` (la policy de delegación sin foto) los denies salen de la conexión de ESCRITURA.
    if (options?.authority === true && !this.factsAuthority) return authorityFactsView(this).listDenies(subject, scope)
    assertIdentity(scope ? { subject, scope } : { subject })
    const chain = scope ? await this.chain(scope, 'listDenies') : null
    if (scope && !chain) return []
    const base = factsFrom(this.factsAuthority)
      .from('authz_denies')
      .where('holder_type', subject.type)
      .where('holder_uuid', subject.uuid)
    const query = chain ? whereScopeIn(base, 'scope', [chain[0]], 'read') : base
    if (!query) return []
    const foto = await this.readFoto('listDenies', [{ kind: 'deny', query, scope: 'scope', permission: 'permission_uuid' }])
    return this.deniesFrom(foto.deny, scope === undefined)
  }

  /** De las filas de denies a `DenyRef[]` (catálogo y, sin `scope` pedido, árbol DESPUÉS de la foto). */
  private async deniesFrom(rows: FotoRow[], resolveEach: boolean): Promise<DenyRef[]> {
    const view = await this.catalog.view()
    const result: DenyRef[] = []
    for (const row of rows) {
      const permission = view.permissionSlug(row.permission_uuid!)
      if (!permission) continue
      const denyScope: ScopeRef = { type: row.scope_type, uuid: fromDbScopeUuid(row.scope_uuid) }
      if (resolveEach && !(await this.chain(denyScope, 'listDenies'))) continue
      result.push({ permission, scope: denyScope })
    }
    return result
  }

  /**
   * **Varias lecturas del puerto en UNA foto** (rotación 2 · cierre 3, L12; método OPCIONAL del puerto,
   * `AuthorizationDriver.readSnapshot`, capacidad `snapshotDecisions`). Es lo que el manager usa para las decisiones
   * que COMPONE con dos métodos del puerto —`effectivePermissions` y la policy de delegación (`rolesInChain` +
   * `listDenies`), `authorizedScopes` (`listScopes` + `listDenies`)—: cada respuesta pedida es EXACTAMENTE la del método
   * homónimo, y todas salen de la MISMA foto de los hechos (`readFoto`: una sentencia). Lo no pedido no viene.
   * Árbol y catálogo se leen después de la foto, como en cada método suelto.
   */
  async readSnapshot(subject: SubjectRef, reads: SnapshotReads, options?: { authority?: boolean }): Promise<SnapshotAnswer> {
    // Ronda A1: con `authority` (la policy de delegación de roles locales: decide una ESCRITURA) la foto entera sale de
    // la conexión de escritura. Sin ella (`effectivePermissions`, `authorizedScopes`), como siempre.
    if (options?.authority === true && !this.factsAuthority) return authorityFactsView(this).readSnapshot(subject, reads)
    assertIdentity({ subject })
    const asked = assertSnapshotReads(reads)
    const chain = asked.rolesInChain
    const perm = asked.listScopes !== undefined ? await this.findPermission(asked.listScopes) : null
    // Los denies: todos si se pidió `listDenies`; si solo hace falta para `listScopes`, los de ese permiso.
    const wantsDenies = asked.listDenies === true || perm !== null
    const foto = await this.readFoto('readSnapshot', [
      chain ? this.rolesInChainPart(subject, chain) : null,
      perm ? this.grantsOfPart(subject, perm.uuid) : null,
      wantsDenies ? this.deniesPart(subject, asked.listDenies === true ? undefined : perm!.uuid) : null,
    ])
    const answer: SnapshotAnswer = {}
    if (chain) answer.rolesInChain = await this.rolesInChainFrom(foto.role, chain)
    if (asked.listScopes !== undefined) {
      answer.listScopes = perm ? await this.listScopesFrom(foto.grant, foto.deny.filter((d) => d.permission_uuid === perm.uuid)) : []
    }
    if (asked.listDenies === true) answer.listDenies = await this.deniesFrom(foto.deny, true)
    return answer
  }

  /**
   * Borra asignaciones y denies del scope exacto, en una transacción. Si el
   * árbol aún lo conoce se purga su identidad canónica (K1); si ya no (el
   * consumidor borró la fila antes de avisar) se purga tal cual llegó. Con
   * `DELETE` en SQL la propia sentencia demuestra el cero: no hay residuo
   * posible.
   */
  async purgeScope(purged: ScopeRef): Promise<void> {
    assertScope(purged)
    if (purged.type === APP_SCOPE_TYPE) {
      throw new InvalidIdentityError('purgeScope: la raíz `app` no se purga')
    }
    const scope = await this.canonicalOrSelf(purged, 'purgeScope')
    // La transacción no es un builder: `guardSql` no puede fijarle el
    // deadline, así que cada DELETE pasa por él por separado (D4). El guard
    // exterior clasifica lo que falle al abrir o confirmar la transacción.
    await this.sql('purgeScope', () =>
      db.transaction(async (trx) => {
        await this.sql('purgeScope.assignments', () =>
          trx
            .from('authz_assignments')
            .where('scope_type', scope.type)
            .where('scope_uuid', toDbScopeUuid(scope))
            .delete()
        )
        await this.sql('purgeScope.denies', () =>
          trx
            .from('authz_denies')
            .where('scope_type', scope.type)
            .where('scope_uuid', toDbScopeUuid(scope))
            .delete()
        )
      })
    )
  }

  /**
   * Purga un rol con sus hechos (3B · B4): sus asignaciones en TODOS los
   * scopes, sus vínculos y la fila, en UNA transacción que sube la versión
   * compartida del catálogo como última sentencia (`withAuthzCatalogWrite`):
   * los demás procesos dejan de verlo en su siguiente pregunta. Se lee la
   * fila en fresco (no el memo): purgar es escribir. Con `DELETE` la propia
   * sentencia demuestra el cero. Global o local: la barrera «los globales son
   * inmutables» es del manager (`deleteScopedRole`); por aquí (plataforma,
   * `manager.driver()`) se purga lo que se pida.
   */
  async purgeRole(roleUuid: string): Promise<void> {
    assertCatalogUuid('rol', roleUuid)
    // Ronda A1 · 2b: la existencia decide la purga: de la conexión de ESCRITURA (con `replicas`, la réplica no la ve aún).
    const existing = await this.first('purgeRole.role', () => authorityClient(db).from('authz_roles').where('uuid', roleUuid).select('uuid'))
    if (!existing) throw new UnknownRoleError(roleUuid)
    try {
      await this.sql('purgeRole', () =>
        withAuthzCatalogWrite(
          async (trx) => {
            await this.sql('purgeRole.assignments', () => trx.from('authz_assignments').where('role_uuid', roleUuid).delete())
            await this.sql('purgeRole.links', () => trx.from('authz_role_permissions').where('role_uuid', roleUuid).delete())
            const deleted: unknown = await this.sql('purgeRole.role.delete', () => trx.from('authz_roles').where('uuid', roleUuid).delete())
            if (Number(Array.isArray(deleted) ? deleted[0] : deleted) === 0) throw new UnknownRoleError(roleUuid)
          },
          { driver: 'database', timeoutMs: this.timeoutMs }
        )
      )
    } finally {
      // Como el sync (2A): este proceso lo ve al instante también con `everyMs`.
      this.catalog.invalidate()
    }
  }

  /**
   * Cuántos hechos VIGENTES tiene cada rol, en todos los scopes (3b-2j). Es
   * lo que `pruneOrphanRoles` necesita para decir si un huérfano todavía
   * concede, y es una pregunta del PUERTO porque los hechos son del driver:
   * aquí son filas de `authz_assignments`, en `openfga` son tuplas del store.
   *
   * Una consulta agrupada para todos los uuids (no una por rol) y la misma
   * caducidad ESTRICTA que el resto del driver, con SU reloj (`whereActive`,
   * J1): la asignación que vence ahora ya no cuenta, como no cuenta en
   * `authorize`. Un rol sin hechos —o que no está en la tabla— es `0`.
   */
  async countRoleAssignments(roleUuids: string[]): Promise<number[]> {
    for (const uuid of roleUuids) assertCatalogUuid('rol', uuid)
    if (roleUuids.length === 0) return []
    // Ronda A1 · 2a: el recuento decide si `prune-orphans` avisa de que el rol aún concede: de la conexión de ESCRITURA.
    const rows = await this.sql('countRoleAssignments', () =>
      this.whereActive(authorityClient(db).from('authz_assignments').whereIn('role_uuid', roleUuids))
        .groupBy('role_uuid')
        .select('role_uuid')
        .count('* as total')
    )
    const totals = new Map<string, number>()
    for (const row of rows) totals.set(String(row.role_uuid), Number(row.total ?? row.count ?? 0))
    return roleUuids.map((uuid) => totals.get(uuid) ?? 0)
  }

  /* ── `authz:reconcile --to=database` (3b-3b) ─────────────────────────── */

  /**
   * **Rehace `authz_assignments`/`authz_denies` desde los hechos de OTRO
   * driver** — la vuelta de la migración, y con ella la simetría que el dueño
   * compró: «todo en un driver o todo en otro».
   *
   * Qué se migra y qué NO, y por qué:
   *  - **los HECHOS, sí**: es lo único que vive en el otro driver. Llegan por
   *    `source.facts` —el puerto `enumerateFacts`, paginado— y no por SQL:
   *    aquí el origen es un store, no una tabla de este paquete.
   *  - **el ÁRBOL, no**. En esta dirección el árbol NO se migra: el driver
   *    `database` lo lee de las tablas del CONSUMIDOR en cada pregunta
   *    (`resolveChain`), que son su fuente de verdad. Copiarlo a algún sitio
   *    sería inventarse una segunda copia y con ella una deriva que hoy no
   *    existe. Se usa, eso sí, para decidir qué hecho es migrable
   *    (`unknown-scope`) y bajo qué identidad CANÓNICA se escribe
   *    (invariante 17).
   *  - **el CATÁLOGO, tampoco**: es propiedad local SIEMPRE (regla de higiene
   *    del paquete), ya está en `authz_*` y ningún driver es su fuente. Aquí
   *    solo se usa para traducir: un `roleUuid` que el catálogo no declara y
   *    un permiso que no existe no son hechos migrables.
   *
   * Por eso `phases.root`, `phases.catalog` y `phases.tree` son CERO en esta
   * dirección, y todo el movimiento está en `phases.facts`. Es una respuesta,
   * no un hueco: los ceros dicen «aquí no hay nada derivado que rehacer».
   *
   * El resto del contrato es el mismo que en la ida (3b-3a): idempotente (la
   * segunda pasada escribe cero), `dryRun` es el VERIFICADOR y es read-only
   * por contrato —**un `--fix` está prohibido** (cruce 4 · S18) y no se
   * implementa ni se deja preparado—, nunca silenciosa (`skipped{motivo}` +
   * `details`), los hechos que sobran solo se borran con `prune`, y el
   * seguro del origen ciego (`E_AUTHZ_MASS_RECONCILE_REFUSED`) se aplica
   * igual: un origen que devuelve CERO hechos y un `--prune` detrás vacían
   * la base, y eso es casi siempre apuntar al store equivocado.
   */
  async reconcile(source: ReconcileSource, options: ReconcileOptions = {}): Promise<ReconcileReport> {
    const dryRun = options.dryRun === true
    const prune = options.prune === true
    const batchSize = reconcileBatchSize(options.batchSize)
    const maxTuples = reconcileMaxTuples(options.maxTuples)
    const catalog = await this.catalog.view()
    const now = this.now()

    const skipped: Record<string, number> = {}
    const details: ReconcileSkip[] = []
    const note = (kind: ReconcileSkip['kind'], reason: string, detail: string) => {
      skipped[reason] = (skipped[reason] ?? 0) + 1
      if (details.length < RECONCILE_MAX_DETAILS) details.push({ kind, reason, detail })
    }

    /** `[scope canónico, ...]` memoizado: el árbol del consumidor manda. */
    const chains = new Map<string, ScopeRef[] | null>()
    const canonical = async (scope: ScopeRef): Promise<ScopeRef | null> => {
      const key = dbScopeKey(scope)
      if (!chains.has(key)) {
        chains.set(key, await resolveChain(source.resolveChain, scope, 'reconcile'))
      }
      const chain = chains.get(key)!
      return chain === null ? null : chain[0]
    }

    /* 1. Los HECHOS del origen, paginados por el puerto. */
    const wantedAssignments = new Map<string, { row: AssignmentRow; expiresAt: Date | null; detail: string }>()
    const wantedDenies = new Map<string, DenyRow>()
    let sourceFacts = 0
    /**
     * Hechos del origen que RESPALDAN algo en el destino (3b-8 · B1). El
     * seguro de borrado masivo miraba `sourceFacts`, el conteo CRUDO — se
     * incrementa ANTES de cada skip—, así que un origen cuyos hechos se
     * descartan TODOS (caducados, scopes que ya no resuelven: la firma de un
     * store equivocado o de un resolutor ciego) lo esquivaba y `--prune`
     * vaciaba `authz_assignments`/`authz_denies` sin una sola pregunta. Es el
     * primo del 🔴 del lote 5, un escalón abajo: el seguro miraba si el
     * origen estaba VACÍO, no si estaba VACÍO DE HECHOS UTILIZABLES.
     */
    let usableFacts = 0
    const enumerate = source.facts
    if (typeof enumerate !== 'function') {
      throw new UnsupportedOperationError(
        'enumerateFacts',
        'authz:reconcile --to=database',
        'origen',
        `El ORIGEN de la migración tiene que saber enumerar sus hechos: sin eso, esta pasada leería ` +
          `cero hechos y con --prune vaciaría 'authz_assignments'/'authz_denies'. El driver 'database' ` +
          `no lo implementa a propósito (sus hechos SON esas tablas).`
      )
    }
    let after: string | undefined
    const seenCursors = new Set<string>()
    for (let page = 0; ; page++) {
      const got = await enumerate({ limit: batchSize, after })
      if (got.facts.length > batchSize) {
        throw new AuthorizationInternalError(
          `authz:reconcile: el origen devolvió ${got.facts.length} hechos con limit=${batchSize}`
        )
      }
      for (const skip of got.skipped ?? []) note(skip.kind, skip.reason, skip.detail)
      for (const fact of got.facts) {
        sourceFacts += 1
        if (sourceFacts > maxTuples) {
          throw new ReconcileTooLargeError(
            `authz:reconcile --to=database: el ORIGEN pasa de maxTuples (${maxTuples}) hechos y la pasada ` +
              `necesita comparar contra el estado ENTERO del destino, que entra en memoria. Sube maxTuples ` +
              `si tu proceso lo aguanta; no hay migración por particiones en esta versión.`
          )
        }
        const target = await canonical(fact.scope)
        if (target === null) {
          note(fact.kind, 'unknown-scope', fact.detail)
          continue
        }
        if (fact.kind === 'assignment') {
          if (fact.expiresAt !== null && fact.expiresAt !== undefined && fact.expiresAt <= now) {
            note('assignment', 'expired', fact.detail)
            continue
          }
          const role = fact.roleUuid ? catalog.roleByUuid(fact.roleUuid) : null
          if (!role) {
            note('assignment', 'unknown-role', fact.detail)
            continue
          }
          const row: AssignmentRow = {
            holder_type: fact.holder.type,
            holder_uuid: fact.holder.uuid,
            role_uuid: role.uuid,
            scope_type: target.type,
            scope_uuid: toDbScopeUuid(target),
          }
          // **Dos hechos del origen que colapsan en UNA fila** (S15, medido):
          // el store distingue `scope:unit|AAA` de `scope:unit|aaa` y la tabla
          // del consumidor no puede tener las dos (columna `uuid` en
          // PostgreSQL, collation `*_ci` en MySQL), así que la cadena
          // canónica las funde. No se pierde en silencio: se cuenta con su
          // motivo, y la fila se queda con la caducidad que MÁS dura —que es
          // lo que el origen respondía, donde bastaba con que UNA siguiera
          // viva—.
          usableFacts += 1
          const key = assignmentKey(row)
          const before = wantedAssignments.get(key)
          if (before) {
            note('assignment', 'folded-scope', `${before.detail} ≡ ${fact.detail}`)
          }
          const expiresAt = fact.expiresAt ?? null
          if (!before || longerExpiry(before.expiresAt, expiresAt) === expiresAt) {
            wantedAssignments.set(key, { row, expiresAt, detail: fact.detail })
          }
          continue
        }
        const permission = fact.permission ? catalog.permission(fact.permission) : null
        if (!permission) {
          note('deny', 'unknown-permission', fact.detail)
          continue
        }
        const row: DenyRow = {
          holder_type: fact.holder.type,
          holder_uuid: fact.holder.uuid,
          permission_uuid: permission.uuid,
          scope_type: target.type,
          scope_uuid: toDbScopeUuid(target),
        }
        // Cierre-2 de L11 (C1): un deny que el origen guarda con una condición ajena se migra como deny (fail-closed:
        // perderlo concedería) pero se DECLARA: `invalid-condition` es deriva y el operador decide.
        if (fact.invalidCondition !== undefined) {
          note('deny', 'invalid-condition', `${fact.detail} (${fact.invalidCondition})`)
        }
        usableFacts += 1
        const denyId = denyKey(row)
        if (wantedDenies.has(denyId)) note('deny', 'folded-scope', fact.detail)
        wantedDenies.set(denyId, row)
      }
      const cursor = got.cursor
      if (!cursor) break
      if (seenCursors.has(cursor)) {
        throw new AuthorizationInternalError(
          `authz:reconcile: el cursor del origen se repite (página ${page + 1}); no avanza`
        )
      }
      seenCursors.add(cursor)
      after = cursor
    }

    /* 2. El DESTINO entero, tal como está. */
    const phases = emptyReconcilePhases()
    const inserts: any[] = []
    const updates: Array<{ uuid: string; expiresAt: Date | null }> = []
    const deletes = { assignments: [] as string[], denies: [] as string[] }
    const seenAssignments = new Set<string>()
    const seenDenies = new Set<string>()
    let destinationRows = 0
    const countDestination = () => {
      destinationRows += 1
      if (destinationRows > maxTuples) {
        throw new ReconcileTooLargeError(
          `authz:reconcile --to=database: el DESTINO pasa de maxTuples (${maxTuples}) filas y la pasada ` +
            `necesita la foto entera para saber qué sobra. Sube maxTuples si tu proceso lo aguanta; ` +
            `no hay migración por particiones en esta versión.`
        )
      }
    }

    await this.eachReconcileRow(
      'reconcile.assignments',
      batchSize,
      (query) =>
        query
          .from('authz_assignments')
          .select('uuid', 'holder_type', 'holder_uuid', 'role_uuid', 'scope_type', 'scope_uuid')
          .select(this.expiry.select('expires_at') as any),
      (row: any) => {
        countDestination()
        const key = assignmentKey(row)
        const target = wantedAssignments.get(key)
        if (target) {
          seenAssignments.add(key)
          if (sameInstant(this.expiry.fromDb(row.expires_at), target.expiresAt)) {
            phases.facts.unchanged += 1
            return
          }
          phases.facts.updated += 1
          updates.push({ uuid: String(row.uuid), expiresAt: target.expiresAt })
          return
        }
        phases.facts.extra += 1
        if (!prune) {
          note('assignment', 'extra-fact', reconcileRowLabel(row))
          return
        }
        phases.facts.deleted += 1
        deletes.assignments.push(String(row.uuid))
      }
    )

    await this.eachReconcileRow(
      'reconcile.denies',
      batchSize,
      (query) =>
        query
          .from('authz_denies')
          .select('uuid', 'holder_type', 'holder_uuid', 'permission_uuid', 'scope_type', 'scope_uuid'),
      (row: any) => {
        countDestination()
        const key = denyKey(row)
        if (wantedDenies.has(key)) {
          seenDenies.add(key)
          phases.facts.unchanged += 1
          return
        }
        phases.facts.extra += 1
        if (!prune) {
          note('deny', 'extra-fact', reconcileRowLabel(row))
          return
        }
        phases.facts.deleted += 1
        deletes.denies.push(String(row.uuid))
      }
    )

    for (const [key, target] of wantedAssignments) {
      if (seenAssignments.has(key)) continue
      phases.facts.written += 1
      inserts.push({
        table: 'authz_assignments',
        row: {
          uuid: uuidv7(),
          ...target.row,
          expires_at: this.expiry.toDb(target.expiresAt),
          created_at: systemClock(),
        },
      })
    }
    for (const [key, row] of wantedDenies) {
      if (seenDenies.has(key)) continue
      phases.facts.written += 1
      inserts.push({ table: 'authz_denies', row: { uuid: uuidv7(), ...row, created_at: systemClock() } })
    }

    /* 3. El seguro del origen ciego (AA2 aplicado a la migración; 3b-8 · B1:
     *    sobre los hechos UTILIZABLES, no el conteo crudo — un origen que
     *    devuelve N hechos y los N se descartan sigue siendo un origen que
     *    no respalda NADA de lo que `--prune` va a borrar). */
    const massDelete = prune && phases.facts.deleted > 0 && usableFacts === 0
    if (massDelete && !dryRun && options.allowMassDelete !== true) {
      throw new MassReconcileRefusedError(
        `authz:reconcile --to=database --prune borraría ${phases.facts.deleted} fila(s) de hechos y el ORIGEN ` +
          `no ha devuelto NI UN hecho utilizable (${sourceFacts} leídos, todos descartados — mira 'skipped'). ` +
          `Eso es la firma de un store equivocado (o vacío, o de un árbol que ya no resuelve ninguno de sus ` +
          `scopes), no de una base que sobra: esta pasada dejaría 'authz_assignments'/'authz_denies' sin nada ` +
          `concedido. Comprueba el --from y el store; si de verdad quieres vaciarlas, --allow-mass-delete.`
      )
    }

    /* 4. Aplicar. Deletes primero: si muere a medias, el destino queda de
     *    MENOS (fail-closed), nunca con dos filas del mismo hecho. */
    if (!dryRun) {
      for (let i = 0; i < deletes.assignments.length; i += batchSize) {
        const slice = deletes.assignments.slice(i, i + batchSize)
        await this.sql('reconcile.delete.assignments', () => db.from('authz_assignments').whereIn('uuid', slice).delete())
      }
      for (let i = 0; i < deletes.denies.length; i += batchSize) {
        const slice = deletes.denies.slice(i, i + batchSize)
        await this.sql('reconcile.delete.denies', () => db.from('authz_denies').whereIn('uuid', slice).delete())
      }
      for (const update of updates) {
        await this.sql('reconcile.update', () =>
          db.from('authz_assignments').where('uuid', update.uuid).update({ expires_at: this.expiry.toDb(update.expiresAt) })
        )
      }
      for (const table of ['authz_assignments', 'authz_denies']) {
        const rows = inserts.filter((i) => i.table === table).map((i) => i.row)
        for (let i = 0; i < rows.length; i += batchSize) {
          const slice = rows.slice(i, i + batchSize)
          await this.sql('reconcile.insert', () => db.table(table).insert(slice))
        }
      }
    }

    const totals = sumReconcilePhases(phases)
    return {
      to: 'database',
      dryRun,
      prune,
      ...totals,
      phases,
      skipped,
      details,
      // El árbol NO se migra en esta dirección, así que no hay ciclos que
      // reportar ni aristas de más: los ciclos del árbol del consumidor los
      // ve `--to=openfga`, que es quien lo copia.
      cycles: [],
      drift: { rootMarker: false, multiParent: [], roleVisibility: 0, pendingRelay: 0, deadRelay: 0 },
      massDelete,
      allowMassDelete: options.allowMassDelete === true,
    }
  }

  /**
   * Pasea una tabla `authz_*` por lotes con cursor sobre `uuid` (PK: orden
   * total y estable). Lo mismo que hace `openfga.reconcile` con el origen,
   * por el mismo motivo: una base grande no entra entera de golpe.
   */
  private async eachReconcileRow(
    operation: string,
    batchSize: number,
    build: (query: any) => any,
    handle: (row: any) => void
  ): Promise<void> {
    let after: string | undefined
    for (;;) {
      const rows: any[] = await this.sql(operation, () => {
        // Ronda A1 · 2c: el DESTINO decide qué se escribe, actualiza o borra: de la conexión de ESCRITURA.
        const query = build(authorityClient(db))
        if (after !== undefined) query.where('uuid', '>', after)
        return query.orderBy('uuid', 'asc').limit(batchSize)
      })
      for (const row of rows) handle(row)
      if (rows.length < batchSize) return
      after = String(rows[rows.length - 1].uuid)
    }
  }
}

