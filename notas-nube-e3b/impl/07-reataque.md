# E3b · ronda de cierre · re-ataque corto de la corrección R1 (`e2a1e74`)

Auditor de seguridad. Modelo: **opus (Claude Opus 5.5)**. Copia propia `adonis-authz-panel` en `2c0e50c`. Solo se ataca
la corrección de H-1. [E] = lo ejecuté; [L] = lo leí en el código.

## Veredicto en una línea

**H-1 cerrado: sí.** El caso descrito (mismo objeto mutado + `patch()`) y sus variantes con `patch()`, `close()` y
reconexión re-derivan bien. Queda un caso hermano, que **no** introdujo la corrección: la reserva toma la config del
nodo, no la que usa la conexión viva. Es MEDIO y solo aparece si el consumidor muta la config **sin** `patch()`.

## Hallazgos

### MEDIO · la reserva se deriva del objeto de config del nodo, no de la conexión viva (mutación sin `patch()`)

- **Escenario [E] (PG).**
  - Precondición: opción encendida. La primaria ya está conectada contra la base A, que está congelada. La reserva
    todavía no se ha derivado en ese manager: se deriva la primera vez que se usa, o al pedir un segundo tamaño de reserva.
  - Acción: el consumidor muta en el sitio la config de la primaria para que apunte a la base B, libre, y **no** llama a
    `patch()`. Da igual si reasigna `connection` o cambia un campo anidado.
  - Resultado: la primaria sigue escribiendo en A, porque knex copió la conexión al conectar. La reserva se deriva ahora
    desde la config mutada y lee B.
  - Con la opción apagada, `freezeStatus()` ve el freeze y una escritura con `{transaction}` da `E_AUTHZ_FROZEN`.
  - Con la opción encendida, `freezeStatus()` da `null` y la barrera **deja pasar** la escritura. En mi montaje falló
    después, en el insert, solo porque la base A de prueba no tenía catálogo (`E_AUTHZ_BACKEND_UNAVAILABLE`). Si esa base
    tiene catálogo, la escritura entra en una base congelada.
  - Por la misma vía, `freeze()` escribiría la fila del freeze en la base equivocada.
- **¿Es GRAVE para el dueño?** Por su tipo sí: es un **fallo abierto** de la barrera del freeze. Pero depende de un mal
  uso de Lucid por parte del consumidor: mutar la config sin `patch()` no está soportado, y Lucid tampoco lo aplica.
- **Antigüedad:** ya existía antes de `e2a1e74`. La corrección no lo empeora ni lo cubre.
- **Qué no cumple la corrección:** la frase «se ata a la conexión viva» es cierta para la identidad, que es por
  referencia, pero no para el contenido. La reserva se deriva de `node.config`, que es mutable, y no de lo que la
  conexión viva copió al conectar.
- **Lo que respondería el defensor:** «mutar sin `patch()` es un uso que Lucid no soporta». Me convence a medias. Lo
  correcto es que la primaria no cambie, y así ocurre. Pero entonces la reserva tampoco debería cambiar, y cambia si se
  deriva tarde.
- **Mitigación mínima:** derivar de una instantánea tomada cuando se crea la conexión viva, no de `node.config`; o
  documentar la mutación sin `patch()` como no soportada y detectar el desajuste.

### BAJO · `deepCopy` sin protección ante ciclos

- [E] Una `connection` con una referencia circular hace que la derivación lance `RangeError` (pila agotada), sin
  `E_AUTHZ_CONFIG`.
- Falla cerrada: es un 500/503, o un fallo al arrancar si se deriva al resolver el provider. Solo afecta a la
  disponibilidad, y es una config exótica.
- knex sí tolera los ciclos al copiar.

### BAJO · cada cierre y reconexión de la primaria tira la reserva

- [E][L] Ya está declarado como efecto lateral.
- Una lectura de autoridad en vuelo en la reserva vieja, mientras la conexión espera turno en el pool, termina en
  `E_AUTHZ_BACKEND_TIMEOUT` a los 5 s, es decir, falla cerrada.
- Una aplicación que cierre la primaria a menudo pagaría en disponibilidad. No hay cruce entre bases.

### BAJO · higiene: el mutante `reserve.shares-connection` muere por un assert de identidad, no de efecto

