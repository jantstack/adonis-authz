# 01 · Revisión del encargo E3b (fase 1)

- **Papel:** revisor del encargo, solo lectura.
- **Modelo:** opus (Claude Opus 5.5, `claude-opus-5-5`).
- **Punta revisada:** `3564e4cedf8a4aa707a2c41f65cb3f9a2a907f5f`, rama `nube/e3b-diseno` (igual a `nube/replicas`,
  `package.json` 2.5.2). Árbol limpio [E `git status`]. Lucid instalado: 22.4.2 [E]; knex 3.3.0 [E].
- **Fecha:** 2026-12-08.
- **Material:** encargo líneas 1-720, `CLAUDE.md` del paquete (invariantes 6 y 14, higiene, «Cómo se decide un cambio»),
  `notas-nube-replicas/07-entrega.md`, `08-ronda-A1.md`, `09-entrega.md`, el código de la punta y
  `git diff 7823eeb..HEAD`.
- **No ejecuté** tests ni suites (corre la línea base). Solo `git`, `grep`, `sed` y un script de lectura que mapea
  líneas entre `7823eeb` y `HEAD` con `difflib` (fuera del repo).

Marcas: **[E]** comprobado ejecutando (git/grep/ls/sed); **[L]** deducido leyendo.

---

## 1. Hallazgos por gravedad

Recuento: **ALTO 4 · MEDIO 7 · BAJO 7.**

### ALTO

**A-1 · La «condición del catálogo» (§7.2) ofrece una salida que no funciona: `freshView()` espera la carga en vuelo.**
- Cita: §7.2 «promesa por cliente, **o `freshView()` por la reserva en las escrituras**».
- Evidencia [L]: `src/catalog/catalog_cache.ts:618-628`: `freshView()` empieza con
  `if (this.#loading) await this.#loading.catch(() => undefined)` (619) y, si recarga, `#reload` comparte `#loading`
  (631-638). Si la carga en vuelo la lanzó `authorize` y espera al pool general agotado, la escritura espera con ella.
  Además, solo `revoke` usa `freshView` (`database_driver.ts:992`, vía `writeCatalog()` 594-597); `grant` usa
  `catalog.view()` (884) y `deny`/`removeDeny` usan `findPermission` → `view()` (797-798, 1047, 1091).
- Secuencia: pool N agotado por N trx → `invalidate()` → un `authorize` arranca `#load` y espera conexión del pool
  general → un `revoke` con trx llama `freshView()` → `await this.#loading` → espera al pool general (hasta 60 s de
  `acquireConnectionTimeout`, porque el catálogo va con `guardSql` sin `withDeadline`, ver M-4).
- Corrección: borrar la alternativa «o `freshView()`». Dejar solo «promesa por cliente» y añadir que `view()`,
  `freshView()` y `#reload` de una escritura no esperan ni comparten `#loading`/`#checking` de otro cliente. El test 6
  tiene que cubrir las tres entradas (`grant`→`view`, `deny`→`findPermission`, `revoke`→`freshView`).
- **No cambia el alcance → aplicable sin firma.**

**A-2 · Una capacidad nueva con sus dos caras en el juez obliga a cambiar asserts existentes, y §16 dice «E3b: ninguno».**
- Cita: §7.5 «Capacidad nueva `reservedAuthority?: boolean` … con sus dos caras en el juez
  (`runAuthorizationDriverContract` y el de relaciones)»; §16 «E1, E2, E3a y E3b: ninguno. Si hace falta cambiar uno, el
  implementador para».
- Evidencia [E]: cuentas literales de casos en `tests/contract_harness.spec.ts:103-105` (`assert.lengthOf(core, 42)`,
  `55`, `74`, y el comentario 94-100 que documenta que cada par nuevo las sube);
  `tests/relations_harness.spec.ts:117-121` (`CORE_CASES = 34`, `CAPABILITY_KEYS = 11`) con asserts en 139-159;
  listas literales `ROLE_KEYS`/`RELATION_KEYS` en `tests/capabilities.spec.ts:44-75` con `deepEqual` en 213, 264 y 273.
  Cada capacidad D15 anterior (`experimental`, `snapshotDecisions`, `atomicRenewal`) movió esas cifras.
- Secuencia: el implementador añade la clave → `capabilities.spec` y los dos `*_harness.spec` en rojo → por §16 para.
- Corrección: o bien se amplía la lista cerrada de E3b con esos asserts (cuentas literales de los dos harness,
  `ROLE_KEYS`, `RELATION_KEYS`, `CAPABILITY_KEYS`), o bien se renuncia a la capacidad del puerto y la reserva se declara
  solo en config. Lo segundo choca con «Cómo se decide un cambio» punto 1 (feature = caso del contrato,
  `CLAUDE.md:991-993`) y punto 11 (D15, `CLAUDE.md:1046`).
- **Cambia el alcance (§16 lo fija el dueño) → pregunta a José.** Recomendación: ampliar la lista cerrada con esos
  ficheros, nombrados uno a uno.

**A-3 · Test 7 y §7.4 dicen que la autoridad de una escritura de relaciones sale de la reserva de SU conexión, pero esa
autoridad es la barrera, y la barrera se lee siempre por la primaria.**
- Cita: §7.4 «si `DatabaseRelationsDriver` u `sqlScopeOutbox` declaran otra `connection`, lo que lean de autoridad sale
  de una reserva derivada de **esa** conexión»; test 7 «relaciones con `connection` distinta de la primaria. La
  autoridad de esa escritura sale de la reserva de **su** conexión». El propio inventario dice «Con trx, solo la
  barrera va fuera».
