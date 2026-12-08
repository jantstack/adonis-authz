# 09 · Entrega de E3b (solo el panel de diseño)

> **Actualización 2026-12-08:** José firmó A-2 y pidió aplicar la recomendación en D-4 y D-5. El texto literal y lo
> que cambia están en `10-firmas-2026-12-08.md`, que manda sobre el estado que figura abajo.

Fecha: 2026-12-08. Rama `nube/e3b-diseno`, creada desde `nube/replicas` en `3564e4c`. Sin implementar, sin publicar,
sin tags, sin fusiones, sin PR. El árbol commiteado solo cambia en `notas-nube-e3b/` (comprobado con
`git diff --stat 3564e4c HEAD` fuera de esa carpeta: vacío).

Marcas: **[E]** ejecutado en esta sesión; **[L]** leído en el código, sin ejecutar.

## La ráfaga de hoy [E]

Medida en SQLite en fichero, PostgreSQL 18 y MySQL 8.4, con `grant`, `relate` y `scopes.attached`, todos con
`{ transaction }` (`02-medidas.md`).

- **Con tantas escrituras a la vez como conexiones tiene el pool, se atasca.** Probado con pool 2, 4 y 5. En PostgreSQL
  y MySQL fallan todas.
- **Con una menos, entran todas** en 3 a 18 milisegundos.
- **El error es siempre el mismo:** 503 `E_AUTHZ_BACKEND_TIMEOUT` en la lectura de la barrera del freeze, al plazo del
  freeze (unos 5 segundos por defecto, 1 segundo si se declara 1).
- **Cada operación pide una sola conexión extra a la vez.** `relate` y `attached` piden la barrera; `grant` pide la
  barrera y la versión del catálogo.
- **El catálogo y el árbol no tienen plazo propio.** Si la barrera pasa y otra petición se lleva la conexión libre, la
  lectura del catálogo espera 60 segundos, y el mensaje de error dice «5000 ms».
- **En SQLite en fichero** las escrituras a la vez chocan entre sí por el bloqueo del propio motor, con pool de sobra o
  sin él. Ahí la reserva no puede prometer escrituras simultáneas.

## El plan, en cinco líneas

Está en `07-plan-implementacion.md` (24 criterios de aceptación, 6 commits, 16 condiciones que no se negocian).

1. Una opción nueva, `writeAuthorityPool: { max, acquireTimeoutMs? }`, apagada por defecto, en la 2.5.3. Apagada, el
   paquete se comporta igual que hoy, y un test lo fija con una foto de las sentencias sacada antes de tocar el código.
2. Encendida, aparta unas pocas conexiones de la base principal. Por ellas van todas las sentencias del freeze
   (barrera, tomar, renovar y soltar) y el catálogo que leen `grant`, `revoke`, `deny` y `removeDeny`.
3. Las consultas normales de permisos (`authorize`, `list*`) nunca pasan por la reserva, y un test lo comprueba en las
   dos direcciones. El árbol tampoco: lo lee la transacción del consumidor (D-9).
4. La reserva se reconoce por el propio objeto de configuración, no por un resumen. Si falla, la respuesta es siempre un
   500 o un 503: nunca sigue por el pool general ni por la transacción del que escribe.
5. Sin tu firma de la pregunta 1, la implementación hace los commits C1 a C4 y para: arregla relaciones y cambios de
   árbol, pero no `grant`, `revoke`, `deny` ni `removeDeny`.

## El panel

| Papel | Modelo | Fichero | Hallazgos |
|---|---|---|---|
| Revisor del encargo | opus | `01-revision-del-encargo.md` | ALTO 4 · MEDIO 7 · BAJO 7 |
| Medidas | opus | `02-medidas.md` | — |
| Analista | opus | `03-analista.md`, `07-plan-implementacion.md` | — |
| Auditor de seguridad | opus | `04-auditor.md` | CRÍTICO 0 · ALTO 1 · MEDIO 6 · BAJO 10 |
| Tester de contrato | opus | `05-tester.md` | CRÍTICO 0 · ALTO 4 · MEDIO 10 · BAJO 9 |
| Juez | opus | `06-juez.md` | Nota 80/100 |

El coordinador de la sesión corrió en fable; todos los subagentes en opus, sin fable y sin haiku (no hizo falta ninguna
búsqueda aparte).

- **El ALTO del auditor:** reconocer la reserva por un resumen de la configuración no distingue dos configuraciones que
  solo cambian en el esquema de trabajo, así que la barrera se podía leer de otra base y una escritura entraría
  congelada. Lo comprobó ejecutando el resumen fuera del repo [E]. El plan lo cierra (punto 4 de arriba).
- **Los cuatro ALTO del tester:** la capacidad nueva obliga a mover cuentas de tests (pregunta 1); faltaba el test de
  que `authorize` nunca pasa por la reserva; la ráfaga no se puede montar en SQLite tal como estaba escrita; y los
  mutantes nuevos no morían en la pasada de SQLite en memoria. Los cuatro están resueltos en el plan.
