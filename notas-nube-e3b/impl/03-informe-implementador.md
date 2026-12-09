# impl/03 · Informe del implementador de E3b (reserva de conexiones para la autoridad de las escrituras)

- Papel: implementador. **Modelo: opus** (Claude Opus 5.5, `claude-opus-5-5`).
- Repo `/home/user/adonis-authz`, rama `nube/e3b-impl` (partida `6c46597`; `src/` = `3564e4c`, 2.5.2).
- Fecha: 2026-12-08. Entorno: Node 24.22.3, PG 18 (`pg18`) y MySQL 8.4 (`mysql84`) en Docker, sin OpenFGA.
- Marcas: **[E]** ejecutado en esta sesión; **[L]** leído.
- Informe vivo: se actualiza tras cada commit.

## Cifras de las cuatro suites

Columnas: pasan / regression (`.fails()` que fallan, como deben) / omitidos. Partida (`00-partida.md`, [E] del
coordinador en `3564e4c`): `:memory:` 2371 / 0 / 24 · sqlite-file 2395 / 0 / 24 · PG 2518 / 0 / 5 · MySQL 2543 / 0 / 5.

| Commit | `:memory:` | sqlite-file | PG | MySQL |
|---|---|---|---|---|
| partida | 2371 / 0 / 24 | 2395 / 0 / 24 | 2518 / 0 / 5 | 2543 / 0 / 5 |
| C1 | 2375 / 0 / 36 | 2400 / 6 / 29 | 2523 / 8 / 8 | 2548 / 8 / 8 |
| C2 | 2387 / 0 / 36 | 2412 / 6 / 29 | 2535 / 8 / 8 ¹ | 2560 / 8 / 8 ² |
| C3 | 2389 / 0 / 50 | 2429 / 1 / 33 | 2557 / 2 / 8 | 2580 / 2 / 10 |
| C4 | 2390 / 0 / 62 | 2441 / 1 / 34 | 2569 / 2 / 8 ³ | 2592 / 2 / 10 ³ |
| C5 | 2396 / 0 / 67 | 2452 / 0 / 35 | 2584 / 0 / 8 | 2606 / 0 / 10 ⁴ |
| C6 | 2396 / 0 / 67 | 2452 / 0 / 35 | no ejecutada ⁵ | no ejecutada ⁵ |

¹ Primera pasada: 2534 + 1 rojo, P13 (`7.4 · P13 … N=150`, plazo del test); repetida una vez: verde.
² Primera y segunda pasada: 2559 + 1 rojo, P13 por plazo; tercera: verde. Comprobado [E] que P13 solo, en frío, vence
el plazo de 2 s igual en el árbol de C1 (worktree temporal, ya quitado) que en el de C2: depende de la velocidad de la
máquina, no de C2 (el camino de `relate`/`list*` no toca el módulo nuevo). La regla decía «repite una vez»; se repitió
una segunda vez en MySQL. Declarado.
³ C4: PG y MySQL, dos pasadas cada uno (la primera y la repetición), y en las dos el ÚNICO rojo es P13 por plazo
(2569 + 1 y 2592 + 1). Comprobado [E]: P13 solo, en un worktree temporal del commit de C3 (`426d6b7`, ya quitado), vence
igual el plazo en PG; y en el árbol de C4, con `--timeout=30000`, P13 pasa en PG y en MySQL (3/3). Es el plazo del test en
esta máquina, no C4: el camino de relaciones no toca `CatalogCache` ni `#resolvedRoles`. No se repitió una tercera vez.
**PROVISIONAL**: se confirma C4 con P13 rojo en PG/MySQL; el coordinador decide si eso vale como verde.
⁴ C5, MySQL: dos pasadas, y en las dos el ÚNICO rojo es P13 por plazo (`Error: Test timeout`; 2606 + 1). PG pasó entero
a la primera (P13 incluido). Misma lectura que ³. **PROVISIONAL** igual que en C4.
⁵ C6: PG y MySQL no se pudieron ejecutar: `ECONNREFUSED 127.0.0.1:5432` y `:3306` al arrancar la suite, y el daemon de Docker
no responde. No se tocó ningún contenedor. C6 no cambia código (`git diff --stat 01f2647 -- src index.ts providers services
commands tests scripts bin` vacío), así que las cifras de C5 en esos motores son las del mismo código.

## C1 · foto previa, clave sin efecto, tests en rojo

Ficheros: `tests/write_authority_off.spec.ts` + `tests/fixtures/write_authority_off/{sqlite,sqlite-file,pg,mysql}.json`
(CA-17), `src/define_config.ts` (clave `writeAuthorityPool`, su tipo y su validación; sin efecto),
`tests/helpers/sql_scope_tree.ts` (`alsScopeResolver`, la receta D-9; `sqlScopeTree` intacto),
`tests/helpers/write_authority.ts` (montajes de §4.1), `tests/write_authority_pool.spec.ts` (CA-18, la forma),
`tests/write_authority_burst.spec.ts` (CA-1(a,b), CA-1s, CA-2, CA-2s, CA-3, CA-3s, CA-4, CA-5, CA-6, CA-14 ×2).

- **Foto previa [E]:** sacada con `src/` en 2.5.2 (`git diff --stat 3564e4c -- src` vacío, en
  `impl/C1-foto.log`), escrita y comparada en los cuatro motores (26 operaciones por motor: 11 escrituras × 2 variantes
  + `freeze`/`freezeStatus`/`unfreeze` + `authorize`). Desviación declarada: `fuera` sin el `#k` de la conexión (con
  `pool.min = 2` la conexión que da tarn no es determinista); lo que se fija es «un solo knex» y la lista de
  conexiones añadidas/quitadas (vacía).
- **Validación de la forma (CA-18) [E]:** se escribió en C1 completa (forma, `max` 1-32, `acquireTimeoutMs` bajo
  `min(freezeTimeoutMs, 5000)`), porque no depende del módulo nuevo; el defecto (80 %) y la parte del catálogo quedan
  para C2 y C5. Orden: el código de `define_config.ts` se escribió ANTES que el test; para ver el rojo se sustituyó
  `src/define_config.ts` por el de `HEAD` (copia en el scratchpad, sin `git checkout`), se corrió el spec (3/3 rojos,
  `impl/C1-rojo.sqlite.log`) y se devolvió el fichero. Declarado.
