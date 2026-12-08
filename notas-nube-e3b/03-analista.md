# 03 · Analista: plan de implementación de E3b (primera versión)

- **Papel:** analista técnico y planificador (coste, operación, coherencia). Solo lectura.
- **Modelo:** opus (Claude Opus 5.5, `claude-opus-5-5`).
- **Punta leída:** `/home/user/adonis-authz`, rama `nube/e3b-diseno`, HEAD `07f5c57` (solo notas encima de la punta de
  código `3564e4c`, 2.5.2 sin publicar) [E `git log`].
- **Material:** encargo 1-720 (con las correcciones aplicadas de la revisión: A-1, A-3, A-4, M-2, M-3, M-5, M-6, M-7,
  B-1..B-7), `notas-nube-e3b/01-revision-del-encargo.md`, `02-medidas.md` y `00-partida.md`, `CLAUDE.md` del paquete
  (invariantes 6 y 14, higiene `{ transaction }`, D15, «Cómo se decide un cambio»), el código de la punta, Lucid 22.4.2 y
  knex 3.3.0 de `node_modules/`.
- **No ejecuté tests.** Ejecuté solo `git log`, `grep`/`sed`/`awk` de lectura, un script de lectura de
  `tests/fixtures/guard_mutants.json` y dos `SELECT` de variables en los contenedores de la sesión
  (`show max_connections` en PG 18 y `select @@max_connections` en MySQL 8.4), sin cambiar nada.
- No leí las notas de los otros panelistas.

Marcas: **[E]** comprobado ejecutando; **[L]** leído en el código, sin ejecutar; **[M]** medido en la fase 2
(`02-medidas.md`, con su log). ✅ va seguro · 🟡 se añade o matiza · ❓ incógnita.

---

## 0. La recomendación en una frase

**Una reserva de conexiones derivada de la conexión primaria, apagada por defecto (`writeAuthorityPool: { max }`), que
el código del paquete elige SOLO en dos sitios —todo el SQL del freeze y el catálogo pedido desde el camino de
escritura de `grant`/`revoke`/`deny`/`removeDeny`— mediante un parámetro interno explícito (un objeto marcado, nunca un
cliente y nunca por `WriteOptions`), con promesa en vuelo separada por carril en `CatalogCache`, plazo total y
`acquireTimeoutMillis` corto; sin `AsyncLocalStorage`, sin el relevo de la outbox y sin tocar `authorize`.**

Resuelve lo que el acta pretende (N escrituras con `{ transaction }` y pool N no se esperan) **con la receta D-9
aplicada por el consumidor** (el árbol por su trx). Sin esa receta, una escritura que lee el árbol por `db` sigue
pidiendo el pool general y el atasco sigue (medido: `E_AUTHZ_RESOLVER_FAILED` a lo que dure el `acquire`, `02-medidas.md`
§1.2) [M].

---

## 1. La costura (M-2): quién decide, cómo llega la señal, cómo se compone con E3a

### 1.1 Lo que obliga a decidirla [E/L]

- `authorityClient(db)` lo usan a la vez la autoridad de las escrituras y `authorize`: la versión
  (`src/catalog/catalog_cache.ts:271`) y la carga (`:696`) sirven al `view()` de `authorize` y al de `grant`
  (`src/drivers/database_driver.ts:884`). Si `authorityClient` devolviera la reserva, `authorize` haría cola en ella: la
  opción (ii) que §7.1 descarta. **La reserva no puede vivir dentro de `authorityClient`.** [L]
- `CatalogCache` comparte UNA promesa en vuelo para todos (`#loading`/`#checking`, `catalog_cache.ts:551-552`, `view()`
  592-604, `#reload` 631-638) y `freshView()` espera la carga en vuelo de cualquiera (`:619`). [L]
- El paquete evita `AsyncLocalStorage` a propósito: «Sin `AsyncLocalStorage`: la vista es un objeto explícito»
  (`src/manager.ts:460`), y el `actor` viaja en el evento «para que la auditoría del consumidor no dependa de un
  `AsyncLocalStorage` que el paquete no tiene» (`src/types.ts:79`). [L]

### 1.2 Opciones

| | (P) Parámetro explícito interno | (C) Contexto asíncrono (`AsyncLocalStorage`) |
|---|---|---|
| Quién decide | el método de ESCRITURA del paquete (manager y driver), en su propio código | quien abre el `run()` (el manager alrededor de `driver.grant`) |
| `authorize` nunca en la reserva (D-7) | **por construcción**: los caminos de lectura no reciben el carril | **no garantizado**: todo lo que corra dentro del `run()` lo hereda — el `resolveChain` del consumidor, un `onWrite` que llame a `authorize`, una carga del catálogo que otro se encuentre en vuelo |
| Driver de terceros | lo recibe por un método opcional del puerto (patrón `withClock`) y lo declara (capacidad D15) | lo recibe sin saberlo si usa `CatalogCache`; no lo puede declarar |
| Coste en código | toca firmas internas (freeze, `CatalogCache`, cuatro métodos de `database`) | menos firmas, pero una dependencia global nueva y un estilo que el paquete rechaza por escrito |
| Coste en tests | un espía por nombre de conexión basta | además, probar que el contexto NO se filtra a cada callback del consumidor |

**Elijo (P).** El mejor argumento de (C) es que no toca el puerto y que cualquier driver que use `CatalogCache` se
beneficia gratis; pero su fallo típico es justo el que D-7 prohíbe (un `authorize` dentro del ámbito de una escritura
—`onWrite`, `resolveChain`— cae en la reserva) y no se ve en una prueba feliz.

### 1.3 La costura fijada

1. **El objeto:** `WriteAuthorityPool`, clase interna con constructor privado y marca (`#brand in x`). Lo crea solo
   `writeAuthorityPoolFor(config)` desde el config del manager. No es un cliente: lleva el nombre de la conexión de
   origen, `max`, `acquireTimeoutMs` y la identidad de la config de origen (§5). Su único método útil,
   `connectionName()`, comprueba la vigencia (§5.3) y devuelve el nombre de la conexión de reserva.
2. **Quién decide:** el código del paquete que escribe, nunca la función que lee:
   - el manager de roles (`#assertNotFrozen`, `src/manager.ts:993-1012`, y todas las llamadas del freeze: 705, 748, 771,
     827, 853, 969) y el de relaciones (`src/relations/manager.ts:423-429`) pasan `pool` en `FreezeSqlOptions`;
   - el driver `database` lo pasa al catálogo SOLO desde `grant`, `revoke`, `deny` y `removeDeny`
     (`database_driver.ts:884, 992, 1047, 1091`), y el manager desde `#resolvedRoles` (`manager.ts:3304`) cuando lo
     llama una escritura.
3. **Cómo llega:** parámetro explícito.
   - Freeze: `FreezeSqlOptions.pool?: WriteAuthorityPool` (las funciones del freeze no se exportan en `index.ts` [E
     `grep`]: es superficie interna). El docblock de `freeze.ts:97-101` («No hay opción para leer por otro cliente») se
     mantiene en su letra: la opción no es un cliente.
   - Catálogo: dos métodos internos de `CatalogCache` con clave `Symbol` no reexportada (`[WRITE_VIEW](pool)`,
     `[WRITE_FRESH_VIEW](pool)`). `view()` y `freshView()` públicos **no cambian de firma**. El módulo no es importable
     por un consumidor: `package.json` `exports` (43-57) no expone `build/src/catalog/*` [L].
   - Driver: método opcional del puerto `withWriteAuthorityPool?(pool): AuthorizationDriver`, que el manager aplica en
     `driver()` igual que `withClock` (`manager.ts:513-522`): una vista del driver cuyas cuatro escrituras leen el
     catálogo por el carril de la reserva; sus lecturas, no.
