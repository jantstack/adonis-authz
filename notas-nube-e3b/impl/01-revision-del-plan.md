# impl-01 · Revisión del plan de implementación de E3b (antes de escribir código)

- Papel: revisor del plan (paso 1 del método), solo lectura.
- Modelo: **opus**.
- Repo `/home/user/adonis-authz`, rama `nube/e3b-impl`, punta `450a770`. `git diff --stat 3564e4c 450a770 -- src` vacío [E].
  Árbol limpio al empezar y al acabar [E].
- Fecha: 2026-12-08.
- Material: `encargo-impl.md` (1-84), `10-firmas-2026-12-08.md`, `07-plan-implementacion.md` (1206 líneas), `06-juez.md`
  (§4, §6), `08-preguntas-jose.md`, `00-partida.md`, y el código de la punta (Lucid 22.4.2, knex 3.3.0, Japa core 10.4.0).
- Marcas: [E] ejecutado, [L] leído. Ejecutado: solo `tests/contract_harness.spec.ts` (11/11 verde, `:memory:`); sin
  procesos vivos al acabar (`ps`: 0 de `bin/test.ts`).

Resumen: el plan es sólido en diseño y casa con las firmas en lo esencial (A-2, D-4, D-5, fuera M-1/M-4/B2, sin README
ni `CLAUDE.md`). Pero tiene **tres choques con el código que lo pondrían rojo tal cual** (ALTO-1, ALTO-2 y ALTO-3) y un
hueco de diseño en el contrato (ALTO-4). Ninguno obliga a tocar un assert fuera de la lista firmada **si** se corrigen
como propongo; dos (ALTO-2 y MEDIO-1) rozan una guardia protegida y los marco.

---

## Hallazgos ALTO

### ALTO-1 · La fila nueva de `AUTHORITY_SITES` sale roja con `authorityViolations` sin tocar [L]

- **Plan:** CA-24 (`07:818-822`): «`AUTHORITY_SITES` gana `{ file: 'src/shared/write_authority_pool.ts', kind:
  'function', names: ['writeLaneConnection', 'deriveWriteAuthorityConfig'] }`». Condición 15: «`authorityViolations` no
  cambia» y «el helper nuevo entra en `AUTHORITY_SITES`».
- **Evidencia:** `tests/guard_surface.spec.ts:5585-5587`: para todo sitio que no sea `outbox`, si el cuerpo no contiene
  `authorityClient(` → «no pasa por el punto de paso». En el diseño del propio plan (§2.4, `07:177-178`)
  `writeLaneConnection` **devuelve un nombre** y no llama a `authorityClient`; `deriveWriteAuthorityConfig` copia una
  config y tampoco. Las dos salen rojas en `GS · P · authority.write-connection` en cuanto se añada la fila.
- El mutante `authority.write-lane-no-mode` («el cliente del carril como `db.connection(nombre)`, sin `mode`») no tiene
  dónde aplicarse en `write_authority_pool.ts`, porque ahí no se construye ningún cliente.
- **Corrección propuesta (se corrige en las notas; es del acta, no del dueño):** no meter `write_authority_pool.ts` en
  `AUTHORITY_SITES`. Las reglas de derivación (borra `replicas`, `min: 0`, `acquireTimeoutMillis`) van a la propiedad
  nueva `authority.write-lane`, que ya las lista (`07:809`). El mutante «sin `mode`» se aplica en un sitio del freeze
  (`renewFreeze`: `authorityClient(db, writeLaneConnection(options.lane))` → `db.connection(writeLaneConnection(options.lane))`)
  y muere por una regla de `authority.write-lane`: «todo cliente del carril es `authorityClient(db, writeLaneConnection(`».
  Es una desviación de la letra de la condición 15. Se anota como «aplicado sin firma».
  - La alternativa (una función `writeLaneClient` en el helper que llame a `authorityClient`) cambia los tres `find`
    reescritos de §6.2. Peor.

### ALTO-2 · Lista CERRADA de mutantes de `authority.write-connection`: añadirle mutantes obliga a editarla [L]

- **Plan:** C3 añade `authority.freeze-renew-dual` y `authority.freeze-release-dual` (`07:851`). CA-24 manda
  `authority.write-lane-no-mode` a `authority.write-connection` (`07:820`, `07:919-921`). §6.4 dice: «Las cuentas de la
  guardia usan `isAtLeast` (`:1961, 1969`), así que añadir sitios no mueve ningún assert».
