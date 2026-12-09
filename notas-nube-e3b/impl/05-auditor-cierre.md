# impl/05 · Auditor de seguridad del cierre de E3b (`writeAuthorityPool`, C1–C6)

- **Papel:** auditor de seguridad adversarial, solo lectura. **Modelo:** opus (Claude Opus 5.5, `claude-opus-5-5`).
- **Punta atacada:** rama `nube/e3b-impl`, código `6c46597..7f70e47` (sin `notas-nube-e3b`). Lucid y knex los de `node_modules`.
- **Leído:** `10-firmas`, `impl/02`, `04-auditor` (diseño), `impl/03`, `impl/04`, el diff entero de `src/`, `providers/`,
  `src/testing/contract.ts`, los asserts tocados y los finds de mutantes reescritos; `ConnectionManager.patch/add/close`
  de Lucid, `getWriteConfig`, el `Client` de knex (clonado de `connection`), `tarn.destroy`.
- **No ejecutado:** ninguna suite, ninguna base, ningún contenedor (había una suite corriendo; el encargo lo prohíbe).
- **Marcas:** **[E]** verificado leyendo el código exacto (fichero:línea); **[L]** inferido o leído en notas, sin ejecutar.
- El informe no incluye recetas de explotación: va a un repo público.

## Veredicto en una línea

**Seguro con reservas.** No encuentro fallo abierto, ni escalada, ni lecturas de `authorize`/`list*` por la reserva. Los
hallazgos del diseño están cerrados en el código (identidad por referencia, cero caídas al pool general, instalación
monótona, O-6 en el carril, plazos). Queda un hueco: la identidad por referencia no ve una config de origen **mutada en
el sitio**.

## Recuento

| Gravedad | Nº |
|---|---|
| CRÍTICO | 0 |
| ALTO | 0 |
| MEDIO | 1 |
| BAJO | 4 |

GRAVE en el sentido del dueño: **ninguno tal cual**. El MEDIO-1 lo sería (otra base para la barrera y el catálogo)
**solo** si el consumidor muta en el sitio la config de su conexión primaria, cosa que no es la vía documentada de Lucid.

## Hallazgos

### MEDIO-1 · La identidad de la reserva no ve una config de origen mutada en el sitio
- **Dónde:** `src/shared/write_authority_pool.ts:139` (compara `entry.node` y `entry.config` por referencia) y `:77-89`
  (copia superficial: `connection` es la MISMA referencia que el origen; el `pool` se copia, así que `afterCreate` queda
  fijado al derivar). [E]
- **Por qué pasa:** `ConnectionManager.patch(nombre, config)` asigna `node.config = config` y admite que sea el mismo
  objeto (`@adonisjs/lucid/build/src/connection/manager.js:122-151`) [E]. El `Client` de knex clona `connection` al crear
  el pool (`knex/lib/client.js:91`, `cloneDeepWith`) [E].
- **Efecto:** precondición: opción encendida, reserva ya conectada; el consumidor cambia en el sitio campos de la config
  de la primaria (base, esquema por `afterCreate`) y reconecta la primaria con el mismo objeto. La primaria pasa a la base
  B; la reserva sigue en A, porque la referencia no cambió y no se re-deriva. [L] Consecuencias:
  - La barrera, el lease del freeze y la carga del catálogo de las escrituras se leen de A.
  - La foto de A se instala en el memo único, que también usa `authorize`. Con `'always'`, `authorize` solo la sirve si
    la versión de B coincide con la de A.
  - Es el escenario A1 del auditor del diseño, que reaparece por otra puerta.
  - Antes de E3b no podía pasar, porque la autoridad usaba la misma conexión que la escritura.
  Con `patch()` y un objeto nuevo, o con `release` + `add`, sí se detecta (CA-10(a, b, d)).
- **¿GRAVE?** Sí, si ocurre: cruce de bases y freeze no respetado. Pero el precondicionante es inusual. Ningún test cubre
  la mutación en el sitio (lista de casos de `tests/write_authority_pool.spec.ts` [E]).
- **Steelman del defensor:** «Lucid documenta `patch` con una config nueva, y mutar en el sitio deja también a la primaria
  incoherente hasta reconectar». Me convence a medias: la primaria sí acaba en B y la reserva no, y eso es justo lo que la
  identidad tenía que impedir.
