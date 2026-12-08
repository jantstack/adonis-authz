# 04 · Auditor de seguridad: cómo se rompe la propuesta de E3b (§7, puntos 1-8, con las correcciones aplicadas)

- **Papel:** auditor de seguridad adversarial, solo lectura. **Modelo:** opus (Claude Opus 5.5, `claude-opus-5-5`).
- **Punta atacada:** código `3564e4c` (rama `nube/e3b-diseno`, HEAD `07f5c57`, solo notas encima). Lucid 22.4.2, knex 3.3.0.
- **Material:** encargo 1-720, `01-revision-del-encargo.md`, `02-medidas.md`, `CLAUDE.md` (inv. 6 y 14), código.
- **Ejecutado [E]:** (1) `tests/freeze.spec.ts`, caso «el snapshot del llamante … NO ve un freeze posterior, y AUN ASÍ la
  escritura es 503 … CERO sentencias por ella» en PG: **1 passed** (línea base del invariante en la punta); sin procesos
  vivos después (`ps`). (2) `node -e` fuera del repo: un hash `sha256(JSON.stringify(config))` da **el mismo valor** para
  dos configs que solo difieren en `pool.afterCreate` (`SET search_path TO tenant_a` / `tenant_b`) y para dos con
  `connection` como función (`db1` / `db2`): `37e2dd3f` = `37e2dd3f`, `b514aba2` = `b514aba2`.
- Marcas: **[E]** ejecutado; **[L]** leído en código; ✅ visto en código / 🟡 depende de cómo se implemente / ❓ no verificado.

## Veredicto en una línea
**Seguro con reservas:** no encuentro un bypass del freeze en la propuesta tal como está escrita, pero la pieza que
decide si la reserva lee LA MISMA base (la derivación y su comprobación por uso) está sin definir y la forma natural de
hacerla (hash de la config) es ciega justo a lo que la propuesta dice proteger; si falla, el daño no se queda en la
barrera: llega al memo de catálogo que decide `authorize`.

## Recuento por gravedad
| Gravedad | Nº |
|---|---|
| 🔴 CRÍTICO | 0 |
| 🟠 ALTO | 1 |
| 🟡 MEDIO | 6 |
| ⚪ BAJO | 10 |

---

## Hallazgos (ordenados por gravedad)

### 🟠 A1 · La derivación «nombre + hash de la config» no ve `afterCreate` ni `connection` función; si la comprobación por uso es por hash, la reserva lee otra base u otro esquema (barrera, freeze del titular, catálogo y relevo)
- **Escenario 1 (`patch()`, esquema):** precondición: reserva encendida; la primaria lleva `pool.afterCreate` con
  `SET search_path TO tenant_a`; el consumidor hace `db.manager.patch('primary', { ...cfg, pool: { afterCreate: … tenant_b } })`
  (receta habitual de tenencia por esquema). → acción: una escritura llega. → la comprobación «¿sigue correspondiendo?»
  recalcula el hash: **igual** (las funciones no se serializan) → la reserva sigue conectada con `search_path = tenant_a`
  → la barrera y el catálogo se leen del esquema A para escribir en el B. Si A no tiene freeze y B sí ⇒ **escritura que
  entra congelada**. Si A no tiene tablas ⇒ 503 «migración no aplicada» (cerrado).
- **Escenario 2 (otro `Database`/segundo manager, misma conexión por nombre):** dos configs `{ client:'pg', connection:
  async () => ({ database: 'db1' }) }` y `… 'db2'` → mismo nombre derivado → `manager.add()` no hace nada si el nombre
  existe (`node_modules/@adonisjs/lucid/build/src/connection/manager.js:84-91` ✅) → la segunda usa la reserva de `db1`.
