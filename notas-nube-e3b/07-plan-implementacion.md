# 07 · Plan de implementación de E3b, cerrado con el acta del juez

> **Actualización 2026-12-08:** José firmó A-2 y pidió aplicar la recomendación en D-4 y D-5. El texto literal y lo
> que cambia están en `10-firmas-2026-12-08.md`, que manda sobre el estado que figura abajo.

- Autor: analista técnico del panel E3b (fase 5).
- Modelo: **opus**.
- Paquete: `@jantstack/adonis-authz`, repo `/home/user/adonis-authz`, rama `nube/e3b-diseno`, punta de código `3564e4c`
  (2.5.2 sin publicar).
- Este plan manda sobre `notas-nube-e3b/03-analista.md` (primera versión). Donde difieren, gana este, y este sigue al
  acta del juez (`notas-nube-e3b/06-juez.md`).
- Se basta solo. Quien lo ejecute no tiene que haber leído el panel ni decidir nada de diseño. Las notas se citan por
  fichero y sección; las condiciones van en la letra.
- Todo `fichero:línea` es de la punta `3564e4c`, salvo que diga otra cosa.
- Etiquetas de evidencia: [L] leído en el código, [M] medido en la fase 2 (`notas-nube-e3b/02-medidas.md` y
  `notas-nube-e3b/medidas/`), [E] ejecutado en esta sesión.

---

## Para el coordinador

Ninguna condición del juez contradice una firma del dueño. Hay cuatro puntos en los que la letra del acta choca con el
código o deja un hueco. En cada uno el plan propone una salida; la implementación la aplica si nadie dice lo contrario.

1. **`freezeAnchor` contra «resolver antes de `freezeSql`/`guardSql`» (acta §4.b y condición 15).**
   - El ancla de la guardia (`tests/guard_surface.spec.ts:5619`) son las dos primeras líneas de `readFreezeRow`
     (`src/freeze.ts:153-154`), byte a byte y seguidas. La condición 15 prohíbe tocarla.
   - Por eso no cabe una línea nueva entre `opts(options)` y `freezeSql(...)` que resuelva el nombre de la reserva.
   - **Salida:** la resolución va en la línea del cliente, dentro del callback:
     `authorityClient(db, writeLaneConnection(options.lane))`. Sigue siendo antes de cualquier SQL, porque `guardSql`
     ejecuta `fn()` dentro de su `try` (`src/shared/backend_guard.ts:341-361`) y deja pasar intacto todo error `E_AUTHZ_*`
     (`:362`, `isAuthzError` en `:30-32`).
   - `writeLaneConnection` comprueba `db.manager.has(nombre)` y lanza 500 `E_AUTHZ_CONFIG` propio, así que el
     `E_UNMANAGED_DB_CONNECTION` crudo de Lucid (que sí saldría como 503) no se alcanza nunca.
   - Lo prueba CA-11: 500 `E_AUTHZ_CONFIG`, cero sentencias en cualquier knex, nunca 503. La misma forma se usa en los
     otros tres sitios del freeze, para que los `find` sean simétricos.
2. **El `timeoutMs` del catálogo no está en la config raíz.**
   - Vive en las opciones del driver `database` (`src/drivers/database_driver.ts:441, 546, 586`) y llega al
     `CatalogCache` (`src/catalog/catalog_cache.ts:574`). `defineConfig` no lo ve.
   - Por eso «validado al arrancar contra `min(freezeTimeoutMs, 5000, timeoutMs del catálogo)`» (condición 8) solo se
     puede hacer en dos tiempos:
     - (a) `defineConfig` valida contra `min(freezeTimeoutMs ?? 5000, 5000)` y fija el defecto
       `floor(0,8 × ese mínimo)`, que es 4000 con los valores por defecto;
     - (b) al resolver el driver por primera vez (`manager.driver()`, `src/manager.ts:500-527`) y en el primer uso de
       `[WRITE_VIEW]`/`[WRITE_FRESH_VIEW]` (un `CatalogCache` propio), el `CatalogCache` compara con su `#timeoutMs`.
   - Si `acquireTimeoutMs` vino **explícito** y no es estrictamente menor que ese valor: 500 `E_AUTHZ_CONFIG`.
   - Si vino **por defecto**: el carril de esa caché usa `floor(0,8 × min(defecto anterior, timeoutMs del catálogo))`,
     sin error.
   - **Propuesta del analista.** Si el coordinador prefiere 500 también en el caso por defecto, cambia una línea.
3. **G-0 y `withWriteAuthorityPool` (riesgo del acta §10, ya resuelto en el código).**
   - El inventario por reflexión sobre `DatabaseAuthorizationDriver.prototype` (`tests/guard_surface.spec.ts:6206-6209`)
     pone rojo cualquier método sin clasificar.
   - El método nuevo necesita **una fila** en `DB_NOT_FACT_READS` (`:5978-5990`):
     `withWriteAuthorityPool: 'VISTA por prototipo: hereda los métodos medidos'`. Es la misma fila que ya tienen
     `withClock` y `withChainResolver` (`:5980-5981`).
   - No es una exención ni cambia un assert, porque la tabla es una clasificación. Pero está en una guardia protegida.
     El plan la pone en C5 (que ya exige A-2) y la declara en §9.2.
   - **Si el coordinador considera que cuenta como assert**, hay que añadirla a la lista de A-2 antes de preguntar a
     José.
4. **`openScratchDatabase()` en la pata `:memory:` (riesgo del acta §10).**
   - Con `TEST_DB=sqlite` devuelve otra base `:memory:` (`tests/helpers/app.ts:203-205`), no un fichero.
   - Los mutantes de tipo 2 (acta §4.j) montan en la pata `:memory:` una primaria de FICHERO con un ayudante local de
     `guard_surface.spec.ts`. Copia el truco de `withReplica` (`tests/replicas_authority.spec.ts:62-91`) y el
     `mkdtempSync` de `tests/helpers/app.ts:207-209`.
   - No hace falta tocar `tests/helpers/app.ts`.
   - Si ese ayudante no funciona en la pata `:memory:`, el mutante cae a tipo 1 (fuente) y se declara, como dice el
     acta.

**Resolución del coordinador (2026-12-08, aplicado sin firma; ninguna amplía el alcance):**
- Punto 1: se acepta la salida (resolver en la línea del cliente; CA-11 lo prueba).
- Punto 2: se acepta la validación en dos tiempos, con recorte silencioso solo cuando el valor es el de por defecto.
- Punto 3: por prudencia, la fila `withWriteAuthorityPool` de `DB_NOT_FACT_READS` **se declara dentro de la pregunta
  A-2** a José (`08-preguntas-jose.md`, pregunta 1). Es clasificación y no un assert, pero vive en una guardia
  protegida. Ya iba en C5, que exige A-2, así que el orden de commits no cambia.
- Punto 4: se acepta.

Coherencia con `notas-nube-e3b/08-preguntas-jose.md`: la numeración de commits de este plan es la que esa nota cita.
«Sin A-2: C1 a C4 y para».

---

## 1. Alcance

### 1.1 Qué se arregla

Hoy, N escrituras con `{ transaction }` a la vez, con `pool.max = N`, fallan todas con 503 `E_AUTHZ_BACKEND_TIMEOUT`
(`freeze.read`) a `freezeTimeoutMs` en PG y MySQL. Con N = P−1 entran todas [M, `02-medidas.md` §1.1,
`medidas/burst.*.log`].

La causa es que la autoridad (la barrera del freeze y el catálogo) pide una conexión del mismo pool que retienen las
transacciones.

E3b añade una opción apagada por defecto, `writeAuthorityPool`. Deriva de la primaria una reserva pequeña por la que va
**solo** la autoridad de las escrituras.

### 1.2 Sitios que se tocan (punta `3564e4c`)

| Sitio | `fichero:línea` | Qué cambia |
|---|---|---|
| Config raíz | `src/define_config.ts:192-204` (`freezeTimeoutMs`), `:389-406` (`AUTHORIZATION_CONFIG_KEYS`) | Clave `writeAuthorityPool`, su validación y su tipo |
| Provider | `providers/authz_provider.ts:34, 55-64` | Pasa la opción a `RelationsManager`; deriva al resolver el manager si está encendida |
| Ayudante nuevo | `src/shared/write_authority_pool.ts` (nuevo) | Clase marcada `WriteAuthorityPool`, registro `WeakMap`, derivación, lista blanca de `:memory:`, `writeLaneConnection` |
| Ayudante de autoridad | `src/shared/authority_client.ts:21-39` | **No cambia** (condición 15). Ya acepta `connectionName` |
| Freeze | `src/freeze.ts:94-103` (`FreezeSqlOptions`), `:155` (`readFreezeRow`), `:265-266` (acquire), `:340-341` (renew), `:378-379` (release) | `FreezeSqlOptions.lane?`; el cliente de los cuatro sitios pasa a `authorityClient(db, writeLaneConnection(options.lane))`; se actualiza el docblock 97-101 |
| Manager de roles | `src/manager.ts`: `freeze()` 680-736 (acquire 705-708, timer 729-733), `#renewHeldFreeze` 744-758, `unfreeze` 771, `freezeStatus` 827, `lastFreezeStatus` 853, `#tokenLapsed` 969, `#assertNotFrozen` 993-1012, `driver()` 500-527, `#resolvedRoles` 3298-3323 (`:3304`), aviso 429-445 | Pasa `lane` a todo el SQL del freeze; aplica la vista `withWriteAuthorityPool` en `driver()` (C5); `#resolvedRoles` lee por `[WRITE_VIEW]` |
| Manager de relaciones | `src/relations/manager.ts:98-113` (opciones), `:423-429` (`#assertNotFrozen`) | Opción `writeAuthorityPool`; el carril se decide **dentro** de `#assertNotFrozen`. Los llamantes 440/466/557/582/704/722 no cambian |
| Catálogo | `src/catalog/catalog_cache.ts:545-714` (`CatalogCache`), `:686-713` (`#load`, `:696`) | Dos carriles solo con la opción; `[WRITE_VIEW]`/`[WRITE_FRESH_VIEW]`; instalación monótona. **`:271` no cambia** |
| Driver `database` (C5, A-2) | `src/drivers/database_driver.ts:554-582` (capacidades), `:584-586` (catálogo), `grant` 872-955 (`:882, :884`), `revoke` 980 (`:992, :997`), `deny` 1045 (`:1047`), `removeDeny` 1089 (`:1091`), `findPermission` 797-798 | `withWriteAuthorityPool(lane)` (vista por prototipo, como `withClock`); capacidad `writeAuthorityPool: true`; las cuatro escrituras leen el catálogo por el carril |
| Puerto y contrato (C5, A-2) | `src/types.ts:388` (`AUTHORIZATION_DRIVER_CAPABILITY_KEYS`), `:414` (`normalizeAuthorizationCapabilities`); `src/testing/contract.ts:263-266` (`OPTIONAL_DRIVER_CAPABILITIES`), `:5129` (`BOTH_FACES_REQUIRED`) | Clave D15 opcional, normalizada a `false`; método opcional `withWriteAuthorityPool?`; sus dos caras |

### 1.3 Qué no se toca

- El árbol del consumidor.
- Las lecturas de hechos.
- `authorize` y demás lecturas.
- La delegación (`src/manager.ts:3948`).
- El relevo de la outbox y su lease (`src/scope_outbox.ts:534-606`).
- Las relaciones, salvo la barrera.
- `openfga`, salvo la barrera.
- `README.md` y `CLAUDE.md` (D-8 y D-10 abiertas).
- `authorityClient`, `authorityViolations`, `freezeAnchor`, el ancla de 5628 y `requeueAnchor`.

---

## 2. Diseño (§7 del encargo tal como queda tras el juez)

### 2.1 Nombres (acta §4.h; fijados)

| Qué | Nombre |
|---|---|
| Opción de config (raíz de `AuthorizationConfig`) | `writeAuthorityPool: { max: number; acquireTimeoutMs?: number }` |
| Capacidad del puerto de roles | `writeAuthorityPool?: boolean` |
| Método opcional del puerto | `withWriteAuthorityPool?(lane: WriteAuthorityPool): AuthorizationDriver` |
| Tipo interno, opaco en el tipo público | `WriteAuthorityPool` |
| Campo interno del freeze | `FreezeSqlOptions.lane?: WriteAuthorityPool` |
| Métodos de la caché (Symbols no exportados) | `[WRITE_VIEW](lane)`, `[WRITE_FRESH_VIEW](lane)` |
| Conexión derivada | `<origen>~authz-write-authority~<n>` |
| Propiedad de guardia nueva | `authority.write-lane` |

### 2.2 Comportamiento con la opción APAGADA (todos los motores)

