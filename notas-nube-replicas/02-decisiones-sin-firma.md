# Decisiones del coordinador (E3a)

José no contestó en 30 minutos (pregunta enviada 04:18 UTC, plazo 04:49 UTC, 2026-12-05).

## Aplicado sin firma

- **¿Entran en 2.5.2 `countRoleAssignments`, la existencia de `purgeRole` y las lecturas de destino de
  `reconcile --to=database`?** → **No se aplican.** La recomendación era que entraran, pero amplía el alcance del
  encargo (excepción 3). Quedan anotadas para otra entrega, junto con el reconcile de relaciones, `diffAuthzCatalog` y
  `checkRelationsConfigDenyReach`. El CHANGELOG las nombra como «no cambia».
- **¿El SELECT de versión por pregunta de `authorize` va a la principal?** → Sí. No se trató como pregunta: el encargo
  ya lo manda («siempre, sin opción»). El coste con réplicas se declara en el CHANGELOG.
- **El «¿ya existe?» de `grant`/`deny` sin transacción** (revisor, GRAVE 1) → entra: es «lo que una escritura lee para
  decidir», Objetivo literal.
- **La outbox de scopes** (revisor, MEDIO 4) → lee en dual; entra, con las lecturas de `requeue`.
- **«Un sync se ve en la siguiente pregunta»** (GRAVE 2) → se observa con un `grant` de un rol creado por el sync, no
  con `authorize`.
- **Mutantes** (GRAVE 3) → propiedad nueva en la guardia de superficie (caso de fuente + caso que espía el `mode`, que
  corre en SQLite) con sus mutantes registrados; la mutación en PG/MySQL se hace a mano y se anota.
- **Pool con réplicas** (MEDIO 5) → la letra de la regla no cambia; el CHANGELOG aclara que cuenta el pool de escritura.
- **Ayudante** en `src/shared/`; no se toca `src/relations/manager.ts`.

## Para José (no se toca)

- `CLAUDE.md`, invariante 14: con réplicas, «un sync se ve en la siguiente pregunta» no se cumple del todo en
  `authorize`/`list*`, porque sus joins de catálogo siguen leyendo hechos de la réplica.
- Driver `openfga`: `openfga_driver.ts:2643`, `:2918` y `:3261` siguen leyendo en dual. Anotado, no arreglado.
- `linajes.md` no existe en la nube: la línea de linaje del punto 5 no se puede comprobar.

## Tras la auditoría (pregunta enviada 05:46 UTC, plazo 06:17 UTC, sin respuesta)

- **¿Entra en 2.5.2 el arreglo real de la delegación de roles locales (hallazgo ALTO A1: `defineScopedRole`,
  `updateScopedRole` y `deleteScopedRole` deciden con roles y denies leídos de la réplica)?** → **No se aplica.** La
  recomendación era que entrara, pero amplía el alcance del encargo (excepción 3): toca el camino de lectura de hechos
  que comparte con `authorize`. Queda **declarado sin suavizar** en el CHANGELOG y en Limits del README, y pendiente
  para otra entrega. **Es lo primero que José debe decidir antes de publicar.**
- **M2** (cliente inyectado en dual en la outbox) → se arregla: es la misma puerta del encargo.
- **M1** (pool de escritura por pregunta, sin deadline total) → solo se declara; no se añade `withDeadline` a la lectura
  de versión, porque cambiaría el comportamiento sin réplicas.
- **B1, B2, B3** → se corrigen. **B4** (`CLAUDE.md`) → no se toca; anotado.