4. **Composición con E3a:** el destino final sigue siendo `authorityClient(db, nombre)` → `db.connection(nombre,
   { mode: 'write' })` (`src/shared/authority_client.ts:23-25`). **`authorityClient` no cambia.** Cada sitio pasa a
   `authorityClient(db, writeLane(options.pool))`, donde `writeLane(undefined) === undefined` (la primaria, hoy) y
   `writeLane(pool) === pool.connectionName()`. Cumple la guardia `authority.write-connection` tal como está
   (`tests/guard_surface.spec.ts:5549-5594`): pasa por `authorityClient(`, pide `mode: 'write'`, sin `?? db` ni
   `client: db`.
5. **Garantías:**
   - **D-7:** ningún camino de lectura (`authorize`, `authorizeMany`, `list*`, `hasRole`, `effectivePermissions`, vistas
     de `forRequest`) recibe ni puede recibir el carril; y el carril general nunca se suma a una promesa del carril de
     reserva (§6). Se observa con un espía por nombre de conexión (evento `db:query`) y se mata con mutantes.
   - **El llamante nunca decide la barrera:** el carril no viaja en `WriteOptions` (pública, la rellena el llamante); el
     manager ignora cualquier campo extra de `options`; el objeto se comprueba por marca en cada uso; el config acepta
     solo `{ max, acquireTimeoutMs? }` (un trx o un `QueryClient` ahí es 500 `E_AUTHZ_CONFIG` en `defineConfig`). La
     peor elección posible de un llamante es «el pool general», que es hoy.

---

## 2. Nombres (decisión técnica del panel)

| Pieza | Nombre propuesto | Por qué |
|---|---|---|
| Opción de config (raíz de `AuthorizationConfig` y opción de `RelationsManager`) | **`writeAuthorityPool?: { max: number; acquireTimeoutMs?: number }`** | Dice qué es (un pool), para qué (la autoridad de las escrituras) y no choca con E3a: el `{ authority: true }` del puerto significa «conexión de escritura», y la reserva ES una segunda pool sobre la config de escritura, así que las dos lecturas coinciden. `max` como en `pool.max` de knex; `min` siempre 0, no configurable. |
| Capacidad (solo puerto de ROLES, D15) | **`writeAuthorityPool?: boolean`** | Mismo nombre que la opción, como `transactionalWrites` en las dos capacidades y en la opción del driver (`CLAUDE.md:741-743`). |
| Método opcional del puerto de roles | **`withWriteAuthorityPool?(pool)`** | Patrón `withClock`/`withChainResolver`. |
| Tipo interno | `WriteAuthorityPool` | — |
| Nombre de la conexión derivada en Lucid | `<origen>~authz-write-authority~<n>` (`n` contador de proceso) | Ni hash de la config (B-3: lleva la contraseña y sale en logs) ni fijo (M-5). |

**Descartados:** `authority: { reservedPool }` y `reservedAuthority` (§7.5; `authority` a secas invita a confundir
«principal» con «reserva»); cualquier nombre con `check` (choca con `check` de relaciones, que es una lectura); `gate`
(choca con «puerta 1/2» de `{ transaction }`); `barrier` (la reserva lleva también el catálogo).

**Relaciones no lleva capacidad.** En el puerto de relaciones, con trx, lo único que sale fuera es la barrera
(`02-medidas.md` §2: `relate` = barrera, 1 sentencia [M]; `src/relations/manager.ts:423-429` [L]), y la barrera es del
MANAGER para cualquier driver. No hay nada que un driver de relaciones pueda declarar. Esto reduce A-2 a un solo puerto.

---

## 3. §7 «Propuesta para el panel», punto por punto

| # | Veredicto | Qué queda | Punta |
|---|---|---|---|
| **1** Qué va por la reserva | **Se cambia (precisa)** | Por la reserva: (a) **todo** el SQL del freeze —`read`, `acquire`, `renew`, `release`, y por tanto la barrera de TODA escritura, `freezeStatus`, `lastFreezeStatus` y `#tokenLapsed`— (A-4 como condición); (b) la versión y la carga del catálogo pedidas desde `grant`/`revoke`/`deny`/`removeDeny` del driver `database` y desde `#resolvedRoles`. **Nada más**: ni el árbol (D-9), ni los hechos, ni la delegación (rechaza `{ transaction }`, `manager.ts:610-614`), ni las lecturas de la outbox (M-1, §8), ni openfga. El criterio no es «hay trx»: es «lo pide el método de escritura», haya trx o no (una regla, menos ramas, menos mutantes). | `freeze.ts:155, 266, 341, 379`; `manager.ts:705, 748, 771, 827, 853, 969, 1007`; `relations/manager.ts:424`; `database_driver.ts:884, 992, 1047, 1091`; `manager.ts:3304` |
| 1 · plazo | **Se queda, concretado** | `withDeadline` en cada lectura del carril de reserva (el freeze ya lo lleva, `freeze.ts:117-123`); `acquireTimeoutMillis` de la reserva = `acquireTimeoutMs` (default `freezeTimeoutMs`, 5000), validado `≤ freezeTimeoutMs`. Ver §7. | `backend_guard.ts:378`; `knex/lib/client.js:253-265` |
| 1 · lo que NO cura | 🟡 **Se declara** | Una escritura SIN `{ transaction }` hecha con una trx abierta escribe por el pool general (`writer()`, `database_driver.ts:740`): la reserva le quita la autoridad del pool, pero no la escritura. Medido k = 1 también ahí (`02-medidas.md` §2, filas «sin `{ transaction }`») [M]. | — |
| **2** Condición del catálogo | **Se queda, con A-1 y B-1** | Promesa en vuelo **por carril** (general / reserva); `view`, `freshView` y `#reload` de un carril nunca esperan ni comparten la del otro; `#load` no instala una foto de versión menor que la instalada en la misma generación. Ver §6. | `catalog_cache.ts:551-552, 592-638, 686-713` |
| **3** Derivación | **Se queda, con tres cambios** | (a) nombre con contador y registro por identidad del objeto de config de origen, sin hash (B-3); (b) ante un `patch()` del origen, **se re-deriva** (nueva reserva, la vieja se suelta) en vez de 500; 500 `E_AUTHZ_CONFIG` solo si el origen ya no existe; (c) copia, nunca mutación (B-2). Ver §5. | Lucid `connection/manager.js:84-91, 123-151`; `connection/index.js:137-170` |
| **4** Una reserva por conexión (D-13) | **Se cambia (A-3)** | La barrera y el catálogo leen la primaria (`freeze.ts:155`, `authority_client.ts:24`), así que en E3b **solo se instancia la reserva de la primaria**. D-13 se cumple por construcción: el registro va por conexión de origen y nunca se reutiliza la reserva de una conexión para otra. Su efecto real (el relevo de una outbox con conexión propia) depende de M-1, que recomiendo dejar fuera (§8). | `scope_outbox.ts:258-265, 407, 544` |
| **5** Costura y contrato | **Se cambia** | Costura de §1. Opción `writeAuthorityPool`, apagada por defecto = hoy. Capacidad `writeAuthorityPool?` en roles (D15, sus dos caras en `runAuthorizationDriverContract`); en relaciones **no** (§2). Driver de terceros sin la capacidad: el manager no le aplica nada y **avisa una vez** («solo la barrera del freeze usa la reserva; sus lecturas de catálogo van por el pool general»). openfga: `false`, y lo mismo; su barrera SÍ va por la reserva porque la barrera es del manager. Requiere A-2 (§10). | `manager.ts:500-527`; `src/testing/contract.ts:263-266` |
| **6** No se bloquea sola | **Se queda** | Sin transacciones en la reserva; cada lectura del carril es UNA sentencia que toma y suelta (la carga son 3-4 en serie); no se expone ningún cliente al consumidor (con D-9 no hace falta). Test con `max: 1` (CA-9). M2 de §7.6 queda como condición latente por si D-9 cambiara. | — |
| **7** Por motor | **Se queda, con B-2 y la promesa de sqlite-file** | `:memory:` ⇒ 500 `E_AUTHZ_CONFIG` con lista cerrada que mira `filename` **y** `url` (libsql); sqlite-file vale pero **no** promete escrituras concurrentes (`SQLITE_BUSY`, §9); MySQL vale; `beginGlobalTransaction` documentado con la letra del 503 «migración no aplicada». | Lucid `index.js:143-147` |
| **8** Coste | **Se queda, con B-4/B-5** | `procesos × (pool.max + max_reserva [+ pools de réplica]) < max_connections − reservadas`: PG 100 − 3 (`superuser_reserved_connections`; `reserved_connections` 0); MySQL 151 [E, contenedores de la sesión]. «+1» del relevo solo en PG/MySQL y sobre el pool de la conexión de la outbox. | — |

