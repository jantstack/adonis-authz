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