- **Mitigación mínima:** capturar también las referencias de `config.connection` y `config.pool?.afterCreate` y hacer
  copia profunda de los datos serializables al derivar, comparándolos en cada uso. O documentar en el CHANGELOG que la
  config del origen no se muta en el sitio.

### BAJO-1 · «Apagada = hoy» no es exacto: la instalación monótona actúa también sin carril
- **Dónde:** `src/catalog/catalog_cache.ts:808-813`. La condición no mira si hay carril. [E]
- **Efecto:** con la opción APAGADA, si la versión de la fila del catálogo **retrocede** sin invalidación local, la foto
  nueva no se instala. Casos: restaurar un backup con los procesos vivos, o un rollback de `beginGlobalTransaction` en
  los tests del consumidor tras un sync hecho en otro proceso. Desde entonces, cada pregunta recarga el catálogo entero
  (versión + 3 tablas) hasta que la versión supera la instalada. [L]
- **Lo que no cambia:** las decisiones. Cada llamante recibe la foto recién cargada. No hay fallo abierto. [E]
- **Lo que se desdice:** el CHANGELOG («nothing changes, statement by statement») y `impl/03` («solo actúa con dos
  cargas a la vez»).
- **Steelman del defensor:** «una versión que retrocede es un estado anómalo». Me convence en gravedad, no en la promesa:
  la promesa escrita es literal.
- **Mitigación mínima:** aplicar la regla solo con carril. O instalar si `dbVersion` es menor y la foto instalada la leyó
  el mismo carril.

### BAJO-2 · El recorte del `acquireTimeoutMs` por defecto crea una SEGUNDA reserva
- **Dónde:** `src/catalog/catalog_cache.ts:687-697` crea otro `WriteAuthorityPool` con otra espera, es decir otra clave.
  `src/shared/write_authority_pool.ts:147-161` deriva entonces otra reserva y avisa de «dos tamaños». [E]
- **Cuándo:** el `timeoutMs` del catálogo del driver es menor o igual que la espera por defecto (4000 ms con los
  defectos).
- **Efecto:** hasta `pool.max + 2 × max` conexiones por proceso, frente al «up to `max`» del CHANGELOG. El aviso pide
  «usar la misma opción en todos los managers», algo que el consumidor no puede corregir así. Afecta a la disponibilidad
  y a `max_connections`, no a la seguridad.
- **Mitigación mínima:** una sola reserva por origen y tamaño, con la espera más corta aplicada por sentencia; o decirlo
  en el CHANGELOG y en el aviso.

### BAJO-3 · Con `openfga`, un `acquireTimeoutMs` explícito inválido para el catálogo se traga en silencio
- **Dónde:** `src/manager.ts:3320-3344`. `#resolvedRoles` llama a `cache[WRITE_VIEW]` y su `#laneFor` lanza 500, pero el
  `catch` lo hace «best-effort». [E]
- **Efecto:** con un driver sin la capacidad, ese 500 de config nunca sale. El evento de `onWrite` pierde `roles` sin
  aviso. La escritura y la barrera no cambian. No es un camino abierto.
- **Mitigación mínima:** validar ese techo al resolver el driver también sin la capacidad.

### BAJO-4 · `removeDeny` por el carril no tiene diente de comportamiento propio
- **Dónde:** `src/drivers/database_driver.ts:1136`. CA-8 por el driver cubre `grant`, `deny` y `revoke` (`impl/03`, C5)
  [L]. La regla de fuente permite `writeLane` en `removeDeny`, pero no lo exige.
- **Efecto:** si se quita el carril de `removeDeny`, solo vuelve el atasco (503), nunca una escritura indebida. Es
  higiene.

## Respuestas a los ocho puntos del encargo

1. **Otra base u otra identidad.** [E] La config se deriva con `getWriteConfig()` reproducido (sin `replicas`; mismas
   credenciales y `afterCreate`) y la identidad se comprueba por referencia en CADA uso.
   - `patch()` con objeto nuevo, `release` + `add` y cambio de `primaryConnectionName` re-derivan y cierran la reserva
     vieja.
   - Un nombre ocupado por otra conexión se salta (`do … while (manager.has)`).
   - Origen o reserva soltados dan 500.
   - La escritura con `{ transaction }` siempre es de la primaria (`database_driver.ts:793`), así que la reserva y la
     escritura comparten origen.
   - El único hueco es MEDIO-1.