- Mismas sentencias, misma conexión y mismo orden que `3564e4c`.
- No se crea ninguna conexión derivada; `db.manager.connections` no cambia.
- Todo va por un solo knex, el de la primaria.
- Un solo hueco de promesa en la caché: sin carriles, el código de hoy.
- `CALLER_TRX_READS` idéntica.
- **Única diferencia visible:** `capabilities()` gana una clave, `writeAuthorityPool`, que es `false` en los drivers que
  no la declaran. Esto solo con A-2 (C5).
- Siguen en pie, sin moverse: `tests/catalog_cache.spec.ts:693` (`catalogReads == 3`) y `:388-401` (20 `authorize`
  comparten una lectura de versión).

### 2.3 Comportamiento con la opción ENCENDIDA, por motor

| Motor | Qué pasa | Qué se promete |
|---|---|---|
| PostgreSQL, MySQL | Reserva en autocommit; cada sentencia toma una conexión y la suelta | Con D-9 aplicada, N escrituras `{ transaction }` con `pool.max = N` entran todas (CA-1, CA-2, CA-3) |
| sqlite-file | Reserva derivada igual. El motor serializa a los escritores (`SQLITE_BUSY`, con reserva o sin ella [M §1.3]) | **Solo** que la autoridad no espera al pool. N trx retienen una conexión cada una SIN leer (si leen, `BUSY_SNAPSHOT`); N escrituras en serie, cada una confirma antes de la siguiente; ninguna acaba en `freeze.read` vencido |
| SQLite `:memory:` | 500 `E_AUTHZ_CONFIG` al resolver el manager, con cero sentencias, por **lista blanca** (§2.11) | Nada. Apagada, se queda como hoy: pool 1, 503 a `freezeTimeoutMs` |
| `beginGlobalTransaction` (tests de un consumidor del paquete) | La reserva es otra conexión con nombre y no ve lo no confirmado de la trx global. Un freeze tomado dentro **sí** confirma | Se documenta con la letra de los dos errores (§8); no se programa nada |

**`beginGlobalTransaction`: los dos errores que puede ver el consumidor.**
- **Catálogo:** 503 `catalog.version`, con el texto de `src/catalog/catalog_cache.ts:251-258` («…no tiene una versión
  legible del catálogo (…): …. Probablemente la migración 2.0 no está aplicada (siembra la fila); sin ella no se sirve
  ningún catálogo.»).
- **Freeze:** 503 `freeze.row`, con el texto de `src/freeze.ts:125-136` («…no se puede leer el freeze compartido (…).
  Probablemente la migración 2.0 no está aplicada …»).

### 2.4 La costura: un objeto marcado, nunca un cliente (acta §4.c)

- **`WriteAuthorityPool`** es una clase interna de `src/shared/write_authority_pool.ts`. No se exporta desde `index.ts`
  ni desde ningún `exports` de `package.json` (`:43-57`). Guarda:
  - la referencia al `Database` (`db`);
  - el `ConnectionManager` (`db.manager`);
  - `max`;
  - `acquireTimeoutMs`;
  - si `acquireTimeoutMs` vino explícito.
- **Nunca expone un cliente.** El único que lo traduce a nombre es `writeLaneConnection(lane)`. El cliente se pide
  siempre a `authorityClient(db, nombre)`, con `mode: 'write'` (`src/shared/authority_client.ts:21-39`).
- **Freeze:** `FreezeSqlOptions.lane?: WriteAuthorityPool`. Las funciones del freeze no se exportan desde `index.ts`.
- **Roles:** el manager guarda su `lane` (se construye a partir de la config). La pasa a:
  - todas las llamadas al SQL del freeze;
  - `#resolvedRoles`;
  - `driver()`, que aplica `driver.withWriteAuthorityPool?.(lane)` con el mismo patrón que `withClock`
    (`src/manager.ts:513-522`), y solo si `driver.capabilities.writeAuthorityPool === true` (C5).
- **Relaciones:** `RelationsManager` recibe la opción y el `lane` se usa **dentro** de `#assertNotFrozen`
  (`src/relations/manager.ts:423-429`).
- **Catálogo:** `CatalogCache` gana `[WRITE_VIEW](lane)` y `[WRITE_FRESH_VIEW](lane)`, con Symbols del módulo no
  exportados.
  - La versión se lee con `readAuthzCatalogVersion({ client })`, con `client = authorityClient(db, writeLaneConnection(lane))`
    envuelto en `withDeadline`.
  - La línea `src/catalog/catalog_cache.ts:271` **no cambia**.
- **El `lane` NUNCA viaja en `WriteOptions`.** Ningún método público lo lee de sus `options`.
- **Config:** solo acepta `{ max, acquireTimeoutMs? }`. Un trx, un `QueryClient`, una función o cualquier otra clave dan
  500.
- **Consecuencia que se declara en el CHANGELOG:** un driver de terceros no puede declarar `true` con honestidad en
  2.5.3, porque los Symbols no se exportan.

### 2.5 Identidad por referencia (acta §4.a, §4.b; condición 1)

- **Registro.** `WeakMap<ConnectionManager, Map<origen, Entrada>>`. Cada entrada guarda:
  - el nodo (`db.manager.get(origen)`) y su objeto de config **tal como estaban al derivar**;
  - el nombre derivado;
  - un `Map<clave(max, acquireTimeoutMs), nombre>`.
- **En CADA uso** (`writeLaneConnection(lane)`):
  1. `origen = db.primaryConnectionName`, leído en ese momento. Nunca se captura al construir.
  2. `nodo = db.manager.get(origen)`. Si no existe (`release`), 500 `E_AUTHZ_CONFIG`, nombrando el origen y la opción.
  3. Si `nodo !== entrada.nodo` o `nodo.config !== entrada.config`, se **re-deriva**: nombre nuevo con contador y
     `db.manager.add`. La reserva vieja se cierra con `db.manager.close(viejo, true)` sin esperar
     (`connection/manager.js:123-151` para `patch`, `:201-208` para `release`).
  4. `db.manager.has(nombre)`. Si no está, 500 `E_AUTHZ_CONFIG`.
  5. Devuelve el nombre.
- **Nombre.** `<origen>~authz-write-authority~<n>`, empezando en `n = 0`; si `db.manager.has(nombre)`, sube `n`.
  - `manager.add()` no hace nada si el nombre existe (`connection/manager.js:89-91`). Por eso el nombre único es la
    defensa.
  - Sin hash: un hash no ve las funciones de config y metería la contraseña en los logs (auditor A1; B-3).
- **Dos tamaños.** Dos managers con la misma clave `(max, acquireTimeoutMs)` sobre el mismo origen comparten reserva.
  Con claves distintas hay dos reservas y **un aviso**: «dos tamaños de reserva para la misma conexión: N conexiones
  más».
- **Coste:** una lectura de `Map` y dos comparaciones de identidad por sentencia.
- **Riesgo declarado:** un `patch()` con **el mismo** objeto de config mutado no se detecta (acta §10).

### 2.6 Derivación de la config (acta §5.2; condición 13)

- **Origen.** `db.manager.get(origen).config`.
- **Copia sin `replicas`**, reproduciendo `getWriteConfig()` (`@adonisjs/lucid/build/src/connection/index.js:137-170`):
  - `connection`: la de `replicas.write` fusionada sobre la principal si es objeto, o tal cual si es cadena o función;
  - `pool`: `{ ...origen.pool, ...replicas.write?.pool }`.
- **Resultado:** `{ ...raiz, replicas: undefined (borrada), pool: { ...poolFusionado, min: 0, max, acquireTimeoutMillis: acquireTimeoutMs } }`.
  - Primero el pool del consumidor y después los valores de la reserva.
  - **Se conserva `afterCreate`**: `search_path`, zona horaria, pragmas de SQLite.
- **Nunca se muta el origen.** Sin réplicas, `getWriteConfig` devuelve el mismo objeto (`index.js:138-149`). Copia
  superficial de la raíz y del `pool`.
- **Modo.** El cliente se pide con `authorityClient(db, nombre)`, que usa `mode: 'write'`.
- **knex** toma el menor de `acquireConnectionTimeout` y `pool.acquireTimeoutMillis` (`knex/lib/client.js:253-265`), así
  que `acquireTimeoutMillis` basta.
- **El nombre no lleva secretos:** solo el nombre del origen y un entero.

### 2.7 Cuándo se deriva

- Con la opción encendida, al resolver el manager del contenedor (provider, `providers/authz_provider.ts:55-64`). Así,
  un `:memory:` no arranca (500).
- Un manager construido a mano deriva en el primer uso.
- **Con la opción apagada no se deriva nunca.** Ni al arrancar ni al escribir.

### 2.8 Todo el SQL del freeze por la reserva (condición 5; A-4)

- **Por la reserva**, con cualquier driver, cuando la opción está encendida:
  - las cuatro funciones de `src/freeze.ts`: `readFreezeRow` (155), `acquireFreezeOutcome` (265-266), `renewFreeze`
    (340-341), `releaseFreeze` (378-379);
  - todos sus llamantes en `src/manager.ts`: `freeze()` 705-708, el timer 729-733, `#renewHeldFreeze` 748, `unfreeze`
    771, `freezeStatus` 827, `lastFreezeStatus` 853, `#tokenLapsed` 969, `#assertNotFrozen` 993-1012 (la barrera de
    toda escritura de roles y de `scopes.*`), y la barrera del relevo 1298/1611 y del requeue 1999 (lo único del relevo
    que pasa por aquí es la barrera, que es del manager);
  - en relaciones, `#assertNotFrozen` (`src/relations/manager.ts:423-429`).
- **La renovación del lease también va por la reserva.** Es autoridad del operador, no de una escritura. Se le informa a
  José (A-4, sin firma).

### 2.9 El catálogo (acta §4.d; condición 7)

1. **Dos carriles solo con la opción encendida.**
   - Sin `lane`, el código de hoy: un `#loading` y un `#checking` (`src/catalog/catalog_cache.ts:551-552`).
   - Con la opción, el carril de escritura tiene su propio `#writeLoading` y su propio `#writeChecking`.
   - El estado instalado se comparte: `#view`, `#version`, generación, `#checkedAt`.
2. **Instalación monótona.** En `#load`, en la misma generación:
   - no se instala si la versión instalada es mayor que la leída;
   - no se toca `#checkedAt`;
   - la foto leída se devuelve solo a quien la pidió.
3. **O-6 en el carril de escritura.** `[WRITE_FRESH_VIEW](lane)` espera solo la carga de SU carril y después re-lee la
   versión por la reserva. Nunca espera el `#loading` general (hoy `:619`).
4. **Un solo memo.** No hay una caché por carril (el M1 del auditor quedó rebajado).
5. **`authorize` nunca se suma a una promesa de la reserva** (C2.6). `view()` y `freshView()` sin carril no miran los
   campos del carril de escritura.

Quién usa el carril de escritura:
- `grant`, `revoke`, `deny` y `removeDeny` del driver `database`, a través de la vista `withWriteAuthorityPool`. Esto
  incluye `findPermission` (797-798) cuando lo llaman `deny`/`removeDeny`. Solo en C5.
- `#resolvedRoles` (`src/manager.ts:3304`) cuando lo llama una escritura (`grant`/`revoke` con hook `onWrite`). Se
  aplica en C4, porque es la caché propia del paquete y no depende de la capacidad.

### 2.10 Plazos (acta §4.e; condición 8)

- **Regla:** `acquireTimeoutMs < min(freezeTimeoutMs, 5000, timeoutMs del catálogo)`, estrictamente.
  - 5000 es el plazo de las sentencias del lease: `src/manager.ts:707, :748` solo pasan `{driver}`, y
    `src/freeze.ts:73` fija `DEFAULT_FREEZE_TIMEOUT_MS = 5_000`.
  - El `timeoutMs` del catálogo tiene su defecto en `src/catalog/catalog_cache.ts:574`.
- **Defecto:** `floor(0,8 × min)`, que da 4000 con los valores por defecto.
- **Cuándo se valida:** en dos tiempos, según el punto 2 de «Para el coordinador».
- **Cada lectura de la reserva lleva su plazo total:**
  - el freeze, el `withDeadline` que ya tiene `freezeSql` (`src/freeze.ts:117-123`);
  - la versión y la carga del carril de escritura, un `withDeadline` nuevo al `timeoutMs` de la caché, por sentencia.
- **Por qué estrictamente menor.** `withDeadline` no cancela el `acquire` de tarn (`backend_guard.ts:370-377`). Con el
  `acquire` de la reserva por debajo del plazo, una petición vencida no deja en la cola una espera huérfana de 60 s.
- **Peor caso declarado de un `grant` en frío con la reserva saturada:** barrera (≤ `freezeTimeoutMs`) más 4 sentencias
  de catálogo (≤ 4 × `timeoutMs`). No se añade un plazo por operación.

### 2.11 `:memory:` por lista blanca (acta §5.4; condición 11)

- **Clientes SQLite:** `sqlite`, `sqlite3`, `better-sqlite3`, `libsql`. Cualquier otro cliente (`pg`, `mysql2`…) se
  acepta sin mirar.
