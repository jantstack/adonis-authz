# Informe del implementador E3a (PARCIAL: parado por entorno)

- **Papel:** implementador. **Modelo:** opus.
- **Estado:** PARADO antes de tocar `src/`. Los contenedores de PG 18 y MySQL 8.4 no responden: la máquina se reinició a
  las 04:49 (`uptime` 7 min a las 04:57) y el daemon de Docker no corre (`Cannot connect to the Docker daemon`; el
  `docker.pid` 558 no existe). `TEST_DB=pg` da `connect ECONNREFUSED 127.0.0.1:5432`. No he tocado contenedores ni el
  daemon (regla del encargo). Sin PG/MySQL no puedo ver en rojo los casos de réplica antes del arreglo, ni hacer la
  mutación a mano (Trabajo 2.3), ni pasar las puertas `test:pg`/`test:mysql`. Para no perder el orden «rojo antes del
  arreglo» he dejado `src/` sin tocar.

## Hecho (solo tests; nada en `src/`, nada en versión ni docs)

1. `tests/replicas_authority.spec.ts` (nuevo): 7 casos en PG/MySQL, omitidos en SQLite con el motivo en el propio test.
   Montaje: conexión `replicada` (`replicas.write` = base de la suite, `replicas.read` = base de trabajo con
   `createAuthzSchema` + outbox, el mismo catálogo y la misma versión copiados), puesta como primaria con
   `try/finally`; la base de trabajo se destruye siempre (`scratch.drop()`). Árbol en memoria.
   - (a) `grant` con freeze vivo SOLO en la principal ⇒ 503 `E_AUTHZ_FROZEN` y cero filas.
   - (b1) cambio de catálogo de «otro proceso» (`withAuthzCatalogWrite` en la principal, sin invalidar este proceso) ⇒
     el `grant` del rol nuevo entra y la `version` de la vista es la de la principal. Mata «la versión vuelve a `db`».
   - (b2) `syncAuthzCatalog` en este proceso ⇒ un driver nuevo asigna el rol creado. Mata «la carga vuelve a `db`».
     (El sync en proceso invalida el memo por contador de proceso, así que solo (b1) juzga la VERSIÓN.)
   - (c) `removeDeny` en la principal + `deny` dentro del retraso ⇒ el deny se escribe en la principal (GRAVE 1).
   - (d) `relate` con freeze vivo en la principal ⇒ 503 `E_AUTHZ_FROZEN`, cero filas.
   - (e1) relay: una entrada `attached` aplicada en la principal y pendiente en la réplica no se reaplica.
   - (e2) `requeueScopeChanges`: `moved` aparcado anterior a otro aplicado en la principal (pendiente en la réplica)
     ⇒ `E_AUTHZ_REQUEUE_REFUSED` y la fila aparcada intacta. (Sin el arreglo: `E_AUTHZ_CONFIG` «la outbox cambió» DESPUÉS
     de haber reencolado en la principal.) Montable: sí.
   - En SQLite `:memory:`: 7 omitidos (ejecutado). **En PG/MySQL: NO ejecutado** (sin motores).
2. Guardia: propiedad `authority.write-connection` (`fga: false`) en `GUARD_PROPERTIES`, con 8 mutantes nombrados
   (todavía NO escritos en `guard_mutants.json`: sus `find` dependen del código del arreglo). Caso en
   `tests/guard_surface.spec.ts` (grupo «GS · P · authority.write-connection (E3a · 2.5.2)»): fuente (lista cerrada
   `AUTHORITY_SITES`, solo `writer()` en `database_driver.ts`, meta-caso con inyecciones) + espía del `mode` de
   `db.connection` (corre en SQLite).

## Visto en rojo (ejecutado, `:memory:`)

- Caso de la guardia, parte de FUENTE: 22 hallazgos (los cuatro del freeze, versión `?? db`, `readLocalRoles`, `#load`,
  `writer: client: db`, `on` sin `mode`, ayudante inexistente).
- Parte del ESPÍA, aislada en un fichero temporal ya borrado: rojo en el primer assert («`readFreezeRow`: ninguna
  consulta por la conexión de ESCRITURA»).
- NO vistos en rojo: los 7 de réplica (PG/MySQL caídos).

## Estado del árbol

