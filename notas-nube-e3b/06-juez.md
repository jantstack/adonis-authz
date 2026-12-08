# 06 · Juez del panel E3b (fase 4)

**No hay ningún 🔴 sin mitigar.** El único 🟠 (A1 del auditor: si la reserva se identifica por un hash de la config, puede
leer otra base u otro esquema, y eso abre un bypass del freeze) queda cerrado por la condición 1. Hay que añadirle dos
cosas que encontré leyendo el código y que ningún panelista puso: el origen de la reserva se lee de nuevo en cada uso
(`db.primaryConnectionName`), y se comprueba que el nodo de Lucid sigue siendo el mismo.

- **Papel:** juez. **Modelo:** opus (Claude Opus 5.5, `claude-opus-5-5`). Fecha: 2026-12-08.
- **Punta leída:** `/home/user/adonis-authz`, HEAD `bf76618` (solo notas encima de la punta de código `3564e4c`), Lucid
  22.4.2, knex 3.3.0 y tarn de `node_modules/`.
- **Material:** el encargo (líneas 1-720), `01-revision-del-encargo.md`, `02-medidas.md`, y las posturas
  `03-analista.md`, `04-auditor.md` y `05-tester.md`, leídas enteras.
- **Qué hice:** no ejecuté tests. Solo leí código (Read, grep, sed) y corrí un script de Python que lee
  `tests/fixtures/guard_mutants.json`. Todo lo que afirmo es **[L]** salvo que diga otra cosa. **[M]** significa medido
  en la fase 2.

---

## Veredicto

**Recomendación:** el plan del analista (§7 tal como lo deja `03-analista.md`), con los injertos de abajo.
**Puntuación: 80/100.** La alternativa más cercana es el mismo plan **sin la capacidad D15** (77,5). La diferencia está
en la regla 1 y la regla 11 del paquete: toda feature nueva entra como caso del contrato, y toda capacidad nueva entra con
su par (`CLAUDE.md:991-993` y `:1046`). Por eso A-2 es una decisión real del dueño.

**Por qué gana.** Es lo mínimo que cubre lo que se midió. En las tres operaciones medidas, el paquete pide una sola
conexión fuera de la trx a la vez (k = 1) [M]. En `relate` y `scopes.*` basta con llevar la barrera a la reserva. En
`grant` hay que llevar la barrera y el catálogo. `authorize` no puede llegar a la reserva, porque los caminos de lectura no
reciben el carril. Y con la opción apagada no cambia nada.

**Injertos de las otras posturas:**
- *Del auditor:*
  - la reserva se identifica por referencia, no por hash (A1, B1 y B9);
  - el plazo de espera de la reserva es **estrictamente menor** que el plazo total de la lectura (M6);
  - con la opción apagada, el catálogo mantiene una sola ranura de promesas (M2);
  - una carga del catálogo no instala una foto más vieja que la que ya hay, ni reinicia la ventana (M3);
  - la ranura de escritura conserva la regla O-6 (M4);
  - si la derivación falla, es 500 antes de `guardSql`, sin ningún camino alternativo (B5);
  - la lista de `:memory:` pasa a ser una lista blanca (B2);
  - el helper nuevo entra en `AUTHORITY_SITES` (B7);
  - en la config de la reserva, el `pool` del consumidor va primero y los valores de la reserva después (B8).
- *Del tester:*
  - el test inverso de D-7 es obligatorio (C1.3);
  - antes de tocar `src/` se saca una foto del comportamiento de hoy, para probar «apagada = hoy» (§3);
  - la ráfaga en sqlite-file se hace en serie (T-A3);
  - cada mutante tiene que poder morir en las dos piernas del corredor, o se declara como mutante manual (T-A4);
  - la batería de «no retiene y pide» incluye el hook `onWrite` y `requireWithin` (C6.1);
  - casos C1.4 (plazos), C1.5 (renovación), C2.1-C2.6 (catálogo), C5.2 (cara `false`) y C8.2 (cierre limpio);
  - la lista exacta de 13 asserts de A-2.
- *Del juez* (lectura de código):
  - el origen se lee de nuevo en cada uso;
  - además del objeto de config, se compara el nodo de Lucid;
  - el plazo de la reserva se compara también con el de las tres sentencias del lease, que no es `freezeTimeoutMs`;
  - dónde viven los mutantes, dadas las reglas del corredor.

**Condición para proceder:**
- **A-2 necesita la firma de José**, con la lista cerrada de §6 de esta acta.
- **Sin esa firma**, la implementación entrega C1-C4 y para. Eso cura `relate` y `scopes.*`, pero **no** cura
  `grant`/`revoke`/`deny`/`removeDeny`, y se declara así.
- Lo demás no bloquea.

---

## 1. Criterios (fijados antes de puntuar)

Uso los que trae el papel por defecto; el usuario no dio otros.

| Criterio | Peso | Qué mide aquí |
|---|---|---|
| Seguridad | 30 | 🔴/🟠 del auditor que quedan abiertos: un bypass del freeze, una autoridad leída por la trx, una reserva que lee otra base, un camino alternativo silencioso |
| Compatibilidad con el contrato | 25 | Si con la opción apagada todo sigue igual, cuántos asserts se mueven por §16, si rompe algo para drivers de terceros, y las reglas 1 y 11 del paquete |
| Verificabilidad | 20 | El veredicto del tester: si los tests se pueden construir, en qué motores, y si los mutantes mueren en el corredor |
| Coste y deuda | 15 | Superficie nueva, ficheros que toca, mantenimiento |
| Reversibilidad | 10 | Si se puede deshacer sin hacer una major ni migrar datos |

## 2. Tabla de puntuación (la propuesta completa)

| Criterio (peso) | §7 literal (hash, 500 ante `patch()`, capacidad en los dos puertos) | Plan del analista tal cual | Plan del analista + injertos (**recomendado**) | El mismo plan sin capacidad D15 (si A-2 = no) | Nota |
|---|---|---|---|---|---|
| Seguridad (30) | 4 | 7 | 9 | 9 | §7: el hash no ve las funciones de la config, así que A1 sigue abierto [E del auditor]. Analista: deja abiertos M2, M3 parcial y M6 (permite plazo igual), y que el origen cambie de nombre |
| Contrato (25) | 5 | 7 | 8 | 6 | §7: 20 asserts o más, y una cara en relaciones que no observa nada. El analista se queda corto: no cuenta `openfga_facts.spec.ts:3346`. Sin capacidad: no se mueve ningún assert, pero choca con las reglas 1 y 11 y el manager queda atado a un driver concreto |
| Verificabilidad (20) | 5 | 6 | 8 | 6 | §7: los tests 1 (sqlite-file), 3b y 4 no se pueden construir. Analista: mutantes que el corredor no puede ejecutar (T-A4) y «apagada = hoy» sin foto previa |
| Coste (15) | 6 | 7 | 6 | 9 | Los injertos añaden tests, no superficie |
| Reversibilidad (10) | 7 | 8 | 8 | 10 | Una clave de capacidad no se quita sin una major. La opción apagada sí se retira sin coste |
| **Total** | **50,5** | **69** | **80** | **77,5** | |

