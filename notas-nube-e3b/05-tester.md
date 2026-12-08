# 05 · Tester de contrato · panel E3b (fase 3)

- **Papel:** tester de contrato, solo lectura. **Modelo:** opus (Claude Opus 5.5, `claude-opus-5-5`).
- **Punta:** `nube/e3b-diseno`, código `3564e4c` (2.5.2 sin publicar). HEAD `07f5c57` (solo notas encima).
- **Material leído:** encargo 1-720 (§7 con las correcciones aplicadas de la revisión), `01-revision-del-encargo.md`,
  `02-medidas.md` + `medidas/`, `CLAUDE.md` (invariantes 6 y 14, D15, «Cómo se decide un cambio»), y los armazones:
  `tests/pool_concurrency.spec.ts`, `tests/freeze.spec.ts:782-1060`, `tests/database_transaction.spec.ts`,
  `tests/replicas_authority.spec.ts`, `tests/guard_surface.spec.ts` (5295-5610), `tests/catalog_cache.spec.ts`,
  `tests/contract_harness.spec.ts`, `tests/relations_harness.spec.ts`, `tests/capabilities.spec.ts`,
  `tests/juez_d15_omision.spec.ts`, `tests/openfga_facts.spec.ts:3320-3365`, `tests/trx_docs.spec.ts`,
  `tests/helpers/{app,sql_scope_tree}.ts`, `tests/fixtures/guard_mutants.json`, `tests/fixtures/guard_manifest.ts`,
  `scripts/check_guard_mutants.mjs`, `scripts/check_purity.mjs`, `scripts/flag_mutants.manifest.json`, y el código de
  `src/freeze.ts`, `src/catalog/catalog_cache.ts`, `src/drivers/database_driver.ts`, `src/manager.ts`,
  `src/relations/manager.ts`, `src/scope_outbox.ts`, `src/testing/contract.ts`, Lucid `connection/manager.js`.
- **Marcas:** [E] comprobado ejecutando; [L] deducido leyendo; [E-f2] medido por la fase 2 (`02-medidas.md`).

## 0. Lo que ejecuté (uno cada vez, con `timeout`, sin crear ficheros)

| Comando | Resultado |
|---|---|
| `TEST_DB=sqlite-file … --files tests/pool_concurrency.spec.ts` | 2/2 verde [E] |
| `TEST_DB=sqlite-file … --files tests/freeze.spec.ts` | 27/27 verde [E] (incluye L-1 pool 1 y el snapshot del llamante) |
| `… --files tests/contract_harness.spec.ts` (`:memory:`) | 11/11 verde [E]: las cuentas literales de hoy son las que cito en §6 |
| `… --files tests/relations_harness.spec.ts` (`:memory:`) | 14/14 verde [E] |
| `… --files tests/capabilities.spec.ts` (`:memory:`) | 9/9 verde [E] |
| `… --files tests/guard_surface.spec.ts --groups "GS · P · authority.write-connection (E3a · 2.5.2)" --groups "GS · P · database.trx.reads …"` | 2/2 verde [E] |

Sin procesos vivos al terminar (`ps -eo … | grep bin/test.ts` vacío) [E].

---

## 1. Las piezas de la «Propuesta para el panel» (§7, puntos 1 a 8, con las correcciones aplicadas)

Convención de motores: **M** = `:memory:` (pool 1/1), **F** = sqlite-file (pool 2..5), **PG**, **MY**. «Rojo hoy» = el
caso, escrito tal cual, falla en `3564e4c`; «mutante» = solo cae si se rompe la pieza ya implementada (hay que escribir
el mutante en `guard_mutants.json` o en la tabla del informe del implementador).

### Pieza 1 · Qué va por la reserva (barrera + SQL del freeze entero —A-4, ahora condición— + versión y carga del catálogo; ni el árbol, ni los hechos; plazo total)

**Invariantes que promete**
- I1.a Con la reserva encendida, ninguna lectura de AUTORIDAD de una escritura con `{ transaction }` pide conexión al
  pool general.
- I1.b **(inverso, D-7)** `authorize`, `authorizeMany`, `list*`, `hasRole`, `effectivePermissions`, `authorizedScopes`
  y las lecturas de hechos de la delegación **nunca** tocan la reserva; la ESCRITURA misma (INSERT/DELETE y su «¿ya
  existe?») tampoco. Por la reserva solo pasan: `SELECT` de la fila 2, los tres `UPDATE` del freeze, la versión y las
  tres tablas del catálogo (y `readLocalRoles` si el panel lo mete).
- I1.c Cada lectura por la reserva acaba en ≤ su plazo (503 clasificado), nunca en los 60 s de `acquireConnectionTimeout`.
- I1.d (A-4) La renovación del lease del freeze no caduca porque el pool general esté agotado.

**Casos de contrato**
- C1.1 Dado pool general P agotado por P trx abiertas (una de ellas la del llamante), reserva r ≥ 1, árbol en memoria o
  por la trx, **cuando** `relate {transaction}` / `scopes.attached {transaction}` → **entonces** entra en < 1 s. (Solo
  la barrera va fuera [E-f2 medida 2]: es el caso donde la barrera por la reserva es la única defensa.)
- C1.2 Igual con `grant` y `catalogRevalidate: { everyMs }` dentro de la ventana (0 lecturas de catálogo [E-f2]) → solo
  barrera. Con `'always'` memo caliente → barrera + versión (guarda: la versión por la reserva). Con memo frío → + carga
  (guarda: `#load` por la reserva). `revoke` → `freshView` (guarda A-1). `deny` → `findPermission`→`view()`.
- C1.3 **(inverso)** Dada la reserva encendida, **cuando** 50 `authorize` + `listScopes` + `effectivePermissions` + una
  delegación (`defineScopedRole`) + un `grant` SIN trx → **entonces** el knex de la reserva registra exactamente las
  sentencias de autoridad de las escrituras (cero de `authorize`/`list*`, cero `INSERT`/`DELETE` de hechos). Observable
  con `db.manager.get(<reserva>).connection.client.on('query')` frente al knex del primario.
- C1.4 Dada la reserva retenida entera por el test (tomando sus conexiones con `pool.acquire()` de tarn, vía
  `db.manager`), **cuando** un `grant {transaction}` → **entonces** 503 `E_AUTHZ_BACKEND_TIMEOUT` con `operation =
  freeze.read` a `freezeTimeoutMs` (±200 ms); y robando la conexión justo después de la barrera (técnica «robo» de
  `medidas/zz_e3b_medida.spec.ts.txt`) → 503 `catalog.version` al plazo del catálogo, **no** a 60 s.
- C1.5 (A-4) Dado `manager.freeze(…, { leaseMs: 600 })` (renueva cada 250 ms, `manager.ts:729-731`), **cuando** el
  pool general queda agotado 1,5 s (> lease) → **entonces** hay ≥ 1 `UPDATE … freeze` con 1 fila en el knex de la
  reserva durante la retención, `unfreeze(token)` devuelve `lapsed: false` y una escritura tras soltar el pool es 503
  `E_AUTHZ_FROZEN`.