- **Un cliente SQLite se acepta SOLO si** `connection` es un objeto y `connection.filename` (o `connection.url`, para
  libsql) cumple todo esto:
  - es una cadena no vacía;
  - no es `':memory:'`, en ninguna combinación de mayúsculas;
  - no empieza por `file::memory:`, en ninguna combinación de mayúsculas;
  - no contiene `mode=memory`, en ninguna combinación de mayúsculas.
- **Todo lo demás es 500 `E_AUTHZ_CONFIG`:** `filename` vacío, `undefined` o `null`; `connection` como cadena o como
  función; `cache=shared` con memoria.
- **Lado negativo (se aceptan):** `'/tmp/memory.sqlite'`, `'file:data.db?mode=rw'`, `'memory'`.

### 2.12 Nunca hay camino alternativo (condición 2)

- Un fallo de derivación, de identidad o de registro es 500 `E_AUTHZ_CONFIG`, antes de cualquier sentencia.
- Nunca se cae al pool general (`authorityClient(db)` sin nombre) ni a la trx del llamante.
- Un fallo de la reserva (saturada o caída) acaba siempre en 503 o 500. Nunca en un «no congelado».

### 2.13 La reserva no retiene y pide (condición 9)

- No hay transacciones en la reserva. Una regla de fuente prohíbe `.transaction(` sobre ella.
- Cada sentencia toma una conexión y la suelta; la carga del catálogo son 3 o 4 sentencias en serie.

### 2.14 Driver sin la capacidad (C5; acta §4.g.2)

- La barrera sí va por la reserva, porque es del manager.
- El catálogo sigue por el pool general.
- El manager avisa **una vez por manager raíz** (no por vista), nombrando el driver y la opción. El aviso se silencia
  con `warnOnOptInSecurity: false`, como el aviso existente (`src/manager.ts:429-445`).
- Sin A-2 no existe la capacidad, así que tampoco hay aviso (C1-C4).

### 2.15 Cierre limpio (condición 13)

- La reserva se registra en el `ConnectionManager` de Lucid. `db.manager.closeAll()` recorre todas sus conexiones,
  también las añadidas en caliente (`connection/manager.js:194-196`).
- Así el apagado del provider y el `teardown()` del harness la cierran.
- Con `min: 0` no queda ninguna conexión abierta en reposo.

### 2.16 Desviaciones respecto a §7 del encargo (numeradas)

| # | §7 decía | Queda | Motivo | Quién lo pidió |
|---|---|---|---|---|
| 1 | 3 · nombre por hash de la config | Contador e identidad por referencia (`WeakMap` por `ConnectionManager`, nodo y objeto de config) | El hash no ve las funciones de config (`afterCreate`), colisiona con `search_path` distintos y mete la contraseña en logs | Auditor A1 (ALTO), revisión B-3; juez §4.a |
| 2 | 3 · 500 si la config no coincide | Re-derivar; 500 solo si el origen ya no existe | `patch()` es la vía documentada de Lucid; con un 500, toda escritura fallaría hasta reiniciar | Analista; auditor B9; juez §4.b |
| 3 | 3 · origen fijo | `db.primaryConnectionName` se re-lee en cada uso | Es reasignable (`tests/replicas_authority.spec.ts:82`) | Juez §4.a |
| 4 | 1 · `acquire` «corto» | Estrictamente menor que el plazo total más pequeño, incluidos los 5000 del lease; defecto 0,8× | Una espera huérfana en la cola; el lease usa 5000 y no `freezeTimeoutMs` | Auditor M6; juez §4.e |
| 5 | 1 · «lease incluido», recomendado | Condición; solo el lease del freeze; el relevo queda fuera | Sin la renovación, el freeze caduca con el pool general agotado | A-4; M-1; juez §4.f |
| 6 | 2 · una promesa por cliente | Carriles solo con la opción, instalación monótona, O-6 en el carril de escritura, un solo memo | Apagada = hoy; la foto vieja; O-6 | Auditor M2/M3/M4; tester C2; juez §4.d |
| 7 | 4 · una reserva por conexión del driver | Solo la primaria; D-13 se cumple pero solo es observable en negativo (CA-12) | Todo lo que va por la reserva vive en la primaria | A-3, M-1; juez §4.f |
| 8 | 5 · nombres y los dos puertos | `writeAuthorityPool`; capacidad solo en roles | En relaciones lo único que sale de la trx es la barrera, que es del manager | Analista y tester; juez §4.g, §4.h |
| 9 | 5 · cara `false` «no promete nada» | Observable: aviso, catálogo por la primaria y barrera por la reserva | Una cara sin observable no se puede juzgar | Tester T-M4; juez §4.g.2 |
| 10 | 7 · lista cerrada para `:memory:` | Lista blanca que cubre `filename` y `url` | Una lista cerrada deja pasar formas nuevas | Auditor B2, revisión B-2; juez §5.4 |
| 11 | Tests 1 (sqlite-file), 3b y 4 | sqlite-file en serie; `patch` y `release`+`add`; foto previa sacada antes de tocar `src/` | `SQLITE_BUSY`; identidad; «apagada = hoy» medible | Tester T-A3, M-5, T-M1; juez §6 |
| 12 | (nuevo) resolver antes de `guardSql` | La resolución va en la línea del cliente, dentro del callback, antes de cualquier SQL | `freezeAnchor` (condición 15) | Analista (este plan; «Para el coordinador» 1) |
| 13 | (nuevo) validar al arrancar | En dos tiempos | El `timeoutMs` del catálogo vive en el driver | Analista («Para el coordinador» 2) |

---

## 3. Las 16 condiciones del juez (copiadas en la letra de `06-juez.md` §6), con sus CA

1. **Identidad por referencia:** `WeakMap` por `ConnectionManager`. En cada uso se lee el origen en
   `db.primaryConnectionName` y se compara el nodo y el objeto de config. Sin hash; el nombre lleva un contador.
   Tests: `patch()` con otro `afterCreate` en PG (`search_path`); `release` + `add`; cambio de
   `db.primaryConnectionName`; el titular del freeze con la reserva cambiada: el freeze no se toma, o se toma en la
   base correcta. Mutantes: `reserve.fixed-name`, `reserve.no-revalidate`, `reserve.origin-captured`.
   → **CA-10**
2. **Ningún camino alternativo.** Un fallo de derivación es 500 `E_AUTHZ_CONFIG` antes de `guardSql`. Nunca se cae al
   pool general ni a la trx del llamante. Mutante: `reserve.fallback-general`. → **CA-11**
3. **La señal es el objeto marcado `WriteAuthorityPool`, nunca un cliente.** No viaja en `WriteOptions`. La config solo
   acepta `{ max, acquireTimeoutMs? }`. El tipo público es opaco. Tests CA-7 y C6.2; mutante `lane.from-options`.
   → **CA-7** (y CA-18 para la forma de la config)
4. **D-7 en las dos direcciones:** ninguna lectura toca la reserva (CA-16/C1.3, obligatorio); `authorize` no se suma a
   una promesa de la reserva (C2.6). Mutante: `reserve.authorize-through-reserve`. → **CA-16**
5. **Todo el SQL del freeze por la reserva, incluida la renovación** (A-4, ya aplicado). Test C1.5/CA-6: con un lease
   de 600 ms y el pool general agotado durante 1,5 s, el freeze devuelve `lapsed: false` y la escritura siguiente es
   503 `E_AUTHZ_FROZEN`. Mutante: `reserve.renew-general`. → **CA-6**
6. **El freeze sigue mandando con la reserva encendida:** una trx abierta antes del freeze recibe 503 `E_AUTHZ_FROZEN`
   (copia de `freeze.spec.ts:951-1060`, en F, PG y MySQL), más la variante «reserva caliente» en MySQL (C7.3).
   Mutantes: «la barrera por `options.transaction`» y «una trx en la reserva». → **CA-5**
7. **El catálogo:** dos carriles solo con la opción encendida; instalación monótona que no toca `#checkedAt`; O-6 en el
   carril de escritura; casos C2.1-C2.6 (tres entradas por dos estados, más la foto vieja y el inverso); los casos
   O-6/K4 que ya existen, corridos con la opción encendida; mutantes m1-m5. → **CA-8, CA-9** (C2.6 en **CA-16**)
8. **Plazos:** `acquireTimeoutMs < min(freezeTimeoutMs, 5000, timeoutMs del catálogo)`, validado al arrancar. Cada
   lectura de la reserva lleva `withDeadline`. Test C1.4/CA-20: con la reserva retenida, 503 al plazo y no a los 60 s.
   Mutantes: `reserve.no-deadline` y `reserve.no-acquire-timeout`. → **CA-20** (validación en **CA-18**)
9. **La reserva no retiene y pide (C6.1).** Con `max: 1` y el pool general agotado, cada operación termina en menos de
   2 s: `grant`, `revoke`, `deny`, `removeDeny`; `relate`, `unrelate`, y `deny`/`removeDeny` de relaciones;
   `attached`, `moved`, `detached`; con hook `onWrite` y `requireWithin`. Mutante: `reserve.hold-and-ask`. Una regla de
   fuente prohíbe `.transaction(` sobre la reserva. → **CA-14**
10. **Apagada = hoy:** la foto previa se saca sobre `3564e4c` antes de tocar `src/` (en el commit C1), con sentencias
    por conexión; `db.manager.connections` no cambia; todo va por un solo knex; `CALLER_TRX_READS` no cambia
    (`git diff 3564e4c` vacío en la constante); mutantes: `reserve.on-by-default` y «derivar al arrancar». → **CA-17**
11. **`:memory:` por lista blanca**, con un caso por cada forma y el lado negativo (C7.1), más la integración (C7.2).
    → **CA-15**
12. **Ráfagas que salen rojas hoy:** CA-1, CA-2 y CA-3 (`grant`, `relate` y `scopes.attached`) en PG y MySQL con
    `Promise.all`; las mismas en sqlite-file en serie; CA-4 de caracterización (el árbol leído por `db` sigue en rojo
    con `E_AUTHZ_RESOLVER_FAILED`), con un `acquireConnectionTimeout` corto en una conexión dedicada (T-M10).
    → **CA-1, CA-2, CA-3, CA-4**
13. **Derivación:** en PG, `afterCreate` con `search_path` (C3.1); una réplica no se usa nunca (C3.5); el nombre no
    lleva secretos y la config de origen no se muta (C3.6); el pool efectivo de la reserva tiene `min`, `max` y
    `acquireTimeoutMillis` propios y `afterCreate` (B8); `min: 0` y cierre limpio con un proceso hijo en PG/MySQL
    (C8.1, C8.2). → **CA-13, CA-19**
14. **La capacidad, solo en roles**, con sus dos caras observables (§4.g). En `:memory:`, la cara `true` es el 500. Como
    mucho se mueve la lista firmada de §4.g.5; si hace falta otro assert, la implementación para. → **CA-21** (y
    openfga en **CA-22**)
15. **Guardias:** `authorityClient` y `authorityViolations` no cambian, y tampoco `freezeAnchor`, el anclaje de 5628 ni
    `requeueAnchor`; se reescriben tres `find`, declarados: `authority.freeze-read-dual`, `authority.freeze-update-dual`
    y `authority.catalog-load-dual`; `catalog-version-dual` no se reescribe, porque la línea 271 no cambia; en
    relaciones, el carril se decide dentro de `#assertNotFrozen` (`relations/manager.ts:423`), no en cada llamada, para
    que los 12 `find` de `manager.relate.*` y compañía no cambien; el helper nuevo entra en `AUTHORITY_SITES`, con dos
    mutantes (sin `mode` y config con `replicas`); hay una propiedad nueva, `authority.write-lane`, y cada mutante es
    de uno de los tres tipos de §4.j. → **CA-24**
16. **D-13 negativo (CA-12):** con relaciones y outbox en una conexión X distinta de la primaria, no hay ninguna reserva
    de X y ninguna sentencia de autoridad toca X. → **CA-12**

---

## 4. Criterios de aceptación

### 4.1 Montajes comunes (los usan varios CA)

- **Primaria dedicada con pool P.** Se copia `setPool`/`restorePool` de
  `notas-nube-e3b/medidas/zz_e3b_medida.spec.ts.txt:40-66`.
  - Hace `patch` de la primaria con `pool {min: 0, max: P}`, y `acquireConnectionTimeout` si se pide.
  - **El `patch` va ANTES de construir el manager con la opción**, porque un `patch` posterior re-deriva la reserva
    (es lo que se quiere en CA-10, no aquí).
- **Árbol por la trx (receta D-9).** Ayudante ALS en `tests/helpers/sql_scope_tree.ts`: una variante que toma el
  cliente de un `AsyncLocalStorage` del TEST. Se copia de `medidas/zz_e3b_medida.spec.ts.txt:124-160`. `sqlScopeTree(db)`
  (`:40`) no cambia.
