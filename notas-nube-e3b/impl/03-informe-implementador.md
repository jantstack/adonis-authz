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

¹ Primera pasada: 2534 + 1 rojo, P13 (`7.4 · P13 … N=150`, plazo del test); repetida una vez: verde.
² Primera y segunda pasada: 2559 + 1 rojo, P13 por plazo; tercera: verde. Comprobado [E] que P13 solo, en frío, vence
el plazo de 2 s igual en el árbol de C1 (worktree temporal, ya quitado) que en el de C2: depende de la velocidad de la
máquina, no de C2 (el camino de `relate`/`list*` no toca el módulo nuevo). La regla decía «repite una vez»; se repitió
una segunda vez en MySQL. Declarado.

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