**Invariantes existentes en riesgo**
- Invariante 14 (la fila del freeze por la conexión del motor, nunca por la trx) → `tests/freeze.spec.ts:836-949`,
  `:951-1060` ✅ (solo con la opción apagada; con ella encendida, ❌ hoy: ver pieza 5/test 2).
- 20 `authorize` concurrentes comparten UNA lectura de versión → `tests/catalog_cache.spec.ts:388-401` ✅ (se debe
  mantener: la reserva no debe partir la promesa de `authorize`).
- E3a: la autoridad por la conexión de ESCRITURA → `GS · P · authority.write-connection` ✅ (ver §7).

**Verificabilidad por motor**
| motor | ¿mismo test? | riesgo específico | notas |
|---|---|---|---|
| M | no | la reserva es 500 por diseño | se omite C1.1-C1.5; corre C1.3 solo en su forma estática (§7) |
| F | no: forma propia | `SQLITE_BUSY` entre escritores [E-f2 §1.3] | P trx que solo hacen `BEGIN` (sin leer) + escrituras EN SERIE; o P−1 trx lectoras + 1 escritora |
| PG | sí | — | `Promise.all` de N escrituras |
| MY | sí | REPEATABLE READ: la reserva en autocommit (foto nueva por sentencia) | añadir la variante «reserva caliente» de test 2 |

**Huecos:** C1.3 (inverso) no está en la lista de §7; C1.4 (plazo de cada lectura por la reserva) tampoco; C1.5 (A-4)
la añade la revisión pero no tiene número; `readLocalRoles` (`catalog_cache.ts:359-382`) no está decidido (lo usa
`prune-orphans`, operación del motor bajo freeze).

**Coste:** medio (infra de retener/robar conexiones ya escrita en la fase 2). **Veredicto:** verificable con cambios.

### Pieza 2 · Condición del catálogo (promesa por cliente; A-1 aplicada: sin la salida `freshView()`)

**Invariante:** una lectura de catálogo de una ESCRITURA nunca espera una promesa en vuelo (`#checking`, `#loading`)
lanzada por `authorize`; y `authorize` nunca se suma a una promesa de la reserva (B-1, segunda mitad).

**Casos (seis, uno por entrada × estado; cada uno es la única defensa con la barrera ya por la reserva)**
- C2.1 `grant`→`view()` con `#checking` en vuelo: memo caliente, pool general agotado, `authorize` lanzado primero
  (deja `#checking` puesto síncronamente, `catalog_cache.ts:595-600`) → `grant {transaction}` entra.
- C2.2 `grant`→`view()` con `#loading` en vuelo: `invalidate()` antes, `authorize` lanzado primero (`#reload` pone
  `#loading` síncronamente, 631-638) → entra.
- C2.3 `deny`→`findPermission`→`view()` (`database_driver.ts:797-798`) con `#checking` y con `#loading`.
- C2.4 `revoke`→`writeCatalog()`→`freshView()` (`:594-597`) con `#loading` en vuelo: hoy `freshView` hace `await
  this.#loading` (`catalog_cache.ts:619`) → es el sitio exacto de A-1.
- C2.5 **(B-1, foto vieja)** carga general que lee versión v1 y tablas parciales, se queda sin conexión (robo tras el
  `query-response` de `authz_roles`), un proceso «ajeno» (conexión auxiliar `db.manager.add('aux', …)`) confirma
  v2 + rol R + vínculo; la carga de la reserva instala v2; se suelta el robo; la carga general termina → con
  `{ everyMs }` dentro de la ventana, `authorize` del permiso de R es `true` y `grant` de R entra (no 422
  `E_AUTHZ_UNKNOWN_ROLE`). Condición que fija: `#load` no instala una foto de versión menor que la instalada.
- C2.6 **(inverso de B-1)** con una carga de la reserva en vuelo, `authorize` no la espera (cuenta: el knex de la
  reserva no recibe sentencias atribuibles a `authorize`; `authorize` responde aunque la reserva esté retenida).

**Invariantes existentes en riesgo:** `tests/catalog_cache.spec.ts:676-695` (⚪ 6 / O-6): `Promise.all([cold.view(),
cold.freshView()])` ⇒ `catalogReads == 3` «una sola carga» (`:693`) y `versionChecks == 2` (`:694`). **Si la promesa
por cliente se aplica sin condición, `:693` pasa a 6 y es un assert que se mueve.** Debe aplicarse solo a las lecturas
que llegan con la señal de la reserva; con la opción apagada, idéntico.

**Por motor:** F/PG/MY; M omitido (500). En F cabe: una sola escritora.
**Rojo hoy:** C2.1-C2.4 sí, pero **por la barrera** (pool agotado ⇒ 503 `freeze.read`), no por el catálogo. Tras
implementar la barrera solo caen con los mutantes: (m1) `view()` de escritura reutiliza `#checking`; (m2) reutiliza
`#loading`; (m3) `freshView()` conserva `await this.#loading` general; (m4) la versión de escritura por
`authorityClient(db)` general. C2.5/C2.6: no construibles hoy; mutante (m5) quitar la comparación de versión en `#load`.
**Coste:** alto (C2.5 necesita el robo síncrono de tarn y una conexión auxiliar). **Veredicto:** verificable con cambios.

### Pieza 3 · Derivación de la reserva (nombre + hash, revalidar en cada uso, `getWriteConfig()` sin `replicas`, `pool` con `...poolOriginal`, `mode: 'write'`)

**Invariantes:** I3.a la reserva lee la MISMA base y sesión que el primario de escritura vigente; I3.b nunca una réplica;
I3.c dos orígenes distintos nunca comparten reserva; I3.d el nombre no lleva secretos (B-3); I3.e la config de origen no
se muta (B-2: `getWriteConfig()` sin réplicas devuelve el MISMO objeto, `index.js:138-149`).

**Casos**
- C3.1 (PG) `pool.afterCreate` con `SET search_path TO e3b_work`: tablas `authz_*` en `e3b_work` con freeze vivo y en
  `public` sin freeze → `grant {transaction}` = 503 `E_AUTHZ_FROZEN`. Mutante: `pool: { min: 0, max: n, … }` sin
  `...pool` (se pierde `afterCreate`) ⇒ lee `public` ⇒ entra ⇒ rojo. (MY: equivalente con `afterCreate` `USE <otra
  base>`; F: se omite, `afterCreate` en SQLite son pragmas sin efecto de esquema.)
- C3.2 (sustituye a «dos apps», M-5) `db.manager.patch(primario, config de una base de trabajo)` (`openScratchDatabase()`,
  freeze vivo en la de trabajo, la de la suite sin freeze) → la siguiente escritura es 503 FROZEN o 500
  `E_AUTHZ_CONFIG`, nunca entra. Mutante: nombre fijo sin hash, o sin la comprobación por uso ⇒ la reserva vieja lee la
  base de la suite ⇒ entra ⇒ rojo. F/PG/MY.