- **Ráfaga PG/MySQL.**
  1. N trx abiertas, cada una con un `select 1` hecho (así ya tiene su conexión).
  2. `Promise.all` de N escrituras con `{ transaction: trx_i }`, con `pool.max = N` y `freezeTimeoutMs: 1000`.
  3. Con la opción `writeAuthorityPool: { max: 2 }` (el D-4 propuesto).
  4. N ∈ {2, 4, 5}, que son los valores medidos en la fase 2.
- **Ráfaga sqlite-file.**
  1. N trx abiertas que retienen su conexión SIN leer.
  2. N escrituras en serie, cada una confirmando antes de la siguiente.
  3. `pool.max = N` con N ∈ {2, 5}.
- **Observador de sentencias por knex.**
  - Se registra `client.on('query')` en el knex de la primaria (`(db.connection() as any).getWriteClient()`) y en el
    de la reserva (`db.manager.get(nombre).connection.client`). El nombre se encuentra con
    `[...db.manager.connections.keys()].find(k => k.includes('~authz-write-authority~'))`.
  - Se anota `__knexUid` y `__knexTxId` (`medidas/zz_e3b_medida.spec.ts.txt:79-120`).
- **Pool agotado («robo»).** Se toman con `pool.acquire()` de tarn todas las conexiones del pool que toque.
  `medidas/zz_e3b_medida.spec.ts.txt:346+`.
- **Primaria de fichero en la pata `:memory:`.** Ayudante local `withFilePrimary(fn)` (punto 4 de «Para el
  coordinador»). Solo lo usa `guard_surface.spec.ts`.
- **Casos rojos.** Un caso que se escribe en C1 y que el `src/` de la punta no puede pasar se registra con `.fails()`
  de Japa (`@japa/core/build/src/test/main.d.ts:78`), con el motivo y el commit que lo cura. Ese commit quita el
  `.fails()`.
  - Así cada commit deja las suites en verde.
  - El rojo se ve dos veces: en el log de C1, que se ejecuta quitando los `.fails()` en local y se copia a las notas, y
    en el propio `.fails()`, que se pone rojo si el caso pasa antes de tiempo.

### 4.2 Ficheros de test nuevos

| Fichero | CA |
|---|---|
| `tests/write_authority_off.spec.ts` + `tests/fixtures/write_authority_off/{sqlite,sqlite-file,pg,mysql}.json` | CA-17 |
| `tests/write_authority_pool.spec.ts` | CA-7, CA-10, CA-11, CA-12, CA-13, CA-15, CA-18, CA-19, CA-23 |
| `tests/write_authority_burst.spec.ts` | CA-1 a CA-6, CA-14, CA-16, CA-20, CA-22 |
| `tests/write_authority_catalog.spec.ts` | CA-8, CA-9 |
| `tests/contract.spec.ts` (vía runner, C5) y `tests/write_authority_pool.spec.ts` | CA-21 |
| `tests/guard_surface.spec.ts`, `tests/fixtures/guard_manifest.ts`, `tests/fixtures/guard_mutants.json` | CA-24 |

**Leyenda de motores:** F = sqlite-file, M = `:memory:`.
- Un caso que necesita un pool mayor que 1, o la opción encendida, **se salta en M** con
  `.skip(engine === 'sqlite', 'pool 1: la opción da 500')`.
- Los casos de PG o MySQL se saltan en los demás motores, con el motivo escrito.

### 4.3 Los CA

**CA-1 · Ráfaga `grant`.**
- **Invariante:** con la opción encendida y el árbol por la trx, las N `grant {transaction}` entran y ninguna es 5xx.
  Tras confirmar las N, una lectura ajena responde en menos de 1 s.
- **Test:** `write_authority_burst.spec.ts`, montado sobre el arnés de `medidas/zz_e3b_medida.spec.ts.txt` (`burst`,
  `:238`) y el esqueleto de `tests/pool_concurrency.spec.ts`.
- **Celdas:**
  - (a) catálogo caliente con `{ everyMs: 60_000 }` precargado: solo la barrera;
  - (b) catálogo `'always'`: barrera y versión.
- **Motores:** PG y MySQL con `Promise.all`; F en serie (CA-1s); se salta en M.
- **Rojo HOY:** [M `medidas/burst.grant.{pg,mysql,sqlite-file}.log`: 0/N a unos 1000 ms].
- **Cuándo pasa a verde:** (a) con C3; (b) con C5 (A-2).
- **Mutantes:** `reserve.barrier-general` (tipo 3, a mano): `#assertNotFrozen` de roles sin `lane`.

**CA-2 · Ráfaga `relate`.**
- **Invariante:** el mismo que CA-1, con `relate {transaction}` del driver de relaciones `database`.
- **Test:** `write_authority_burst.spec.ts`; esqueleto de `tests/relations_database.spec.ts`.
- **Motores:** PG y MySQL con `Promise.all`; F en serie; se salta en M.
- **Rojo HOY:** [M `medidas/burst.relate.*.log`]. Pasa a verde con C3.
- **Mutante:** `reserve.relations-barrier-general` (tipo 3): `#assertNotFrozen` de relaciones sin `lane`.

**CA-3 · Ráfaga `scopes.attached`.**
- **Invariante:** el mismo, con `scopes.attached {transaction}` encolado.
- **Test:** `write_authority_burst.spec.ts`; esqueleto de `tests/scope_outbox.spec.ts`.
- **Motores:** PG y MySQL con `Promise.all`; F en serie; se salta en M.
- **Rojo HOY:** [M `medidas/burst.attached.*.log`]. Pasa a verde con C3.
- **Mutante:** `reserve.barrier-general` (el mismo que CA-1).

**CA-4 · Caracterización: el árbol leído por `db`.**
- **Invariante:** con la opción encendida pero el árbol leído por `db` (`sqlScopeTree(db)`, `tests/helpers/sql_scope_tree.ts:40`),
  la ráfaga de CA-1(a) sigue en rojo, con `E_AUTHZ_RESOLVER_FAILED`. Documenta el deber D-9.
- **Montaje:** conexión primaria dedicada con `acquireConnectionTimeout: 1500` (T-M10), para no esperar 60 s.
- **Test:** `write_authority_burst.spec.ts`.
- **Motores:** PG y MySQL; se salta en F y M.
- **HOY:** sale `freeze.read` (503) y no `E_AUTHZ_RESOLVER_FAILED`, porque la barrera va antes. Así que es rojo hoy, y
  con C3 pasa a «verde que afirma el rojo».
- **Mutante:** ninguno; es caracterización.

**CA-5 · El freeze sigue mandando con la reserva encendida.**
- **Invariante:** una trx abierta ANTES del freeze, y que ya leyó, recibe 503 `E_AUTHZ_FROZEN` al escribir con
  `{ transaction }`, con la opción encendida.
- **Test:** `write_authority_burst.spec.ts`, copia de `tests/freeze.spec.ts:951-1060`.
- **Motores:** F, PG y MySQL. Variante «reserva caliente» en MySQL (C7.3): la reserva ya tiene una conexión abierta, que
  ya leyó la fila antes del freeze, y aun así ve el freeze, porque va en autocommit. Se salta en M.
- **Rojo solo con mutante:**
  - `reserve.barrier-through-trx` (tipo 1): en `readFreezeRow`, el cliente pasa a ser
    `(options as any).transaction ?? authorityClient(…)`;
  - `reserve.trx-on-lane` (tipo 1): la lectura de la barrera, dentro de una `.transaction(` de la reserva.
  - En los motores mueren por comportamiento: MySQL, con REPEATABLE READ, lee la foto vieja.

**CA-6 · La renovación va por la reserva (C1.5).**
- **Montaje:** lease de 600 ms, renovación cada 250 ms (`src/manager.ts:729-731`), pool general agotado durante 1,5 s.
- **Invariante:**
  - en el knex de la reserva se ve al menos un `UPDATE` de renovación;
  - `freezeStatus()` devuelve `lapsed: false`;
  - la escritura siguiente es 503 `E_AUTHZ_FROZEN`.
- **Test:** `write_authority_burst.spec.ts`; esqueleto de `tests/freeze.spec.ts`.
- **Motores:** PG y MySQL; F; se salta en M.
- **Rojo HOY:** la renovación espera al pool y el lease caduca (tester C1.5).
- **Mutante:** `reserve.renew-general` (tipo 1): `#renewHeldFreeze` y el timer llaman a `renewFreeze` sin `lane`.

**CA-7 · La costura (C6.2).**
- **Invariante:**
  - (a) una escritura con `options` de más (`{ transaction, lane: <reserva de otra conexión>, writeAuthorityPool: … }`)
    no cambia el knex de la barrera, que sigue siendo la reserva del manager;
  - (b) el índice público (`index.ts`) y `build/index.d.ts` no exportan `WriteAuthorityPool` como valor, ni
    `writeLaneConnection`, ni Symbols de carril, ni ningún cliente;
  - (c) el tipo público de la opción es `{ max: number; acquireTimeoutMs?: number }`.
- **Test:** `write_authority_pool.spec.ts`. (b) es estático: lectura de `index.ts` y de los `exports` de `package.json`,
  con el estilo de `tests/package_meta.spec.ts`.
- **Motores:** (a) F, PG y MySQL; (b) y (c) en todos.
- **Rojo solo con mutante:** `lane.from-options` (tipo 1): el manager toma `options.lane ?? this.#lane`.

**CA-8 · Catálogo en vuelo: tres entradas por dos estados (C2.1-C2.4).**
- **Montaje:** pool general agotado (robo). Un `authorize` (carril general) deja en vuelo el `#checking` (con
  `'always'`) o el `#loading` (tras `invalidate()`).
- **Invariante:** con el otro carril en vuelo, la entrada de escritura responde por la reserva en menos de 1 s, y la
  promesa general sigue pendiente. Seis celdas:

  | Entrada | `#checking` en vuelo | `#loading` en vuelo |
  |---|---|---|
  | `grant` (`view`) | C2.1 | C2.2 |
  | `deny` (`findPermission`) | C2.3 | C2.3 |
  | `revoke` (`freshView`, `:619`) | — | C2.4 |
  | `revoke` (`freshView`), con `#checking` | celda de control: hoy ya no se suma | — |

- **Dos niveles:** sobre la caché directa (`[WRITE_VIEW]`/`[WRITE_FRESH_VIEW]`; pasa a verde con C4) y por las
  entradas del driver (pasa a verde con C5).
- **Test:** `write_authority_catalog.spec.ts`; esqueleto de `tests/catalog_cache.spec.ts:676-697` y de la técnica de
  robo.
- **Motores:** F, PG y MySQL; se salta en M.
- **Rojo HOY:** espera 60 s (`medidas/robo60s.*.log`). En el test, con `acquireConnectionTimeout` corto, sale 503.
- **Mutantes:**
  - m1 `catalog.write-joins-checking` (tipo 2): el carril de escritura reusa `#checking`;
  - m2 `catalog.write-joins-loading` (tipo 2): el carril de escritura reusa `#loading`;
  - m3 `catalog.freshview-awaits-general` (tipo 2): `[WRITE_FRESH_VIEW]` conserva `await this.#loading`;
  - m4 `catalog.version-general` (tipo 1): la versión del carril, por `authorityClient(db)`.

**CA-9 · La foto vieja e instalación monótona (C2.5), O-6/K4 con la opción, y «apagada» intacta.**
- **Invariante:**
  - (a) con `{ everyMs }`: una carga general lenta (retenida) que leyó la versión v1, y una carga del carril de
    escritura que lee v2 (subida por una conexión auxiliar, `db.manager.add('aux', …)`) e instala. Cuando la lenta
    termina, NO instala v1, `#checkedAt` no cambia y la foto v1 solo la reciben sus llamantes. La siguiente `view()`
    sirve v2.
  - (b) copias de `tests/catalog_cache.spec.ts:628` (K4) y `:676` (O-6) llamando a `[WRITE_FRESH_VIEW](lane)`, con los
    mismos asserts.
  - (c) `tests/catalog_cache.spec.ts:693` y `:388-401` siguen verdes y sin tocar.
- **Test:** `write_authority_catalog.spec.ts`.
- **Motores:** (a) y (b) en F, PG y MySQL; (c) en todos.
- **Rojo:**
  - (a) rojo con mutante: m5 `catalog.install-older` (tipo 2), que quita la comparación de versión en `#load`;
  - (b) rojo HOY, porque el método no existe;
  - (c) verde siempre.