- Evidencia [L]: `src/relations/manager.ts:423-429`: `#assertNotFrozen` → `assertNotFrozenRow` sin conexión;
  `src/freeze.ts:152-159`: `readFreezeRow` lee `authorityClient(db)`, sin nombre de conexión → la primaria
  (`authority_client.ts:24-25`). `freeze.ts:97-101`: «No hay opción para leer por otro cliente». El resto de la
  escritura con trx va por la trx (`database_relations_driver.ts:359-375`, la profundidad de grupos en 576 y 662).
- Consecuencia: con relaciones en una conexión X ≠ primaria, la trx retiene X y la barrera pide P: **no hay atasco de
  pool en X** y la «reserva de X» no tiene nada que servir en el camino con trx. El test 7, tal como está, no observa
  nada (o mide lo contrario de lo que dice).
- Dónde sí importa D-13 [L]: en el **relevo de la outbox**. El lease abre una trx en la conexión de la outbox
  (`scope_outbox.ts:258-259` `lockClientOf`, 544 `client.transaction()`) y las lecturas del relevo (`pending`,
  `earlierPending`, `dead`, `laterApplied`, `requeue`) piden otra a la MISMA conexión (`on`, línea 407:
  `authorityClient(connection ? db : database, connection)`). Ahí sí se retiene una y se pide otra.
- Corrección: reescribir §7.4 y el test 7: la barrera, el catálogo y el SQL del freeze salen de la reserva de la
  primaria; la reserva por conexión (D-13) se aplica a las lecturas de autoridad que hacen las operaciones del motor
  sobre esa conexión fuera de la trx del llamante (relevo de la outbox con conexión propia). El test 7 pasa a ser:
  outbox con `connection` ≠ primaria, relevo con el lease tomado y el pool de esa conexión agotado ⇒ la pasada lee por
  la reserva de esa conexión. Si el relevo entra o no en la reserva lo decide antes M-1.
- **No cambia el alcance (D-13 firmada; es cómo se aplica) → aplicable sin firma**, salvo que M-1 decida que el relevo
  queda fuera; entonces D-13 no tiene ningún observable en E3b y conviene decírselo a José.

**A-4 · Si la renovación del lease del freeze no va por la reserva, la reserva rompe una simetría de la que depende el
freeze.**
- Cita: §7.1 «la barrera (y, **recomendado**, todo el SQL del freeze, lease incluido)».
- Evidencia [L]: `src/manager.ts:744-758` `#renewHeldFreeze`: si la renovación falla por la base, «Los escritores
  tampoco pueden escribir (su barrera es la misma base, fail-closed); si la caída dura más que el lease, la SIGUIENTE
  renovación toca 0 filas y marca lapsed». Hoy el pool agotado frena a la vez al renovador y a los escritores. La
  renovación usa `renewFreeze` → `freezeSql` → `authorityClient(db)` (`freeze.ts:338-345`), con el plazo por defecto
  de 5000 ms y no con `freezeTimeoutMs` (`manager.ts:748` solo pasa `{ driver }`).
- Secuencia con la reserva solo para la barrera: reconcile sostiene el freeze → ráfaga de `authorize` agota el pool
  general más que el lease (15 s por defecto) → las renovaciones vencen → el lease caduca y la pasada se marca `lapsed`
  → las escrituras, que leen la barrera por la reserva, ven el freeze caducado y entran. No se certifica en silencio
  (`report.frozen` lleva `lapsed`), pero el freeze cae por falta de pool, que es justo lo que E3b quiere evitar.
- Corrección: pasar de «recomendado» a **condición**: las cuatro sentencias del freeze (`read`, `acquire`, `renew`,
  `release`) van por la reserva de la primaria cuando está encendida. Añadir un test: pool general agotado durante más
  que el lease ⇒ la renovación sigue y el freeze no caduca.
- **No cambia el alcance (está en §7.1) → aplicable sin firma.** Conviene una línea a José: D-7 dice «solo la
  autoridad de las escrituras» y la renovación del freeze es autoridad del operador, no de una escritura.

### MEDIO

**M-1 · «lease incluido» es ambiguo: hay dos leases.**
- Cita: §7.1 «todo el SQL del freeze, lease incluido» y §7 «Operaciones propias… El lease del relevo
  (`scope_outbox.ts:523-600`)… entra en la regla N·k como "+1"».
- Evidencia [L]: el lease del freeze (`freeze.ts:338` renew) y el lease del relevo de la outbox
  (`scope_outbox.ts:534-606`) son cosas distintas. No queda dicho si las lecturas del relevo (`pending` y las demás)
  van por la reserva (decide A-3) ni si la trx del lease va por ella. Por §7.6 («no hay transacciones en la reserva»)
  la trx del lease **no** puede ir.
- Corrección: decir «lease del freeze» y fijar aparte el relevo: trx del lease por el pool de la conexión de la outbox
  (sigue siendo «+1»), lecturas del relevo por la reserva de esa conexión (si se acepta) o por el pool (y entonces la
  regla de esa conexión es pool ≥ 2 por proceso que releva).