- **Rojos vistos [E]** (`E3B_SHOW_RED=1` quita los `.fails()`; logs `impl/C1-rojo.burst.{pg,mysql,sqlite-file}.log`):
  - PG y MySQL: CA-1(a), CA-1(b), CA-2, CA-3, CA-4, CA-6, CA-14 roles, CA-14 resto (8 rojos), todos con
    `E_AUTHZ_BACKEND_TIMEOUT` a ~1000 ms (la barrera) salvo CA-6 (0 UPDATE por la reserva: no existe). CA-5 verde.
  - sqlite-file: CA-1s, CA-2s, CA-3s, CA-6, CA-14 ×2 (6 rojos). CA-5 verde.
  - CA-5 es «verde siempre, rojo solo con mutante» (plan): no se vio rojo.
- Hallazgo de montaje: `db.transaction(options)` de Lucid pierde las opciones (las pasa como callback); CA-5 pide el
  nivel con `db.connection().transaction(undefined, options)`.
- Saltos nuevos: `:memory:` 12 (todo `write_authority_burst`: pool 1, la opción da 500); sqlite-file 5 (los de
  `Promise.all` y CA-4: solo PG/MySQL); PG y MySQL 3 (las variantes en serie de sqlite-file).
- Mutantes: ninguno (C1 no trae código que guardar).

## C2 · derivación e identidad (`0c30df6`)

Ficheros: `src/shared/write_authority_pool.ts` (nuevo, no exportado), `providers/authz_provider.ts` (dos líneas de
derivación; las líneas 55 y 100, `find` de mutantes, intactas), `tests/fixtures/guard_manifest.ts` (propiedad
`authority.write-lane`), `tests/guard_surface.spec.ts` (su caso, al final del fichero; `AUTHORITY_SITES` sin fila,
ALTO-1), `tests/fixtures/guard_mutants.json` (13 mutantes), `tests/helpers/write_authority.ts` (`withFilePrimary`,
`capturingWarnings`), `tests/write_authority_pool.spec.ts` (11 casos nuevos).

- **Módulo:** `WriteAuthorityPool` (valida con la misma función que `defineConfig`; defecto de `acquireTimeoutMs`
  `floor(0,8 × min(freezeTimeoutMs ?? 5000, 5000))`, calculado y nunca escrito en la opción), `writeAuthorityPoolFrom`,
  `writeLaneConnection` (nombre; registro `WeakMap<ConnectionManager, {contador, Map<origen, entrada>}>`; el contador
  NO se reutiliza, porque la reserva vieja se suelta sin esperar y reusar su nombre la borraría), `deriveWriteAuthorityConfig`
  (`getWriteConfig` de Lucid más el pool de la reserva; lista blanca de `:memory:`), `deriveWriteAuthorityOnResolve`.
- **CA verdes en C2 [E]:** CA-10 por nombre ((a, b) como `patch` y `release` + `add` sobre una primaria de fichero; (c);
  (e); (f) con un aviso), CA-11 por nombre (origen soltado y reserva soltada: 500), CA-13(c, d) y (b) puro, CA-15(a) y
  (b) (en `:memory:` el contenedor da 500; en los otros motores registra una reserva sin conectar), defecto de CA-18.
  Siguen con `.fails()` (C3): las ráfagas. CA-10/11 con escrituras, CA-13(a, b) y CA-19 se escriben en C3.
- **Rojo visto [E]:** con un módulo stub (exportaba las firmas y lanzaba «sin implementar») los 11 casos nuevos salen
  rojos en `:memory:` y sqlite-file (`impl/C2-rojo.{sqlite,sqlite-file}.log`); después, el módulo real.
- **Mutantes (13, todos `properties: ['authority.write-lane']`, `drivers: [database, openfga]` con `driversWhy`)
  [E]:** `check:guard-mutants --only …` 13/13 muertos en `:memory:` y 13/13 en sqlite-file; además, aplicados uno a uno
  con el motivo del rojo leído (cada uno muere en el assert que le toca, no por un fallo de carga):

  | Mutante | Tipo | Muere en |
  |---|---|---|
  | `reserve.fixed-name` | 2 | identidad: un `~0` ajeno ya registrado |
  | `reserve.no-revalidate` | 2 | identidad: `patch()` no re-deriva |
  | `reserve.origin-captured` | 2 | identidad: otro `primaryConnectionName` |
  | `reserve.fallback-general` | 2 | origen soltado: no lanza |
  | `reserve.on-by-default` | 2 | apagada: hay carril |
  | `reserve.derive-at-boot-when-off` | 2 | apagada: deriva al resolver (en `:memory:`, 500) |
  | `reserve.memory-blacklist` | 2 | lista blanca pura (`:MEMORY:`) |
  | `reserve.drops-afterCreate` | 2 | derivación pura (`afterCreate` ===) |
  | `reserve.keeps-replicas` | 1 | fuente (y puro) |
  | `reserve.min-inherited` | 2 → cae primero en fuente | fuente (`min: 0`) y puro |
  | `reserve.no-acquire-timeout` | 2 → cae primero en fuente | fuente y puro |
  | `reserve.acquire-le-min` | 2 (ALTO-3) | validación pura (5000 con el defecto) |
  | `authority.write-lane-keeps-replicas` | 1 | fuente (y puro) |

- `authority.write-lane-no-mode` pasa a C3: su sitio (un cliente del carril en el freeze) nace en C3. La regla de fuente
  que lo mata («todo `writeLaneConnection(` fuera del módulo es `authorityClient(db, writeLaneConnection(`») ya está y
  tiene su meta-caso.
- **Desviación:** C1 se confirmó con `npm run typecheck` en rojo (3 errores de tipo en
  `tests/write_authority_burst.spec.ts:258`, la trx de CA-5 sin tipo); visto y arreglado en C2 (`const trx: any`). El
  informe de C1 no lo dijo.
- typecheck limpio [E]. Ningún assert existente cambiado.

## C3 · la barrera del freeze y su lease por la reserva (`7914c14`)

Ficheros: `src/freeze.ts` (`FreezeSqlOptions.lane`; los cuatro sitios —`readFreezeRow`, `acquireFreezeOutcome`,
`renewFreeze`, `releaseFreeze`/barrera— con `authorityClient(db, writeLaneConnection(options.lane))`), `src/manager.ts`
y `src/relations/manager.ts` (`#lane` desde la opción en el constructor; `lane: this.#lane` en cada llamada del freeze),
`providers/authz_provider.ts` (el `RelationsManager` recibe `writeAuthorityPool`), `tests/write_authority_pool.spec.ts`
(grupo C3), `tests/write_authority_burst.spec.ts`, `tests/helpers/write_authority.ts` (`withOwnPrimary`,
`suitePrimaryConfig`, `frozenScratch`; `withFilePrimary` pasa a apoyarse en `withOwnPrimary`),
`tests/helpers/write_authority_child.ts` (nuevo, CA-19(b)), `tests/guard_surface.spec.ts` (reglas de C3),
`tests/fixtures/guard_manifest.ts` y `tests/fixtures/guard_mutants.json`.

