# Revisión del encargo E3a (antes de implementar)

- **Papel:** revisor del encargo, solo lectura. **Modelo:** opus.
- **Base:** `nube/replicas` = `lote-rc` en `7823eeb` (igual al encargo).
- **Método:** todo leído en el código; el revisor no ejecutó tests.

## Hallazgos por gravedad

### GRAVE 1 · Falta la lectura «¿ya existe?» de `grant`/`deny` sin transacción
El encargo (Trabajo 1.1) solo cita la cadena, `catalog.view()`/`freshView()` y `findPermission`. Sin `{transaction}`,
`writer()` devuelve `{ client: db }` (`src/drivers/database_driver.ts:712`) y `findExisting` lee en dual, es decir, de la
réplica (`:865-876`, `:1024-1033`).
- Cómo se rompe: `removeDeny` en la principal; dentro del retraso, `deny` lee «existe» en la réplica y hace `return`
  (`:1036`) sin escribir. El deny se pierde y `authorize` concede.
- En `grant`: 503 por contención o un `existed` falso.
- Corrección: la rama sin transacción de `writer()` usa el cliente de escritura; test rojo «removeDeny + deny dentro del
  retraso». Entra en el Objetivo literal («lo que una escritura lee para decidir»): **sin firma**.

### GRAVE 2 · «Un `syncAuthzCatalog` se ve en la siguiente pregunta» no se observa con `authorize`
La consulta de hechos de `authorize` une `authz_role_permissions` y `authz_roles` en SQL (`database_driver.ts:822-832`) y
sigue yendo a la réplica. Un vínculo nuevo no concede hasta que replique.
- Corrección: observarlo con un `grant` de un rol que el sync crea en la principal (hoy 422; tras el arreglo, entra), o
  con la `version` de la vista.
- CHANGELOG y README no pueden decir «el catálogo siempre de la principal» sin matiz.

### GRAVE 3 · El Trabajo 2.3 (mutantes) no se cumple con el corredor actual
`check:guard-mutants` solo corre `tests/guard_surface.spec.ts` (`scripts/check_guard_mutants.mjs:58-59`), en `:memory:` y
`sqlite-file`. En SQLite Lucid ignora las réplicas. El test 1 (solo PG/MySQL) nunca matará un mutante registrado.
Corrección en tres partes:
- un caso de fuente en `guard_surface.spec.ts`;
- un caso que espíe el `mode` de `db.connection` y funcione en SQLite;
- la mutación en PG/MySQL, a mano y anotada («casos puestos rojos»).

### MEDIO 4 · La outbox lee en dual: entra
`on(database)` (`src/scope_outbox.ts:401`) devuelve `db` o `db.connection(name)` sin `mode`. Afecta a `pending` (`:438`),
`earlierPending` (`:472`), `dead` (`:504`), `laterApplied` (`:627`) y a las dos lecturas de `requeue` (`:665-667`,
`:691-693`). Caso persistente: un `laterApplied` viejo deja pasar un `requeue` que reaplica un `moved` antiguo. Falta test
rojo del relevo. Las dobles de `DatabaseLike` no tienen `connection()` (`:116-119`;
`tests/rotacion2_cierre.spec.ts:363`): el ayudante tiene que tolerarlo.

### MEDIO 5 · La regla del pool, con réplicas
Sin réplicas no cambia nada (`readClient === client`, mismo knex y pool). Con réplicas, la barrera pasa del pool de
lectura al de escritura: réplicas + pool de escritura 1 + `{transaction}` pasa de «entra con dato viejo» a 503 a
`freezeTimeoutMs`. La letra no cambia; el CHANGELOG aclara que el pool que cuenta es `replicas.write.pool`.

### MEDIO 6 · Lecturas que deciden escrituras y el encargo no cita
- `countRoleAssignments` (`database_driver.ts:1442`): decide `stillGranting` y el rechazo por purga masiva;
- existencia en `purgeRole` (`:1407`);
- lecturas de destino de `reconcile --to=database` (`:1658`, `:1690`);
- reconcile de relaciones con `readRelationsConfig` (`relations_config_store.ts:107, 256`);
- `diffAuthzCatalog` (`catalog.ts:673, 719, 770, 861`) y `checkRelationsConfigDenyReach`.