- Modificados: `tests/fixtures/guard_manifest.ts`, `tests/guard_surface.spec.ts`; nuevo `tests/replicas_authority.spec.ts`.
- **Rojo a propósito** (falta el arreglo): el caso de la propiedad y el G-M «cada propiedad tiene su lista cerrada de
  mutantes». `npm run typecheck`: limpio. No he corrido ninguna suite completa.
- Procesos de tests vivos: ninguno (`pgrep`). Bases de trabajo creadas: ninguna (PG/MySQL no llegaron a abrirse).
- Asserts existentes cambiados: ninguno.

## Lo que falta al reanudar (con PG/MySQL arriba)

1. Ver en rojo (a)–(e2) en pg y mysql y anotar el error de cada uno.
2. `src/shared/authority_client.ts` y su uso en freeze, catálogo, `writer()` y `on()` de la outbox.
3. Mutantes en `guard_mutants.json`, mutación a mano en pg/mysql, versión 2.5.2, CHANGELOG y README, y las puertas.

## Avance tras la reanudación (motores arriba)

- Rojo ANTES del arreglo, pg y mysql: los 7 casos rojos, con el mismo error en los dos motores — (a) «el grant entró con el motor congelado», (b1) y (b2) `E_AUTHZ_UNKNOWN_ROLE`, (c) el deny no se escribió, (d) «relate entró», (e1) la segunda pasada reaplicó 1 entrada, (e2) `E_AUTHZ_CONFIG` «la outbox cambió…» en vez de `E_AUTHZ_REQUEUE_REFUSED`.
- Arreglo en `src/` hecho: los 7 verdes en pg y mysql; el caso de la guardia y el P3 verdes en `:memory:`.
- 8 mutantes en `guard_mutants.json`: 8/8 muertos (`--only`, `:memory:`).
- Mutación a mano: barrera ⇒ (a) y (d) rojos; versión ⇒ (b1) y (b2) rojos; en pg y mysql. Restaurado y comprobado con `cmp`.
- Pendiente: versión, CHANGELOG, README y las puertas.
- Hecho: versión 2.5.2 a mano (`package.json:3`, `package-lock.json:3` y `:9`); CHANGELOG `[2.5.2]` arriba del todo; README con tres añadidos (frase en «The rule: …the authority never does», frase tras el bloque de comandos del freeze, fila nueva en Limits antes de «Ancestors…»). Typecheck limpio.
- Puertas: en curso (ver «Puertas» abajo).

## Puertas (en serie, `timeout 2400`)
- `npm test` (`:memory:`): exit 0, **2370 passed, 14 skipped** (2384), 3 min. Antes 2369/7: +1 caso de la guardia, +7 skip (los de réplica en SQLite).
- `npm run test:sqlite-file`: exit 0, **2394 passed, 14 skipped** (2408), 3 min. Antes 2393/7.
- `npm run test:pg`: exit 0, **2507 passed, 5 skipped** (2512), 5 min. Antes 2498 + 1 fallo (`7.4 · P13 … N=150`, timeout) + 5 skip = 2499 en marcha; ahora 2499 + 7 réplica + 1 guardia = 2507. El P13 pasó en esta corrida: el rojo de partida es intermitente (no lo he tocado).
- `npm run test:mysql`: exit 1, **2531 passed, 1 failed, 5 skipped** (2537), 5 min. El único fallo es el rojo de partida `relations contract [database (mysql)] / 7.4 · P13 … N=150` («Test timeout»), preexistente, no tocado. Antes 2523 + 1 + 5; ahora +8 (7 réplica + 1 guardia).
- `check_guard_mutants --db sqlite --jobs 4`: exit 0, **458 muertos / 458**, 257 s.
- `check_guard_mutants --db sqlite-file --jobs 4 --skip-db-independent`: exit 0, **419 muertos / 419**, 199 s.
- `npm run check:flag-mutants`: exit 0, **47 muertos / 47**, 0 vivos, 1 pendiente preexistente (`--prune-undeclared`, 2.6), 140.5 s.
- `npm run check:purity`: exit 0, verde.
- `npm run build`: exit 0. `build/` no existía antes; git lo ignora (`.gitignore:2`), así que se queda (regla del encargo).
- `npm run typecheck`: limpio (tras CHANGELOG/README y otra vez antes de las suites).

## Cierre

