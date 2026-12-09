/**
 * **Manifiesto de la guardia de superficie L1** (plan 2.5 · lote 0; CLAUDE.md «Cómo se decide un
 * cambio» punto 6; `linajes.md` L1). Es la TABLA «operaciones × columnas» que `tests/guard_surface.spec.ts`
 * cruza con el INVENTARIO POR REFLEXIÓN de `RelationsManager`, `DatabaseRelationsDriver`,
 * `OpenFgaRelationsDriver` (y sus vistas `withClock`, H11), el doble publicado `makeRelationsDriver`
 * (D13) y los `exports` del paquete. La regla:
 *
 *  - una operación que existe en el código y NO tiene fila aquí ⇒ **rojo** (G-0), con el nombre de lo que falta;
 *  - una fila que existe aquí y NO está en el código ⇒ rojo (la tabla no inventa superficie);
 *  - cada celda es `probe` (sonda + ≥ 1 mutante en `guard_mutants.json`, G-M), `na` (no aplica, con razón de
 *    un conjunto CERRADO **y solo en la celda capa×columna que la matriz `NA_MATRIX` admite**, G-M) o `exempt`
 *    (SOLO las cinco exenciones firmadas por el dueño, D6, cada una atada a SU capa y SU columna; G-X).
 *
 * Columnas (tester §4.2 + D4): `f05` (F-05: tipo/relación declarados), `trx` (puerta `{ transaction }`, L2),
 * `freeze` (barrera del freeze, L3), `write` (invariante 13: `indeterminate: true` al vencer el deadline Y en
 * la escritura PARCIAL —`markPartialWrite`/`isPartialWrite`—), `actor` (`requireActor` + actor validado),
 * `partition` (**partición canónica**, D4 + A2: la gramática de `assertScope` y, desde el lote A, 422 para toda
 * ortografía NO canónica de un uuid — `DASHLESS_PARTITION`; sondas `dashless` y `misdashed` en cada celda
 * del caso), `truncation` (**enumeración que se puede cortar**, plan 2.5 · lote B · B4, linaje L8 ⇒ M8:
 * «toda enumeración que se puede cortar devuelve `truncated` o lanza»; sonda SOLO en `openfga`, el único
 * backend que corta: `listObjects` por tope Y por deadline —reloj monótono inyectado—, y las cinco que entran
 * por `Read` —`listSubjects`, `enumerateRelations(Many)`, las dos purgas— exhaustivas o 503; `database` es
 * `exhaustive` (SQL devuelve el conjunto entero o lanza), el manager `passthrough` y el doble `double`), `denyable`
 * (**la puerta de ESCRITURA del opt-in del deny**, D10/D-17; cierre 1 de D1, 🟡 2 del auditor: hasta entonces solo la
 * juzgaban casos que entraban por el MANAGER, y `manager.driver()` no es una salida —precedente L-5—: `deny` sobre un
 * tipo sin opt-in (`note`), en fase `'read'` (`workspace`) o sobre `group` ⇒ 422 `E_AUTHZ_RELATION_NOT_DENYABLE` con
 * CERO llamadas al backend, en las CUATRO capas y en la vista `withClock`; un mutante por capa; las demás operaciones
 * no tienen esa puerta a propósito —`removeDeny`/`listDenies` aceptan todo tipo declarado, D8— y son `na: notDeny`),
 * `page` (**la página**, lote «antes de RC» · 7.4, opción 4 del juez e injerto 5: los cuatro `list*` —`listObjects`,
 * `listSubjects`, `listDenies`, `membersOf`— NO paginan: un argumento de página distinto de `undefined` ⇒ 500
 * `E_AUTHZ_UNSUPPORTED` con CERO llamadas al backend, y `undefined` explícito entra (RC74-3); `enumerate*` valida su
 * página: `limit` basura ⇒ 422 `E_AUTHZ_INVALID_PAGE`, `after` ajeno ⇒ 422 en `database` (uuid canónico) y 500 en
 * `openfga` y el doble (no emiten cursor). Sonda en las cuatro capas —manager × 6, `database` × 6, `openfga` × 5
 * (`membersOf` no recibe argumentos), doble × 5—, un mutante por celda; el resto es `na: signature`).
 *
 * **Una fila nueva NO entra tocando solo esta tabla** (cierre del auditor del lote 0, 🟡 7): `checkMany` (A, hecho:
 * nació ROJA en G-0 y en las tres capas hasta tener fila, INVOKE, variantes y mutantes),
 * `deny` / `removeDeny` / `listDenies` / `decideMany` (D), `listObjectsForSubject` (C) necesitan su fila AQUÍ,
 * su clasificación en `PORT_WRITES` o `PORT_READS` (cierre-2, 🟡 E), su entrada en `INVOKE` —que tiene que
 * invocar ESA operación: la sonda corre sobre un Proxy que registra qué método toca (cierre-2, 🟡 A)— y en
 * `F05_VARIANTS` del spec (una sonda F-05 sin variantes es ROJA, no vacía) y sus mutantes en
 * `guard_mutants.json`. Hasta entonces la guardia nace roja con el nombre de lo que falta.
 *
 * **Lo que el inventario ve y lo que NO** (cierre-2, 🟡 C): además de la cadena de prototipos, los campos de
 * instancia que son funciones y los estáticos, ve los ACCESSORS de instancia (`get relateRaw()` definido en el
 * constructor), los objetos-namespace (`admin = { relate }` sale como `admin.relate`, recursivo sobre objetos
 * PLANOS) y rechaza una instancia que sea un Proxy (`util.types.isProxy`: un Proxy devuelto por el constructor
 * puede servir cualquier nombre sin tenerlo). Límite declarado, con caso: un campo público cuyo valor es la
 * INSTANCIA DE UNA CLASE (p. ej. `client`, el SDK de `openfga`) no se recorre —si fuera un namespace de
 * operaciones sería una clase nueva, y si se exporta la ve G-0·exports por su prototipo; si no se exporta, no es
 * superficie publicada del paquete—.
 */

export type GuardLayer = 'manager' | 'database' | 'openfga' | 'double'
export type GuardColumn = 'f05' | 'trx' | 'freeze' | 'write' | 'actor' | 'partition' | 'truncation' | 'denyable' | 'model' | 'page'
export type GuardKind = 'write' | 'read' | 'platform' | 'view'

/**
 * Las CINCO exenciones firmadas (`decisiones-dueno-2026-08-28.md` §2026-10-14 (2), **D6**), cada una atada a
 * las CAPAS y la COLUMNA en que vale (cierre 🟡 4). Ninguna otra cadena es válida aquí: G-X las cruza con el
 * extracto versionado `tests/fixtures/exemptions_d6.json` (cierre 🟠 1: el fichero de decisiones está fuera de
 * git y en CI no existe) y, en local, el extracto con el texto de la decisión. «Cae la exención si cambia la razón».
 */
export interface SignedExemption {
  operation: string
  layers: readonly GuardLayer[]
  column: GuardColumn
  reason: string
}

export const SIGNED_EXEMPTIONS = {
  'D6-driver': {
    operation: 'driver()',
    layers: ['manager'],
    column: 'f05',
    reason: 'salida documentada de las barreras (plataforma y tests): devuelve el driver crudo, no recibe tupla',
  },
  'D6-capabilities': {
    operation: 'capabilities()',
    layers: ['manager'],
    column: 'f05',
    reason: 'copia congelada de lo que declara el driver; sin backend, sin tupla',
  },
  'D6-enumerateRelations': {
    operation: 'enumerateRelations',
    layers: ['manager', 'database', 'openfga', 'double'],
    column: 'f05',
    reason: 'protegida por la LISTA BLANCA de tipos declarados del driver, no por F-05 (sonda: una fila role_binding sembrada no sale)',
  },
  'D6-enumerateRelationsMany': {
    operation: 'enumerateRelationsMany',
    layers: ['manager', 'database', 'openfga'],
    column: 'f05',
    reason: 'protegida por la LISTA BLANCA de tipos declarados del driver, no por F-05 (sonda: una fila role_binding sembrada no sale)',
  },
  'D6-membersOf-openfga': {
    operation: 'membersOf',
    layers: ['openfga'],
    column: 'f05',
    reason: 'no implementado en openfga: no recibe argumentos y es SIEMPRE 500 E_AUTHZ_UNSUPPORTED (sonda: el 500 con cero llamadas al cliente)',
  },
} as const satisfies Record<string, SignedExemption>

export type ExemptionId = keyof typeof SIGNED_EXEMPTIONS

/** Forma de cada entrada del extracto versionado `tests/fixtures/exemptions_d6.json` (la firma que SÍ viaja a CI). */
export interface ExemptionExtractEntry {
  id: ExemptionId
  operation: string
  layers: GuardLayer[]
  column: GuardColumn
  reason: string
  /** Fecha de la firma del dueño: la sección de `decisiones-dueno-2026-08-28.md` donde está D6 empieza por ella. */
  signedAt: string
  /** Fragmento LITERAL del párrafo D6 que firma esta exención (en local se cruza con el fichero de decisiones). */
  d6: string
}

/** Razones CERRADAS para «no aplica»: una razón nueva es un cambio del manifiesto, no un comentario. */
export const NA_REASONS = {
  /** Lectura: no escribe ni notifica; la cubre la sonda G-R de la fila. */
  read: 'lectura: no escribe ni notifica (G-R)',
  /** La firma de la operación no recibe esa entrada en esa capa (sin `options.actor`, sin eventos, sin argumentos…). */
  signature: 'la firma de esta capa no recibe esa entrada',
  /** Doctrina escrita (CLAUDE.md, auditor 🟠 5 de 3b-7): el freeze NO congela `manager.driver()`; la barrera es del MANAGER. */
  doctrine: 'doctrina: la barrera del freeze es del manager; el driver crudo es la salida documentada',
  /** El doble en memoria de `/testing` es fixture de contrato, no un store: no escribe en transacciones, no tiene freeze y no corta (el tope del contrato lo simula él mismo). */
  double: 'doble en memoria: fixture de contrato, sin transacciones ni freeze, y sin backend que corte',
  /** B4: el manager devuelve la página del driver TAL CUAL; el truncado (o el 503) lo decide el driver y se sondea en su fila. */
  passthrough: 'el manager devuelve la página del driver sin tocarla: el truncado lo señala el driver (sonda en su fila)',
  /** B4: una consulta SQL devuelve el conjunto entero o lanza (deadline de knex, error del motor): no hay corte silencioso que señalar. */
  exhaustive: 'SQL devuelve el conjunto entero o lanza (deadline/error del motor): no hay corte silencioso',
  /** Cierre 1 de D1 · 🟡 2: la puerta del opt-in es SOLO de `deny`; `removeDeny`/`listDenies` aceptan todo tipo declarado (D8: retirar el opt-in es reversible). */
  notDeny: 'solo deny tiene la puerta del opt-in (D10); el resto acepta todo tipo declarado (removeDeny/listDenies a propósito, D8)',
  /**
   * Lote «antes de RC» · L11 (columna `model`): la puerta «el modelo servido es el que genera la config» es del DRIVER
   * `openfga` —el único que evalúa con un modelo—; el manager compone sobre el driver (la sonda vive en la fila del
   * driver), y `database` y el doble no tienen modelo que fijar.
   */
  nomodel: 'sin modelo que fijar: la puerta L11 es del driver openfga (sondeada en su fila); manager, database y el doble no evalúan con un modelo de OpenFGA',
} as const

export type NaReason = keyof typeof NA_REASONS

/**
 * **La matriz CERRADA de «no aplica»** (cierre del auditor del lote 0, 🟠 2; decisión del coordinador
 * 2026-10-14 (4)): una celda `na` solo vale si ALGUNA entrada de esta lista la admite (misma razón, capa,
 * tipo de fila y columna; y operación, si la entrada la restringe). Lo que fija:
 *
 *  - `f05` **nunca** admite `na` (solo `probe` o `exempt` firmada) **salvo en las operaciones SIN tupla, por nombre:
 *    `withClock` y `groupDepthLimit`** (doctrina firmada por el dueño el 2026-10-20, R1 · D2 (a); `F05_NA_OPERATIONS`).
 *    `withClock` no recibe tupla y se juzga re-corriendo la tabla ENTERA de su capa sobre ella (H11); `groupDepthLimit()`
 *    es configuración del driver de aridad CERO —el compilador lo juzga en `guard_surface.spec.ts`: `Parameters<…>` es
 *    `[]`— y su lógica la juzga la propiedad `relations.group.depth`. La lista es un candado APARTE de `NA_MATRIX`: una
 *    fila con `f05: na` en cualquier otra operación es roja aunque alguien añada a la matriz una regla que la admita
 *    (caso meta en la propiedad). No es una exención D6 (no tiene sonda ni entra en la cuenta de G-X);
 *  - `doctrine` SOLO en `freeze` × driver (`database`/`openfga`): es doctrina de CLAUDE.md (`driver()` se salta
 *    las barreras del manager), no una exención —por eso no está en D6—;
 *  - `double` SOLO en el doble (`trx`/`freeze`); `read` SOLO en lecturas del MANAGER (G-R las cubre);
 *  - `signature` en `write` × `openfga` SOLO para `relate`/`unrelate` (un `Write`: no hay escritura parcial);
 *    las purgas de `openfga` SON multi-request y llevan sonda (cierre 🟡 5);
 *  - `platform` (`driver()`/`capabilities()`) y `view` (`withClock`) son los ÚNICOS tipos de fila sin tupla, y
 *    solo para esas operaciones.
 *
 * Una operación nueva que llegue con `na` donde la matriz no lo admite nace ROJA aunque la fila exista.
 */