- **Cambia el alcance si el relevo entra (D-7 dice «escrituras»; el relevo es una operación del motor) → pregunta a
  José.** Recomendación: que entre, porque es el único sitio donde D-13 tiene efecto.

**M-2 · La reserva no puede vivir «dentro de `authorityClient`» sin romper D-7, y el encargo no dice dónde vive.**
- Evidencia [E]: `authorityClient(db)` lo usan a la vez las escrituras y `authorize`:
  `readAuthzCatalogVersion` (`catalog_cache.ts:271`) y `CatalogCache.#load` (696) sirven tanto a `view()` de
  `authorize` como al de `grant`. `07-entrega.md`: «Con réplicas, cada `authorize` hace su comprobación de versión
  contra la principal (ocupa el pool de escritura)». Si `authorityClient` devolviera la reserva, `authorize` haría cola
  en ella: es la opción (ii) que §7.1 descarta.
- Lo que falta: una señal de «esto lo pide una escritura» que llegue hasta el catálogo y el freeze (parámetro
  explícito por la cadena driver → `CatalogCache` → `readAuthzCatalogVersion`, o contexto asíncrono). Las funciones
  del freeze no aceptan cliente a propósito (`freeze.ts:97-101`, 144-151): el encargo tiene que decir si esa regla de
  diseño cambia (aceptar «la reserva» pero nunca un cliente del llamante) y cómo se guarda.
- Corrección: añadir a §7 un punto 0, «la costura»: quién decide que una lectura va por la reserva (el llamante que
  escribe, nunca la función de lectura), cómo llega la señal, y que el destino final sigue pasando por
  `authorityClient(` con `mode: 'write'` (lo exige la guardia, M-3). El panel elige entre parámetro y contexto.
- **No cambia el alcance → aplicable sin firma** (lo decide el panel, como el nombre).

**M-3 · La guardia `authority.write-connection` de E3a fija el texto exacto de los sitios que E3b tiene que tocar.**
- Evidencia [E]: `tests/guard_surface.spec.ts:5510-5521` (`AUTHORITY_SITES`, lista cerrada por fichero y método) y
  5549-5594 (cada sitio tiene que contener `authorityClient(`, cada `db.connection(` tiene que llevar `mode: 'write'`,
  y no puede haber `?? db`). Los mutantes de `tests/fixtures/guard_mutants.json` llevan `find` literales que tienen que
  casar exactamente una vez, por ejemplo 8214 `"await freezeSql(driver, 'freeze.read', timeoutMs, () =>\n    authorityClient(db)\n"`,
  8250 `"  const client = options.client ?? authorityClient(db)\n"`, 8268 `"    const authority = authorityClient(db)\n"`.
  Cambiar `authorityClient(db)` en esos sitios rompe el cruce G-M (`CLAUDE.md:1006-1010`).
- Ambigüedad: §16 prohíbe cambiar asserts, pero no dice si reescribir el `find` de un mutante o añadir entradas a
  `AUTHORITY_SITES` cuenta como «cambiar un assert». El implementador lo decidirá a su manera.
- Corrección: decirlo expresamente. Propuesta: añadir mutantes y sitios nuevos está permitido; reescribir el `find` de
  un mutante existente solo si el sitio se mueve, con el mutante viejo y el nuevo en la tabla del informe; las
  expresiones regulares de `authorityViolations` no cambian.
- **No cambia el alcance si se limita a eso → aplicable sin firma**; si hiciera falta tocar `authorityViolations`,
  va con A-2 a José.

**M-4 · «Cada lectura con plazo total (`withDeadline`)»: hoy el catálogo no lo tiene, y ponérselo solo en la reserva o
también en `authorize` es una decisión que el encargo no toma.**
- Cita: §7.1 «Cada lectura con plazo total (`withDeadline`, espera del pool incluida)».
- Evidencia [L]: `catalog_cache.ts:273-278` (`readAuthzCatalogVersion` con `guardSql` solo) y 663-665 (`#sql` de la
  carga, igual). Solo el freeze lleva `withDeadline` (`freeze.ts:117-123`). Es el abierto de E3a
  (`07-entrega.md`: «MEDIO M1… la lectura de versión… no tiene deadline total»; `09-entrega.md`: «Fuera de encargo:
  … `withDeadline` en la lectura de versión»).
- Corrección: decir que E3b pone `withDeadline` en las lecturas de catálogo **que van por la reserva** (obligatorio
  para el objetivo) y preguntar aparte si también en las de `authorize` (un 503 a los 5 s en vez de una espera de
  hasta 60 s: cambia lo que ve un consumidor con la reserva apagada).
- **Lo primero no cambia el alcance. Lo segundo sí → pregunta a José.** Recomendación: solo en la reserva dentro de
  E3b (apagada = hoy, criterio 4 de los tests).

**M-5 · Test 3, segundo punto: «dos apps con bases distintas en el mismo proceso: cada una lee su barrera» no se puede
construir.**
- Evidencia [E]: `node_modules/@adonisjs/lucid/build/services/db.js`: `db` es un singleton del proceso, ligado a
  `app.booted`. `freeze.ts:152-159` lee siempre ese `db` global. Dos apps en un proceso no tienen dos barreras.