**Modelo:** opus. **Ficheros tocados:** `src/shared/authority_client.ts` (nuevo), `src/freeze.ts`,
`src/catalog/catalog_cache.ts`, `src/drivers/database_driver.ts`, `src/scope_outbox.ts`,
`tests/replicas_authority.spec.ts` (nuevo), `tests/fixtures/guard_manifest.ts`, `tests/fixtures/guard_mutants.json`
(450 → 458), `tests/guard_surface.spec.ts`, `package.json`, `package-lock.json`, `CHANGELOG.md`, `README.md`, este informe.

**Asserts existentes cambiados (lista cerrada):** ninguno.

**PROVISIONAL:**
- La fila de Limits dice que las lecturas de relaciones de `database` también van a la réplica: deducido de
  `database_relations_driver.ts:288` (`connection(name)` sin `mode`), no ejecutado con réplica.
- Que la réplica se simule con una base scratch sin replicación real (los casos fabrican el retraso copiando el estado
  antes del cambio): demuestra a quién se pregunta, no mide un retraso real.
- La fecha del CHANGELOG (2026-12-05) es la de hoy, no la de una publicación (no hay tag ni publish).

**Ejecutado vs. deducido:** ejecutado: los rojos antes del arreglo (pg/mysql), los verdes después, la mutación a mano, las
puertas con sus cifras, la lista de bases y procesos. Deducido leyendo: que sin `replicas` `readClient === client`
(Lucid 22.4.2), que las escrituras de relaciones sin trx ya iban por una transacción interna (y por tanto a la de
escritura), las lecturas dual que quedan en `openfga_driver.ts` (2643/2918/3261), y que el invariante 14 de `CLAUDE.md`
no es del todo exacto con réplicas (no tocado).

**Limpieza:** sin procesos de test vivos (`ps`). Bases: PG solo `postgres/template0/template1`, MySQL solo las del
sistema; el arnés crea y borra `authz_test` y las scratch (en `finally`). Nada de contenedores tocado. Sin commit/stash.

**Punto 5:**
1. Gemelos: roles ↔ relaciones. La barrera de relaciones es `readFreezeRow` (cubierta); sus escrituras sin trx ya iban
   por transacción interna (escritura). El driver `openfga` queda fuera, declarado.
2. Tabla de verdad: sitio × modo — cada una de las 9 operaciones de autoridad ≥1 consulta `write` y 0 de otro modo (el
   espía); y 8 mutantes, uno por sitio, cada uno muerto.
3. Casos que se ponen rojos: los 7 de réplica antes del arreglo (errores arriba); barrera mutada ⇒ (a) y (d); versión
   mutada ⇒ (b1) y (b2); cada mutante `authority.*` ⇒ el caso de la guardia.
4. Linaje: `linajes.md` no está disponible; no lo invento.

## Ronda de correcciones (auditoría `04-auditoria.md`, encima de `aee43ff`, sin commit)

Cada hallazgo, comprobado antes de tocarlo:

- **M2 — hecho.** Comprobado leyendo Lucid 22.4.2: un `QueryClient` tiene `connection` = la conexión cruda (objeto, no
  función), `mode`, `connectionName` e `isTransaction = false`; el ayudante lo devolvía tal cual.
  - Arreglo en `src/shared/authority_client.ts`: un cliente que no es transacción, en `'dual'` y con `connectionName`,
    se cambia por `db.connection(connectionName, { mode: 'write' })`. Un `TransactionClient` y un doble sin Lucid se
    siguen devolviendo tal cual.
  - Rojo antes del arreglo:
    - el espía (operación «outbox con un QueryClient inyectado en dual», aislado en una copia temporal ya borrada):
      «ninguna consulta por la conexión de ESCRITURA», `+0`;
    - el juicio de fuente: el ayudante no mira `'dual'` ni `isTransaction`;
    - réplica **(f)** `sqlScopeOutbox({}, db.connection('replicada'))`, en pg y en mysql: «la segunda pasada REAPLICÓ…
      expected [ { id: 2 … } ] to have a length of +0 but got 1».
  - Después, verde: (f) y los 7 anteriores (8/8) en pg y en mysql; el caso de la guardia, en `:memory:`.
  - Mutante `authority.helper-queryclient-dual`: muerto.