---

## 4. Comportamiento exacto con la opción encendida

1. `defineConfig` valida `writeAuthorityPool`: objeto con `max` entero 1..32 y `acquireTimeoutMs` entero 1..`freezeTimeoutMs`
   (default `freezeTimeoutMs ?? 5000`). Otra forma ⇒ 500 `E_AUTHZ_CONFIG`. Se añade a `AUTHORIZATION_CONFIG_KEYS`
   (`define_config.ts:389-406`), con su lista de subclaves.
2. El provider lo pasa a `RelationsManager` (`providers/authz_provider.ts:55-64`, junto a `freezeTimeoutMs`) y **deriva la
   reserva al resolver el manager del contenedor**: un `:memory:` con la opción encendida no arranca (500), igual que la
   puerta 2. Un manager construido a mano deriva en el primer uso.
3. Toda sentencia del freeze va por `authorityClient(db, writeLane(pool))` con su `withDeadline` de siempre.
4. `grant`/`revoke`/`deny`/`removeDeny` del driver `database` (vista `withWriteAuthorityPool`) leen el catálogo por
   `[WRITE_VIEW]`/`[WRITE_FRESH_VIEW]`; el resto de métodos, por `view()`.
5. Con un driver sin la capacidad: 3 sí, 4 no, y un `console.warn` por manager (silenciable con `warnOnOptInSecurity: false`
   como el aviso existente, `manager.ts:429-445`).
6. Apagada: cero cambios observables (mismas sentencias por conexión, `CALLER_TRX_READS` idéntica).

---

## 5. La derivación de la reserva

### 5.1 Config [L Lucid 22.4.2]
- Origen: `db.manager.get(db.primaryConnectionName).config` (el objeto de config del nodo).
- Copia **sin `replicas`** reproduciendo `getWriteConfig()` (`connection/index.js:137-170`): `connection` = la de
  `replicas.write` fusionada con la principal (o la cadena tal cual si es cadena), `pool` = `{ ...pool, ...replicas.write.pool }`.
- `pool = { ...poolFusionado, min: 0, max, acquireTimeoutMillis }`: **conserva `afterCreate`** (search_path, zona
  horaria, pragmas WAL/`busy_timeout` de SQLite) y el resto de opciones de tarn. Copia superficial de `pool` y del objeto
  raíz; `connection` se copia si es objeto, por referencia si es cadena o función.
- `knex` toma el menor entre `acquireConnectionTimeout` y `pool.acquireTimeoutMillis` (`knex/lib/client.js:253-265` [E
  `grep`]): basta con `acquireTimeoutMillis`.

### 5.2 Nombre y registro
- `WeakMap<objetoConfigOrigen, Map<clave(max, acquireTimeoutMs), WriteAuthorityPool>>` por `Database` (el `db` global en
  E3b). Dos managers con la misma declaración comparten reserva; con declaraciones distintas, reservas distintas y un aviso
  («dos tamaños de reserva para la misma conexión: N conexiones más»).
- Nombre `<origen>~authz-write-authority~<n>`; si `db.manager.has(nombre)` (un consumidor lo declaró), se sube `n`.
  `manager.add()` no hace nada si el nombre existe (`connection/manager.js:89-91`): el nombre único es la defensa.
- `db.manager.add(nombre, config)` es síncrono y `db.connection(nombre, …)` conecta solo (`database/main.js:71-76`): no
  hay carrera de derivación.

### 5.3 Comprobación en cada uso (`connectionName()`)
- Marca del objeto; `db.manager.get(origen)` existe; su `config` es **el mismo objeto** registrado.
- **Desviación de §7.3:** si el `config` cambió (`patch()`, `connection/manager.js:123-151`, sustituye el objeto), se
  deriva una reserva nueva y la vieja se suelta (`close(nombre, true)`, sin esperar). Motivo: `patch()` es la vía
  documentada de Lucid para cambiar la config; con 500 toda escritura fallaría hasta reiniciar el proceso, y la reserva
  re-derivada apunta a la misma base que el origen vigente, que es lo que la comprobación quiere asegurar. 500
  `E_AUTHZ_CONFIG` solo si el origen desapareció (`release`). **Lo juzga el juez**; si prefiere 500, el cambio es una línea.
- Coste: una lectura de `Map` y una comparación de identidad por sentencia.

### 5.4 Cierre limpio
- `db.manager.closeAll()` recorre todas las conexiones del manager, añadidas en caliente incluidas
  (`connection/manager.js:194-196`) [L]: el apagado del provider y el `teardown()` del harness la cierran.
- `min: 0`: sin conexiones abiertas en reposo; tarn las recoge al vencer `idleTimeoutMillis` (default de tarn) ❓ no
  comprobado el default en este knex.

---

## 6. La condición del catálogo

- **Dos carriles** en `CatalogCache`: `general` (lo de hoy) y `reserva`. Cada uno con su `#loading` y su `#checking`.
  Estado compartido: `#view`, `#version`, `#generation`, `#loadedGeneration`, `#checkedAt` (es memoria; no retiene
  conexiones).