- Dónde sí hay «otro `Database»` [L]: `authority_client.ts:28-37` (el cliente inyectado de otro `Database`, ronda N1
  de E3a) y la outbox con `sqlScopeOutbox({}, otro.connection('x'))`. `tests/helpers/app.ts` ofrece
  `openScratchDatabase()` (CLAUDE.md:902).
- Corrección: cambiar por «un `Database` distinto (`openScratchDatabase()`) con una conexión del mismo nombre que la
  de origen y otra base: la reserva que se deriva de cada uno lee su base (el nombre derivado no colisiona)», más el
  caso `patch()` del mismo manager. El «segundo boot» se puede dejar como `bootApp({ reuse })` si el harness lo
  permite.
- **No cambia el alcance → aplicable sin firma.**

**M-6 · D-9 contradice la letra del invariante 6 y la del README, y el encargo no lo marca como texto pendiente.**
- Cita: firma D-9 «el árbol… por la transacción del llamante»; §12 «la regla… no incluye el árbol del consumidor».
- Evidencia [L]: `CLAUDE.md:88-89` (invariante 6): «el freeze, el catálogo, **`resolveChain`**, F-05 y `assertWrite`
  se leen por la conexión del motor ANTES de la primera sentencia por la trx». `README.md` (sección de la regla, mismo
  párrafo que precede a 209): «Through the engine's own connection, always: the authority — … `resolveChain` … (the
  suite spies on the transaction and counts zero)». `panel-trx-juez.md` 1.2 punto 3 (copiado en el encargo) pone
  `resolveChain` entre lo que «NO viaja por la trx».
- El paquete no puede «leer el árbol por la trx» por sí mismo: el resolutor es `(scope) => Promise<…>` y lo fija el
  config (`manager.ts:2837-2839`). D-9 es una receta del consumidor (E2), no código de E3b. Sin esa receta, la ráfaga
  sigue atascada con la reserva encendida (lo dice el propio test 1, rama roja).
- Corrección: (a) en «Objetivo» y en la pregunta del juez, escribir que el objetivo se cumple **con la receta D-9
  aplicada por el consumidor**; (b) el texto nuevo del invariante 6 y del README va al plan marcado «pendiente de D-10»
  y «pendiente de D-8».
- **No cambia el alcance → aplicable sin firma** (D-9 está firmada; es poner el texto donde toca).

**M-7 · El test 1 «árbol: `sqlScopeTree` leyendo por la trx» presupone una herramienta que no existe.**
- Evidencia [E]: `tests/helpers/sql_scope_tree.ts:40` `sqlScopeTree(db: Database)` lee con `db.from(...)`
  (nodeOfRow, 30-37). No admite un cliente por llamada. Con N trx concurrentes, cada `resolveChain` tiene que dar con
  SU trx: hace falta contexto asíncrono en el test (o un manager por trx), y el encargo no lo dice.
- Corrección: decir cómo: una variante del helper que tome el cliente de un `AsyncLocalStorage` del test (que es
  también la forma de la receta D-9 que E2 dará al consumidor), o un `nodeOf` que reciba el cliente. Es código de
  test, no de `src/`.
- **No cambia el alcance → aplicable sin firma.**

### BAJO

**B-1 · Promesa por cliente: se pierde la carga única y aparecen escrituras desordenadas de `#view`.**
- Evidencia [L]: hoy `#reload` serializa las cargas (`catalog_cache.ts:631-638`) y `#load` escribe `#view`/`#version`
  sin comparar (706-711). Con dos promesas (general y reserva) pueden ir dos cargas a la vez y la más lenta (versión
  vieja) sobrescribe a la nueva. Con `'always'` la siguiente pregunta lo corrige; con `{ everyMs }` se sirve la vieja
  hasta una ventana. Además, si `authorize` se suma a la carga de una escritura, `authorize` espera a la reserva (D-7 a
  medias).
- Corrección: pedir al auditor ese caso; condición: `#load` no instala una foto de versión menor que la instalada.

**B-2 · `:memory:`: la lista cerrada mira `filename`, y `libsql` no usa `filename`.**
- Evidencia [E]: `node_modules/@adonisjs/lucid/build/src/connection/index.js:143-147` (`libsql` → `LibSQLClient`,
  config con `url`). Además `getWriteConfig()` sin réplicas devuelve **el mismo objeto** `this.config` (138-149):
  derivar la reserva tiene que copiarlo, no mutarlo.
- Corrección: la lista cubre `connection.filename` y `connection.url` (o se declara qué clientes SQLite se soportan) y
  se exige copia profunda de `pool`.

**B-3 · Hash de la config en el nombre: la config lleva la contraseña.**
- Evidencia [L]: los nombres de conexión de Lucid salen en logs y eventos (`ConnectionLogger` con `this.name`,
  `index.js:228`). Un hash truncado y sin sal de una config conocida menos la contraseña se puede atacar sin conexión.
  `JSON.stringify` tampoco distingue configs con `connection` dinámica (una función).
- Corrección: identidad del objeto `Connection` de origen (un `WeakMap`) más un contador en el nombre, o un hash con
  sal de proceso. Lo decide el panel; dejarlo como riesgo para el auditor.

**B-4 · La regla «+1 por proceso que releva» no vale en SQLite.**
- Evidencia [L]: `scope_outbox.ts:538-542`: en SQLite el lease es de proceso y no retiene conexión.
- Corrección: «+1 en PG/MySQL, sobre el pool de la conexión de la outbox».