## 3. Puntuación por punto en disputa

Doy solo el total ponderado; el detalle de cada criterio va en la línea de motivo.

| Punto | Alternativas (total) | Gana |
|---|---|---|
| a · Identidad | hash de la config (59) · contador sin comprobar identidad (64) · referencia al objeto en un `WeakMap` (82,5) | referencia |
| b · `patch()` | re-derivar (85) · 500 `E_AUTHZ_CONFIG` (82,5) | re-derivar, por disponibilidad. Los dos cierran el agujero si la identidad es por referencia |
| c · Costura | `AsyncLocalStorage` (55) · objeto marcado como parámetro interno (84) | objeto marcado |
| d · Catálogo | un memo y una promesa para todos (40: no cura `grant`) · dos carriles siempre (70: rompe «apagada = hoy», M2) · dos carriles solo con la opción encendida, instalación monótona y O-6 (84) | el último |
| e · Plazo de espera de la reserva | igual al plazo total (72) · estrictamente menor (85) | menor |
| f · M-1 (relevo de la outbox) | dentro de E3b (66) · fuera (80) | fuera |
| g · Capacidad | en los dos puertos (60) · solo en roles (80) · ninguna (77,5) | solo en roles |
| i · D-4 | 4 (70: nada lo mide) · 2, y la puerta de caudal decide entre 2 y 4 (80) | 2 + puerta |

---

## 4. Contradicciones, resueltas leyendo el código

### a. Identidad de la reserva

**Qué dice cada uno:**
- §7.3: nombre más un hash de la config.
- Analista: contador más un `WeakMap` cuya clave es el objeto de config de origen.
- Auditor: `WeakMap` por `ConnectionManager`, comparando por identidad.

**Qué hace Lucid de verdad:**
- **`patch()`.** Guarda la conexión vieja en `orphanConnections`, la desconecta, pone `connection.config = config` y borra
  `connection.connection`. **El nodo del `Map` es el mismo; el objeto `config` es el que se le pase**
  (`node_modules/@adonisjs/lucid/build/src/connection/manager.js:123-151`). Un hash no detecta un `patch()` que solo
  cambia `pool.afterCreate`: el auditor lo comprobó ejecutando y saca el mismo hash para `tenant_a` y `tenant_b`
  (`04-auditor.md`). La identidad del objeto sí lo detecta, **salvo** que el consumidor mute el mismo objeto y lo pase
  otra vez a `patch()`. Eso queda como riesgo declarado.
- **`release` seguido de `add`.** `release` borra el nodo del `Map` (`manager.js:201-208`). `add` crea un nodo nuevo
  con la config nueva (`:84-98`). Comparar **el nodo** (`db.manager.get(origen) === nodoCapturado`) lo detecta aunque
  se reutilice el mismo objeto de config.
- **Otro `Database`.** La barrera y el catálogo leen siempre el `db` global (`src/freeze.ts:155`;
  `src/shared/authority_client.ts:23-25`). Otro `Database` solo importa en la outbox, y M-1 la deja fuera. Con un
  `WeakMap` por `ConnectionManager` no se puede cruzar nada.
- **`manager.add()` con un nombre que ya existe** no hace nada (`manager.js:89-91`). Un nombre fijo, o uno que
  coincida con una conexión del consumidor, reutilizaría la reserva de otra base. Defensa: un contador, y subirlo si
  `db.manager.has(nombre)`.
- **Hallazgo del juez:** `db.primaryConnectionName` se puede reasignar. Los tests lo hacen
  (`tests/replicas_authority.spec.ts:82`, el montaje `withReplica`). `authorityClient` lo lee en cada llamada
  (`authority_client.ts:24`). Si la reserva se quedara con el nombre de origen que tenía al derivarse, tras ese cambio la
  barrera leería la primaria **vieja** y la escritura iría a la nueva. Sería un bypass del freeze en ese escenario.

**Veredicto:**
- La identidad es `WeakMap<ConnectionManager, Map<origen, entrada>>`, y cada entrada guarda el nodo y el objeto de
  config tal como estaban al derivar.
- En **cada uso** se comprueba lo siguiente:
  1. el origen es `db.primaryConnectionName` leído en ese momento;
  2. `db.manager.get(origen)` es exactamente el nodo guardado;
  3. `nodo.config` es exactamente el objeto guardado.
- Si algo no coincide, se re-deriva (ver b).
- El nombre es `<origen>~authz-write-authority~<n>`. No lleva hash, ni contraseña, ni nada de la config.
- La clave dentro de la entrada incluye `(max, acquireTimeoutMs)`. Dos tamaños distintos dan dos reservas y un aviso,
  como propone el analista. La alternativa del auditor (B4, un 500) obligaría a dar a los tests una forma de vaciar el
  registro.

### b. `patch()` sobre la conexión de origen, y el error de derivación

**Qué dice cada uno:** el analista quiere re-derivar; §7.3 dice 500; el auditor (B9) acepta re-derivar si se suelta la
reserva vieja.

**Veredicto: se re-deriva.**
- Se crea una reserva nueva sobre la config vigente y la vieja se cierra con `close(nombre, true)`, sin esperar.
- La reserva re-derivada lee la misma base que la primaria vigente, que es justo lo que la comprobación quiere asegurar.
- Un 500 dejaría todas las escrituras en 500 hasta reiniciar el proceso después de un `patch()` legítimo.
- Si el origen ya no existe (`release`), es 500 `E_AUTHZ_CONFIG`.

**Sobre el error de derivación (B5).** Comprobé que `guardSql` deja pasar sin cambios cualquier error con un código
`E_AUTHZ_*` (`src/shared/backend_guard.ts:30-32` y `:362`). Por tanto, un `AuthorizationConfigError` lanzado dentro de
`fn` ya sale como 500. Lo que **sí** saldría como 503 reintentable es el error crudo de Lucid `E_UNMANAGED_DB_CONNECTION`
(`manager.js:102-106`, clasificado como `AuthorizationBackendError`).

**Condición:**
- El nombre de la reserva se resuelve y se valida (`has`) **antes** de `freezeSql`/`guardSql`. Cualquier fallo es 500
  `E_AUTHZ_CONFIG`.
- No hay ningún camino alternativo: ni el pool general, ni la trx del llamante.
- Mutante: «si falla la reserva, usar el pool general» ⇒ el test sale rojo.

### c. La costura

**Qué pide cada uno:**
- Analista: un parámetro interno explícito, que es un objeto marcado `WriteAuthorityPool`.
- Auditor (B10): la señal es un booleano o un enum, nunca un cliente.
- Tester: el test inverso de D-7.