- **Evidencia:** `tests/guard_surface.spec.ts:1964-1975`: `assert.sameMembers(pointing, property.mutants, …)`. Los mutantes
  que apuntan a una propiedad tienen que ser **exactamente** los de su `mutants` en `tests/fixtures/guard_manifest.ts`.
  Para `authority.write-connection` es la lista de `guard_manifest.ts:1161+` (25 ids; el acta lo dice en `06:371-372`).
  Añadir tres mutantes que apuntan ahí sin tocar esa lista es rojo (G-M), y tocarla es editar una guardia protegida que
  §9.2 no declara.
- Es la misma categoría que la fila `withWriteAuthorityPool` de `DB_NOT_FACT_READS`, que el coordinador **sí** subió a
  la firma de José por vivir en una guardia protegida.
- **Corrección propuesta (se corrige en las notas, sin dueño):** que **ningún** mutante nuevo apunte a
  `authority.write-connection`. Los tres (`freeze-renew-dual`, `freeze-release-dual`, `write-lane-no-mode`) se declaran
  con `properties: ['authority.write-lane']`, y esa propiedad lleva la regla «los cuatro sitios del freeze, la versión y
  la carga del carril piden el cliente con `authorityClient(db, writeLaneConnection(`». Así solo se añade a la lista de la
  propiedad nueva.
- Si el coordinador prefiere que apunten a `write-connection`: **pregunta al dueño** (por coherencia con el criterio de
  la fila `DB_NOT_FACT_READS`).

### ALTO-3 · Los mutantes de tipo 1 no tienen la regla de fuente que los mate [L]

- **Plan:** §6.2 (`07:918-921`) declara de tipo 1 («Fuente, en `authority.write-lane`») a `reserve.acquire-le-min`,
  `reserve.renew-general`, `reserve.barrier-through-trx`, `reserve.trx-on-lane`, `lane.from-options`,
  `reserve.no-deadline`, `reserve.hold-and-ask` y m4 `catalog.version-general`. Las reglas de la propiedad están en
  CA-24 (`07:803-810`).
- **Evidencia:** las reglas listadas son de tipo «solo aparece en», «ningún `options.lane`», «sin `.transaction(`»,
  «la copia borra `replicas`» y «envuelto en `withDeadline`». Ninguna mata:
  - `reserve.renew-general`: `renewFreeze(…, { driver })` sin `lane` en `src/manager.ts:748`. Falta «toda llamada al
    freeze en `manager.ts` pasa `lane`».
  - `reserve.barrier-through-trx`: `(options as any).transaction ?? authorityClient(…)`. `authorityViolations` solo
    mira `?? db` (`guard_surface.spec.ts:5574`). Falta «ningún `transaction` en un sitio del freeze ni del carril».
  - m4 `catalog.version-general` (versión del carril por `authorityClient(db)`). Falta «la versión del carril se lee
    con `writeLaneConnection(`».
  - `reserve.acquire-le-min` (`<` → `<=`). CA-18 lo mata por comportamiento (es puro), así que es de tipo 2, no de tipo 1.
- `check_guard_mutants.mjs` da exit 1 con un mutante vivo (cabecera, `:17-18`).
- **Corrección (se corrige en las notas):** completar la lista de reglas de `authority.write-lane` con las tres que
  faltan, y reclasificar `acquire-le-min` como tipo 2 puro.

### ALTO-4 · Las caras del par `writeAuthorityPool` en el runner publicado no están diseñadas [L]

- **Plan:** CA-21(a) (`07:765-768`): «por el runner del contrato … en F, PG y MySQL: con el pool general agotado y la
  reserva `max: 1`, `grant {transaction}` entra; en M: encender la opción es 500». §5.2 C5: «par de caras en todos los
  niveles, como `experimental`».
