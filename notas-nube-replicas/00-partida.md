# Partida de E3a (antes de tocar nada)

- **Rama de partida:** `lote-rc` en `7823eeb` (igual al encargo y a origin). **Rama nueva:** `nube/replicas`.
- **Entorno de la sesión:** Node 24.22.3 (`/opt/node24`), PostgreSQL 18 y MySQL 8.4 en Docker (`postgres:18`,
  `mysql:8.4`), con `TEST_PG_URL` y `TEST_MYSQL_URL` como el job `engines` de CI. Sin OpenFGA.
- **Ejecutado por el coordinador**, una suite cada vez.

| Puerta | Resultado | Cifras |
|---|---|---|
| `npm ci` | bien | — |
| `npm run typecheck` | limpio | — |
| `npm test` (`:memory:`) | VERDE | 2369 pasan, 7 omitidos (2376), 3 min |
| `npm run test:sqlite-file` | VERDE | 2393 pasan, 7 omitidos (2400), 3 min |
| `npm run test:pg` | **ROJO** | 2498 pasan, **1 falla**, 5 omitidos (2504), 5 min |
| `npm run test:mysql` | **ROJO** | 2523 pasan, **1 falla**, 5 omitidos (2529), 5 min |

## El rojo de partida (no se arregla: ya estaba)

El mismo caso en los dos motores, por plazo agotado (`Error: Test timeout`):

`relations contract [database (pg|mysql)] / 7.4 · P13 · sin page los listados son EXHAUSTIVOS y sin cursor: N=150 …`
(`src/testing/relations_contract.ts:781`).

Es un caso de volumen (150 filas por listado) que agota el plazo del test contra los motores en Docker de esta sesión.
No es un assert que falle. Queda fuera del encargo; se compara al final contra esta misma cifra.