- Muere por `notStrictEqual`; ningún test muestra lo que la copia profunda evita.
- Ese efecto existe [L]: si la reserva se deriva, el origen se muta sin `patch()` y luego llega la primera consulta de la
  reserva, sin copia la reserva leería el valor mutado.
- No cambia el veredicto.

## Lo que intenté y no se rompió [E, PG salvo indicación]

1. **Mismo objeto mutado + `patch()`, reasignando `connection`** (CA-10(f)): re-deriva. La reserva y la primaria leen la
   misma base nueva.
2. **Campo anidado de `connection` mutado + `patch()`:** re-deriva y lee la base nueva.
3. **Mutación sin `patch()` con la reserva ya derivada:** mismo nombre; la reserva y la primaria siguen en la base
   original. Es lo correcto.
4. **`close()` de la primaria y reconexión:** re-deriva. La reserva y la primaria quedan en la misma base, y en la
   siguiente llamada se reutiliza la misma reserva.
5. **`replicas` añadidas al mismo objeto + `patch()`:** re-deriva. La reserva sigue a `replicas.write`, igual que la
   primaria en escritura.
6. **Carrera (lectura en vuelo en la reserva vieja mientras se re-deriva y se cierra):** la lectura en vuelo falla
   cerrada (`E_AUTHZ_BACKEND_TIMEOUT`), la reserva vieja queda soltada y la siguiente lectura ve el freeze de la base
   nueva.
   - [L] Una sentencia que ya se esté ejecutando termina en la base vieja (knex espera a las conexiones en uso al
     destruirse). Es la misma ventana que tiene hoy la opción apagada: un `patch()` concurrente entre la barrera y la
     escritura.
7. **`manager.connect(origin)`:**
   - [L] Con la opción apagada no se ejecuta: `writeLaneConnection(undefined)` retorna en la primera línea y
     `deriveWriteAuthorityOnResolve` sale si no hay opción. CA-15(b) cubre el caso del provider.
   - [L] Solo crea el knex si la primaria no está abierta; es lo mismo que haría la primera consulta.
   - [L] Si lanza (config inválida), el error sale dentro de `freezeSql` o de la lectura de versión y falla cerrado.
     Ningún `catch` lo convierte en «permitido». El único `catch` que traga errores es el del cierre de la reserva vieja.
   - [E] Coste: 100 000 llamadas en unos 20 ms.
8. **Copia en profundidad [E]:**
   - Funciones, `Buffer` e instancias de clase van por referencia, como pide la corrección.
   - Un getter queda congelado al derivar. knex hace lo mismo al conectar, así que la reserva y la primaria se comportan
     igual.
   - Se pierden las claves símbolo, que los drivers SQL no usan.
   - Queda compartido el contenido de un `Buffer` o de una instancia, lo que es exótico, y fuera de `connection` siguen
     compartidos por copia superficial `searchPath` y otros campos. knex también los usa por referencia, así que la
     primaria y la reserva siguen igual.
9. **Mutantes a mano [E]:**
   - `reserve.ignores-live-connection` en PG: CA-10(f) se pone en rojo con `E_AUTHZ_BACKEND_UNAVAILABLE`, el fallo
     original. Restaurado, vuelve a verde (1/1).
   - `reserve.shares-connection`: rojo en el caso puro de R1 y en el grupo de la guardia de superficie
     `authority.write-lane` («la reserva comparte el objeto connection…»).
10. **Alcance del cambio** (`git diff 95e40f5..2c0e50c --stat`):
    - Solo cambian `src/shared/write_authority_pool.ts`, tests y fixtures de mutantes, y notas.
    - La única línea borrada en tests es el `find` del mutante `reserve.no-revalidate`, que se adapta a la línea nueva.
      Ningún assert existente cambia.
    - No tocan README, CLAUDE.md, OpenFGA, `package.json` ni la versión.

## No lanzado

- MySQL y sqlite-file en mis escenarios: solo PG.
- La suite entera.
- `make mutants` y el runner de mutantes. Los dos mutantes se aplicaron a mano solo en PG.
- OpenFGA.

## Estado de la copia

- Limpia: `git status` vacío, en `2c0e50c`.
- `src/shared/write_authority_pool.ts` es idéntico al original: se restauró tras cada mutante.
- Tests temporales borrados.
- `ps`: ningún proceso `node` vivo.
- PG: solo queda la base `authz_panel`; las bases de cada corrida y las de scratch se borraron.