**CA-10 · Identidad de la reserva (condición 1).**
- **Subcasos:**
  - (a) PG: `patch()` de la primaria con otro `afterCreate` (`SET search_path TO e3b_otro`), donde la fila del freeze
    está congelada. La siguiente escritura es 503 `E_AUTHZ_FROZEN`, porque se re-derivó, y la reserva vieja queda
    cerrada (`isConnected === false`).
  - (b) `release` + `add` del origen con otra base (`openScratchDatabase()`, congelada): 503 `E_AUTHZ_FROZEN`.
  - (c) cambio de `db.primaryConnectionName` a otra conexión (técnica de `withReplica`, `tests/replicas_authority.spec.ts:62-91`):
    la barrera sale por una reserva del nuevo origen.
  - (d) C3.2: el titular de un freeze vivo, con el origen cambiado por `patch` a una base de trabajo. La renovación no
    se toma, o se toma en la base nueva. Nunca escribe en la vieja. Una escritura en la base nueva congelada no entra.
  - (e) un consumidor del paquete ya registró `<origen>~authz-write-authority~0` apuntando a otra base: la reserva se
    llama `~1` y lee la base correcta.
  - (f) dos managers con el mismo `max` comparten la reserva; con otro `max` hay dos reservas y un aviso.
- **Test:** `write_authority_pool.spec.ts`; esqueleto de `tests/replicas_authority.spec.ts`.
- **Motores:**
  - (a) solo PG. La variante MySQL con `afterCreate` `USE <base>` se intenta; si el arnés de MySQL no acepta `USE` en
    `afterCreate`, se salta con el motivo escrito. Se salta en F y M (no hay esquemas).
  - (b), (c), (d) y (e) en F, PG y MySQL.
  - (f) en todos los motores salvo M.
- **Rojo solo con mutante:**
  - `reserve.no-revalidate` (tipo 2): sin comparar nodo y config;
  - `reserve.origin-captured` (tipo 2): el origen se fija al construir;
  - `reserve.fixed-name` (tipo 2): nombre `~0` fijo.

**CA-11 · Ningún camino alternativo (condición 2).**
- **Invariante:** con el origen liberado (`db.manager.release`), cada entrada sale 500 `E_AUTHZ_CONFIG` nombrando el
  origen y la opción, con cero sentencias en cualquier knex y nunca 503. Las entradas son:
  - la barrera de roles;
  - la barrera de relaciones;
  - `freezeStatus`;
  - `[WRITE_VIEW]`.
- **Test:** `write_authority_pool.spec.ts`.
- **Motores:** F, PG y MySQL; en M, con la primaria de fichero del ayudante local.
- **Rojo solo con mutante:** `reserve.fallback-general` (tipo 2): si falla la resolución, devuelve `undefined` (la
  primaria). Sale 503 de Lucid, o entra.

**CA-12 · D-13 en negativo (condición 16).**
- **Montaje:** relaciones y outbox en una conexión X distinta de la primaria (`db.manager.add('x', …)`), con la opción
  encendida; se hacen `relate` y `attached`.
- **Invariante:**
  - no existe ninguna conexión `x~authz-write-authority~*`;
  - ninguna sentencia sobre `authz_catalog_version` sale por el knex de X;
  - la barrera sale por la reserva de la primaria.
- **Test:** `write_authority_pool.spec.ts`; esqueleto de `tests/relations_database.spec.ts`.
- **Motores:** F, PG y MySQL; se salta en M.
- **Verde hoy** (la regla ya se cumple). Rojo solo con mutante: `reserve.from-relations-connection` (tipo 3): derivar
  del origen del driver de relaciones.

**CA-13 · Derivación (condición 13).**
- **Subcasos:**
  - (a) C3.1, PG: primaria con `afterCreate` que fija `search_path` a un esquema donde el freeze está congelado. La
    escritura es 503 `E_AUTHZ_FROZEN`.
  - (b) C3.5: réplica declarada sin freeze y primaria congelada (`withReplica`). La escritura es 503. La config de la
    reserva no tiene `replicas` y ninguna sentencia sale por el knex de la réplica.
  - (c) C3.6, puro: el nombre no contiene usuario, contraseña, host ni base. La config de origen es `deepEqual` antes y
    después (las funciones, por referencia).
  - (d) B8, puro: el pool efectivo es `min: 0`, `max`, `acquireTimeoutMillis` y el `afterCreate` del origen
    (`===`); el resto de opciones del pool del consumidor se conservan.
- **Test:** `write_authority_pool.spec.ts`.
- **Motores:** (a) solo PG; (b) PG y MySQL; (c) y (d) en todos, sin base.
- **Rojo:** (a) rojo con mutante `reserve.drops-afterCreate` (tipo 2 por el caso puro (d); tipo 3 por (a)). (b) rojo
  con mutante `reserve.keeps-replicas` (tipo 1 más el caso puro). (c) y (d) rojos HOY, porque el módulo no existe.

**CA-14 · Batería con `max: 1` (condición 9).**
- **Montaje:** reserva `max: 1`, pool general agotado (todas sus conexiones retenidas por trx abiertas), catálogo
  `'always'` y en frío; hook `onWrite` declarado (lee por `#resolvedRoles`); `requireWithin` activo.
- **Invariante:** cada operación, con `{ transaction }` de una de las trx retenidas, **se cumple** en menos de 2 s. Las
  operaciones son:
  - `grant`, `revoke`, `deny`, `removeDeny`;
  - `relate`, `unrelate`, y `deny`/`removeDeny` de relaciones;
  - `scopes.attached`, `moved`, `detached`.
- **Test:** `write_authority_burst.spec.ts`.
- **Motores:** F, PG y MySQL; se salta en M.
- **Rojo HOY:** 503 a `freezeTimeoutMs`. Las celdas de relaciones y `scopes.*` pasan a verde con C3; las de roles, con
  C5.
- **Mutantes:**
  - `reserve.hold-and-ask` (tipo 1 por la regla de fuente; en los motores, por comportamiento): la carga del carril
    dentro de una `.transaction(` de la reserva;
  - la regla de fuente «nada de `.transaction(` sobre la reserva», en `authority.write-lane`.

**CA-15 · `:memory:` por lista blanca (condición 11).**
- **(a) C7.1, puro, en todos los motores:** un caso por forma.
  - **Dan 500:** `':memory:'`, `':MEMORY:'`, `''`, `undefined`, `null`, `'file::memory:'`,
    `'file::memory:?cache=shared'`, `'file:x?mode=memory'`, `'file:x?cache=shared&mode=memory'`; las mismas formas en
    `url` con `libsql`; `connection` como cadena y como función.
  - **Se aceptan:** `'/tmp/memory.sqlite'`, `'file:data.db?mode=rw'`, `'memory'`, y cualquier config de `pg`/`mysql2`.
- **(b) C7.2, integración, solo con `TEST_DB=sqlite`:** resolver el manager del contenedor con la opción encendida da
  500 `E_AUTHZ_CONFIG` con cero sentencias. Esqueleto de `tests/database_transaction.spec.ts:458-480`.
- **Test:** `write_authority_pool.spec.ts`.
- **Rojo HOY:** no hay 500. Mutante `reserve.memory-blacklist` (tipo 2, puro): la comprobación pasa a ser
  `filename === ':memory:'`.

**CA-16 · D-7 en las dos direcciones (condición 4).**
- **(a) C1.3:** durante la ráfaga de CA-1 y con una carga del carril de escritura en vuelo, hacen **cero** sentencias en
  el knex de la reserva:
  - `authorize`, `authorizeMany`;
  - `listScopes`, `listRoles`, `listSubjects`, `listDenies`;
  - `hasRole`, `effectivePermissions`;
  - una vista de `forRequest`;
  - la delegación.
- **(b) C2.6:** con una carga del carril de escritura retenida (la reserva bloqueada) y el pool general libre, un
  `authorize` en frío termina en menos de 500 ms con su propia carga general.
- **Test:** `write_authority_burst.spec.ts`.
- **Motores:** F, PG y MySQL; se salta en M.
- **Rojo solo con mutante:** `reserve.authorize-through-reserve` (tipo 2): `view()` sin carril usa el `lane` si lo hay.

**CA-17 · Apagada = hoy (condición 10).**
- **Foto previa.**
  - Se saca en el paso 1 de C1, con `src/` en `3564e4c`. `git diff --stat 3564e4c -- src` tiene que estar vacío en ese
    momento, y el log se copia a las notas.
  - Fixture por motor en `tests/fixtures/write_authority_off/<motor>.json`.
  - Cubre, por operación y en dos variantes (con `{ transaction }` y fuera):
    - roles: `grant`, `revoke`, `deny`, `removeDeny`;
    - relaciones: `relate`, `unrelate`, `deny`, `removeDeny`;
    - árbol: `attached`, `moved`, `detached`;
    - freeze: `freeze`, `unfreeze`, `freezeStatus`;
    - lectura: `authorize`.
  - De cada operación guarda: la lista ordenada de `{ conexión: 'trx' | 'fuera#k', sql normalizado }`, con los
    bindings fuera y los espacios colapsados; las claves de `db.manager.connections` antes y después; y el número de
    knex distintos que hablaron (tiene que ser 1).
  - Se escribe con `E3B_OFF_PHOTO_WRITE=1`; sin esa variable, el spec compara.
- **Además:** `CALLER_TRX_READS` sin cambios (`git diff 3564e4c -- tests/guard_surface.spec.ts` no toca la constante),
  y `GS · P · database.trx.reads` (`tests/guard_surface.spec.ts:5306, :5430-5450`) en verde.
- **Test:** `write_authority_off.spec.ts`.
- **Motores:** todos.
- **Verde siempre.** Rojo solo con mutantes:
  - `reserve.on-by-default` (tipo 2, sin base): sin opción se deriva con `max: 2`;
  - `reserve.derive-at-boot-when-off` (tipo 2, sin base): el provider deriva al resolver aunque esté apagada.
  - En la guardia se juzgan con «las claves de `db.manager.connections` no cambian tras resolver el manager y escribir,
    con la opción apagada», que funciona también en `:memory:`.

**CA-18 · Validación de la opción.**
- **Dan 500 `E_AUTHZ_CONFIG`:**
  - `max` no entero, 0, 33, negativo o `'2'`;
  - `acquireTimeoutMs` 0, negativo, 1,5, o mayor o igual que `min(freezeTimeoutMs ?? 5000, 5000)`;
  - una subclave desconocida;
  - la opción como trx, `QueryClient`, función, `true` o `null`.
- **Defecto:** 4000 con los valores por defecto; `floor(0,8 × 1000) = 800` con `freezeTimeoutMs: 1000`.
- **La parte del catálogo** («Para el coordinador» 2):
  - un `acquireTimeoutMs` explícito mayor o igual que el `timeoutMs` del driver da 500 al resolver el driver;
  - el defecto se recorta sin error.
- **Test:** `write_authority_pool.spec.ts`; esqueleto de los casos de `freezeTimeoutMs` en `tests/manager.spec.ts`.
- **Motores:** todos (es pura salvo la parte del driver).
- **Rojo HOY:** la clave no existe, así que los casos válidos fallan.
- **Mutante:** `reserve.acquire-le-min` (tipo 1): `<` cambiado por `<=`.

**CA-19 · `min: 0` y cierre limpio (condición 13).**
- **(a) C8.1:**
  - antes de la primera escritura la reserva tiene 0 conexiones (`numUsed + numFree === 0`);
  - tras una ráfaga, como mucho `max`.
- **(b) C8.2:**
  - tras `db.manager.closeAll()`, `db.manager.isConnected(reserva) === false`;
  - en PG/MySQL, un proceso hijo enciende la reserva, escribe, llama a `teardown()` sin `process.exit` y termina solo
    en menos de 20 s.
  - Esqueleto de `tests/harness_cleanup.spec.ts:135-185` y `tests/helpers/exit_without_teardown.ts`.
  - No vale el `DROP … WITH (FORCE)` de `tests/helpers/app.ts:168`, porque oculta fugas.
- **Test:** `write_authority_pool.spec.ts`.
- **Motores:** (a) F, PG y MySQL; (b) en PG y MySQL. Se salta en M.
- **Rojo HOY:** no existe la reserva. Rojo con mutantes:
  - `reserve.min-inherited` (tipo 2, puro): el `min` se hereda del origen;
  - `reserve.private-knex` (tipo 3): la reserva como knex propio no registrado en Lucid. El hijo no termina.

**CA-20 · Plazos (condición 8; C1.4).**
- **Subcasos:**
  - (a) Reserva retenida por completo (`pool.acquire()` de su tarn), `freezeTimeoutMs: 1000`, `acquireTimeoutMs` por
    defecto (800). La escritura es 503 `E_AUTHZ_BACKEND_TIMEOUT` `freeze.read`, con un tiempo transcurrido entre 750 y
    1200 ms. Además, en menos de `acquireTimeoutMs` + 200 ms tras el 503, `numPendingAcquires()` de la reserva vuelve a
    0.
  - (b) Con el robo sobre la reserva, una `[WRITE_VIEW]` con `'always'` es 503 `catalog.version` en, como mucho,
    `timeoutMs` + 200 ms, y no a los 60 s.
  - (c) La reserva se libera a 0,5× del plazo, así que el `acquire` tiene éxito, y la sentencia queda bloqueada por un
    candado (PG: `LOCK TABLE authz_catalog_version IN ACCESS EXCLUSIVE MODE` en otra trx; MySQL:
    `LOCK TABLES authz_catalog_version WRITE`). La lectura del carril del catálogo es 503 en, como mucho, `timeoutMs` +
    200 ms, y no a 1,5×.