export interface NaRule {
  reason: NaReason
  layers: readonly GuardLayer[]
  kinds: readonly GuardKind[]
  columns: readonly GuardColumn[]
  operations?: readonly string[]
  /** Operaciones que la regla NO admite (la columna `denyable` es `na` en todo salvo `deny`). */
  exceptOperations?: readonly string[]
}

export const PLATFORM_OPERATIONS = ['driver', 'capabilities'] as const
/**
 * **Las ÚNICAS operaciones con `f05: na`** (R1 · D2 (a), doctrina firmada 2026-10-20: «`f05` nunca `na` salvo operaciones
 * SIN tupla, por nombre: `withClock` y `groupDepthLimit`»). `manifestViolations` la aplica ANTES y APARTE de `NA_MATRIX`.
 * Añadir un nombre aquí es una firma nueva del dueño, como una exención.
 */
export const F05_NA_OPERATIONS = ['withClock', 'groupDepthLimit'] as const
export const VIEW_OPERATIONS = ['withClock'] as const
/** 7.4 · columna `page`: las lecturas que NO reciben página (booleanas, por posición o configuración del driver). */
export const PAGELESS_READS = ['check', 'checkMany', 'decideMany', 'denyPhase', 'groupDepthLimit'] as const
/** 7.4 · columna `page`: las lecturas que SÍ la juzgan — los cuatro `list*` (página ⇒ 500) y `enumerate*` (forma ⇒ 422/500). */
export const PAGED_LIST_OPERATIONS = ['listObjects', 'listSubjects', 'listDenies', 'membersOf'] as const
export const PAGED_ENUMERATE_OPERATIONS = ['enumerateRelations', 'enumerateRelationsMany'] as const

export const NA_MATRIX: readonly NaRule[] = [
  { reason: 'read', layers: ['manager'], kinds: ['read'], columns: ['trx', 'freeze', 'write', 'actor'] },
  { reason: 'signature', layers: ['manager'], kinds: ['platform'], columns: ['trx', 'freeze', 'write', 'actor', 'partition', 'truncation', 'denyable', 'model', 'page'], operations: PLATFORM_OPERATIONS },
  { reason: 'signature', layers: ['database', 'openfga', 'double'], kinds: ['view'], columns: ['f05', 'trx', 'freeze', 'write', 'actor', 'partition', 'truncation', 'denyable', 'model', 'page'], operations: VIEW_OPERATIONS },
  // L11 · columna `model`: SOLO el driver `openfga` evalúa con un modelo de OpenFGA (sonda en TODAS sus operaciones; las
  // `enumerate*` con la parte `conditions`); `membersOf` de openfga es siempre 500 sin llamar al cliente.
  { reason: 'nomodel', layers: ['manager', 'database', 'double'], kinds: ['write', 'read'], columns: ['model'] },
  { reason: 'signature', layers: ['openfga'], kinds: ['read'], columns: ['model'], operations: ['membersOf'] },
  // Cierre 1 de D1 · 🟡 2: la columna `denyable` es sonda SOLO en `deny` (las cuatro capas); en todo lo demás, `notDeny`.
  { reason: 'notDeny', layers: ['manager', 'database', 'openfga', 'double'], kinds: ['write', 'read'], columns: ['denyable'], exceptOperations: ['deny'] },
  // B4 · `truncation`: solo `openfga` corta. El manager pasa la página (lecturas) o no enumera (escrituras); `database`
  // es exhaustivo; en `openfga` `check`/`checkMany`/`membersOf` no enumeran (booleano / 500) y `relate`/`unrelate` son un `Write`.
  { reason: 'passthrough', layers: ['manager'], kinds: ['read'], columns: ['truncation'] },
  { reason: 'signature', layers: ['manager'], kinds: ['write'], columns: ['truncation'] },
  { reason: 'exhaustive', layers: ['database'], kinds: ['write', 'read'], columns: ['truncation'] },
  // Lote D: `deny`/`removeDeny` de openfga son UN `Write` (sin caducidad, D3: no hay renovación); `decideMany` es un
  // `batchCheck` (booleano por ítem, no enumera).
  { reason: 'signature', layers: ['openfga'], kinds: ['write'], columns: ['truncation'], operations: ['relate', 'unrelate', 'deny', 'removeDeny'] },
  { reason: 'signature', layers: ['openfga'], kinds: ['read'], columns: ['truncation'], operations: ['check', 'checkMany', 'membersOf', 'decideMany', 'denyPhase', 'groupDepthLimit'] },
  // Lote D · D2: `denyPhase` es CONFIGURACIÓN del driver (la fase del opt-in de un tipo, + D-31 en openfga): no recibe
  // partición ni lee tuplas. F-05 del par sí (sonda).
  { reason: 'signature', layers: ['database', 'openfga', 'double'], kinds: ['read'], columns: ['partition'], operations: ['denyPhase'] },
  // Lote «antes de RC» · R1 (decisión del dueño 2026-10-17 (5): «cada driver DECLARA su techo»): `groupDepthLimit()` es
  // CONFIGURACIÓN del driver sin argumentos —ni tupla, ni tipo, ni partición—, la pregunta que el PLAN del reconcile hace
  // al DESTINO. No hay par tipo/relación que F-05 pueda juzgar: es la ÚNICA lectura de driver con `f05: na` (como la vista
  // `withClock`, que tampoco recibe tupla), restringida por nombre AQUÍ y, aparte, por `F05_NA_OPERATIONS` (doctrina D2 (a)
  // firmada el 2026-10-20; aridad cero juzgada por el compilador en `guard_surface.spec.ts`). Lo que sí tiene: la puerta del modelo (L11) en
  // `openfga`, con sonda, porque calibra con `Check` contra el modelo fijado. Su lógica la juzga la propiedad
  // `relations.group.depth`.
  { reason: 'signature', layers: ['database', 'openfga'], kinds: ['read'], columns: ['f05', 'partition'], operations: ['groupDepthLimit'] },
  { reason: 'signature', layers: ['database', 'openfga', 'double'], kinds: ['write', 'read'], columns: ['actor'] },
  { reason: 'signature', layers: ['database', 'double'], kinds: ['write', 'read'], columns: ['write'] },
  { reason: 'signature', layers: ['openfga'], kinds: ['read'], columns: ['write'] },
  { reason: 'signature', layers: ['openfga'], kinds: ['write'], columns: ['write'], operations: ['relate', 'unrelate', 'deny', 'removeDeny'] },
  { reason: 'signature', layers: ['database', 'openfga'], kinds: ['read'], columns: ['trx'] },
  { reason: 'signature', layers: ['openfga'], kinds: ['read'], columns: ['partition'], operations: ['membersOf'] },
  { reason: 'doctrine', layers: ['database', 'openfga'], kinds: ['write', 'read'], columns: ['freeze'] },
  { reason: 'double', layers: ['double'], kinds: ['write', 'read'], columns: ['trx', 'freeze', 'truncation'] },
  // Lote «antes de RC» · 7.4 · columna `page`: sonda en los cuatro `list*` (que NO paginan: página ⇒ 500) y en
  // `enumerate*` (que validan su página: 422/500). Las escrituras, las preguntas booleanas y la configuración del
  // driver no reciben página; `membersOf` de `openfga` no recibe argumentos.
  { reason: 'signature', layers: ['manager', 'database', 'openfga', 'double'], kinds: ['write'], columns: ['page'] },
  { reason: 'signature', layers: ['manager', 'database', 'openfga', 'double'], kinds: ['read'], columns: ['page'], operations: PAGELESS_READS },
  { reason: 'signature', layers: ['openfga'], kinds: ['read'], columns: ['page'], operations: ['membersOf'] },
]

/** Qué se espera de una partición con uuid NO canónico (D4 + A2): desde el lote A, 422 `E_AUTHZ_INVALID_IDENTITY`. */
export type DashlessExpectation = 'accepted' | { status: 422; code: string }

/**
 * **D4 (plan 2.5 · lote A, decisión del dueño 2026-10-14) + 🟠 A2 (cierre, 2026-10-15)**: toda ortografía NO
 * canónica de un uuid —32 hex sin guiones, y los mismos 32 hex con otra colocación de guiones (`8-4-4-16`…, lo que
 * el `uuid` de PostgreSQL funde)— es **422** en TODA operación que recibe partición — manager, los dos drivers, el
 * doble publicado y `reconcileRelations`—, con la regla en UN sitio (`assertPartition`/`isNonCanonicalUuid`,
 * `src/identity.ts`) y DOS mutantes globales: `identity.dashless.D4` (apaga la regla entera) e
 * `identity.misdashed.A2` (vuelve a «solo 32 hex sin guiones»: lo mata la sonda `misdashed` de cada celda).
 * Hasta el lote 0 la constante afirmaba la rama «se acepta»; los casos cambiaron de expectativa, no de forma.
 * La receta de las filas viejas (detectar, listar, BORRAR; `--rekey` opt-in) está en el README («Upgrading to
 * 2.5.0») y la ejecuta `tests/upgrade_recipe.spec.ts` en los tres motores, con las dos ramas.
 */
export const DASHLESS_PARTITION: DashlessExpectation = { status: 422, code: 'E_AUTHZ_INVALID_IDENTITY' }

export type GuardCell =
  | { probe: true }
  | { na: NaReason }
  | { exempt: ExemptionId; probe: 'whitelist' | 'unsupported' | 'identity' | 'frozen-copy' }

export interface GuardRow {
  layer: GuardLayer
  operation: string
  kind: GuardKind
  cells: Record<GuardColumn, GuardCell>
}

const P = { probe: true } as const
const READ = { na: 'read' } as const
const SIG = { na: 'signature' } as const
const DOC = { na: 'doctrine' } as const
const DBL = { na: 'double' } as const
const PASS = { na: 'passthrough' } as const
const EXH = { na: 'exhaustive' } as const
/** B4: en `openfga` cortan `listObjects` (tope/deadline) y todo lo que entra por `Read` (`listSubjects`, `enumerate*`, las purgas): sonda; lo demás no enumera. */
/** Lote D · D2: `denyPhase` (config del driver, sin partición): F-05 con sonda; la partición no está en la firma. */
const configRead = (layer: 'database' | 'openfga' | 'double', op: string) =>
  row(layer, op, 'read', {
    f05: P,
    trx: layer === 'double' ? DBL : SIG,
    freeze: layer === 'double' ? DBL : DOC,
    write: SIG,
    actor: SIG,
    partition: SIG,
    truncation: layer === 'database' ? EXH : layer === 'double' ? DBL : SIG,
    denyable: NOT_DENY,
    model: layer === 'openfga' ? P : NOMODEL,
    page: SIG,
  })
/** R1: `groupDepthLimit()` (config del driver, sin argumentos): sin F-05 ni partición que juzgar; la puerta del modelo en `openfga`. */
const depthRead = (layer: 'database' | 'openfga') =>
  row(layer, 'groupDepthLimit', 'read', {
    f05: SIG,
    trx: SIG,
    freeze: DOC,
    write: SIG,
    actor: SIG,
    partition: SIG,
    truncation: layer === 'database' ? EXH : SIG,
    denyable: NOT_DENY,
    model: layer === 'openfga' ? P : NOMODEL,
    page: SIG,
  })
/** 7.4: sonda `page` en los cuatro `list*` y en `enumerate*`; `na: signature` en el resto. */
const pageCell = (op: string): GuardCell =>
  (PAGED_LIST_OPERATIONS as readonly string[]).includes(op) || (PAGED_ENUMERATE_OPERATIONS as readonly string[]).includes(op) ? P : SIG
const OPENFGA_ENUMERATING = new Set(['listObjects', 'listSubjects', 'listDenies', 'enumerateRelations', 'enumerateRelationsMany', 'purgeObject', 'purgeSubject'])
const fgaTruncation = (op: string): GuardCell => (OPENFGA_ENUMERATING.has(op) ? P : SIG)
/** Cierre 1 de D1 · 🟡 2: la puerta del opt-in solo la tiene `deny`. */
const NOT_DENY = { na: 'notDeny' } as const
const denyable = (op: string): GuardCell => (op === 'deny' ? P : NOT_DENY)

export function row(layer: GuardLayer, operation: string, kind: GuardKind, cells: Record<GuardColumn, GuardCell>): GuardRow {
  return { layer, operation, kind, cells }
}

