# impl/06 · Tester de contrato, cierre de E3b (`writeAuthorityPool`)

- Papel: tester de contrato del panel de cierre. **Modelo: opus** (Claude Opus 5.5, `claude-opus-5-5`).
- Copia propia `/home/user/adonis-authz-panel`, HEAD suelto en `eea0ab9` (C6 + notas). Diff juzgado: `6c46597..7f70e47`.
- Bases propias: `authz_panel` en PG y en MySQL (el arnés crea y borra una base única por ejecución).
- Marcas: **[E]** ejecutado aquí; **[L]** leído.
- Incidencia: el contenedor se reinició en mitad del trabajo y las bases estuvieron caídas unos minutos. Se perdió una
  ejecución de MySQL (punto 8). Se relanzó y no cuenta como rojo.

## Resumen

| Gravedad | N | ¿GRAVE (dueño)? |
|---|---|---|
| CRÍTICO | 0 | — |
| ALTO | 1 | **Sí: fallo abierto de la barrera del freeze** (H-1) |
| MEDIO | 1 | no |
| BAJO | 4 | no |

Puertas rojas: ninguna de las que se lanzaron. Las cuatro specs de E3b salen verdes 6/6 (3 PG + 3 MySQL), y también
en sqlite-file y `:memory:`. `guard_surface` en `:memory:` sale 300/300 y `typecheck` limpio [E].

## Hallazgos

**H-1 · ALTO · GRAVE (fallo abierto) · [E] en PG.** La identidad de la reserva no ve que el config se mute en el sitio
(punto 9 del coordinador; el auditor lo planteó [L]).
- Qué pasa: el consumidor muta en el sitio el objeto de config de la conexión primaria (otra base) y llama a `patch()`
  con el MISMO objeto.
- Lucid desconecta la primaria y la vuelve a conectar contra la base nueva. Conserva el nodo y el objeto, así que la
  comparación por referencia (`entry.node` / `entry.config`) no ve ningún cambio. No hay re-derivación ni 500.
- La reserva, ya conectada, sigue leyendo la base anterior.
- Efecto medido, con la base nueva congelada:
  - con la opción encendida, `relate` ENTRA en la base congelada;
  - `freezeStatus()` devuelve `null`;
  - la barrera sale por la reserva, que apunta a la base vieja;
  - `grant` falla con 503 `E_AUTHZ_BACKEND_UNAVAILABLE`: su catálogo también se lee de la base vieja.
- Con la opción apagada, el mismo montaje da `E_AUTHZ_FROZEN` en las dos escrituras y `freezeStatus` congelado.
- Es una regresión que solo aparece con la opción encendida. Ningún CA la cubre: CA-10 prueba `patch` con un objeto
  nuevo, `release` + `add` y el cambio de `primaryConnectionName`.
- Alcance: hace falta que el consumidor reutilice el objeto mutado. Lucid lo admite y no avisa.
- [L] Agrava el caso que `deriveWriteAuthorityConfig` no copie `connection` cuando no hay `replicas.write`: la reserva
  comparte el objeto `connection` del origen.
- El test temporal se borró.

**H-2 · MEDIO · no grave · [E]+[L].** El recorte del `acquireTimeoutMs` por defecto en el catálogo crea una SEGUNDA
reserva.
- Cuándo: el driver o el memo tienen un `timeoutMs` ≤ el defecto de la espera (4000 con los plazos por defecto; por
  ejemplo, `timeoutMs` del driver 3000).
- Qué hace: `CatalogCache.#laneFor` construye otro `WriteAuthorityPool` con otro `acquireTimeoutMs`, que es otra clave
  (`max:acquire`). `writeLaneConnection` registra entonces una segunda reserva del mismo origen.
- Consecuencias:
  - conexiones por proceso `pool.max + 2·max`, no las `pool.max + max` que firma D-4;
  - la barrera y el catálogo de la misma escritura salen por reservas distintas;
  - un aviso engañoso para el consumidor: «dos tamaños de reserva … Usa la misma opción en todos los managers». Lo
    imprime la propia suite (`2:2400 y 2:4000`, `2:800 y 2:4000`) [E], pero ningún test lo afirma ni cuenta
    conexiones.

**H-3 · BAJO · [E].** CA-15(b), la rama «apagada», depende del orden de los tests en sqlite-file, PG y MySQL.
- El mutante «derivar al resolver aunque esté apagada» sigue VERDE con la spec entera en sqlite-file.
- Corrido solo, el mismo caso sale ROJO: «apagada: ni una conexión nueva al resolver».
- Causa: casos anteriores ya registraron la reserva con la misma clave, y el registro (por `ConnectionManager`) la
  reutiliza.
- Solo muere de verdad en la pata `:memory:` (y en la guardia de fuente, según el implementador).

**H-4 · BAJO · [L].** La cara `true` del runner (`src/testing/contract.ts`) solo observa `grant`. Con
`transactionalWrites !== true`, su assert («ninguna sentencia de catálogo por la primaria») es vacuo si el memo está
caliente y no lee nada. Un driver de terceros que mande por la reserva `grant` pero no `deny`/`revoke` pasaría la cara.
Hoy no hay terceros que puedan declarar la capacidad (los Symbols no se exportan).