- **Escritura** (`[WRITE_VIEW]`, `[WRITE_FRESH_VIEW]`): espera solo la carga en vuelo de SU carril (corrige A-1:
  `freshView` hoy espera la de cualquiera, `catalog_cache.ts:619`), lee la versión por la reserva y, si toca, carga por la
  reserva. La semántica de `freshView` («nunca se suma a una comprobación anterior a la llamada») se conserva: no se suma a
  ninguna, de ningún carril.
- **Lectura** (`view()`): igual que hoy, solo carril general; **nunca** se suma a una promesa del carril de reserva (D-7 y
  B-1 segunda mitad).
- **Carga doble (B-1):** pueden ir dos cargas a la vez. Condición: `#load` no instala si, en la misma generación, la foto
  instalada tiene versión mayor que la leída. Con `'always'` la siguiente pregunta corrige igualmente; con `{ everyMs }`
  sin esta condición se serviría la vieja hasta una ventana.
- **Coste:** con el pool general agotado y una carga de `authorize` en vuelo, una escritura hace su propia carga (4
  sentencias en frío, 1 con memo `'always'`, `02-medidas.md` §2 [M]). Es el precio de no esperar al otro carril.
- `invalidate()` y `catalogVersion` de proceso no cambian.

---

## 7. Plazos

| Lectura | Hoy | Con la opción |
|---|---|---|
| Freeze (4 sentencias) | `withDeadline(guardSql)` a `freezeTimeoutMs` (`freeze.ts:117-123`) | igual, por la reserva |
| Versión y carga del catálogo, carril reserva | `guardSql` sin plazo total: 60 s medidos con el pool agotado, y el texto dice «5000 ms» [M `robo60s.*.log`] | `withDeadline` a `timeoutMs` del `CatalogCache` (default 5000) **por sentencia** |
| Catálogo, carril general (`authorize`) | igual que hoy | **igual que hoy** (M-4 segunda parte, §10) |
| Espera de la reserva | — | `acquireTimeoutMillis = acquireTimeoutMs ≤ freezeTimeoutMs` |

Por qué `acquireTimeoutMs ≤ freezeTimeoutMs`: `withDeadline` no cancela el `acquire` de tarn (`backend_guard.ts:370-377`:
«La promesa original sigue su curso»); medido en la fase 2: tras el 503 la lectura sigue en la cola [M]. Con el
`acquire` de la reserva más corto que el plazo, una petición vencida no deja una espera huérfana de 60 s en la cola de la
reserva.

Peor caso de una escritura `grant` en frío con la reserva saturada: barrera (≤ `freezeTimeoutMs`) + 4 sentencias de
catálogo (≤ 4 × `timeoutMs`). Se declara; no se añade un plazo por operación (sería otro concepto).

---

## 8. El relevo de la outbox y D-13

- Hecho [L]: el lease toma una trx de la conexión de la outbox (`scope_outbox.ts:537, 544`) y las lecturas del relevo
  (`pending`, `earlierPending`, `dead`, `laterApplied`, `requeue`) piden otra a la MISMA conexión
  (`on`, `scope_outbox.ts:407`). En SQLite el lease es de proceso y no retiene conexión (538-542).
- Coste hoy: 1 conexión fija por proceso que releva, no escala con N (un solo titular). Con pool ≥ 2 en esa conexión, no
  hay bloqueo propio.
- **Recomiendo que el relevo NO entre en E3b** (M-1 es pregunta, §10): D-7 dice «escrituras»; el relevo lee páginas de
  cola, que acapararían una reserva pensada para lecturas por clave primaria; y una outbox construida sobre un
  `QueryClient` inyectado de otro `Database` (`authority_client.ts:29-36`) obliga a derivar reservas sobre managers
  ajenos. Se documenta la regla: «+1 por proceso que releva, en PG/MySQL, sobre el pool de la conexión de la outbox».
- **D-13 en E3b:** el registro es por conexión de origen; solo existe la de la primaria. El test de D-13 (CA-12) pasa a
  ser: con relaciones y outbox en una conexión X ≠ primaria y la opción encendida, ninguna sentencia de autoridad toca la
  pool de X ni una reserva de X, la barrera sale de la reserva de la primaria y no se crea ninguna reserva de X.

---

## 9. Motores

| Motor | Qué promete E3b | Cómo se observa |
|---|---|---|
| PG 18, MySQL 8.4 | N escrituras con `{ transaction }` a la vez con pool N: entran las N (receta D-9). La barrera ve lo confirmado (autocommit; en MySQL la reserva no está en el REPEATABLE READ de nadie) | ráfaga `Promise.all` (CA-1, CA-2, CA-3) |
| sqlite-file | **Solo** que la autoridad no espera al pool: con N conexiones retenidas por N trx que aún no escribieron, cada escritura, hecha **en serie**, entra. **No** promete escrituras concurrentes: el motor serializa escritores y el segundo recibe `SQLITE_BUSY` al instante (`grant`/`relate`) o tras el `busy_timeout` (~5 s, síncrono) [M §1.3], con reserva o sin ella. La renovación del freeze (UPDATE) por la reserva choca igual que hoy con un escritor activo | ráfaga en serie (CA-1s) |
| `:memory:` | 500 `E_AUTHZ_CONFIG` al encender, con lista cerrada: `filename` `':memory:'`, `''`, `'file::memory:'`, URI con `mode=memory`; y lo mismo en `url` (libsql). Con la opción apagada, nada cambia (pool 1 ⇒ 503 a `freezeTimeoutMs`, como hoy) | un caso por forma (CA-11) |
| `beginGlobalTransaction` (tests del consumidor) | la reserva es otra conexión con nombre: no ve lo no confirmado de la trx global. Un catálogo sembrado dentro de la trx global ⇒ 503 «migración 2.0 no aplicada» (texto de `catalog_cache.ts:251-258`) o `freeze.row` (`freeze.ts:125-136`). Se documenta con esa letra; no se programa nada | caso de caracterización (CA-15) |
| Réplicas | la reserva deriva de `replicas.write`; nunca lee la réplica; suma al pool de escritura | CA-10 |

---

## 10. Las cuatro preguntas que cambian el alcance

| Pregunta | Mi postura | Por qué | Si no contesta |
|---|---|---|---|
| **A-2** · capacidad con sus dos caras ⇒ mover asserts literales (§16 dice «ninguno») | **Sí, con la lista cerrada nombrada y reducida a ROLES**: `tests/contract_harness.spec.ts` (cuentas literales 42/55/74 de 103-105 y las demás del fichero, +1 cada una, como hizo `experimental`, comentario 94-100) y `tests/capabilities.spec.ts` (`ROLE_KEYS`, 44-59, +1 clave; lo usan los `deepEqual` de 213). Relaciones (`relations_harness.spec.ts:117-121`, `RELATION_KEYS`) **no se tocan** | Sin capacidad, la promesa no tiene caso del contrato («Cómo se decide un cambio» 1 y 11, `CLAUDE.md:991-993, 1046`) y el manager tendría que preguntar `instanceof DatabaseAuthorizationDriver` (acopla el manager a un driver concreto). El coste es mecánico y tiene precedente (`experimental`, `snapshotDecisions`) | Aplicar la recomendación es ampliar §16: **no** se aplica sin firma; la implementación para en el commit de la capacidad (C5) y entrega C1-C4 (la barrera por la reserva cura `relate` y `scopes.*`; `grant` queda a medias) |
| **M-1** · lecturas del relevo de la outbox por la reserva | **No en E3b** | §8: no escala con N, D-7 dice escrituras, acapararía la reserva, complica la derivación con clientes inyectados. Documentar «+1» | Sin relevo (es la opción que no amplía) |
| **M-4 (2.ª parte)** · `withDeadline` también en el catálogo de `authorize` | **No en E3b; sí en un parche aparte** | D-1: apagada = hoy; cambiaría lo que ve un consumidor con la opción apagada (503 a 5 s en vez de hasta 60 s). Es mejor comportamiento, pero es otro cambio, con su CHANGELOG. Anotar el BAJO de la fase 2: el texto «no respondió en 5000 ms» miente cuando la espera fue de 60 s | Solo en la reserva |
| **B2 de E3a** · caso de contrato para el parámetro `authority` en drivers de terceros | **No en E3b** | No lo necesita el objetivo; mezcla dos ajustes de cuentas en el mismo commit y complica la revisión | Fuera |