- **Evidencia:**
  - El par se registra en **todos** los harness que lo declaran o lo omiten: `caseFromDriver`,
    `src/testing/contract.ts:707-747`. Una clave omitida hace que el driver elija la cara. En esta suite eso son
    `tests/contract.spec.ts:96`, `:123` y `:148` (las dos por el spread de `CAPABILITIES_TODAY`), en los cuatro motores.
    Fuera, entran los harness de terceros, también los del [consumidor externo].
  - La cara `true` necesita que el **runner** construya un manager con `writeAuthorityPool`, agote el pool de Lucid del
    consumidor (tarn `pool.acquire()`), detecte `:memory:` para afirmar el 500 y libere todo.
  - La cara `false` (aviso, catálogo por la primaria, barrera por la reserva) la heredan los harness de terceros que
    omiten la clave con un driver que no la declara. Si su suite corre en SQLite `:memory:` (pool 1), encender la opción
    es 500 y la cara saldría roja. Eso pone rojo un harness verde, que es justo lo que D15 prohíbe (`contract.ts:268-274`).
  - El plan no dice nada de esto: ni la API del runner, ni qué hace cada cara en M, ni la limpieza.
  - No sé si debe entrar en `BOTH_FACES_REQUIRED` (§1.2 cita `:5129`, §5.2 dice «como `experimental`», que no está ahí).
- **Corrección (se corrige en las notas):** fijar en el plan, antes de C5:
  1. Las dos caras en M afirman el 500 al encender, con cero sentencias.
  2. En F/PG/MySQL, la cara `true` usa `harness.transactions ?? lucidContractTransactions()` (`contract.ts:4303`) y el
     pool de `db.primaryConnectionName`. Libera las conexiones robadas y cierra la reserva en un `finally`.
  3. La cara `false` sin hook `onWrite`.
  4. **No** va en `BOTH_FACES_REQUIRED`.
  5. Una cara por nivel, para que las cuentas suban exactamente +1, como firma A-2. [L]: con `NONE` sin la clave, sube
     +1 en las 10 cuentas de `contract_harness.spec.ts` (precedente de `experimental`, comentario `:91-93`).

---

## Hallazgos MEDIO

### MEDIO-1 · Inventarios por reflexión que vigilan métodos nuevos (asserts ocultos si se añade un nombre) [L]

- `tests/guard_surface.spec.ts:6206-6213` (G-0): `Object.getOwnPropertyNames` de `DatabaseAuthorizationDriver.prototype`
  y de `AuthorizationManager.prototype`. Cualquier método nuevo con nombre de cadena exige fila en `DB_NOT_FACT_READS`,
  `DB_PRIVATE_HELPERS` (`:5992-5996`) o `MANAGER_NOT_DECISIONS` (`:6031`). Solo está firmada la fila
  `withWriteAuthorityPool`.
- `:1422-1432` y `:1498`, `:6253`: `RelationsManager` se inventaría también por **símbolos** y por **campos de instancia
  que son funciones**.
- **Riesgo concreto:** «derivar al resolver el manager» (§2.7) invita a añadir un método público
  (`manager.ensureWriteAuthorityPool()`) o un `private` TS nuevo en el driver (p. ej. `writeLaneCatalog`). Las dos cosas
  son un assert fuera de la lista.
- **Corrección (en las notas):**
  - En managers y driver, solo `#privados` o parámetros nuevos en métodos que ya existen (`findPermission(slug, lane?)`,
    `writeCatalog(lane?)`).
  - La derivación al resolver la hace una función del módulo `write_authority_pool.ts`, llamada desde el provider.
  - En `RelationsManager`, el carril se guarda en un `#campo`.

### MEDIO-2 · El reparto de CA por commit promete verdes en C2 que necesitan el código de C3 [L]

- **Plan:** C2 «Verdes: CA-10, CA-11 (salvo `[WRITE_VIEW]`), CA-13, … CA-19» (`07:850`).
- **Evidencia:**
  - CA-10 (a)-(e) afirma lo que pasa **en la barrera** (503 FROZEN por la base correcta, «la barrera sale por una
    reserva del nuevo origen»).
  - CA-11 tiene como entradas la barrera de roles, la de relaciones y `freezeStatus`.
  - CA-13(a,b) es «la escritura es 503» con la reserva.
  - CA-19(a) mide «tras una ráfaga».
  - Todo eso empieza a ir por la reserva en **C3** (`07:851`). En C2 solo existe `writeLaneConnection`.
- **Corrección (en las notas):** en C2 solo los subcasos puros o directos sobre `writeLaneConnection`: CA-13(c,d), CA-15,
  CA-18 sin la parte del driver, y la identidad de nombres. Lo demás lleva `.fails()` hasta C3. Los mutantes de C2 se
  matan en la guardia llamando a `writeLaneConnection` directamente. Así siguen en el mismo commit que su código.