**B-5 · `max_connections` solo de PG.**
- Cita: §7.8 «(100 en PG, menos 3 reservadas)». MySQL 8.4 trae 151 por defecto. Añadir la cifra de MySQL, más los
  pools de réplica si los hay.

**B-6 · El modelo del test 1 vive en otro repo y mide otra cosa.**
- Cita: «modelo: `api-loco-base/tests/requests/organizations.rs:1570`». Existe [E] (`simultaneous_org_creations_do_not_starve_the_chassis_pool`,
  6 altas con pool 2), pero la sesión de la nube puede no tenerlo, y lo cura aplazando el rastro (D-3), no con una
  reserva. Copiar al encargo las 10 líneas que importan (N > pool, plazo, 0 errores).

**B-7 · Las cifras de partida no son de la punta.**
- Evidencia [E]: `08-ronda-A1.md`: tras `e520537` «Las suites completas de sqlite-file, pg y mysql NO se repitieron»,
  y la primera pasada de mysql sacó además F-05, R-17, B3 y R-15. Además `09-entrega.md` no da los omitidos (24).
- Corrección: en Fase 0, «deben cuadrar» → «se comparan con `08-ronda-A1.md`; P13 es intermitente y mysql puede
  sacar F-05/R-17/B3/R-15 en la primera pasada: repetir una vez antes de declarar diferencia».

---

## 2. Tabla A · relocalización de líneas (de `7823eeb` a `3564e4c`)

Método [E]: `difflib.SequenceMatcher` sobre `git show 7823eeb:<f>` y `HEAD:<f>`, más `grep -n` en la punta.
Ficheros **sin cambios** entre las dos puntas [E `git diff --quiet`]: `openfga_driver.ts`, `database_relations_driver.ts`,
`relations/manager.ts`, `memoize_ancestors.ts`, `shared/transaction_guard.ts`, `catalog/catalog.ts`, `openfga_facts.ts`,
`relations_config_store.ts`, `README.md:209`, `tests/freeze.spec.ts`. Ahí la línea es la misma.