- **Test:** `write_authority_burst.spec.ts`; técnica de robo de `medidas/zz_e3b_medida.spec.ts.txt:346+`.
- **Motores:** (a) y (b) en F, PG y MySQL; (c) en PG y MySQL. Se salta en M.
- **Rojo solo con mutante:**
  - `reserve.no-acquire-timeout` (tipo 2, más el caso puro de CA-13(d)): sin `acquireTimeoutMillis`. Muere en (a) por
    la espera huérfana;
  - `reserve.no-deadline` (tipo 1, más (c) en los motores): sin `withDeadline` en el carril del catálogo.

**CA-21 · La capacidad y sus dos caras (condición 14; C5, A-2).**
- **(a) Cara `true` (C5.1)**, por el runner del contrato (`src/testing/contract.ts`; arnés en `tests/contract.spec.ts`,
  que importa `db`, `:16`):
  - en F, PG y MySQL: con el pool general agotado y la reserva `max: 1`, `grant {transaction}` entra;
  - en M: encender la opción es 500 con cero sentencias.
- **(b) Cara `false` (C5.2):** un driver `database` con la capacidad a `false` (subclase de test) y la opción encendida.
  - Hay un aviso por manager raíz (espía de `console.warn`; no se repite al pedir vistas), que nombra el driver y la
    opción.
  - Las sentencias de catálogo de un `grant` salen por el knex de la primaria y ninguna por el de la reserva.
  - La barrera sale por la reserva.
  - Este caso va sin hook `onWrite`, para que `#resolvedRoles` no meta sentencias en la reserva.
- **Motores:** (a) en todos, cada uno con su cara; (b) F, PG y MySQL.
- **Rojo HOY:** la clave no existe. Mutantes:
  - `capability.ignored` (tipo 2): el manager aplica la vista sin mirar la capacidad;
  - `capability.no-warning` (tipo 2): sin aviso.

**CA-22 · openfga con la opción encendida (C5.3).**
- **Montaje:** manager de roles con el driver `openfga` sobre el cliente falso `tests/helpers/fga_memory_client.ts`;
  `revoke` en línea.
- **Invariante:**
  - la barrera sale por el knex de la reserva;
  - ninguna sentencia de catálogo de openfga sale por la reserva;
  - con C5, un aviso (openfga no declara la capacidad).
- **Test:** `write_authority_burst.spec.ts`; esqueleto de `tests/openfga_facts.spec.ts`.
- **Motores:** F, PG y MySQL; se salta en M.
- **Pasa a verde:** la barrera, con C3; el aviso, con C5. Rojo HOY: la barrera va por la primaria.

**CA-23 · `beginGlobalTransaction` (C7.4).**
- **Invariante:**
  - (a) con la opción encendida, dentro de la trx global de Lucid, un freeze tomado se confirma: tras el `rollback`
    global, la fila 2 sigue congelada vista desde otra conexión;
  - (b) un catálogo sembrado solo dentro de la trx global da, en una escritura, el 503 con la letra de §2.3.
- **Test:** `write_authority_pool.spec.ts`.
- **Motores:** PG y MySQL; F si Lucid lo permite en el arnés (si no, se salta con el motivo escrito). Se salta en M.
- **Rojo HOY en (a):** el freeze va por la trx global y se deshace. (b) es caracterización.

**CA-24 · Guardias (condición 15).**
- **Propiedad nueva `authority.write-lane`** en `GUARD_PROPERTIES` (`tests/fixtures/guard_manifest.ts`), juzgada en
  `tests/guard_surface.spec.ts`. Sus reglas de fuente:
  - `writeLaneConnection(` solo aparece en los cuatro sitios del freeze, en `#authorityFor`/métodos de carril de
    `CatalogCache`, en `#assertNotFrozen` de los dos managers, en las llamadas del freeze de `src/manager.ts`, en
    `#resolvedRoles` y en `withWriteAuthorityPool`;
  - ningún `options.lane` ni `options.writeAuthorityPool` en métodos públicos;
  - `WriteOptions` no tiene campo de carril;
  - nada de `.transaction(` sobre la reserva;
  - la copia de config borra `replicas` y fija `min: 0` y `acquireTimeoutMillis`;
  - todo cliente de carril va envuelto en `withDeadline`/`freezeSql`.
- **Comportamiento**, con la primaria de fichero en la pata `:memory:`:
  - apagada, `db.manager.connections` no cambia;
  - los casos puros de CA-13(c,d) y CA-15(a);
  - identidad: los subcasos (b), (c) y (e) de CA-10;
  - inverso D-7: CA-16(a), reducido;
  - las dos caras de C5.
- **Los tres `find` reescritos** (tabla en §6.2), y ningún otro de los 11 `authority.*`.
- **`AUTHORITY_SITES`** (`tests/guard_surface.spec.ts:5510-5521`) gana `{ file: 'src/shared/write_authority_pool.ts',
  kind: 'function', names: ['writeLaneConnection', 'deriveWriteAuthorityConfig'] }`, con dos mutantes:
  - `authority.write-lane-no-mode` (tipo 1, muere en `authority.write-connection`, cuyo título no cambia): el cliente
    del carril como `db.connection(nombre)`, sin `mode`;
  - `authority.write-lane-keeps-replicas` (tipo 1 en `authority.write-lane`).
- **Test:** `check:guard-mutants` mata a todos en las dos patas.
- **Rojo:** la propiedad nueva nace en C2 y crece con C3, C4 y C5.

### 4.4 Cuenta

24 CA (CA-1 a CA-24); 27 mutantes nuevos más 3 `find` reescritos (§6.2).

---

## 5. Orden de trabajo y commits

### 5.1 Reglas

- Primero los tests, y vistos en rojo: log copiado a `notas-nube-e3b/`, en un fichero nuevo por commit, por ejemplo
  `notas-nube-e3b/impl/C1-rojo.<motor>.log`.
- Cada mutante entra en el mismo commit que el código que guarda.
- Cada commit deja las cuatro suites en verde, usando `.fails()` en los casos aún no curados (§4.1).
- **Sin A-2 firmada: C1 a C4, y se para.** La entrega dice que `grant`, `revoke`, `deny` y `removeDeny` de roles siguen
  atascándose cuando leen catálogo (CA-1(b), las celdas de roles de CA-14 y CA-8 por el driver, que siguen con
  `.fails()`).
- **Con A-2: C5 y C6.**

### 5.2 Commits

| Commit | Requiere | Ficheros | Qué deja |
|---|---|---|---|
| **C1 · foto previa, clave sin efecto, tests en rojo** | nada | Ver detalle abajo | Foto fijada; rojos vistos y registrados |
| **C2 · derivación e identidad** | C1 | `src/shared/write_authority_pool.ts` (nuevo); `src/define_config.ts` (defecto y validación completos); `providers/authz_provider.ts:55-64` (pasa la opción y deriva al resolver solo si está encendida); `tests/guard_surface.spec.ts` (`AUTHORITY_SITES` más la propiedad `authority.write-lane` con las reglas de derivación); `tests/fixtures/guard_manifest.ts`; `tests/fixtures/guard_mutants.json` | Verdes: CA-10, CA-11 (salvo `[WRITE_VIEW]`), CA-13, CA-15, CA-18 (salvo la parte del driver), CA-19. Mutantes: `reserve.fixed-name`, `reserve.no-revalidate`, `reserve.origin-captured`, `reserve.fallback-general`, `reserve.on-by-default`, `reserve.derive-at-boot-when-off`, `reserve.memory-blacklist`, `reserve.drops-afterCreate`, `reserve.keeps-replicas`, `reserve.min-inherited`, `reserve.no-acquire-timeout`, `reserve.acquire-le-min`, `authority.write-lane-no-mode`, `authority.write-lane-keeps-replicas` |
| **C3 · todo el SQL del freeze por la reserva** | C2 | `src/freeze.ts` (`FreezeSqlOptions.lane`, docblock 97-101, cuatro sitios); `src/manager.ts` (todas las llamadas del freeze, §2.8); `src/relations/manager.ts` (opción en 98-113; `lane` dentro de 423-429); `providers/authz_provider.ts` (pasa la opción a `RelationsManager`); guardia: reescribe `authority.freeze-read-dual` y `authority.freeze-update-dual`; mutantes nuevos | Verdes: CA-1(a), CA-2, CA-3, CA-4, CA-5, CA-6, CA-7, CA-12, CA-20(a), CA-22 (barrera), CA-23, celdas de relaciones y `scopes.*` de CA-14. Mutantes: `reserve.renew-general`, `reserve.barrier-through-trx`, `reserve.trx-on-lane`, `lane.from-options`, más `authority.freeze-renew-dual` y `authority.freeze-release-dual` (nuevos, piden tester C1.5 y §6.2) |
| **C4 · catálogo por carril** | C3 | `src/catalog/catalog_cache.ts` (Symbols, carriles, instalación monótona, `withDeadline` del carril; `:271` intacta); `src/manager.ts:3298-3323` (`#resolvedRoles` por `[WRITE_VIEW]`); guardia: reescribe `authority.catalog-load-dual`; mutantes m1-m5 | Verdes: CA-8 (nivel caché), CA-9, CA-11 (`[WRITE_VIEW]`), CA-16, CA-20(b, c). Mutantes: m1-m5 (`catalog.*`), `reserve.no-deadline`, `reserve.authorize-through-reserve`, `reserve.hold-and-ask` |
| **C5 · driver y capacidad** | C4 **y A-2 firmada** | `src/types.ts:388, :414` (clave, método opcional); `src/testing/contract.ts:263-266, :5129` (par de caras en todos los niveles, como `experimental`); `src/drivers/database_driver.ts` (`withWriteAuthorityPool`, capacidad `true`, las cuatro escrituras y `findPermission` por el carril); `src/manager.ts:500-527` (vista en `driver()`), `:429-445` (aviso una vez por manager raíz); la parte de catálogo de CA-18; **los asserts de A-2** (§9.1); `tests/contract.spec.ts:96`; `tests/guard_surface.spec.ts:5978-5990` (fila de `DB_NOT_FACT_READS`); mutantes de capacidad | Verdes: CA-1(b), CA-8 (nivel driver), CA-14 completo, CA-18 completo, CA-21, CA-22 (aviso). Mutantes: `capability.ignored`, `capability.no-warning` |
| **C6 · versión y CHANGELOG** | C5 | `CHANGELOG.md` (texto de §7), `package.json` 2.5.3 | Puertas de §6 en verde; medida de caudal copiada a las notas |

**Detalle de C1.**
- **Paso 1, con `src/` en `3564e4c`:**
  - `tests/write_authority_off.spec.ts` y `tests/fixtures/write_authority_off/*.json`, generados con
    `E3B_OFF_PHOTO_WRITE=1` en los cuatro motores;
  - log de `git diff --stat 3564e4c -- src` vacío.
- **Paso 2:**
  - `src/define_config.ts`: la clave `writeAuthorityPool` en `AUTHORIZATION_CONFIG_KEYS` (`:389-406`), con la forma
    validada y sin efecto;
  - el tipo en `AuthorizationConfig`;
  - `tests/helpers/sql_scope_tree.ts`: la variante ALS;
  - `tests/write_authority_pool.spec.ts`, `tests/write_authority_burst.spec.ts` y `tests/write_authority_catalog.spec.ts`,
    con `.fails()` donde toque;
  - el log de rojos.

**Tipos de mutante y dónde se registran:**
- Los mutantes de tipo 1 y 2 van en `tests/fixtures/guard_mutants.json`, con `expectRed` hacia
  `GS · P · authority.write-lane …` (o hacia `authority.write-connection`, que no cambia de título;
  `tests/fixtures/guard_manifest.ts:1155-1158`).
- Los de tipo 3 **no** van en el JSON. Un caso que `guard_surface` no ejecuta haría salir 1 a `check_guard_mutants.mjs`
  (cabecera 1-25). Van en la tabla del implementador, con su log rojo aplicado a mano.

---

## 6. Puertas

### 6.1 Las cuatro suites

Cifras de partida de `notas-nube-e3b/00-partida.md`, en `3564e4c`:

| Motor | Pasan | Saltados |
|---|---|---|
| `:memory:` (`TEST_DB=sqlite`) | 2371 | 24 |
| sqlite-file | 2395 | 24 |
| PG | 2518 | 5 |
| MySQL | 2543 | 5 |

- **Criterio:**
  - 0 fallos;
  - pasan = partida + casos nuevos de ese motor;
  - saltados = partida + saltos nuevos declarados con motivo (la tabla de saltos por motor va en el informe del
    implementador).