Además, una línea a José (no cambia alcance, A-4): **la renovación del lease del freeze va por la reserva** aunque es
autoridad del operador, no de una escritura; sin eso, una ráfaga de `authorize` que agote el pool general más que el
lease (15 s) hace caducar el freeze y las escrituras entran por la reserva (secuencia de la revisión, A-4).

---

## 11. D-4 y D-5 (PROPUESTAS, no decisiones)

### 11.1 D-4 · tamaño de la reserva y conexiones por proceso — PROPUESTA

**La medida que la sostiene** [M, `02-medidas.md`]:
- k = 1 en todas las operaciones medidas: el paquete hace sus lecturas fuera de la trx en serie, nunca dos a la vez
  (§2, tres motores).
- Corte exacto: N ≤ P−1 entra; N = P se cae el 100 % a `freezeTimeoutMs` en PG y MySQL, con P = 2, 4 y 5 (§1.1).
- Por escritura, la reserva sirve 1 sentencia (`relate`, `scopes.*`), 2 (`grant` con memo `'always'`), 5 en frío o 1 con
  `everyMs` dentro de ventana; cada una de 1-2 ms en local (§3).

**Propuesta:**
- **`max: 2`** como valor recomendado para el chasis (E4) y el que trae la documentación; `min: 0` fijo;
  `acquireTimeoutMs` = `freezeTimeoutMs`.
  - Por qué 2 y no 1: con k = 1 y sin retener-y-pedir, `max: 1` ya es correcto (es justo el test de autobloqueo, CA-9),
    pero la renovación del freeze y una lectura de escritura se pondrían en fila; 2 da holgura sin coste en reposo (`min: 0`).
  - Por qué 2 y no 4 (la recomendación de la tabla §10): la medida no da ningún caso de dos lecturas simultáneas por
    operación; una ráfaga de 100 escrituras × 2 sentencias × ~2 ms en 2 conexiones es del orden de 200 ms de cola,
    dentro de los 5 s de plazo (cuenta [L], no medida). 4 dobla el techo de conexiones que hay que reservar en
    `max_connections` sin una medida que lo pida.
- **Conexiones por proceso:** `pool.max + 2` (+ pools de réplica si los hay). En la regla del README, con la opción
  encendida, la autoridad deja de contar: `pool.max ≥ N·k_hechos` (+1 por proceso que releva en PG/MySQL), con
  `k_hechos` = lecturas del consumidor que piden el pool general con su trx abierta (1 si no hay ninguna fuera de la trx).
- **Techo:** `procesos × (pool.max + 2) ≤ max_connections − reservadas`: PG 100 − 3 = 97 (con `pool.max` 10, 8 procesos);
  MySQL 151 (12 procesos con 10 + 2) [E, valores por defecto de los contenedores].
- **Medida obligatoria en la implementación (decide entre 2 y 4):** caudal con reserva 2, 4 y 8 en PG y MySQL, ráfaga de
  N = `pool.max` ∈ {5, 10, 20} `grant` con trx y memo `'always'`: 0 respuestas 5xx, y p99 de la barrera < 10 % de
  `freezeTimeoutMs` (500 ms). Se elige el menor `max` que lo cumpla en N = 10. Si 2 no lo cumple, la propuesta pasa a 4.

### 11.2 D-5 · texto de contrato para E4 — PROPUESTA

> **Contrato del pool (sustituye a «caben ⌊P/2⌋ altas a la vez»).** Con `writeAuthorityPool` encendida (tamaño D-4) y
> el árbol leído por la transacción de la unidad (D-9), **P altas simultáneas con `pool.max = P` responden sin ningún
> 5xx**, y ninguna espera al pool más de `freezeTimeoutMs`. Las lecturas de AUTORIDAD (freeze y catálogo de las
> escrituras) ya no cuentan contra el pool general. Las lecturas de HECHOS que el chasis haga con su transacción abierta
> sí cuentan: si una alta hace k lecturas simultáneas por el pool general con su trx abierta (hoy el `Promise.all` de
> `role_assignment_policy.ts:111-114, 131`, k = 2, sin medir), el contrato es **⌊P/k⌋** y se declara sitio por sitio, o
> esas lecturas se sacan antes de abrir la transacción y vuelve a ser P. El atasco con P altas deja de ser «límite
> conocido y aceptado» solo en la primera forma. Conexiones por proceso declaradas: `pool.max + max_reserva`.

Condición para firmarlo: E4 mide k en registro, alta de empresa e invitación (pendiente, el chasis no estaba en la fase 2).

---

## 12. Ficheros, orden y commits

Camino crítico: **C2 (derivación) → C3 (freeze) → C4 (catálogo por carril) → C5 (driver + capacidad)**. C3 ya cura
`relate` y `scopes.*`; `grant` necesita C4 y C5. C5 depende de la firma de A-2.