/** Una escritura del MANAGER: las seis columnas con sonda. */
const NOMODEL = { na: 'nomodel' } as const
const managerWrite = (op: string) =>
  row('manager', op, 'write', { f05: P, trx: P, freeze: P, write: P, actor: P, partition: P, truncation: SIG, denyable: denyable(op), model: NOMODEL, page: SIG })
/** Una lectura del MANAGER: F-05 y partición con sonda; el resto lo cubre G-R. */
const managerRead = (op: string) =>
  row('manager', op, 'read', { f05: P, trx: READ, freeze: READ, write: READ, actor: READ, partition: P, truncation: PASS, denyable: NOT_DENY, model: NOMODEL, page: pageCell(op) })
/** Una escritura de un DRIVER: F-05, puerta trx y partición; el freeze es doctrina; actor/eventos no están en la firma. */
const driverWrite = (layer: 'database' | 'openfga', op: string, write: GuardCell = SIG) =>
  row(layer, op, 'write', { f05: P, trx: P, freeze: DOC, write, actor: SIG, partition: P, truncation: layer === 'database' ? EXH : fgaTruncation(op), denyable: denyable(op), model: layer === 'openfga' ? P : NOMODEL, page: SIG })
/** Una lectura de un DRIVER: F-05 y partición. */
const driverRead = (layer: 'database' | 'openfga', op: string) =>
  row(layer, op, 'read', { f05: P, trx: SIG, freeze: DOC, write: SIG, actor: SIG, partition: P, truncation: layer === 'database' ? EXH : fgaTruncation(op), denyable: NOT_DENY, model: layer === 'openfga' ? P : NOMODEL, page: pageCell(op) })
/** `enumerateRelations(Many)` en cualquier capa: la exención D6 con su sonda de lista blanca; partición con sonda. */
const enumerateRow = (layer: GuardLayer, op: 'enumerateRelations' | 'enumerateRelationsMany') =>
  row(layer, op, 'read', {
    f05: { exempt: op === 'enumerateRelations' ? 'D6-enumerateRelations' : 'D6-enumerateRelationsMany', probe: 'whitelist' },
    trx: layer === 'manager' ? READ : layer === 'double' ? DBL : SIG,
    freeze: layer === 'manager' ? READ : layer === 'double' ? DBL : DOC,
    write: layer === 'manager' ? READ : SIG,
    actor: layer === 'manager' ? READ : SIG,
    partition: P,
    truncation: layer === 'manager' ? PASS : layer === 'database' ? EXH : layer === 'double' ? DBL : P,
    denyable: NOT_DENY,
    // L11: en `openfga` el ORIGEN de una migración pasa la puerta, pero SOLO la parte `conditions` (la sonda lo afirma
    // en las dos direcciones: deriva de reglas ⇒ responde; deriva de condiciones ⇒ 500).
    model: layer === 'openfga' ? P : NOMODEL,
    // 7.4 (injerto 5): limit basura ⇒ 422 en las cuatro capas; after ajeno ⇒ 422 (database) / 500 (openfga, doble).
    page: P,
  })
/** La vista `withClock` (H11): no recibe tupla; se juzga re-corriendo TODAS las filas de su capa sobre la vista. */
const viewRow = (layer: 'database' | 'openfga' | 'double') =>
  row(layer, 'withClock', 'view', { f05: SIG, trx: SIG, freeze: SIG, write: SIG, actor: SIG, partition: SIG, truncation: SIG, denyable: SIG, model: SIG, page: SIG })
/** Una operación del DOBLE publicado (D13): F-05 y partición (⚪ 11) con sonda; trx/freeze no existen en el fixture. */
const doubleOp = (op: string, kind: 'write' | 'read') =>
  row('double', op, kind, { f05: P, trx: DBL, freeze: DBL, write: SIG, actor: SIG, partition: P, truncation: DBL, denyable: denyable(op), model: NOMODEL, page: kind === 'write' ? SIG : pageCell(op) })

export const GUARD_MANIFEST: GuardRow[] = [
  /* ── RelationsManager ─────────────────────────────────────────────────── */
  managerWrite('relate'),
  managerWrite('unrelate'),
  managerWrite('purgeObject'),
  managerWrite('purgeSubject'),
  managerRead('check'),
  // Plan 2.5 · lote A: `checkMany` (P4) nace con fila, sonda F-05 POR ÍTEM (la variante va en la posición 1) y partición.
  managerRead('checkMany'),
  managerRead('listObjects'),
  managerRead('listSubjects'),
  managerRead('membersOf'),
  // Plan 2.5 · lote D · D1: las cuatro operaciones del deny NACIERON ROJAS en G-0/G-R (13 rojos, informe §0) hasta
  // tener fila, clasificación, INVOKE, variantes F-05 y mutantes. `deny`/`removeDeny` son escrituras con las seis
  // columnas; `listDenies`/`decideMany` lecturas (decideMany: F-05 POR ÍTEM, como checkMany).
  managerWrite('deny'),
  managerWrite('removeDeny'),
  managerRead('listDenies'),
  managerRead('decideMany'),
  enumerateRow('manager', 'enumerateRelations'),
  enumerateRow('manager', 'enumerateRelationsMany'),
  row('manager', 'driver', 'platform', {
    f05: { exempt: 'D6-driver', probe: 'identity' },
    trx: SIG,
    freeze: SIG,
    write: SIG,
    actor: SIG,
    partition: SIG,
    truncation: SIG,
    denyable: SIG,
    model: SIG,
    page: SIG,
  }),
  row('manager', 'capabilities', 'platform', {
    f05: { exempt: 'D6-capabilities', probe: 'frozen-copy' },
    trx: SIG,
    freeze: SIG,
    write: SIG,
    actor: SIG,
    partition: SIG,
    truncation: SIG,
    denyable: SIG,
    model: SIG,
    page: SIG,
  }),

  /* ── DatabaseRelationsDriver (y su vista withClock) ───────────────────── */
  driverWrite('database', 'relate'),
  driverWrite('database', 'unrelate'),
  driverWrite('database', 'purgeObject'),
  driverWrite('database', 'purgeSubject'),
  driverRead('database', 'check'),
  driverRead('database', 'checkMany'),
  driverRead('database', 'listObjects'),
  driverRead('database', 'listSubjects'),
  driverRead('database', 'membersOf'),
  driverWrite('database', 'deny'),
  driverWrite('database', 'removeDeny'),
  driverRead('database', 'listDenies'),
  driverRead('database', 'decideMany'),
  // Lote D · D2: nació ROJA en G-0 / 🟡 E / G-R (informe de D2 §0) hasta tener fila, clasificación, INVOKE, variantes y mutantes.
  configRead('database', 'denyPhase'),
  // Lote «antes de RC» · R1: nació ROJA en G-0 / 🟡 E / G-R hasta tener fila, clasificación e INVOKE.
  depthRead('database'),
  enumerateRow('database', 'enumerateRelations'),
  enumerateRow('database', 'enumerateRelationsMany'),
  viewRow('database'),

  /* ── OpenFgaRelationsDriver (y su vista withClock) ────────────────────── */
  driverWrite('openfga', 'relate'),
  driverWrite('openfga', 'unrelate'),
  // Las purgas de openfga son MULTI-request (invariante 13): la escritura PARCIAL se sondea (cierre 🟡 5).
  driverWrite('openfga', 'purgeObject', P),
  driverWrite('openfga', 'purgeSubject', P),
  driverRead('openfga', 'check'),
  driverRead('openfga', 'checkMany'),
  driverRead('openfga', 'listObjects'),
  driverRead('openfga', 'listSubjects'),
  row('openfga', 'membersOf', 'read', {
    f05: { exempt: 'D6-membersOf-openfga', probe: 'unsupported' },
    trx: SIG,
    freeze: DOC,
    write: SIG,
    actor: SIG,
    // No recibe argumentos: no hay partición que juzgar.
    partition: SIG,
    truncation: SIG,
    denyable: NOT_DENY,
    // L11: siempre 500 E_AUTHZ_UNSUPPORTED sin llamar al cliente: no hay evaluación que guardar.
    model: SIG,
    // 7.4: no recibe argumentos (siempre 500): no hay página que juzgar.
    page: SIG,
  }),
  driverWrite('openfga', 'deny'),
  driverWrite('openfga', 'removeDeny'),
  driverRead('openfga', 'listDenies'),
  driverRead('openfga', 'decideMany'),
  configRead('openfga', 'denyPhase'),
  depthRead('openfga'),
  enumerateRow('openfga', 'enumerateRelations'),
  enumerateRow('openfga', 'enumerateRelationsMany'),
  viewRow('openfga'),

  /* ── makeRelationsDriver (el doble publicado en /testing, D13) ─────────── */
  doubleOp('relate', 'write'),
  doubleOp('unrelate', 'write'),
  doubleOp('purgeObject', 'write'),
  doubleOp('purgeSubject', 'write'),
  doubleOp('check', 'read'),
  doubleOp('checkMany', 'read'),
  doubleOp('listObjects', 'read'),
  doubleOp('listSubjects', 'read'),
  doubleOp('membersOf', 'read'),
  doubleOp('deny', 'write'),
  doubleOp('removeDeny', 'write'),
  doubleOp('listDenies', 'read'),
  doubleOp('decideMany', 'read'),
  configRead('double', 'denyPhase'),
  enumerateRow('double', 'enumerateRelations'),
  viewRow('double'),
]

/**
 * **Clasificación OBLIGATORIA de las operaciones del puerto `RelationsDriver`** (cierre-2 del lote 0, 🟡 E): toda
 * operación con tupla es ESCRITURA o LECTURA, aquí y en ninguna otra lista. `tests/guard_surface.spec.ts` deriva de
 * esto su `WRITES` (lo que el espía del driver cuenta como escritura en G-R), exige que el inventario POR REFLEXIÓN
 * del manager, de los dos drivers y del doble esté clasificado ENTERO (una operación que no esté en ninguna de las
 * dos listas ⇒ rojo con su nombre: así `deny` del lote D nace rojo hasta que alguien diga qué es), cruza la
 * clasificación con el COMPORTAMIENTO (una escritura ejecuta sentencias de escritura en `database` y llama a
 * `write`/`deleteTuples` en `openfga`; una lectura no) y con el `kind` de cada fila de la tabla.
 */
export const PORT_WRITES = ['relate', 'unrelate', 'purgeObject', 'purgeSubject', 'deny', 'removeDeny'] as const
export const PORT_READS = [
  'check',
  'checkMany',
  'listObjects',
  'listSubjects',
  'membersOf',
  'enumerateRelations',
  'enumerateRelationsMany',
  'listDenies',
  'decideMany',
  // Lote D · D2: la pregunta del plan del reconcile al DESTINO (config del driver; no escribe ni lee tuplas).
  'denyPhase',
  // Lote «antes de RC» · R1: el techo de anidación de grupos del DESTINO (config + calibración de solo lectura).
  'groupDepthLimit',
] as const

/** Nombres de operación del PUERTO `RelationsDriver` (DERIVADO de la clasificación): una clase exportada con alguno en su prototipo es superficie. */
export const PORT_OPERATIONS = [...PORT_WRITES, ...PORT_READS] as const

/**
 * Clasificación de lo que sale por `exports` (G-0 · exports). Las cuatro superficies se reconocen POR IDENTIDAD
 * (la referencia importada en el spec, no el `name`; cierre ⚪ 9); cualquier OTRA clase con un nombre del puerto en
 * su prototipo o función cuyo nombre contiene «relation» tiene que estar en una de estas listas; si no, rojo.
 * **Límite declarado**: una función exportada SIN «relation» en el nombre y sin prototipo (una arrow en un objeto)
 * que reciba tuplas no se ve por reflexión sin invocarla; la regla de clasificación obliga a nombrar con «relation»
 * lo que toque relaciones, y una clase nueva se ve por su prototipo.
 */
export const SURFACE_CLASSES: Record<GuardLayer, string> = {
  manager: 'RelationsManager',
  database: 'DatabaseRelationsDriver',
  openfga: 'OpenFgaRelationsDriver',
  double: 'makeRelationsDriver',
}

/** Clases del puerto de ROLES que comparten nombres de operación (`listSubjects`…): no son superficie de relaciones. */
export const NON_SURFACE_CLASSES: Record<string, string> = {
  AuthorizationManager: 'puerto de roles (AuthorizationDriver): su listSubjects es por RoleQuery, no una tupla',
  DatabaseAuthorizationDriver: 'driver de roles',
  OpenFgaAuthorizationDriver: 'driver de roles',
}