### MEDIO-3 · `#resolvedRoles` por la reserva: el plan se contradice [L]

- **Plan:** §2.9 (`07:277-278`): `#resolvedRoles` lee por `[WRITE_VIEW]` desde C4, «no depende de la capacidad». §2.14 y
  el acta (§4.g.2): sin la capacidad, «el catálogo sigue por el pool general». El CHANGELOG (`07:1000-1001`) pone la
  lectura del hook **bajo** «[with the capability]».
- **Evidencia:** `#resolvedRoles` (`src/manager.ts:3298-3323`) lee `this.#catalogFor(driver)`, que es el `CatalogCache`
  **del driver** (`:2814-2819`). Con `openfga`, eso es `OpenFgaAuthorizationDriver.catalog` (`src/drivers/openfga_driver.ts:847, 864`).
  Con hook `onWrite`, CA-22 («ninguna sentencia de catálogo de openfga sale por la reserva») sale rojo. CA-21(b) ya lo
  esquiva quitando el hook; CA-22 no.
- **Corrección (decide el coordinador):** opción (a), por la reserva siempre: CA-22 sin hook, y el CHANGELOG saca esa
  línea de «[with the capability]» y lo dice en la cara `false`. Opción (b): solo con la capacidad. Recomiendo (a), que
  es lo que dice §2.9.

### MEDIO-4 · Tests de C1 que importan lo que aún no existe [L]

- C1 escribe `write_authority_pool.spec.ts`, `_burst` y `_catalog` con `.fails()`. Esos ficheros importan
  `src/shared/write_authority_pool.ts`, los Symbols de carril y `withWriteAuthorityPool`, que no existen hasta C2-C5.
- Un `import` estático de un módulo que no existe tumba el fichero entero al cargar: no es un `.fails()` por caso.
  Además rompe `npm run typecheck`, que es puerta de CI (`.github/workflows`, `run: npm run typecheck`).
- **Corrección (en las notas):** en C1, `await import(...)` dentro del caso y con `as any`, o escribir cada fichero de
  test en el commit que trae su módulo, con el rojo visto en local antes del código.

### MEDIO-5 · El registro de reservas «envenena» los tests siguientes si un test libera la reserva [L]

- **Plan:** §2.5 paso 4 (`07:210`): «`db.manager.has(nombre)`. Si no está, 500».
- **Evidencia:** el registro es un `WeakMap` por `ConnectionManager`, y en la suite el `db` global es el mismo para todos
  los specs (un proceso Japa). `db.manager.release(nombre)` borra el nodo (`lucid/build/src/connection/manager.js:201-208`).
  Si un test suelta la reserva en su teardown con el origen intacto, cada escritura posterior con la opción es 500. En
  producción pasa lo mismo si alguien la suelta a mano (falla cerrado, aceptable).
- CA-10(e) («la reserva se llama `~1`») depende además de que no quede ninguna `~0` de un test anterior.
- **Corrección (en las notas):** los tests cierran (`db.manager.close(nombre)`) y no sueltan, y CA-10(e) parte de un
  estado conocido. Alternativa: que el paso 4 re-derive en vez de dar 500 cuando el nombre falta y el origen sigue igual.
  Es decisión técnica del coordinador.

### MEDIO-6 · D-4 no deja huella en nada publicado, y la puerta de caudal no es del todo ejecutable [L]

- `max` es **obligatorio** en el tipo (`07:131`, acta §4.h). No hay defecto, así que «D-4 = 2, o 4 si la puerta falla»
  no cambia código. El borrador del CHANGELOG (§7) no recomienda tamaño. README y `CLAUDE.md` no se tocan.
- **Puerta (§6.5) — lo que falta para ejecutarla sin decidir:**
  - en qué celdas tiene que cumplir r: ¿las 4 (PG/MySQL × `grant`/`relate`) a N = 20, o el agregado?;
  - cómo se juntan las 5 repeticiones: ¿muestras agrupadas, 5 × 20 = 100?;
  - calentamiento;
  - para qué sirven N = 5 y 10 aparte de la corrección (0 respuestas 5xx);
  - qué pasa si el control D-7 (+5 % en `authorize`) falla: no hay acción;
  - si un 5xx con r = 2 descalifica r = 2 (sí, supongo).