**¿Son compatibles?** Sí. El objeto del analista no es un cliente:
- tiene constructor privado y marca;
- solo lo crea el paquete a partir de la config `{ max, acquireTimeoutMs? }`;
- en el último paso se convierte en un **nombre** de conexión dentro de `authorityClient(db, writeLane(lane))`
  (`authority_client.ts:23-25`, sin cambios).

Por eso cumple la intención de B10: ningún cliente inyectado puede llegar a la reserva. Y lleva lo que un booleano no
puede llevar, que es el tamaño y la identidad.

**La forma que queda:**
1. `FreezeSqlOptions.lane?: WriteAuthorityPool`. Las funciones del freeze no se exportan (comprobado:
   `index.ts:29-47` solo exporta el catálogo). El docblock de `freeze.ts:97-101` mantiene su letra.
2. En `CatalogCache`, dos métodos con clave `Symbol` que no se reexporta (`[WRITE_VIEW](lane)` y
   `[WRITE_FRESH_VIEW](lane)`). `view()` y `freshView()` no cambian de firma.
   - La versión se lee con `readAuthzCatalogVersion({ client })`. El paquete construye ese cliente con el nombre de la
     reserva y lo envuelve en `withDeadline`.
   - La línea `options.client ?? authorityClient(db)` (`catalog_cache.ts:271`) **no cambia**. Así se mantienen el
     anclaje `guard_surface.spec.ts:5628` y el `find` de `authority.catalog-version-dual`.
3. El puerto de roles gana un método opcional `withWriteAuthorityPool?(lane)`, que el manager aplica en `driver()` igual
   que `withClock` (`src/manager.ts:500-527`). El objeto es **opaco** en el tipo público: no expone ni el nombre ni un
   cliente.
4. El carril nunca viaja en `WriteOptions`. El manager ignora cualquier campo extra.
5. El test inverso de D-7 (CA-16/C1.3) es obligatorio: `authorize`, `authorizeMany`, `list*`, `hasRole`,
   `effectivePermissions`, las vistas de `forRequest` y la delegación hacen **0** sentencias por el knex de la reserva.

**Consecuencia que el analista no dijo.** Como los `Symbol` no se exportan, en 2.5.3 **un driver de terceros no puede
declarar `true` con honestidad**. Si lo declara, la cara `true` del juez lo pilla. Lo acepto: es la superficie mínima, y
abrir una entrada pública que reciba el objeto opaco más adelante es un añadido compatible (una minor). Se declara en el
CHANGELOG.

### d. El catálogo

**Veredicto (en `src/catalog/catalog_cache.ts`):**
1. **Dos carriles solo con la opción encendida** (M2 del auditor, T-M3 del tester). Si no se pasa ningún carril, el
   código de `view()`, `freshView()` y `#reload` (`:592-638`) es el de hoy. Hoy hay **una sola** ranura
   (`#loading`/`#checking`, `:551-552`), y `tests/catalog_cache.spec.ts:693` (`catalogReads == 3`) y `:388-401` (20
   `authorize` comparten una lectura de versión) no se mueven.
2. **Instalación monótona** (M3 del auditor, B-1 de la revisión). Hoy `#load` instala sin comparar (`:706-711`). Con
   dos cargas a la vez, la condición es esta: si en la misma generación la foto instalada tiene una versión mayor que la
   leída, **no** se instala ni se toca `#checkedAt`, y la foto se devuelve solo a quien la pidió.
3. **O-6 en el carril de escritura** (M4). `[WRITE_FRESH_VIEW]` espera la carga en vuelo **de su carril** y luego
   **vuelve a leer** la versión, como hace hoy `freshView` (`:618-628`). No espera la carga del carril general: ese es
   justo el defecto de A-1 (`:619`). Los casos O-6/K4 que ya existen se corren también con la opción encendida.
4. **Un solo memo** (M1 del auditor). **Rebajado**: no hace falta separarlo. Con la condición 1, cada sentencia de la
   reserva ya pasó la comprobación de identidad, así que la foto es de la misma base que lee `authorize`. Separar los
   memos duplicaría las cargas sin ganar nada.
5. Lo mismo vale para `everyMs` y `#checkedAt`: se cubre con el punto 2.
6. `authorize` nunca se suma a una promesa de la reserva (C2.6).

### e. Plazos

**Comprobado:**
- knex calcula `Math.min(acquireConnectionTimeout, pool.acquireTimeoutMillis)` (`node_modules/knex/lib/client.js:253-265`).
- `acquireConnection` espera `this.pool.acquire().promise` (`:460-465`). knex no expone ninguna forma de cancelarlo.
- `withDeadline` hace una carrera y deja que la promesa original siga su curso (`backend_guard.ts:370-385`).
- La fase 2 lo midió: después del 503, la lectura sigue en la cola de tarn [M].

**Consecuencia.** Si el plazo de espera de la reserva es mayor o igual que el plazo total de la lectura, la consulta se
ejecuta para un llamante que ya recibió 503 (M6). Con «igual», dos temporizadores compiten en el mismo milisegundo.

**Hallazgo del juez.** Las tres sentencias del lease (`acquire`, `renew` y `release`) no reciben `freezeTimeoutMs`:
usan el valor por defecto de 5000 (`src/manager.ts:707` y `:748` pasan solo `{ driver }`; `src/freeze.ts:73`). El
catálogo usa su propio `timeoutMs` (default 5000, `catalog_cache.ts:574`).

**Veredicto:**
- `acquireTimeoutMs < min(freezeTimeoutMs, 5000 de las sentencias del lease, timeoutMs del catálogo)`, comprobado al
  validar la config. Si no se cumple, 500 `E_AUTHZ_CONFIG`.
- Default: `floor(0,8 × ese mínimo)`, es decir, 4000 con los valores por defecto.
- Gana el auditor. El analista permitía `≤`.

### f. M-1, el relevo de la outbox, y D-13

**Hechos:**
- El lease abre `client.transaction()` sobre la conexión de la outbox (`src/scope_outbox.ts:544`).
- `pending` y las demás lecturas van por `on` a la **misma** conexión (`:407`).
- En SQLite el lease es de proceso (`:538-542`).
- Con la opción encendida, la **barrera** del relevo ya va por la reserva de la primaria, porque la lee el manager.
- Con pool ≥ 2 en esa conexión, el relevo no se bloquea solo: solo espera a que una escritura suelte su conexión.

**Veredicto: el panel recomienda que el relevo no entre en E3b.** La postura del auditor coincide. El tester tiene razón
en que C4.1 es el único observable **positivo** de D-13, pero:
- el relevo cuesta una conexión fija y no crece con N;
- meterlo añade el escenario 5 de A1 (aplicar cambios de árbol de otra base);
- y añade derivaciones sobre `QueryClient` inyectados de otro `Database` (`authority_client.ts:29-36`).