**H-5 · BAJO · [L].** CA-16(a) no cubre la delegación (desviación declarada). Los dos mutantes de CA-5
(`barrier-through-trx`, `trx-on-lane`) solo mueren en la regla de fuente: el caso de comportamiento, tal cual, nunca se
vio rojo (en PG, READ COMMITTED lo deja verde aunque la barrera vaya por la trx).

**H-6 · BAJO · [E].** P13 no reproduce el rojo que declara el implementador. Ver el punto 7.

## 1 · Cobertura de los CA y de las condiciones del juez

Ficheros: `B` = `tests/write_authority_burst.spec.ts`, `P` = `…_pool.spec.ts`, `C` = `…_catalog.spec.ts`,
`O` = `…_off.spec.ts`, `GS` = `tests/guard_surface.spec.ts`. Veredicto: ✅ cubierto, 🟡 a medias, ❌ sin cubrir.

| CA (cond. juez) | Test | Veredicto | Marca |
|---|---|---|---|
| CA-1 (12) | B:176, B:179, B:182 | ✅ (muere con `barrier-general` en PG y sqlite-file) | E |
| CA-2 (12) | B:187, B:190 | ✅ (`relations-barrier-general`) | E |
| CA-3 (12) | B:195, B:198 | ✅ | E |
| CA-4 (12) | B:203 | ✅ caracterización | E |
| CA-5 (6) | B:224 | 🟡 rojo solo por fuente (H-5) | L |
| CA-6 (5) | B:279 | ✅ (rojo con `barrier-general`) | E |
| CA-7 (3) | P:468, P:490 | ✅ (a) por comportamiento; (b, c) estáticos | L |
| CA-8 (7) | C:142-156, C:262-272 | ✅ | E (verde) |
| CA-9 (7) | C:158, C:199, C:228; `catalog_cache.spec` intacto | ✅ (`install-older` rojo por el motivo) | E |
| CA-10 (1) | P:286-360, P:506-609 | 🟡: `patch` con un objeto nuevo y `release` + `add`, sí; la mutación en el sitio, no (H-1); la variante MySQL de (a), no intentada | E |
| CA-11 (2) | P:362, P:611, P:633 | ✅ (`fallback-general`: 3 rojos, 503/`E_UNMANAGED`) | E |
| CA-12 (16) | P:654 | ✅ (tipo 3 del implementador) | L |
| CA-13 (13) | P:167-205, P:693, P:711 | ✅ (`no-acquire-timeout` rojo) | E |
| CA-14 (9) | B:648, B:653 | ✅ | E |
| CA-15 (11) | P:232, P:376 | 🟡: (a) ✅ (`memory-blacklist` rojo); (b) apagada, dependiente del orden (H-3) | E |
| CA-16 (4) | B:381, B:430 | 🟡: sin la delegación; `authorize-through-reserve` rojo en (a) y (b) | E |
| CA-17 (10) | O:293 + fixtures | ✅ (punto 6; `on-by-default` rojo) | E |
| CA-18 (8) | P:74-115, P:266, P:774 | ✅ (`acquire-le-min` rojo); sin assert sobre la reserva doble (H-2) | E |
| CA-19 (13) | P:733, P:745 | ✅ | L (verde E) |
| CA-20 (8) | B:325, B:453, B:472 | ✅ (`no-acquire-timeout` rojo en (a)) | E |
| CA-21 (14) | runner `contract.ts` (caras), C:276 | ✅ con H-4 (cara `true` roja con `grant` por el catálogo general en sqlite-file, PG y MySQL) | E |
| CA-22 (14) | B:501, B:536 | ✅ | L (verde E) |
| CA-23 | P:815, P:830 | ✅ PG/MySQL; F saltado con motivo | L (verde E) |
| CA-24 (15) | GS:6916-7050, manifiesto, mutantes | ✅ (GS 300/300; no relancé `check:guard-mutants`) | E/L |

## 2 · ¿Muerden? Mutaciones a mano [E]

Script en el scratchpad: aplica, corre y restaura SIEMPRE. `git status` queda limpio tras cada mutante. Specs de E3b
salvo que se diga otra cosa.

| Guardia / mutante | Motor | Resultado |
|---|---|---|
| Sin caída al pool general (`fallback-general`) | F | ROJO 3: 503 o `E_UNMANAGED_DB_CONNECTION` en vez de 500 |
| Barrera de roles fuera de la reserva (`barrier-general`) | F, PG | ROJO 11 (F) y 8 (PG): `E_AUTHZ_BACKEND_TIMEOUT` a ~1000 ms y barrera por `primary` |
| Barrera de relaciones fuera (`relations-barrier-general`) | F | ROJO 5 |
| Instalación monótona (`install-older`) | F | ROJO 1: «la carga lenta instaló v1 encima de v2» |
| `:memory:` → 500 (`memory-blacklist`) | F | ROJO 1: `:MEMORY:` |
| `acquireTimeoutMs` estrictamente menor (`>=` → `>`) | F | ROJO 2 |
| Identidad tras `patch()` (solo el nodo, o sin revalidar) | F | ROJO 2 y 3 |
| `authorize` nunca por la reserva (`#reload` general se suma a `#writeLoading`) | F | ROJO 2: CA-16(a) y (b) |
| Apagada = hoy (`on-by-default`) | F, M | ROJO 2 / 2 |
| Derivar al resolver estando apagada | F | **VERDE** (H-3); M: rojo; F con el caso solo: rojo |
| Sin `acquireTimeoutMillis` | F | ROJO 5 |
| Cara `true` del runner: `grant` por el catálogo general | F, PG, MySQL | ROJO 4 / 5 / 5: «colgada»; sin el mutante, 4 / 5 verdes |