- **B1 — hecho.** Comprobado: el mutante parcial vivía porque `requeue([1_000_000])` lanza en la primera lectura y la
  relectura nunca se ejerce.
  - Fuente: un método de la outbox que lea por `database.<consulta>(` es rojo, con su meta-inyección.
  - Espía: una entrada aparcada sembrada antes de instalarlo y un `requeue` que reencola de verdad.
  - Mutante `authority.outbox-requeue-reread-dual`: muerto en el corredor. A mano, solo con el espía, también rojo:
    «outbox requeue que reencola… expected [ 'dual' ] to deeply equal []».
  - De punta a punta por los managers: `grant`, `deny`, `authorize`, `scopes.attached` con outbox, `relayScopeChanges`
    y `relate` por `RelationsManager`.
    - **Separable solo por tabla.** Medido: en ese recorrido las únicas consultas en dual son hechos (`authz_denies`, y
      `authz_assignments as a`).
    - Se juzga solo `authz_catalog_version` y `authz_scope_outbox`, que son autoridad sin ambigüedad. Las tablas del
      catálogo NO se juzgan ahí: una lectura de hechos puede partir de `authz_roles`, y no lo he dado por fiable.
    - Las escrituras de relaciones sin trx van por transacción y el espía (que envuelve el `QueryClient`) no las ve;
      su barrera sí.
    - Muerde solo: con `freeze-read-dual` aplicado y quitados los asserts por operación (copia temporal ya borrada),
      rojo «punta a punta…: una consulta a authz_catalog_version/authz_scope_outbox por un cliente pedido sin mode:
      'write'».
- **M1 — solo declarado** (CHANGELOG, «The cost»): el pool de escritura, `acquireConnectionTimeout`, el 503 fail-closed
  igual que sin réplicas, sin deadline total propio. No medido. Sin `withDeadline`.
- **A1 — solo declarado** (CHANGELOG, en «What does NOT change», y fila nueva en Limits): la delegación decide con
  roles y denies del actor y `sqlDescendantsOf` en dual; el rol se escribe en la principal. Comprobado leyendo:
  `manager.ts:3469/3580` → `#assertLevelUnderOwner`, y `readFoto` en dual (`database_driver.ts:670`). La sonda del
  auditor no la he repetido. No arreglado (pendiente de José).
- **B2 — hecho.** La frase del README nombra exactamente lo que va por escritura. `resolveChain` y `descendantsOf` son
  del consumidor y leen por la conexión que este les dé. Además, la fila de Limits de 2.5.2 ya no dice «no write is
  decided on a stale copy»: remite a la fila de A1.
- **B3 — hecho.**
  - openfga: su memo y su barrera SÍ cambian (vía `CatalogCache`/`readFreezeRow`); sus lecturas propias no.
  - «Reproduced» ahora dice: base de trabajo declarada como `replicas.read`, no un hot standby real.
- **B4 — no tocado** (`CLAUDE.md`, anotado para José).
- **Réplica real en hot standby:** no montable aquí; todo lo «reproducido» es con la base de trabajo.

Asserts existentes cambiados: ninguno. Solo se ha AÑADIDO:
- al analizador de fuente, dos comprobaciones;
- al espía, el campo `table` y tres operaciones;
- un bloque de punta a punta con sus asserts;
- el caso (f).

Los asserts por operación y el título de la propiedad no cambian.

Mutantes: 458 → 460, registrados en la propiedad del manifiesto. Corredor `--only` de los dos: 2/2 muertos.

### Puertas tras la ronda (en serie, `timeout 2400`)

| Puerta | Resultado | Notas |
|---|---|---|
| `npm run typecheck` | limpio | |
| `npm test` (`:memory:`) | exit 0, **2370 passed, 15 skipped** (2385) | +1 skip: el caso (f) |
| `test:sqlite-file` | exit 0, **2394 passed, 15 skipped** (2409) | |
| `test:pg` | exit 1, **2507 passed, 1 failed, 5 skipped** (2513) | el fallo es el rojo conocido `7.4 · P13 … N=150` («Test timeout»), no tocado; +1 = (f) |
| `test:mysql` | exit 1, **2532 passed, 1 failed, 5 skipped** (2538) | el mismo `7.4 · P13`, timeout; +1 = (f) |
| `check_guard_mutants --db sqlite --jobs 4` | **460 / 460 muertos** | 243 s |
| `check_guard_mutants --db sqlite-file --jobs 4 --skip-db-independent` | **421 / 421 muertos** | 200 s; un pase largo quedó en segundo plano por el límite de la herramienta y terminó con exit 0 |
| `check:purity` | verde | |
| `build` | exit 0 | `build/` ignorado por git |

`check:flag-mutants` no se ha corrido: no he tocado `commands/`.

