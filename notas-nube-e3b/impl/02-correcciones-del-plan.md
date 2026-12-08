# impl/02 · Correcciones del plan antes de implementar (coordinador)

Fecha: 2026-12-08. Rama `nube/e3b-impl`, creada desde `450a770` (la punta que dice el encargo; `src/` idéntico a
`3564e4c`, comprobado con `git diff --stat` [E]).

El revisor del plan (opus, solo lectura; `impl/01-revision-del-plan.md`) encontró ALTO 4, MEDIO 7 y BAJO 11. Ninguno
obliga a tocar un assert fuera de la lista firmada si se corrige como sigue. Ninguno necesita al dueño. Esta nota
**manda sobre `07-plan-implementacion.md`** donde difieren; las firmas (`10-firmas-2026-12-08.md`) mandan sobre las dos.

Todo lo de abajo es «aplicado sin firma»: son decisiones técnicas del coordinador, no del dueño.

## ALTO

1. **`AUTHORITY_SITES` no gana la fila del helper.** `writeLaneConnection` devuelve un nombre y no llama a
   `authorityClient(`, así que la fila saldría roja con `authorityViolations`, que no se puede tocar. Las reglas de
   derivación (borra `replicas`, `min: 0`, `acquireTimeoutMillis`) y la regla «todo cliente del carril es
   `authorityClient(db, writeLaneConnection(`» van a la propiedad NUEVA `authority.write-lane`. Se aparta de la letra de
   la condición 15 del juez («el helper nuevo entra en `AUTHORITY_SITES`») para cumplir su otra mitad («`authorityViolations`
   no cambia»).
2. **Ningún mutante nuevo apunta a `authority.write-connection`.** La lista de mutantes de cada propiedad es cerrada
   (`tests/guard_surface.spec.ts:1964-1975`), y añadirle ids sería editar una guardia protegida fuera de la firma.
   `authority.freeze-renew-dual`, `authority.freeze-release-dual` y `authority.write-lane-no-mode` se declaran con
   `properties: ['authority.write-lane']`. La lista de `authority.write-connection` en `tests/fixtures/guard_manifest.ts`
   no se edita. (Los tres `find` reescritos de §6.2 sí siguen permitidos: es el sitio que se mueve, no la lista.)
3. **`authority.write-lane` gana tres reglas de fuente** para que mueran sus mutantes de tipo 1: (a) toda llamada al
   freeze desde `src/manager.ts` y `src/relations/manager.ts` pasa `lane`; (b) ningún `transaction` en un sitio del
   freeze ni del carril; (c) la versión y la carga del catálogo del carril se leen con `writeLaneConnection(`.
   `reserve.acquire-le-min` pasa a tipo 2 (lo mata CA-18 por comportamiento).
4. **Las caras del par en el runner publicado** (`src/testing/contract.ts`), fijadas así:
   - En SQLite en memoria, las dos caras afirman lo mismo: encender la opción es 500 `E_AUTHZ_CONFIG` con cero
     sentencias. Así un harness de terceros que corre en `:memory:` no se pone rojo.
   - En sqlite-file, PG y MySQL, la cara `true` usa `harness.transactions ?? lucidContractTransactions()` y el pool de
     `db.primaryConnectionName`; con el pool general agotado y la reserva en `max: 1`, `grant {transaction}` entra.
     Suelta las conexiones tomadas y cierra la reserva en un `finally`.
   - La cara `false` corre sin hook `onWrite`: aviso una vez, catálogo de la escritura por la primaria, barrera por la
     reserva.
   - La clave NO entra en `BOTH_FACES_REQUIRED`.
   - Una cara por nivel, como `experimental`, para que las cuentas suban exactamente +1 (lo que firma A-2). Si al
     implementarlo alguna cuenta sube distinto de +1 o se mueve otro assert, el implementador PARA.

## MEDIO

1. **Sin nombres nuevos en prototipos**, salvo `withWriteAuthorityPool` (su fila de `DB_NOT_FACT_READS` está firmada).
   En managers y driver: solo `#privados` o parámetros nuevos en métodos que ya existen. La derivación al resolver la
   hace una función del módulo `src/shared/write_authority_pool.ts`, llamada desde el provider. En `RelationsManager`
   el carril va en un `#campo`.
2. **Reparto de verdes de C2 corregido.** En C2 solo quedan verdes los subcasos puros o directos sobre
   `writeLaneConnection`: CA-13(c, d), CA-15, CA-18 sin la parte del driver, y la identidad de nombres. CA-10, CA-11
   (barreras), CA-13(a, b) y CA-19(a) llevan `.fails()` hasta C3. Los mutantes de C2 mueren en la guardia llamando al
   helper directamente.
3. **`#resolvedRoles` va por la reserva siempre** (lo que dice §2.9), tenga o no el driver la capacidad. CA-22 corre sin
   hook `onWrite`. El CHANGELOG saca esa línea de «with the capability» y la dice en la cara `false`.
4. **Tests que importan módulos que aún no existen.** Cada fichero de test se escribe en el commit que trae su módulo,
   con el rojo visto en local ANTES de escribir el código y su log guardado en `notas-nube-e3b/impl/`. En C1 solo van
   los tests que no importan nada nuevo (la foto «apagada = hoy», la clave validada sin efecto, la ráfaga de hoy con
   `.fails()`). `npm run typecheck` tiene que estar limpio en cada commit.
5. **Los tests cierran la reserva, no la sueltan** (`db.manager.close(nombre)`, no `release`), y CA-10(e) parte de un
   estado conocido. El paso 4 de §2.5 se queda como está: si el nombre falta, 500 (falla cerrado; lo pide el juez).
6. **Puerta de caudal, ejecutable.** Un tamaño r vale si, en CADA una de las 4 celdas (PG y MySQL × `grant` y `relate`)
   con N = 20, p95(r) ≤ 1,2 × p95(8) y p95(r) < 1000 ms, con las 100 muestras de las 5 repeticiones agrupadas y una
   ráfaga de calentamiento descartada. N = 5 y 10 solo comprueban 0 respuestas 5xx. Un 5xx con un r lo descalifica. Si
   el control de D-7 (`authorize` no empeora más de un 5 % con la opción encendida) falla, se para y se pregunta. D-4 es
   el menor r ∈ {2, 4} que vale; si no vale ninguno, se para y se pregunta. El CHANGELOG lleva una línea con el tamaño
   recomendado y medido.
7. **CA-14 con el árbol en memoria o por la trx** (variante ALS, D-9), dicho en el propio caso.

## BAJO

Se aplican las correcciones que propone el revisor en `impl/01-revision-del-plan.md` (sección «Hallazgos BAJO» y la
tabla de citas que no casan). Las que importan al escribir código:
- un `.fails()` se cuenta como «regression», no como «passed»: las cifras por commit se dan con las dos columnas;
- el defecto de `acquireTimeoutMs` se calcula, no se escribe en el config del consumidor;
- tope de `max`: 32;
- un `catalog` inyectado sin `[WRITE_VIEW]` se trata como driver sin la capacidad (cara `false`);
- C6 sube también `package-lock.json` (solo el campo de versión; sin `npm version`);
- todo mutante nuevo declara `drivers` (y `driversWhy` si toca un fichero compartido);
- las cuentas del plan («27 mutantes») no son un criterio: vale lo que salga, declarado en el informe.

## Lo que no cambia

La lista firmada de asserts (A-2), las 16 condiciones del juez salvo la letra de la 15 en el punto ALTO-1, el orden
C1 a C6 y las puertas.
