# 08 — Ronda A1 y su reataque

Fecha: 2026-12-07. Encargo: `1b-adonis-authz-ronda-A1` (José decide: A1 se arregla DENTRO de 2.5.2).
Commits: `069a7c0` (ronda) y `e520537` (corrección de bajos, solo tests y README).

## Modelos

| Papel | Modelo |
|---|---|
| Implementador (el mismo de E3a, continuado) y corrección | opus |
| Reataque, solo lectura | opus |
| Coordinación | la sesión de nube |

## Qué se hizo

Detalle en `03-informe-implementador.md`, sección «Ronda A1».

1. **A1 (con firma).** `defineScopedRole`, `updateScopedRole` y `deleteScopedRole` deciden con roles,
   denies y nivel bajo el owner leídos de la conexión de escritura. Separación de `authorize`: un
   parámetro opcional explícito `{ authority?: boolean }` en el puerto (`rolesInChain`, `listDenies`,
   `readSnapshot`, resolutor de descendientes) que solo pasa la delegación; el driver `database` lo
   resuelve con `authorityClient`. `authorize`, `authorizeMany`, `list*`, `effectivePermissions` y
   `authorizedScopes` no lo pasan y siguen en dual.
2. **Sin firma expresa — aplicado sin firma:** «`countRoleAssignments`, existencia de `purgeRole` y
   lecturas de destino de `reconcile --to=database` por la principal» → aplicadas las tres. Ninguna toca
   `authorize` ni amplía el cambio.
3. **BAJO del segundo reataque.** Se afirma `mode === 'write'` en la rama «otro Database», con su mutante
   `'write'→'dual'`.

Rojos vistos antes del arreglo (pg y mysql, mismos mensajes): 8 de 18 casos de réplica fallaban (g1–g5, i,
j, k). Ningún assert existente cambió.

## Puertas

Ejecutadas por el implementador salvo donde se dice.

| Puerta | Partida de la ronda | Tras `069a7c0` |
|---|---|---|
| typecheck | limpio | limpio (repetido por la coordinación) |
| `:memory:` | 2371 / 15 omitidos | 2371 / 24 omitidos |
| sqlite-file | 2395 / 15 omitidos | 2395 / 24 omitidos |
| pg | 2508 + 1 rojo + 5 omitidos | 2517 + 1 rojo + 5 omitidos |
| mysql | 2533 + 1 rojo + 5 omitidos | 2542 + 1 rojo + 5 omitidos |
| mutantes de guardia (`:memory:` / sqlite-file) | 461/461 · 422/422 | 473/473 · 434/434 |
| mutantes de flags | 47/47 (+1 pendiente previo) | 47/47 (+1 pendiente previo) |
| purity / build | verde | verde |

- El rojo es el preexistente `7.4 · P13 … N=150` (`Test timeout`); no se arregla.
- En mysql la primera pasada sacó además F-05, R-17, B3 y R-15; repetida una vez, solo P13. Que sean
  arrastre del timeout es una suposición no probada.

Tras la corrección de bajos (`e520537`, sin tocar `src/`): typecheck limpio; `guard_surface` 299/299 en
`:memory:` y sqlite-file (implementador) y en pg y mysql (ejecutado por la coordinación);
`check:guard-mutants` 475/475 en `:memory:` y, según el implementador, 475/475 en sqlite-file (antes ese
modo informaba 434/473; la diferencia de denominador no está explicada); `replicas_authority` 18/18 en
pg y mysql; `npm test` 2371 / 24 omitidos. Las suites completas de sqlite-file, pg y mysql NO se
repitieron tras esta corrección.

## Reataque (opus, solo lectura, sobre `6410406..069a7c0`)

**Recuento: CRÍTICO 0 · ALTO 0 · MEDIO 0 · BAJO 3.** A1 cerrado; BAJO cerrado.

- **B1** — nada fijaba que `authorizedScopes` y `authorizeMany` siguen en dual. **Corregido** en `e520537`:
  `PIN_DUAL` ampliado, caso (p) ampliado, 2 mutantes nuevos.
- **B2** — la rama `authority` de `listDenies` está muerta para los drivers del paquete y no tiene
  diente; tampoco hay caso de contrato que diga qué debe hacer un driver de terceros con el parámetro.
  **No corregido**: pide un caso nuevo en `src/testing/*` (amplía el alcance). Anotado.
- **B3** — frase vieja del README sobre `sqlDescendantsOf`; Limits no nombraba `resolveChain`.
  **Corregido** en `e520537`.

Comprobado por el auditor: `replicas_authority` 18/18 en pg y mysql; sonda propia (deny solo en la
principal ⇒ `E_AUTHZ_PERMISSION_NOT_DELEGABLE`); `authorize`/`authorizeMany`/`listRoles`/
`effectivePermissions` siguen en réplica tras una delegación; sin coste extra sin réplicas; sin segunda
conexión con pool 1; `openfga` y el doble en memoria sin tocar; los 473 `find` casan una vez.
No revisado: `authorizedScopes` de punta a punta con réplica, replicación real, sqlite-file.

**¿Resuelve lo que José pretendía?** Sí, dentro de lo que el paquete controla. Fuera y declarado: el
árbol del consumidor (`resolveChain`, `descendantsOf` propio) y los drivers de terceros que ignoren
`authority`.

No hubo segundo reataque: la corrección no tocó `src/`.

## `CLAUDE.md` (no editado; necesita la firma de José)

- Las firmas del puerto no mencionan el parámetro opcional `authority`.
- La línea 44 (policy vía `readSnapshot`) no dice de qué conexión lee.
- El invariante 14 sigue inexacto con réplicas (ya anotado en E3a).