- **Corrección (en las notas):**
  - «r vale si, en **cada** una de las 4 celdas a N = 20, p95(r) ≤ 1,2·p95(8) y p95(r) < 1000 ms, con las 100 muestras
    agrupadas tras 1 ráfaga de calentamiento descartada; N = 5 y 10 solo para 0 respuestas 5xx; si D-7 > 5 %, se para y
    se pregunta».
  - El CHANGELOG lleva una línea con el tamaño recomendado y medido: «`max: 2` (measured …)».

### MEDIO-7 · CA-14 y el árbol [L]

- CA-14 (`07:647-648`) agota el pool general con `onWrite` y `requireWithin`, pero no dice por dónde se lee el árbol.
  `#resolvedRoles` y `within` resuelven la cadena (`src/manager.ts:3302`).
- Con `sqlScopeTree(db)` y el pool agotado sale `E_AUTHZ_RESOLVER_FAILED`, no un verde.
- **Corrección:** CA-14 con el árbol por la trx (variante ALS, D-9) o en memoria, dicho en el CA.

---

## Hallazgos BAJO

1. **`.fails()` no suma a «pasan»** [L]. Japa core 10.4.0 cuenta un `.fails()` que falla como `regression`, no como
   `passed` (`node_modules/@japa/core/build/index.js:83`). §6.1 «pasan = partida + casos nuevos» tiene que llevar la
   columna `regression`.
   - `.fails()` no acepta condición: los casos rojos solo en PG/MySQL necesitan `if (engine …) t.fails()`.
2. **CA-7(b) lee `build/index.d.ts`** [L]. Ningún test lee `build/` y la suite no compila antes de correr: hay que
   quitarlo o hacerlo condicional.
3. **Los Symbols de carril tienen que exportarse del MÓDULO** [L]. `database_driver.ts` y `manager.ts` los usan. «No
   exportados» (§2.1, §2.4) significa «no reexportados desde `index.ts`» (es la letra del acta, `06:186`). Los tests de
   CA-8/9/11/20 los importan de `src/catalog/catalog_cache.ts`.
4. **`defineConfig` «fija el defecto»** («Para el coordinador» 2a) [L]. `defineConfig` devuelve la misma referencia sin
   mutar (`src/define_config.ts:507-510`; test `tests/manager.spec.ts:4256`), y el manager se construye a menudo sin
   `defineConfig`. El defecto se calcula al construir el carril, sin mutar el config.
5. **Tope de `max`** [L]: CA-18 pone 33 como 500, así que el tope es 32. Escribirlo en §2.1. ¿El aviso de «dos tamaños»
   se silencia con `warnOnOptInSecurity: false`? No se dice.
6. **`catalog` inyectado sin `[WRITE_VIEW]`** (`DatabaseDriverOptions.catalog`, `database_driver.ts:584-586`) [L]: ¿cae
   en silencio al pool general con la capacidad `true`? Hay que declararlo o dar 500.
7. **§1.3 «no se toca la delegación (`src/manager.ts:3948`)»** [L]. `:3948` es `await this.#assertNotFrozen(operation)`
   dentro de `#requireActor`: con el carril decidido en `#assertNotFrozen`, la barrera de la delegación **sí** va por la
   reserva, y es lo correcto. Solo sus lecturas no cambian. Aclararlo.
8. **C6 y `package-lock.json`** [L]. El precedente `aee43ff` (2.5.2) subió `package.json` **y** `package-lock.json`
   (`:3`, `:9`). El plan solo nombra `package.json`. Sin `npm version`, son dos líneas a mano.
9. **Cabecera del CHANGELOG** [L]: §7 dice `## [2.5.3] — <fecha de publicación>` y el borrador dice `— unreleased`. Se
   elige una. Precedente: 2.5.2 se escribió con fecha y «sin publicar» en el commit. Ningún test fija la cabecera de
   arriba [L].
10. **Mutantes sin `drivers`/`driversWhy`** [L]: la guardia G-D y la línea base sin FGA de `check_guard_mutants.mjs` (`:46-52`)
    los exigen en cada mutante del JSON. El plan no lo dice.
11. **Cuentas internas del plan** [L]:
    - §4.4 y §6.2 dicen «27 mutantes (23 en JSON + 4 de tipo 3)». La tabla de §6.2 suma **30 en el JSON + 4 = 34**.
    - CA-24 habla de «los 11 `authority.*`» y §6.2 de «los otros 8». En el JSON hay **25** `authority.*`
      (`guard_mutants.json:8191-8609`).
