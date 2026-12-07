# 09 — Entrega de la ronda A1

Fecha: 2026-12-07. Rama `nube/replicas`. Sin publicar, sin tags, sin fusiones.

## Qué cambia para quien usa el paquete (2.5.2, sobre lo ya entregado en `07-entrega.md`)

- Con `replicas`, la delegación de roles locales (`defineScopedRole`, `updateScopedRole`,
  `deleteScopedRole`) ya no decide con datos de la réplica: quien perdió el permiso en la principal es
  rechazado aunque la réplica no se haya enterado.
- También leen de la principal `countRoleAssignments`, la existencia de `purgeRole` y el destino de
  `authz:reconcile --to=database`.
- `authorize` y `list*` no cambian (siguen pudiendo leer de la réplica).
- Superficie nueva, compatible: parámetro opcional `{ authority?: boolean }` en el puerto de drivers. Un
  driver de terceros que lo ignore lee como antes (declarado en CHANGELOG y README).
- Sin réplicas no cambia nada.

## Cifras

Ver `08-ronda-A1.md`. Resumen: `:memory:` 2371; sqlite-file 2395; pg 2517 + 1 rojo; mysql 2542 + 1 rojo
(el rojo es el P13 preexistente); mutantes de guardia 475/475; flags 47/47; purity y build verdes.

## Hallazgos del reataque

CRÍTICO 0 · ALTO 0 · MEDIO 0 · BAJO 3 (dos corregidos, uno anotado: B2).

## Aplicado sin firma

- «Las tres lecturas extra por la principal» → aplicadas las tres.

## No aplicado

- B2: caso de contrato para el parámetro `authority` en drivers de terceros (amplía el alcance).
- Fuera de encargo: driver `openfga`, `withDeadline` en la lectura de versión, `CLAUDE.md`.

## Lo que queda para José

- Revisar y firmar los cambios de `CLAUDE.md` (lista en `08-ronda-A1.md`).
- Decidir si B2 entra en otra versión.
- La fecha del CHANGELOG `[2.5.2]` sigue en 2026-12-05.
- Fusionar, etiquetar y publicar 2.5.2.
