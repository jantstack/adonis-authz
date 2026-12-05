# Auditoría adversarial de E3a (`7823eeb..aee43ff`)

- **Papel:** auditor de solo lectura. **Modelo:** opus.
- **Recuento:** CRÍTICO 0 · ALTO 1 · MEDIO 2 · BAJO 4.
- **Veredicto:** lo que el cambio declara arreglar está bien arreglado y sin réplicas no se mueve nada. Queda una
  lectura que decide escrituras y sigue yendo a la réplica sin declararlo: la política de delegación.

## ALTO

### A1 · La delegación de roles locales decide con hechos de la réplica (reproducido en PG)
- **Dónde:** `src/manager.ts:3471-3474`, `:3587`, `:3674` (`defineScopedRole`/`updateScopedRole`/`deleteScopedRole`).
  `#decisionFacts`/`#rolesAlong` llegan a `driver.rolesInChain` y a los denies, que leen por `db` dual
  (`src/drivers/database_driver.ts:~1166`, `:1267`).
- **Secuencia:** con `replicas`, `deny(actor,'docs:write',org)` o `revoke(actor,'org-admin',org)` en la principal; dentro
  del retraso, `defineScopedRole(actor, org, {permissions:['docs:write'], rank:10})` ⇒ el rol entra y queda escrito en la
  principal, delegando un permiso que el actor tiene denegado o ya no tiene.
- **Ejecutado (sonda fuera del repo, mismo montaje de réplica):** variante deny «ENTRÓ», 1 fila; variante revoke
  «ENTRÓ», 1 fila; control con la réplica al día: 422 `E_AUTHZ_PERMISSION_NOT_DELEGABLE`, 0 filas.
- **Mismo caso (deducido):** `#assertLevelUnderOwner` (`manager.ts:4124`) usa `sqlDescendantsOf`
  (`src/sql_descendants.ts:161`), también dual.
- **No lo introduce este lote:** ya estaba. La revisión del encargo no lo listó (su MEDIO 6 no lo incluye) y el
  CHANGELOG no lo declara.
- **Arreglo mínimo:** declararlo en CHANGELOG y Limits. Arreglo real: leer los hechos de la delegación por la conexión
  de escritura.

## MEDIO

### M1 · Con réplicas, cada pregunta ocupa el pool de escritura, y sin deadline total (deducido)
`readAuthzCatalogVersion` (`catalog_cache.ts:271-277`) va solo con `guardSql`; la espera del pool queda en
`acquireConnectionTimeout` (60 s por defecto). Con `replicas` y N peticiones concurrentes dentro de su transacción
(pool de escritura N) que llaman a `authorize`: esperan hasta 60 s y dan 503. Falla cerrado. Sin réplicas ya pasaba; con
réplicas es un cambio no declarado. Arreglo: declararlo y/o `withDeadline`.

### M2 · La outbox deja pasar un `QueryClient` inyectado en dual (deducido)
`authority_client.ts:18`: `typeof lucid?.connection !== 'function'` devuelve tal cual un `QueryClient` (su `connection`
es un objeto). `sqlScopeOutbox({}, db.connection('x'))` con réplicas sigue leyendo la réplica. `lockClientOf`
(`scope_outbox.ts:262`) admite esa forma. Arreglo: si `mode === 'dual'`, pedir `client.connectionName` en `write`.

## BAJO
- **B1.** La guardia no protege sitios nuevos (`AUTHORITY_SITES` es lista cerrada; el espía no ejerce
  `manager.grant`/`relate`/`scopes.*`). Mutante parcial vivo: la relectura de `requeue` (`scope_outbox.ts:~690`) a
  `database.from(`.
- **B2.** El README dice «every one of those authority reads» y la lista incluye `resolveChain` y `descendantsOf`, que
  siguen en dual.
- **B3.** CHANGELOG impreciso: «The openfga driver is not touched» (su memo y su barrera sí cambian vía
  `CatalogCache`/`readFreezeRow`); «Reproduced… with a lagging replica» (era una base simulada).
- **B4.** `CLAUDE.md`: invariante 14 (`:171`) inexacto con réplicas; nada dice que la delegación lea de la réplica.

## Lo que se intentó y NO se rompió
- Lucid 22.4.2: en `write`, `getReadClient()` devuelve `connection.client`; `query`/`from`/`knexQuery`/`rawQuery` van al
  cliente de escritura; sin réplicas `readClient === client`; la transacción global se devuelve con cualquier `mode`.
- Pool 1 + `{transaction}`: la barrera sigue en `freezeSql` = `withDeadline(guardSql)`; 503, sin cuelgue.
- `writer()` sin transacción: equivalente para las escrituras.
- `on()` de la outbox: equivalente con doble, conexión con nombre, transacción y otro `Database`.
- Relaciones, cerrojos, `freezeStatus`/`lastFreezeStatus`/`#tokenLapsed`: bien.
- Tests: ningún assert existente borrado; los 7 casos de réplica pasan en PG (ejecutado) y son de guardia única.
- Versión: solo cambia la versión.

## Lo que no se pudo revisar
Réplica real de PG en hot standby; MySQL (nada ejecutado); suites completas y corredores de mutantes (por regla); M1 no
se midió.

## ¿Esto resuelve lo que José pretendía?
**En parte.** El freeze, la versión y la carga del catálogo, el «¿ya existe?» y la outbox ya no deciden con la réplica,
y sin réplicas nada cambia. Pero la delegación de roles locales todavía escribe con permisos y denies leídos de la
réplica (reproducido), y eso no estaba declarado.