12. **«Para el coordinador» 1 y el ancla 5628** [L]: `'  const client = options.client ?? '` tiene que seguir casando
    **una sola vez** en `catalog_cache.ts` (`guard_surface.spec.ts:5625-5628`, meta «el ancla casa una vez»). La lectura
    de versión del carril no puede repetir esa línea.

---

## Tabla de citas que no casan (punta `450a770`, `src/` = `3564e4c`)

| Cita del plan | Dónde está de verdad |
|---|---|
| `tests/capabilities.spec.ts:45-58` «13 claves → 14» (`07:1104`) | `ROLE_KEYS` tiene **11** claves → 12 (líneas 45-58 correctas) [L] |
| `providers/authz_provider.ts:55-64` «deriva al resolver el manager» (C2, `07:101, 850`) | 55-64 son las opciones de `RelationsManager` (C3). El singleton de roles es `:85-93` (`return new AuthorizationManager(config)` en `:92`) [L] |
| `src/manager.ts:513-522` (patrón `withClock`) | `:514-523` [L] |
| `src/shared/backend_guard.ts:370-377` (`withDeadline`) | docblock 370-377, función en `:378` [L] |
| `src/drivers/database_driver.ts` grant `:882` | `:882` es `knownScope` (árbol); el catálogo es `:884` [L] |
| revoke `:997` | `:997` es `canonicalTargets` (árbol); el catálogo es `:992` (`writeCatalog()`) [L] |
| `tests/freeze.spec.ts:951-1060` | el caso empieza en `:954` [L] |
| §6.2 «los otros 8 `authority.*`» / CA-24 «los 11» | 25 en el JSON [L] |
| §4.4 «27 mutantes, 23 en JSON» | 34 y 30 según la propia tabla de §6.2 [L] |
| `src/freeze.ts:153-154` (`freezeAnchor`), `:155`, `:265-266`, `:340-341`, `:378-379`, `:94-103`, `:97-101`, `:73` | casan [L] |
| `tests/guard_surface.spec.ts:5306, 5510-5521, 5549-5594, 5619, 5628, 5629, 5978-5990, 6206-6209, 1961, 1969` | casan [L] |
| `tests/fixtures/guard_mutants.json:8209, 8227, 8245, 8263` y sus `find` | casan; los `find` de hoy son los que dice §6.2 [L] |
| `tests/contract_harness.spec.ts:106…336` (valores) | casan; la suite pasa hoy [E] |
| `tests/openfga_facts.spec.ts:3346`, `tests/contract.spec.ts:96`, `src/types.ts:388, :414`, `src/testing/contract.ts:263-266, :5129` | casan [L] |
| `src/catalog/catalog_cache.ts:271, 551-552, 574, 619, 686-713, 696, 251-258` | casan [L] |
| `src/relations/manager.ts:98-113, 423-429`; `src/manager.ts:429-445, 500-527, 680-736, 705-708, 729-733, 748, 771, 827, 853, 969, 993-1012, 3298-3323` | casan [L] |
| Lucid `connection/manager.js:89-91, 123-151, 194-196, 201-208`; `connection/index.js:137-170`; knex `client.js:253-265` | casan [L] |

---

## Asserts ocultos (lo que se pone rojo sin que la lista firmada lo nombre)