- **Inestables conocidos:** P13, y F-05, R-17, B3 y R-15 en MySQL. Se repiten una vez antes de declarar una diferencia.

### 6.2 `check:guard-mutants`, en `:memory:` y en sqlite-file

**Los tres `find` reescritos** (los únicos; los otros 8 `authority.*` no se tocan):

| id | Línea del JSON | `find` hoy | `find` nuevo |
|---|---|---|---|
| `authority.freeze-read-dual` | `tests/fixtures/guard_mutants.json:8209` | `await freezeSql(driver, 'freeze.read', timeoutMs, () =>\n    authorityClient(db)\n` | `await freezeSql(driver, 'freeze.read', timeoutMs, () =>\n    authorityClient(db, writeLaneConnection(options.lane))\n` (el `replace` pasa a `… () =>\n    db\n`, igual que hoy) |
| `authority.freeze-update-dual` | `:8227` | `await freezeSql(driver, 'freeze.acquire', timeoutMs, () =>\n    authorityClient(db)\n` | lo mismo, con `'freeze.acquire'` |
| `authority.catalog-load-dual` | `:8263` | `    const authority = authorityClient(db)\n` | `    const authority = authorityClient(db, writeLaneConnection(lane))\n` (`#load` recibe `lane?`; sin carril, `writeLaneConnection(undefined)` devuelve `undefined` y el comportamiento es el de hoy) |

- `authority.catalog-version-dual` (`:8245`) **no** se reescribe: la línea 271 no cambia.

**Cómo muere cada mutante de E3b en cada pata:**

| Mutante | Tipo | Pata `:memory:` | Pata sqlite-file |
|---|---|---|---|
| `reserve.fixed-name`, `reserve.no-revalidate`, `reserve.origin-captured`, `reserve.fallback-general` | 2 | Comportamiento con la primaria de fichero (`withFilePrimary`) | Comportamiento con la primaria del motor |
| `reserve.on-by-default`, `reserve.derive-at-boot-when-off` | 2 | Comportamiento: las claves de `connections` no cambian (no necesita fichero) | Igual |
| `reserve.memory-blacklist`, `reserve.min-inherited`, `reserve.drops-afterCreate`, `reserve.no-acquire-timeout` | 2 | Comportamiento puro (derivación y lista blanca, sin base) | Igual |
| `reserve.keeps-replicas`, `authority.write-lane-keeps-replicas` | 1 | Fuente, en `authority.write-lane` | Fuente |
| `authority.write-lane-no-mode` | 1 | Fuente, en `authority.write-connection` | Fuente |
| `reserve.acquire-le-min`, `reserve.renew-general`, `reserve.barrier-through-trx`, `reserve.trx-on-lane`, `lane.from-options`, `reserve.no-deadline`, `reserve.hold-and-ask`, m4 `catalog.version-general` | 1 | Fuente, en `authority.write-lane` | Fuente |
| `authority.freeze-renew-dual`, `authority.freeze-release-dual` | 1 | Fuente, en `authority.write-connection` (mueren igual que los dos `find` reescritos) | Fuente |
| m1, m2, m3, m5 (`catalog.*`), `reserve.authorize-through-reserve` | 2 | Comportamiento con la primaria de fichero; si `withFilePrimary` no sirve, cae a tipo 1 y se declara | Comportamiento |
| `capability.ignored`, `capability.no-warning` | 2 | Comportamiento con la primaria de fichero (C5) | Comportamiento |
| `reserve.barrier-general`, `reserve.relations-barrier-general`, `reserve.from-relations-connection`, `reserve.private-knex` | 3 | No está en el JSON. Se aplica a mano: ráfaga `Promise.all` en PG/MySQL (CA-1/2/3), CA-12 y el proceso hijo de CA-19. Log rojo en la tabla del implementador | Igual |

Mutantes nuevos: 27 en total (23 en el JSON y 4 de tipo 3, aplicados a mano).

### 6.3 Otras puertas

- `check:flag-mutants`: sin cambios (tester §gates). Tiene que salir igual que en la partida.
- `check:purity`, `build`: en verde.
- `trx_docs`: sin cambios (no se toca el README).

### 6.4 Guardia de superficie

- La única propiedad nueva es `authority.write-lane`.
- Solo se reescriben los tres `find` nombrados en §6.2.
- No cambian:
  - `authorityClient` (`src/shared/authority_client.ts:21-39`);
  - `authorityViolations` (`tests/guard_surface.spec.ts:5549-5594`);
  - `freezeAnchor` (`:5619`);
  - el ancla de `:5628`;
  - `requeueAnchor` (`:5629`);
  - el título de `authority.write-connection` (`guard_manifest.ts:1155-1158`).
- Las cuentas de la guardia usan `isAtLeast` (`guard_surface.spec.ts:1961, 1969`), así que añadir sitios no mueve
  ningún assert.

### 6.5 Medida de caudal (obligatoria; decide la propuesta de D-4)

- **Spec temporal** `tests/zz_e3b_caudal.spec.ts`. Se borra antes del commit y se guarda una copia en
  `notas-nube-e3b/impl/zz_e3b_caudal.spec.ts.txt`, igual que en la fase 2.
- **Montaje:**
  - PG y MySQL;
  - `pool.max = N` con N ∈ {5, 10, 20};
  - reserva r ∈ {2, 4, 8};
  - operaciones `grant {transaction}` y `relate {transaction}`;
  - catálogo `'always'` caliente;
  - árbol en memoria;
  - 5 repeticiones por celda.
- **Corrección:** 0 respuestas 5xx en todas las celdas.
- **EL umbral (único):** D-4 es el menor r ∈ {2, 4} que cumple las dos cosas:
  - la latencia p95 de escritura (de abrir la trx a confirmar) con N = 20 es ≤ 1,2 × la p95 con r = 8;
  - esa p95 es < 1 s.
- **Si ni 2 ni 4 cumplen, se para y se pregunta.**
- **Control D-7:** la p95 de 200 `authorize` no empeora más de un 5 % con la opción encendida.
- **Resultado:** tabla por motor, N, r y operación, con p50, p95, p99, 5xx y conexiones máximas abiertas.

### 6.6 `cutover-runbook`

Necesita OpenFGA real, así que lo ejecuta José. No se ejecuta en la implementación.

---

## 7. Versión 2.5.3 con la opción apagada (D-1, firmada) y CHANGELOG

- **Versión:** `package.json` pasa a `2.5.3`; la cabecera es `## [2.5.3] — <fecha de publicación>`, con el mismo
  formato que `## [2.5.2] — 2026-12-05`.
- **Opción:** apagada por defecto.
- **Borrador en inglés.** No se aplica hasta C6. Las variantes van entre corchetes.

```markdown
## [2.5.3] — unreleased

### A small reserved pool for the authority of writes (`writeAuthorityPool`, off by default)

**Problem.** With `{ transaction }`, the write goes through your open transaction and the authority never does: the
freeze barrier and the catalog are read through another connection of the same pool. So N writes at once, each holding
its transaction, with `pool.max = N`, all wait for a connection that none of them will release. Measured on PostgreSQL
18 and MySQL 8.4 with `grant`, `relate` and `scopes.attached`: with N = pool.max - 1 every write went through; with
N = pool.max every one failed with 503 `E_AUTHZ_BACKEND_TIMEOUT` (`freeze.read`) at `freezeTimeoutMs`. The rule
published until now ("`{ transaction }` requires a pool of at least 2") only holds for one write at a time; the real
rule is `pool.max > N` for N concurrent writes.

**Decision.** A new opt-in option, `writeAuthorityPool: { max, acquireTimeoutMs? }`, derives a second, small pool from
the write configuration of the primary connection: same host, credentials and `pool.afterCreate`; never the read
replica; `min: 0`; registered in Lucid's connection manager as `<primary>~authz-write-authority~<n>`, so
`db.manager.closeAll()` closes it. When it is on, the package reads through it:
- every statement of the freeze row: the barrier before every write (roles, relations and `scopes.*`, with any
  driver), and acquiring, renewing and releasing the freeze, and `freezeStatus`;
- [with the capability] the catalog version and load requested by `grant`, `revoke`, `deny` and `removeDeny` of the
  `database` driver, and the catalog read behind the `onWrite` hook of a write.

Each of those reads has a total deadline that includes waiting for the reserved pool, and `acquireTimeoutMs` must be
strictly below the smallest of them (`freezeTimeoutMs`, the 5000 ms of the freeze lease statements, the catalog
`timeoutMs`); its default is 80 % of that minimum (4000 ms with the defaults). Any other value is 500 `E_AUTHZ_CONFIG`.
Nothing else changes lanes: `authorize` and every other read keep using the general pool, and never wait on a load of
the reserved pool. The authority is still never read through your transaction, and there is no fallback: if the
reserved pool cannot be resolved (the primary connection was released) the write is 500 `E_AUTHZ_CONFIG` before any
statement. If the primary connection is replaced (`patch()`, `release` + `add`, or a new `db.primaryConnectionName`),
the reserved pool is derived again from the new one.

[With A-2:] A new optional capability, `writeAuthorityPool` (rule D15: optional, normalized to `false`, both faces
judged), says a roles driver reads its write-path catalog through the reserved pool. `database` declares it. `openfga`
and drivers that do not declare it keep their catalog reads on the general pool; only the freeze barrier, which
belongs to the manager, uses the reserved pool, and the manager warns once (silence it with
`warnOnOptInSecurity: false`). In 2.5.3 a third-party driver cannot honestly declare it: the hooks it would need are
not exported.
[Without A-2: the catalog reads of `grant`, `revoke`, `deny` and `removeDeny` stay on the general pool in 2.5.3; those
writes still need a free connection of your pool when they read the catalog.]

**What it does not do.** It does not read your scope tree: inside your unit of work, read the tree through your own
transaction (otherwise that read still needs the general pool, and the write fails with `E_AUTHZ_RESOLVER_FAILED`). It
does not cover writes made without `{ transaction }` while you hold a transaction, nor your own fact reads while your
transaction is open, nor reads made by your `onWrite` hook. It does not move the outbox relay (its connection still
needs a pool of at least 2, plus one per relaying process, on PostgreSQL and MySQL). It does not make concurrent
writes possible on SQLite, which serializes writers (`SQLITE_BUSY`): on a SQLite file it only guarantees that the
authority does not wait for your pool. It is refused on in-memory SQLite (500 `E_AUTHZ_CONFIG`, decided by an
allow-list on `connection.filename` / `connection.url`). Under Lucid's `beginGlobalTransaction` the reserved pool does
not see uncommitted rows of the global transaction: a catalog seeded only inside it is the 503 "migration 2.0 not
applied" (`catalog.version` or `freeze.row`), and a freeze taken inside it is committed.

**Cost.** Up to `max` more connections per process (`min: 0`: none while idle). Budget:
`processes × (pool.max + writeAuthorityPool.max) ≤ max_connections` minus the reserved slots of your server (plus one
per process relaying the outbox, on PostgreSQL and MySQL).

**Off by default.** Without the option nothing changes, statement by statement, connection by connection
[(the only visible difference is one more key, `false`, in `capabilities()`)].
```

---

## 8. Textos de README y `CLAUDE.md` (propuestos; NO se aplican)

### 8.1 README: «pendiente de D-8»

- **Aviso T-B6.** Reescribir el README mueve `tests/trx_docs.spec.ts:217`, `:224` y `tests/scope_outbox.spec.ts:4060`
  (comprobado por el juez, §11.8). Se le dice a José junto con D-8.
- **Sustituye** la frase de `README.md:209` («**`{ transaction }` requires a pool of at least 2.**») y su eco en `:140`,
  `:166` y `:1621`:

> «pendiente de D-8» `{ transaction }` needs one more connection than the writes you run at once: with N concurrent
> writes holding their transactions, `pool.max > N` (plus one per process running the outbox relay, on PostgreSQL and
> MySQL only). With `writeAuthorityPool` on, the authority reads no longer count against your pool, and
> `pool.max ≥ N` is enough, as long as (1) your scope tree is read through your transaction (D-9), (2) your own reads
> inside the transaction do not ask the pool for more connections (k of them at once make it `pool.max ≥ N·k`), (3)
> every write carries `{ transaction }`, and (4) your `onWrite` hook does not read through `db`. Connections per
> process: `pool.max + writeAuthorityPool.max` (+1 per relaying process, PostgreSQL/MySQL). SQLite in memory refuses
> the option; on a SQLite file it only keeps the authority from waiting for your pool. Under `beginGlobalTransaction`
> the reserved pool does not see your uncommitted rows (the two 503 texts and the committed freeze are described in
> the CHANGELOG of 2.5.3).

- **Matiz D-9 en «Through the engine's own connection, always: the authority — … `resolveChain` …»:** añadir «inside
  a unit of work, the scope tree your `resolveChain` reads is yours: read it through your transaction (recipe D-9);
  the authority (freeze, catalog) is the package's and goes through the engine's connection, or through the reserved
  pool when `writeAuthorityPool` is on».