- **CA verdes en C3 [E]:** CA-7(a) (opciones con un `lane` colado: no cambian el carril) y (b, c) (estático/tipo), CA-10(a)
  (PG, esquema `e3b_otro` con `patch`), (b) (`release` + `add` hacia un scratch congelado), (c) (cambio de primaria),
  (d) (titular del lease con el origen parcheado), (e); CA-11 con escrituras (origen soltado: 500, cero sentencias);
  CA-12 (conexión X y outbox en una trx de X); CA-13(a) (PG, `afterCreate` en el esquema `e3b_ac`) y (b) (replicas);
  CA-19(a) y (b) (proceso hijo que arranca la app con la opción); CA-20(a) (reserva robada entera: 503 con
  `(freeze.read)` en el mensaje, entre 750 y 1200 ms, adquisiciones pendientes de vuelta a 0); CA-22 barrera (driver
  `openfga` con el cliente en memoria del repo, sin red); CA-23(a) (`beginGlobalTransaction`).
  Se quitó `.fails()` de CA-1(a), CA-1s, CA-2, CA-2s, CA-3, CA-3s, CA-4, CA-6 y CA-14 resto. Siguen con `.fails()` (C5):
  CA-1(b) y CA-14 roles (de ahí las 2 / 1 regression de la tabla).
- **Rojo visto [E]:** con los tests escritos y `src/` de C2 + la edición de `freeze.ts` (ver desviación), PG 19 rojos,
  MySQL 18, sqlite-file 14 (`impl/C3-rojo.{pg,mysql,sqlite-file}.log`), todos por el motivo buscado; CA-11 daba 503
  `E_AUTHZ_BACKEND_UNAVAILABLE` antes del arreglo y 500 `E_AUTHZ_CONFIG` después. No visto rojo: CA-7(b, c) (estáticos:
  ni `index.ts` ni los exports sacan el módulo desde C2, y el tipo público de la opción es el de C1; verdes al escribirse).
- **`find` reescritos (2 de 3):** `authority.freeze-read-dual` y `authority.freeze-update-dual` →
  `…authorityClient(db, writeLaneConnection(options.lane))\n`. El tercero (`authority.catalog-load-dual`) va en C4.
- **Mutantes nuevos (7) [E]:** `check:guard-mutants --only` (los 7 + los 2 reescritos) 9/9 muertos en `:memory:` y 9/9 en
  sqlite-file. Aplicados uno a uno con el motivo leído [E] (todos en el caso `authority.write-lane`):

  | Mutante | Tipo | Muere en (violación que imprime el caso) |
  |---|---|---|
  | `reserve.renew-general` | 1 | `src/manager.ts`: `renewFreeze(` sin `lane: this.#lane` |
  | `reserve.barrier-through-trx` | 1 | `readFreezeRow` toca una transacción |
  | `reserve.trx-on-lane` | 1 | `readFreezeRow` toca una transacción |
  | `lane.from-options` | 1 | `assertNotFrozenRow(` sin `lane: this.#lane` |
  | `authority.freeze-renew-dual` | 1 | `renewFreeze`: su cliente no es `authorityClient(db, writeLaneConnection(options.lane))` |
  | `authority.freeze-release-dual` | 1 | `releaseFreeze`: ídem |
  | `authority.write-lane-no-mode` | 1 | `acquireFreezeOutcome`: ídem |

  Los dos reescritos mueren en `authority.write-connection`, como antes. Los de tipo 3
  (`reserve.barrier-general`, `reserve.relations-barrier-general`) se aplican a mano en C6.
- **Desviaciones declaradas:**
  - Orden: la edición de `src/freeze.ts` (añadir `lane` y usar `writeLaneConnection(options.lane)`) se hizo ANTES de sacar
    los logs del rojo. Sin `lane` pasado (los managers aún no lo pasaban) `writeLaneConnection(undefined)` devuelve la
    primaria: comportamiento idéntico, y los rojos salieron igual. El resto (`manager.ts`, `relations/manager.ts`,
    provider) se escribió después del rojo.
  - **CA-4 afinado** (test mío de C1, no un assert firmado): con N = 4 en PG los rollbacks liberan conexiones y algún
    `ok` puede llegar; ahora pide al menos un fallo, que todo fallo sea `E_AUTHZ_RESOLVER_FAILED` y que todo `ok` termine
    después del primer fallo. **PROVISIONAL** (interpretación del criterio de CA-4).
- Suites [E]: las cuatro verdes en la primera pasada (sin P13). typecheck limpio [E]. Ningún assert existente cambiado.

## C4 · el catálogo por carril (`18b9994`)

Ficheros: `src/catalog/catalog_cache.ts` (Symbols `WRITE_VIEW`/`WRITE_FRESH_VIEW`, `#writeLoading`/`#writeChecking`, la
versión y la carga del carril por `authorityClient(db, writeLaneConnection(lane))` con `withDeadline` por sentencia,
instalación monótona; la línea `:271` de `readAuthzCatalogVersion` intacta), `src/manager.ts` (`#resolvedRoles` por
`[WRITE_VIEW](this.#lane)` cuando hay carril), `tests/write_authority_catalog.spec.ts` (nuevo), `tests/write_authority_burst.spec.ts`
(CA-16(a, b), CA-20(b, c)), `tests/write_authority_pool.spec.ts` (CA-11 `[WRITE_VIEW]`, caso aparte: el de C3 no se toca),
`tests/helpers/write_authority.ts` (`gatePool`, `within`, `track`), guardia (`tests/guard_surface.spec.ts`, manifiesto y
mutantes).

- **Apagada = hoy [L+E]:** sin carril, `view()`, `freshView()`, `#reload`, `#sql` y `#readVersion` hacen lo de antes;
  `writeLaneConnection(undefined)` es `undefined`, así que `authorityClient(db, undefined)` es el `authorityClient(db)` de
  antes. La instalación monótona solo actúa con dos cargas a la vez, que sin carril no existen (un solo `#loading`).
  `tests/catalog_cache.spec.ts` y la foto CA-17 siguen verdes sin tocarlos (CA-9(c)).