2. **Fallo abierto.** No hay ninguno. [E]
   - `writeLaneConnection` no tiene `catch` ni rama de vuelta al pool general.
   - Su 500 sale de `guardSql` intacto porque `isAuthzError` lo relanza (`backend_guard.ts:362`).
   - Una reserva agotada o un plazo vencido dan 503 por `withDeadline`, tanto en el freeze (`freeze.ts:117-123`) como en
     el carril del catálogo (`#laneDeadline`).
   - Ninguna ruta va a la réplica: modo `'write'` y sin `replicas`.
   - **`:memory:`** da 500 al resolver el manager desde el provider (`deriveWriteAuthorityOnResolve`). Construido a mano,
     da 500 en la primera escritura, dentro de la barrera y antes de cualquier SQL. Lo decide una lista blanca:
     `connection` objeto con `filename`/`url` real; una función, una cadena, vacío, `:memory:` o `mode=memory` se
     rechazan. [E]
3. **Carreras.** [E]
   - **Instalación:** una carga más vieja de la misma generación no pisa una más nueva ni mueve la ventana
     (`catalog_cache.ts:811`). Si la generación cambió, la vieja se instala pero ya no está fresca, así que no se sirve.
   - **O-6:** `[WRITE_FRESH_VIEW]` espera solo la carga de SU carril y vuelve a leer la versión por la reserva. Nunca se
     suma a la carga general.
   - **`authorize`:** nunca se suma a una promesa del carril (`#loading`/`#checking` frente a `#writeLoading`/
     `#writeChecking`).
   - **Lease:** la renovación fallida se publica como `lapsed`, que es cerrado. La competencia con la barrera de
     relaciones del propio titular (B6 del diseño) sigue igual y se ve.
   - **Cierre con operaciones en vuelo:** `tarn.destroy` rechaza las adquisiciones pendientes (503) y espera a las que
     están en uso.
   - **Una carga en vuelo de la reserva vieja tras un `patch`:** puede instalar la foto de la base anterior. Es la misma
     ventana que ya tenía el pool general con su conexión huérfana; no es nueva. [L]
4. **`authorize`/`list*` por la reserva.** Nunca. [E]
   - Las lecturas del driver llaman a `findPermission(slug)` sin carril.
   - `writeLane` solo aparece en `grant`, `revoke` (`writeCatalog`), `deny` y `removeDeny`.
   - En el manager, por el carril solo van el freeze (incluido `freezeStatus`) y `#resolvedRoles`, que es del hook de
     escritura.
   - **Apagada:** igual que antes salvo BAJO-1 y la clave firmada de `capabilities()`.
5. **Pérdida de datos o escalada.** No la encuentro. [E] La barrera lee la misma fila, por autocommit, antes de la
   primera sentencia por la trx. Un `trx` de la reserva como `{ transaction }` se rechaza porque su nombre no es el de la
   primaria. Lo único que antes se rechazaba y ahora entra es la escritura que antes moría por pool agotado (503): ese es
   el objetivo. Ningún freeze deja de respetarse, salvo con MEDIO-1.
6. **Agotamiento.** Nadie retiene la reserva. [E]
   - No hay transacciones en el carril (reglas de fuente).
   - Cada sentencia adquiere y suelta su conexión.
   - Los hooks no corren con una conexión de la reserva tomada.
   - Un `acquireTimeoutMs` explícito tiene que ser menor que `min(freezeTimeoutMs, 5000)` (al configurar) y menor que el
     `timeoutMs` del driver y del memo (al resolver). El de por defecto es el 80 %, recortado en el memo.
   - Con eso, la cola de adquisiciones zombi (M6 del diseño) vacía antes del plazo.
   - Lo que queda: con `r = 2` TODAS las escrituras, también las que no llevan `{ transaction }`, pasan su barrera por 2
     conexiones. Es un cuello de botella de caudal que la medida (N = 20, 0 errores 5xx) no muestra como problema. [L]