| Cita del encargo | Línea en `3564e4c` | ¿Sigue siendo cierto? |
|---|---|---|
| `src/freeze.ts:107-122` (§0, pool sin contar) | 109-123 (doc 109-116, `freezeSql` 117-123) | Sí |
| `freeze.ts:148-155` `readFreezeRow` | 152-159 (lee `authorityClient(db)` en 155) | Sí; matiz: ahora por la conexión de escritura (E3a) |
| `freeze.ts:187-195` `assertNotFrozenRow` | 191-199 | Sí |
| `freeze.ts:116-122` `freezeSql` con `withDeadline` | 117-123 | Sí |
| acquire 262 / renew 337 / release 375 | 266 / 341 / 379 (las tres `authorityClient(db)`) | Sí (UPDATE sueltos) |
| `manager.ts:986-1004` `#assertNotFrozen` | 993-1011 | Sí |
| `#writeOptions` 2781-2794 | 2788-2801 | Sí |
| relevo 1291 y 1604 | 1298 y 1611 | Sí |
| requeue 1992 | 1999 | Sí |
| prune-orphans 3818 y 3901 | 3838 y 3921 | Sí |
| delegación 3928 | 3948 (dentro de `#requireActor`, 3947) | Sí |
| `relations/manager.ts:423`; relate 440, unrelate 466, deny 557, removeDeny 582, purgeObject 704, purgeSubject 722 | iguales | Sí; matiz: la barrera lee la **primaria**, no la conexión de relaciones (A-3) |
| `catalog_cache.ts` versión ~268 | `readAuthzCatalogVersion` 266-284, cliente en 271 | Sí; matiz: `authorityClient(db)` y solo `guardSql`, sin `withDeadline` (M-4) |
| carga 690-699 | `#load` 686-713; `authorityClient` 696; consultas 697-705 | Sí |
| `view()` 589-601 | 592-604 | Sí |
| `freshView()` 615-625 | 618-628 | **Matiz**: espera `#loading` en 619 (A-1) |
| `readLocalRoles` 363 y 379 | función 359; consultas 366 y 382 | Sí |
| `database_driver.ts` grant 844-860 | 872-891 (función 872-955) | Sí |
| `knownScope` 854 / `catalog.view` 856 | 882 / 884 | Sí; matiz: `view()`, no `freshView()` |
| revoke 952-970; `freshView` 964; `canonicalTargets` 969 | 980-998; `writeCatalog()`→`freshView` 992; 997 | Sí |
| deny 1017-1022; 1019; 1021 | 1045-1050; `findPermission`→`view()` 1047; `knownScope` 1049 | Sí |
| removeDeny 1061-1068; 1063; 1067 | 1089-1096; 1091; 1095 | Sí |
| `#assertWithin` 2861 | 2868 | Sí |
| `#resolvedRoles` 3285-3310 | 3298-3323 | Sí; matiz: el catálogo va por `#catalogFor(driver).view()` (3305), que la reserva también tiene que cubrir |
| `writer()` 711-724 | 737-752 (`assertCallerTransaction` en 750) | Sí; matiz: sin trx devuelve `authorityClient(db)` (740), E3a |
| `#connection()` 287-289 | 287-289 | Sí |
| `#ownerConnection` 338-341 | 340-342 (doc 340, función 341) | Sí (la cita ya iba desplazada 1-2 líneas en `7823eeb`) |
| `#assertGroupNesting` ~570-600 | 576 (llamada desde 662) | Sí |
| `#resolveEdge` 3000-3014 | 3006-3022 (árbol en 3018 y 3021) | Sí |
| `attached` 1056, `moved` 1095, `detached` 1140 | 1063, 1102, 1147 (`canonicalScopeTargets` en 1175) | Sí |
| `openfga_driver.ts` 2643, 2918, 3261 | iguales | Sí (`db.from` en dual: con réplicas, la réplica; E3a no toca openfga) |
| `CALLER_TRX_READS` `tests/guard_surface.spec.ts:5303` | 5306 (uso en 5438-5440) | Sí |
| `assertCallerTransaction` `src/shared/transaction_guard.ts:57-106` | 57-106 | Sí; matiz: compara por nombre (`trx.connectionName !== owner.connection`, 97) |
| `purgeScope` 1371-1393 | 1410-1432 (función desde 1405) | Sí (nada por `db` dentro de la trx, 1415-1430) |
| `purgeRole` 1405-1424 | 1444-1464 | Sí; matiz: la existencia ya va por `authorityClient(db)` (1447), antes de la trx |
| `syncAuthzCatalog` `catalog.ts:295` | `src/catalog/catalog.ts:295` | Sí (la ruta es `src/catalog/catalog.ts`) |
| `#writeCatalog` 3481, 3613, 4326 | 3500, 3632, definición 4347 | Sí: dentro de `fn` solo `trx` y `#assertNoRoleCollision(…, 'sin-árbol')`, que no consulta (4237-4260) |
| `relate` sin trx 697 | 697 | Sí |
| `relations_config_store.ts:128-146` | igual | Sí (lee por la `trx`) |
| lease `scope_outbox.ts:523-600` | doc 523-533, `acquire` 534-606 | Sí; matiz: en SQLite no retiene conexión (B-4) |
| `scope_outbox.ts:538` | 544 (`client.transaction()`) | Sí |
| `withSourceSnapshot` `openfga_driver.ts:3756-3778` | 3756-3781 | Ver respuesta B |
| §13 `openfga_driver.ts:3640-3778` | `readSourceFacts` 3638-3710 + `withSourceSnapshot` 3756-3781 | Ver respuesta B |
| `#notify` `manager.ts:4782` | 4807 | Sí |
| `memoizeAncestors` `src/memoize_ancestors.ts:25` | función en 23 (25 es su cuerpo) | Sí |
| `#freshResolver` `manager.ts:2830` | 2837 | Sí |
| `withChainResolver` `:1037` | 1044 | Sí |
| `hierarchicalScopeResolver` (sin línea) | `src/hierarchical_resolver.ts:62` | — |
| `SCOPE_OUTBOX_UNSCOPED_LOCK_RETIRED_IN` `scope_outbox.ts:235` | 236 (`'2.6.0-alpha.0'`); test R2-01 en `tests/rotacion2_cierre.spec.ts:197-199` | Sí: con 2.6.0 cambia el cerrojo que se toma |
| candado `'openfga@2.5'` `openfga_facts.ts:1345` | 1345 (`OPENFGA_EXPERIMENTAL_TOKEN`) | Sí |
| `README.md:209` | 209 | Sí; matiz: el párrafo anterior ya dice que con réplicas el pool que cuenta es el de `replicas.write` (E3a) |
| `tests/freeze.spec.ts:787-960` | igual | Sí |
| panel: `manager.ts:663-670` (cita histórica) | 670-677 (doc del freeze durable) | No aplica: el atajo ya no existe |
| Lucid `connection/manager.js:84-91` | `add()` 84, `if (this.has(…)) return` 89-91 [E] | Sí |
| Lucid `connection/index.js:137` | `getWriteConfig()` 137-170 [E] | Sí; matiz: sin réplicas devuelve el MISMO objeto de config (138-149) y con réplicas ya quita `replicas` (151) (B-2) |
| knex: plazo corto de la reserva | `knex/lib/client.js:253-265` [E]: gana el MENOR entre `acquireConnectionTimeout` y `pool.acquireTimeoutMillis` | Sí: `pool.acquireTimeoutMillis` corto funciona |

---

## 3. Respuesta B · `withSourceSnapshot`: ¿algo dentro de `fn` lee por `db` con la trx abierta?

**No.** [L, con las líneas leídas en la punta; el fichero no cambió desde `7823eeb`.] Dentro de `fn` toda consulta va
por el `client` que recibe (la trx del snapshot), y lo demás es síncrono y en memoria.

Lo que ejecuta `fn` (`openfga_driver.ts:3651-3709`):
1. `this.eachRow(client, 'reconcile.assignments', …)` y `this.eachRow(client, 'reconcile.denies', …)`. `eachRow`
   (3981-3998) construye cada página con `build(client)` y la ejecuta con `this.sql` (`guardSql`, sin conexión
   propia). No tiene `client` por defecto: «el parámetro es obligatorio y no tiene default» (3974-3980).