| Commit | Ficheros | Rojo visto antes de `src/` |
|---|---|---|
| **C1 · tests en rojo** | `src/define_config.ts` (la clave aceptada y validada, SIN efecto) y el tipo; `tests/helpers/sql_scope_tree.ts` (variante que toma el cliente de un `AsyncLocalStorage` del TEST, M-7: es la receta D-9 que E2 dará al consumidor; no toca `src/`); nuevos `tests/write_authority_pool.spec.ts` (derivación, motores) y `tests/write_authority_burst.spec.ts` (ráfagas, freeze, catálogo, D-7, autobloqueo) | Se ejecutan contra `src/` sin implementar y se guarda el log en el informe: ráfagas en 503 `freeze.read` a `freezeTimeoutMs`; catálogo en vuelo a 60 s/`acquire`; `:memory:` sin 500 |
| **C2 · derivación** | nuevo `src/shared/write_authority_pool.ts` (clase marcada, registro, copia de config, lista cerrada de `:memory:`, `writeLane`) | CA-10, CA-11, CA-13, CA-14 pasan |
| **C3 · freeze por la reserva** | `src/freeze.ts` (opción `pool`, cuatro sitios `authorityClient(db, writeLane(options.pool))`); `src/manager.ts` (todas las llamadas del freeze, 705-1012); `src/relations/manager.ts` (opción y 423-429); `providers/authz_provider.ts` (pasa la opción y deriva al resolver) | CA-2, CA-3, CA-5, CA-6, CA-7 pasan |
| **C4 · catálogo por carril** | `src/catalog/catalog_cache.ts` (carriles, `[WRITE_VIEW]`/`[WRITE_FRESH_VIEW]`, `#authorityFor(carril)`, `withDeadline` en el de reserva, instalación monótona); `readAuthzCatalogVersion` **sin cambios** (se llama con `client`) | CA-8, CA-4 (parte catálogo) pasan |
| **C5 · driver y capacidad** (requiere A-2) | `src/types.ts` (clave D15 + método opcional + `normalizeAuthorizationCapabilities`); `src/testing/contract.ts` (`OPTIONAL_DRIVER_CAPABILITIES` 263-266 y el par de caras); `src/drivers/database_driver.ts` (`withWriteAuthorityPool`, capacidad, carril en las cuatro escrituras y en `findPermission` cuando lo llama `deny`/`removeDeny`); `src/manager.ts` (`driver()` aplica la vista; aviso; `#resolvedRoles`); `tests/contract_harness.spec.ts` y `tests/capabilities.spec.ts` (las cuentas firmadas) | CA-1 (`grant`), CA-16 pasan |
| **C6 · guardias** | `tests/guard_surface.spec.ts` (sitio nuevo `CatalogCache · #authorityFor` en `AUTHORITY_SITES`; propiedad nueva `authority.write-lane` con su juicio de fuente: el carril solo aparece en los métodos permitidos); `tests/fixtures/guard_manifest.ts`; `tests/fixtures/guard_mutants.json` (mutantes nuevos de §13 y los `find` reescritos de §14) | `check:guard-mutants` (`:memory:` y sqlite-file) mata todos |
| **C7 · CHANGELOG y versión** | `CHANGELOG.md` (texto de §15), `package.json` 2.5.3 (como hizo E3a con 2.5.2) | — |

Después de C7: las cuatro suites, `check:guard-mutants`, `check:flag-mutants`, `check:purity`, `build`, la medida de
caudal 2/4/8 (fichero temporal copiado a las notas, como en la fase 2). `cutover-runbook` necesita OpenFGA real: para José.
`README.md` y `CLAUDE.md` no se tocan (D-8, D-10).

Restricciones de forma que la implementación respeta (son asserts de hecho de la guardia):
- `freezeAnchor` (`guard_surface.spec.ts:5619`: las dos primeras líneas de `readFreezeRow`), `'  const client = options.client ?? '`
  (5628) y `requeueAnchor` (5629) quedan **byte a byte**.
- `authorityViolations` (5549-5594) no cambia.

---

## 13. Criterios de aceptación (primera lista)

Ráfaga = N trx abiertas a la vez con `select 1` hecho (conexión tomada), pool `max = N`, cada una con su escritura con
`{ transaction }`, árbol por la trx (D-9, `als`), `freezeTimeoutMs: 1000`, opción `writeAuthorityPool: { max: 2 }`.
«Hoy» = rojo con `src/` de la punta (y con la opción apagada).

| CA | Invariante | Test | Motores | Rojo |
|---|---|---|---|---|
| 1 | Ráfaga `grant`: las N entran, ninguna 5xx; una lectura ajena responde < 1 s tras las N confirmaciones | `write_authority_burst.spec.ts` | PG, MySQL (N = 2, 4, 5) | **Hoy** [M: 0/N a ~1000 ms] |
| 1s | sqlite-file: N conexiones retenidas, las N `grant` en serie entran; ninguna `freeze.read` timeout | ídem | sqlite-file | **Hoy** [L, mismo mecanismo que §1.1] |
| 2 | Ráfaga `relate` | ídem | PG, MySQL; 2s en sqlite-file en serie | **Hoy** [M] |
| 3 | Ráfaga `scopes.attached` encolado | ídem | PG, MySQL; 3s en serie | **Hoy** [M] |
| 4 | Con árbol por `db` la ráfaga sigue roja (`E_AUTHZ_RESOLVER_FAILED`): documenta el deber D-9 | ídem | PG, MySQL | verde-que-afirma-el-rojo; mutante: ninguno (es caracterización) |
| 5 | El freeze manda: trx abierta ANTES del freeze ⇒ 503 `E_AUTHZ_FROZEN` con la opción encendida | ídem | PG, MySQL, sqlite-file | Mutante «la barrera por la trx del llamante» |
| 6 | Renovación: pool general agotado más de `leaseMs` (lease corto, 1 s) ⇒ el freeze no caduca (`lapsed: false`) | ídem | PG, MySQL | **Hoy** (A-4); mutante `reserve.renew-general` |
| 7 | El llamante no decide: `options` con un campo extra (un trx o cualquier cosa) no cambia el cliente de la barrera; `writeAuthorityPool: trx` en config ⇒ 500 | ídem + `define_config` | todos | Mutante `lane.from-options` |
| 8 | Catálogo en vuelo: pool general agotado, `invalidate()`, un `authorize` arranca la carga y espera ⇒ `grant` (`view`), `deny` (`findPermission`) y `revoke` (`freshView`) con trx entran | ídem | PG, MySQL | **Hoy** (60 s); mutante `lane.shared-promise` |
| 8b | B-1: dos cargas a la vez; la lenta (versión menor) no se instala sobre la rápida | `catalog_cache` (caso nuevo) | todos | Mutante `catalog.install-older` |
| 9 | Sin autobloqueo: `max: 1`, `grant`/`revoke`/`deny`/`relate`/`attached` con trx y en frío, plazo 2 s | `write_authority_burst.spec.ts` | PG, MySQL, sqlite-file | Mutante `reserve.transaction` (la carga en una trx de la reserva) |
| 10 | Derivación: (a) PG con `afterCreate` que fija `search_path` a un esquema de trabajo ⇒ la reserva lee la fila del freeze de ese esquema; (b) réplica declarada sin freeze y principal congelada ⇒ 503 (la reserva no lee la réplica) | `write_authority_pool.spec.ts` (armazón `replicas_authority.spec.ts`) | (a) PG; (b) PG, MySQL | Mutantes `reserve.drops-afterCreate`, `reserve.keeps-replicas` |
| 11 | `:memory:`: un caso por forma (`':memory:'`, `''`, `'file::memory:'`, `file:x?mode=memory`, y `url` de libsql si se soporta) ⇒ 500 `E_AUTHZ_CONFIG`; un fichero real ⇒ no | ídem | unitario, todos | **Hoy** (no hay 500); mutante por forma |
| 12 | D-13: relaciones y outbox en conexión X ≠ primaria, opción encendida ⇒ ninguna sentencia de autoridad por X, ninguna reserva de X; la barrera por la reserva de la primaria | ídem | PG, MySQL | Mutante «derivar de la conexión del driver de relaciones» |
| 13 | Dos `Database` (`openScratchDatabase()`), conexión del mismo nombre, otra base ⇒ reservas distintas, cada una lee su base; nombre ocupado por el consumidor ⇒ otro nombre | ídem | PG, MySQL, sqlite-file | Mutante `reserve.fixed-name` |
| 14 | `patch()` del origen ⇒ la siguiente escritura usa una reserva nueva sobre la config nueva y la vieja se cierra; origen liberado ⇒ 500 | ídem | sqlite-file, PG | Mutante «sin comprobación de vigencia» |
| 15 | `beginGlobalTransaction` con catálogo sembrado dentro ⇒ 503 con la letra «migración 2.0 no aplicada» (caracterización) | ídem | PG | — (documental) |
| 16 | D-7: durante la ráfaga y con una carga del carril de reserva en vuelo, `authorize`, `authorizeMany`, `list*`, `hasRole`, `effectivePermissions` y una vista de `forRequest` hacen **0** sentencias por la conexión de reserva (`db:query`) | ídem | PG, MySQL, sqlite-file | Mutante `lane.authorize-on-reserve` |
| 17 | Apagada = hoy: `CALLER_TRX_READS` idéntica; mismas sentencias por conexión para `grant`/`relate`/`attached` que en la punta (foto del evento `query`) | `guard_surface` (sin cambios) + caso nuevo | todos | Mutante «carril de reserva aunque esté apagada» |
| 18 | Capacidad (C5, con A-2): `database` declara `true`; la cara `true` del juez (en una escritura, todo el catálogo fuera de la trx va por la reserva; en lecturas, 0) y la `false` (el manager no aplica la vista aunque el método exista y avisa una vez) | `contract.spec.ts` vía runner | sqlite-file, PG, MySQL; en `:memory:` la cara `true` afirma el 500 al encender | Mutante «el manager ignora la capacidad» |
| 19 | Un driver de terceros sin capacidad con la opción encendida: su barrera por la reserva, un aviso, nada más | `manager.spec` (caso nuevo) | todos | Mutante «sin aviso» (bandera, `check:flag-mutants`) |
| 20 | Plazos: con la reserva saturada (retenida por el test), una escritura sale 503 a `freezeTimeoutMs`, no a 60 s; `acquireTimeoutMs > freezeTimeoutMs` en config ⇒ 500 | ídem | PG, MySQL | Mutante `reserve.no-acquire-timeout` |