**Qué se le dice a José.** D-13 está firmada y **se cumple**, pero en E3b **no tiene ningún efecto observable positivo**.
Todo lo que E3b lleva a la reserva (el freeze y el catálogo) vive en la primaria, así que solo existe la reserva de la
primaria. Su único observable es el **negativo** (CA-12): con relaciones y outbox en una conexión X distinta de la
primaria, no se crea ninguna reserva de X y ninguna sentencia de autoridad toca X. El primer efecto positivo llegaría si
algún día el relevo entra en la reserva. Hasta entonces la regla es «pool de la conexión de la outbox ≥ 2, +1 por
proceso que releva, en PG/MySQL».

**Pregunta para José:** ¿acepta que D-13 quede sin efecto positivo en E3b? La recomendación es que sí.

### g. La capacidad D15

1. **Solo en roles.** Analista y tester lo comprobaron, y yo también: en relaciones lo único que sale de la trx es la
   barrera, y la lee el **manager** (`src/relations/manager.ts:423-429`). La cara `true` y la cara `false` darían lo
   mismo. Sale fuera de relaciones.
2. **Qué observa la cara `false`** (C5.2):
   - un aviso por manager raíz (no por vista), que nombra el driver y la opción;
   - las sentencias de catálogo de una escritura van por el knex de la primaria y no por el de la reserva;
   - la barrera sí va por la reserva.
3. **Qué observa la cara `true`.** En F, PG y MySQL: con el pool general agotado y la reserva con `max: 1`, el
   `grant {transaction}` entra. `max: 1` hace que la misma cara detecte el caso «retiene y pide». En `:memory:`, la cara
   `true` afirma el 500 al encender la opción, con cero sentencias. No hace falta ninguna opción nueva en el driver.
4. **`withWriteAuthorityPool` en el puerto:** se acepta, opcional, con el patrón de `withClock`.
5. **Los asserts que se moverían (A-2).** Comprobé las líneas una a una:
   - **`tests/contract_harness.spec.ts`**, si el par se registra con una cara en **todos** los niveles, como
     `experimental`, que es lo que decido:
     - `:106` (42), `:107` (55), `:108` (74), `:140` (68), `:186` (87), `:220` (82), `:229` (91), `:293` (42), `:336` (78);
     - `:296` (92), incluido el texto `'(87 + 5)'`;
     - cada una sube en +1. Son **10**.
   - **`tests/capabilities.spec.ts:45-58`**, la lista `ROLE_KEYS`. Es el valor esperado del `deepEqual` de `:213` (y del
     bucle de `:214`). Cuenta como **1**, y es inevitable con cualquier clave.
   - **`tests/openfga_facts.spec.ts:3346`**, el `deepEqual` contra el literal de 11 claves de
     `new DatabaseAuthorizationDriver({}).capabilities`, que gana `writeAuthorityPool: true`. Cuenta como **1**.
   - **Total: 12 entradas, 13 contando `:213` y `:214` por separado.** El tester tiene razón.
   - El analista se queda corto: «dos ficheros» se deja `openfga_facts.spec.ts:3346`.
   - `capabilities.spec.ts:165` **no** se mueve, porque `database` declara la clave.
   - Además cambia una configuración de arnés que no es un assert: `tests/contract.spec.ts:96` (`CAPABILITIES_TODAY`).
     Se declara en la misma lista.

### h. Nombres (decisión técnica del panel)

**Fijados:**
- La opción se llama **`writeAuthorityPool: { max: number; acquireTimeoutMs?: number }`**. Va en la raíz de
  `AuthorizationConfig`, y el provider se la pasa a `RelationsManager`.
- La capacidad del puerto de roles se llama **`writeAuthorityPool?: boolean`**.
- El método opcional es **`withWriteAuthorityPool?(lane)`**.
- El tipo interno es `WriteAuthorityPool`.
- La conexión derivada se llama `<origen>~authz-write-authority~<n>`.

**Por qué:** el nombre dice qué es y para qué sirve, y no se confunde con el `{ authority: true }` de E3a. Hay precedente
de usar el mismo nombre para la opción y la capacidad (`transactionalWrites`).

**Descartados:** `authority: { reservedPool }` y `reservedAuthority`.

### i. D-4 y la puerta de caudal

**Propuesta para el dueño:**
- `writeAuthorityPool: { max: 2 }`, con `min: 0` fijo y `acquireTimeoutMs` por defecto (4000 con los valores por
  defecto).
- Conexiones por proceso: `pool.max + 2`, más los pools de réplica si los hay.
- Techo: `procesos × (pool.max + 2) ≤ max_connections − reservadas`. En los contenedores de la sesión, el analista leyó
  97 en PG 18 y 151 en MySQL 8.4 [E].
- **Por qué 2 y no el 4 de §10:**
  - k = 1 en todas las operaciones medidas [M];
  - por escritura, la reserva sirve 1 o 2 sentencias cortas [M];
  - el 4 no tiene ninguna medida detrás;
  - la cuenta de «unos 200 ms de cola para 100 escrituras» del analista es [L] y no la uso como prueba.

**La puerta de caudal** (obligatoria en la implementación; un spec temporal que se copia a las notas):
- **Montaje:**
  - PG y MySQL;
  - `pool.max = N`, con N ∈ {5, 10, 20} (N trx abiertas a la vez; con un pool menor que N no hay ráfaga);
  - r ∈ {2, 4, 8};
  - `grant {transaction}` y `relate {transaction}`;
  - catálogo `'always'` caliente y árbol en memoria;
  - 5 repeticiones.
- **Corrección (no se negocia):** 0 respuestas 5xx en todas las celdas.
- **EL umbral:** D-4 es el menor r ∈ {2, 4} que cumple las dos cosas siguientes. Si ninguno las cumple, se para y se
  pregunta.
  - El p95 de la latencia de la escritura (desde la trx abierta hasta el commit) con N = 20 es ≤ 1,2 × el p95 con r = 8.
  - Ese p95 es < 1 s.
- **Por qué p95 y no p99:** con 5 repeticiones de N ≤ 20 muestras, el p99 es ruido.
- **Control de D-7, aparte:** con la opción encendida, el p95 de 200 `authorize` no empeora más de un 5 %.

### j. sqlite-file, `SQLITE_BUSY` y `:memory:`

**sqlite-file.**
- El plan promete **solo** que la autoridad no espera al pool general.
- **No** promete escrituras concurrentes: el motor serializa a los escritores. Se midió `SQLITE_BUSY` al instante, o
  tras unos 5 s de `busy_timeout`, con reserva o sin ella [M §1.3].
- El test de la ráfaga en F:
  1. abre N trx con la conexión tomada y **sin leer** (si se lee antes, la foto queda fijada y la escritura da
     `BUSY_SNAPSHOT`);
  2. hace las N escrituras **en serie**, y cada una confirma antes de que empiece la siguiente;
  3. ninguna termina en un `freeze.read` vencido.
- Hoy sale rojo [L].
- La renovación del freeze (un `UPDATE` por la reserva) puede chocar con un escritor activo, igual que hoy. Se declara.