- **CA verdes en C4 [E]:** CA-8 a nivel caché (C2.1, C2.2, C2.4 y la celda de control), CA-9(a) y (b), CA-11
  `[WRITE_VIEW]`/`[WRITE_FRESH_VIEW]`, CA-16(a) y (b), CA-20(b) y (c), y un caso «el carril lee por la reserva de la
  primaria actual». CA-8 por el driver (C2.3, `deny`/`findPermission`) va en C5. CA-14 roles y CA-1(b) siguen con
  `.fails()` (C5: el catálogo del driver).
- **Rojo visto [E]** con un stub (los Symbols existían y sus métodos lanzaban «sin implementar»): PG 13 rojos, MySQL 13,
  sqlite-file 12 (`impl/C4-rojo.{pg,mysql,sqlite-file}.log`). CA-16(a, b) salen rojos por el montaje (el stub nunca pide
  conexión), no por el invariante: su rojo de verdad es con mutante (abajo).
- **Montajes:** CA-8 usa el robo del plan; CA-9(a) y CA-16 usan una COMPUERTA en el `acquire` de tarn (`gatePool`: las
  adquisiciones a partir de la n-ésima esperan antes de pedir conexión), para dejar una carga EN VUELO justo después de leer
  la versión sin depender de tiempos. CA-16(a) cubre `authorize`, `authorizeMany`, `hasRole`, `listScopes`, `listRoles`,
  `listSubjects`, `listDenies`, `effectivePermissions` y una vista de `forRequest`; **no** la delegación (desviación:
  necesita un montaje de tokens que no aporta a D-7; las lecturas de la delegación pasan por los mismos `view()`).
- **Desviación (CA-9(b), O-6 en frío) PROVISIONAL:** «los mismos asserts» del O-6 en frío (`catalogReads == 3`) no pueden
  valer con carriles: §2.9.3 dice que `[WRITE_FRESH_VIEW]` nunca espera la carga general, así que en frío hace la suya por la
  reserva (3 lecturas en la primaria + 3 en la reserva; versiones: 2, como en O-6). El caso afirma eso, contando por knex.
- **`find` reescrito (3 de 3):** `authority.catalog-load-dual` → `    const authority = authorityClient(db, writeLaneConnection(lane))\n`
  (el `replace` sigue siendo `    const authority = db\n`). Muere en `authority.write-connection` [E].
- **Mutantes nuevos (8) [E]:** `check:guard-mutants --only` (los 8 + el reescrito) 9/9 muertos en `:memory:` y 9/9 en
  sqlite-file; aplicados uno a uno con el motivo leído [E]:

  | Mutante | Tipo | Muere en (guardia, pata `:memory:` con primaria de fichero) | Además, en los motores [E] |
  |---|---|---|---|
  | `catalog.write-joins-checking` (m1) | 2 | `[WRITE_VIEW]` con `#checking` en vuelo: colgada | — |
  | `catalog.write-joins-loading` (m2) | 2 | `[WRITE_VIEW]` con `#loading` en vuelo: colgada | — |
  | `catalog.freshview-awaits-general` (m3) | 2 | `[WRITE_FRESH_VIEW]` con `#loading` en vuelo: colgada | — |
  | `catalog.version-general` (m4) | 1 | fuente: `#readLaneVersion` sin `authorityClient(db, writeLaneConnection(lane))` | — |
  | `catalog.install-older` (m5) | 2 | «instalación no monótona: la carga lenta pisó la v2» | CA-9(a) en PG |
  | `reserve.no-deadline` | 1 | fuente: `#laneDeadline` sin `withDeadline` | CA-20(c) en PG: 1517 ms > 1200 |
  | `reserve.authorize-through-reserve` | 2 | «una pregunta se sumó a la carga de la reserva» | CA-16(b) en PG |
  | `reserve.hold-and-ask` | 1 | fuente: `#load` con transacción y sin el cliente del carril | (CA-14 roles, C5) |

  `reserve.authorize-through-reserve` se escribió como «una pregunta sin carril se suma a la carga en vuelo de la reserva»
  (en `#reload`), que es lo que prohíbe C2.6; la letra del plan («`view()` sin carril usa el `lane` si lo hay») no se puede
  expresar, porque el memo no guarda ningún carril.
- **Reglas de fuente nuevas de `authority.write-lane`:** la versión del carril y la carga piden su cliente con
  `authorityClient(db, writeLaneConnection(lane))`; `#sql` y `#readLaneVersion` pasan por `#laneDeadline`, que envuelve en
  `withDeadline` al `timeoutMs` del memo; ningún miembro del carril toca `transaction`; `view()`/`freshView()` no miran el
  carril de escritura; `#resolvedRoles` lee por `[WRITE_VIEW](this.#lane)` (esta última sin mutante propio: su diente de
  comportamiento es CA-14 roles, en C5). Dos meta-casos nuevos (un carril sin plazo; `view()` que mira el carril).
- typecheck limpio [E]. Ningún assert existente cambiado.

## C5 · el driver `database` y la capacidad (`01f2647`)

Ficheros: `src/types.ts` (clave D15 opcional `writeAuthorityPool`, en `AUTHORIZATION_DRIVER_CAPABILITY_KEYS`, normalizada a
`false`; método opcional `withWriteAuthorityPool?(lane)`), `src/drivers/database_driver.ts` (capacidad `true` salvo con un
`catalog` inyectado sin `[WRITE_VIEW]`; `withWriteAuthorityPool` como vista por prototipo, como `withClock`; `grant`,
`revoke` (vía `writeCatalog`), `deny` y `removeDeny` (vía `findPermission(slug, lane)`) leen el catálogo por el carril),
`src/manager.ts` (`driver()` aplica la vista solo si la capacidad es `true`; si no, aviso), `src/catalog/catalog_cache.ts`
(`#laneFor`, CA-18), `src/testing/contract.ts` (las dos caras del par), los tests firmados (abajo), las tres specs de E3b
y la guardia.

- **Apagada = hoy [L+E]:** sin `writeAuthorityPool` en el config, `#lane` es `undefined`: `driver()` no entra en el bloque
  nuevo, el driver no recibe vista (`writeLane` queda `undefined`) y las cuatro escrituras hacen `this.catalog.view()` /
  `writeCatalog()` como antes. La única diferencia visible apagada es la clave nueva en `capabilities()`, firmada (A-2).
- **El aviso** (una vez por manager raíz; se silencia con `warnOnOptInSecurity: false`): «authz: writeAuthorityPool está
  encendida pero el driver '<default>' no declara la capacidad writeAuthorityPool: la barrera del freeze sale por la
  reserva, pero el catálogo de sus escrituras sigue por el pool general (con ese pool retenido por tus transacciones, una
  escritura con { transaction } puede esperar). Silencia este aviso con warnOnOptInSecurity: false.»