- C3.3 `release(primario)` + `add(primario, otra config)` (el «segundo boot» posible en un proceso) → igual que C3.2.
- C3.4 Outbox con un `Database` distinto (`openScratchDatabase()`) cuya conexión se llama IGUAL que la global
  (patrón de `replicas_authority.spec.ts:649-683`) → el relevo con reserva lee la base de ESE `Database`. Mutante:
  nombre sin hash ⇒ `manager.add` no-op (`connection/manager.js:89-91`) ⇒ lee la global ⇒ rojo. Solo si M-1 = sí.
- C3.5 (PG/MY) réplica (`withReplica`, `replicas_authority.spec.ts:57-91`) con la principal congelada y la réplica no →
  503 FROZEN con la reserva encendida. Mutante: derivar de `config` con `replicas` (o de `getReadConfig()`) ⇒ rojo.
- C3.6 (puro, todos los motores) el nombre derivado no contiene `password`/`user`; misma config ⇒ mismo nombre; dos
  bases ⇒ dos nombres; tras derivar, `db.manager.get(primario).config` es deep-equal a la de antes.

**Rojo hoy:** ninguno (la reserva no existe); todos solo con mutante. **Motores:** C3.1 PG (+MY), C3.2/C3.3/C3.4 F/PG/MY,
C3.5 PG/MY (la réplica necesita servidor, motivo de `replicas_authority.spec.ts:18-19`), C3.6 todos.
**Coste:** medio. **Veredicto:** verificable con cambios (M-5 no construible tal cual).

### Pieza 4 · Una reserva por conexión de driver (D-13; A-3 aplicada: barrera/catálogo/freeze por la reserva del primario; D-13 se observa en el relevo de la outbox)

**Invariante:** el relevo de una outbox con `connection` propia nunca espera a su propio pool mientras sostiene el lease.
**Caso C4.1** (test 7 reformulado): outbox con `connection: 'outbox'` (misma base, pool `max: 1`, `acquireConnectionTimeout`
2000 ms para que el rojo sea rápido), reserva encendida → `relayScopeChanges()` aplica una entrada encolada en < 1 s.
Hoy [L]: el lease abre `client.transaction()` (`scope_outbox.ts:544`) sobre la única conexión y `pending` pide otra al
mismo pool vía `on` (`:406`) ⇒ espera el `acquireConnectionTimeout` ⇒ **rojo hoy** en PG/MY (a confirmar ejecutando en
la implementación; no lo medí). Mutante tras implementar: `on` vuelve a `authorityClient(db, connection)` general.
**Motores:** PG/MY. F y M: se omite (en SQLite el lease es de proceso y no retiene conexión, `scope_outbox.ts:538-542`, B-4).
**Depende de M-1:** si las lecturas del relevo NO entran en la reserva, D-13 no tiene ningún observable en E3b y C4.1 no
existe; lo que queda es documentar «pool de la conexión de la outbox ≥ 2 por proceso que releva».
**Veredicto:** verificable si M-1 = sí; si no, no hay nada que verificar.

### Pieza 5 · Costura y contrato (opción apagada; capacidad D15 con dos caras; aviso a terceros; openfga `false`)

**Invariantes:** I5.a apagada = hoy (§5); I5.b capacidad `true` ⇒ con el pool general agotado la escritura con trx
entra; I5.c capacidad `false` + opción encendida ⇒ aviso UNA vez.
**Casos:** C5.1 (juez, cara `true`): el runner conoce el pool (ya importa `db`, `src/testing/contract.ts:16`), abre
`pool.max` trx (en F, lectoras salvo la del llamante) y hace `grant {transaction}`. C5.2 (cara `false`): logger espía ⇒
un aviso con driver y opción por manager raíz (no por vista `forRequest()`), y la escritura con pool libre entra. C5.3
openfga con la opción encendida (doble en memoria `tests/helpers/fga_memory_client.ts`, sin servidor): nada cambia y el
knex de la reserva no recibe sentencias del driver.
**Hueco (MEDIO):** la cara `false` de §7 («el manager no promete nada») **no observa nada**: un par D15 con una cara
vacía es un test que no prueba nada. Hay que escribir C5.2.
**Hueco (ALTO, A-2):** cualquier clave nueva mueve asserts (§6).
**Observación de diseño que el tester puede afirmar:** en RELACIONES la única autoridad fuera de la trx es la barrera
(`relations/manager.ts:423-429`), y la lee el MANAGER, no el driver. Una capacidad del puerto de relaciones no
declararía nada que el driver haga: su cara `true` y su cara `false` darían el mismo resultado. La capacidad, si la hay,
es solo del puerto de ROLES (el catálogo vive dentro del driver).
**Por motor:** cara `true` F/PG/MY (en M el harness declara `false`, como `transactionalWrites`,
`CLAUDE.md:760-761`). **Veredicto:** verificable con cambios.

### Pieza 6 · La reserva no se bloquea sola

**Invariante:** nada retiene una conexión de la reserva y pide otra; no hay transacciones en la reserva; no se expone
ningún cliente de la reserva al consumidor.
**Caso C6.1** (test 5): reserva `max: 1`, `acquireTimeoutMillis: 500`, pool general agotado (para que un desvío al
general también caiga), batería COMPLETA: `grant`, `revoke`, `deny`, `removeDeny`, `relate`, `unrelate`, `deny`/
`removeDeny` de relaciones, `scopes.attached/moved/detached`, el relevo, **con `hooks.onWrite` declarado**
(`#resolvedRoles`, `manager.ts:3298-3323`, árbol + catálogo) **y con `requireWithin`** (`#assertWithin`, `:2868`). Cada
una < 2 s. Mutante: envolver barrera + catálogo en `reserva.transaction()`; o `Promise.all` de dos lecturas dentro de
una conexión retenida.
**C6.2 (estático, todos los motores):** el tipo público de la config/manager no devuelve ningún `QueryClient` de la
reserva (no hay método ni propiedad que lo dé); `grep` en `index.ts`/`src/testing/main.ts` de los exports nuevos.
**Hueco:** la batería de §7 (grant, relate, attached, revoke) deja fuera el hook y `requireWithin`; con el hook, la
lectura de catálogo de `#resolvedRoles` por el pool general esperaría hasta 60 s DESPUÉS de escribir (se traga el error,
pero la llamada no vuelve). Hay que decidir si va por la reserva y fijarlo.
**Motores:** F/PG/MY; M omitido. **Rojo hoy:** sí (por la barrera); tras implementar, solo mutante. **Veredicto:** verificable.

### Pieza 7 · Por motor (`:memory:` = 500; F vale; MY autocommit; `beginGlobalTransaction` documentado)

**Casos**
- C7.1 Detección (función pura, corre en los cuatro motores): `filename` `':memory:'`, `''`, `'file::memory:'`,
  `'file:x?mode=memory'`, `'file:x?mode=memory&cache=shared'`; y las mismas en `connection.url` (libsql, B-2).
  **Lado negativo** (sin él un detector que rechace todo pasa): `'/tmp/memory.sqlite'`, `'file:data.db?mode=rw'`,
  `'memory'`, y PG/MY con `database: 'memory'` ⇒ NO es 500. Bordes a decidir y fijar: `':MEMORY:'`, `connection` como
  función (knex la admite: no se puede inspeccionar; ¿fail-closed?).
