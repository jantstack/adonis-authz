# 00 · Partida de E3b (panel de diseño)

Fecha: 2026-12-08. Coordinador de la sesión en la nube. Esta sesión no implementa: solo escribe en `notas-nube-e3b/`.

- **Rama de partida:** `nube/replicas` en `3564e4cedf8a4aa707a2c41f65cb3f9a2a907f5f` («notas: ronda A1 de E3a,
  reataque y entrega»). Es la punta que dice el encargo e igual a origin [E `git rev-parse`].
- **Rama nueva:** `nube/e3b-diseno`, creada desde esa punta.
- **Entorno:** Node 24.22.3 (`/opt/node24`), PostgreSQL 18 y MySQL 8.4 en Docker (`postgres:18`, `mysql:8.4`), con
  `TEST_PG_URL` y `TEST_MYSQL_URL` como el job `engines` de CI. Sin OpenFGA (no se levantó; la suite corre el gate
  solo-database).
- **Ejecutado por el coordinador**, una suite cada vez, en serie.

| Puerta | Resultado | Cifras | Partida esperada (`09-entrega.md`) |
|---|---|---|---|
| `npm ci` | bien | — | — |
| `npm run typecheck` | limpio | — | — |
| `npm test` (`:memory:`) | VERDE | 2371 pasan, 24 omitidos (2395), 141 s | 2371 |
| `npm run test:sqlite-file` | VERDE | 2395 pasan, 24 omitidos (2419), 140 s | 2395 |
| `npm run test:pg` | VERDE | 2518 pasan, 5 omitidos (2523), 213 s | 2517 + 1 rojo |
| `npm run test:mysql` | VERDE | 2543 pasan, 5 omitidos (2548), 222 s | 2542 + 1 rojo |

## Cómo cuadra

Cuadra. La única diferencia es que el caso P13 (`relations contract … 7.4 · P13 … N=150`), que en la sesión de E3a
vencía el plazo del test contra los motores en Docker, aquí pasó en PG y en MySQL: 2517 + 1 = 2518 y 2542 + 1 = 2543.
Es un caso de volumen sensible a la velocidad de la máquina, no un assert que cambie. No se ha tocado nada.

Los omitidos (24 en SQLite, 5 en PG y MySQL) no venían en `09-entrega.md`; se anotan aquí como cifra de partida.

## Estado al terminar la fase 0

Árbol limpio salvo `notas-nube-e3b/`. Ningún proceso de tests vivo (`ps`, 0 procesos de `bin/test.ts`). Los
contenedores `pg18` y `mysql84` siguen arriba para la fase 2.