| # | Disparador | Dónde | ¿En la lista firmada? | Cómo evitarlo |
|---|---|---|---|---|
| 1 | Fila del helper en `AUTHORITY_SITES` | `guard_surface.spec.ts:5585-5587` (punto de paso) | No | ALTO-1: no añadir la fila |
| 2 | Mutantes nuevos que apuntan a `authority.write-connection` | `guard_surface.spec.ts:1964-1975` + `guard_manifest.ts:1161+` | No | ALTO-2: apuntarlos a `authority.write-lane` |
| 3 | (c) Método nuevo con nombre en driver/manager, o campo-función o símbolo en `RelationsManager` | `guard_surface.spec.ts:6206-6213`, `:1422-1432`, `:1498`, `:6253` | Solo la fila `withWriteAuthorityPool` | MEDIO-1: `#privados` y parámetros |
| 4 | Tocar una línea que es `find` de un mutante existente (`provider.closure.wrapped` = `authz_provider.ts:101`; `provider.wrapped` = `:55`; `manager.*.freeze` en `relations/manager.ts:440, 466, 557, 582, 704, 722`; `trx.reads.roles-extra-read` = `database_driver.ts:998`; `snapshot.unclassified-driver-method` = `:872`; `authority.catalog-version-dual` = `catalog_cache.ts:271`; `authority.local-roles-dual` = `:365-367`) | G-M, `guard_surface.spec.ts:1949` (casa exactamente una vez) | Solo los 3 `find` de §6.2 | No tocar esas líneas. Ojo: derivar en el singleton de relaciones tocando `:101` lo rompe |
| 5 | Anclas `freezeAnchor` / `:5628` / `requeueAnchor` (casan una vez) | `guard_surface.spec.ts:5612-5629` | — (condición 15) | No duplicar esas líneas |
| 6 | (d) Fichero nuevo en `src/` con `new Date()` o `Date.now()` | `tests/clock.spec.ts:119-127` (todo `src/` salvo `testing/` y `clock.ts`) | No | Usar `systemClock`/`performance.now` |
| 7 | (d) Fichero nuevo en `src/shared/` que nombre una clase 422, aunque sea en un comentario | `tests/relations_reconcile_l9.spec.ts:36-38, 221-227` (lee `src/shared/` entero) | No | Solo `AuthorizationConfigError` (500) |
| 8 | (b) Clave de capacidades | `capabilities.spec.ts:45-58`; `openfga_facts.spec.ts:3346`; las 10 cuentas de `contract_harness` | **Sí** | — |
| 9 | (b) `uncoveredCapabilities` | `contract_harness.spec.ts:301-307` | No, y solo si la clave entra en `BOTH_FACES_REQUIRED` | ALTO-4: no meterla (`NONE` no trae la clave, así que no se mueve) [L] |
| 10 | (a) Clave en `AUTHORIZATION_CONFIG_KEYS` | Solo la guardia de tipo `define_config.ts:448-457` (compila); ningún test fija la lista ni el mensaje [L] | n/a | — |
| 11 | (e) Exports nuevos | Ningún test fija la lista de exports de `index.ts` [L]; CA-7(b) es nuevo | n/a | No reexportar Symbols ni `WriteAuthorityPool` |
| 12 | (f) Versión 2.5.3 | `rotacion2_cierre.spec.ts:197-200` (< 2.6.0-alpha.0: sigue cierto); `scope_outbox.spec.ts:4626-4633` (> 2.4.0-alpha.6: sigue cierto) [L] | n/a, no cambian | — |
| 13 | (f) Entrada nueva arriba del CHANGELOG | Los tests cortan «unreleased» hasta cabeceras viejas (`reconcile.spec.ts:2336, 2358`; `relations_events_docs.spec.ts:229, 265`; `rotacion2_cierre.spec.ts:1191`…). Añadir arriba no los rompe [L] | n/a | — |
| 14 | Config del stub / `configure.spec` / `trx_docs` / docs de `CLAUDE.md` | Ninguno exige que la clave nueva aparezca en el stub, el README o `CLAUDE.md` [L] | n/a | — |
| 15 | Título de un caso nuevo con la forma `'límite declarado X: se voltea en 2.6'` | `openfga_experimental.spec.ts:209-219` (escanea `tests/*.spec.ts`) | No | No usar ese título |

Ninguno de estos es inevitable si se aplican las correcciones. El 2 es el único que, si el coordinador no quiere evitarlo,
**tiene que ir al dueño**.

---

## Lo que no pude revisar

- No ejecuté PG, MySQL ni sqlite-file, ni `check:guard-mutants` (por coste). Lo de las guardias es [L].
- No comprobé que `withFilePrimary` funcione en la pata `:memory:` (el plan ya lo deja como riesgo con salida a tipo 1).
- No comprobé si MySQL acepta `USE` en `afterCreate` (CA-10(a)).
- No leí enteros `01-05` ni `09`; los usé solo a través del acta y el plan.
- No verifiqué el contenido de los logs de `notas-nube-e3b/medidas/` (solo que existen y que las líneas citadas de
  `zz_e3b_medida.spec.ts.txt` casan).
- No medí cuánto alarga la suite que la cara `true` del par corra en tres harness × cuatro motores.
