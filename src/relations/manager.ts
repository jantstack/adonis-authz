/**
 * `RelationsManager` — la fachada de ReBAC (Fase 4, lote 4-2).
 *
 * Es el análogo de `AuthorizationManager` para el puerto `RelationsDriver`:
 * aplica la POLICY antes de tocar el driver y despacha la auditoría después.
 * Lo que fija este lote:
 *
 *  - **F-05 (cierre del 🔴 del auditor)**: `relate`/`unrelate` con un
 *    `object.type` o una `relation` que NO estén declarados en
 *    `defineRelationsConfig` ⇒ 422 ANTES de llamar al driver. Junto con ⚪4
 *    (un tipo reservado no se puede declarar) hace IMPOSIBLE que un `relate`
 *    componga el id de un `role_binding` real y escale a `roles.authorize`.
 *  - **R-13**: `assertWrite` PURO (obligatorio aquí, a diferencia de
 *    `roles/`): si rechaza, nada toca el driver.
 *  - `actor` en `onRelationWrite` (auditoría del consumidor sin
 *    `AsyncLocalStorage`).
 *  - `membersOf` como método OPCIONAL DISTINTO de `listSubjects`: si el driver
 *    no lo trae (`membersOfNative: false`) ⇒ 500 `E_AUTHZ_UNSUPPORTED`
 *    nombrándolo, jamás un `skip`.
 *
 * Pureza (regla 2): solo depende del puerto, los errores, la gramática
 * compartida y `defineRelationsConfig`. Nada de `manager`/`drivers/*`.
 */
import { writeAuthorityPoolFrom, type WriteAuthorityPool } from '../shared/write_authority_pool.js'
import type { WriteAuthorityPoolOption } from '../define_config.js'
import {
  ActorRequiredError,
  AuthorizationBackendTimeoutError,
  AuthorizationConfigError,
  AuthorizationInternalError,
  UnsupportedOperationError,
  isPartialWrite,
} from '../errors.js'
import { assertPartition, assertSubject, assertRelationId, assertExpiresAt, scopeKey } from '../identity.js'
import { isClock, systemClock } from '../clock.js'
import { assertNotFrozenRow } from '../freeze.js'
import type {
  RelObject,
  RelSubject,
  RelationRef,
  RelationWriteEvent,
  RelationWriteOptions,
  RelationsDriver,
  RelationsDriverCapabilities,
  RelationObjectsPage,
  RelationSubjectsPage,
  RelationPage,
  RelationTuple,
  RelationTuplePage,
  RelationTransactionOptions,
  RelationPurgeOptions,
  RelationDenyOptions,
  RelationDecision,
  ScopeRef,
  SubjectRef,
} from '../types.js'
import { isRelUserset, normalizeRelationsCapabilities } from '../types.js'
import {
  assertRelationDeclared,
  assertObjectTypeDeclared,
  assertUsersetSubject,
  assertRelationDenyable,
  assertDenySubject,
  assertDenyNoExpiry,
} from './define_relations_config.js'
import type { RelationsConfig } from './define_relations_config.js'
import { assertCheckManyObjects } from './check_many.js'
import { assertEnumeratePage, assertNoListPage } from './page.js'

export interface RelationsManagerOptions {
  /**
   * Comprobación PURA de escritura (R-13): recibe la referencia completa de la
   * tupla (sujeto, relación, objeto, partición, operación) y LANZA para
   * rechazarla. Corre DESPUÉS de F-05 y ANTES de tocar el driver. **No
   * devuelve veredictos**: todo retorno distinto de `undefined` —una promesa,
   * un `false`, un `true`, una función con `.then`— es 500 `E_AUTHZ_CONFIG`
   * antes del driver (2.4.0-alpha.3 y su cierre: un `false` devuelto no
   * denegaba nada y la escritura entraba).
   */
  assertWrite?(ref: RelationRef): void
  /**
   * Auditoría: se notifica DESPUÉS de que el driver vuelva, con el `actor`
   * (validado), `transactional: true` con `{ transaction }` e
   * `indeterminate: true` al vencer el deadline (invariante 13). Puede ser
   * `async` (la promesa devuelta SE ESPERA); si lanza o rechaza, se registra y
   * NO tumba la escritura ya aplicada (2.4.0-alpha.3, paridad con
   * `hooks.onWrite`). Se tipa `void` (y no `void | Promise<void>`) para no
   * romper a quien ya lo construye a mano con `(e) => events.push(e)`: un
   * retorno cualquiera solo es asignable a `void` a secas.
   */
  onRelationWrite?(event: RelationWriteEvent): void
  /** `true` exige `actor` en toda escritura (paridad con `requireActor` de roles). */
  requireActor?: boolean
  /**
   * Reloj de pared (R-15, paridad con `config.clock` de roles, 2.5 · J1): se
   * aplica al driver con `withClock` al construir; un driver sin `withClock`
   * con `clock` declarado es 500 `E_AUTHZ_CONFIG` (el reloj mentiría).
   */
  clock?: () => Date
  /**
   * Deadline TOTAL (ms, default 5000) de la lectura de la barrera del freeze
   * (paridad con `freezeTimeoutMs` del config de roles; el provider pasa el
   * mismo valor).
   */
  freezeTimeoutMs?: number
  /**
   * **Puerta 2 de `{ transaction }`** (L-2, opt-in): con `true`, el driver
   * tiene que declarar `capabilities.transactionalWrites: true` o el manager
   * falla AL CONSTRUIRSE (500 `E_AUTHZ_CONFIG`) — que para este puerto es el
   * momento de resolver el driver (`buildRelationsManager`). El provider pasa
   * `relations.requireTransactionalWrites ?? config.requireTransactionalWrites`.
   */
  requireTransactionalWrites?: boolean
  /** Nombre del driver (la clave en `relations.drivers`) para los mensajes de las dos puertas. Default `'relations'`. */
  driverName?: string
  /**
   * La reserva de la autoridad de las escrituras (2.5.3 · E3b; el provider pasa `config.writeAuthorityPool`): con ella la
   * barrera del freeze va por la reserva derivada de la primaria, no por el pool general. Apagada por defecto.
   */
  writeAuthorityPool?: WriteAuthorityPoolOption
}