Amplían el alcance ⇒ pregunta a José.

### MEDIO 7 · Montaje del test
El paquete usa el `db` global con una sola conexión `primary` (`tests/helpers/app.ts:118-124, 335`). Dos vías: hijo con
`bootApp({ reuse: { connection: { ...suite, replicas } } })` (precedente `tests/helpers/freeze_child.ts`), o en proceso
con `db.manager.add` (precedente `command_flags_upgrade_1x.spec.ts:282`) y cambio de `primaryConnectionName` con
`try/finally`. **La réplica necesita las tablas** (`createAuthzSchema`, `tests/helpers/schema.ts:214`), filas `id=1/2`
sin freeze, el mismo catálogo y el árbol; si no, el `grant` cae por otro motivo (regla de un solo guardia).

### BAJO
- No tocar `src/relations/manager.ts` (68 mutantes con `find`); la barrera se arregla en `readFreezeRow`. Conservar los
  `find` de `database_driver.ts`.
- El ayudante va en `src/shared/` (regla 2 de pureza).
- `readAuthzCatalogVersion` es pública (`index.ts:34`): su defecto cambia; lo dice el CHANGELOG.
- Precedente de cliente de escritura: `commands/authz_upgrade_1x.ts:1072` (`getWriteClient()`).
- `linajes.md` no existe en la nube: el punto 5(d) no se puede comprobar.

## Respuestas pedidas

- **a) Citas:** correctas o casi. `readFreezeRow` 148-163; acquire 262, renew 337, release 375 (acquire y release
  releen con `readFreezeRow`: 288, 309, 360); `freezeSql` 116-122; Lucid `main.js` 71-104; `catalog_cache.ts` versión
  265-274, carga 692/695/698, `readLocalRoles` 363/379; driver grant 844, revoke 952, deny 1017, removeDeny 1061;
  `relations/manager.ts:423-429`; `database_relations_driver.ts` `#connection` 287-289, `#raw` 337-339.
- **b) API:** `db.connection(nombre ?? db.primaryConnectionName, { mode: 'write' })`. Sin réplicas: mismo knex y pool,
  no cambia el recuento con pool 1. SQLite: misma conexión. Transacción global: se devuelve la global con cualquier
  `mode`. Con réplicas: pool de escritura.
- **c)** Lista arriba (GRAVE 1, MEDIO 4, MEDIO 6). Ya van bien: `syncAuthzCatalog`, `withAuthzCatalogWrite`, escrituras
  de relaciones, upgrade-1x. Hechos (no entran): `authorize`, `list*`.
- **d) Outbox:** sí, dual. Entra, con `requeue`.
- **e) Guardia:** propiedad nueva en `GUARD_PROPERTIES` (`tests/fixtures/guard_manifest.ts`, `fga: false`), caso en
  `guard_surface.spec.ts` al estilo de P3 y mutantes en `tests/fixtures/guard_mutants.json`. Caso de fuente + caso que
  espía el `mode`. `check:flag-mutants` no aplica (no hay bandera); se corre como puerta.
- **f)** Viable (MEDIO 7).
- **g) openfga:** el catálogo pasa por `CatalogCache` (se arregla solo). Sus `db.from('authz_roles')` siguen en dual
  (`openfga_driver.ts:2643`, `:2918`, `:3261`). Se anota, no se toca.
- **h) Documentación que queda falsa o incompleta:** invariante 14 (`CLAUDE.md:170-171`) con réplicas, por los joins de
  hechos; README:140, 1163, 2160 («pool ≥ 2»: es el de escritura); README:160 (relevo único escritor); falta una línea en
  Limits del README.

## Preguntas del revisor para José

1. ¿El SELECT de versión por pregunta de `authorize` va a la principal? Recomendación: sí. El coordinador la da por
   resuelta: el encargo ya lo manda («siempre, sin opción»); el coste se declara en el CHANGELOG.
2. ¿Entran en 2.5.2 las demás lecturas que deciden escrituras (MEDIO 6)? Amplía el alcance: sin respuesta, no se aplica.