- **El juez**, a «¿este plan resuelve lo que el acta pretendía?»: **sí, en PostgreSQL y MySQL**, sin perder el freeze,
  con cuatro condiciones del lado del consumidor: que lea el árbol por su transacción (D-9), que no haga lecturas por el
  pool general con la transacción abierta, que pase `{ transaction }` y que su hook `onWrite` no lea por `db`. **No lo
  resuelve** en SQLite, en drivers de terceros, en openfga ni en el relevo de la cola de cambios de árbol.
- La nota del plan literal del encargo (§7) era 50,5; la del analista sin injertos, 69.

Nada de lo del panel está ejecutado contra una reserva real, porque no existe: el diseño es [L] y las medidas de hoy
son [E].

## Aplicado sin firma

No hubo ninguna respuesta tuya durante la sesión; no se te preguntó nada que bloqueara.

- **Del revisor**, al encargo antes del panel (lista completa en `01-revision-del-encargo.md`, sección 6):
  - la condición del catálogo queda solo como «promesa por cliente» (la alternativa `freshView()` no funcionaba);
  - todo el SQL del freeze por la reserva pasa de «recomendado» a condición;
  - el test de «una reserva por conexión» se reformula, porque la barrera siempre lee la base principal;
  - el test de «dos apps en un proceso» se sustituye por otros que sí se pueden montar.
- **Del juez, desviaciones respecto a §7** (lista en `06-juez.md`, sección 7):
  - identidad de la reserva por referencia en vez de por resumen;
  - tras un `patch()` de la conexión, la reserva se vuelve a derivar en vez de dar 500;
  - la capacidad va solo en roles, no en relaciones;
  - el plazo de espera de la reserva es menor que el de la lectura (por defecto, el 80 %).
- **Del coordinador**, sobre los cuatro huecos que encontró el analista al cerrar (`07-plan-implementacion.md`, «Para el
  coordinador»): aceptadas sus cuatro salidas, y una fila de clasificación de la guardia se añade a la pregunta 1 por
  prudencia.
- **Nombres** (decisión técnica del panel): opción y capacidad `writeAuthorityPool`.
- **Un detalle de método:** el cuerpo de cada papel no se pegó dentro del prompt; cada agente lo leyó de un fichero con
  el texto literal del anexo, como primera instrucción.

**No aplicado, porque amplía el alcance** (va a preguntas): mover las cuentas de tests (A-2), meter el relevo en la
reserva (M-1), el plazo en el catálogo de `authorize` (M-4) y el caso pendiente de E3a (B2).

## Las preguntas, por orden de importancia

Están una a una en `08-preguntas-jose.md`.

1. **A-2:** ¿dejas subir en 1 unas cuentas de tests, con la lista exacta? Recomendado: sí. Es la única que cambia lo que
   entrega la implementación.
2. **D-4 (propuesta):** reserva de 2 conexiones, no 4. Total por proceso: pool + 2.
3. **D-5 (propuesta):** el texto nuevo del contrato del chasis, firmado después de que E4 mida.
4. **M-1 / D-13:** el relevo queda fuera; «una reserva por conexión» se cumple pero aún no se nota.
5. **M-4:** el plazo corto en las consultas normales, fuera de E3b.
6. **B2 de E3a:** fuera de E3b.

D-8 (README) y D-10 (`CLAUDE.md`) siguen abiertas y no se han tocado; el texto propuesto va en el plan, marcado.

## Medido y por medir

**Medido [E]:**
- La línea base de las cuatro suites, todas en verde: `:memory:` 2371, SQLite en fichero 2395, PostgreSQL 2518,
  MySQL 2543 (`00-partida.md`). Cuadra con E3a; el caso P13, que allí vencía el plazo, aquí pasó.
- La ráfaga de hoy y las conexiones por operación, en los tres motores.
- Los topes de conexiones de los contenedores: 97 útiles en PostgreSQL 18 y 151 en MySQL 8.4.

**Por medir:**
- **El caudal con reserva 2, 4 y 8:** no se puede sin la reserva. Es puerta obligatoria de la implementación, con un
  umbral único (`07-plan-implementacion.md`, sección 6).
- **El chasis** (registro, alta de empresa, invitación): no estaba en la sesión. Queda para E4, incluido cuántas
  lecturas a la vez hace con la transacción abierta.
- La ráfaga con un freeze vivo; `revoke`, `deny`, `removeDeny`, `moved`, `detached` y `unrelate`; el hook `onWrite`; el
  relevo de la cola; réplicas; `beginGlobalTransaction`. Leídos, no ejecutados.
- Nada de openfga: no se levantó. El `cutover-runbook` queda para ti antes de publicar.
- El efecto de una red lenta sobre el tamaño de la reserva.

## Estado al terminar

- Ningún proceso de tests vivo (`ps`) [E]. Los contenedores de PostgreSQL y MySQL de la sesión, borrados [E].
- El fichero de prueba temporal de las medidas se borró de `tests/`; su copia y sus salidas están en `medidas/`.
- `src/`, `tests/`, `package.json`, `package-lock.json`, `CHANGELOG.md`, `README.md` y `CLAUDE.md`: sin cambios.

## Hash final

El commit que añade esta nota es la punta de `nube/e3b-diseno`; el anterior es `fc90f28` (plan y preguntas). El hash
exacto de la punta va en el mensaje final de la sesión, porque una nota no puede contener el hash de su propio commit.