/**
 * ¿Cada POSICIÓN del array es un boolean? Por índice, nunca con `some`/`every`
 * (que saltan los huecos de un array disperso: 🟡 A3 del auditor del lote A).
 */
function everyPositionBoolean(answers: unknown[]): answers is boolean[] {
  for (let i = 0; i < answers.length; i++) {
    if (typeof answers[i] !== 'boolean') return false
  }
  return true
}

const DECISIONS: ReadonlySet<unknown> = new Set(['allow', 'deny', 'none'])

/** ¿Cada POSICIÓN es una decisión (`'allow'|'deny'|'none'`)? Por índice (los huecos de un array disperso cuentan). */
function everyPositionDecision(answers: unknown[]): answers is RelationDecision[] {
  for (let i = 0; i < answers.length; i++) {
    if (!DECISIONS.has(answers[i])) return false
  }
  return true
}

/** Descripción corta de una respuesta inválida de `decideMany`, para el mensaje del 500. */
function describeDecisions(answer: unknown): string {
  if (!Array.isArray(answer)) return `${answer === null ? 'null' : typeof answer} (no es un array)`
  for (let i = 0; i < answer.length; i++) {
    if (!(i in answer)) return `un array de ${answer.length} con un HUECO en la posición ${i}`
    if (!DECISIONS.has(answer[i])) return `un array de ${answer.length} con ${JSON.stringify(answer[i])} en la posición ${i}`
  }
  return `un array de ${answer.length}`
}

/** Descripción corta de una respuesta inválida de `checkMany`, para el mensaje del 500. */
function describeManyAnswer(answer: unknown): string {
  if (!Array.isArray(answer)) return `${answer === null ? 'null' : typeof answer} (no es un array)`
  for (let i = 0; i < answer.length; i++) {
    if (!(i in answer)) return `un array de ${answer.length} con un HUECO en la posición ${i}`
    if (typeof answer[i] !== 'boolean') return `un array de ${answer.length} con un elemento que no es boolean en la posición ${i} (${typeof answer[i]})`
  }
  return `un array de ${answer.length}`
}

export class RelationsManager {
  readonly #driver: RelationsDriver
  readonly #config: RelationsConfig
  readonly #options: RelationsManagerOptions
  /** El carril de la reserva (`writeAuthorityPool`), o `undefined`: solo lo usa la barrera del freeze. */
  readonly #lane: WriteAuthorityPool | undefined

  constructor(driver: RelationsDriver, config: RelationsConfig, options: RelationsManagerOptions = {}) {
    if (options.clock !== undefined) {
      if (!isClock(options.clock)) {
        throw new AuthorizationConfigError(
          `RelationsManager: clock debe ser una función () => Date (llegó ${typeof options.clock})`
        )
      }
      if (typeof driver.withClock !== 'function') {
        throw new AuthorizationConfigError(
          `RelationsManager: el driver de relaciones no implementa withClock(now) y la config declara clock: ` +
            `sin él la caducidad de las relaciones se decidiría con otro reloj que el declarado.`
        )
      }
      driver = driver.withClock(options.clock)
    }
    if (options.requireTransactionalWrites === true && driver.capabilities?.transactionalWrites !== true) {
      throw new AuthorizationConfigError(
        `requireTransactionalWrites está en true y el driver de relaciones '${options.driverName ?? 'relations'}' ` +
          `declara transactionalWrites: ${driver.capabilities ? String(driver.capabilities.transactionalWrites) : 'nada (sin capabilities)'}: ` +
          `no puede inscribir relate/unrelate/purge* en la transacción del consumidor («los dos o ninguno»), así que ` +
          `el RelationsManager no se construye. Usa un driver que la declare (database) o quita el flag ` +
          `(relations.requireTransactionalWrites, o el del raíz).`
      )
    }
    this.#driver = driver
    this.#config = config
    this.#options = options
    this.#lane = writeAuthorityPoolFrom(options.writeAuthorityPool, options.freezeTimeoutMs)
  }

  /**
   * **Puerta 1 de `{ transaction }`** (L-2, siempre activa): una escritura con
   * `{ transaction }` a un driver que no declara `transactionalWrites: true`
   * es 500 `E_AUTHZ_UNSUPPORTED` nombrando driver y operación, ANTES de la
   * barrera, de F-05 y del driver (cero llamadas). Encolar ≠ escribir: aquí
   * la transacción ESCRIBE la tupla dentro de ella, no hay outbox.
   */
  #assertTransactional(options: RelationTransactionOptions | undefined, operation: string): void {
    if (options?.transaction === undefined || options.transaction === null) return
    if (this.#driver.capabilities?.transactionalWrites === true) return
    throw UnsupportedOperationError.transactional(
      `relations.${operation}`,
      this.#options.driverName ?? 'relations',
      'relations'
    )
  }