7. **Desviaciones declaradas.** Ninguna debilita una guardia del paquete.
   - **Cara `true` del runner con la cadena resuelta antes:** juzga solo la autoridad. El árbol es del consumidor (D-9).
     Un driver que leyera SU catálogo por el pool general sigue cayendo, y se comprobó por mutación. [E]+[L]
   - **`reserve.private-knex`:** un knex privado real tampoco lo cerraría Lucid y moriría en el mismo CA-19(b). Además,
     la regla de fuente obliga a pasar siempre por `authorityClient(db, writeLaneConnection(`. [E]
   - **O-6 en frío:** el carril hace su propia carga (3 + 3 lecturas). Es más conservador, no menos. [E]
   - **CA-4 afinado:** es un test nuevo, no una guardia existente.
8. **Lo prohibido.** No se tocó nada prohibido. [E]
   - README, `CLAUDE.md` y los ficheros de OpenFGA están fuera del diff.
   - `tests/openfga_facts.spec.ts` solo gana `writeAuthorityPool: true` en el literal que empieza en 3346 (la clave queda
     en la 3364).
   - Asserts cambiados: exactamente los de la lista A-2. Son las diez cuentas de `contract_harness` (+1 cada una),
     `ROLE_KEYS`, `CAPABILITIES_TODAY` y la fila `withWriteAuthorityPool` de `DB_NOT_FACT_READS`.
   - Fuera de A-2 se reescribieron tres `find` de mutantes existentes (`authority.freeze-read-dual`,
     `authority.freeze-update-dual`, `authority.catalog-load-dual`). No son asserts, conservan el mismo `replace` y
     `expectRed`, y los declaró el coordinador (`impl/02` ALTO-2).
   - Nombres: no hay nombres de clientes ni de terceros en el código, las notas de E3b ni los commits (búsqueda sobre el
     diff y los mensajes). Los logs de `impl/` solo llevan rutas temporales de `/tmp`.

## Lo que intenté y NO se rompió

Todo esto está verificado leyendo el código [E]:
- Caer al pool general o a la trx del llamante.
- Leer de la réplica.
- Una reserva de `:memory:` que lea otra base vacía.
- Un 503 reintentable por un fallo de config.
- Que `authorize` espere una carga de la reserva.
- Una foto más vieja instalada encima de una más nueva.
- Que la ventana `everyMs` se reinicie por una carga vieja.
- Un `trx` de la reserva colado como `{ transaction }`.
- Un `lane` colado por las opciones de una escritura (es un `#campo` del manager).
- Una señal que sea un cliente (`withWriteAuthorityPool` exige `instanceof WriteAuthorityPool`; la opción exige un
  objeto plano con dos claves).
- La contraseña en el nombre (ya no hay hash: origen + contador).

## ¿Esto resuelve lo que el acta pretendía?

**Sí, con condiciones.**
- **Lo que resuelve:** con la opción encendida, N escrituras `{ transaction }` con un pool de N ya no se esperan entre
  sí. La barrera y el catálogo van por la reserva y siguen fuera de la trx del llamante (la regla del dueño se cumple).
  El implementador lo midió: 0 errores 5xx con N = pool.max.
- **Las condiciones:**
  - La opción es opt-in.
  - El consumidor tiene que leer su árbol por su trx (D-9). Si no, sigue colgando por SU lectura.
  - Con `openfga`, el catálogo de sus escrituras sigue en el pool general (con aviso).
  - El relevo no cambia.
  - El residuo de identidad de MEDIO-1.

## Lo que NO pude comprobar

- Ninguna ejecución. No corrí suites, mutantes, PG/MySQL ni la medida de caudal. Las cifras son de `impl/03`.
- Las suites de PG y MySQL sobre `7f70e47` (C6) no se corrieron; el implementador lo dice PROVISIONAL. El código es
  igual al de C5.
- El MEDIO-1 de punta a punta: está razonado sobre Lucid y knex, no reproducido.
- El cuerpo de cada test nuevo, línea a línea. Leí títulos y una muestra; me fío de los rojos declarados en `impl/03`.
- Poolers (PgBouncer en modo transacción) y `max_connections` reales.
- El chasis consumidor (D-5 / E4): fuera de alcance.
