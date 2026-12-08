# 08 · Preguntas para José (E3b)

> **Actualización 2026-12-08:** José firmó A-2 y pidió aplicar la recomendación en D-4 y D-5. El texto literal y lo
> que cambia están en `10-firmas-2026-12-08.md`, que manda sobre el estado que figura abajo.

Fecha: 2026-12-08. Las escribe el coordinador a partir del acta del juez (`06-juez.md`, §11) y del plan
(`07-plan-implementacion.md`). Van por orden de importancia. Solo la primera cambia lo que entrega la
implementación; las demás tienen recomendación y no cambian el diseño.

Nada de esto está firmado. D-4 y D-5 son propuestas.

---

## 1. ¿Dejas que la implementación suba unas cuentas de tests que hoy no se pueden tocar? (A-2)

**La pregunta.** Para que el paquete declare «este driver sabe usar la reserva», hay que añadir una capacidad nueva, y
eso obliga a subir en 1 unas cuentas escritas a mano en tres ficheros de tests (más dos apuntes que no son asserts). Tu regla para E3b dice que no se cambia
ningún assert existente. ¿Lo autorizas para esta lista exacta?

**Ejemplo cotidiano.** Un inventario dice «en el almacén hay 42 cajas». Si metes una caja nueva, el papel tiene que
decir 43. No cambia cómo se cuenta, solo el número. Pero el papel lo firmas tú, así que hay que preguntarte.

**La lista exacta** (comprobada línea a línea por el juez y el tester):
- `tests/contract_harness.spec.ts`, líneas 106 (42), 107 (55), 108 (74), 140 (68), 186 (87), 220 (82), 229 (91),
  293 (42), 296 (92, con su texto «(87 + 5)») y 336 (78). Cada cuenta sube 1.
- `tests/capabilities.spec.ts`, líneas 45-58: la lista de claves de roles gana una clave.
- `tests/openfga_facts.spec.ts`, línea 3346: la lista de capacidades del driver `database` gana una clave.
- `tests/contract.spec.ts`, línea 96: configuración del arnés (no es un assert, pero se declara).
- `tests/guard_surface.spec.ts`, líneas 5978-5990: una fila nueva que clasifica el método nuevo del driver, igual que
  la que ya tienen `withClock` y `withChainResolver`. Tampoco es un assert, pero está en una guardia protegida y por eso
  te la enseño.

Ningún assert de comportamiento cambia. Es lo mismo que pasó con las tres capacidades anteriores.

**Opciones.**
- (a) Sí, firmar esa lista y solo esa.
- (b) No. La reserva se queda sin capacidad en el contrato.

**Recomendación: (a).** Las reglas del propio paquete piden que toda función nueva entre con su caso de contrato. Y sin
ella, la parte del catálogo no entra.

**Si no contestas.** La implementación hace solo la primera mitad (commits C1 a C4) y para. Eso arregla el atasco en
las escrituras de relaciones y en los cambios de árbol, pero `grant`, `revoke`, `deny` y `removeDeny` de roles siguen
atascándose, y así se dirá en la entrega.

---

## 2. ¿Cuántas conexiones apartamos para la reserva? (D-4, propuesta)

**La pregunta.** ¿Te vale una reserva de 2 conexiones por proceso?

**Ejemplo cotidiano.** Cuántas sillas pones en la sala de espera del supervisor sin pasarte del aforo del local. Lo
medido dice que cada persona entra, firma en unos milisegundos y sale, de una en una.

**La medida que lo respalda** (`02-medidas.md`, ejecutado en PostgreSQL 18, MySQL 8.4 y SQLite en fichero):
- Hoy, con tantas escrituras a la vez como conexiones tiene el pool, fallan todas: 503 a los 5 segundos.
- Con una menos, entran todas en 3 a 18 milisegundos.
- Cada escritura pide a la reserva una sola conexión a la vez, para 1 o 2 lecturas cortas.

**Opciones.**
- (a) 2 conexiones. Total por proceso: las del pool + 2.
- (b) 4 conexiones, lo que decía el encargo. No tiene ninguna medida detrás.

**Recomendación: (a), 2.** La implementación tiene una prueba obligatoria de caudal con reserva 2, 4 y 8. Si con 2 la
espera es claramente peor que con 8, o pasa de 1 segundo, sube a 4. Si tampoco vale 4, para y te pregunta.

**La cuenta de aforo.** Procesos × (pool + 2) tiene que caber en el máximo del servidor: 97 conexiones útiles en
PostgreSQL por defecto y 151 en MySQL.

**Si no contestas.** La implementación usa 2 como valor de trabajo, marcado como propuesta, y te trae la medida de
caudal. La opción sale apagada por defecto, así que nadie recibe ese tamaño sin encenderla.

**Lo que no se ha medido.** El caudal real con la reserva (no existe todavía) y el efecto de una red lenta.

---

## 3. ¿Cambiamos el cartel del chasis «caben la mitad del pool»? (D-5, propuesta)

**La pregunta.** ¿Aceptas este texto como nuevo contrato del chasis, para cuando llegue E4?