/** Funciones exportadas con «relation» en el nombre que NO reciben una tupla de relación, con su razón. */
export const NON_SURFACE_FUNCTIONS: Record<string, string> = {
  defineRelationsConfig: 'construye la config (F-05 nace aquí: un tipo reservado no se puede declarar)',
  saveRelationsConfig: 'persiste la config (authz_relations_config)',
  readRelationsConfig: 'lee la config persistida',
  readRelationsConfigSpec: 'lee el spec persistido',
  checkRelationsConfigDenyReach: 'lee la config persistida y los denies vivos de authz_relations (detector de un driver, sublote (8)): no recibe tuplas ni escribe; su propiedad es database.deny-reach.check',
  runRelationsDriverContract: 'runner del juez: recibe un harness, no tuplas',
  registerRelationsDriverContract: 'motor del runner: recibe un harness',
  contractRelationsConfig: 'la config fija del contrato',
  lucidRelationsContractTransactions: 'abre transacciones de Lucid para el runner',
  runRelationsReconcileContract: 'runner del reconcile de relaciones',
  registerRelationsReconcileContract: 'motor del runner del reconcile',
  runRelationsReconcile: 'la vía pública del reconcile (guardia propia en command_flags.spec, cierre alpha.10 · R1)',
  normalizeRelationsCapabilities: 'normaliza el objeto de capacidades',
  isRelUserset: 'predicado de forma sobre un sujeto',
  RelationConfigError: 'clase de error (422 E_AUTHZ_RELATION_CONFIG)',
  RelationConfigUnknownKeyError: 'clase de error (422 E_AUTHZ_RELATION_CONFIG_UNKNOWN_KEY, lote B · B2): una clave desconocida en la spec, no una operación',
  RelationTypeUnknownError: 'clase de error (422 E_AUTHZ_RELATION_TYPE_UNKNOWN): es lo que F-05 LANZA, no una operación',
  RelationUnknownError: 'clase de error (422 E_AUTHZ_RELATION_UNKNOWN): es lo que F-05 LANZA, no una operación',
  RelationUsersetUnsupportedError: 'clase de error (422 E_AUTHZ_RELATION_USERSET_UNSUPPORTED, lote B · B3): lo que lanza assertUsersetSubject, no una operación',
  assertRelationsConfigPublishable: 'valida la config contra el techo del modelo FGA (openfga:provision)',
  factsRelationMap: 'generador del modelo facts (relaciones derivadas de permisos)',
  factsRelationTypeDefinitions: 'generador del modelo facts (type definitions de los tipos declarados)',
  factsRelationsOf: 'generador del modelo facts',
  buildRelationsManager: 'construye el RelationsManager del servicio: lo que devuelve se SONDEA con las filas manager (cierre 🟡 6)',
  AuthzRelationsReconcile: 'comando de ace (clase sin operaciones del puerto): su efecto lo juzga command_flags.spec',
  relationsReconcileLines: 'formatea el reporte del reconcile de relaciones',
  relationsConfigOf: 'resuelve la config de relaciones para openfga:provision',
  relationTupleKey: 'clave PURA de una tupla (plan 2.5 · lote A, P3): sin backend ni driver; no es una operación del puerto',
  contractDenyRelationsConfig: 'la config fija del contrato CON deny (lote D): construye config, no recibe tuplas',
  RelationNotDenyableError: 'clase de error (422 E_AUTHZ_RELATION_NOT_DENYABLE, lote D): lo que lanza assertRelationDenyable, no una operación',
  RelationDenyExpiryError: 'clase de error (422 E_AUTHZ_DENY_EXPIRY_UNSUPPORTED, lote D · D3): lo que lanza assertDenyNoExpiry, no una operación',
  InvalidRelationPageError: 'clase de error (422 E_AUTHZ_INVALID_PAGE, lote «antes de RC» · 7.4): lo que lanza assertEnumeratePage, no una operación',
  relationSubjectKey: 'clave PURA de un sujeto de relación (parte de relationTupleKey)',
  droppedDenyRelations: 'función PURA de openfga:provision (lote D · D2): compara dos modelos JSON; no recibe tuplas ni driver',
}

/** Título CANÓNICO del caso de una celda: lo que el manifiesto de mutantes nombra en `expectRed`. */
export function cellTitle(layer: GuardLayer, operation: string, column: GuardColumn): string {
  return `GS · ${layer}.${operation} · ${column}`
}

/** Id canónico de una celda (`layer.operation.column`), el que usa `guard_mutants.json`. */
export function cellId(layer: GuardLayer, operation: string, column: GuardColumn): string {
  return `${layer}.${operation}.${column}`
}

export const GUARD_COLUMNS: GuardColumn[] = ['f05', 'trx', 'freeze', 'write', 'actor', 'partition', 'truncation', 'denyable', 'model', 'page']

/**
 * **Atribución por driver** (lote RC · B2; estrategia 2.5.0 «(b) con candado»: `database` sale estable, `openfga`
 * experimental). Un rojo de la guardia tiene que decir QUÉ driver cayó, y el código de `database` y el compartido tienen
 * que tener diente SIN OpenFGA (si mañana los casos de `openfga` se saltan, lo de `database` sigue juzgado).
 *  - `GuardDriver`: el driver cuyo camino de producción ejecuta el código que el mutante rompe.
 *  - `fileDriverOf(file)`: el DUEÑO de un fichero mutado — `openfga` (sus drivers, su comando, `src/openfga.ts`),
 *    `database` (sus drivers) o `shared` (todo lo demás: manager, relaciones, catálogo, errores, guardas, el doble
 *    publicado y el propio código de la guardia en `tests/`). Por RUTA, no por nombre de título.
 *  - `LAYER_TOUCHES_FGA`: si los casos de las CELDAS de una capa tocan OpenFGA (driver, cliente o memoria). Las
 *    propiedades lo declaran una a una en `GuardProperty.fga`. Clasificación EXPLÍCITA, nunca por el texto del título;
 *    el corredor la comprueba en dinámico (línea base SIN FGA: `AUTHZ_GUARD_FORBID_FGA=1`).
 */
export type GuardDriver = 'database' | 'openfga'
export const GUARD_DRIVERS: readonly GuardDriver[] = ['database', 'openfga']

export function fileDriverOf(file: string): GuardDriver | 'shared' {
  if (/^src\/drivers\/openfga_[\w]+\.ts$/.test(file) || /^commands\/openfga_[\w]+\.ts$/.test(file) || file === 'src/openfga.ts') return 'openfga'
  if (/^src\/drivers\/database_[\w]+\.ts$/.test(file)) return 'database'
  return 'shared'
}

export const LAYER_TOUCHES_FGA: Record<GuardLayer, boolean> = {
  manager: false, // RelationsManager sobre el doble espiado (MANAGER_BUILDS), sin driver openfga
  database: false, // DatabaseRelationsDriver sobre el motor de TEST_DB
  openfga: true, // OpenFgaRelationsDriver sobre el cliente en memoria
  double: false, // makeRelationsDriver (el doble publicado)
}

/** Forma de una entrada de `tests/fixtures/guard_mutants.json`. */
export interface GuardMutantEdit {
  /** Fichero del edit si no es el `file` del mutante (p. ej. `src/identity.ts` para `scopeKey`). */
  file?: string
  /** Texto que tiene que aparecer EXACTAMENTE una vez en el fichero (G-M lo verifica en `npm test`). */
  find: string
  replace: string
}

export interface GuardMutant {
  id: string
  /** Celdas que este mutante mata (`layer.operation.column`); todas tienen que ser `probe` o `exempt` con sonda. */
  cells?: string[]
  /**
   * … O las PROPIEDADES de `GUARD_PROPERTIES` que mata (cierre 2 de D1, ⚪ N2). Un mutante nombra celdas o
   * propiedades, nunca las dos ni ninguna (G-M).
   */
  properties?: string[]
  file: string
  /** Un solo edit (`find`/`replace`) … */
  find?: string
  replace?: string
  /** … o varios, cuando la guarda de esa entrada son VARIAS líneas (defensa en profundidad dentro del mismo camino). */
  edits?: GuardMutantEdit[]
  /** Títulos de los casos que tienen que ponerse ROJOS con el mutante aplicado (= `cellTitle` de cada celda, o el `title` de cada propiedad). */
  expectRed: string[]
  /**
   * Lote RC · B2: el/los driver(s) cuyo camino de PRODUCCIÓN ejecuta el código mutado. Coherente con `fileDriverOf` de
   * sus ficheros (G-D): un mutante en código de un driver es de ese driver; uno SOLO en código compartido es de los dos
   * salvo que `driversWhy` diga por qué `database` no lo alcanza. Si incluye `database`, al menos un título de
   * `expectRed` es de un caso que NO toca OpenFGA (G-D, y el corredor lo comprueba con la bomba).
   */
  drivers: GuardDriver[]
  /**
   * Obligatorio cuando el mutante toca código COMPARTIDO y `drivers` no incluye `database`: por qué `database` no lo
   * alcanza (y, si aplica, que el hunk debería vivir en código de `openfga`). También cuando un mutante de `openfga`
   * toca un fichero compartido con un edit que ningún mutante de `database` repite.
   */
  driversWhy?: string
  /** Razón escrita cuando el mutante no es «quitar UNA línea» (G-M no la exige, el informe sí). */
  note?: string
}

/**
 * **Propiedades de la guardia** (cierre 2 de D1, ⚪ N2 del auditor; linaje **L10 propuesto** «una operación de varios
 * pasos no expone un estado intermedio que conceda lo que no concedían ni el estado inicial ni el final»: 3b-2f · R3 —orden
 * de `purgeScope` en `facts`—, 3b-6 · P1 —el origen del reconcile en dos barridos— y D1 · 🟠 1 —la purga de relaciones
 * cortada—; la 3.ª iteración no se parchea, CLAUDE.md §5 (d)). No son celdas operación × columna: son propiedades de UN
 * punto de paso, juzgadas por un caso PURO de `guard_surface.spec` (sin servidor: corre en el job `guard-mutants` en
 * `:memory:` y `sqlite-file`) cuyas filas son las de la tabla de verdad MEDIDA contra el servidor en
 * `relations_openfga.spec` (grupo «lote D · cierre 1 de D1 · 🟠 1 …»). Cada propiedad NOMBRA sus mutantes y G-M exige la
 * lista CERRADA en los dos sentidos: todos existen en `guard_mutants.json` apuntando a ella y ninguno más la nombra.
 * Hasta el cierre 2 esos mutantes eran «por pieza», fuera de todo corredor, y la mitad «membresías ANTES de los denies»
 * no tenía diente (🟡 N1: el mutante «denies antes que membresías» concedía con los 5 casos del cierre 1 en verde).
 */
export interface GuardProperty {
  id: string
  /** Título CANÓNICO del caso puro que la juzga (lo que los mutantes nombran en `expectRed`). */
  title: string
  /** El punto de paso único que la propiedad juzga. */
  point: string
  /** Los mutantes de `guard_mutants.json` que la matan (lista cerrada). */
  mutants: string[]
  /**
   * Lote RC · B2: el caso toca OpenFGA (construye o llama un driver openfga, su cliente —SDK, en memoria o falso— o un
   * servidor falso). `false` es una AFIRMACIÓN que el corredor comprueba: con `AUTHZ_GUARD_FORBID_FGA=1` el caso corre
   * con la bomba armada y tiene que salir verde. Solo un caso `fga: false` cuenta como diente de `database`.
   */
  fga: boolean
}