- **Escenario 3 (el peor: el titular del freeze):** si la reserva del proceso que hace `reconcile`/`withFrozenWrites` está
  mal derivada, `acquireFreezeOutcome` (`src/freeze.ts:265-289`) y `renewFreeze` (340-348) escriben la fila de OTRA base:
  `acquired`, renovaciones OK, `report.frozen` sin `lapsed`. Los demás procesos (reserva bien derivada) leen la fila real,
  sin freeze, y **escriben durante la ventana**; la pasada se **certifica** como congelada. Bypass silencioso del cutover.
- **Escenario 4 (amplificador, ver M1):** la foto del catálogo cargada por esa reserva se instala en el `CatalogCache`
  compartido (`src/catalog/catalog_cache.ts:706-711` ✅) y la usa `authorize` (`src/drivers/database_driver.ts:828-830`
  → `findPermission` → `view()` 797-798 ✅). Con `'always'`, `authorize` contrasta con SU versión (pool general, base
  correcta) y solo la sirve si coinciden; dos bases hermanas (staging/prod, tenant por base) con el mismo número de versión
  y catálogos distintos ⇒ **decisiones con el catálogo de otra base** (permisos de más).
- **Escenario 5 (relevo, si M-1 entra):** la reserva mal derivada de la conexión de la outbox lee `pending` de otra base
  y el relevo aplica cambios de árbol ajenos al backend.
- **Evidencia:** 🟡 depende de la implementación (la propuesta dice «hash de su config» y «comprobar en cada uso» sin
  decir contra qué). [E] la colisión del hash con funciones (`node -e`, arriba). [L] `add()` no-op; `patch()` sustituye
  `config` y borra `.connection` (`manager.js:123-151`). `getWriteConfig()` sin réplicas devuelve **el mismo objeto**
  `this.config` (`connection/index.js:137-149`).
- **Steelman del defensor:** «la comprobación por uso ya cierra esto». → **No me convence** mientras no diga *contra qué*
  compara: si compara el hash, no ve el `afterCreate`, que es justo lo que §7.3 dice conservar.
- **Mitigación mínima (condición del plan):** la identidad de la reserva NO sale de un hash: `WeakMap` por instancia de
  `ConnectionManager`, con la referencia al **objeto `config` de origen** capturada al derivar; en cada uso,
  `db.manager.get(origen).config === configCapturada` (identidad, no igualdad); nombre = origen + contador de proceso. Test:
  `patch()` con otro `afterCreate` (misma config serializable) ⇒ 500 `E_AUTHZ_CONFIG` o re-derivación, nunca lectura del
  esquema viejo; y el escenario 3 (titular con reserva cambiada ⇒ el freeze no se toma o la pasada no se certifica).

### 🟡 M1 · El memo de catálogo es UNO: lo que cargue la reserva decide `authorize` (D-7 a medias)
- **Escenario:** precondición: reserva encendida y una carga suya en curso (o cualquier fallo de identidad, A1). → una
  escritura carga el catálogo por la reserva y lo instala en `#view` (`catalog_cache.ts:706-711`). → `authorize`, que D-7
  dice que no depende de la reserva, decide con esa foto. Con la base correcta no hay daño; con una reserva equivocada es
  el escenario 4 de A1.
- **Evidencia:** ✅ `#view`, `#version`, `#loadedGeneration` son campos únicos (546-550); «promesa por cliente» (condición 2)
  separa la espera, no el resultado.
- **Steelman:** «es la misma base, la foto vale para los dos». → Sí, *si* A1 se cierra por identidad. Por eso es MEDIO y no
  ALTO.
- **Mitigación mínima:** una foto de la reserva solo se instala en el memo compartido después de pasar la comprobación de
  identidad de A1 en ESA misma carga; o memo separado por cliente (más caro). Que el plan lo diga.

### 🟡 M2 · «Promesa por cliente» siempre activa ⇒ la opción apagada deja de ser hoy
- **Escenario:** precondición: opción APAGADA. La implementación parte `#loading`/`#checking` en dos ranuras (general y
  escritura) sin condicionarlo a la opción. → un `authorize` y un `grant` concurrentes con el memo frío. → hoy comparten
  una sola carga (`catalog_cache.ts:631-638`); tras E3b lanzan **dos** cargas (8 sentencias en vez de 4) y entra la carrera
  de M3. Test 4 («mismas sentencias por conexión») corre en serie y no lo ve.