## 3 · Regla de la guardia única [L+E]

No encontré ningún caso nuevo que pase por la razón equivocada al disparar dos defensas.
- CA-14 y CA-1(b) son conjunciones (barrera + catálogo + `#resolvedRoles`): cada pieza que se rompe sola los pone en
  rojo, que es lo que deben hacer.
- CA-4 y CA-11 afirman el CÓDIGO exacto, no «falla».
- Las excepciones están en H-3 (estado compartido entre casos) y H-5 (CA-5 en PG).

## 4 · Contrato de drivers [E+L]

- La capacidad está solo en `database`, que vale `true` salvo con un `catalog` inyectado sin `[WRITE_VIEW]`.
- `withWriteAuthorityPool` es opcional, va por prototipo y valida el carril.
- Las dos caras se registran una vez por nivel.
- La desviación (resolver la cadena antes de agotar el pool) no tapa la autoridad: un driver cuyo `grant` lee por el
  pool general sale rojo en la cara `true` (tabla del punto 2).
- Límite: lo que dice H-4.

## 5 · A-2 [E]

`git diff 6c46597..7f70e47` sobre los tests existentes: cambian exactamente los asserts de la lista firmada.
- `contract_harness`: diez cuentas, +1 cada una.
- `ROLE_KEYS`.
- El literal de `openfga_facts`.
- `CAPABILITIES_TODAY`.
- La fila `withWriteAuthorityPool` de `DB_NOT_FACT_READS`.

En `guard_mutants.json` solo se reescriben tres `find` (`freeze-read-dual`, `freeze-update-dual`,
`catalog-load-dual`), con su id y `properties: ['authority.write-connection']` intactos. El manifiesto solo AÑADE (la
propiedad nueva); la lista de mutantes de `authority.write-connection` no cambia. `CALLER_TRX_READS` no cambia.

## 6 · «Apagada = hoy» [E]

- Las fotos y su spec no se han tocado desde C1 (`0a1b0ab`).
- Con `src/` y `providers/` devueltos a `6c46597` (= 2.5.2) en mi copia, `write_authority_off.spec.ts` sale VERDE en
  `:memory:`, sqlite-file, PG y MySQL. Las fotos fijan el SQL de antes del cambio; no se regeneraron después.
- Después se restauró `src/` y `providers/` a HEAD.
- Además, el mutante `on-by-default` la pone roja.

## 7 · P13 [E]

- Corrí P13 solo, en una máquina recién arrancada, dos veces por motor en PG y en MySQL, con el árbol de `6c46597` y
  con el de HEAD. Sale VERDE las 8 veces, en 1-2 s, contra un plazo por defecto de 2 s, con tiempos iguales en los dos
  árboles.
- No pude reproducir el rojo, ni con el cambio ni sin él.
- Lo que sí se ve: el caso va al límite del plazo de 2 s en los dos árboles. Es coherente con lo que dice el
  implementador: depende de la carga de la máquina, no de E3b.
- No lancé las suites enteras de relaciones bajo carga.

## 8 · Flakiness [E]

Las cuatro specs de E3b, 3 veces en PG y 3 en MySQL: 6/6 VERDE (PG 60 / 3 omitidos; MySQL 58 / 5).
- Una ejecución de MySQL murió por el reinicio del contenedor. Se relanzó: verde.
- Sin rojos intermitentes.
- También en verde: sqlite-file (52 / 11) y `:memory:` (20 / 43).

## 9 · El config mutado en el sitio y `patch()`

Ver H-1: ocurre de verdad [E].
- ¿Lucid reconecta la primaria con el mismo objeto mutado? Sí.
- ¿La reserva sigue en la base vieja? Sí.
- ¿Se detecta con 500? No.

## No lanzado

- Las suites enteras (ninguna de las cuatro).
- `check:guard-mutants`, `check:flag-mutants` y `build`.
- Los mutantes de tipo 3 `from-relations-connection` y `private-knex` (ya tienen logs del implementador).
- CA-20(c) con `no-deadline`.
- La variante MySQL de H-1 (solo PG).

## Estado al terminar

- `git status` de `/home/user/adonis-authz-panel`: `HEAD detached at eea0ab9`, «nothing to commit, working tree
  clean». El test temporal está borrado y `src/` y `providers/` restaurados.
- `ps`: ningún proceso mío. El único `bin/test.ts` vivo (PID 3519) tiene su cwd en `/home/user/adonis-authz`: es la
  otra suite.