### 8.2 `CLAUDE.md`: «pendiente de D-10»

- **Invariante 6** (`CLAUDE.md:84-91`), con el matiz D-9: «el freeze, el catálogo, F-05 y `assertWrite` se leen por la
  conexión del motor —con `writeAuthorityPool`, el freeze y el catálogo de las escrituras, por la reserva derivada de
  la primaria—; `resolveChain` lo da el consumidor, y en sus unidades de trabajo lo lee por su trx (D-9): eso no es
  autoridad del paquete y no va por la reserva».
- **Invariante 14** (`CLAUDE.md:173-179`): «con `writeAuthorityPool`, todo el SQL de la fila del freeze (barrera,
  acquire, renovación, release, estado) va por la reserva. La regla pasa de "pool ≥ 2" a "`pool.max > N`, o
  `pool.max ≥ N·k` con la reserva y D-9"».
- **Higiene `{ transaction }`** (`CLAUDE.md:741`): la misma regla, con la fórmula de conexiones por proceso
  `pool.max + writeAuthorityPool.max`, «+1» solo en PG/MySQL por proceso que releva, y la nota de
  `beginGlobalTransaction`.
- **Mapa del código:** fila de `src/shared/write_authority_pool.ts` («la reserva de autoridad: derivación, identidad por
  referencia, lista blanca de `:memory:`»).
- **«Cómo se decide un cambio»:** la capacidad `writeAuthorityPool` es D15 y solo de roles.

---

## 9. Lista cerrada de asserts que pueden cambiar

### 9.1 Por §16 del encargo: NINGUNO

La única excepción es esta lista, «pendiente de la firma de A-2», tal como la da el juez (`06-juez.md` §4.g.5 y §11.3).
Solo entra en C5.

| `fichero:línea` | Hoy | Nuevo |
|---|---|---|
| `tests/contract_harness.spec.ts:106` | 42 | 43 |
| `tests/contract_harness.spec.ts:107` | 55 | 56 |
| `tests/contract_harness.spec.ts:108` | 74 | 75 |
| `tests/contract_harness.spec.ts:140` | 68 | 69 |
| `tests/contract_harness.spec.ts:186` | 87 | 88 |
| `tests/contract_harness.spec.ts:220` | 82 | 83 |
| `tests/contract_harness.spec.ts:229` | 91 | 92 |
| `tests/contract_harness.spec.ts:293` | 42 | 43 |
| `tests/contract_harness.spec.ts:296` | 92, texto `'(87 + 5)'` | 93, texto `'(88 + 5)'` |
| `tests/contract_harness.spec.ts:336` | 78 | 79 |
| `tests/capabilities.spec.ts:45-58` (`ROLE_KEYS`; alimenta el `deepEqual` de `:213` y el bucle de `:214`) | 13 claves | 14 claves (más `'writeAuthorityPool'`) |
| `tests/openfga_facts.spec.ts:3346` (`deepEqual` de `new DatabaseAuthorizationDriver({}).capabilities`) | literal de 11 claves | 12 claves (más `writeAuthorityPool: true`) |
| `tests/contract.spec.ts:96` (`CAPABILITIES_TODAY`; configuración del arnés, no es un assert) | sin la clave | más `writeAuthorityPool: true` |

- Son 12 entradas, o 13 si se cuentan `:213` y `:214` por separado.
- `tests/capabilities.spec.ts:165` **no** se mueve, porque `database` declara la clave.
- Relaciones (`tests/relations_harness.spec.ts:117-121`, `RELATION_KEYS`) **no** se tocan.
- **Si hace falta cualquier otro assert, la implementación para y pregunta** (condición 14).

### 9.2 Lo que NO cuenta como cambiar un assert

- Añadir ficheros de test nuevos, casos nuevos o fixtures nuevas (§4.2).
- Poner y quitar `.fails()` en casos nuevos.
- Añadir mutantes a `tests/fixtures/guard_mutants.json`.
- Reescribir los tres `find` de §6.2. M-3 lo permite cuando el sitio se mueve, y la condición 15 los nombra.
- Añadir la propiedad `authority.write-lane` a `GUARD_PROPERTIES`, y la fila del ayudante a `AUTHORITY_SITES`. La
  condición 15 lo pide, y las cuentas son `isAtLeast`.
- La fila `withWriteAuthorityPool` de `DB_NOT_FACT_READS` (`tests/guard_surface.spec.ts:5978-5990`). Es clasificación,
  como `withClock`. Ver «Para el coordinador» 3; si el coordinador dice que cuenta, entra en A-2.
- Añadir la variante ALS en `tests/helpers/sql_scope_tree.ts` sin tocar `sqlScopeTree` (`:40`).
- Cambiar docblocks de `src/` (por ejemplo `src/freeze.ts:97-101`).

---

## 10. Decisiones abiertas del dueño y qué hace la implementación sin respuesta

| Decisión | Estado | Recomendación | Sin respuesta |
|---|---|---|---|
| **D-4** · tamaño de la reserva | **PROPUESTA** (nunca firmada aquí) | `writeAuthorityPool: { max: 2 }`, `min: 0` fijo, `acquireTimeoutMs` por defecto (4000). Conexiones por proceso `pool.max + 2`. Techo `procesos × (pool.max + 2) ≤ max_connections − reservadas`: 97 en PG y 151 en MySQL [E]. Sujeto a la puerta de caudal (§6.5), que puede subirlo a 4 | Se usa 2 como valor de trabajo en tests y documentación, marcado como propuesta, y se entrega la medida. La opción sale apagada, así que nadie recibe ese tamaño sin encenderla |
| **D-5** · contrato del pool para E4 | **PROPUESTA** | El texto de `06-juez.md` §4.l, copiado abajo. Se firma después de que E4 mida k | Nada en E3b; el texto queda para E4 |
| **A-2** · lista de asserts de §9.1 | Abierta; es la única pregunta previa a implementar | Sí, esa lista y solo esa | C1-C4 y se para. `grant`/`revoke`/`deny`/`removeDeny` de roles siguen atascándose al leer el catálogo, y así se dice |
| **M-1 / D-13** · relevo de la outbox | Abierta | Fuera de E3b. D-13 se cumple y solo se ve en negativo (CA-12) | Fuera |
| **M-4, segunda parte** · plazo total en el catálogo de `authorize` | Abierta | Fuera; un parche propio | Fuera (apagada = hoy) |
| **B2 de E3a** · caso de contrato del parámetro `authority` | Abierta | Fuera; entrega aparte | Fuera |
| A-4 · renovación por la reserva | Informativa, sin firma | — | Se aplica |
| D-8 (README), D-10 (`CLAUDE.md`) | Abiertas, no se reabren | Textos de §8 | No se tocan |

**Texto D-5 (PROPUESTA, de `06-juez.md` §4.l):**

> «Contrato del pool (sustituye a «caben ⌊P/2⌋ altas a la vez»). Con `writeAuthorityPool` encendida (tamaño D-4), el
> árbol leído por la transacción de la unidad (D-9) y ninguna lectura de hechos del chasis por el pool general con la
> transacción abierta, P altas simultáneas con `pool.max = P` responden sin ningún 5xx, y ninguna lectura de AUTORIDAD
> espera más de `freezeTimeoutMs`. Si una alta hace k lecturas simultáneas por el pool general con su transacción
> abierta (hoy, el `Promise.all` de `role_assignment_policy.ts:111-114, 131`, k = 2, sin medir), el contrato es ⌊P/k⌋
> y se declara sitio por sitio, o esas lecturas se hacen antes de abrir la transacción. Conexiones por proceso:
> `pool.max + writeAuthorityPool.max` (+1 por proceso que releva la outbox, en PG/MySQL).»

---

## 11. Ciclo de implementación

1. **Implementador, opus.** Ejecuta C1 a C4. Si A-2 está firmada, también C5 y C6. Al terminar entrega un informe con:
   - los logs rojos de C1;
   - la tabla de mutantes (tipo, pata y cómo murió; los de tipo 3, con su log);
   - la tabla viejo/nuevo de los tres `find`;
   - las cuatro suites con sus cifras;
   - la medida de caudal.
2. **Auditor, opus, otro agente.** Revisa el diff contra este plan y las 16 condiciones, e intenta tumbar cada CA con un
   mutante propio.
3. **Ronda de corrección.** La hace el mismo agente implementador, con su contexto.
4. **Reataque.** El auditor vuelve sobre lo corregido.
5. **Auditoría antes de publicar**, en fable u opus.
6. **Publica el dueño.** Ningún agente hace `npm publish` ni toca etiquetas.

---

## 12. Riesgos que quedan, y lo que aún no tiene evidencia

| Riesgo o incógnita | Por qué importa | Cómo se obtiene la evidencia |
|---|---|---|
| Un `patch()` con el MISMO objeto de config mutado no se detecta | La identidad es por referencia | Se declara. Lucid sustituye el objeto en `patch` (`manager.js:123-151`); mutarlo a mano queda fuera del contrato |
| La medida de caudal no tiene latencia de red | Los contenedores son locales | Se declara. Repetirla con latencia simulada (`tc netem`) si José lo pide |
| Los drivers de terceros no pueden declarar `true` en 2.5.3 | Los Symbols no se exportan | Declarado en el CHANGELOG. Una entrega futura exportaría el gancho |
| `idleTimeoutMillis` de tarn por defecto en este knex | Con `min: 0`, cuándo se cierran las conexiones ociosas | CA-19(a) mide que no quedan ociosas tras el intervalo; el implementador anota el valor efectivo leído de `pool` |
| La primaria de fichero en la pata `:memory:` (`withFilePrimary`) | Los mutantes de tipo 2 dependen de ella | Se prueba en C2; si falla, esos mutantes caen a tipo 1, declarados |
| sqlite-file nunca tiene escrituras concurrentes | El motor serializa | Se declara. La promesa es la reducida (§2.3) |
| B6: la renovación compite con las barreras de relaciones en el proceso titular | Con `max: 2` y muchas relaciones a la vez, la renovación hace cola en la reserva | Se declara (juez §8). La puerta de caudal da la p95; si la cola de la reserva supera `leaseMs/2`, se anota |
| T-B9 | Riesgo aceptado por el juez | Se declara |
| `cancelQuery` de knex abre una conexión cruda extra (cuenta contra `max_connections`) | La fórmula de conexiones puede quedarse corta en un pico de cancelaciones | Se declara junto a la fórmula. Sin medida |
| Poolers (PgBouncer en modo transacción) | `afterCreate`/`search_path` por sesión no se mantienen | Sin evidencia; se declara |
| La resolución del carril dentro del callback («Para el coordinador» 1) | Es otra forma de «antes de `guardSql`» | CA-11 lo prueba: 500 y cero sentencias en los cuatro sitios |
| El `timeoutMs` del catálogo se valida en dos tiempos («Para el coordinador» 2) | Un `acquireTimeoutMs` explícito mal puesto solo salta al resolver el driver | CA-18 |
| La variante MySQL de CA-10(a) con `USE` en `afterCreate` | Puede que el arnés no lo admita | Se intenta; si no, se salta con el motivo, y el caso queda solo en PG |
| La p95 de la puerta de caudal puede no tener ningún r válido | Bloquearía D-4 | La regla es parar y preguntar |

---

## 13. Lo que este plan da por supuesto

1. `3564e4c` es la punta de código y nadie toca `src/` antes de C1 (la foto previa depende de ello).
2. Lucid 22.4.2 y knex 3.3.0 son los de `node_modules`. Las líneas de Lucid y knex citadas son de esas versiones.
3. Los cuatro motores de la sesión (PG 18, MySQL 8.4.13, sqlite-file, `:memory:`) están disponibles para el
   implementador, con los mismos valores de servidor: PG `max_connections` 100 y `superuser_reserved` 3; MySQL 151.
4. Japa 5 ofrece `.fails()` (`@japa/core/build/src/test/main.d.ts:78`) y el runner no lo trata distinto en las cuentas.
5. Las cifras de partida de `00-partida.md` siguen valiendo en la máquina del implementador. Si no, se re-mide la partida
   en `3564e4c` antes de C1.
6. El consumidor del paquete aplica D-9. Si no, la promesa no se cumple, y CA-4 lo documenta.
7. `guardSql` deja pasar los errores `E_AUTHZ_*` sin tocarlos (`src/shared/backend_guard.ts:362`). La salida del
   punto 1 de «Para el coordinador» depende de ello.
8. El coordinador acepta las salidas propuestas en «Para el coordinador» 1-3, o las cambia antes de que empiece C1.
9. Ninguna firma nueva del dueño cambia D-1 (2.5.3 con la opción apagada), D-7, D-9 ni D-13 durante la implementación.
10. `withClock` es el patrón aceptado para vistas por prototipo en el puerto de roles, y el inventario G-0 lo clasifica
    como VISTA (`tests/guard_surface.spec.ts:5981`).