- **Evidencia:** 🟡 depende; [L] el reparto de promesas de hoy es incondicional.
- **Steelman:** «es un detalle de rendimiento». → No: trae la sobrescritura de M3 a quien no ha encendido nada.
- **Mitigación mínima:** con la opción apagada, una sola ranura (código idéntico); test 4 con un caso CONCURRENTE (frío,
  `authorize` + `grant` a la vez ⇒ una carga).

### 🟡 M3 · Dos cargas a la vez: la más lenta instala una foto más vieja encima de la nueva; con `{ everyMs }` además reinicia la ventana
- **Escenario:** precondición: `catalogRevalidate: { everyMs: 600000 }`, reserva encendida, pool general agotado. → un
  `authorize` arranca la carga A por el pool general: lee la versión 4 y se queda esperando conexión para
  `authz_permissions`. Otro proceso hace un sync a 5 (quita un permiso de un rol). Un `grant` carga B por la reserva:
  versión 5, tablas 5, instala. A consigue conexión, lee tablas (ya 5, o mezcla 4/5) y **instala etiquetada como 4**
  encima de B, con `#checkedAt = now` (`catalog_cache.ts:686-712`: no compara con lo instalado). → `authorize` sirve esa
  foto toda la ventana de 10 min (no contrasta: `#needsCheck` 658-661). Hoy no puede pasar: hay una sola carga en vuelo.
- **Evidencia:** ✅ `#load` instala sin comparar versión; 🟡 la carrera la crea la condición 2. Con `'always'` se corrige
  en la siguiente pregunta (la versión 4 ≠ 5 recarga, `#revalidate` 676-684).
- **Steelman:** «la foto mixta ya existe hoy y es más restrictiva (comentario 687-690)». → Solo a medias: hoy dura una
  pregunta con `'always'`; aquí desplaza una foto correcta y estira la ventana. Invariante 14: «nunca sirve una decisión con
  una versión distinta de la de la base» fuera de la ventana opt-in.
- **Mitigación mínima:** `#load` instala solo si `dbVersion >= #view.version` y la generación no cambió; si no, devuelve
  su foto al que la pidió sin instalarla ni tocar `#checkedAt`. Test con dos cargas cruzadas y `everyMs`.

### 🟡 M4 · La ranura «de escritura» puede perder la regla O-6 de `freshView()` (no sumarse a una carga anterior)
- **Escenario:** precondición: reserva encendida, ranura de escritura con su propia `#loadingW`. → un `revoke` A arranca
  carga por la reserva (lee versión 6); otro proceso define un rol y sube a 7; un `revoke` B de este proceso, que ya
  observó el 7, se suma a la carga de A si la ranura nueva copia `view()` y no `freshView()` → B decide con la foto 6 y no
  barre el rol nuevo: es el fail-open persistente K4 que `freshView()` cerró (comentario `catalog_cache.ts:606-617`).
- **Evidencia:** 🟡; ✅ hoy `freshView` espera `#loading` y **vuelve a leer la versión** (619-627). La revisión (A-1)
  quitó `freshView` como salida, pero no dijo que su semántica tiene que sobrevivir en la ranura nueva.
- **Steelman:** «la ranura de escritura es nueva, se escribe bien». → Es la clase de detalle que costó O-6.
- **Mitigación mínima:** condición explícita: en la ranura de escritura, `freshView` = «espera la carga en vuelo DE SU
  ranura y relee la versión»; los casos de O-6/K4 existentes corren también con la reserva encendida.