- **CA-18, diseño del recorte:** un `acquireTimeoutMs` EXPLÍCITO ≥ `timeoutMs` del driver/caché es 500 `E_AUTHZ_CONFIG`
  (en `driver()` por `withWriteAuthorityPool` y en `CatalogCache.#laneFor`); el DEFAULT se recorta a
  `max(1, floor(0.8 × min(acquire, timeoutMs)))` (derivando la reserva con `writeAuthorityPoolFrom(…, undefined, lane.db)`),
  así la espera de una conexión de la reserva nunca se come todo el plazo de la sentencia.
- **CA verdes en C5 [E]:** CA-1(b) y CA-14 roles (sin `.fails()`), CA-8 por el driver (grant, deny, revoke), CA-18 (parte
  catálogo), CA-21(a) y (b) por el runner, CA-21(b) en la spec (vista con la capacidad a `false`), CA-22 (aviso),
  CA-23(b) (versión ilegible dentro de la trx → `E_AUTHZ_BACKEND_UNAVAILABLE`, PG/MySQL).
- **Rojo visto [E]** antes del código: PG 9, MySQL 9, sqlite-file 7 (specs de E3b) y `:memory:` 7 (las cuentas de
  `contract_harness`, el D-5 de `capabilities` y CA-18) — `impl/C5-rojo.{pg,mysql,sqlite-file,sqlite}.log`. No visto rojo
  en su forma final: la cara `true` del runner con la cadena pre-resuelta (ver desviación); su diente se comprobó por
  mutación [E]: con `grant` leyendo `this.catalog.view()`, la cara sale roja en PG («colgada», 5 de 450).
- **Asserts existentes cambiados — LISTA CERRADA (coincide con la firmada, A-2) [E]:**
  - `tests/contract_harness.spec.ts`: las diez cuentas, +1 cada una — `:110` 43, `:111` 56, `:112` 75, `:144` 69,
    `:190` 88, `:224` 83, `:233` 92, `:297` 43, `:300` 93 (mensaje «(88 + 5)»), `:340` 79 (líneas tras el comentario
    explicativo de 4 líneas que se añadió encima).
  - `tests/capabilities.spec.ts:45` `ROLE_KEYS` + `'writeAuthorityPool'` (lo usan `:215-216`).
  - `tests/openfga_facts.spec.ts:3346` literal de capacidades de `database` + `writeAuthorityPool: true` (12 claves).
  - `tests/contract.spec.ts:96` `CAPABILITIES_TODAY` + `writeAuthorityPool: true` (config del arnés).
  - `tests/guard_surface.spec.ts:5982` fila `withWriteAuthorityPool` de `DB_NOT_FACT_READS`.
  Ningún otro assert existente cambió: el resto del diff de C5 son specs y reglas de E3b añadidas en C1–C4.
- **Mutantes nuevos (2) [E]:** `check:guard-mutants --only capability.ignored,capability.no-warning` 2/2 muertos en
  `:memory:` y 2/2 en sqlite-file, con el motivo leído:

  | Mutante | Tipo | Muere en |
  |---|---|---|
  | `capability.ignored` | 2 | sección (8): con una vista incapaz que trae su propio `withWriteAuthorityPool`, el driver resuelto no es la vista incapaz |
  | `capability.no-warning` | 2 | sección (8): «sin la capacidad, un aviso por manager raíz» (0 avisos) |

- **Reglas de fuente nuevas:** en el driver, `writeLane` solo dentro de `grant`/`deny`/`removeDeny`/`writeCatalog`/
  `withWriteAuthorityPool`; `#laneFor` entra en la lista de miembros sin `transaction`; la regla «`writeAuthorityPool`
  fuera del ctor» del manager ignora `capabilities?.writeAuthorityPool`, `withWriteAuthorityPool` y los literales de texto.
  Sin mutante propio: la regla del `writeLane` del driver y la lectura de `#resolvedRoles` (sus dientes de comportamiento
  son CA-14 roles y CA-8 por el driver).
- **Desviaciones:**
  - **Cara `true` del runner, cadena pre-resuelta (PROVISIONAL).** En PG y MySQL el arnés `database (árbol SQL)` lee el
    árbol por el pool GENERAL (`sqlScopeTree(db)`, sin la receta D-9), así que con el pool agotado la escritura colgaba
    por la lectura del árbol del CONSUMIDOR, no por la autoridad. La cara resuelve la cadena del scope antes de agotar el
    pool y la sirve al manager (`scopes.resolveChain`) y al driver (`withChainResolver`); juzga solo la autoridad, que es
    lo que dice CA-21(a). Alternativa no tomada: cambiar el arnés a `alsScopeResolver` (tocaría todos los casos del arnés).
  - **CA-22 (aviso):** el manager lleva `scopes.acceptScopeDriftRisk: true` (openfga declara `hierarchyFacts` y sin eso el
    manager lanza `ScopeDriftUnguardedError` antes del aviso). Es un test nuevo de E3b, no un assert existente.
- typecheck limpio [E]. Suites de C5 en la tabla de cifras.

## Antes de C6 · mutantes de tipo 3 y medida de caudal — PARADA (D-4)

### Mutantes de tipo 3, aplicados a mano [E]

Aplicados con `impl/C6-tipo3.mjs.txt` (aplica, corre la spec, restaura SIEMPRE; `git status` limpio tras cada uno
[E]). Logs: `impl/C6-tipo3.<id>.<motor>.log`. Los cuatro mueren en PG y en MySQL:

| Mutante | Expresión | Muere en (PG y MySQL) |
|---|---|---|
| `reserve.barrier-general` | `#assertNotFrozen` de roles sin `lane` | CA-1(a), CA-1(b), CA-3: `E_AUTHZ_BACKEND_TIMEOUT` a ~1000 ms con N = pool.max = 2; también CA-4, CA-20(a), CA-22 (barrera) y otros (8 rojos) |
| `reserve.relations-barrier-general` | `#assertNotFrozen` de relaciones sin `lane` | CA-2 (`E_AUTHZ_BACKEND_TIMEOUT`) y CA-14 relaciones (2 rojos) |
| `reserve.from-relations-connection` | la reserva de relaciones derivada de la conexión del driver de relaciones (getter temporal en el driver) | CA-12: «ninguna reserva de X» |
| `reserve.private-knex` | la reserva escapa al cierre de Lucid (su `disconnect` no hace nada y se conecta al derivar): el efecto observable de un knex propio | CA-19(b): «el hijo no terminó solo en 20 s»; además CA-10, CA-15(b), CA-19(a) por la conexión anticipada (4 rojos) |