**`:memory:` y los mutantes (ALTO 4 del tester).**
- Comprobé que el corredor solo ejecuta casos de `tests/guard_surface.spec.ts` (los `expectRed`), y que un caso que no
  se ejecuta da exit 1 (`scripts/check_guard_mutants.mjs:10-20`). Por tanto, un mutante cuyo caso asesino vive en un
  spec de ráfaga **no puede ir** en `guard_mutants.json`.
- **Regla.** Cada mutante de E3b es de uno de estos tres tipos:
  1. **De fuente**, dentro de la propiedad **nueva** `authority.write-lane` de `GUARD_PROPERTIES`, juzgada por texto
     como hace `authorityViolations`. Muere en las dos piernas.
  2. **De comportamiento dentro de `guard_surface.spec.ts`.** En la pierna `:memory:`, el caso monta una primaria de
     **fichero** temporal durante el caso, con el truco de `withReplica` (`replicas_authority.spec.ts:62-91`). Si
     `openScratchDatabase()` no da un fichero en `:memory:` (❓ no lo comprobé), ese mutante cae al tipo 1 y se declara.
  3. **Solo de motor** (la ráfaga `Promise.all` en PG/MySQL, `search_path` y la réplica). Se aplican a mano y van en la
     tabla del informe del implementador, con su log en rojo.
- El título de la propiedad `authority.write-connection` **no se toca**: es el `expectRed` de sus 25 mutantes
  (`guard_manifest.ts:1155-1158`).

### k. M-4 (segunda parte) y B2 de E3a

**Se cierran fuera de E3b.**
- **M-4, segunda parte:** el plazo total en el catálogo de `authorize` cambia lo que ve un consumidor con la opción
  apagada (un 503 a los 5 s en lugar de esperar hasta 60 s [M `robo60s`]). Rompería «apagada = hoy». Recomiendo un
  parche propio con su caso rojo. El texto «no respondió en 5000 ms», que miente sobre el plazo, se arregla en ese parche.
  En la reserva, el `withDeadline` ya lo arregla.
- **B2 de E3a:** fuera de E3b. Es una entrega aparte dentro de 2.5.3 o después, y lo decide José. Aunque mueve las mismas
  cuentas, **no** recomiendo juntarlo con E3b: mezclar dos rondas de cuentas en un mismo commit complica la revisión, y
  moverlas es mecánico.

### l. D-5: texto de contrato para E4

Propuesto. Es el del analista, con dos ajustes del juez: el plazo se limita a la autoridad, y se añade el relevo.

> **Contrato del pool (sustituye a «caben ⌊P/2⌋ altas a la vez»).** Con `writeAuthorityPool` encendida (tamaño D-4),
> el árbol leído por la transacción de la unidad (D-9) y ninguna lectura de hechos del chasis por el pool general con
> la transacción abierta, **P altas simultáneas con `pool.max = P` responden sin ningún 5xx**, y ninguna lectura de
> AUTORIDAD espera más de `freezeTimeoutMs`. Si una alta hace k lecturas simultáneas por el pool general con su
> transacción abierta (hoy, el `Promise.all` de `role_assignment_policy.ts:111-114, 131`, k = 2, sin medir), el
> contrato es **⌊P/k⌋** y se declara sitio por sitio, o esas lecturas se hacen antes de abrir la transacción. Conexiones
> por proceso: `pool.max + writeAuthorityPool.max` (+1 por proceso que releva la outbox, en PG/MySQL).

Para firmarlo, E4 tiene que medir k en el registro, el alta de empresa y la invitación.

---

## 5. LA recomendación: comportamiento exacto

**Con la opción APAGADA (por defecto, D-1):**
- Se ejecutan las mismas sentencias, por la misma conexión y en el mismo orden que en `3564e4c`.
- No se deriva ninguna conexión.
- El catálogo tiene una sola ranura de promesas.
- `CALLER_TRX_READS` es idéntica.
- La única diferencia visible: `capabilities()` gana una clave más, con valor `false` en los drivers que no la declaran
  (lo que D15 acepta).

**Con la opción ENCENDIDA:**
1. **Validación en `defineConfig`.**
   - `max` es un entero entre 1 y 32.
   - `acquireTimeoutMs` es un entero ≥ 1 y menor que `min(freezeTimeoutMs, 5000, timeoutMs del catálogo)`. Si falta, es
     `floor(0,8 × ese mínimo)`.
   - Cualquier otra forma (un trx, un `QueryClient`, 0, un número negativo, algo que no sea entero) es 500
     `E_AUTHZ_CONFIG`.
2. **Derivación al resolver el manager del contenedor** (un manager hecho a mano deriva en el primer uso):
   - se copia la config de escritura **sin `replicas`**, reproduciendo `getWriteConfig()`
     (`connection/index.js:137-170`);
   - la copia es `{ ...raiz, pool: { ...poolFusionado, min: 0, max, acquireTimeoutMillis } }`: el `pool` del consumidor
     va primero y los valores de la reserva después;
   - se conserva `afterCreate`;
   - **la config de origen no se muta**: sin réplicas, `getWriteConfig()` devuelve el mismo objeto (`:138-149`).
3. **Identidad.** Se comprueba en cada uso, como en §4.a. Si algo no coincide, se re-deriva y la reserva vieja se cierra.
   Si el origen ya no existe, 500 antes de `guardSql`.
4. **Por motor:**
   - **PG y MySQL:** vale. La reserva lee en autocommit y no está en el REPEATABLE READ de nadie.
   - **sqlite-file:** vale, con la promesa recortada de §4.j.
   - **SQLite en memoria:** 500 `E_AUTHZ_CONFIG` al resolver, por **lista blanca**:
     - se acepta solo un cliente SQLite cuyo `connection.filename` (o `connection.url` si es libsql) sea una cadena
       no vacía, que no sea `':memory:'` (sin distinguir mayúsculas), que no empiece por `file::memory:` y que no lleve
       `mode=memory`;
     - cualquier otra cosa es 500: `filename` vacío, `undefined` o `null`, `connection` como cadena o como función;
     - en el lado negativo, `'/tmp/memory.sqlite'`, `'file:data.db?mode=rw'` y `'memory'` se aceptan.
   - **`beginGlobalTransaction`:** la reserva no ve lo que la trx global no ha confirmado, y un freeze tomado dentro sí
     se confirma. Se documenta con el texto de los dos errores.
5. **Lo que va por la reserva:**
   - **todo** el SQL de la fila del freeze: `read`, `acquire`, `renew` y `release`. Eso incluye la barrera de **toda**
     escritura (roles, relaciones y `scopes.*`, del manager y con cualquier driver), además de `freezeStatus`,
     `lastFreezeStatus` y `#tokenLapsed`;
   - la versión y la carga del catálogo pedidas desde `grant`, `revoke`, `deny` y `removeDeny` del driver `database`, a
     través de la vista `withWriteAuthorityPool`;
   - la lectura de catálogo de `#resolvedRoles` (`manager.ts:3304`) cuando la llama una escritura.