- C7.2 Integración (solo TEST_DB=sqlite): encender la opción ⇒ 500 `E_AUTHZ_CONFIG` en el mismo momento que
  `requireTransactionalWrites` (al resolver el driver), con cero sentencias.
- C7.3 (MY, variante de test 2) reserva «caliente» (una barrera ya leída, conexión ociosa en el pool), freeze puesto
  por otro proceso, escritura ⇒ 503 FROZEN. Mutante: la reserva abre una trx y la reutiliza ⇒ foto vieja ⇒ rojo.
- C7.4 `beginGlobalTransaction` (F/PG/MY): con una global abierta que sincroniza el catálogo, la reserva no lo ve ⇒ 503
  «migración no aplicada» o 422, con la letra que se documente. Es un caso de caracterización (límite declarado).
**Veredicto:** verificable.

### Pieza 8 · Coste en conexiones (fórmula en README)

No es comportamiento: es texto (pendiente de D-8). Lo observable: (C8.1) con la reserva encendida y sin escrituras, el
número de conexiones abiertas de la reserva es 0 (`min: 0`); tras una ráfaga, ≤ r. (C8.2) **cierre limpio**: tras
`db.manager.closeAll()`, `db.manager.isConnected(<reserva>) === false` (todos los motores salvo M), y en PG/MY un proceso
hijo (patrón `tests/harness_cleanup.spec.ts:135-185`, `exit_without_teardown.ts`) que enciende la reserva, escribe y
llama `teardown()` **sin** `process.exit` sale solo en < 20 s. Ojo: el `DROP DATABASE … WITH (FORCE)` del harness
(`tests/helpers/app.ts:168`) NO delata una fuga en PG (fuerza el borrado); lo que la delata es el proceso que no sale.
En F la fuga no deja asas (better-sqlite3 es síncrono): ahí solo vale la comprobación en proceso.

---

## 2. Revisión de la lista «Tests» de §7 (1 a 9)

| # | Estado | Qué cambia |
|---|---|---|
| 1 Ráfaga | **No construible tal cual en F** | En F «N a la vez sin 5xx» es imposible [E-f2 §1.3: `SQLITE_BUSY` con o sin pool]. Forma F: P trx abiertas con `BEGIN` y SIN leer (una lectura previa fija la foto y la escritura posterior es BUSY_SNAPSHOT, `freeze.spec.ts:1037-1043`), escrituras en serie, cada una confirma antes de la siguiente; o P−1 lectoras + 1 escritora. Rojo hoy [L]: la primera escritura no consigue conexión para la barrera ⇒ 503 `freeze.read`. En PG/MY: `Promise.all`, 0/N hoy [E-f2], N/N con la reserva. Partirlo por guarda (C1.1, C1.2). «Lectura ajena < 1 s tras la barrera» está mal definida: proponer «una `db.from(…)` lanzada cuando las N barreras ya pasaron responde antes de `freezeTimeoutMs`». Árbol por la trx: el helper no existe (M-7); copiar el `AsyncLocalStorage` de `medidas/zz_e3b_medida.spec.ts.txt:124-160`. Árbol por `db` «rojo»: es un caso de CARACTERIZACIÓN (afirma 503 `E_AUTHZ_RESOLVER_FAILED`), y necesita `acquireConnectionTimeout` corto en una conexión dedicada que se hace primaria durante el caso (patrón `replicas_authority.spec.ts:82-87`), o dura 60 s. Añadir N > r (p. ej. P=5, r=2, N=5): cola sin interbloqueo. Quitar el «modelo» de `api-loco-base` (B-6). |
| 2 Freeze manda | Bien | Copia de `freeze.spec.ts:951-1060` con la opción encendida (F/PG/MY). El mutante de §7 «leer la barrera por la trx» no tiene un sitio natural en E3b (la barrera no acepta cliente, `freeze.ts:97-101`): escribirlo en la costura («la reserva = `options.transaction`»), más (m) «con la reserva encendida se salta la barrera». Añadir la variante «reserva caliente» (C7.3). |
| 3 Derivación | **3b no construible** (M-5) | 3a: PG `search_path` (+MY `USE`). 3b: «dos apps en un proceso» no existe (`db` es singleton, `freeze.ts` lee el global) ⇒ C3.2 `patch()`, C3.3 `release`+`add`, C3.4 `Database` inyectado. 3c: réplica, PG/MY (`withReplica`). |
| 4 Apagada = hoy | **Mal planteado** | Comparar «con lo de hoy» exige una foto tomada ANTES de cambiar `src/`. Ver §5. |
| 5 No retiene y pide | Incompleto | Batería completa (C6.1), con hook y `requireWithin`, y con el pool general agotado. |
| 6 Catálogo compartido | Incompleto | Tres entradas × dos estados (C2.1-C2.4) + B-1 (C2.5) + inverso (C2.6). Escrito como §7 sale rojo hoy por la BARRERA: no cumple la regla de una sola guarda hasta que la barrera vaya por la reserva; tras eso, solo con los mutantes m1-m4. |
| 7 Reserva por conexión | Reformulado (A-3) | C4.1 (relevo, PG/MY), condicionado a M-1. |
| 8 `:memory:` | Incompleto | `filename` Y `url`, más el lado negativo (C7.1) y la integración (C7.2). |
| 9 Suites y guardias | Incompleto | Faltan `build`, `typecheck`, `check:guard-mutants --db sqlite-file` y la medida de caudal (§8). El `cutover-runbook` necesita OpenFGA real: queda para José. |

**Lo que falta (casos nuevos):** C1.3 inverso D-7 (ALTO); C1.4 plazo de cada lectura por la reserva; C1.5 renovación
del freeze (A-4); C2.5/C2.6 (B-1); C3.6 nombre sin secretos y config sin mutar; C5.2 cara `false` observable; C5.3
openfga con la opción encendida; C6.2 no se expone cliente; C7.3 MySQL reserva caliente; C7.4 `beginGlobalTransaction`;
C8.1 `min: 0`; C8.2 cierre limpio; validación de la opción (0, negativo, no entero, cadena ⇒ 500 `E_AUTHZ_CONFIG` o
apagada; definir qué es 0).
**Lo que sobra:** el «modelo» de otro repo (B-6); «segundo boot» (no construible en un proceso; C3.3 lo sustituye).

---

## 3. «Apagada = hoy» (D-1): cómo se prueba de verdad

1. **Foto previa (obligatoria, ANTES de tocar `src/`)**: un spec de caracterización que, sobre `3564e4c`, recorre la
   batería (grant/revoke/deny/removeDeny con y sin trx, relate/unrelate/deny/removeDeny de relaciones,
   attached/moved/detached encolados, relevo) con el evento `query` de knex (`__knexUid`, `__knexTxId`, como en
   `medidas/zz_e3b_medida.spec.ts.txt:88-97`) y guarda, por operación, la lista ordenada `(por la trx | fuera, SQL
   normalizado)` como fixture. Debe salir VERDE en `3564e4c` y seguir verde tras E3b con la opción ausente y con cada
   valor que signifique «apagada». La tabla de la fase 2 (`conns.*.log`) es exactamente esa línea base para grant,
   relate y attached [E-f2].