export const GUARD_PROPERTIES: GuardProperty[] = [
  {
    id: 'openfga.purge.order',
    fga: true,
    title: 'GS · P · openfga.purge.order · una purga cortada tras cualquier Write no concede lo que no concedían ni el estado inicial ni el final',
    point:
      'src/relations/tuple_order.ts · relationDeleteOrder → relationTransitionOrder (punto de paso ÚNICO del orden, cierre 2 de D2 · 🟡 N3) vía src/drivers/openfga_relations_driver.ts · purgeWrites (lo usan purgeObject y purgeSubject, holder y userset)',
    mutants: [
      'fga.purge.prefix-only',
      'fga.purge.contiguous',
      'fga.purge.no-single-write',
      'order.phase.deny-deletes-first',
      'order.phase.allow-deletes-late',
    ],
  },
  {
    // Plan 2.5 · lote D · D2 (tester S4/S5, auditor R2-5, analista §4.7): la 4.ª iteración del linaje L10 —el reconcile
    // de relaciones es una operación de VARIAS escrituras—, así que entra estructural: propiedad + punto de paso único +
    // mutantes en el corredor publicado. Cierre 2 de D2 (🟡 N3/🟡 N2): filas del ex-miembro que compone con un allow
    // nuevo, de la composición anidada y del grupo que solo deniega; el mutante «escrituras y luego poda» (el código
    // del cierre 1) muere aquí.
    id: 'relations.reconcile.order',
    fga: false,
    title: 'GS · P · relations.reconcile.order · una pasada de reconcile cortada tras cualquier escritura no concede lo que no concedían ni el estado inicial ni el final —salvo el RESIDUO declarado: un ciclo del grafo de precedencias, que la pasada lista en report.orderResidue (cifras en relations.order.exhaustive)—, en los dos órdenes de enumeración del origen (relationTransitionOrder: escrituras, renovaciones y poda en UNA secuencia) — también en el HORIZONTE de las filas que lo declaran (la renovación que acorta; C3-1 y C3-2, cuya PARTICIÓN se niega desde el cierre 5 de D2: cero escrituras)',
    point:
      'src/relations/tuple_order.ts · relationTransitionOrder (punto de paso ÚNICO, compartido con purgeWrites) vía src/relations/reconcile.ts · applyPartition (la usa toda pasada de reconcileRelations, comando y runRelationsReconcile)',
    mutants: [
      'rec.apply.writes-then-prune',
      'rec.plan.vigencia-ignored',
      'rec.apply.expired-deletes-in-order',
      'rec.plan.refusal-off',
      'rec.plan.conditional-in-pass',
      'rec.plan.shortening-not-passed',
      'order.phase.deny-writes-last',
      'order.phase.deny-deletes-first',
      'order.phase.allow-deletes-late',
      'order.phase.allow-writes-early',
      'order.c1.off',
      'order.c2.off',
      'order.c3.off',
      'order.pairs.holder-only',
    ],
  },
  {
    // Cierre 2 de D2 · 🟡 N3 (linaje L10 PROMOVIDO, decisión del dueño §2026-10-15 (8)): la garantía del orden se
    // DEMUESTRA por fuerza bruta y no con tablas a mano. El caso puro recorre TODOS los pares (inicial, final) del
    // universo `E1-reduced` (`tests/helpers/order_bruteforce.ts`: 1 usuario, 2 grupos con 1 nivel de anidamiento, 2
    // objetos, `viewer` con deny; 8 tuplas ⇒ 4^8 pares por modo, con `--prune` y sin él) y CADA prefijo; los universos
    // completos (E1 exhaustivo, U2 y E3 muestreados) están en `tests/relations_order_exhaustive.spec.ts`.
    id: 'relations.order.exhaustive',
    fga: false,
    title: 'GS · P · relations.order.exhaustive · fuerza bruta EXHAUSTIVA sobre E1-reduced (131 072 pares; el oráculo cuenta los objetos group:): si el grafo de precedencias no tiene ciclo, ningún prefijo de relationTransitionOrder concede fuera de inicial ∪ final ni a un denegado en los dos; el residuo es el ciclo (cifras fijadas: 1 044 pares con ciclo, 204 conceden, 88 sin ningún orden seguro) — con VIGENCIA y HORIZONTE (ocho estados por tupla, el plan por liveInDestination, la PARTICIÓN negada por renewal-unsafe o deny-conditional como única exclusión —cierre 5 de D2, opción A—, cada prefijo y el estado final en now, +30 min y +1 h; muestra declarada de 50 000 combinaciones por modo, destino atómico y de dos Write: 0 conceden sin residuo) — y los contraejemplos LITERALES de C4 (U2), de C3 con la membresía y de la renovación que acorta (E3)',
    point:
      'src/relations/tuple_order.ts · relationTransitionOrder (punto de paso ÚNICO: applyPartition del reconcile y purgeWrites de las purgas de openfga)',
    mutants: [
      'order.phase.deny-writes-last',
      'order.phase.deny-deletes-first',
      'order.phase.allow-deletes-late',
      'order.phase.allow-writes-early',
      'order.c1.off',
      'order.c2.off',
      'order.c2.no-exclusion',
      'order.c3.off',
      'order.c4.off',
      'order.selfcut.union',
      'order.residue.hidden',
      'order.priority.deletes-first',
      'order.pairs.holder-only',
      'rec.plan.vigencia-ignored',
      'order.renewals.horizon-flat',
      'order.renewals-not-changing',
      'order.c3.membership-needs-allow',
      'order.c4.no-exclusion',
    ],
  },
  {
    // Plan 2.5 · lote D · D2 (addendum del coordinador; linaje L10, la iteración de ROLES — 3b-2f · R3): el orden de
    // `purgeScope` de `openfga` (`facts`) como PROPIEDAD, con el mismo patrón que `openfga.purge.order`. Medido: con
    // los denies AL FINAL ningún estado intermedio concede (la estructura y los hechos se van antes); con los denies
    // primero, la purga cortada CONCEDE lo que el deny negaba (el mutante).
    id: 'openfga.roles.purgeScope.order',
    fga: true,
    title: 'GS · P · openfga.roles.purgeScope.order · una purgeScope de roles cortada tras cualquier Write no concede lo que no concedían ni el estado inicial ni el final (estructura → hechos → denies), y el error va marcado PARCIAL si ya borró algo de verdad o PUDO borrarlo —sobre-notificar, nunca sub-— y no si no (cierres 4, 5 y 6 de D2: C3-4, D4-5, D5-4)',
    point: 'src/drivers/openfga_driver.ts · OpenFgaAuthorizationDriver.purgeScope (scopes.detached de roles en facts)',
    mutants: ['roles.purgeScope.denies-first', 'roles.purgeScope.no-partial', 'roles.purgeScope.count-requested', 'roles.purgeScope.unconfirmed-off'],
  },
  {
    // Lote «antes de RC» · F4 (decisión del dueño (6b-estudio), opción E; linaje L10 en el ÁRBOL de roles, y L12 «lector
    // rasgado» para lo que NO elimina): el `moved` de roles en `facts` barre los bindings locales que la cadena NUEVA
    // prohíbe ANTES de escribir la arista y hace el barrido COMPLETO después. Juez: el intérprete del modelo en proceso
    // (`tests/helpers/fga_interpreter.ts`) con su control positivo (el orden de antes de F4 da `prefix`). Letra: «elimina el
    // PREFIJO», nunca «0 concesiones» (el residuo de dos `Write` en un mismo `Check` queda en la fila «torn read»).
    id: 'openfga.roles.moved.order',
    fga: true,
    title:
      'GS · P · openfga.roles.moved.order · un moved de roles (y el attached de un hijo existente) cortado tras cualquier Write no concede lo que no concedían ni el estado inicial ni el final —ningún PREFIJO concede según el intérprete del modelo, y el orden de antes de F4 sí (control positivo)—, al salir y al entrar en el owner con 150 bindings, marca PARCIAL tras ≥ 1 Write, el reintento desde cada corte converge (el atajo idempotente barre) y un grant que aterriza entre el barrido previo y la arista no deja nada concediendo fuera del owner (barrido completo después)',
    point: 'src/drivers/openfga_driver.ts · OpenFgaAuthorizationDriver.reparent → sweepLocalRoleBindings (fase pre/full) → applyBindingSweep (onScopeMoved y onScopeAttached)',
    mutants: [
      'roles.moved.sweep-after-edge',
      'roles.moved.writes-before-edge',
      'roles.moved.post-writes-only',
      'roles.moved.pre-sweep-old-chain',
      'roles.moved.no-partial',
      'roles.moved.shortcut-no-sweep',
      'roles.moved.pre-sweep-overdelete',
      'roles.moved.pre-sweep-before-cycle',
    ],
  },
  {
    // Cierre de F4 (🟡-5 del tester; linaje L10, gemelo de mantenimiento de `moved`): el reconcile de MANTENIMIENTO que
    // repara un `moved` perdido aplica TODOS los borrados antes que TODAS las escrituras. Con un solo lote de borrados
    // invertir las fases tampoco concedía (dos padres ⇒ hereda el deny del viejo); con ≥ 2 lotes y la arista vieja en el
    // primero, sí: el universo lo fuerza y el intérprete lo juzga sin servidor.
    id: 'openfga.roles.reconcile.order',
    fga: true,
    title:
      'GS · P · openfga.roles.reconcile.order · la pasada de MANTENIMIENTO que repara un moved perdido (C de A a B, rol local de A en C y 149 hijas, deny en A) con ≥ 2 lotes de borrados y la arista vieja en el primero: ningún PREFIJO concede según el intérprete del modelo y con las escrituras primero sí (control positivo), y cortada tras cualquier Write no concede lo que no concedían ni el estado inicial ni el final',
    point: 'src/drivers/openfga_driver.ts · OpenFgaAuthorizationDriver.reconcile → applyReconcileWrites (borrados, luego escrituras)',
    mutants: ['roles.reconcile.writes-first'],
  },
  {
    // Lote «antes de RC» · L11 (decisión del dueño 2026-10-17 (1); linaje L11, 3.ª+ iteración ⇒ estructural): SUSTITUYE a
    // `openfga.model.drift` (cierre 5 de D2), cuyos tres mutantes se re-anclan aquí. La propiedad universal: el modelo que
    // sirve el driver y el que genera la config son IGUALES, por tipo, en reglas, restricciones de tipo y condiciones —con
    // `P_M` del propio modelo y D8 por TIPO ENTERO—, o 500 con cero llamadas que evalúen; y la lectura se memoriza solo si
    // tiene éxito.
    id: 'openfga.model.equal',
    fga: true,
    title:
      'GS · P · openfga.model.equal · el modelo FIJADO y el que genera la config son IGUALES por tipo en reglas, restricciones de tipo y condiciones (relación de más = deriva; D8 por TIPO ENTERO; ruido de proto3 y orden neutros; tipo ajeno fuera): la puerta de relaciones da 500 E_AUTHZ_CONFIG nombrando la ruta, con `group` y los holders en TODA operación y POR TIPO (la deriva de otro tipo de la config no tumba la operación), decideMany pregunta el deny según la forma comparada, y la lectura del modelo se memoriza SOLO si se comparó (un fallo al leer no; una diferencia sí; base y vista withClock comparten UNA lectura)',
    point: 'src/drivers/openfga_facts.ts · factsModelDifferences/canonicalModel vía src/drivers/openfga_relations_driver.ts · #modelGate/#assertModel (y la del driver de roles, propiedad openfga.roles.model.equal)',
    mutants: [
      'fga.model.drift-off',
      'fga.model.d8-denied-unchecked',
      'fga.model.group-own-ops-only',
      'fga.model.canon-drops-condition',
      'fga.model.conditions-unchecked',
      'fga.model.rules-only',
      'fga.model.extra-relation-tolerated',
      'fga.model.canon-drops-empty-object',
      'fga.model.names-only',
      'fga.model.memo-transient',
      'fga.model.group-wide-off',
      'fga.model.slice-wide',
      'fga.model.group-wide-always',
      'fga.model.holders-off',
      'fga.model.decideMany-denyform-ignored',
    ],
  },
  {
    // L11 · injerto 2 del juez + H8 (tabla de consumidores) + F0 · M-a(2)/M-b: la caducidad de una tupla de OpenFGA sale de
    // UNA función (`fgaTupleExpiry`, cuatro estados, `ceil` al ms) y CADA consumidor decide qué hace con `foreign`/
    // `unparseable`, fail-closed. Un mutante por la función y uno POR CONSUMIDOR (la decisión vive en cada uno).
    id: 'fga.tuple.expiry',
    fga: true,
    title:
      'GS · P · fga.tuple.expiry · la caducidad de una tupla de OpenFGA sale de fgaTupleExpiry (not_expired SOLO con el contexto exacto {valid_until}, techo al ms, nunca «permanente» por defecto) y cada consumidor trata foreign/unparseable fail-closed: relate y grant ⇒ 409 sin escribir, VIVA donde niega o cuenta (la portadora de un deny, los denies de listScopes, countRoleAssignments), listSubjects/listDenies/listRoles la omiten, enumerate la marca (vencida, nunca permanente) y el plan del reconcile no la migra ni la poda, niega la partición con una membresía ajena y un deny, y el de roles se niega con un deny bloqueado',
    point: 'src/expiry.ts · fgaTupleExpiry/fgaTimestampNs vía storedCondition (los dos drivers openfga) y src/relations/reconcile.ts · planPartition (invalid-condition)',
    mutants: [
      'fga.expiry.name-ignored',
      'fga.expiry.floor',
      'fga.expiry.extra-keys-accepted',
      'fga.expiry.unparseable-permanent',
      'fga.expiry.relate-foreign-noop',
      'fga.expiry.carried-foreign-expired',
      'fga.expiry.listSubjects-includes',
      'fga.expiry.listDenies-includes',
      'fga.expiry.sweep-drops-mark',
      'fga.expiry.grant-foreign-noop',
      'fga.expiry.roles-list-includes',
      'fga.expiry.roles-enumerate-migrates',
      'fga.expiry.plan-origin-migrates',
      'fga.expiry.plan-destination-prunable',
      'fga.expiry.roles-reconcile-destination',
      'fga.expiry.roles-count-omits',
      'fga.expiry.roles-deny-omitted',
      'fga.expiry.read-invalid-never-live',
      'fga.expiry.sweep-permanent',
      'fga.expiry.roles-reconcile-deny-blocked',
      'fga.expiry.roles-maint-self-blocked',
      'fga.expiry.enumerate-deny-unmarked',
      'fga.expiry.plan-carrier-not-refused',
      'fga.expiry.grant-raced-foreign',
    ],
  },
  {
    // Lote RC · B2 (🟡 1 del auditor de B2/B3, firma del dueño 2026-10-21): la rama `invalidCondition` del plan es
    // compartida y el destino puede ser `database`; los tres `plan-*` van `drivers: ['database', 'openfga']` y este es su
    // diente sin FGA (la parte del plan de `fga.tuple.expiry`, sobre el doble).
    id: 'fga.tuple.expiry.plan.database',
    fga: false,
    title:
      'GS · P · fga.tuple.expiry.plan.database · sin OpenFGA: el plan del reconcile (código compartido; el destino puede ser database) no migra como permanente una tupla del origen con invalidCondition, no poda ni reescribe la del destino, y NIEGA la partición con una membresía ajena y un deny',
    point: 'src/relations/reconcile.ts · planPartition (invalid-condition: origen, destino y portadora de un deny)',
    mutants: ['fga.expiry.plan-origin-migrates', 'fga.expiry.plan-destination-prunable', 'fga.expiry.plan-carrier-not-refused'],
  },
  {
    // Lote RC · sublote (8) (decisión §2026-10-15 (8); firmas (8 · panel) 2026-10-22, «salida forzada»): la guarda de `database` —propiedad «para todo deny vivo,
    // alcance nuevo ⊇ alcance viejo», NO «la relación sigue existiendo»— con la salida forzada ACOTADA por nombre. Sin OpenFGA.
    id: 'database.deny-reach.guard',
    fga: false,
    title:
      "GS · P · database.deny-reach.guard · saveRelationsConfig se NIEGA (500 E_AUTHZ_DENY_REACH_REFUSED, cero escrituras: ni la fila ni la versión) a guardar una config que encoge el alcance (down*) de un deny vivo de authz_relations —includes estrechado, también TRANSITIVO— o lo deja huérfano (relación o tipo retirados, también si ya faltaba en una línea base rancia: P2 no entra), con la letra de cada hallazgo y su receta; ensanchar guarda; la salida forzada es SOLO la lista allowDenyReachShrink de tipo#relación y exime solo lo nombrado (otra forma ⇒ 500 E_AUTHZ_CONFIG)",
    point: "src/relations/deny_reach.ts · judgeDenyReach (punto de paso único) vía src/relations_config_store.ts · saveRelationsConfig (dentro de withAuthzCatalogWrite, antes de la primera escritura; salidas con nombre namedShrinkExemptions/establishBaselineOf; un nombre que no exime nada en ESE guardado ⇒ 500, unusedShrinkExemptions, cierre 1 · ronda)",
    mutants: ['deny-reach.guard-off', 'deny-reach.forced-true-global', 'deny-reach.forced-form-unchecked', 'deny-reach.scoped-as-global', 'deny-reach.p2-returns', 'deny-reach.presence-only', 'deny-reach.direct-includes', 'deny-reach.orphan-lost-relation', 'deny-reach.unused-name-silent'],
  },
  {
    // Lote RC · sublote (8) · firma (8 · línea base): sin línea base UTILIZABLE + denies vivos ⇒ `no-baseline`; lectura TODO O NADA; adopción
    // `establishBaseline`. Sin OpenFGA.
    id: 'database.deny-reach.baseline',
    fga: false,
    title:
      "GS · P · database.deny-reach.baseline · sin línea base UTILIZABLE (sin fila, JSON roto o una forma que la lectura TODO O NADA no tipa, nunca filtrada) y con denies vivos, saveRelationsConfig niega con no-baseline sin escribir; sin denies crea la fila; establishBaseline: true levanta solo no-baseline, solo sin línea base utilizable (inerte con ella) y sigue juzgando huérfanos; una fila pre-2.5 tipable es línea base (la receta B5 entra sin forzar)",
    point: "src/relations/deny_reach.ts · denyReachBaselineOf (lectura TODO O NADA) y judgeDenyReach (no-baseline) vía src/relations_config_store.ts · baselineOf / saveRelationsConfig (establishBaseline)",
    mutants: ['deny-reach.guard-off', 'deny-reach.no-baseline-open', 'deny-reach.no-baseline-ignores-denies', 'deny-reach.no-baseline-force-ignored', 'deny-reach.establish-global', 'deny-reach.establish-form-unchecked', 'deny-reach.tolerant-off', 'deny-reach.tolerant-filters', 'deny-reach.no-baseline-no-orphans', 'deny-reach.unused-name-silent', 'deny-reach.unused-counts-no-baseline', 'deny-reach.tolerant-type-unchecked'],
  },
  {
    // Lote RC · sublote (8) · firmas (8 · detector de un driver) y (8 · rancia): `checkRelationsConfigDenyReach`, solo lectura, las dos
    // direcciones, mismo punto de paso que la guarda. Sin OpenFGA.
    id: 'database.deny-reach.check',
    fga: false,
    title:
      "GS · P · database.deny-reach.check · checkRelationsConfigDenyReach(served) solo LEE (ni versión ni fila) y juzga en las DOS direcciones con el punto de paso de la guarda: persistida → servida (shrunk/orphan, y no-baseline como hallazgo sin línea base con denies vivos: lo mismo que negaría la guarda) y servida → persistida (línea base RANCIA, A1/S-B), con su línea por rama y ok",
    point: "src/relations_config_store.ts · checkRelationsConfigDenyReach → baselineOf + liveDenyQuery + src/relations/deny_reach.ts · denyReachCheck (judgeDenyReach + staleDenyReach)",
    mutants: ['deny-reach.no-baseline-open', 'deny-reach.check-one-direction', 'deny-reach.stale-orphan-dropped', 'deny-reach.check-none-ok'],
  },
  {
    // Lote RC · sublote (8): el DETECTOR de `authz:relations:reconcile --dry-run` (sirve a los dos drivers; en `openfga` es solo detección,
    // regla (ritmo)). Sobre dobles: sin OpenFGA.
    id: 'relations.deny-reach.detector',
    fga: false,
    title:
      "GS · P · relations.deny-reach.detector · con denyReach, reconcileRelations juzga los denies vivos de la partición —en el ORIGEN y en el DESTINO, count por clave de tupla distinta— en las dos direcciones: encogidos (también transitivo), huérfanos (también sin línea base) y línea base RANCIA son deriva con su prefijo («deny con alcance ENCOGIDO» / «deny HUÉRFANO» / «línea base RANCIA»); sin línea base, «SIN línea base y N deny(s) vivos sin juzgar» con la pasada limpia (g2); sin hallazgos, la línea «alcance de denies:»; orden estable",
    point: "src/relations/reconcile.ts · detectDenyReach (sobre lo ya enumerado, count por relationTupleKey) → src/relations/deny_reach.ts · denyReachCheck; commands/authz_relations_reconcile.ts · relationsReconcileLines",
    mutants: ['deny-reach.presence-only', 'deny-reach.direct-includes', 'deny-reach.no-baseline-no-orphans', 'deny-reach.check-one-direction', 'deny-reach.findings-unsorted', 'deny-reach.detector-source-only', 'deny-reach.detector-destination-only', 'deny-reach.detector-ignores-kind', 'deny-reach.count-sum', 'deny-reach.detector-not-drift', 'deny-reach.stale-not-drift', 'deny-reach.unjudged-drift', 'deny-reach.unjudged-silent'],
  },
  {
    // Lote RC · sublote (8) · firma (8 · openfga): el detector con el driver `openfga` REAL y el cliente falso (M10 del tester). Toca el
    // driver openfga (sin servidor): fga: true.
    id: 'openfga.deny-reach.detector',
    fga: true,
    title:
      "GS · P · openfga.deny-reach.detector · el detector de (8) sobre el driver openfga REAL (cliente falso) ve el deny encogido que enumera el destino (denied_<rel> ⇒ kind: deny) sin escribir en el store; sin línea base no afirma nada (la precondición declarada de openfga.provision.deny-reach)",
    point: "src/drivers/openfga_relations_driver.ts · enumerateRelationsMany (denied_<rel> ⇒ kind: deny, sin cambios) → src/relations/reconcile.ts · detectDenyReach",
    mutants: ['deny-reach.detector-source-only', 'deny-reach.detector-ignores-kind'],
  },
  {
    // L11 · diseño 1.3 D del analista, C12 del tester (condición de aceptación): `openfga:provision` RELEE lo publicado y lo
    // compara ENTERO; distinto ⇒ exit 1 con la letra «publicado, NO lo fijes» y SIN la línea OPENFGA_MODEL_ID=.
    id: 'openfga.provision.reread',
    fga: true,
    title:
      'GS · P · openfga.provision.reread · openfga:provision relee el modelo que acaba de publicar y lo compara ENTERO con el que genera la config: igual ⇒ exit 0, «provision RELECTURA OK:» e imprime OPENFGA_MODEL_ID; distinto (condición, solo roles o un tipo de más) ⇒ exit 1 con «provision RELECTURA FALLIDA:» y «NO lo fijes», sin la línea OPENFGA_MODEL_ID= (en las dos ramas: store nuevo y --store-id)',
    point: 'commands/openfga_provision.ts · reread (las dos ramas de run)',
    mutants: ['provision.reread-off', 'provision.reread-store-id-off', 'provision.reread-slice-relations', 'provision.reread-extra-type-tolerated', 'provision.reread-ok-silent'],
  },
  {
    // L11 · cubre ROLES (decisión (1): «incluye roles»; estudio 6b: F4 lo necesita). Por REFLEXIÓN sobre el prototipo de
    // `OpenFgaAuthorizationDriver` —un método nuevo sin clasificar nace rojo—: cada método que llega al store, sobre la
    // base y sobre las dos vistas por prototipo, da 500 con un modelo con deriva de `scope`/`role_binding`/`role`/holders/
    // condiciones y CERO llamadas que no sean la lectura del modelo; `enumerateFacts` solo la parte `conditions`.
    id: 'openfga.roles.model.equal',
    fga: true,
    title:
      'GS · P · openfga.roles.model.equal · el driver de ROLES (por reflexión: todo método del prototipo clasificado) no llega al store con un modelo que no es el que genera la config (scope, role, role_binding, holders y condiciones; P_M del propio modelo): 500 E_AUTHZ_CONFIG con cero llamadas que evalúen o escriban, en la base y en las vistas withChainResolver/withClock (memo compartido); enumerateFacts solo la parte conditions; ese 500 va marcado como fallo de DESPLIEGUE (transitorio para el relay) y la lectura se memoriza solo si se comparó (un fallo al leer, de cualquier clase, no; el 500 del generador sí)',
    point: 'src/drivers/openfga_driver.ts · modelGate/assertModel (primera línea tras validar de cada método que llega al store)',
    mutants: [
      'roles.model.scope-excluded',
      'roles.model.memo-transient',
      'roles.model.memo-read-config',
      'roles.model.memo-generator-off',
      'fga.model.deployment-mark-off',
      'fga.model.drift-mark-off',
      'roles.model.authorize',
      'roles.model.authorizeMany',
      'roles.model.grant',
      'roles.model.revoke',
      'roles.model.hasRole',
      'roles.model.deny',
      'roles.model.removeDeny',
      'roles.model.listSubjects',
      'roles.model.listRoles',
      'roles.model.rolesInChain',
      'roles.model.listRoleScopes',
      'roles.model.listScopes',
      'roles.model.listDenies',
      'roles.model.reparent',
      'roles.model.detached',
      'roles.model.purgeScope',
      'roles.model.project',
      'roles.model.purgeRole',
      'roles.model.countRoleAssignments',
      'roles.model.projectCatalogRole',
      'roles.model.reconcile',
      'roles.model.enumerateFacts',
    ],
  },
  {
    // Lote «antes de RC» · R3 (decisión del dueño 2026-10-17 (3) y (4); F0 · M-d): el clasificador ÚNICO de los fallos de
    // OpenFGA, llamado desde los TRES puntos de paso. La propiedad se juzga sobre las 41 formas MEDIDAS (versionadas en
    // `tests/fixtures/fga_errors/`), con el mensaje ENVENENADO (la clase no se mueve) y un barrido de FUENTE: ninguna rama
    // del clasificador lee el mensaje; las dos únicas funciones del lado FGA que lo leen (el SUB-tipo de la carrera) están
    // exentas POR NOMBRE y la exención está firmada (`FGA_MESSAGE_READ_EXEMPT`).
    id: 'fga.errors.classify',
    fga: true,
    title:
      'GS · P · fga.errors.classify · un fallo de OpenFGA se clasifica en UN punto de paso (classifyFgaFailure) por statusCode + apiErrorCode (lista blanca) o la clave del error por ítem, jamás por el mensaje —ni message, ni apiErrorMessage, ni responseData.message— (exentas POR NOMBRE y firmadas isDuplicateWrite/isTreeWriteRace): transitorio (caída, timeout —también el FgaError sin respuesta—, 408, 429, 5xx, deadline_exceeded) ⇒ 503; resolution_too_complex ⇒ 503 E_AUTHZ_RESOLUTION_LIMIT; despliegue (store o modelo inexistente, 401/403/404, validation_error…) y 4xx desconocido ⇒ 500 E_AUTHZ_CONFIG con cause, marcado transitorio para el relay; carrera ⇒ 409 que isDuplicateWrite/isTreeWriteRace siguen viendo y TRANSITORIA para el relay (isTransientRelayFailure); en una ESCRITURA el 504 y deadline_exceeded ⇒ 503 E_AUTHZ_BACKEND_TIMEOUT (indeterminada) — en los TRES puntos (#guard de relaciones, guardBackendErrors y alignBatchResults: la excepción y el error por ítem igual), sobre las 41 formas medidas en F0 · M-d, y la puerta del modelo de los dos drivers NO memoriza un fallo de despliegue al leer',
    point:
      'src/shared/backend_guard.ts · classifyFgaFailure/fgaFailureError vía src/drivers/openfga_relations_driver.ts · #guard, src/drivers/openfga_driver.ts · guardBackendErrors y alignBatchResults (los dos drivers)',
    mutants: [
      'fga.classify.by-message',
      'fga.classify.bare-fgaerror-not-timeout',
      'fga.classify.408-not-transient',
      'fga.classify.unknown-4xx-transient',
      'fga.classify.unknown-code-transient',
      'fga.classify.whitelist-ignored',
      'fga.classify.resolution-no-code',
      'fga.classify.item-resolution-unrecognised',
      'fga.classify.deployment-unmarked',
      'fga.classify.race-503',
      'fga.classify.batch-item-unclassified',
      'fga.classify.roles-guard-bypass',
      'fga.classify.relations-guard-bypass',
      'fga.classify.relations-memo-deployment',
      'fga.classify.roles-memo-deployment',
      'fga.classify.by-api-message',
      'fga.classify.race-counts-attempt',
      'fga.classify.write-504-transient',
      'fga.classify.roles-write-unflagged',
      'fga.classify.relations-write-unflagged',
      'fga.classify.required-param-unnamed',
      'fga.classify.item-keyless-deployment',
      'fga.classify.relations-deny-unflagged',
      'fga.classify.relations-purge-unflagged',
    ],
  },
  {
    // Lote «antes de RC» · R1 (decisiones del dueño 2026-10-17 (5) y (5-bis), opción (a)): el límite de anidación de
    // grupos SEGÚN EL DRIVER. Cinco puntos de paso: la regla pura (`src/relations/group_depth.ts`), la validación de la
    // config, la calibración y su memo (`openfga`), el gate de los dos drivers en `relate` y el plan de `reconcileRelations`.
    id: 'relations.group.depth',
    fga: true,
    title:
      'GS · P · relations.group.depth · la arista group#member que deja una cadena de grupos anidados más larga que el techo del driver —el camino MÁS LARGO, hacia arriba y hacia abajo— o que cierra un ciclo es 422 E_AUTHZ_GROUP_DEPTH_LIMIT con CERO escrituras, también al RENOVAR; maxGroupDepth solo admite enteros 1..97 o false; openfga CALIBRA el techo con el MÍNIMO de la sonda positiva y la negativa y memoriza SOLO el éxito; database (opt-in) lee el grafo por la transacción del llamante; y el plan del reconcile NIEGA la partición cuya cadena FINAL (origen + lo que el destino conserva) excede el techo del destino, nunca salta la arista',
    point:
      'src/relations/group_depth.ts · groupNestingVerdict/groupChainDepth/assertMaxGroupDepth/calibrateGroupDepth vía src/drivers/database_relations_driver.ts · #upsert/#assertGroupNesting, src/drivers/openfga_relations_driver.ts · relate/groupDepthLimit/#calibratedGroupDepth/#assertGroupNesting y src/relations/reconcile.ts · planPartition',
    mutants: [
      'group.depth.shortest-path',
      'group.depth.down-ignored',
      'group.depth.cycle-undetected',
      'group.depth.accepts-nan-zero',
      'group.depth.calibrate-positive-only',
      'group.depth.memo-failure',
      'group.depth.fga-gate-off',
      'group.depth.db-outside-trx',
      'group.depth.renewal-exempt',
      'group.depth.reconcile-skips-edge',
      'group.depth.reconcile-source-only',
      'group.depth.reconcile-regates',
      // Cierre de R1
      'group.depth.fga-parents-off',
      'group.depth.fga-planned-ignored',
      'group.depth.fga-renewal-exempt',
      'group.depth.calib-outsider-blind',
      'group.depth.calib-blind-passes',
      'group.depth.calib-member-fallback',
      'group.depth.noop-gated',
      'group.depth.noop-gated-fga',
      'group.depth.config-equal',
      'group.depth.plan-inclusive',
      'group.depth.max-nodes-off',
      'group.depth.scc-weight-zero',
      'group.depth.fga-expired-counts',
      'group.depth.fga-invalid-ignored',
      'group.depth.fga-budget-off',
      'group.depth.budget-deadline-off',
      'group.depth.planned-unbound',
      'group.depth.manager-raw-options',
      'group.depth.db-no-revalidate',
      'group.depth.fga-no-revalidate',
      'group.depth.db-optin-ignored',
      'group.depth.plan-residue-ignored',
      'group.depth.plan-residue-condition-only',
      'group.depth.any-nesting-source-only',
      'group.depth.read-letter',
      'group.depth.budget-before-calibration',
      'group.depth.na-matrix-wide',
      // Cierre-2 de R1 (decisiones del dueño 2026-10-20, las seis desviaciones)
      'group.depth.tombstone-off',
      'group.depth.f05-na-by-name-off',
      'group.depth.known-options-drop-actor',
      'group.depth.db-planned-forgeable',
      'group.depth.calib-no-backoff',
      'group.depth.inflight-not-shared',
      'group.depth.calibrate-always',
      'group.depth.recalib-off',
      'group.depth.recalib-unbounded',
      'group.depth.deadline-as-422',
      'group.depth.backoff-same-instance',
      'group.depth.backoff-timeout-kept',
      'group.depth.tombstone-proto',
      // Lote RC · B3 (diff compartido con dientes de database)
      'group.depth.manager-raw-options-unrelate',
      'group.depth.db-expired-gated',
      'group.depth.plan-pending-counts-causes',
      'group.depth.plan-recipe-too-deep-off',
    ],
  },
  {
    // Lote RC · B2 (estrategia 2.5.0 «(b) con candado»): el MISMO caso que `relations.group.depth` SIN sus partes de
    // `openfga` (calibración contra el cliente falso, gate de `relate` de openfga, re-validación del driver openfga y el
    // destino openfga del ciclo). Es el diente de `database` y de lo compartido (la regla pura, la config, el gate de
    // `database`, el plan del reconcile sobre el doble y las opciones que cruzan el manager) que no depende de OpenFGA:
    // el corredor lo corre con la bomba armada (`AUTHZ_GUARD_FORBID_FGA=1`). Sus mutantes son los de la propiedad mixta
    // que este caso mata (medido); los que solo mata la parte openfga quedan en la mixta con `drivers: ['openfga']`.
    id: 'relations.group.depth.database',
    fga: false,
    title:
      'GS · P · relations.group.depth.database · sin OpenFGA: la regla pura (camino MÁS LARGO, arriba y abajo, ciclos, presupuesto), la validación de maxGroupDepth y sus lápidas, el gate de database (opt-in, cero escrituras, marca del plan no falsificable, renovación, trx del llamante), el plan del reconcile que NIEGA la partición cuya cadena final excede, el ciclo preexistente que migra a un destino database con gate, y las opciones que el manager pasa al driver',
    point:
      'src/relations/group_depth.ts (regla pura) vía src/drivers/database_relations_driver.ts · #upsert/#assertGroupNesting, src/relations/reconcile.ts · planPartition, src/define_config.ts (lápidas) y src/relations/manager.ts (opciones conocidas)',
    mutants: [
      'group.depth.shortest-path',
      'group.depth.down-ignored',
      'group.depth.cycle-undetected',
      'group.depth.accepts-nan-zero',
      'group.depth.calibrate-positive-only',
      'group.depth.db-outside-trx',
      'group.depth.renewal-exempt',
      'group.depth.reconcile-skips-edge',
      'group.depth.reconcile-source-only',
      'group.depth.reconcile-regates',
      'group.depth.noop-gated',
      'group.depth.plan-inclusive',
      'group.depth.max-nodes-off',
      'group.depth.scc-weight-zero',
      'group.depth.budget-deadline-off',
      'group.depth.planned-unbound',
      'group.depth.manager-raw-options',
      'group.depth.db-no-revalidate',
      'group.depth.db-optin-ignored',
      'group.depth.plan-residue-ignored',
      'group.depth.plan-residue-condition-only',
      'group.depth.any-nesting-source-only',
      'group.depth.read-letter',
      'group.depth.tombstone-off',
      'group.depth.known-options-drop-actor',
      'group.depth.db-planned-forgeable',
      'group.depth.tombstone-proto',
      'group.depth.na-matrix-wide',
      'group.depth.f05-na-by-name-off',
      'group.depth.manager-raw-options-unrelate',
      'group.depth.db-expired-gated',
      'group.depth.plan-pending-counts-causes',
      'group.depth.plan-recipe-too-deep-off',
    ],
  },
  {
    // Cierre-2 de R1 · P3 (condición de la firma de D6 (a), 2026-10-20): el diente de la precisión del invariante 6. Por la
    // transacción del LLAMANTE va la escritura y su «¿ya existe?», más UNA lectura: el gate de profundidad de grupos de
    // `database`. Guardia de FUENTE sobre `src/**/database_*.ts` contra una lista cerrada (`CALLER_TRX_READS` del spec).
    id: 'database.trx.reads',
    fga: false,
    title:
      'GS · P · database.trx.reads · las LECTURAS por la transacción del llamante en los drivers database_* son EXACTAMENTE una lista cerrada, sentencia a sentencia y con su tabla (el «¿ya existe?» de cada escritura y el gate de profundidad de grupos de R1, la única que no es parte de la escritura), rawQuery/raw incluidas; el cliente de la trx no sale a funciones fuera de la clase, no se renombra y no entra por otra puerta que writer(); la autoridad va por la conexión del motor',
    point: 'src/drivers/database_driver.ts · writer() y src/drivers/database_relations_driver.ts · #writer() (y los métodos que reciben su cliente)',
    mutants: [
      'trx.reads.relations-extra-read',
      'trx.reads.roles-extra-read',
      'trx.reads.upsert-authority-read',
      'trx.reads.delete-raw-query',
      'trx.reads.module-helper',
      'trx.reads.alias',
    ],
  },
  {
    // E3a · 2.5.2 (encargo «la autoridad, siempre de la conexión de escritura»; revisión del encargo GRAVE 1/3, MEDIO 4):
    // con `replicas` en la conexión de Lucid, un `QueryClient` sin `mode` es `'dual'` y toda lectura va a la RÉPLICA. Las
    // lecturas que deciden si se puede escribir van por UN punto de paso (`authorityClient`, modo `'write'`). Caso de FUENTE
    // (los sitios de autoridad, sin `db.from(`/`db.connection(` sin modo/`?? db`) + caso que ESPÍA el `mode` con que se pide
    // la conexión (corre en SQLite: aquí no hay réplica, así que lo que se juzga es el modo pedido). Los casos con réplica
    // de verdad viven en `tests/replicas_authority.spec.ts` (PG/MySQL).
    id: 'authority.write-connection',
    fga: false,
    title:
      "GS · P · authority.write-connection · toda lectura de AUTORIDAD —la barrera del freeze y sus releídas (readFreezeRow, acquire/renew/release), la versión del catálogo y su carga (readAuthzCatalogVersion, CatalogCache), readLocalRoles, el «¿ya existe?» de grant/deny/revoke/removeDeny sin transacción (writer()) y las lecturas de la outbox de scopes (pending, earlierPending, dead, laterApplied, requeue)— va por la conexión de ESCRITURA (authorityClient: db.connection(nombre, { mode: 'write' })), nunca por db en dual, que con replicas lee la réplica: en el fuente no vuelven db.from/table/query/rawQuery, db.connection sin mode: 'write' ni ?? db en esos sitios, y espiando db.connection ninguna sale en dual",
    point:
      'src/shared/authority_client.ts · authorityClient (punto de paso único) vía src/freeze.ts (readFreezeRow, acquireFreezeOutcome, renewFreeze, releaseFreeze), src/catalog/catalog_cache.ts (readAuthzCatalogVersion, readLocalRoles, CatalogCache #load), src/drivers/database_driver.ts · writer() (rama sin transacción) y src/scope_outbox.ts · on()',
    mutants: [
      'authority.helper-no-mode',
      'authority.freeze-read-dual',
      'authority.freeze-update-dual',
      'authority.catalog-version-dual',
      'authority.catalog-load-dual',
      'authority.local-roles-dual',
      'authority.writer-dual',
      'authority.outbox-dual',
      'authority.helper-queryclient-dual',
      'authority.outbox-requeue-reread-dual',
      'authority.helper-foreign-database-to-global',
      'authority.delegation-facts-view-dual',
      'authority.facts-from-dual',
      'authority.decision-facts-forced-write',
      'authority.delegation-manager-flag',
      'authority.authorized-scopes-forced-write',
      'authority.effective-permissions-forced-write',
      'authority.delete-roles-flag',
      'authority.update-roles-flag',
      'authority.level-check-flag',
      'authority.descendants-dual',
      'authority.count-assignments-dual',
      'authority.purge-role-exists-dual',
      'authority.reconcile-destination-dual',
      'authority.helper-foreign-mode-dual',
    ],
  },
  {
    // Rotación 2 · cierre 3 (firma del dueño 2026-10-22, «(rotación 2 · cierre 3 · lector rasgado de database)»): la 4.ª
    // aparición del linaje L12 «lector rasgado», la primera en `database` (`authorize` leía denies y asignaciones en dos
    // sentencias; las composiciones del manager, en dos métodos del puerto). No se parchea (CLAUDE.md §5 (d)): propiedad
    // universal + punto de paso único + esta entrada. El caso es de REFLEXIÓN (todo método del prototipo del driver
    // `database` y del manager está clasificado: un método nuevo nace rojo con su nombre) y MIDE: corre cada lectura de
    // hechos sobre un estado con concesiones y denies y cuenta, con un oyente de knex, las sentencias que tocan
    // `authz_assignments`/`authz_denies`. Cierre 3b (decisión del dueño 2026-10-23): la propiedad es del MOTOR ENTERO —
    // también el driver de relaciones y el RelationsManager (H1 del auditor: `membersOf` leía la puerta de denies aparte).
    id: 'database.decision.snapshot',
    fga: false,
    title:
      'GS · P · database.decision.snapshot · toda DECISIÓN de database —roles Y relaciones, el motor entero— que combina concesión y deny lee sus hechos en UNA sentencia (roles: authorize, listScopes, readSnapshot y, en el manager, authorize, authorizeMany por posición, listScopes, effectivePermissions, authorizedScopes en sus dos ramas, la policy de defineScopedRole/updateScopedRole; relaciones: check, checkMany, decideMany, listObjects y membersOf con su puerta de denies, por el driver y por el RelationsManager); toda lectura de UN lado, en una sentencia de ese lado; todo método del prototipo de los dos drivers database y de los dos managers está clasificado',
    point:
      'src/drivers/database_driver.ts · readFoto (UNA sentencia por decisión; la usan authorize, listScopes, rolesInChain, listDenies y readSnapshot), src/manager.ts · #decisionFacts (UNA llamada a readSnapshot por composición, solo con la capacidad snapshotDecisions; la usan effectivePermissions, authorizedScopes, defineScopedRole y updateScopedRole) y src/drivers/database_relations_driver.ts · una consulta cruda por decisión (#raw: check, #readMany, listObjects, y membersOf con la puerta de denies en el mismo UNION)',
    mutants: [
      'snapshot.authorize-two-statements',
      'snapshot.foto-statement-per-part',
      'snapshot.listScopes-two-statements',
      'snapshot.readSnapshot-split',
      'snapshot.manager-ignores-readSnapshot',
      'snapshot.effectivePermissions-bypass',
      'snapshot.authorizedScopes-bypass',
      'snapshot.define-bypass',
      'snapshot.update-bypass',
      'snapshot.unclassified-driver-method',
      'snapshot.hasRole-reads-denies',
      'snapshot.relations-check-two-statements',
      'snapshot.relations-membersOf-two-statements',
      'snapshot.relations-readMany-split',
      'snapshot.unclassified-relations-method',
    ],
  },
  {
    // Estrategia 2.5.0 · firma 4 (decisión del dueño 2026-10-21, «(b) con candado»; tester E1/E1′/E2/E4): `openfga` es
    // EXPERIMENTAL en 2.5.x y la puerta va en la CONSTRUCCIÓN de los DOS drivers. No es una celda operación × columna (el
    // constructor no es una operación del puerto): es una propiedad de UN punto de paso, `assertExperimentalOptIn`, que el
    // caso juzga por REFLEXIÓN sobre los `exports` de `./openfga` (todo export es un constructor de driver con su
    // invocación o está clasificado en `OPENFGA_NON_DRIVER_EXPORTS` con su razón: uno nuevo nace rojo con su nombre). Roles
    // va aquí con mutantes propios (la guardia L1 de celdas es solo de relaciones).
    id: 'openfga.experimental.gate',
    fga: true,
    title:
      "GS · P · openfga.experimental.gate · los DOS drivers openfga (todo constructor que exporta ./openfga, por reflexión) se niegan a construirse sin experimental: 'openfga@2.5' —ausente, true, 'acknowledged', otra versión, el token con espacios o en mayúsculas, no-string— con 500 E_AUTHZ_CONFIG como PRIMERA línea (también con el resto de opciones inválidas) que dice EXPERIMENTAL en 2.5.x, no apto para producción, cómo optar y 2.6, con CERO peticiones al servidor; con el token construyen, declaran capabilities.experimental: true y sus vistas withClock lo heredan",
    point:
      'src/drivers/openfga_facts.ts · assertExperimentalOptIn (PRIMERA línea de los constructores de src/drivers/openfga_driver.ts · OpenFgaAuthorizationDriver y src/drivers/openfga_relations_driver.ts · OpenFgaRelationsDriver)',
    mutants: [
      'experimental.roles-ctor-off',
      'experimental.relations-ctor-off',
      'experimental.accept-true',
      'experimental.accept-any-version',
      'experimental.accept-trimmed',
      'experimental.roles-not-first',
      'experimental.relations-not-first',
      'experimental.roles-capability-off',
      'experimental.relations-capability-off',
      // Cierre 1 del candado (⚪ 5 y ⚪ 6 del auditor).
      'experimental.message-unsafe',
      'experimental.portlike-own-only',
    ],
  },
  {
    // E3b · 2.5.3 (plan de E3b, condición 15 del juez; correcciones ALTO-1/2/3 del coordinador): con `writeAuthorityPool`
    // la autoridad de las escrituras sale por una reserva DERIVADA de la primaria, que solo nombra `writeLaneConnection`.
    // Propiedad NUEVA (la lista de `authority.write-connection` es cerrada y no se edita): reglas de FUENTE (la derivación
    // borra `replicas` y fija `min: 0` y `acquireTimeoutMillis`; todo cliente del carril es `authorityClient(db,
    // writeLaneConnection(`; nada de `.transaction(` en el carril) y de COMPORTAMIENTO (derivación y lista blanca puras;
    // identidad por referencia con una primaria de FICHERO, que sirve también en la pata `:memory:`; apagada no deriva).
    // Nace en C2 y crece en C3 (freeze), C4 (catálogo) y C5 (capacidad).
    id: 'authority.write-lane',
    fga: false,
    title:
      'GS · P · authority.write-lane · con writeAuthorityPool la autoridad de las escrituras sale por la reserva derivada de la primaria ACTUAL (writeLaneConnection devuelve un NOMBRE, nunca un cliente, el pool general ni la trx del llamante): sin replicas, con min: 0, max, acquireTimeoutMillis y el afterCreate del origen, nunca de un SQLite en memoria, re-derivada por referencia tras patch o release + add con un nombre que no pisa uno ajeno, y un fallo es 500 E_AUTHZ_CONFIG; apagada no deriva nada',
    point:
      'src/shared/write_authority_pool.ts · writeLaneConnection (punto de paso único del carril) y deriveWriteAuthorityConfig, vía providers/authz_provider.ts (deriva al resolver, solo encendida)',
    mutants: [
      'reserve.fixed-name',
      'reserve.no-revalidate',
      'reserve.origin-captured',
      'reserve.fallback-general',
      'reserve.on-by-default',
      'reserve.derive-at-boot-when-off',
      'reserve.memory-blacklist',
      'reserve.drops-afterCreate',
      'reserve.keeps-replicas',
      'reserve.min-inherited',
      'reserve.no-acquire-timeout',
      'reserve.acquire-le-min',
      'authority.write-lane-keeps-replicas',
      // C3 · el SQL del freeze por la reserva.
      'reserve.renew-general',
      'reserve.barrier-through-trx',
      'reserve.trx-on-lane',
      'lane.from-options',
      'authority.freeze-renew-dual',
      'authority.freeze-release-dual',
      'authority.write-lane-no-mode',
      // C4 · el catálogo por carril.
      'catalog.write-joins-checking',
      'catalog.write-joins-loading',
      'catalog.freshview-awaits-general',
      'catalog.version-general',
      'catalog.install-older',
      'reserve.no-deadline',
      'reserve.authorize-through-reserve',
      'reserve.hold-and-ask',
      // C5 · la capacidad.
      'capability.ignored',
      'capability.no-warning',
      // Ronda de cierre · R1: la identidad por la conexión viva y la copia en profundidad de la conexión.
      'reserve.ignores-live-connection',
      'reserve.shares-connection',
      // Segunda ronda de cierre · R2: derivar de la conexión viva, no de node.config.
      'reserve.derive-from-node-config',
    ],
  },
]

