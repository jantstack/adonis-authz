# Segundo reataque de E3a (`9fd1291..9276c3e`)

- **Papel:** auditor de solo lectura (la segunda ronda tocó `src/`). **Modelo:** opus.
- **Recuento de hallazgos nuevos:** CRÍTICO 0 · ALTO 0 · MEDIO 0 · BAJO 1.
- **Veredicto:** el commit cierra N1 y no rompe nada.

## BAJO · Nada comprueba el modo de escritura en la rama de «otro Database» (comprobado ejecutando)
- **Dónde:** `src/shared/authority_client.ts:36` (`new QueryClient('write', …)`).
- **Secuencia:** en una copia fuera del repo, cambiar esa línea a `new QueryClient('dual', …)` o a `return database`
  deja en verde la guardia `authority.write-connection` (sqlite) y `replicas_authority` (sqlite; 9/9 en PG con
  `return database`). El caso nuevo solo mira en qué base cae la fila; el otro `Database` no tiene réplicas y el espía
  vigila `db.connection`, que esa rama no llama.
- **El código hoy es correcto.** Falta el diente.
- **Arreglo mínimo:** afirmar el modo `'write'` del cliente devuelto y añadir un mutante `'write'→'dual'` en esa línea.
- **Decisión del coordinador:** NO se corrige en esta entrega; queda anotado para José. Es solo de tests, de gravedad
  baja, y corregirlo obligaba a repetir todas las puertas.

## Estado
- **N1:** cerrado (`replicas_authority`: 1 pasa y 8 omitidos en sqlite; 9/9 en PG; ejecutado por el auditor).
- **N2:** abierto, declarado en el CHANGELOG.

## Lo que se intentó y no se rompió
- `QueryClient` de Lucid 22.4.2: constructor `(mode, connection, emitter)`, exportado por `@adonisjs/lucid/database`;
  `emitter` es público; se comporta como `Database.connection`. Solo se pierde la transacción global de ese otro
  `Database` (antes de 2.5.2 tampoco se respetaba).
- La comparación de conexiones no lanza con nombres inexistentes ni con `manager` indefinido. Tras un `manager.patch`,
  un cliente viejo falla en cerrado y sin cruzar de base (deducido).
- Pureza, tipos y build en verde; sin dependencia nueva.
- Sin cambio para el `db` global, sin réplicas, pool 1, SQLite, `TransactionClient` ni dobles.
- Ningún assert existente cambiado. Los recuentos del CHANGELOG cuadran (461 mutantes, 11 de la propiedad; 9 casos).

## Lo que no se pudo revisar
MySQL y sqlite-file; una réplica real; la suite completa y los corredores (por regla); que Lucid 22.0.0 (mínimo del
rango `^22.0.0`) ya exportara `QueryClient` en `./database`.