### 🟡 M5 · Si el relevo entra (M-1), su transacción de lease no puede ir a la reserva, y el test 5 no lo vigila
- **Escenario:** precondición: outbox con conexión X, reserva de X tamaño 1, relevo dentro de la reserva. → el
  implementador lleva también `lockClientOf` (`src/scope_outbox.ts:258-265`) y `client.transaction()` (544) a «la
  conexión de autoridad» → la trx del lease ocupa la única conexión de la reserva de X y `pending` (vía `on`, 407) pide
  otra → **se bloquea sola** hasta `acquireTimeoutMillis`; en MySQL el `GET_LOCK` es de sesión (576-578) y queda en la
  conexión de la reserva.
- **Evidencia:** 🟡; ✅ la trx del lease retiene una conexión toda la pasada (530-532). El test 5 de §7 cubre grant, relate,
  attached y revoke, **no** el relevo.
- **Steelman:** «§7.6 ya prohíbe transacciones en la reserva». → Prohibirlo sin un test que lo pruebe es lo que §16 de
  lecciones llama test que no muerde.
- **Mitigación mínima:** el lease sigue por el pool de X (regla «+1»); test 5 añade una pasada del relevo con la reserva de
  X `max: 1` y el lease tomado.

### 🟡 M6 · Consultas zombi: `withDeadline` no cancela el `acquire`; si el plazo de la reserva no es MENOR que el de la barrera, la reserva trabaja para llamantes que ya recibieron 503
- **Escenario:** precondición: reserva r = 4, `acquireTimeoutMillis` de la reserva ≥ `freezeTimeoutMs` (o el catálogo sin
  plazo total). → ráfaga de M ≫ r escrituras. → cada barrera vence a `freezeTimeoutMs` y el llamante recibe 503, pero su
  `acquire` sigue en la cola de tarn y, cuando llega su turno, ejecuta la consulta: la reserva atiende a muertos y las
  peticiones nuevas también vencen. Colapso que se sostiene solo mientras haya reintentos (`E_AUTHZ_FROZEN` y
  `E_AUTHZ_BACKEND_TIMEOUT` son reintentables).
- **Evidencia:** [E] `02-medidas.md` 1.1 («tras el 503, la lectura de la barrera sigue en la cola de tarn»); ✅
  `src/shared/backend_guard.ts:378-385` (la promesa original sigue su curso).
- **Steelman:** «la propuesta ya pide `acquireTimeoutMillis` corto». → «Corto» no es «menor que el plazo total de cada
  lectura»; el plan tiene que fijar la desigualdad.
- **Mitigación mínima:** `acquireTimeoutMillis(reserva) < min(freezeTimeoutMs, plazo del catálogo)`, validado al arrancar
  (500 `E_AUTHZ_CONFIG` si no); medida de caudal con reintentos.

### ⚪ B1 · La contraseña entra en el hash del nombre, y el nombre sale en logs y eventos
- Escenario: logs con el nombre derivado (`ConnectionLogger(this.name)`, `connection/index.js:228`; eventos `db:query`) →
  hash sin sal de una config conocida salvo la contraseña → fuerza bruta sin conexión de una contraseña débil. ✅/🟡.
- Steelman: «es un hash truncado». → Truncado facilita colisiones, no esconde una contraseña corta.
- Mitigación: con A1 (identidad + contador) el hash sobra.

### ⚪ B2 · `:memory:`: la lista cerrada no cubre `filename` ausente/`null`, `connection` como cadena, ni `url` de `libsql`
- Escenario: `connection: { filename: undefined }`, `connection: 'x.db'` (knex lee `.filename` ⇒ base temporal privada) o
  `libsql` con `url: ':memory:'` (`connection/index.js:143-147`) → la reserva abre otra base vacía. Resultado: **503
  «migración no aplicada»** (`src/freeze.ts:125-136`, `catalog_cache.ts:251-258`) — cerrado, pero con un mensaje que manda
  al operador a migrar. No encontré camino a «no congelado». ✅/🟡.
