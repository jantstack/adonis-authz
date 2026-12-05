/**
 * **El cliente de la AUTORIDAD: siempre la conexión de ESCRITURA** (2.5.2 · E3a).
 *
 * En Lucid un `QueryClient` pedido sin `mode` es `'dual'`, y su `QueryRunner` manda toda consulta que no escribe a
 * `getReadClient()`: con `replicas` declaradas en la conexión, a la RÉPLICA de lectura. Las lecturas que deciden si una
 * escritura procede —la fila del freeze, la versión del catálogo y su carga, el «¿ya existe?» de una escritura sin
 * transacción, la outbox del árbol— no pueden leer una copia retrasada: un `grant` entraba con el motor congelado en la
 * principal, un `deny` creía que existía lo que la principal acababa de quitar y el relay reaplicaba entradas ya
 * aplicadas. Este es el punto de paso ÚNICO (guardia `authority.write-connection`).
 *
 * Sin réplicas no cambia nada: `readClient === client` (el mismo knex y el mismo pool, así que el recuento de conexiones
 * con pool 1 es el de antes). Con una transacción global de Lucid abierta en esa conexión, Lucid devuelve esa
 * transacción con cualquier `mode` (igual que antes). Un doble de test sin `connection()` (`DatabaseLike` de la outbox)
 * se devuelve tal cual: no tiene réplicas que evitar.
 */
export function authorityClient<T>(database: T, connectionName?: string): any {
  const lucid = database as any
  if (typeof lucid?.connection !== 'function') return database
  return lucid.connection(connectionName ?? lucid.primaryConnectionName, { mode: 'write' })
}