**Limpieza:**
- sin procesos de test vivos (`ps`);
- ni en PG ni en MySQL queda ninguna base `authz*`; solo he listado las `authz*`, las de adonis-audit no las he tocado;
- las copias temporales `tests/zz_tmp_e3a_ronda.spec.ts` están borradas;
- `src/freeze.ts` y `src/scope_outbox.ts`, restaurados tras la mutación a mano y comprobados con `cmp`;
- sin commit.

**PROVISIONAL de la ronda:**
- la receta de la fila A1 («no delegar justo después de revocar o denegar al actor») es mía, no de José;
- el 503 de M1 es deducido, no medido.

## Segunda ronda (reataque `05-reataque.md`, encima de `9fd1291`, sin commit)

### N1 — hecho; el auditor tenía razón

Comprobado ejecutando antes de tocar nada. Caso nuevo en `tests/replicas_authority.spec.ts`, grupo «segunda ronda · N1», sin skip:
- un segundo `Database` (`openScratchDatabase`) con su conexión también llamada `primary`, sobre otra base;
- `sqlScopeOutbox({ requireTransaction: false }, otroDb.connection('primary'))`;
- `enqueue` y `pending`.

Corre en los CUATRO motores: en `sqlite` el otro `Database` es otra `:memory:`, en `sqlite-file` otro fichero, en PG/MySQL otra base del servidor.

**Rojo antes del arreglo, en los cuatro motores:** «la outbox de OTRO Database escribió en la base GLOBAL… expected [ { id: 1 } ] (sqlite/sqlite-file; { id: 5 } en pg/mysql) to have a length of +0 but got 1».

**Arreglo en `src/shared/authority_client.ts`.** La opción (1), con la rama del `db` global intacta:
- si `db.manager.get(nombre)?.connection === lucid.connection` (la MISMA conexión cruda), se usa `db.connection(nombre, { mode: 'write' })`, como antes; para el `db` global no cambia nada (el espía de M2 y el caso (f) lo prueban);
- si no, `new QueryClient('write', lucid.connection, lucid.emitter)`, con `QueryClient` exportado por `@adonisjs/lucid/database`. Es lo mismo que hace `Database.connection(nombre, { mode })`; no añade dependencia y la pureza sigue verde.

Diferencia declarada: en la rama ajena no se mira la transacción global de ESE `Database`, porque no tenemos su instancia. Antes tampoco se miraba: el cliente se devolvía tal cual.

**Después del arreglo:** `replicas_authority` 1 passed / 8 skipped en sqlite y sqlite-file; 9/9 en pg y en mysql. El caso de la guardia, verde.

**Mutante `authority.helper-foreign-database-to-global`** (vuelve al comportamiento anterior; 460 → 461):
- he llevado la misma comprobación al caso de la propiedad, porque `expectRed` tiene que ser su título canónico;
- muerto en `:memory:` y en sqlite-file (`--only`);
- a mano: rojo «un QueryClient de OTRO Database se redirigió al db global… expected [ { id: 3 } ]»;
- restaurado y comprobado con `cmp`.

**CHANGELOG:** la frase dice ahora exactamente lo que hace el código (misma conexión cruda: `db` global si es la suya, `QueryClient` construido si es de otro `Database`; transacción, cliente en `write`/`read` y dobles, tal cual), 11 mutantes y el recuento de casos.

### N2 — no se corrige

Ya está declarado en el CHANGELOG y lo cubre el espía por operación.

### Asserts existentes

Ninguno cambiado. Solo se ha añadido:
- un caso;
- un bloque de comprobación en el caso de la propiedad;
- los imports `createScopeOutboxTable` y `openScratchDatabase` en `guard_surface.spec.ts`.

### Puertas FINALES del lote (en serie, `timeout`)

| Puerta | Resultado |
|---|---|
| `npm run typecheck` | limpio |
| `npm test` (`:memory:`) | exit 0, **2371 passed, 15 skipped** (2386) |
| `test:sqlite-file` | exit 0, **2395 passed, 15 skipped** (2410) |
| `test:pg` | exit 1, **2508 passed, 1 failed, 5 skipped** (2514); el fallo es `7.4 · P13`, «Test timeout» |
| `test:mysql` | exit 1, **2533 passed, 1 failed, 5 skipped** (2539); el mismo `7.4 · P13`, «Test timeout» |
| `check_guard_mutants --db sqlite --jobs 4` | **461 / 461 muertos**, 255 s |
| `check_guard_mutants --db sqlite-file --jobs 4 --skip-db-independent` | **422 / 422 muertos**, 215 s |
| `check:flag-mutants` | **47 / 47 muertos**, 0 vivos, 1 pendiente preexistente (`--prune-undeclared`, 2.6), 149.5 s |
| `check:purity` | verde |
| `build` | exit 0 (`build/` lo ignora git) |