2. **Conexiones del manager:** el conjunto `db.manager.connections.keys()` es idéntico antes y después de la batería con
   la opción apagada (ninguna conexión derivada «por si acaso» al arrancar).
3. **Un solo knex:** ninguna sentencia de la batería llega a un knex distinto del primario.
4. **Tiempo:** con la opción apagada, la versión del catálogo con el pool agotado sigue esperando el
   `acquireConnectionTimeout` (la caracterización de `robo3s.*.log`, con 3000 ms declarados). Si M-4 segunda parte entra,
   este punto cambia: por eso la recomiendo fuera.
5. **`CALLER_TRX_READS` no crece:** ya lo fija `GS · P · database.trx.reads` (`tests/guard_surface.spec.ts:5306` la lista,
   `:5430-5450` el `deepEqual`) [E verde hoy]; la condición de aceptación es `git diff 3564e4c -- tests/guard_surface.spec.ts`
   sin cambios en la constante. Ningún test puede probar «no edité el test»: es una puerta de revisión.
6. **Mutantes:** (a) `reservedPool ?? 4` (encendida por defecto) ⇒ rojo por 1-3; (b) derivar la reserva en el arranque
   aunque esté apagada ⇒ rojo por 2.
7. **Límite:** con una capacidad nueva, `manager.capabilities()` cambia de forma AUNQUE la opción esté apagada (una clave
   más, `false`). «Apagada = hoy» es falso en esa superficie; es lo que D15 acepta, pero mueve asserts (§6).

**Motores:** los cuatro (la opción apagada vale también en `:memory:`).

---

## 4. Tabla de motores (resumen)

| Caso | M | F | PG | MY | Motivo de la omisión |
|---|---|---|---|---|---|
| C1.1/C1.2 ráfaga por guarda | — | serie | ✓ | ✓ | M: reserva 500; F: escritor único |
| C1.3 inverso D-7 | estático | ✓ | ✓ | ✓ | M: no se puede encender |
| C1.4 plazos | — | ✓ | ✓ | ✓ | M |
| C1.5 renovación (A-4) | — | ✓ | ✓ | ✓ | M |
| C2.1-C2.6 catálogo | — | ✓ | ✓ | ✓ | M |
| C3.1 afterCreate | — | — | ✓ | ✓ (`USE`) | SQLite sin esquema por sesión |
| C3.2-C3.4 derivación | — | ✓ | ✓ | ✓ | M |
| C3.5 réplica | — | — | ✓ | ✓ | SQLite sin réplica (`replicas_authority.spec.ts:18-19`) |
| C3.6 nombre/config | ✓ | ✓ | ✓ | ✓ | puro |
| C4.1 relevo D-13 | — | — | ✓ | ✓ | SQLite: lease de proceso (B-4) |
| C5.1 juez `true` | — | ✓ | ✓ | ✓ | M declara `false` |
| C5.2 juez `false` / C5.3 openfga | ✓ | ✓ | ✓ | ✓ | — |
| C6.1 no retiene y pide | — | ✓ | ✓ | ✓ | M |
| C7.1 detección | ✓ | ✓ | ✓ | ✓ | puro |
| C7.2 integración `:memory:` | ✓ | — | — | — | solo existe en M |
| C7.3 MySQL caliente | — | — | — | ✓ | REPEATABLE READ de InnoDB |
| C7.4 `beginGlobalTransaction` | — | ✓ | ✓ | ✓ | M |
| C8.2 cierre limpio | — | en proceso | hijo | hijo | F no deja asas |
| §3 apagada = hoy | ✓ | ✓ | ✓ | ✓ | — |

Consecuencia: **casi nada de E3b corre en `npm test` por defecto (`:memory:`)**, igual que `transactionalWrites`. Los
jobs de motor de CI son la puerta real.

---

## 5. La guardia `authority.write-connection` (M-3) y los mutantes

**Problema de la puerta (ALTO):** `check:guard-mutants` corre en `:memory:` y en sqlite-file, y por cada mutante exige
que el caso de su `expectRed` se EJECUTE y salga rojo (`scripts/check_guard_mutants.mjs:15-20`; un caso saltado ⇒ exit
1). En `:memory:` la reserva es 500: ningún mutante de E3b muere por comportamiento en esa pierna. Dos salidas, a
elegir en el plan: (a) la mitad de FUENTE de la guardia (como hace E3a con `authorityViolations`,
`guard_surface.spec.ts:5549-5594`) mata cada mutante por texto; (b) el caso conductual, en `:memory:`, añade una conexión
sqlite-FICHERO temporal y la hace primaria durante el caso (el truco de `replicas_authority.spec.ts:82-87` con
`db.primaryConnectionName`) para poder encender la reserva. Recomiendo (a)+(b).

**Propiedad nueva, no título nuevo:** el título de `authority.write-connection` (`tests/fixtures/guard_manifest.ts:1155-1158`)
es el `expectRed` de sus 25 mutantes; cambiarlo obliga a reescribir los 25. E3b debe añadir una propiedad NUEVA (p. ej.
`authority.reserved-pool`) en `GUARD_PROPERTIES`, con sus mutantes. Ninguna cuenta literal de la guardia se mueve por
eso: los asserts son `isAtLeast` (`guard_surface.spec.ts:1961, 1969`).

**`find` existentes que dejarían de casar** (si la reserva se elige con un parámetro en el sitio):
- `authority.freeze-read-dual` (`guard_mutants.json:8209`, casa `src/freeze.ts:154-155`);
- `authority.freeze-update-dual` (`:8227`, `freeze.ts:265-266`);
- `authority.catalog-version-dual` (`:8245`, `catalog_cache.ts:271`);
- `authority.catalog-load-dual` (`:8263`, `catalog_cache.ts:696`);
- si cambian las llamadas `await this.#assertNotFrozen('<op>')` de relaciones: los 12 `manager.{relate,unrelate,deny,
  removeDeny,purgeObject,purgeSubject}.{freeze,f05,partition}` (`guard_mutants.json:3`, `:35`, …).
  Recomendación de verificabilidad: decidir DENTRO de `#assertNotFrozen` (en relaciones solo lo llaman escrituras,
  `relations/manager.ts:423`) y no en las llamadas. Si la señal va por contexto asíncrono dentro de `authorityClient`,
  **no se mueve ningún `find`**, siempre que las cuatro líneas del ayudante que fijan `helper-no-mode` (`:8191`),
  `helper-queryclient-dual`, `helper-foreign-database-to-global` y `helper-foreign-mode-dual` queden byte a byte (el
  coste es otro: el contexto se hereda a lo que la escritura lance, y C1.3/C2.6 tienen que cazarlo).
- `renew` y `release` (`freeze.ts:341, 379`) no tienen mutante hoy: si van por la reserva (A-4), necesitan uno.