2. Los manejadores de fila son **síncronos** (`handle: (row) => void`, 3986), y no se esperan:
   - `wantAssignment` (3901-3944): `catalog.roleByUuid`, `this.fgaSubject`, `declaredRoleAt` sobre la `CatalogView` ya
     cargada (síncronos); `ctx.chainOf` / `ctx.want` / `ctx.discard` / `ctx.note`.
   - `wantDeny` (3946-3967): `ctx.usable`, `ctx.chainOf`, `ctx.want`; `catalog.permissionSlug` en 3690.
3. El contexto `factsCtx` (3333) es de cierres en memoria: `chainOf` (3288-3306) recorre el mapa `parentOf` ya leído
   **antes** del snapshot (`readSourceTree`, 3285); `want`/`note`/`discard` llenan mapas (3224-3260); `usable`
   consulta `publishable`, leído antes (3269-3270).

Lo que lee por `db` en esa operación va **fuera** de la trx:
- antes de abrirla: `this.writeCatalog()` (catálogo, 3215), `readCatalogProjectionSnapshot(db, …)` (3261),
  `readSourceTree` (3285), `sqlExpiryCodec(db.connection())` (3644, solo decide el dialecto: `sql_expiry.ts:144-146`
  no consulta) e `isSqliteDialect(db.connection())` (3757, tampoco);
- después de cerrarla: el resto del reconcile.

Por tanto el reconcile de openfga **retiene una conexión y no pide otra** dentro de su propia cadena: no se bloquea
solo. Dos matices que no responde la pregunta, pero afectan a E3b:
- **Concurrente, no anidado:** mientras dura el snapshot, el reconcile sostiene un freeze cuyo lease renueva un
  temporizador (`manager.ts:731`, `#renewHeldFreeze` 744-758) por el pool. Con pool 1 la renovación no consigue
  conexión mientras dura el snapshot. No es «`fn` lee por `db`», pero es «retiene y alguien de la misma operación
  pide»: ver A-4.
- Con réplicas, `db.transaction` de Lucid va siempre por el cliente de escritura, así que el snapshot no lee la
  réplica [L].

---

## 4. Respuesta C · qué cambió E3a y cómo afecta al diseño de E3b

### Qué es `authorityClient`
`src/shared/authority_client.ts:21-39` [L]. Es el punto de paso único de «la autoridad, siempre de la conexión de
ESCRITURA»:
- con un `Database` (`connection()` existe): `db.connection(nombre ?? primaryConnectionName, { mode: 'write' })`
  (23-25);
- con un `QueryClient` inyectado en `'dual'` que no es trx: el de escritura de la misma conexión cruda, del `db`
  global si es la suya o `new QueryClient('write', …)` si viene de otro `Database` (29-36);
- cualquier otra cosa (un trx del llamante, un doble sin `connection()`) se devuelve tal cual (38).
- **No es otro pool.** Sin réplicas, `readClient === client`: el mismo knex y el mismo pool que el `db` en dual
  (comentario 13-14). Con réplicas, el pool de `replicas.write`.
- Con una transacción global de Lucid abierta, Lucid devuelve esa transacción con cualquier `mode` (comentario 14-15):
  hoy, bajo `beginGlobalTransaction`, la autoridad lee por la trx global. Con una reserva (otra conexión con nombre) eso
  deja de pasar: confirma el punto 7 de §7.

### Quién lo usa [E `grep -n authorityClient`]
- Freeze: `freeze.ts:155, 266, 341, 379` (read/acquire/renew/release).
- Catálogo: `catalog_cache.ts:271` (versión), `366/382` (`readLocalRoles`), `696` (`#load`).
- Driver `database`: `writer()` sin trx (740); `factsFrom(true)` (400, solo la delegación con `{ authority: true }`);
  existencia de `purgeRole` (1447); `countRoleAssignments` (1483); destino de `reconcile --to=database` (1844).
- Outbox: `on` (`scope_outbox.ts:407`) para `pending`, `earlierPending`, `dead`, `laterApplied`, `requeue`.
- `sqlDescendantsOf` con `authority: true` (`sql_descendants.ts:152`).
- El puerto gana `{ authority?: boolean }` en `rolesInChain`, `listDenies`, `readSnapshot` y en el resolutor de
  descendientes (`types.ts` 552-559, 699-711, 725-733, 1724-1731); solo lo pasa la delegación de roles locales.
- Lo fija la guardia `authority.write-connection` (`tests/guard_surface.spec.ts:5492-5605`, manifiesto en
  `guard_mutants.json` 8193-8440).

### ¿Sigue encajando §7 (puntos 1 a 8)?