**`7.4 · P13` relanzado aislado** (`tests/relations_database.spec.ts`, una vez por motor): NO pasa.
- **pg:** «Test timeout», 96 passed / 1 failed / 1 skipped.
- **mysql:** «Test timeout», más dos colaterales en el mismo fichero: `F-05 … CERO llamadas al driver` (1 ≠ 0) y `R-17 … UN evento por llamada` (9 ≠ 8). 95 passed / 3 failed.
  - Para saber si las colaterales eran mías, corrí ese mismo fichero sobre el árbol ANTERIOR a E3a: `git archive 7823eeb` en el scratchpad, con `node_modules` enlazado; sin checkout y ya borrado.
  - Dos veces cada uno, alternando: E3a dio 97/1 y 97/1; pre-E3a dio 95/3 y 95/3, con las MISMAS colaterales.
  - Conclusión: son preexistentes e intermitentes. PROVISIONAL: probablemente el trabajo del P13 que sigue en vuelo tras el timeout de Japa y se derrama en los casos siguientes.
  - No es regresión de E3a. No se ha tocado.

**Limpieza:**
- sin procesos de test vivos;
- 0 bases `authz*` en PG y en MySQL (las de adonis-audit, sin tocar);
- sin ficheros temporales en `tests/`;
- la exportación pre-E3a, borrada;
- `authority_client.ts`, restaurado tras la mutación a mano (`cmp`);
- sin commit.

---

## Ronda A1 (A1 cerrado dentro de 2.5.2, firmado por José) — modelo: opus

### Punto 1 · la delegación lee roles y denies de la ESCRITURA
- Parámetro opcional `{ authority?: boolean }` en el puerto (`src/types.ts:559` listDenies, `:710` rolesInChain, `:733` readSnapshot, `:1731` `ScopeDescendantsResolver`).
- `database_driver.ts:399` `factsFrom(authority)` → `authorityClient(db)` o `db`; `:407` `authorityFactsView` (vista `Object.create` con `factsAuthority = true`, campo `:535`). `rolesInChain` (`:1183`), `listDenies` (`:1336`) y `readSnapshot` (`:1374`) se desvían a la vista si `authority === true`; las tres piezas SQL leen `factsFrom(this.factsAuthority)`.
- `manager.ts:132` `WRITE_DECIDING_PRIMITIVES = {defineScopedRole, updateScopedRole}`; `#decisionFacts` (`:3364`, `:3373`) pasa `{ authority: true }` a `readSnapshot` o al fallback (`#readRoles` + `listDenies`). update solo-nombre `:3607`, delete `:3694`, nivel `:4145` → `#descendantsOrDegrade(..., true)`.
- `sql_descendants.ts:152`: con `authority` usa `authorityClient(database, connectionName)`; `sqlScopeEdges` intacto.
- **Separación:** `authorize`, `authorizeMany`, `list*`, `effectivePermissions`, `authorizedScopes` NO pasan el parámetro (la forma de llamada es idéntica a la previa) ⇒ siguen `dual`. No se toca el cliente compartido.
- **Transacción:** la delegación rechaza `{ transaction }` (`#assertNoTransaction`), así que la autoridad nunca compite con un trx del llamante; si hay transacción global de Lucid abierta, `authorityClient` la usa (igual que freeze y catálogo).

### Punto 2 (sin firma; aplicados, ninguno toca `authorize`)
- (a) `countRoleAssignments` `database_driver.ts:1483`.
- (b) existencia de `purgeRole` `:1447`.
- (c) destino de `reconcile --to=database` `eachReconcileRow` `:1844`.

### Punto 3 · BAJO
`tests/guard_surface.spec.ts:5861`: `authorityClient(other.db.connection(n)).mode === 'write'` y su conexión cruda es la del otro Database. Mutante `authority.helper-foreign-mode-dual` (`authority_client.ts:34`).