- Mitigación: la lista incluye `undefined`/`null`, cadena y `url`; o lista BLANCA (solo `filename` de fichero no vacío).

### ⚪ B3 · `beginGlobalTransaction`: la reserva confirma fuera de la trx global
- Escenario: test del consumidor con trx global; `manager.freeze()` va por la reserva ⇒ el freeze **se confirma** y
  sobrevive al rollback del test (contamina los siguientes 503 hasta el lease, o para siempre si es de operador); semillas
  del catálogo dentro de la trx global ⇒ la reserva no las ve ⇒ 503. Hoy `authorityClient` devuelve la trx global
  (`database/main.js:84-89`, `authority_client.ts:14-15`). Solo tests; sin camino a escritura congelada en producción. ✅.
- Mitigación: documentarlo con la letra de los dos errores y «no tomes el freeze dentro de una trx global».

### ⚪ B4 · Dos managers derivan la misma reserva con tamaños distintos; `RelationsManager` necesita la opción aparte
- Escenario: roles con `reservedPool: 4`, relaciones con 2 (o sin opción) → mismo nombre → `add()` no-op ⇒ el segundo
  hereda el tamaño del primero en silencio; o relaciones sin opción ⇒ su barrera (`src/relations/manager.ts:423-429`)
  sigue por el pool general y `relate` se sigue atascando. Disponibilidad, no seguridad. 🟡.
- Mitigación: una reserva por (manager de Lucid, conexión) con tamaño único; discrepancia ⇒ 500.

### ⚪ B5 · Reserva no registrada ⇒ 503 reintentable, no 500 de config; y ningún «sigo por el pool general»
- Escenario: `db.connection(nombreReserva)` con el nombre ausente lanza `E_UNMANAGED_DB_CONNECTION`
  (`manager.js:102-106`) dentro de `guardSql` ⇒ se clasifica como 503 (`backend_guard.ts:362-366`). Cerrado, pero dice
  «reintenta» a un fallo de config. Un `catch` que caiga al pool general no abre bypass (misma base) pero esconde A1 y
  devuelve el atasco. 🟡.
- Mitigación: la derivación lanza `AuthorizationConfigError` ANTES de `guardSql`; mutante «al fallar la reserva, usar el
  pool general» ⇒ rojo.

### ⚪ B6 · La renovación del lease por la reserva compite con la barrera de RELACIONES del propio titular
- Escenario: el titular rechaza sus escrituras de roles sin leer la base (`src/manager.ts:995-1001`), pero
  `RelationsManager` no mira `#heldFreeze` y lee la barrera por la reserva (423-429). Una avalancha de `relate`
  reintentados en el proceso titular podría dejar sin conexión a `renewFreeze` (interval `leaseMs/3`, 731) → `lapsed`.
  Se publica (no es silencioso). Hace falta un caudal muy alto (lecturas de 1-2 ms). [L].
- Mitigación: test de A-4 con la reserva (no el pool general) saturada en el proceso titular; o la renovación con un hueco
  propio.

### ⚪ B7 · El helper nuevo de la reserva puede quedar fuera de la guardia `authority.write-connection`
- Escenario: la reserva se pide en un helper nuevo; `AUTHORITY_SITES` (`tests/guard_surface.spec.ts:5510-5521`) es lista
  cerrada por fichero y método ⇒ un mutante que quite `mode: 'write'` o derive desde `this.config` (con `replicas`) no lo
  ve ninguna guardia; solo el test 3c. 🟡.
- Mitigación: el helper entra en `AUTHORITY_SITES` con dos mutantes (sin `mode`, config con `replicas`).

### ⚪ B8 · Orden del spread del pool
- `{ min, max, acquireTimeoutMillis, ...poolOriginal }` deja ganar al consumidor (reserva tan grande como el pool, plazo
  largo). Mitigación: test que lee el pool efectivo de la reserva (`max`, `min`, `acquireTimeoutMillis`, `afterCreate`
  presente).