**Sitios y mutantes NUEVOS** (todos con `drivers` coherente, `driversWhy` si es compartido):
| Mutante | Mata | Pierna M | Pierna F |
|---|---|---|---|
| `reserve.config-with-replicas` (derivar de `config` con `replicas`) | FUENTE (`getWriteConfig` + sin `replicas`) | ✓ | ✓ (+ C3.5 en PG/MY) |
| `reserve.pool-replaced` (sin `...pool`) | FUENTE | ✓ | ✓ (+ C3.1 en PG) |
| `reserve.no-write-mode` (`db.connection(<reserva>)` sin `mode`) | regla existente de `authorityViolations` si el sitio entra en `AUTHORITY_SITES` (`guard_surface.spec.ts:5510-5521`) | ✓ | ✓ |
| `reserve.fixed-name` / `reserve.no-revalidate` | C3.2 | truco fichero | ✓ |
| `reserve.authorize-through-reserve` (D-7) | C1.3 | truco fichero | ✓ |
| `reserve.shared-promise` (m1-m3) | C2.1-C2.4 | truco fichero | ✓ |
| `reserve.renew-general` (A-4) | C1.5 | truco fichero | ✓ |
| `reserve.hold-and-ask` | C6.1 | truco fichero | ✓ |
| `reserve.no-deadline` | C1.4 | truco fichero | ✓ |
| `reserve.memory-allowed` (quitar una forma) | C7.1 (puro) | ✓ | ✓ |
| `reserve.on-by-default` | §3 | ✓ | ✓ |
| `reserve.stale-photo` (m5, B-1) | C2.5 | truco fichero | ✓ |

---

## 6. La capacidad nueva y §16 (A-2): los asserts que se moverían, exactos

**Valor de hoy verificado ejecutando** (los tres ficheros verdes, §0).

### 6.1 Capacidad en el puerto de ROLES con una cara en TODOS los niveles (patrón de `experimental`, `59bd56a`)
`tests/contract_harness.spec.ts` (+1 cada uno):
| línea | assert | hoy | pasaría a |
|---|---|---|---|
| 106 | `lengthOf(core, …)` | 42 | 43 |
| 107 | `lengthOf(full, …)` | 55 | 56 |
| 108 | `lengthOf(primitives, …)` | 74 | 75 |
| 140 | `lengthOf(without, …)` | 68 | 69 |
| 186 | `lengthOf(scoped, …)` | 87 | 88 |
| 220 | `lengthOf(withoutDenies, …)` | 82 | 83 |
| 229 | `lengthOf(register({…injectableClock: true}, '2.2'), …)` | 91 | 92 |
| 293 | `lengthOf(coreTrue, …)` | 42 | 43 |
| 296 | `lengthOf(fullTrue, …, '(87 + 5)')` | 92 | 93 (y el mensaje) |
| 336 | `lengthOf(fullWith, …)` | 78 | 79 |

(Si el par solo se registrara desde `'2.1'`, como `snapshotDecisions` en `6d3dace`, se moverían 108, 140, 186, 220, 229,
296 y 336, no 106/107/293.)

`tests/capabilities.spec.ts`: la lista literal `ROLE_KEYS` (`:45-58`, 11 claves) es el valor esperado de `:213`
(`deepEqual(Object.keys(none).sort(), [...ROLE_KEYS].sort())`) y `:214` (bucle `false`). **Inevitable con cualquier
clave normalizada.**

Y UNO de estos dos, según el driver declare la clave o no:
- si `DatabaseAuthorizationDriver` la declara: `tests/openfga_facts.spec.ts:3346` (`deepEqual` de sus capabilities
  contra un literal de 11 claves) se mueve;
- si no la declara: `tests/capabilities.spec.ts:165` (`deepEqual({...caps}, {...driver.capabilities})`) se mueve, porque
  la copia normalizada lleva la clave y el objeto del driver no.

Mínimo para roles: **13 asserts** (10 + 2 + 1), en 3 ficheros. Más el arnés (no assert) `tests/contract.spec.ts:96`
(`CAPABILITIES_TODAY`), que tendría que declarar la clave por motor (en M `false`).

### 6.2 Si además va al puerto de RELACIONES (no lo recomiendo: ver pieza 5)
- `tests/relations_harness.spec.ts:117` `CORE_CASES` 34→35 y `:121` `CAPABILITY_KEYS` 11→12 (mueven `:139-143`,
  `:146-150`, `:155-162`); los títulos de `:145` y `:153` llevan «34 + 23», «11», «34 + 1» en el texto.
- `tests/capabilities.spec.ts:61-75` `RELATION_KEYS` → `:264`, `:273`, `:274`.
- `tests/capabilities.spec.ts:250` (`deepEqual({...fgaCaps}, {...openfga.driver().capabilities})`, estricto): se mueve
  salvo que se toque `src/drivers/openfga_relations_driver.ts:344` — y openfga no se toca hasta 2.6.
- `tests/capabilities.spec.ts:241` si `DatabaseRelationsDriver` no la declara.

### 6.3 Lo que NO se mueve
Guardia de superficie (solo `isAtLeast`), `guard_mutants.json` (se añade; no se reescribe si se sigue §5),
`check:flag-mutants` (E3b no añade banderas de CLI; `flag_mutants.manifest.json` igual), purity (si el ayudante vive en
`src/shared/` o en la raíz de `src/`, `check_purity.mjs` regla 2), `juez_d15_omision.spec.ts` (las listas de claves solo
están en comentarios), `trx_docs.spec.ts` (mientras el README no cambie).
**Pero** si el README se reescribe por D-9/N·k (pendiente de D-8): `tests/trx_docs.spec.ts:217` (`'requires a pool of at
least 2'`, ya en la lista de E0), `:224` (`'the tree is judged against the state before your transaction'`, que D-9
contradice), y `tests/scope_outbox.spec.ts:4060` (`'pool of at least 2'`). No son de E3b, pero hay que decírselo a José
junto con D-8.

### 6.4 ¿Se puede cumplir D15 sin tocar ninguno?
**No.** Toda clave nueva entra en `AUTHORIZATION_DRIVER_CAPABILITY_KEYS` (`src/types.ts:388`) para normalizarse, y eso
mueve `capabilities.spec.ts:213` sí o sí. Las salidas parciales: registrar el par en un nivel nuevo (`'2.5'`) evita las
10 cuentas del harness pero añade un nivel al tipo `ContractLevel` (`src/testing/contract.ts:280`); registrarlo solo si
el harness trae un campo nuevo es un `skip` disfrazado (lo prohíbe H1, `contract_harness.spec.ts:113-115`); un runner
aparte choca con `uncoveredCapabilities` (`contract.ts:5097-5116`). La única forma de no mover nada es **no añadir
clave** (la reserva como opción del manager, juzgada por la suite del paquete), que choca con «Cómo se decide un
cambio» punto 1 y deja a los drivers de terceros sin caso.

