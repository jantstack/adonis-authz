# Reataque de E3a tras la ronda de correcciones (`aee43ff..9fd1291`)

- **Papel:** auditor de solo lectura (reataque, porque la ronda tocó `src/`). **Modelo:** opus.
- **Recuento de hallazgos nuevos:** CRÍTICO 0 · ALTO 0 · MEDIO 1 · BAJO 1.

## Hallazgos nuevos

### MEDIO N1 · Un `QueryClient` de un `Database` que no es el global se redirige al `db` global (comprobado en PG)
- **Dónde:** `src/shared/authority_client.ts:29-31` (introducido por la corrección de M2).
- **Secuencia:** el consumidor crea su propio `Database` y pasa uno de sus clientes a la outbox:
  `sqlScopeOutbox({ requireTransaction: false }, otroDb.connection('primary'))`; el global también tiene `primary`.
  `enqueue` y `pending` ⇒ la fila se escribe y se lee en la base global (scratch 0, global 1). Con `aee43ff` iba a su
  base (scratch 1, global 0).
- **Con `{ transaction }` (deducido):** el encolado entra en la base correcta, pero el relevo lee la cola de la global.
- **El CHANGELOG decía de más:** «the write client of the same connection»; era la del mismo nombre en el `db` global.
- **Arreglo mínimo:** construir el cliente de escritura sobre la MISMA conexión cruda cuando no es la del global, o
  fallar a la vista; corregir la frase.

### BAJO N2 · El recorrido de punta a punta solo juzga dos tablas
Puede dar verde con una lectura de autoridad en dual sobre `authz_roles`/`authz_permissions` o por `rawQuery`. Declarado
en el CHANGELOG; esos sitios los cubre el espía por operación.

## Estado de los hallazgos anteriores
- **A1:** declarado sin suavizar; no arreglado (decisión de alcance; pendiente de José).
- **M1:** declarado (no medido).
- **M2:** cerrado para el `db` global; abría N1.
- **B1, B2, B3:** cerrados.
- **B4:** abierto (`CLAUDE.md` no se toca; anotado para José).

## Lo que se intentó y no se rompió
- Pureza en verde; otros 13 ficheros de `src/` ya importan `services/db`.
- Lucid 22.4.2: `QueryClient` tiene `isTransaction=false`, `mode`, `connectionName`; `TransactionClient` tiene
  `isTransaction=true`, y se respeta. Cliente `write` y doble, tal cual. Cliente `read` inyectado: sus escrituras lanzan.
- Sin réplicas, pool 1, `:memory:`: misma conexión y pool.
- La autoridad no pasa por la transacción del llamante; la escritura de la outbox sigue en el `trx` del llamante.
- Tests: ningún assert existente cambiado; `replicas_authority` 8/8 en PG (ejecutado).
- La letra de «pool ≥ 2» no se ha tocado.

## Lo que no se pudo revisar
MySQL (no ejecutado); réplica real en hot standby; suites completas y corredores (por regla); el relevo de N1 con
`{ transaction }` (deducido).

## ¿Esto resuelve lo que José pretendía?
**En parte.** Con el `db` de la app, el freeze, la versión y la carga del catálogo, el «¿ya existe?» y la outbox ya no
deciden con la réplica, y sin réplicas no cambia nada. La delegación de roles locales (A1) sigue declarada, no
arreglada. N1 debía corregirse antes de publicar (ver la segunda ronda).