### ⚪ B9 · Tras un `patch()` legítimo: o 500 para siempre, o reservas sin límite
- «Si no corresponde, 500» deja todas las escrituras en 500 tras un `patch()`/`closeAll()`+reconexión legítimo; re-derivar
  sin soltar la vieja acumula pools hasta `max_connections`. Mitigación: comparar por el objeto `config` (sobrevive a la
  reconexión, cambia con `patch`), re-derivar y `release()` la anterior.

### ⚪ B10 · La señal «soy una escritura» no puede llevar un cliente
- `readAuthzCatalogVersion({ client })` ya es pública y acepta un cliente (`catalog_cache.ts:266-271`, exportada en
  `index.ts:34`). Si la costura (M-2) pasa «el cliente de la reserva» por parámetro o por `AsyncLocalStorage`, un `trx`
  puede acabar ahí por error (o un ALS que se fuga a continuaciones de `onWrite`). Las guardias de
  `CALLER_TRX_READS` lo verían en los casos espiados. Mitigación: la señal es un booleano/enum; el cliente lo resuelve el
  paquete desde `db` + nombre derivado, nunca lo recibe.

---

## Lo que intenté y NO se rompió
- **El freeze sigue mandando con una trx abierta antes del freeze** (punto 10): la barrera por una conexión en
  autocommit ve lo confirmado; el caso existente con CERO sentencias por la trx pasa en PG en la punta [E]. La reserva no
  cambia el orden barrera → escritura (`src/manager.ts:1007` antes de tocar el driver; `database_driver.ts:882-891`).
- **La ventana barrera → escritura** no crece de forma que importe: la promesa publicada ya es «una escritura que pasó su
  barrera entra» (`src/manager.ts:675-678`); con la reserva la espera del catálogo baja de 60 s a `acquireTimeoutMillis`.
- **Reserva agotada / plazo vencido ⇒ 503 cerrado:** `KnexTimeoutError` se clasifica como `E_AUTHZ_BACKEND_TIMEOUT`
  ([E] `02-medidas.md` 1.2); la barrera tiene `withDeadline` (`freeze.ts:117-123`).
- **La cancelación de knex no se bloquea sola:** `cancelQuery` abre una conexión CRUDA fuera del pool (PG y MySQL,
  `knex/lib/dialects/{postgres,mysql}/index.js` 312-322 / 227-237) [L]. Cuesta una conexión más contra `max_connections`.
- **Bloqueos de fila:** `withAuthzCatalogWrite` hace `FOR UPDATE` sobre la fila 1 (`catalog_cache.ts:439`); la reserva
  solo LEE la 1 (sin bloqueo en PG/InnoDB) y escribe la 2 (`FREEZE_ROW_ID = 2`, `freeze.ts:68`). Sin interbloqueo nuevo [L].
- **Réplicas:** doble defensa si se cumple §7.3 (`getWriteConfig()` quita `replicas`, 151; `mode: 'write'`). Test 3c lo fija.
- **Zona horaria:** la barrera compara milisegundos numéricos (`freezeIsLive`, 173-176); perder la TZ no cambia decisiones.
- **Un `trx` de la reserva pasado como `{ transaction }`** se rechaza: `assertCallerTransaction` compara por nombre con la
  primaria (`database_driver.ts:750`, `transaction_guard.ts:97`).
- **SQLite con base vacía** ⇒ `missingRow`/`unreadableVersionRow` ⇒ 503 (nunca «no congelado»).
- **openfga** `withSourceSnapshot`: confirmo la revisión (nada por `db` dentro de `fn`).
- **Delegación:** no admite `{ transaction }` (`manager.ts:610-614`); no entra en la ráfaga.
- **Hooks `onWrite`:** no retienen conexión de la reserva (cada consulta adquiere y suelta); un `authorize` dentro va por
  el pool general.