6. **Lo que NO va por la reserva:**
   - el árbol (D-9);
   - los hechos;
   - `authorize` y cualquier otra lectura;
   - la delegación (rechaza `{ transaction }`, `manager.ts:610-614`);
   - el relevo de la outbox y la trx de su lease;
   - openfga, salvo la barrera, que es del manager.
7. **Cómo se usa la reserva:**
   - sin transacciones;
   - cada sentencia toma una conexión y la suelta;
   - cada lectura tiene su `withDeadline`;
   - un driver sin la capacidad recibe la barrera por la reserva, deja sus lecturas de catálogo en el pool general, y el
     manager avisa una vez (se puede silenciar con `warnOnOptInSecurity: false`).
8. **Apagado limpio:** `db.manager.closeAll()` cierra también la reserva (`manager.js:194-196`).

## 6. Condiciones que no se negocian

1. **Identidad por referencia:** `WeakMap` por `ConnectionManager`. En cada uso se lee el origen en
   `db.primaryConnectionName` y se compara el nodo y el objeto de config. Sin hash; el nombre lleva un contador.
   - Tests:
     - `patch()` con otro `afterCreate` en PG (`search_path`);
     - `release` + `add`;
     - cambio de `db.primaryConnectionName`;
     - el titular del freeze con la reserva cambiada: el freeze no se toma, o se toma en la base correcta.
   - Mutantes: `reserve.fixed-name`, `reserve.no-revalidate`, `reserve.origin-captured`.
2. **Ningún camino alternativo.** Un fallo de derivación es 500 `E_AUTHZ_CONFIG` antes de `guardSql`. Nunca se cae al
   pool general ni a la trx del llamante. Mutante: `reserve.fallback-general`.
3. **La señal es el objeto marcado `WriteAuthorityPool`, nunca un cliente.**
   - No viaja en `WriteOptions`.
   - La config solo acepta `{ max, acquireTimeoutMs? }`.
   - El tipo público es opaco.
   - Tests CA-7 y C6.2; mutante `lane.from-options`.
4. **D-7 en las dos direcciones:**
   - ninguna lectura toca la reserva (CA-16/C1.3, obligatorio);
   - `authorize` no se suma a una promesa de la reserva (C2.6).
   - Mutante: `reserve.authorize-through-reserve`.
5. **Todo el SQL del freeze por la reserva, incluida la renovación** (A-4, ya aplicado). Test C1.5/CA-6: con un lease
   de 600 ms y el pool general agotado durante 1,5 s, el freeze devuelve `lapsed: false` y la escritura siguiente es 503
   `E_AUTHZ_FROZEN`. Mutante: `reserve.renew-general`.
6. **El freeze sigue mandando con la reserva encendida:** una trx abierta **antes** del freeze recibe 503 `E_AUTHZ_FROZEN`
   (copia de `freeze.spec.ts:951-1060`, en F, PG y MySQL), más la variante «reserva caliente» en MySQL (C7.3).
   Mutantes: «la barrera por `options.transaction`» y «una trx en la reserva».
7. **El catálogo** (§4.d):
   - dos carriles solo con la opción encendida;
   - instalación monótona que no toca `#checkedAt`;
   - O-6 en el carril de escritura;
   - casos C2.1-C2.6 (tres entradas por dos estados, más la foto vieja y el inverso);
   - los casos O-6/K4 que ya existen, corridos con la opción encendida;
   - mutantes m1-m5.
8. **Plazos:** `acquireTimeoutMs < min(freezeTimeoutMs, 5000, timeoutMs del catálogo)`, validado al arrancar. Cada
   lectura de la reserva lleva `withDeadline`. Test C1.4/CA-20: con la reserva retenida, 503 al plazo y no a los 60 s.
   Mutantes: `reserve.no-deadline` y `reserve.no-acquire-timeout`.
9. **La reserva no retiene y pide (C6.1).**
   - Con `max: 1` y el pool general agotado, cada operación termina en menos de 2 s:
     - `grant`, `revoke`, `deny`, `removeDeny`;
     - `relate`, `unrelate`, y `deny`/`removeDeny` de relaciones;
     - `attached`, `moved`, `detached`;
     - con **hook `onWrite` y `requireWithin`**.
   - Mutante: `reserve.hold-and-ask`.
   - Una regla de fuente prohíbe `.transaction(` sobre la reserva.
10. **Apagada = hoy (§3 del tester):**
    - la **foto previa** se saca sobre `3564e4c` antes de tocar `src/` (en el commit C1), con sentencias por conexión;
    - `db.manager.connections` no cambia;
    - todo va por un solo knex;
    - `CALLER_TRX_READS` no cambia (`git diff 3564e4c` vacío en la constante);
    - mutantes: `reserve.on-by-default` y «derivar al arrancar».
11. **`:memory:` por lista blanca**, con un caso por cada forma y el lado negativo (C7.1), más la integración (C7.2).
12. **Ráfagas que salen rojas hoy:**
    - CA-1, CA-2 y CA-3 (`grant`, `relate` y `scopes.attached`) en PG y MySQL con `Promise.all`;
    - las mismas en sqlite-file en serie;
    - CA-4 de caracterización (el árbol leído por `db` sigue en rojo con `E_AUTHZ_RESOLVER_FAILED`), con un
      `acquireConnectionTimeout` corto en una conexión dedicada (T-M10).
13. **Derivación:**
    - en PG, `afterCreate` con `search_path` (C3.1);
    - una réplica no se usa nunca (C3.5);
    - el nombre no lleva secretos y la config de origen no se muta (C3.6);
    - el pool efectivo de la reserva tiene `min`, `max` y `acquireTimeoutMillis` propios y `afterCreate` (B8);
    - `min: 0` y cierre limpio con un proceso hijo en PG/MySQL (C8.1, C8.2).
14. **La capacidad, solo en roles**, con sus dos caras observables (§4.g). En `:memory:`, la cara `true` es el 500.
    Como mucho se mueve la lista firmada de §4.g.5; si hace falta otro assert, la implementación para.
15. **Guardias:**
    - `authorityClient` y `authorityViolations` no cambian, y tampoco `freezeAnchor`, el anclaje de 5628 ni
      `requeueAnchor`;
    - se reescriben **tres** `find`, declarados: `authority.freeze-read-dual`, `authority.freeze-update-dual` y
      `authority.catalog-load-dual`. `catalog-version-dual` no se reescribe, porque la línea 271 no cambia;
    - en relaciones, el carril se decide **dentro** de `#assertNotFrozen` (`relations/manager.ts:423`), no en cada
      llamada, para que los 12 `find` de `manager.relate.*` y compañía no cambien;
    - el helper nuevo entra en `AUTHORITY_SITES`, con dos mutantes (sin `mode` y config con `replicas`);
    - hay una propiedad nueva, `authority.write-lane`, y cada mutante es de uno de los tres tipos de §4.j.
16. **D-13 negativo** (CA-12): con relaciones y outbox en una conexión X distinta de la primaria, no hay ninguna reserva
    de X y ninguna sentencia de autoridad toca X.