Desviación declarada: `reserve.private-knex` no es un knex literalmente fuera del `ConnectionManager` (el resto del
código pide la reserva por NOMBRE a Lucid y un knex no registrado no se puede expresar sin reescribir `authorityClient`);
es la reserva fuera del CIERRE de Lucid, que es lo que el caso juzga. Muere en el invariante del plan (el hijo no termina).

### Medida de caudal (plan §6.5, impl/02 MEDIO-6) [E]

Spec temporal `tests/zz_e3b_caudal.spec.ts` (borrada; copia en `impl/caudal/zz_e3b_caudal.spec.ts.txt`; logs
`impl/caudal/caudal.{pg,mysql}.log`). Montaje: `pool.max = N`, reserva r, `grant {transaction}` (database, catálogo
`'always'` caliente, árbol en memoria) y `relate {transaction}` (relaciones database); defaults de plazos; por celda una
ráfaga de calentamiento descartada + 5 repeticiones (N = 20 → 100 muestras). Latencia = de abrir la trx a confirmar.

**0 respuestas 5xx en las 36 celdas** (ni ningún otro error). Conexiones máximas de la reserva = min(r, N); de la primaria = N.

p95 en ms con N = 20 (la celda que decide):

| Motor · op | r = 2 | r = 4 | r = 8 | umbral 1,2 × p95(8) | r = 2 | r = 4 |
|---|---|---|---|---|---|---|
| PG · grant | 21,6 | 21,0 | 24,0 | 28,8 | vale | vale |
| PG · relate | 25,8 | 17,7 | 17,3 | 20,8 | **no** | vale |
| MySQL · grant | 29,6 | 24,6 | 27,3 | 32,8 | vale | vale |
| MySQL · relate | 21,3 | 29,6 | 16,5 | 19,8 | **no** | **no** |

N = 5 y 10: 0 5xx en todas (p95 entre 5,9 y 21,6 ms; detalle en los logs). Todas las p95 < 1000 ms.

**Control D-7** (200 `authorize` por variante, rondas intercaladas rotando el orden, tras 50 de calentamiento):

| Motor | p95 apagada | p95 r = 2 | p95 r = 4 |
|---|---|---|---|
| PG | 2,716 | 2,735 (+0,7 %) | 2,751 (+1,3 %) |
| MySQL | 2,301 | 2,320 (+0,8 %) | 2,317 (+0,7 %) |

El control pasa (≤ 5 %).

**Resultado: ni r = 2 ni r = 4 cumplen la regla en las cuatro celdas** (r = 2 falla PG·relate y MySQL·relate; r = 4
falla MySQL·relate). Por la regla de MEDIO-6 **se para y se pregunta**. Lectura (no decisión): todas las latencias son
de decenas de ms, las diferencias son de pocos ms y no son monótonas en r (MySQL·relate: r = 4 peor que r = 2; PG·relate
con r = 4 casi igual a r = 8), lo que apunta a ruido de la máquina más que a un efecto del tamaño; con estas magnitudes,
la regla «1,2 × p95(8)» es más estricta que el ruido. No se repitió la medida (repetir hasta que pase sería elegir el
resultado).

**Estado al parar:** C1–C5 commiteados y verdes (salvo P13 por plazo en MySQL, PROVISIONAL); C6 (versión 2.5.3,
CHANGELOG con la línea del tamaño medido) **no hecho**; las puertas finales (guard-mutants en las dos patas, flag-mutants,
purity, build, guardia de superficie) **no ejecutadas** sobre el estado final, porque dependen de C6.

## Tras la parada · repetición de la medida de caudal y puertas sobre C5 (encargo del coordinador, `impl/04`)

Modelo: opus (Claude Opus 5.5). C6 **no** se hizo.

### Repetición de la medida [E]

- Regla fijada de antemano en `impl/04-pregunta-caudal.md`. Se corrió la MISMA medida 5 pasadas más por motor (PG y
  MySQL), todas en serie y con nada más de este trabajo a la vez.
- Orden de r por pasada: 2-4-8, 8-4-2, 4-8-2, 8-2-4, 4-2-8. La pasada 1 es la original, sin tocar.
- Logs: `impl/caudal/caudal.<motor>.pasada<2..6>.log`. Tabla completa: `impl/caudal/resumen.md`.
- Única diferencia del spec: `RS` lee el orden de `E3B_R_ORDER`. El spec temporal se borró al acabar.
- **0 respuestas 5xx (0 errores) en las 12 pasadas × 18 celdas.**
- Medianas de los 6 p95 a N = 20 (ms):

  | Celda | r = 2 | r = 4 | r = 8 | umbral 1,2 × mediana(8) |
  |---|---|---|---|---|
  | PG · grant | 23,70 | 24,00 | 25,49 | 30,59 |
  | PG · relate | 22,84 | 22,06 | 21,08 | 25,30 |
  | MySQL · grant | 31,99 | 28,71 | 26,67 | 32,00 |
  | MySQL · relate | 27,78 | 28,55 | 30,13 | 36,15 |

- **Con la regla de `impl/04`, r = 2 y r = 4 valen en las cuatro celdas.**
- Margen de MySQL · grant con r = 2: **0,01 ms** (31,99 frente a 32,00). Pasa por la letra, pero está dentro del ruido.
- Dispersión: en una misma celda y con la misma r, el p95 varía hasta ×2,6 entre pasadas.
- Control de `authorize` en las 12 pasadas: entre −3,2 % y +4,7 %; todas ≤ 5 %. El peor: MySQL, pasada 5, r = 4, +4,7 %.
- No se decide el tamaño aquí.

### Puertas sobre el árbol de C5 (`01f2647` + notas) [E]

| Puerta | Resultado |
|---|---|
| `check:guard-mutants` (`:memory:`, filtrado) | 505 muertos / 505, 0 vivos |
| `check:guard-mutants -- --db sqlite-file` (filtrado) | 505 muertos / 505, 0 vivos |
| `check:flag-mutants` | 47 muertos / 47, 0 vivos, 1 pendiente (2.6, preexistente); VERDE |
| `check:purity` | verde |
| `build` | exit 0 |
| `typecheck` | limpio |
| guardia de superficie (`tests/guard_surface.spec.ts`, `:memory:`) | 300 / 300 |

- Nada quedó rojo.
- No se corrió `check:guard-mutants --full` (el modo completo).
- `git status` queda limpio tras `build`.
- Ningún proceso de test vivo (`ps`).