## Lo que no pude revisar
- Nada de la reserva existe: todo lo 🟡 depende de la implementación; no hay forma de ejecutarlo sin tocar `src/`.
- `tests/replicas_authority.spec.ts` y el cuerpo de `CALLER_TRX_READS`: no leídos enteros.
- Poolers (PgBouncer en modo transacción): la reserva no aísla nada si el pooler comparte las conexiones de servidor;
  no hay entorno para verlo. Afecta a la fórmula de §7.8.
- Si better-sqlite3 abre con `SQLITE_OPEN_URI` (formas `file:`): ❓.
- El chasis (`config/authorization.ts`, `role_assignment_policy.ts`): fuera de la sesión.

## Condiciones que exijo al plan
1. Identidad de la reserva por referencia (objeto `config` de origen en un `WeakMap` por `ConnectionManager`), no por
   hash; test de `patch()` con distinto `afterCreate` y del titular del freeze con la reserva cambiada (A1, B1, B9).
2. Una foto cargada por la reserva no se instala en el memo compartido sin esa comprobación (M1); `#load` no instala
   una versión menor ni reinicia la ventana (M3).
3. Con la opción apagada, una sola ranura de promesas: código idéntico; test 4 con un caso concurrente (M2).
4. La ranura de escritura conserva O-6 («espera y relee»); casos O-6/K4 con la reserva encendida (M4).
5. `acquireTimeoutMillis(reserva) < plazo total` de barrera y catálogo, validado al arrancar (M6).
6. El lease del relevo nunca en la reserva; test 5 incluye el relevo (M5).
7. Ningún fallback (ni pool general, ni trx del llamante); error de derivación = 500 antes de `guardSql` (B5).
8. Lista de `:memory:` ampliada o lista blanca (B2); helper nuevo en `AUTHORITY_SITES` con dos mutantes (B7).
9. La señal de la costura es un booleano/enum, nunca un cliente (B10).

## Postura (desde la seguridad) sobre las cuatro preguntas
- **A-2 (capacidad nueva ⇒ mover cuentas literales):** a favor de ampliar la lista cerrada **solo** con las cuentas
  nombradas (`contract_harness` 103-105, `relations_harness` 117-121, `ROLE_KEYS`/`RELATION_KEYS`/`CAPABILITY_KEYS`).
  La seguridad de la barrera no depende de la capacidad (la barrera la lee el manager), pero la cara `false` evita que un
  driver de terceros prometa en silencio. Ningún assert de comportamiento.
- **M-1 (lecturas del relevo en la reserva):** **no en E3b** salvo que la condición 1 (identidad) cubra también la
  conexión de la outbox y el test 5 incluya el relevo. El relevo cuesta +1 fijo, no escala con N; meterlo añade la
  superficie del escenario 5 de A1 (aplicar cambios de otra base) a cambio de poco. Si queda fuera, decirle a José que
  D-13 no tiene efecto observable en E3b.
- **M-4, segunda parte (plazo total también en el catálogo de `authorize`):** **no en E3b**. Esperar 60 s o recibir un 503
  a los 5 s son las dos respuestas cerradas; cambiarlo rompe «apagada = hoy». Arreglar aparte el texto que miente sobre el
  plazo (medidas 1.2).
- **B2 de E3a (contrato del parámetro `authority` para drivers de terceros):** **sí, si se acepta A-2**: protege una
  decisión (delegación leída de una réplica por un driver ajeno), que pesa más que la capacidad de E3b, y mueve las mismas
  cuentas una sola vez. Si A-2 no se acepta, que vaya aparte, no se pierda.

## ¿Esta propuesta resuelve lo que el acta pretendía?
Sí en su mecánica (con D-9 aplicado por el consumidor, N escrituras con pool N dejan de esperarse y la barrera sigue
fuera de la trx), pero solo «sin perder el freeze» si el plan fija que la reserva se identifica por referencia y no por
hash: es el único punto donde una reserva equivocada convierte el arreglo de disponibilidad en un bypass del freeze y en
un catálogo ajeno decidiendo `authorize`.