## 7. Desviaciones respecto a §7, con su motivo

| §7 | Queda | Motivo |
|---|---|---|
| 3 · nombre con hash de la config | contador, e identidad por referencia | el hash no ve las funciones de la config [E del auditor], y la contraseña acabaría en los logs (B-3) |
| 3 · si no corresponde, 500 | se re-deriva; 500 solo si el origen ya no existe | un `patch()` legítimo dejaría todo en 500; con identidad por referencia, re-derivar es igual de seguro |
| 1 · `acquireTimeoutMillis` «corto» | estrictamente menor que el plazo total más pequeño | consultas zombi (M6); el plazo del lease es 5000 y no `freezeTimeoutMs` |
| 1 · «lease incluido», recomendado | condición, solo para el lease del freeze; el del relevo queda fuera | A-4 y M-1 |
| 2 · promesa por cliente | carriles solo con la opción encendida, instalación monótona y O-6 | M2, M3 y M4 |
| 4 · una reserva por conexión de driver | solo la de la primaria; D-13 se observa en negativo | A-3; el relevo queda fuera (M-1) |
| 5 · `authority: { reservedPool }` / `reservedAuthority` en los dos puertos | `writeAuthorityPool`, solo en roles | relaciones no tiene nada que declarar; el nombre no se confunde con E3a |
| 5 · cara `false`: «no promete nada» | observable: un aviso y el catálogo por la primaria | un par D15 con una cara vacía no prueba nada (T-M4) |
| 7 · lista cerrada de `:memory:` | lista blanca, que cubre `filename` y `url` | B2 del auditor y B-2 de la revisión |
| Tests 1 (sqlite-file), 3b y 4 | en serie; `patch`/`release`+`add`; foto previa | no se pueden construir tal como estaban (T-A3, M-5, T-M1) |

## 8. Hallazgos de auditor y tester, con veredicto

**Auditor: 0 CRÍTICO, 1 ALTO, 6 MEDIO, 10 BAJO.**

| Hallazgo | Gravedad | Veredicto | Motivo |
|---|---|---|---|
| A1 · identidad por hash | ALTO | **Aceptado** (condición 1, ampliada) | comprobado en `manager.js:123-151`; el juez añade lo de `primaryConnectionName` y el nodo |
| M1 · un solo memo | MEDIO | **Rebajado** | con la condición 1, la foto es de la misma base; separar los memos duplica cargas sin ganar nada |
| M2 · la promesa por cliente siempre activa | MEDIO | **Aceptado** (condición 7) | protege `catalog_cache.spec.ts:693` y «apagada = hoy» |
| M3 · foto vieja y ventana reiniciada | MEDIO | **Aceptado** (condición 7) | `#load` instala sin comparar (`:706-711`) |
| M4 · se pierde O-6 en el carril nuevo | MEDIO | **Aceptado** (condición 7) | `freshView` espera y vuelve a leer (`:618-628`) |
| M5 · el lease del relevo en la reserva | MEDIO | **Rebajado** | M-1 queda fuera; la regla de fuente «sin `.transaction(` en la reserva» lo cubre |
| M6 · consultas zombi | MEDIO | **Aceptado** (condición 8), ampliado | comprobado en `client.js:253-265` y `backend_guard.ts:370-385`; el lease usa 5000 |
| B1 · la contraseña en el hash | BAJO | Aceptado | ya no hay hash |
| B2 · formas de `:memory:` | BAJO | Aceptado | lista blanca |
| B3 · `beginGlobalTransaction` | BAJO | Aceptado | se documenta |
| B4 · dos tamaños de reserva | BAJO | Rebajado | dos reservas y un aviso (analista); el 500 obligaría a dar a los tests una forma de vaciar el registro |
| B5 · un 503 por un fallo de config | BAJO | Aceptado | solo pasa con el error crudo de Lucid |
| B6 · la renovación compite con las barreras de relaciones del titular | BAJO | Riesgo declarado | no se midió el caudal que haría falta |
| B7 · el helper fuera de la guardia | BAJO | Aceptado | |
| B8 · el orden del spread del pool | BAJO | Aceptado | |
| B9 · 500 para siempre o reservas sin límite | BAJO | Aceptado | se re-deriva y se suelta la vieja |
| B10 · la señal no lleva un cliente | BAJO | Aceptado | es el objeto opaco |

**Tester: 0 CRÍTICO, 4 ALTO, 10 MEDIO, 9 BAJO.**

| Hallazgo | Gravedad | Veredicto |
|---|---|---|
| T-A1 · D15 mueve asserts | ALTO | **Aceptado**: va a José con la lista de §4.g, comprobada |
| T-A2 · falta el inverso de D-7 | ALTO | **Aceptado** (condición 4) |
| T-A3 · la ráfaga no se puede construir en F | ALTO | **Aceptado** (§4.j) |
| T-A4 · el corredor en `:memory:` | ALTO | **Aceptado** (§4.j): comprobado que solo ejecuta casos de `guard_surface` |
| T-M1 · foto previa | MEDIO | Aceptado (condición 10) |
| T-M2 · el test 6 sale rojo por la barrera | MEDIO | Aceptado: los mutantes m1-m4 |
| T-M3 · `catalog_cache.spec.ts:693` | MEDIO | Aceptado (condición 7) |
| T-M4 · la cara `false` está vacía | MEDIO | Aceptado |
| T-M5 · los tests 3b y «segundo boot» | MEDIO | Aceptado |
| T-M6 · falta el hook y `requireWithin` | MEDIO | Aceptado (condición 9) |
| T-M7 · faltan C1.4 y C1.5 | MEDIO | Aceptado |
| T-M8 · falta el cierre limpio | MEDIO | Aceptado |
| T-M9 · `find` que dejan de casar | MEDIO | Aceptado y resuelto: tres `find`, y el carril dentro de `#assertNotFrozen` |
| T-M10 · el árbol por `db` tarda 60 s | MEDIO | Aceptado |
| BAJOs (T-B1 a T-B9) | BAJO | Aceptados. T-B6 se le dice a José junto con D-8. T-B9 queda como riesgo |

## 9. Afirmaciones descartadas por falta de evidencia

- **Analista:** «unos 200 ms de cola para 100 escrituras con r = 2». Es una cuenta, no una medida [L]. No sostiene D-4;
  D-4 la decide la puerta de caudal.
- **Analista:** «la lista cerrada de asserts son dos ficheros». Falso: se deja `openfga_facts.spec.ts:3346`, que es un
  `deepEqual` con el literal del driver `database`.
- **Analista:** «`acquireTimeoutMs` ≤ `freezeTimeoutMs` evita la espera huérfana». Con «igual» no la evita, y además
  ignora que el plazo del lease es 5000 (`manager.ts:707` y `:748`).