## C6 · versión 2.5.3 y CHANGELOG (`7f70e47`)

Modelo: opus (Claude Opus 5.5). D-4 = reserva 2, según el coordinador («aplicado sin firma», `impl/04`).

### Ficheros

- `package.json` y el campo de versión de `package-lock.json` (raíz y `packages[""]`) a 2.5.3, editados a mano.
  Sin `npm version`, sin `npm publish` y sin tags.
- `CHANGELOG.md`: entrada `## [2.5.3] — unreleased`, con el texto en inglés del plan §7 ajustado a lo implementado:
  - con A-2: queda solo el párrafo «with A-2»;
  - el tope `max` de 1 a 32;
  - MEDIO-3: la lectura del catálogo del hook `onWrite` va por la reserva con cualquier driver, fuera de «with the
    capability», y se dice también en el párrafo de la capacidad;
  - «sin `acquireTimeoutMs`: el 80 % del mínimo»;
  - la línea del tamaño: «Recommended: `{ max: 2 }` … measured with 2, 4 and 8 … no 5xx … does not tell 2, 4 and 8
    apart; it says that 2 is enough there, not that it is faster»;
  - la última frase de «Off by default» dice qué vale la clave nueva (`true` en `database`, `false` en los demás).
- No se tocó ni README (D-8) ni CLAUDE.md (D-10).
- Ningún test existente fija la versión del paquete: lo busqué en `tests/` y `scripts/` [E]; las menciones a «2.5.2»
  son comentarios y títulos.
- Ningún assert cambiado.

### Verificación [E]

| Comprobación | Resultado |
|---|---|
| typecheck | limpio |
| `:memory:` | 2396 / 0 / 67 |
| sqlite-file | 2452 / 0 / 35 |
| **PG y MySQL** | **NO ejecutadas** |
| `check:guard-mutants` (`:memory:`) | 505 / 505 |
| `check:guard-mutants -- --db sqlite-file` | 505 / 505 |
| `check:flag-mutants` | 47 / 47, VERDE (1 pendiente 2.6, ya existía) |
| `check:purity` | verde |
| `build` | exit 0 |

- **Por qué no corrieron PG y MySQL:** `ECONNREFUSED 127.0.0.1:5432` / `:3306`, y `docker ps` no llega al daemon. Lo
  volví a comprobar antes del commit y seguía igual.
- No se tocó ningún contenedor.
- Commiteé C6 igualmente, porque no cambia código respecto a C5 (verde en PG y en MySQL salvo P13 por plazo) y así la
  rama queda en un estado commiteado. **PROVISIONAL**: falta correr las suites de PG y MySQL sobre `7f70e47` cuando
  vuelvan los motores.
- P13 no se pudo observar en C6 (es de PG/MySQL).

## Ronda de cierre · R1 (`e2a1e74`)

Modelo: opus (Claude Opus 5.5). Solo se corrige H-1 (`impl/06-tester-cierre.md`; MEDIO-1 de `impl/05`). Lo demás del
panel queda para después del cierre, sin tocar.

### El fallo

Con `writeAuthorityPool` encendida, el consumidor muta en el sitio el objeto de config de la primaria y llama a `patch()`
con el mismo objeto. La reserva no se re-derivaba y seguía leyendo la base anterior.

### La corrección (`src/shared/write_authority_pool.ts`)

- **Identidad.** Sigue siendo por referencia; no se usa ningún hash. Ahora, además del nodo y del objeto de config, se
  compara la instancia de **conexión viva** del nodo. Lucid crea una nueva en cada `connect` tras un `patch` o un
  cierre.
  - Para que esa instancia exista, `writeLaneConnection` llama primero a `manager.connect(origin)`. Es lo mismo que
    hace la primera consulta por la primaria.
  - Si la instancia no es la de la derivación, se re-deriva y la reserva vieja se cierra, antes de cualquier SQL.
  - Si no hay conexión viva, 500 `E_AUTHZ_CONFIG`.
- **Copia de la conexión.** La config derivada copia en profundidad la conexión: los objetos planos y las listas se
  copian; las funciones y las instancias (`Buffer`, clases) van por referencia.
- **Por qué cuenta como API pública.** `ConnectionNode.connection` está en los tipos públicos de Lucid y `patch()` lo
  borra a la vista (`manager.js:122-150`). No se toca ningún privado.
- **Efectos secundarios declarados:**
  - con la opción encendida, la primera escritura conecta la primaria al derivar (crea el knex; no abre una conexión);
  - un cierre y reconexión de la primaria también re-deriva la reserva, aunque la config no haya cambiado: es seguro,
    pero puede tirar una reserva válida.
- **CHANGELOG sin tocar.** Su frase «If the primary connection is replaced (`patch()`, …) the reserved pool is derived
  again» ahora es cierta también con el objeto mutado.

### Tests: vistos en ROJO antes de la corrección [E]

Los logs están en `impl/R1-rojo.{pg,mysql,sqlite-file}.log`.

- **CA-10(f)** (`write_authority_pool.spec.ts`), en PG, MySQL y sqlite-file:
  - Montaje: una primaria propia con su `connection` copiada, y una segunda base propia creada por el ayudante de
    scratch (`create database`; sin variables globales) y congelada.
  - Primero se escribe; luego se reasigna `own.connection` a la base nueva y se hace `patch(origin, own)` con el mismo
    objeto.
  - Esperado: con la opción apagada y con la opción encendida, `grant` y `relate` con `{ transaction }` dan
    `E_AUTHZ_FROZEN`, y `freezeStatus()` no es `null`.
  - Rojo visto, con la opción encendida: `grant` dio `E_AUTHZ_BACKEND_UNAVAILABLE`, porque la barrera pasó leyendo la
    base vieja. La opción apagada pasó.
  - Por qué esta defensa es la única: nodo y config son los de la derivación, y `connection` se reasigna, así que ni
    compartir el objeto anidado lo taparía.
- **Caso puro de la copia en profundidad:** rojo («la conexión, nunca el mismo objeto»).
- **Guardia de superficie, sección (6):** el mismo objeto mutado más `patch()` sobre la primaria de fichero, y que la
  reserva no comparta `connection`.

### Mutantes [E]

| Mutante | Propiedad | Muere en (`:memory:` y sqlite-file) |
|---|---|---|
| `reserve.ignores-live-connection` (nuevo) | `authority.write-lane` | «el mismo objeto de config mutado + patch(): la reserva no se re-derivó y sigue leyendo la base vieja» |
| `reserve.shares-connection` (nuevo) | `authority.write-lane` | «la reserva comparte el objeto connection del origen (sin copia en profundidad)» |
| `reserve.no-revalidate` (`find` reescrito) | `authority.write-lane` | sigue muerto |