---

## 14. §16 · asserts que cambiarían

- **Ninguno** con la opción apagada, salvo lo que firme A-2: `tests/contract_harness.spec.ts` (cuentas literales) y
  `ROLE_KEYS` de `tests/capabilities.spec.ts`. Relaciones intactas.
- **`find` de mutantes que se reescriben** (permitido por M-3 «si el sitio se mueve»; tabla viejo/nuevo en el informe del
  implementador) [E, script sobre `guard_mutants.json`]: `authority.freeze-read-dual`, `authority.freeze-update-dual`
  (acquire) y `authority.catalog-load-dual`. Los otros ocho mutantes `authority.*` no se tocan.
- Si la implementación necesitara tocar `authorityViolations`, `freezeAnchor` o los dos anclajes de 5628-5629, **para y
  pregunta**.

---

## 15. Semver 2.5.3, CHANGELOG (borrador, sin aplicar) y textos pendientes

### 15.1 CHANGELOG (inglés)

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
the write configuration of the primary connection (same host, credentials and `pool.afterCreate`; never the read
replica; `min: 0`). When it is on, the package reads through it exactly two things: every statement of the freeze row
(the barrier before every write, and acquiring, renewing and releasing the freeze), and the catalog version and load
requested by `grant`, `revoke`, `deny` and `removeDeny` of the `database` driver. Each of those reads has a total
deadline that includes waiting for the reserved pool. Nothing else changes lanes: `authorize` and every other read keep
using the general pool, so the reserved pool never queues behind request traffic. The authority is still never read
through your transaction.

A new optional capability, `writeAuthorityPool` (rule D15: optional, normalized to `false`, both faces judged), says a
roles driver reads its write-path catalog through the reserved pool. `database` declares it. `openfga` and drivers that
do not declare it keep their catalog reads on the general pool; only the freeze barrier, which belongs to the manager,
uses the reserved pool, and the manager warns once.

**What it does not do.** It does not read your scope tree: inside your unit of work, read the tree through your own
transaction (otherwise that read still needs the general pool). It does not cover writes made without
`{ transaction }` while you hold a transaction, nor your own fact reads while your transaction is open. It does not move
the outbox relay. It does not make concurrent writes possible on SQLite, which serializes writers (`SQLITE_BUSY`), and
it is refused on in-memory SQLite (500 `E_AUTHZ_CONFIG`). Under Lucid's `beginGlobalTransaction` the reserved pool does
not see uncommitted rows of the global transaction.

**Cost.** Up to `max` more connections per process (`min: 0`: none while idle). Budget:
`processes × (pool.max + writeAuthorityPool.max) < max_connections` minus the reserved slots of your server.