> Con la reserva encendida, el árbol leído por la transacción de la operación y sin lecturas del chasis por el pool
> general mientras la transacción está abierta, P altas a la vez con un pool de P responden sin ningún error 5xx. Si
> una alta hace k lecturas a la vez por el pool general con su transacción abierta, caben P entre k, y se declara sitio
> por sitio. Conexiones por proceso: pool + reserva, más 1 por proceso que releva la cola de cambios de árbol.

**Ejemplo cotidiano.** Un ascensor que decía «máximo 4 personas» pasa a admitir 8 tras el refuerzo. Antes de cambiar
el cartel hay que pesar a los pasajeros: hoy el chasis hace dos lecturas a la vez en un sitio, y eso todavía no está
medido.

**Opciones.**
- (a) Sí al texto, pero se firma después de que E4 mida cuántas lecturas a la vez hace el chasis.
- (b) Firmarlo ya.
- (c) Dejar el contrato de hoy.

**Recomendación: (a).** El paquete solo no puede prometer el número del chasis.

**Si no contestas.** No pasa nada en E3b: el chasis no se toca aquí. El texto queda en el plan como propuesta para E4.

---

## 4. ¿Aceptas que «una reserva por conexión» (D-13) no se note todavía? (M-1)

**La pregunta.** Firmaste que cada conexión tenga su propia reserva. El panel ha visto que, en esta entrega, todo lo
que va por la reserva vive en la conexión principal, así que solo existirá una reserva. ¿Te vale?

**Ejemplo cotidiano.** Decidiste que cada oficina tenga su ventanilla de supervisor. Resulta que hoy todos los papeles
que firma el supervisor están en la oficina central. La regla se cumple, pero solo hay una ventanilla abierta.

**Por qué.** El único sitio donde otra conexión necesitaría reserva es el proceso que releva la cola de cambios de
árbol. Ese proceso gasta una conexión fija, que no crece con el número de escrituras, y meterlo añade riesgo (podría
aplicar cambios leyendo de otra base).

**Opciones.**
- (a) El relevo queda fuera de E3b. Se documenta «la conexión de la cola necesita pool de 2 o más, y 1 más por proceso
  que releva». Un test comprueba que no se crea ninguna reserva de más.
- (b) Meter el relevo en la reserva en E3b.

**Recomendación: (a).** Analista, auditor y juez coinciden; el tester prefería (b) porque es lo único que se podría
observar en positivo.

**Si no contestas.** Se aplica (a). No amplía el alcance.

---

## 5. ¿El plazo corto también para las consultas normales de permisos? (M-4, segunda parte)

**La pregunta.** Hoy, si el pool está agotado, una consulta de permisos puede esperar hasta 60 segundos por el
catálogo, y el mensaje de error dice «5 segundos». En la reserva eso se arregla seguro. ¿Lo arreglamos también en las
consultas normales, dentro de E3b?

**Ejemplo cotidiano.** Una centralita que dice «le atenderemos en 5 minutos» y te tiene una hora. Arreglarlo es bueno,
pero cambia lo que nota todo el mundo, también quien no ha pedido nada nuevo.

**Opciones.**
- (a) Fuera de E3b, en un parche propio.
- (b) Dentro de E3b.

**Recomendación: (a).** Con (b), quien no encienda la reserva notaría un cambio, y tu condición es que apagada sea
igual que hoy. Los tres panelistas y el juez coinciden.

**Si no contestas.** Se aplica (a).

---

## 6. ¿Entra aquí el caso de contrato que quedó pendiente de E3a? (B2)

**La pregunta.** De E3a quedó sin hacer un caso de contrato para los drivers de terceros. ¿Lo metemos en E3b?

**Opciones.**
- (a) No, entrega aparte.
- (b) Sí, junto con las cuentas de la pregunta 1.

**Recomendación: (a).** Es otro tema y amplía el alcance. El auditor lo metería si firmas la pregunta 1, porque mueve
las mismas cuentas una sola vez; el juez prefiere no juntarlo.

**Si no contestas.** No entra.

---

## Para que lo sepas (no hace falta firma)

- **La renovación del freeze también va por la reserva.** Tu firma dice «solo la autoridad de las escrituras», y
  renovar el freeze lo hace el operador, no una escritura. El panel lo mete igualmente, porque si no, una avalancha de
  consultas podría dejar caducar el freeze y las escrituras entrarían.
- **La reserva no se identifica por un resumen de la configuración**, como decía el encargo, sino por el propio objeto
  de configuración. Dos configuraciones que solo se diferencian en el esquema de trabajo daban el mismo resumen, y la
  barrera se podía leer de otro sitio. Era el único hallazgo ALTO del auditor y queda cerrado en el plan.
- **Dónde no arregla nada E3b:** SQLite (el motor ya pone en fila a los que escriben), los drivers de terceros, y el
  chasis mientras haga dos lecturas a la vez con la transacción abierta (eso es de E4).

## Para recordar, sin reabrir

- **D-8** (README): sigue abierta. El texto propuesto va en el plan marcado «pendiente de D-8». No se ha tocado.
- **D-10** (`CLAUDE.md` del paquete): sigue abierta. El texto propuesto va en el plan marcado «pendiente de D-10». No
  se ha tocado.