### Rojos vistos (pg y mysql, idénticos): 8 fallos / 10 verdes
(g1) define tras revoke en principal: «ESCRIBIÓ: expected undefined to equal 422»; (g2) deny solo en principal: «expected undefined to equal 'E_AUTHZ_PERMISSION_NOT_DELEGABLE'»; (g3) update: «…'E_AUTHZ_RANK_EXCEEDED'»; (g4) delete: «expected 'E_AUTHZ_UNKNOWN_ROLE' to equal 'E_AUTHZ_RANK_EXCEEDED'»; (g5) nivel: «ESCRIBIÓ»; (i) «expected [ +0 ] to deeply equal [ 1 ]»; (j) «E_AUTHZ_UNKNOWN_ROLE»; (k) `{"written":1,"unchanged":0}`. (p) pin, verde. Tras el fix: 18/18 pg y mysql.

### Mutantes nuevos (461 → 473, propiedad `authority.write-connection`), todos mueren en `guard_surface.spec.ts` en SQLite (12/12 con `--only`)
| mutante | réplica que cae a mano (pg y mysql) |
|---|---|
| delegation-facts-view-dual | g1–g4 |
| facts-from-dual | g1–g4 |
| decision-facts-forced-write | p |
| delegation-manager-flag | g1 g2 g3 |
| delete-roles-flag | g4 |
| update-roles-flag | g3 |
| level-check-flag | g5 |
| descendants-dual | g5 |
| count-assignments-dual | i |
| purge-role-exists-dual | j |
| reconcile-destination-dual | k |
| helper-foreign-mode-dual | ninguno (solo la aserción de guardia; el otro Database no tiene réplicas) |

### Puertas (antes → después)
| puerta | antes | después |
|---|---|---|
| typecheck | limpio | limpio |
| `:memory:` | 2371/15 skip | 2371/24 skip |
| sqlite-file | 2395/15 | 2395/24 |
| pg | 2508 + 1 fail + 5 | 2517 + 1 fail (P13) + 5 |
| mysql | 2533 + 1 fail + 5 | 2542 + 1 fail (P13) + 5 (1.ª pasada: P13 + F-05, R-17, B3, R-15 colaterales; repetida una vez) |
| guard mutants | 461/461 · 422/422 | 473/473 · 434/434 |
| flag | 47/47 +1 pend. | 47/47 +1 pend. |
| purity / build | verde | verde / exit 0 |

### NO aplicado
Composición de slugs de `listRoles` en drivers de terceros; `resolveChain` y `descendantsOf` del consumidor (no ven el parámetro); drivers que ignoren `authority`. Declarado en CHANGELOG.

### PROVISIONAL / deducido
Los colaterales de mysql como derrame del P13 (visto antes de E3a, no probado aquí); la «réplica» de scratch no es replicación real; fecha del CHANGELOG 2026-12-05 sin tocar.

### CLAUDE.md (no editado)
Las firmas del puerto no mencionan el parámetro `authority`; línea 44 (policy vía `readSnapshot`) sigue cierta pero no dice de qué conexión; invariante 14 inexacto con réplicas (nota B4 previa).

### Ficheros
`CHANGELOG.md`, `README.md`, `src/drivers/database_driver.ts`, `src/manager.ts`, `src/sql_descendants.ts`, `src/types.ts`, `tests/fixtures/guard_manifest.ts`, `tests/fixtures/guard_mutants.json`, `tests/guard_surface.spec.ts`, `tests/replicas_authority.spec.ts`. Limpieza: sin procesos, 0 bases `authz*`, sin `tests/zz_*`, sin commit.

### Corrección tras el reataque de A1 (B1, B3; B2 sin arreglar) — opus
Sin tocar `src/` (`git diff 069a7c0 -- src` vacío). `PIN_DUAL` amplía a `authorizeMany` y `authorizedScopes` (con `sqlDescendantsOf`; su recorrido también en dual) en `tests/guard_surface.spec.ts:5816/5853/5898`; unit en el árbol de `resolveChain` `:5681`. Mutantes `authority.authorized-scopes-forced-write` y `authority.effective-permissions-forced-write` (475). (p) amplía con `authorizeMany` y `authorizedScopes` (`tests/replicas_authority.spec.ts:623/632`); con `'authorizedScopes'` en el conjunto (copia scratch) cae (p) en pg. README:207 y fila de Limits (`resolveChain`). Puertas: typecheck limpio; guard_surface 299/299 en ambos SQLite; corredor 475/475 en ambos; réplica 18/18 pg y mysql; `:memory:` 2371/24 skip.