**Off by default.** Without the option nothing changes, statement by statement.
```

### 15.2 README — **pendiente de D-8** (texto propuesto, no se aplica)

Sustituye la frase de `README.md:209` («`{ transaction }` requires a pool of at least 2»):

> `{ transaction }` needs one more connection than the writes you run at once: with N concurrent writes holding their
> transactions, `pool.max > N` (plus one per process running the outbox relay, on PostgreSQL and MySQL). With
> `writeAuthorityPool` on, the authority reads no longer count against your pool: `pool.max ≥ N` is enough, as long as
> your scope tree is read through your transaction and your own reads inside the transaction do not ask the pool for
> more connections. Connections per process: `pool.max + writeAuthorityPool.max`.

Y en «Through the engine's own connection, always: the authority — … `resolveChain` …»: añadir que dentro de una unidad
de trabajo el árbol del consumidor se lee por su trx (D-9, receta de E2).

### 15.3 `CLAUDE.md` — **pendiente de D-10** (texto propuesto, no se aplica)

- Invariante 6 (`CLAUDE.md:84-91`): «el freeze, el catálogo, F-05 y `assertWrite` se leen por la conexión del motor —con
  `writeAuthorityPool`, por la reserva derivada de la primaria—; `resolveChain` lo da el consumidor, y en sus unidades de
  trabajo lo lee por su trx (D-9)».
- Invariante 14 (`CLAUDE.md:173-179`): añadir «con `writeAuthorityPool`, todo el SQL de la fila del freeze va por la
  reserva; la regla pasa de "pool ≥ 2" a "`pool.max > N`, o `≥ N` con la reserva"».
- Higiene `{ transaction }` (`CLAUDE.md:741`): la misma regla N·k.
- Mapa del código: fila de `src/shared/write_authority_pool.ts`.

---

## 16. Plantilla del panel

### Opción que recomiendo y por qué
Costura por parámetro interno explícito, reserva solo para freeze + catálogo de las cuatro escrituras de `database`,
capacidad solo en roles. Es lo mínimo que cubre lo medido (k = 1; en `relate`/`scopes.*` basta la barrera; en `grant`,
barrera + catálogo), mantiene `authorize` fuera por construcción y no cambia nada con la opción apagada.

### El mejor argumento en contra
**«Es más superficie de la que el problema pide: con D-9 la única lectura que bloquea `relate` y `scopes.*` es la
barrera, y el catálogo de `grant` se podría leer ANTES de abrir la trx (o con `everyMs`) sin carril nuevo en
`CatalogCache`, sin capacidad y sin mover asserts.»** Es fuerte: C3 sola (freeze por la reserva) cura dos de las tres
operaciones medidas y no toca el puerto. Lo rebato porque (a) con memo `'always'`, el default, `grant` lee la versión
siempre y en la medida se atasca en `catalog.version` 60 s [M `robo60s`]; (b) «léelo antes» no es algo que el paquete
pueda hacer: la versión se lee dentro de `driver.grant`; (c) `everyMs` es una ventana fail-open que el consumidor tiene que
aceptar a sabiendas (invariante 14) y no puede ser la cura por defecto. Pero si José no firma A-2, **C1-C4 son una
entrega coherente por sí solas** (la barrera nunca espera al pool general), y lo declararía así.

### Condiciones (no se negocian)
1. Ningún camino de lectura recibe el carril de reserva; ningún carril general se suma a una promesa de reserva (CA-16).
2. El carril no viaja por `WriteOptions` ni por nada que rellene el llamante (CA-7).
3. Todo el SQL del freeze por la reserva cuando está encendida, renovación incluida (CA-6).
4. Sin transacciones en la reserva; cada lectura toma y suelta (CA-9).
5. Plazo total en todo el carril de reserva y `acquireTimeoutMs ≤ freezeTimeoutMs` (CA-20).
6. Apagada = hoy, sentencia a sentencia (CA-17).
7. `authorityClient` y `authorityViolations` sin cambios; los tres `find` reescritos, declarados.

### Hechos verificados (`fichero:línea`)
- `authorityClient` usa `connectionName ?? primaryConnectionName` con `mode: 'write'`: `src/shared/authority_client.ts:21-25` [L].
- Freeze: `freezeSql` con `withDeadline` 117-123; read 152-159 (155); acquire 265-266; renew 340-341; release 378-379;
  «No hay opción para leer por otro cliente» 97-101 (`src/freeze.ts`) [L].
- Las funciones del freeze no se exportan desde `index.ts`; `CatalogCache` y `readAuthzCatalogVersion` sí (`index.ts:29-37`) [E grep].
- `package.json` `exports` 43-57 sin `build/src/catalog/*` [E].
- `CatalogCache`: `#loading`/`#checking` 551-552; `view()` 592-604; `freshView()` espera `#loading` en 619; `#reload` 631-638;
  `#load` 686-713 con `authorityClient(db)` en 696; `readAuthzCatalogVersion` 266-284, `options.client ??` en 271 [L].
- Manager: `driver()` aplica `withClock` 500-527; renovación por `setInterval` 729-733 y `#renewHeldFreeze` 744-758 (748
  sin `timeoutMs`); `#assertNotFrozen` 993-1012; `#writeOptions` 2788-2800; `#catalogFor` 2814-2820; `#resolvedRoles`
  3298-3323 (3304); «Sin `AsyncLocalStorage`» 460 (`src/manager.ts`) [L].
- Relaciones: `#assertNotFrozen` 423-429; opción `freezeTimeoutMs` 98-103 (`src/relations/manager.ts`); provider
  `providers/authz_provider.ts:55-64` [L].
- Driver `database`: capacidades 554-582; `catalog` 584-586; `writeCatalog` 594-597; `writer` 737-752; `findPermission`
  797-798; `grant` 882-884; `revoke` 992; `deny` 1047; `removeDeny` 1091 [L].
- Config: `freezeTimeoutMs` 192-204; `AUTHORIZATION_CONFIG_KEYS` 389-406 (`src/define_config.ts`); ningún test afirma la
  lista literal de claves de config [E grep].
- D15 en el runner: `OPTIONAL_DRIVER_CAPABILITIES` `src/testing/contract.ts:263-266`; `BOTH_FACES_REQUIRED` 5129 [L].
- Asserts de A-2: `tests/contract_harness.spec.ts:103-105`; `tests/capabilities.spec.ts:44-59, 213` [E].
- Guardia E3a: `AUTHORITY_SITES` 5510-5521; `authorityViolations` 5549-5594; anclajes 5619, 5628, 5629
  (`tests/guard_surface.spec.ts`); once mutantes `authority.*`, tres con `find` sobre los sitios que E3b cambia [E script].
- Outbox: `lockClientOf` 258-265; `on` 407; lease 534-606, trx en 544, SQLite de proceso 538-542 (`src/scope_outbox.ts`) [L].
- Lucid: `add()` no-op si existe `connection/manager.js:84-91`; `connect` 102-119; `patch` 123-151; `closeAll` 194-196;
  `getWriteConfig` `connection/index.js:137-170`; `Database.connection` conecta solo `database/main.js:71-76` [L].
- knex: el menor entre `acquireConnectionTimeout` y `acquireTimeoutMillis` `knex/lib/client.js:253-265` [E grep].
- `withDeadline` no cancela la promesa original: `src/shared/backend_guard.ts:370-385` [L].
- `max_connections` 100 y `superuser_reserved_connections` 3 (`reserved_connections` 0) en PG 18; 151 en MySQL 8.4.13 [E].

### Qué es seguro, qué es incógnita, qué queda por verificar
- ✅ **Seguro:** k = 1 y el corte N = P [M]; que la costura (P) no deja a `authorize` llegar a la reserva por construcción;
  que `authorityClient` y su guardia componen sin cambios; que la reserva no puede vivir dentro de `authorityClient`;
  que relaciones no necesita capacidad; que con la opción apagada no hay por qué mover ningún assert.
- 🟡 **Matizado:** la re-derivación ante `patch()` (desviación de §7.3, al juez); `max: 2` frente a 4 (decide la medida
  de caudal); la promesa de sqlite-file (solo «la autoridad no espera al pool»).
- ❓ **Incógnitas:**
  - el caudal real con reserva 2/4/8 (no existe la reserva; medida obligatoria);
  - el k del chasis (registro, alta de empresa, invitación): sin medir, decide D-5;
  - si la guardia G-0 (inventario por reflexión de `exports`) clasifica el método nuevo `withWriteAuthorityPool` de
    `DatabaseAuthorizationDriver` como superficie a sondear (no leí entero su recorrido de `exports`);
  - el `idleTimeoutMillis` efectivo de tarn con `min: 0` en este knex;
  - si `libsql` entra en la lista de `:memory:` o se declara no soportado (B-2);
  - cómo se escribe la cara `true` del juez para un harness de terceros que no use Lucid (la cara depende del evento
    `db:query` por nombre de conexión): lo afina el tester.
- **Por verificar antes de implementar:** el recorrido G-0 de `exports` en `guard_surface.spec.ts`; las demás cuentas
  literales de `contract_harness.spec.ts` (el comentario 94-100 lista nueve); que ningún test de `spies.spec.ts` cuente
  sentencias por nombre de conexión con la opción encendida (con la opción apagada no cambia nada).

---

**La recomendación en una frase:** reserva derivada de la primaria, apagada por defecto, elegida por un parámetro
interno que solo pasan las escrituras (freeze entero y catálogo de las cuatro escrituras de `database`), con un carril
de promesas propio en `CatalogCache`, `max: 2` propuesto y capacidad solo en el puerto de roles.

**Siguiente paso concreto:** que José firme A-2 con la lista cerrada de dos ficheros (`contract_harness.spec.ts` y
`ROLE_KEYS` de `capabilities.spec.ts`); sin esa firma el plan entrega C1-C4 y para antes de la capacidad.