  /**
   * La marca del evento de una escritura inscrita en la transacción del
   * llamante (2.4.0-alpha.3 · B, paridad literal con `#transactional` de
   * roles, L-3): `onRelationWrite` se dispara cuando el DRIVER vuelve, y en
   * ese momento la tupla existe solo dentro de esa transacción — es un hecho
   * si y solo si el llamante confirma, cosa que el paquete nunca ve. Quien
   * audita lo necesita para no registrar como firme lo que un rollback
   * deshace (`trx.after('commit')`). `undefined`/`null` cuentan como SIN
   * transacción (lo mismo que `#assertTransactional`); sin ella la marca está
   * AUSENTE, nunca `false`.
   */
  #transactional(options: RelationTransactionOptions | undefined): { transactional?: true } {
    return options?.transaction === undefined || options.transaction === null ? {} : { transactional: true }
  }

  /** `{ actor }` listo para fundir en el evento, o `{}`: el evento no inventa autores (como `#writeOptions` de roles). */
  #actorOf(options: { actor?: SubjectRef } | undefined): { actor?: SubjectRef } {
    return options?.actor ? { actor: options.actor } : {}
  }

  /**
   * **Invariante 13 en relaciones** (2.4.0-alpha.3 · C; el MISMO `#write` de
   * roles, `manager.ts:3257`): una escritura que vence el deadline (503
   * `E_AUTHZ_BACKEND_TIMEOUT`) es INDETERMINADA — la sentencia/el `Write`
   * puede aterrizar después de que el llamante reciba el error—. Antes de
   * propagar se notifica el mismo evento con `indeterminate: true`, para que
   * quien audita registre «puede haber ocurrido» en vez de nada. Cualquier
   * otro fallo (422, `assertWrite`, freeze, conexión rechazada) significa que
   * la escritura no ocurrió y se propaga SIN evento. Con `{ transaction }` el
   * evento lleva además `transactional: true` (el rollback del llamante
   * determina el resultado, pero es suyo y el paquete no lo ve). Envuelve las
   * SEIS escrituras (desde el lote D también `deny`/`removeDeny`).
   *
   * **Y una escritura PARCIAL también es indeterminada** (cierre del 🟡 6 del
   * auditor de alpha.3): la purga de `openfga` es multi-request (ortografías
   * × tipos, cada una `Read`+`deleteTuples`+`Read`), así que un 503 que NO es
   * timeout —o el 500 `E_AUTHZ_PURGE_INCOMPLETE`— puede llegar DESPUÉS de haber
   * borrado parte. Ahí «esa escritura no ocurrió» sería falso; el driver marca
   * el error con `markPartialWrite` (`src/errors.ts`) y aquí se notifica
   * `indeterminate: true` igual que con el deadline. La frase «no ocurrió y no
   * hay evento» queda para los fallos ANTES de la primera sentencia/`Write`.
   */
  async #write<T>(event: RelationWriteEvent, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (error) {
      if (error instanceof AuthorizationBackendTimeoutError || isPartialWrite(error)) {
        await this.#notify({ ...event, indeterminate: true })
      }
      throw error
    }
  }

  /**
   * **El evento es una COPIA, no un alias** (⚪ 8 del auditor de alpha.3): el
   * sink lo guarda y el llamante (o el propio sink, ahora que se `await`ea)
   * puede mutar después `object.id`, `partition.uuid` o el `actor`. Copia por
   * nivel de identidad (spread: el `actor` conserva los campos de más que
   * traiga, como en roles — se documenta, no se poda); `expiresAt` es un
   * `Date` inmutable por convención y se copia como instante.
   */
  #copyEvent(event: RelationWriteEvent): RelationWriteEvent {
    const copy: RelationWriteEvent = { ...event, partition: { ...event.partition } }
    if (event.subject !== undefined) {
      copy.subject = isRelUserset(event.subject)
        ? { ...event.subject, object: { ...event.subject.object } }
        : { ...event.subject }
    }
    if (event.object !== undefined) copy.object = { ...event.object }
    if (event.actor !== undefined) copy.actor = { ...event.actor }
    if (event.expiresAt instanceof Date) copy.expiresAt = new Date(event.expiresAt.getTime())
    return copy
  }

  /**
   * Notifica al consumidor (2.4.0-alpha.3 · D1/D2, hallazgo H1; el MISMO
   * `#notify` de roles, `manager.ts:3276`). El hook es un side-effect
   * (auditar, emitir un evento): cuando falla, la escritura YA está aplicada,
   * así que propagar su error le daría al llamante un fallo por una operación
   * que sí ocurrió — y le invitaría a reintentar algo ya hecho. Se ESPERA (un
   * hook `async` que rechaza ya no es un unhandled rejection), se registra y
   * se sigue. Hasta alpha.3 se llamaba sin `await` ni `try/catch`.
   */
  async #notify(event: RelationWriteEvent): Promise<void> {
    try {
      await this.#options.onRelationWrite?.(event)
    } catch (error) {
      await this.#logHookFailure(event, error)
    }
  }

  async #logHookFailure(event: RelationWriteEvent, error: unknown): Promise<void> {
    const context = `authz: el hook onRelationWrite falló tras '${event.operation}' (la escritura sí se aplicó)`
    try {
      const { default: logger } = await import('@adonisjs/core/services/logger')
      logger.error({ err: error, event }, context)
    } catch {
      // Fuera de una app booteada (tests, scripts sueltos) no hay logger.
      console.error(context, error)
    }
  }

  /** El driver crudo — salida documentada de las barreras (plataforma y tests). */
  driver(): RelationsDriver {
    return this.#driver
  }

  /**
   * **Lo que el driver de relaciones ACTIVO declara, de solo lectura**
   * (2.4.0-alpha.4; pregunta 1 de COGNITIV). Para que el código de tenant
   * ramifique —`if (relations.capabilities().transactionalWrites) relate(…,
   * { transaction }) else relate(…)`— sin llamar a `driver()`, que sigue
   * siendo API de PLATAFORMA. Síncrono, a diferencia del de roles: aquí el
   * driver es eager (la puerta 2 ya corrió en el constructor) y no hay nada
   * que resolver. Copia CONGELADA y NORMALIZADA (todas las claves de
   * `RelationsDriverCapabilities`, `undefined` → `false`): mutarla no toca
   * lo que lee la puerta 1.
   */
  capabilities(): Readonly<RelationsDriverCapabilities> {
    return normalizeRelationsCapabilities(this.#driver.capabilities)
  }

  /**
   * **F-05**: rechaza un tipo/relación no declarado ANTES de tocar el driver.
   * La gramática de identidad no basta: `role_binding`/`assignee` son
   * gramaticalmente válidos y en el store compartido componen el id de un
   * binding real. Es la MISMA función que aplican los dos drivers (L-0,
   * `assertRelationDeclared`): el manager corta primero; el driver es la red
   * para quien entra por `manager.driver()` o por `reconcileRelations`.
   *
   * **En las OCHO operaciones** (2.4.0-alpha.3, 🔴 1 / 🟠 2 del auditor;
   * cierre-2 · 🟡 3 `membersOf`): hasta alpha.3 solo `relate`/`unrelate`
   * pasaban por aquí, y `purgeObject({ type: 'role_binding', id: R }, S)`
   * componía en el driver `openfga` el id EXACTO del binding real y lo
   * borraba con demostración de cero (`authorize` de `true` a `false`), con
   * un evento de auditoría limpio; `listSubjects('assignee', role_binding)`
   * enumeraba sus asignados. **Dos funciones, no un opcional** (cierre-2,
   * 🟠 1: la `relation?` opcional apagó F-05 en `relate`/`unrelate` sin
   * relación): `#assertDeclared` es ESTRICTA —la relación es obligatoria— y
   * la usan `relate`/`unrelate`/`check`/`listObjects`/`listSubjects`/
   * `membersOf` y el userset del sujeto; `#assertTypeDeclared` (solo el tipo)
   * la usa `purgeObject`. `purgeSubject` no nombra objeto: su F-05 es la del
   * userset (`#assertSubject`).
   */
  #assertDeclared(object: RelObject | { type: string }, relation: string): void {
    assertRelationDeclared(this.#config, object, relation)
  }

  #assertTypeDeclared(object: RelObject | { type: string }): void {
    assertObjectTypeDeclared(this.#config, object)
  }

  /**
   * **R-16**: el `object.id` con la gramática estricta de relaciones ANTES del
   * driver ⇒ 422 `E_AUTHZ_INVALID_IDENTITY`. `#assertDeclared` solo valida el
   * TIPO (F-05): un `object.id` con un `|`/`#`/`:`/espacio se colaba y en
   * `openfga` se ESCRIBÍA (invisibilidad de enumeración y pérdida en
   * `reconcile`) o salía como 503 mal clasificado. Se valida aquí (una vez) y
   * en cada driver (defensa en profundidad).
   */
  #assertObjectId(object: RelObject): void {
    assertRelationId(`el id del objeto '${object?.type}'`, object?.id)
  }

  /**
   * El `actor` de una escritura (2.4.0-alpha.3 · D4, hallazgo H3; paridad con
   * `#writeOptions` de roles, `manager.ts:1512`): **validar-si-viene y después
   * exigir-si-falta**. Hasta alpha.3 solo se comprobaba la PRESENCIA: un
   * `actor: { uuid: 'A#B' }` viajaba al evento (envenena el rastro) y un
   * `actor: {}` truthy satisfacía `requireActor`. Ahora un actor mal formado
   * es 422 `E_AUTHZ_INVALID_IDENTITY` ANTES del driver, en las CUATRO
   * escrituras (purgas incluidas, D-3).
   */
  #assertActor(options: { actor?: SubjectRef } | undefined, operation: string): void {
    if (options?.actor !== undefined) assertSubject(options.actor)
    if (this.#options.requireActor && !options?.actor) {
      throw new ActorRequiredError(
        `relations.${operation}: escritura de relación sin 'actor' y la config exige uno (requireActor).`
      )
    }
  }

  /**
   * **R-13 con dientes** (2.4.0-alpha.3 · D3, hallazgo H2; cierre 🟠 3 / 🟡 4
   * del auditor): `assertWrite` es síncrono y puro, y **no devuelve
   * veredictos: lanza o no lanza**. TODO retorno distinto de `undefined` es
   * 500 `E_AUTHZ_CONFIG` antes de tocar el driver — una promesa (H2: la
   * promesa se descarta con el rechazo quitado para que no salga como
   * unhandled rejection), una FUNCIÓN con `.then` (esquivaba la guarda
   * `typeof 'object'`), un `false` (compila bajo `--strict` y hasta el cierre
   * la escritura ENTRABA: fail-open) y también un `true` (el mismo error de
   * modelo). Un `assertWrite` que LANZA propaga tal cual (es su forma de
   * rechazar). La policy con actor/BD/await va en el servicio del consumidor.
   */
  #assertWrite(ref: RelationRef, operation: string): void {
    const result: unknown = this.#options.assertWrite?.(ref)
    if (result === undefined) return
    if (result !== null && typeof (result as { then?: unknown }).then === 'function') {
      Promise.resolve(result).then(undefined, () => {})
    }
    throw AuthorizationConfigError.assertWriteReturned(`relations.${operation}`, result)
  }

  /**
   * **La barrera del freeze, la MISMA que la de roles** (L-1 · J1, juez del
   * panel `{trx}`): hasta L-1 no había una sola referencia al freeze en
   * `relations/`, así que durante un cutover las escrituras de roles recibían
   * 503 y las de relaciones ENTRABAN, y `authz:relations:reconcile`
   * certificaba un estado que podía cambiar debajo. Es la fila `id = 2` de
   * `authz_catalog_version` leída por la conexión del motor (`assertNotFrozenRow`,
   * `src/freeze.ts` — raíz de `src/`, así que la regla 2 de pureza se cumple),
   * delante de las CUATRO escrituras y antes de validar nada: 503
   * `E_AUTHZ_FROZEN` reintentable. Las lecturas no pasan por aquí.
   * `manager.driver()` sigue siendo la salida documentada.
   */
  #assertNotFrozen(operation: string): Promise<void> {
    return assertNotFrozenRow(`relations.${operation}`, {
      driver: 'relations',
      nowMs: (this.#options.clock ?? systemClock)().getTime(),
      timeoutMs: this.#options.freezeTimeoutMs,
      lane: this.#lane,
    })
  }

  async relate(
    subject: RelSubject,
    relation: string,
    object: RelObject,
    partition: ScopeRef,
    rawOptions?: RelationWriteOptions
  ): Promise<void> {
    const options = knownWriteOptions(rawOptions)
    this.#assertTransactional(options, 'relate')
    await this.#assertNotFrozen('relate')
    this.#assertDeclared(object, relation)
    this.#assertObjectId(object)
    this.#assertActor(options, 'relate')
    assertPartition(partition)
    this.#assertSubject(subject, partition)
    // R-15: `expiresAt` en sus tres estados legales (omitido / null / Date
    // válida); cualquier otra cosa es 422 ANTES del driver (invariante 5).
    assertExpiresAt(options?.expiresAt)
    const ref: RelationRef = { operation: 'relate', subject, relation, object, partition }
    if (options && 'expiresAt' in options) ref.expiresAt = options.expiresAt
    this.#assertWrite(ref, 'relate')
    const event = this.#copyEvent({ ...ref, ...this.#actorOf(options), ...this.#transactional(options) })
    await this.#write(event, () => this.#driver.relate(subject, relation, object, partition, options))
    await this.#notify(event)
  }

  async unrelate(
    subject: RelSubject,
    relation: string,
    object: RelObject,
    partition: ScopeRef,
    rawOptions?: RelationWriteOptions
  ): Promise<void> {
    const options = knownWriteOptions(rawOptions)
    this.#assertTransactional(options, 'unrelate')
    await this.#assertNotFrozen('unrelate')
    this.#assertDeclared(object, relation)
    this.#assertObjectId(object)
    this.#assertActor(options, 'unrelate')
    assertPartition(partition)
    this.#assertSubject(subject, partition)
    const ref: RelationRef = { operation: 'unrelate', subject, relation, object, partition }
    this.#assertWrite(ref, 'unrelate')
    const event = this.#copyEvent({ ...ref, ...this.#actorOf(options), ...this.#transactional(options) })
    await this.#write(event, () => this.#driver.unrelate(subject, relation, object, partition, options))
    await this.#notify(event)
  }

  /**
   * **Las lecturas también pasan por F-05** (2.4.0-alpha.3, 🟠 2 del auditor):
   * el `objectId` lleva la partición, así que `listSubjects('assignee',
   * { type: 'role_binding', id: R }, S)` era la lista de asignados de un rol
   * en un scope, por el puerto de relaciones, sin catálogo, sin `within`, sin
   * `requireActor` (las lecturas no lo tienen) y sin visibilidad de rol
   * (invariante 18). `check`/`listSubjects` validan el par (tipo, relación);
   * `listObjects` el tipo; el userset del sujeto, su par. PRIMERA línea,
   * cero llamadas al driver; el driver re-valida (defensa en profundidad).
   */
  async check(subject: RelSubject, relation: string, object: RelObject, partition: ScopeRef): Promise<boolean> {
    this.#assertDeclared(object, relation)
    assertPartition(partition)
    this.#assertObjectId(object)
    this.#assertSubject(subject, partition)
    return this.#driver.check(subject, relation, object, partition)
  }

  /**
   * **N `check` en UNA pregunta, por posición** (plan 2.5 · lote A, P4 del
   * 7.º informe de COGNITIV: «la cadena de ancestros en una llamada»). Misma
   * semántica que N `check` (includes, usersets, caducidad con UN `now` por
   * lote cuando lo resuelve el driver), tope `RELATIONS_CHECK_MANY_MAX` (50)
   * y lote vacío ⇒ 422 `E_AUTHZ_CHECK_MANY_BATCH` con CERO llamadas; F-05 y
   * la gramática del id **por ÍTEM** (un `role_binding` en la posición 21 de
   * 21 es 422 y no se pregunta nada); duplicados permitidos y respondidos por
   * posición. Si el driver no trae `checkMany` el manager COMPONE N `check`
   * —correcto, N round-trips, cada uno con su instante— y el primer 503
   * propaga sin que salga ningún booleano. La respuesta de un driver de
   * terceros se valida (un `boolean[]` con exactamente una posición por
   * objeto, o 500 `E_AUTHZ_INTERNAL` nombrándolo: paridad con `authorizeMany`).
   *
   * **Lo que NO es**: `false` no distingue «denegado aquí» de «nada aquí», así
   * que `checkMany` no sirve para un deny-wins sobre una cadena de objetos
   * que recorra el llamante — eso es `decideMany` (lote D), y el README lo
   * dice con esas palabras.
   */
  async checkMany(subject: RelSubject, relation: string, objects: RelObject[], partition: ScopeRef): Promise<boolean[]> {
    assertCheckManyObjects(objects)
    for (const object of objects) {
      this.#assertDeclared(object, relation)
      this.#assertObjectId(object)
    }
    assertPartition(partition)
    this.#assertSubject(subject, partition)
    if (typeof this.#driver.checkMany !== 'function') {
      const out: boolean[] = []
      for (const object of objects) out.push(await this.#driver.check(subject, relation, object, partition))
      return out
    }
    const answers: unknown = await this.#driver.checkMany(subject, relation, objects, partition)
    // 🟡 A3 (auditor del lote A): `Array#some` SALTA los huecos de un array
    // disperso (`new Array(n)` rellenado por correlación con un resultado
    // perdido), así que una respuesta con la longitud correcta y CERO
    // booleanos pasaba y el consumidor recibía `undefined` donde el puerto
    // promete `boolean`. Se recorre POR ÍNDICE: cada posición es un boolean o
    // es 500. Gemelo: `authorizeMany` de roles (`src/manager.ts`).
    if (!Array.isArray(answers) || answers.length !== objects.length || !everyPositionBoolean(answers)) {
      throw new AuthorizationInternalError(
        `checkMany: el driver de relaciones '${this.#options.driverName ?? 'relations'}' respondió ` +
          `${describeManyAnswer(answers)} para ${objects.length} objeto(s). ` +
          'La respuesta es un boolean[] POR POSICIÓN, exactamente uno por objeto (sin huecos): no se adivina cuál era de quién.'
      )
    }
    return answers as boolean[]
  }

  /**
   * **El deny de relación** (plan 2.5 · lote D · D1; D3/D5/D8/D10). El MISMO embudo que `relate`, en este orden:
   * puerta 1 de `{ transaction }`, barrera del freeze, F-05 (sobre el nombre PÚBLICO), la capacidad
   * `relationDenies` (500 `E_AUTHZ_UNSUPPORTED` con cero llamadas, como `membersOf`: D-28), la puerta del opt-in
   * (solo un tipo en fase `'write'`; sin opt-in, en `'read'` o sobre `group` ⇒ 422 `E_AUTHZ_RELATION_NOT_DENYABLE`,
   * D-17), sin caducidad (D3: `expiresAt` ⇒ 422), id, actor, partición (D4), sujeto (`*` ⇒ 422, userset solo
   * `group#member`), `assertWrite` con `operation: 'deny'`, `#write` (invariante 13) y `#notify`. **Corte de camino**
   * (D5): un deny en `editor` anula entero un grant de `owner` sobre ese objeto; solo sobrevive un `viewer` directo.
   */
  async deny(subject: RelSubject, relation: string, object: RelObject, partition: ScopeRef, options?: RelationDenyOptions): Promise<void> {
    this.#assertTransactional(options, 'deny')
    await this.#assertNotFrozen('deny')
    this.#assertDeclared(object, relation)
    this.#assertDenies('deny')
    assertRelationDenyable(this.#config, object, relation)
    assertDenyNoExpiry(options)
    this.#assertObjectId(object)
    this.#assertActor(options, 'deny')
    assertPartition(partition)
    assertDenySubject(subject)
    this.#assertSubject(subject, partition)
    const ref: RelationRef = { operation: 'deny', subject, relation, object, partition }
    this.#assertWrite(ref, 'deny')
    const event = this.#copyEvent({ ...ref, ...this.#actorOf(options), ...this.#transactional(options) })
    await this.#write(event, () => this.#driver.deny!(subject, relation, object, partition, options))
    await this.#notify(event)
  }

  /**
   * **Retira un deny** (lote D). El embudo de `deny` SIN la puerta del opt-in: acepta CUALQUIER tipo declarado
   * (D8/R2-4 b: retirar el opt-in de un tipo con denies vivos tiene que ser reversible, y los denies se tienen que
   * poder borrar). Ojo, fila declarada (S8–S10 del tester): quitar un deny CONCEDE — `assertWrite` lo ve con
   * `operation: 'removeDeny'`.
   */
  async removeDeny(subject: RelSubject, relation: string, object: RelObject, partition: ScopeRef, options?: RelationDenyOptions): Promise<void> {
    this.#assertTransactional(options, 'removeDeny')
    await this.#assertNotFrozen('removeDeny')
    this.#assertDeclared(object, relation)
    this.#assertDenies('removeDeny')
    assertDenyNoExpiry(options)
    this.#assertObjectId(object)
    this.#assertActor(options, 'removeDeny')
    assertPartition(partition)
    this.#assertSubject(subject, partition)
    const ref: RelationRef = { operation: 'removeDeny', subject, relation, object, partition }
    this.#assertWrite(ref, 'removeDeny')
    const event = this.#copyEvent({ ...ref, ...this.#actorOf(options), ...this.#transactional(options) })
    await this.#write(event, () => this.#driver.removeDeny!(subject, relation, object, partition, options))
    await this.#notify(event)
  }

  /** Los sujetos con deny DIRECTO de `relation` sobre `object` (hechos: no resta ni deriva). Cualquier tipo declarado (D8). */
  async listDenies(relation: string, object: RelObject, partition: ScopeRef): Promise<RelationSubjectsPage> {
    this.#assertDeclared(object, relation)
    this.#assertDenies('listDenies')
    assertPartition(partition)
    this.#assertObjectId(object)
    assertNoListPage('listDenies', arguments[3], this.#driverLabel())
    return this.#driver.listDenies!(relation, object, partition)
  }

  /**
   * **La primitiva de CADENA** (lote D · D9, decisión del dueño 2026-10-14): una decisión por objeto, POR POSICIÓN —
   * `allow` si `check` concede aquí; si no, `deny` si el sujeto tiene un deny vivo (directo o por grupo, anidado)
   * sobre ALGUNA relación de `up*(down*(R))` en el objeto; si no, `none`—. Recorre la cadena de la hoja hacia arriba
   * y para en el primer valor que no sea `none`. Las MISMAS garantías que `checkMany`: tope
   * `RELATIONS_CHECK_MANY_MAX` (50) y `[]` ⇒ 422 `E_AUTHZ_CHECK_MANY_BATCH` con cero llamadas, F-05 y el id POR
   * ÍTEM, un `now` por lote en el driver, orden de salida = orden de entrada, y un error en UN ítem ⇒ 503 para todo
   * el lote (nunca `none` por ítem: `none` en vez de `deny` dejaría que la cadena del llamante siguiera subiendo, S15).
   * La respuesta del driver se valida (una decisión por posición, sin huecos, o 500 `E_AUTHZ_INTERNAL`). Sin
   * `relationDenies` ⇒ 500 `E_AUTHZ_UNSUPPORTED` (D-28): sin deny no hay tri-estado que prometer.
   */
  async decideMany(subject: RelSubject, relation: string, objects: RelObject[], partition: ScopeRef): Promise<RelationDecision[]> {
    assertCheckManyObjects(objects, 'decideMany')
    for (const object of objects) {
      this.#assertDeclared(object, relation)
      this.#assertObjectId(object)
    }
    this.#assertDenies('decideMany')
    assertPartition(partition)
    this.#assertSubject(subject, partition)
    const answers: unknown = await this.#driver.decideMany!(subject, relation, objects, partition)
    if (!Array.isArray(answers) || answers.length !== objects.length || !everyPositionDecision(answers)) {
      throw new AuthorizationInternalError(
        `decideMany: el driver de relaciones '${this.#options.driverName ?? 'relations'}' respondió ` +
          `${describeDecisions(answers)} para ${objects.length} objeto(s). ` +
          "La respuesta es un ('allow'|'deny'|'none')[] POR POSICIÓN, exactamente uno por objeto (sin huecos): no se adivina."
      )
    }
    return answers as RelationDecision[]
  }

  /** El nombre del driver en los mensajes (la clave en `relations.drivers`, como en las puertas de `{ transaction }`). */
  #driverLabel(): string {
    return this.#options.driverName ?? 'relations'
  }

  /**
   * **D-28 · la capacidad `relationDenies`** (regla D15: opcional, normalizada a `false`): sin ella, o sin el método
   * del puerto, las cuatro operaciones del deny son 500 `E_AUTHZ_UNSUPPORTED` nombrándose, con CERO llamadas al
   * driver — después de F-05 (un tipo no declarado sigue siendo 422), como `membersOf`.
   */
  #assertDenies(operation: 'deny' | 'removeDeny' | 'listDenies' | 'decideMany'): void {
    if (this.#driver.capabilities?.relationDenies === true && typeof (this.#driver as any)[operation] === 'function') return
    throw new UnsupportedOperationError(
      operation,
      'el deny de relaciones',
      this.#options.driverName ?? 'relations',
      `El driver no declara relationDenies: true (o no trae '${operation}'): no sabe escribir ni honrar un deny. ` +
        `Los dos drivers del paquete (database, openfga) lo traen desde 2.5.0-alpha.3.`
    )
  }

  /**
   * **Los cuatro listados no paginan en 2.5** (lote «antes de RC» · 7.4, opción 4 del juez): `page` salió de la firma
   * de `listObjects`/`listSubjects`/`listDenies`/`membersOf` (nunca hizo nada) y un valor distinto de `undefined` que
   * llegue por JS o `as any` es 500 `E_AUTHZ_UNSUPPORTED` con CERO llamadas al driver (`assertNoListPage`), DESPUÉS de
   * F-05 y de la partición (RC74-5: primero la identidad de la pregunta). Sin página, la lista es completa o lleva
   * `truncated`; nunca un cursor.
   */
  async listObjects(subject: RelSubject, relation: string, objectType: string, partition: ScopeRef): Promise<RelationObjectsPage> {
    this.#assertDeclared({ type: objectType }, relation)
    assertPartition(partition)
    this.#assertSubject(subject, partition)
    assertNoListPage('listObjects', arguments[4], this.#driverLabel())
    return this.#driver.listObjects(subject, relation, objectType, partition)
  }

  async listSubjects(relation: string, object: RelObject, partition: ScopeRef): Promise<RelationSubjectsPage> {
    this.#assertDeclared(object, relation)
    assertPartition(partition)
    this.#assertObjectId(object)
    assertNoListPage('listSubjects', arguments[3], this.#driverLabel())
    return this.#driver.listSubjects(relation, object, partition)
  }

  /**
   * **Las purgas notifican** (2.4.0-alpha.3 · E, hallazgo #4; D-1/D-3): UN
   * evento por llamada —aunque el driver barra las dos ortografías del uuid
   * de partición por dentro: el manager no canoniza particiones, y diverge a
   * propósito de `scopes.detached`, que emite uno por ortografía porque ahí
   * canoniza el MANAGER—, con el objetivo y la partición TAL COMO la pasó el
   * llamante, sin `relation` y SIN conteo (el puerto devuelve `void`; un
   * conteo lo rompería para terceros y un rollback lo desmentiría). Se
   * notifica también cuando no borra nada: el hecho auditable es «alguien
   * pidió borrar las llaves de X». Sujeta a `requireActor` (D-3, breaking) y
   * al actor validado; NO pasa por `assertWrite` (su `RelationRef.operation`
   * es `'relate' | 'unrelate' | 'deny' | 'removeDeny'`, tipo publicado de R-13). Mismo `#write`
   * (invariante 13) y mismo `#notify` que `relate`/`unrelate`.
   *
   * **Y pasan por F-05** (cierre del 🔴 1 del auditor de alpha.3): el mismo
   * orden que `relate` —puerta 1, freeze, F-05 (solo el TIPO: una purga no
   * nombra relación), id, actor, scope—. `purgeSubject` valida su sujeto como
   * `relate` (`#assertSubject`, ⚪ 7: un userset no declarado o un holder mal
   * formado es 422 ANTES del driver y no llega al evento).
   */
  async purgeObject(object: RelObject, partition: ScopeRef, options?: RelationPurgeOptions): Promise<void> {
    this.#assertTransactional(options, 'purgeObject')
    await this.#assertNotFrozen('purgeObject')
    this.#assertTypeDeclared(object)
    assertPartition(partition)
    this.#assertObjectId(object)
    this.#assertActor(options, 'purgeObject')
    const event = this.#copyEvent({
      operation: 'purgeObject',
      object,
      partition,
      ...this.#actorOf(options),
      ...this.#transactional(options),
    })
    await this.#write(event, () => this.#driver.purgeObject(object, partition, options))
    await this.#notify(event)
  }

  async purgeSubject(subject: RelSubject, partition: ScopeRef, options?: RelationPurgeOptions): Promise<void> {
    this.#assertTransactional(options, 'purgeSubject')
    await this.#assertNotFrozen('purgeSubject')
    assertPartition(partition)
    this.#assertSubject(subject, partition)
    this.#assertActor(options, 'purgeSubject')
    const event = this.#copyEvent({
      operation: 'purgeSubject',
      subject,
      partition,
      ...this.#actorOf(options),
      ...this.#transactional(options),
    })
    await this.#write(event, () => this.#driver.purgeSubject(subject, partition, options))
    await this.#notify(event)
  }

  /**
   * Membresía TRANSITIVA de un grupo (a través de usersets anidados) —
   * DISTINTA de `listSubjects`, que da los hechos DIRECTOS. Solo la trae el
   * driver `database` (`membersOfNative: true`); en `openfga` es 500
   * `E_AUTHZ_UNSUPPORTED` nombrándola (la transitiva sería `ListUsers`, que
   * trunca), jamás un `skip`.
   */
  async membersOf(object: RelObject, relation: string, partition: ScopeRef): Promise<RelationSubjectsPage> {
    // Cierre-2 · 🟡 3: `membersOf` toma `(object, relation)` —la forma exacta
    // que F-05 guarda— y era la octava operación fuera de «las siete»; un
    // driver de terceros con `membersOfNative: true` sobre un store compartido
    // reabría la fuga de `listSubjects`. F-05 (par, ESTRICTA) ANTES de la
    // capacidad: 422 con cero llamadas, también donde `membersOf` sería 500.
    this.#assertDeclared(object, relation)
    assertPartition(partition)
    this.#assertObjectId(object)
    if (!this.#driver.membersOf || !this.#driver.capabilities?.membersOfNative) {
      throw new UnsupportedOperationError(
        'membersOf',
        'la membresía transitiva de un grupo',
        'relations',
        `Solo el driver 'database' la resuelve (CTE recursiva); en 'openfga' la transitiva sería ` +
          `'ListUsers', que trunca. Usa 'listSubjects' para los hechos directos.`
      )
    }
    assertNoListPage('membersOf', arguments[3], this.#driverLabel())
    return this.#driver.membersOf(object, relation, partition)
  }

  /** ORIGEN de `authz:reconcile` de relaciones. 500 `E_AUTHZ_UNSUPPORTED` si el driver no lo trae. */
  async enumerateRelations(partition: ScopeRef, page?: RelationPage): Promise<RelationTuplePage> {
    assertPartition(partition)
    if (!this.#driver.enumerateRelations || !this.#driver.capabilities?.enumerateRelations) {
      throw new UnsupportedOperationError(
        'enumerateRelations',
        'ser origen de authz:reconcile de relaciones',
        'relations'
      )
    }
    // 7.4 (injerto 4): la FORMA de la página (limit entero ≥ 1, after cadena no vacía) ⇒ 422 sin tocar el driver; qué
    // cursor es legítimo lo decide el driver (el manager no sabe qué emite).
    const checked = assertEnumeratePage('enumerateRelations', page, 'opaque', this.#driverLabel())
    return this.#driver.enumerateRelations(partition, checked)
  }

  /**
   * **K particiones en UN barrido** (2.4.0-alpha.6) si el driver trae
   * `enumerateRelationsMany` (los dos publicados lo traen desde alpha.8: el
   * de `database` es una consulta con `partition_key IN (…)` y cursor
   * estable); si no, K llamadas a `enumerateRelations` concatenadas
   * (correcto, K barridos — el precio queda escrito en la tabla «Limits»).
   * Sin particiones es 500: un barrido para nadie no es un éxito.
   *
   * **El respaldo es exhaustivo o RUIDOSO** (2.4.0-alpha.8 · C2; panel relay
   * 2, analista §8, juez 7.1 🟠). Hasta alpha.7 acumulaba las K páginas y
   * devolvía el cursor de la ÚLTIMA partición que tenía más; reanudar con él
   * aplicaba `uuid > after` a TODAS y **perdía tuplas en silencio** (medido:
   * 6 en el store, 5 vistas) — en el ORIGEN de una migración eso es «esa
   * tupla no existía». Un cursor de una sola partición no sabe reanudar K,
   * así que el respaldo no lo emite: si alguna partición devuelve cursor es
   * 500 `E_AUTHZ_CONFIG` nombrando el método (misma doctrina que el barrido
   * único: si no puede enumerar exhaustivamente, falla ruidoso), y un
   * `after` que llegue aquí —un cursor que el respaldo nunca dio— es 500 con
   * cero llamadas al driver. La salida: implementar `enumerateRelationsMany`
   * en el driver, o paginar partición a partición con `enumerateRelations`
   * (que es lo que hace `reconcileRelations`).
   */
  async enumerateRelationsMany(partitions: ScopeRef[], page?: RelationPage): Promise<RelationTuplePage> {
    if (!Array.isArray(partitions) || partitions.length === 0) {
      throw new AuthorizationConfigError('enumerateRelationsMany: pasa al menos una partición (sin particiones no hay nada que enumerar).')
    }
    for (const partition of partitions) assertPartition(partition)
    if (!this.#driver.enumerateRelations || !this.#driver.capabilities?.enumerateRelations) {
      throw new UnsupportedOperationError('enumerateRelationsMany', 'ser origen de authz:reconcile de relaciones', 'relations')
    }
    const checked = assertEnumeratePage('enumerateRelationsMany', page, 'opaque', this.#driverLabel())
    if (typeof this.#driver.enumerateRelationsMany === 'function') return this.#driver.enumerateRelationsMany(partitions, checked)
    if (checked?.after !== undefined) {
      throw new AuthorizationConfigError(
        'enumerateRelationsMany: el driver de relaciones no implementa enumerateRelationsMany y el respaldo del manager (K llamadas ' +
          'a enumerateRelations) no sabe reanudar con un cursor: `after` no se acepta aquí (reanudar aplicaría el cursor de UNA ' +
          'partición a todas y perdería tuplas en silencio). Implementa enumerateRelationsMany en el driver, o pagina partición a ' +
          'partición con enumerateRelations.'
      )
    }
    const tuples: RelationTuple[] = []
    for (const partition of partitions) {
      const one = await this.#driver.enumerateRelations(partition, checked)
      if (one.cursor !== undefined) {
        throw new AuthorizationConfigError(
          `enumerateRelationsMany: la partición ${scopeKey(partition)} tiene más tuplas de las que caben en una página y el driver ` +
            'de relaciones no implementa enumerateRelationsMany: el respaldo del manager (K llamadas a enumerateRelations) no ' +
            'puede emitir un cursor que sepa reanudar K particiones —hasta 2.4.0-alpha.7 lo hacía y perdía tuplas en silencio—. ' +
            'Implementa enumerateRelationsMany en el driver, o pagina partición a partición con enumerateRelations.'
        )
      }
      tuples.push(...one.tuples)
    }
    return { tuples }
  }

  #assertSubject(subject: RelSubject, partition: ScopeRef): void {
    if (isRelUserset(subject)) {
      // El userset (`group:g#member`) también se ancla a la partición; su
      // objeto se valida como cualquier otro objeto declarado (tipo + id, R-16).
      // B3 (lote B): F-05 del par Y «solo group#member» — la MISMA función que
      // los dos drivers y el doble (`assertUsersetSubject`), antes del driver.
      assertUsersetSubject(this.#config, subject)
      this.#assertObjectId(subject.object)
      assertPartition(partition)
      return
    }
    assertSubject(subject)
  }
}

/**
 * **Las opciones de `relate`/`unrelate` que cruzan al driver** (cierre de R1 · 🟡 2 del auditor + 🟠 C del tester): un
 * objeto NUEVO con SOLO las claves conocidas (`transaction`, `actor`, `expiresAt`, con su presencia: «omitido» ≠
 * `undefined` explícito no importa al driver, pero `'expiresAt' in options` sí al evento), leídas UNA vez — un `Proxy`
 * de la app no llega al driver, ni sus símbolos, ni respuestas distintas entre la validación y la escritura. Lo que no
 * es un objeto pasa tal cual (las validaciones de siempre lo juzgan).
 */
function knownWriteOptions(options: RelationWriteOptions | undefined): RelationWriteOptions | undefined {
  if (options === undefined || options === null || typeof options !== 'object') return options
  const out: Record<string, unknown> = {}
  for (const key of KNOWN_WRITE_OPTION_KEYS) if (key in options) out[key] = options[key]
  return out as RelationWriteOptions
}

/**
 * **La lista de claves que cruzan, EXHAUSTIVA por tipo** (cierre-2 de R1 · D3 (b), injerto del analista y del auditor):
 * el `satisfies` exige UNA entrada por cada clave de `RelationWriteOptions` (y ninguna más). Una clave nueva del tipo —una
 * de seguridad, por ejemplo— que no se decida aquí NO COMPILA: hasta el cierre-2 se perdía en silencio en el manager
 * (fallo abierto si la clave era una guarda). Decidir = `true` (cruza al driver) o sacarla del tipo.
 */
const KNOWN_WRITE_OPTIONS = { transaction: true, actor: true, expiresAt: true } as const satisfies Record<keyof RelationWriteOptions, true>
export const KNOWN_WRITE_OPTION_KEYS = Object.freeze(Object.keys(KNOWN_WRITE_OPTIONS) as Array<keyof RelationWriteOptions>)