- `reserve.no-revalidate`: su `find` sigue a la línea nueva de la comparación; el `replace` no cambia.
- En PG, el mutante de la conexión viva pone rojo CA-10(f) con el mismo `E_AUTHZ_BACKEND_UNAVAILABLE` del fallo [E].
- Ningún mutante apunta a `authority.write-connection`.

### Asserts y otros ficheros

- Ningún assert existente cambiado: solo casos nuevos y el `find` del mutante.
- Sin cambios en README, CLAUDE.md, OpenFGA ni la versión (sigue 2.5.3).

### Verificación sobre `e2a1e74` [E]

| Comprobación | Resultado |
|---|---|
| typecheck | limpio |
| suite `:memory:` | 2397 / 0 / 68 |
| suite sqlite-file | 2454 / 0 / 35 |
| suite PG | 2586 / 0 / 8 (P13 pasó a la primera) |
| suite MySQL | 2609 / 0 / 10 |
| `check:guard-mutants` (`:memory:` y sqlite-file) | 507 / 507 en cada pata |
| `check:flag-mutants` | 47 / 47 (1 pendiente 2.6, ya existía) |
| `check:purity` | verde |
| `build` | exit 0 |
| guardia de superficie | 300 / 300 |

Docker respondió en toda la ronda.

## Segunda ronda de cierre · R2 (`7685e93`)

Modelo: opus (Claude Opus 5.5). Solo se corrige el MEDIO de `impl/07-reataque.md`; sus BAJO no se tocan.

### El fallo

Con la opción encendida y la primaria ya conectada, el consumidor muta en el sitio su objeto de config hacia otra base
y NO llama a `patch()`. Una reserva derivada después (la primera, o con otro tamaño) leía la base del objeto mutado,
mientras la primaria seguía escribiendo en la suya.

### La corrección: salida (a), derivar de la instantánea de la conexión viva

En `src/shared/write_authority_pool.ts`, `writeLaneConnection` ya no deriva de `node.config`. Deriva de lo que usa el
knex de escritura vivo de Lucid. Todo se alcanza por tipos públicos:

- `node.connection.client` es el knex de escritura (`ConnectionContract.client?: Knex`).
- En él, `client.client.config` es el objeto que Lucid le pasó al conectar, `getWriteConfig()` con `log` y
  `debug: false`. Su raíz es una copia hecha en ese momento.
- `client.client.connectionSettings` es la copia en profundidad que knex hizo de la conexión (tipado en
  `Knex.Client`). La contraseña va como propiedad no enumerable y se recupera.
- Si la conexión era una función, se usa la función que Lucid le pasó (`config.connection`).
- Se quita el `log` de Lucid y se conserva el `debug` del consumidor.
- `client: 'libsql'`: Lucid lo cambia por su clase al conectar, y aquí se vuelve al nombre.
- Si nada de eso se alcanza: 500 `E_AUTHZ_CONFIG`. Nunca se cae a `node.config`.

No hace falta (b), la detección del desajuste: con (a) la reserva sigue a la primaria viva.

Límite declarado: lo que queda compartido entre `node.config` y la instantánea es lo ANIDADO que no sea la conexión,
sobre todo el objeto `pool`, porque la raíz es una copia superficial. Mutar en el sitio `pool.afterCreate` después de
conectar seguiría pasando a una reserva derivada después. No cambia el host ni la base; sí puede cambiar el
`search_path`. No se cubre en R2.

CHANGELOG sin tocar: «derives … from the write configuration of the primary connection» sigue siendo cierto.

### Tests, vistos en ROJO antes de la corrección [E]

Logs en `impl/R2-rojo.{pg,mysql,sqlite-file}.log`.

- **CA-10(g)**:
  - Montaje: la primaria propia apunta a una base congelada (creada con `create database` por el ayudante) y ya está
    conectada. Su `connection` se reasigna a la base de la suite, que está libre, sin `patch()`. La reserva se deriva
    después.
  - Esperado: con la opción apagada y encendida, `grant` y `relate` con `{ transaction }` dan `E_AUTHZ_FROZEN`, y
    `freezeStatus()` no es `null`.
  - Rojo con la opción encendida: `E_AUTHZ_BACKEND_UNAVAILABLE` en `grant`. La barrera pasó leyendo la base libre y el
    insert fue a la congelada, sin catálogo.
  - Es la única defensa: es la primera derivación, así que la identidad no interviene.
  - Desviación en el montaje: mi primer intento salió verde por error del test, porque `suitePrimaryConfig()` leía ya
    la primaria propia. Se corrigió leyendo la base libre antes de `withOwnPrimary`, y entonces salió el rojo.
- **Guardia, sección (6)**: el mismo objeto mutado sin `patch()` y una reserva de otro tamaño derivada después; tiene
  que leer el fichero de la conexión viva.
- **Guardia, sección (2)**: un caso puro nuevo de la copia en profundidad. Con R2, el caso de R1 (`same.connection`)
  ya no es la única defensa de `reserve.shares-connection`, porque la conexión llega copiada de knex. Ese assert de R1
  no se tocó; se añadió este.

### Mutantes [E]

| Mutante | Muere en (`:memory:` y sqlite-file) |
|---|---|
| `reserve.derive-from-node-config` (nuevo) | «una reserva derivada después de mutar la config sin patch() lee otra base que la primaria viva» |
| `reserve.shares-connection` | ahora muere en el caso puro nuevo: «la derivación comparte el objeto connection del origen» |
| `reserve.ignores-live-connection` | sigue muerto |
| `reserve.no-revalidate` | sigue muerto |

- En PG, el mutante nuevo pone rojo CA-10(g) con el mismo error del fallo [E].
- Ningún assert existente cambiado; ningún `find` reescrito en R2.

### Verificación sobre `7685e93` [E]

| Comprobación | Resultado |
|---|---|
| typecheck | limpio |
| suite `:memory:` | 2397 / 0 / 69 |
| suite sqlite-file | 2455 / 0 / 35 |
| suite PG | 2587 / 0 / 8 (P13 pasó) |
| suite MySQL | 2610 / 0 / 10 |
| `check:guard-mutants` | 508 / 508 en cada pata |
| `check:flag-mutants` | 47 / 47 (1 pendiente 2.6, ya existía) |
| `check:purity` | verde |
| `build` | exit 0 |
| guardia de superficie | 300 / 300 |

Docker respondió todo el tiempo.