| Punto | ¿Encaja? | Qué cambia |
|---|---|---|
| 1 · Qué va por la reserva | Sí, con una reformulación | La reserva no puede ser «lo que devuelve `authorityClient`»: `authorize` también pasa por él (catálogo, M-2). Tiene que ser «`authorityClient` sobre la conexión de la reserva, pedido solo desde una escritura». La renovación del freeze tiene que entrar (A-4). |
| 2 · Condición del catálogo | Sí, corregido | Quitar la alternativa `freshView()` (A-1); vigilar la carga doble (B-1). |
| 3 · Derivación | Sí | `getWriteConfig()` ya es lo que usa Lucid para el cliente de escritura (`index.js:228`), así que la reserva hereda lo mismo que hoy usa `authorityClient` con réplicas: coherente con E3a. «Consultas con `mode: 'write'`» es además lo que exige la guardia de E3a para cualquier `db.connection(` en un sitio de autoridad (M-3). Copiar la config, no mutarla (B-2). |
| 4 · Una reserva por conexión | Encaja mal tal como está escrito | La barrera no tiene conexión propia: va a la primaria (A-3). D-13 solo tiene efecto en la outbox con conexión propia (relevo). |
| 5 · Costura y contrato | Encaja, con dos avisos | (a) Nombre: E3a ya usa `authority` para «conexión de escritura» (`{ authority?: boolean }` en el puerto). Una opción de config `authority: { reservedPool }` y una capacidad `reservedAuthority` invitan a confundir «leer de la principal» con «leer de la reserva». Recomiendo un nombre sin `authority` a secas (decisión del panel, §10). (b) Los asserts de cuenta (A-2). |
| 6 · No se bloquea sola | Sí | La delegación (`{ authority: true }`) no admite `{ transaction }` (`manager.ts:610-612`), así que no entra en la ráfaga: sus lecturas de hechos siguen por `authorityClient` del pool general, sin reserva. Conviene decirlo para que el panel no las meta. |
| 7 · Por motor | Sí | Matiz `beginGlobalTransaction`: hoy la autoridad ve la trx global y con la reserva no (arriba). Si un consumidor siembra el catálogo dentro de una trx global y enciende la reserva, la reserva no ve la fila de versión ⇒ 503 «migración no aplicada». Documentarlo así, con la letra del error. |
| 8 · Coste | Sí | Con réplicas, la reserva suma al pool de `replicas.write`, no al de la réplica. |

### Lo que `09-entrega.md` deja abierto y si E3b lo toca
- **B2** (caso de contrato para el parámetro `authority` en drivers de terceros, `08-ronda-A1.md`): E3b **no** lo
  necesita para su objetivo, pero añade un par de capacidad en el mismo sitio (`src/testing/*`) y tocará las mismas
  cuentas literales (A-2). Meterlo en E3b amplía el alcance: **pregunta a José**, recomendación «no; entra en la misma
  ronda de cuentas si él lo quiere».
- **`withDeadline` en la lectura de versión** (M1 de E3a): E3b lo **toca necesariamente** en el camino de la reserva
  (§7.1). En el camino de `authorize`, es la pregunta de M-4.
- **`CLAUDE.md` con réplicas** (invariante 14, firmas del puerto, línea 44): E3b añade texto al mismo invariante 14
  (la fila del freeze por la reserva). Todo va al plan como «pendiente de D-10».

---

## 5. Lo que no pude revisar

- **Nada ejecutado:** ni suites, ni la ráfaga, ni el evento `query` de knex. Todo lo de comportamiento es [L].
- El chasis (`config/authorization.ts`, `authz_unit.ts`, `role_assignment_policy.ts`, `db_pool_contract.spec.ts`):
  no están en este árbol (§13 punto 2 sigue abierto). La línea 1570 del modelo en `api-loco-base` sí existe [E].
- `.claude/contexto/` (`decisiones-dueno-2026-08-28.md`, `panel-trx-juez.md`, `l1-informe.md`): solo los fragmentos
  copiados en el encargo.
- `tests/replicas_authority.spec.ts` (683 líneas, E3a): no lo leí entero. Es el armazón natural del test 3, tercer
  punto («réplica de lectura sin freeze: la reserva no la usa») y el encargo no lo cita.
- El cuerpo completo de `CALLER_TRX_READS` y de `freeze.spec.ts:787-960`: solo comprobé que existen y dónde están.
- Lo que hace knex con `pool.min: 0` en `sqlite3`/`better-sqlite3` (valores por defecto del dialecto) y el
  `afterCreate` real de un consumidor.
- Si `db.manager.closeAll()` y los health checks de Lucid recorren también una conexión añadida en caliente (la
  reserva): afecta al cierre limpio de los tests (`harness_cleanup`). Queda para el auditor.

---

## 6. Qué hizo el coordinador con esta revisión

**Aplicado sin firma** (no cambia el alcance; el panel recibe el encargo con estas correcciones):
- A-1 → la condición del catálogo queda solo como «promesa por cliente»; la alternativa `freshView()` se retira.
- A-3 → §7.4 y el test 7 se reformulan: barrera, catálogo y SQL del freeze salen de la reserva de la primaria; D-13
  se observa en el relevo de la outbox con conexión propia.
- A-4 → «todo el SQL del freeze por la reserva» pasa de recomendado a condición, con su test (el freeze no caduca con
  el pool general agotado).
- M-2 → el panel fija la costura: quién decide que una lectura va por la reserva y cómo llega la señal.
- M-3 → se permite añadir sitios y mutantes a la guardia `authority.write-connection`; reescribir el `find` de un
  mutante existente solo si el sitio se mueve, declarado en el informe.
- M-5, M-6, M-7 y B-1 a B-7 → pasan al panel como correcciones del encargo.
- B-7 → la línea base se compara con `08-ronda-A1.md`, no con las cifras resumidas.

**No aplicado; va a preguntas para José** (cambia el alcance):
- A-2 → la capacidad nueva obliga a mover cuentas literales de tests que §16 no deja tocar.
- M-1 → si las lecturas del relevo de la outbox entran en la reserva.
- M-4 (segunda parte) → plazo total también en el catálogo de `authorize`.
- B2 de E3a → si entra en la misma versión.