### 6.5 Qué pasó en las dos últimas capacidades (`git log`)
- `59bd56a` (`experimental`, roles y relaciones): las 10 cuentas de `contract_harness` +1 (41→42, 54→55, 72→73, 66→67,
  85→86, 80→81, 89→90, 41→42, 90→91, 76→77); `relations_harness` `CORE_CASES` 33→34 y `CAPABILITY_KEYS` 10→11; las dos
  listas de `capabilities.spec` [E `git show`].
- `6d3dace` (`snapshotDecisions`, roles, desde 2.1): 7 cuentas +1 (73→74, 67→68, 86→87, 81→82, 90→91, 91→92, 77→78),
  `needIt` 7→8 y la fórmula `+1`→`+2` (`:128`, `:139`), `ROLE_KEYS` +1, el literal de `openfga_facts.spec.ts` +1 clave, y
  `capabilities.spec.ts:165-175` reescrito para tolerar que openfga no declare la clave [E `git show`].
Precedente claro: cada capacidad D15 ha movido entre 13 y 20 asserts, siempre en lotes con firma.

---

## 7. Puertas de la implementación y medida de caudal

**Puertas (todas verdes, en este orden):** `npm run typecheck`; `npm test` (M); `npm run test:sqlite-file`;
`npm run test:pg`; `npm run test:mysql` (partida: 2371 / 2395 / 2518 / 2543 + omitidos 24/24/5/5, `00-partida.md`;
P13 y F-05/R-17/B3/R-15 de MySQL son intermitentes: repetir una vez antes de declarar diferencia, B-7);
`npm run check:guard-mutants` y `--db sqlite-file` (0 vivos, propiedad nueva con mutantes muertos en las dos piernas);
`npm run check:flag-mutants` (sin cambios esperados); `npm run check:purity`; `npm run build`; la guardia de superficie
dentro de `npm test`; el `git diff 3564e4c` de `CALLER_TRX_READS` vacío; la lista de §6 aprobada por José o vacía.
`cutover-runbook`: queda para José (OpenFGA real).

**Caudal con reserva 2, 4 y 8** (no existe script; `scripts/bench_authorize.mjs` solo mide `authorize` en `:memory:`):
- Cómo: un spec temporal como el de la fase 2 (`tests/zz_e3b_caudal.spec.ts`, borrado antes del commit, copia en notas),
  PG y MySQL, pool general P = 5 (el del harness), r ∈ {2, 4, 8}, N ∈ {5, 10, 20} escrituras `grant {transaction}`
  simultáneas (árbol en memoria, catálogo `'always'` caliente) y lo mismo con `relate`; 5 repeticiones; registrar
  p50/p95/máx, escrituras/s, errores, y conexiones abiertas de la reserva al final. En F, la forma en serie (sin caudal
  concurrente: no se compara).
- Umbrales propuestos: (U1) 0 errores en PG/MY para todo r ≥ 1 y todo N (corrección); (U2) p95 con N = 20 < 1 s en
  local; (U3) D-4 propuesto = el menor r cuyo p95(N=20) ≤ 1,2 × p95(r=8); (U4) `authorize` con la opción encendida no
  empeora > 5 % frente a apagada (200 llamadas, mismo spec). Límite declarado: en local la ida y vuelta es ~1 ms; con red
  real la cola por r pesa más, y aquí no hay forma de inyectar latencia (sin toxiproxy): queda como riesgo.

---

## 8. Postura en las cuatro preguntas que cambian el alcance

- **A-2 (capacidad y §16):** si hay capacidad, que José firme la lista CERRADA de §6.1 (13 asserts, roles solo) y nada
  más; que NO vaya al puerto de relaciones (no observaría nada: la barrera la lee el manager) y que su cara `false` tenga
  caso (C5.2). Si José no quiere mover asserts, la alternativa verificable es sin clave: la reserva como opción del
  manager, con C1-C8 en la suite del paquete; se pierde el juicio de drivers de terceros, y eso se declara.
- **M-1 (relevo de la outbox en la reserva):** sí. Es el único sitio donde D-13 tiene un observable (C4.1), y ese caso
  sale rojo hoy [L] en PG/MySQL. Si es no, D-13 queda sin test en E3b y hay que decirlo.
- **M-4 segunda parte (plazo total también en el catálogo de `authorize`):** no en E3b. Cambia lo que ve un consumidor
  con la opción apagada (503 a 5 s en vez de esperar hasta 60 s) y rompe la verificación de «apagada = hoy» (§3 punto 4).
  Es un arreglo bueno y medido (`robo60s.*.log`, 60 s en los tres motores): que vaya en su propio parche con su caso rojo.
- **B2 de E3a (caso de contrato del parámetro `authority`):** fuera de E3b. Solo si José aprueba A-2, conviene meterlo en
  la MISMA ronda de cuentas (las mismas líneas de `contract_harness.spec.ts` suben una vez y no dos); si no, en otra
  entrega.

---

## 9. Tabla final · invariante → test → motores → rojo hoy / mutante → fichero