/**
 * **Los `exports` de `./openfga` que NO construyen un driver** (estrategia 2.5.0, firma 4; tester E2). La propiedad
 * `openfga.experimental.gate` recorre el módulo de entrada del subpath: cada export es uno de los dos constructores de
 * driver (por IDENTIDAD, con su invocación y la puerta del opt-in) o está AQUÍ con su razón. Un export nuevo sin
 * clasificar nace ROJO con su nombre: si devuelve un driver, tiene que pasar por `assertExperimentalOptIn`.
 */
export const OPENFGA_NON_DRIVER_EXPORTS: Record<string, string> = {
  provisionOpenFgaStore: 'crea un store y publica el modelo (devuelve ids, no un driver); no evalúa ni sirve permisos',
  assertHolderTypes: 'validación pura del mapa de holders',
  parseBindingId: 'parser puro de un id de binding',
  correlateBatchResults: 'función pura sobre la respuesta de un batchCheck',
  alignBatchResults: 'función pura sobre la respuesta de un batchCheck',
  isDuplicateWrite: 'predicado puro sobre un error',
  DEFAULT_TIMEOUT_MS: 'constante',
  DEFAULT_LIST_OBJECTS_DEADLINE_MS: 'constante',
  LIST_OBJECTS_DEADLINE_RATIO: 'constante',
  RELATIONS_PURGE_WRITE_MAX: 'constante',
  openFgaFactsModel: 'genera el JSON del modelo (sin SDK, sin red)',
  factsRelationsOf: 'nombres de relaciones del modelo (puro)',
  factsRelationMap: 'nombres de relaciones del modelo (puro)',
  factsCatalogTuples: 'tuplas de la proyección del catálogo (puro)',
  factsTupleId: 'clave de una tupla (puro)',
  factsModelBytes: 'tamaño del modelo (puro)',
  assertFactsModelPublishable: 'validación pura del tamaño del modelo',
  assertFgaObjectId: 'validación pura de un id de objeto',
  FACTS_MODEL_MAX_BYTES: 'constante',
  FACTS_MODEL_WARN_RATIO: 'constante',
  FGA_MAX_RELATION_NAME: 'constante',
  FGA_MAX_OBJECT_ID: 'constante',
  FACTS_MAX_RESOLVE_DEPTH: 'constante',
  FGA_MAX_BATCH_CHECK: 'constante',
  factsScopeObject: 'id de objeto de un scope (puro)',
  factsParentTuple: 'tupla de una arista del árbol (puro)',
  FACTS_SCOPE_TYPE: 'constante',
  FACTS_PARENT_RELATION: 'constante',
  factsRootTuples: 'tuplas del marcador de raíz (puro)',
  FACTS_ROOTED_RELATION: 'constante',
  factsRelationTypeDefinitions: 'definiciones de tipo del modelo de relaciones (puro)',
  assertRelationsConfigPublishable: 'validación pura de la config de relaciones',
  RESERVED_FACTS_TYPES: 'constante',
  FACTS_GROUP_TYPE: 'constante',
  FACTS_GROUP_MEMBER_RELATION: 'constante',
  factsModelDifferences: 'comparación pura modelo servido ↔ config (L11)',
}

/**
 * **Exención FIRMADA de la regla «el clasificador jamás lee el mensaje»** (R3; decisión del dueño 2026-10-18, entrada
 * (5-bis): «exenciones por nombre para `isDuplicateWrite`/`isTreeWriteRace`»). Son las ÚNICAS funciones del lado FGA
 * (`src/drivers/openfga_driver.ts`, `src/drivers/openfga_relations_driver.ts` y la sección R3 de `backend_guard.ts`)
 * que pueden aplicar una expresión regular al mensaje de un error: leen el SUB-tipo de la carrera («already exists» /
 * «does not exist»), que el servidor no distingue por código (los dos son 400 `write_failed_due_to_invalid_input`), y
 * viven ENCIMA de la clase «carrera» que decide `classifyFgaFailure`. Una entrada nueva es una firma nueva del dueño.
 */
export const FGA_MESSAGE_READ_EXEMPT = {
  functions: ['isDuplicateWrite', 'isTreeWriteRace'],
  entry: '(5-bis, tras F0 · M-c) FIRMADO',
  fragment: 'exenciones por nombre para `isDuplicateWrite`/`isTreeWriteRace`',
} as const