- **Tester:** «C4.1 sale rojo hoy en PG/MySQL». Es [L], no se ejecutó, y no se usa porque M-1 queda fuera.
- **Auditor, escenario 4 de A1** («permisos de más con un catálogo de una base hermana»). Es una cadena de hipótesis
  que solo vale si A1 falla. Sirve de motivo para la condición, no como hecho.
- **Auditor, B6** («una avalancha de `relate` deja sin conexión a la renovación»). No hay ninguna medida del caudal que
  haría falta.
- **Auditor:** el pooler (PgBouncer en modo transacción). No hay entorno para verlo. Es una incógnita, no un hallazgo.
- **§10 del encargo:** «D-4 = 4». No tiene ninguna medida detrás.

## 10. Riesgos que quedan aunque se elija esta opción

- Un `patch()` con **el mismo objeto de config mutado** no lo detecta la identidad por referencia. Lucid lo desaconseja
  («release the old connection and add a new one», `manager.js:86-88`). Se declara.
- El caudal con latencia de red real no se puede medir aquí (no hay toxiproxy). La medida local se queda corta en la cola
  que añade cada valor de r.
- Un driver de terceros no puede declarar `true` en 2.5.3, porque los `Symbol` del catálogo no se exportan. Con la opción
  encendida, su catálogo de escritura sigue por el pool general.
- `idleTimeoutMillis` efectivo de tarn con `min: 0`: sin comprobar (❓ del analista).
- Si la guardia G-0 inventaría el método nuevo `withWriteAuthorityPool`: sin comprobar. Si pide exención o firma, la
  implementación para.
- `openScratchDatabase()` en la pierna `:memory:` para el truco de la primaria de fichero: sin comprobar.
- En sqlite-file no hay escrituras concurrentes, y nunca las habrá con este diseño.

---

## 11. Lo que queda como decisión del dueño (una línea cada una, con mi recomendación)

1. **D-4:** `writeAuthorityPool: { max: 2 }`, con `min: 0` y `acquireTimeoutMs` por defecto. Conexiones por proceso:
   `pool.max + 2`. La puerta de caudal puede subirlo a 4. **Recomiendo: sí.**
2. **D-5:** el texto de §4.l para E4, firmable solo después de que E4 mida k. **Recomiendo: sí, con esa condición.**
3. **A-2:** ampliar la lista cerrada de §16 con exactamente esto. **Recomiendo: sí.** Sin firma, la implementación entrega
   C1-C4 y `grant`/`revoke`/`deny`/`removeDeny` siguen sin curar.
   - `tests/contract_harness.spec.ts` `:106, :107, :108, :140, :186, :220, :229, :293, :296` (con su texto) y `:336`,
     cada una +1;
   - `tests/capabilities.spec.ts:45-58` (`ROLE_KEYS`, que alimenta `:213` y `:214`);
   - `tests/openfga_facts.spec.ts:3346` (el literal de `database`, +1 clave);
   - y la configuración del arnés `tests/contract.spec.ts:96`.
4. **M-1/D-13:** el relevo de la outbox fuera de E3b. D-13 se cumple, pero en E3b solo se ve en negativo.
   **Recomiendo: aceptarlo así.**
5. **M-4, segunda parte:** el plazo total en el catálogo de `authorize`, fuera de E3b, en su propio parche.
   **Recomiendo: sí.**
6. **B2 de E3a:** fuera de E3b, como entrega aparte. **Recomiendo: no juntarlo.**
7. **Para informar, no hace falta firma (A-4):** la renovación del freeze va por la reserva aunque es autoridad del
   operador y no de una escritura. Si no fuera así, una ráfaga de `authorize` podría hacer caducar el freeze.
8. **Para recordar, sin reabrir:** D-8 (README) y D-10 (`CLAUDE.md`). El texto propuesto va marcado como pendiente.
   Cuando se reescriba el README, se moverán `tests/trx_docs.spec.ts:217`, `:224` y `tests/scope_outbox.spec.ts:4060`
   (comprobado).

**Lo que le preguntaría antes de implementar:** solo A-2. Es lo único que cambia lo que entrega la implementación. Lo
demás tiene recomendación y no cambia el diseño.

---

## 12. ¿Este plan resuelve lo que el acta pretendía?

**Sí, en PG y MySQL, con cuatro condiciones.** Sin perder el freeze, siempre que se cumpla la condición 1.

**Lo que pretendía el acta:** que N operaciones a la vez con un pool de N no se esperen entre sí, sin perder el freeze.

**Dónde sí:**
- **Operaciones:**
  - `relate`, `unrelate`, `deny`/`removeDeny` y `purge*` de relaciones, con cualquier driver de relaciones: lo único
    que sale de la trx es la barrera, y es del manager;
  - `scopes.attached`, `moved` y `detached` encolados;
  - `grant`, `revoke`, `deny` y `removeDeny` con el driver `database`, porque llevan la barrera y el catálogo (lo
    segundo **solo con A-2 firmada**).
- **Motores:** PostgreSQL y MySQL, con `{ transaction }`. Hoy, con N = P, falla el 100 % a `freezeTimeoutMs`, en los dos
  motores [M]. El plan exige verlo en verde con N = P (CA-1, CA-2 y CA-3).

**Condiciones:**
1. **El consumidor aplica la receta D-9:** el árbol se lee por su trx. Si lo lee por `db`, la escritura sigue pidiendo
   el pool general y falla con `E_AUTHZ_RESOLVER_FAILED` [M].
2. **El consumidor no hace lecturas de hechos por el pool general con su trx abierta.** El `Promise.all` del chasis
   (k = 2) **no** lo cura E3b: es de E4.
3. **Las escrituras llevan `{ transaction }`.** Una escritura sin ella, hecha con una trx abierta, escribe por el pool
   general.
4. **El hook `onWrite` del consumidor no lee por `db`.** La lectura del paquete en `#resolvedRoles` sí va por la reserva.

**Dónde no:**
- **sqlite-file:** el motor serializa a los escritores (`SQLITE_BUSY`), así que E3b solo garantiza que la autoridad no
  espera al pool.
- **SQLite en memoria:** la opción da 500. Apagada, se queda como hoy: 503 a `freezeTimeoutMs`.
- **openfga:** rechaza `{ transaction }`. No aplica.
- **Un driver de roles de terceros:** su catálogo sigue por el pool general.
- **El relevo de la outbox:** se queda con la regla «+1».

**El freeze no se pierde:**
- la barrera nunca se lee por la trx del llamante: la reserva lee en autocommit lo ya confirmado;
- todo el SQL del freeze, renovación incluida, va por la reserva;
- un fallo de la reserva siempre acaba en 503 o 500, nunca en un «no congelado»;
- la única forma de perderlo sería que la reserva leyera otra base. Eso es lo que cierra la condición 1 de §6.

**Con una reserva más pequeña que N:** las escrituras hacen cola en la reserva, pero no se bloquean entre sí. Un mal
dimensionado acaba en un 503 a `acquireTimeoutMs`, y eso es lo que comprueba la puerta de caudal.