| Invariante | Test | Motores | Rojo hoy / mutante | Fichero (armazón) |
|---|---|---|---|---|
| Barrera por la reserva | C1.1 relate/attached, pool agotado | F(serie)/PG/MY | Rojo hoy [E-f2 PG/MY; L F] | `relations_database.spec.ts`, `pool_concurrency.spec.ts` |
| Versión/carga del catálogo por la reserva | C1.2 grant `'always'` caliente / frío, revoke, deny | F/PG/MY | Rojo hoy por barrera; tras ella, mutante «versión/`#load` por el general» | `database_transaction.spec.ts` |
| D-7: authorize/list*/delegación/escrituras nunca por la reserva | C1.3 | M(estático)/F/PG/MY | Mutante `authorize-through-reserve` | `catalog_cache.spec.ts` + evento `query` |
| Plazo total en la reserva | C1.4 | F/PG/MY | Mutante `no-deadline` | `freeze.spec.ts:925-949` |
| El freeze no caduca con el pool agotado (A-4) | C1.5 | F/PG/MY | Mutante `renew-general` | `freeze.spec.ts` (grupo lease) |
| Escritura no se suma a promesa ajena (3 entradas × 2 estados) | C2.1-C2.4 | F/PG/MY | Rojo hoy por barrera; tras ella, m1-m4 | `catalog_cache.spec.ts:676-695` |
| Sin foto vieja por cargas dobles (B-1) | C2.5 | F/PG/MY | Mutante m5 | `catalog_cache.spec.ts` + robo de la fase 2 |
| authorize no espera a la reserva | C2.6 | F/PG/MY | Mutante «authorize se suma» | `catalog_cache.spec.ts` |
| Freeze manda con la reserva encendida | test 2 (+C7.3) | F/PG/MY (C7.3 MY) | Mutante «barrera = `options.transaction`» / «salta la barrera» / «trx en la reserva» | `freeze.spec.ts:951-1060` |
| `afterCreate` conservado | C3.1 | PG (+MY `USE`) | Mutante `pool-replaced` | `replicas_authority.spec.ts` (montaje) |
| Reserva = origen vigente | C3.2 `patch`, C3.3 `release`+`add` | F/PG/MY | Mutante `fixed-name` / `no-revalidate` | `helpers/app.ts` `openScratchDatabase` |
| Nombre sin colisión entre `Database` | C3.4 | F/PG/MY | Mutante `fixed-name` (si M-1) | `replicas_authority.spec.ts:649-683` |
| Nunca una réplica | C3.5 | PG/MY | Mutante `config-with-replicas` | `replicas_authority.spec.ts:57-91` |
| Nombre sin secretos, config sin mutar | C3.6 | todos | Mutante «hash de la config entera» / «mutar el objeto» | unitario |
| Relevo con conexión propia no se espera a sí mismo (D-13) | C4.1 | PG/MY | Rojo hoy [L] (si M-1) | `scope_outbox.spec.ts` |
| Cara `true` del juez | C5.1 | F/PG/MY | Mutante «driver ignora la señal» | `src/testing/contract.ts` |
| Cara `false` del juez + aviso una vez | C5.2 | todos | Mutante «sin aviso» | `src/testing/contract.ts`, `capabilities.spec.ts` |
| openfga intacto con la opción | C5.3 | todos | Mutante «openfga por la reserva» | `helpers/fga_memory_client.ts` |
| No retiene y pide | C6.1 (batería completa, hook, `requireWithin`) | F/PG/MY | Rojo hoy por barrera; tras ella, `hold-and-ask` | `database_transaction.spec.ts`, `relations_database.spec.ts` |
| No se expone cliente | C6.2 | todos | Mutante «export del cliente» | estático |
| `:memory:` ⇒ 500 (lista cerrada, con negativos) | C7.1 + C7.2 | todos / M | Mutante `memory-allowed` | unitario + `database_transaction.spec.ts:458-480` |
| `beginGlobalTransaction` documentado | C7.4 | F/PG/MY | Caracterización | nuevo |
| `min: 0` y cierre limpio | C8.1, C8.2 | F/PG/MY | Mutante «sin registrar en `db.manager`» | `harness_cleanup.spec.ts:135-185` |
| Apagada = hoy | §3 (foto previa + conexiones + un knex) | todos | Verde hoy por construcción; mutantes `on-by-default`, «derivar al arrancar» | nuevo, sobre `medidas/conns.*.log` |
| `CALLER_TRX_READS` no crece | `GS · P · database.trx.reads` | todos | Ya existe [E verde] | `guard_surface.spec.ts:5306, 5430-5450` |
| Caudal r = 2/4/8 | spec temporal | PG/MY | Medida (U1-U4) | nuevo, en notas |

---

## 10. Hallazgos por gravedad

**Recuento: CRÍTICO 0 · ALTO 4 · MEDIO 10 · BAJO 9.**

### ALTO
- **T-A1 · La capacidad D15 mueve asserts y §16 no lo permite; no hay forma de cumplir D15 sin mover ninguno** (§6:
  mínimo 13 en roles; 20+ con relaciones; `capabilities.spec.ts:213` es inevitable) [E].
- **T-A2 · Falta el inverso de D-7** (C1.3): con todo lo de §7 en verde, el error más probable (la reserva dentro de
  `authorityClient`, M-2) deja `authorize` haciendo cola en la reserva sin que ningún test lo vea [L].
- **T-A3 · El test 1 no es construible en sqlite-file tal como está** («sin 5xx» con escritores concurrentes es imposible,
  [E-f2 §1.3]); hay que reformularlo (serie con `BEGIN` sin lectura, o lectoras + una escritora) [L].
- **T-A4 · El corredor de mutantes no puede matar mutantes de E3b en la pierna `:memory:`** si sus casos se saltan allí
  (`check_guard_mutants.mjs`: un caso no ejecutado ⇒ exit 1); hace falta mitad de FUENTE y/o el truco del primario
  sqlite-fichero durante el caso [L].

### MEDIO
- T-M1 · «Apagada = hoy» exige una foto tomada ANTES de cambiar `src/`; sin ella el test 4 compara el código consigo mismo.
- T-M2 · El test 6 sale rojo hoy por la barrera, no por el catálogo: hasta implementar la barrera no prueba la condición
  2; faltan las tres entradas × dos estados (C2.1-C2.4).
- T-M3 · `catalog_cache.spec.ts:693` se mueve si la promesa por cliente se aplica sin condición.
- T-M4 · La cara `false` de la capacidad no observa nada (C5.2).
- T-M5 · Test 3b («dos apps») no construible (M-5); «segundo boot» tampoco en un proceso.
- T-M6 · Test 5 deja fuera `hooks.onWrite` (`#resolvedRoles`) y `requireWithin`: con el hook, la llamada puede no volver
  hasta 60 s después de escribir.
- T-M7 · Falta el caso de la renovación del freeze (A-4, C1.5) y el de plazo por lectura de la reserva (C1.4).
- T-M8 · Falta el cierre limpio (C8.2); en PG el `DROP … WITH (FORCE)` del harness oculta la fuga.
- T-M9 · Si la señal va por parámetro en los sitios, dejan de casar 4 `find` de E3a (y 12 de relaciones si se tocan las
  llamadas); hay que decidirlo en el plan (§5).
- T-M10 · El árbol «por `db`, rojo» del test 1 dura 60 s sin un `acquireConnectionTimeout` corto en una conexión dedicada.

### BAJO
- T-B1 · C2.5 (B-1) es construible pero caro (robo síncrono de tarn + conexión auxiliar).
- T-B2 · `:memory:` por `url` (libsql) y el lado negativo de la lista; bordes `':MEMORY:'`, `cache=shared`, `connection`
  función.
- T-B3 · El texto del 503 del catálogo dice «5000 ms» cuando esperó 3 o 60 s [E-f2]: con el `withDeadline` de la reserva,
  fijar la letra.
- T-B4 · `beginGlobalTransaction`: falta el caso de caracterización (C7.4).
- T-B5 · MySQL: falta la variante «reserva caliente» (C7.3).
- T-B6 · README por D-9/N·k movería `trx_docs.spec.ts:217`, `:224` y `scope_outbox.spec.ts:4060` (pendiente de D-8).
- T-B7 · Validación de la opción (0, negativo, no entero) y «avisa una vez» sin definir.
- T-B8 · El modelo de `api-loco-base` no sirve aquí (B-6).
- T-B9 · Caudal: sin latencia de red inyectable, la medida local subestima la cola por r.

---

## 11. Veredicto de verificabilidad

**Verificable con cambios.** Las ocho piezas se pueden observar con la infraestructura que ya existe (fase 2 dejó la
retención de conexiones, el robo síncrono y el árbol por `AsyncLocalStorage`; `replicas_authority`, `openScratchDatabase`
y `harness_cleanup` cubren derivación, réplicas y cierre). Para cerrarlo hacen falta: el inverso de D-7, la foto previa
de «apagada = hoy», la ráfaga partida por guarda y reformulada en sqlite-file, la batería completa de «no retiene y
pide», los casos de A-4 y de plazo, una propiedad nueva de la guardia que mate en las dos piernas del corredor, y que
José decida A-2 con la lista de §6 delante. Sin la respuesta a M-1, D-13 no tiene nada que verificar en E3b.
