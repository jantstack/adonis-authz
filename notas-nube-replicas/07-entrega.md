# Entrega de E3a · adonis-authz 2.5.2 (sin publicar)

- **Rama:** `nube/replicas`, desde `lote-rc` en `7823eeb`. Código en `9276c3e` (cinco commits). Sin tag, sin
  `npm publish`, sin merge ni PR.
- **Modelos:** revisor opus · implementador opus · auditor opus · dos reataques opus · coordinador: sesión principal.

## Qué cambia para quien usa el paquete
- Con réplicas de lectura, el motor lee siempre de la conexión de escritura: el freeze, la versión y la carga del
  catálogo, el «¿ya existe?» de `grant`/`deny` sin transacción y la outbox de scopes.
- Sin réplicas no cambia nada. No hay opción nueva ni cambio de API.
- Con réplicas, cada `authorize` hace su comprobación de versión contra la principal (ocupa el pool de escritura).

## Puertas (ejecutadas; partida por el coordinador, final por el implementador)

| Puerta | Partida | Final |
|---|---|---|
| typecheck | limpio | limpio |
| `:memory:` | 2369 pasan, 7 omitidos | 2371 pasan, 15 omitidos |
| sqlite-file | 2393 pasan, 7 omitidos | 2395 pasan, 15 omitidos |
| pg | 2498 pasan, 1 falla, 5 omitidos | 2508 pasan, 1 falla, 5 omitidos |
| mysql | 2523 pasan, 1 falla, 5 omitidos | 2533 pasan, 1 falla, 5 omitidos |
| `check:guard-mutants` `:memory:` | no medido | 461/461 muertos |
| `check:guard-mutants` sqlite-file | no medido | 422/422 muertos |
| `check:flag-mutants` | no medido | 47/47 muertos, más 1 pendiente que ya estaba |
| `check:purity`, `build` | no medido | bien |

- **El rojo de pg y mysql es el de la partida:** `relations contract … 7.4 · P13 … N=150`, `Test timeout`. Intermitente
  (en una pasada intermedia pg salió verde). Aislado, tampoco pasa en esta máquina; en mysql ese fichero aislado da dos
  fallos más (F-05, R-17) que también da el árbol anterior a E3a. No se arregla.
- **No lanzado:** `cutover-runbook` (necesita OpenFGA real) ni nada con OpenFGA.
- **Ningún assert existente cambió.**

## Hallazgos por gravedad

| Pasada | CRÍTICO | ALTO | MEDIO | BAJO |
|---|---|---|---|---|
| Auditoría | 0 | 1 | 2 | 4 |
| Reataque | 0 | 0 | 1 | 1 |
| Segundo reataque | 0 | 0 | 0 | 1 |

**Abiertos al entregar:**
- **ALTO A1, declarado y no arreglado:** la delegación de roles locales (`defineScopedRole`, `updateScopedRole`,
  `deleteScopedRole`) decide con roles y denies leídos de la réplica. Ya estaba antes de este lote. Amplía el alcance;
  José no contestó. Está en el CHANGELOG y en Limits del README.
- **MEDIO M1, declarado:** con réplicas, la lectura de versión ocupa el pool de escritura y no tiene deadline total.
- **BAJO:** `CLAUDE.md` inexacto con réplicas (no se toca); el recorrido de punta a punta de la guardia solo juzga dos
  tablas; falta el diente del modo `write` en la rama de «otro Database».

## Aplicado sin firma
Ver `02-decisiones-sin-firma.md`. En corto: NO entraron las lecturas extra que deciden escrituras ni el arreglo de la
delegación (amplían el alcance); SÍ entraron el «¿ya existe?» de `grant`/`deny`, la outbox y el cliente inyectado.

## Lo que queda para José antes de publicar
1. Decidir A1 (la delegación) y las lecturas extra: en 2.5.2 o en otra entrega.
2. `CLAUDE.md`: invariante 14 y la delegación, con réplicas.
3. `cutover-runbook` con OpenFGA real (punto 9), la auditoría previa a publicar, `npm publish` y el tag.
4. Retirar `notas-nube-replicas/` al integrar.
5. La fecha del `[2.5.2]` en el CHANGELOG es 2026-12-05 (la de esta sesión), no una fecha de publicación.

## Leído, no ejecutado
- Sin réplicas el cliente de lectura es el de escritura (mismo pool).
- Las lecturas de relaciones del driver `database` siguen en dual (fila de Limits).
- La «réplica» de los tests es una base de trabajo con estado viejo, no replicación real.
