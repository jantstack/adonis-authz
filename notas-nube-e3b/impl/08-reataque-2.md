# E3b · segunda ronda de cierre · re-ataque corto de R2 (`7685e93`)

- **Rol:** auditor de seguridad.
- **Modelo:** opus (Claude Opus 5.5).
- **Copia:** `adonis-authz-panel`, en `b1ea2a2`.
- **Marcas:** [E] = lo ejecuté; [L] = lo leí en el código.

## Veredicto

**El MEDIO de `impl/07` está cerrado: sí.** H-1 sigue cerrado.

- No encontré ningún caso en que la reserva lea otra base, otro usuario u otras credenciales que la conexión de escritura
  viva de la primaria. Tampoco ninguno en que falle abierta.
- Queda el límite que ya está declarado: `pool.afterCreate` mutado en el sitio. Su efecto existe y lo clasifico BAJO.

**Recuento: 0 CRÍTICO, 0 ALTO, 0 MEDIO, 3 BAJO.** Ningún hallazgo es GRAVE en el sentido del dueño.

## 1 · El escenario del MEDIO, repetido [E]

Montaje, en PG y en MySQL:

- La primaria propia está conectada a una base congelada.
- Su config se muta en el sitio, sin `patch()`, para que apunte a una base libre.
- Después se derivan dos reservas: `max: 2` y `max: 3`.

Variantes y resultado:

| Variante | PG | MySQL |
|---|---|---|
| `connection` reasignado | Las dos reservas leen la base congelada, igual que la primaria viva | Igual |
| Campo anidado mutado | Igual | Igual |
| Conexión por cadena/URL | Igual | Igual |
| `replicas`, con `write` mutado | La reserva sigue al `write` vivo y no a la réplica de lectura | Igual |

En todos los casos:

- `freezeStatus()` ve el freeze con la opción apagada y con la encendida.
- `grant` con `{ transaction }` da `E_AUTHZ_FROZEN` en las dos caras.

En sqlite-file solo lancé CA-10(g), y pasó [E].

## 2 · ¿La reserva usa la misma base y las mismas credenciales que la primaria viva?

- **Objeto, cadena y `replicas.write`:** sí [E], en PG y MySQL.
- **Conexión por función:** no lo pude ejecutar [❓]. Con esta versión de Lucid, una primaria con `connection` función no
  llega a conectar, ni en PG ni en MySQL: el fallo es de la primaria misma, antes de que intervenga el paquete.
  - [L] La reserva usa la función que Lucid pasó al knex al conectar, no la del nodo, que pudo reasignarse.
  - [L] Una función cuyo resultado cambia con el tiempo apunta a donde diga en cada conexión nueva, también en la
    primaria. Eso es así por diseño y no es nuevo.
- **TLS y `ssl`** [L]: knex copia preservando las instancias, y la copia del paquete conserva por referencia `Buffer` e
  instancias. Los certificados son los mismos que en la primaria.
- **`searchPath`** [L]: se toma de la raíz que Lucid copió al conectar. Si el nodo reasigna `searchPath` después, la
  reserva conserva el valor viejo, igual que la primaria.

## 3 · La contraseña recuperada

- [E] En la config de la reserva registrada en Lucid, la contraseña queda como propiedad **enumerable**, mientras que en
  knex era oculta.
- Es la misma exposición que ya tiene el origen:
  - Con conexión por objeto, la config del origen la tiene igual de enumerable.
  - Con URL, la contraseña pasa de ir dentro de la cadena a ir en un campo. Quien vuelque `manager.connections` la veía
    antes y la ve ahora.
- [L] Ningún mensaje del paquete incluye la config: solo nombres de conexión y de cliente. Lucid solo registra el nombre.
- [E] Se quita el `log` de Lucid, y `debug` queda como lo puso el consumidor. Cuando la reserva conecta, knex la vuelve a
  ocultar.
- No se vio el valor en ningún momento.
- **BAJO (higiene):** se podría dejar no enumerable también en la config de la reserva.

## 4 · Internos de knex y Lucid [L]

- `ConnectionContract.client?: Knex` está en los tipos públicos de Lucid.
- `Client.config` y `Client.connectionSettings` están declarados en los tipos públicos de knex. Se llega a ellos por
  `knex.client`, que en los tipos es `any`.
- La contraseña oculta es un detalle de implementación de knex. Si knex deja de ocultarla, se copia por la vía normal; si
  la quita, la reserva conectaría sin contraseña y fallaría la autenticación. En ambos casos falla cerrado.
- Si esa forma cambia (falta `config` o falta `connectionSettings`): 500 `E_AUTHZ_CONFIG` [L], sin volver nunca a
  `node.config`. Falla cerrado.
- **BAJO (no es nuevo):** con un pool externo de knex (`connectionPool`), los ajustes de conexión de knex quedan vacíos y
  la raíz lleva el mismo pool externo [L]. La reserva compartiría el pool general: la misma base, pero sin aislamiento.
  Antes de R2 pasaba igual.

## 5 · El límite declarado: `pool` compartido · BAJO [E]

- Montaje en PG y MySQL:
  - La primaria tiene un `afterCreate` que marca la sesión.
  - Después de conectar, se reasigna `pool.afterCreate` en el mismo objeto `pool`, sin `patch()`.
  - Una reserva derivada después ejecuta el **nuevo** `afterCreate`; la primaria sigue con el viejo.
- Efecto [L]: si ese `afterCreate` fija el `search_path`, la reserva podría leer las tablas de autorización de otro
  esquema.
- Por qué BAJO:
  - Hace falta mutar en el sitio, sin `patch()`, un hook del pool, lo que es todavía más raro que el MEDIO anterior.
  - Solo cambia la base leída si el consumidor tiene tablas de autorización en varios esquemas y las elige por hook.
  - No toca host, base ni credenciales.
  - Con `replicas`, Lucid crea un `pool` nuevo al conectar y el caso no se da [L].
- Mitigación mínima: copiar también `pool`, de forma superficial, en la instantánea viva. Como los hooks son funciones y
  se copian por referencia, eso basta.

## 6 · H-1, «apagada» y alcance

- **CA-10(f)** (mismo objeto mutado + `patch()`): verde en PG [E].
- **Opción apagada** [L]: `writeLaneConnection(undefined)` retorna antes de conectar o derivar nada, y la derivación al
  resolver el provider sale si no hay opción.
- **`git diff a311853..b1ea2a2 --stat`:**
  - Solo cambian `src/shared/write_authority_pool.ts`, tests, fixtures de mutantes y notas.
  - Hay una única línea borrada y no es de tests: los asserts existentes siguen igual.
  - No se tocan README, CLAUDE.md, OpenFGA, `package.json` ni la versión.

## 7 · Mutante a mano [E, PG]

- Devolví la derivación a `node.config` y CA-10(g) se puso en rojo: con la opción encendida, `grant` da
  `E_AUTHZ_BACKEND_UNAVAILABLE` en vez de `E_AUTHZ_FROZEN`.
- Restaurado, vuelve a verde.

## No lanzado

- La conexión por función, que la primaria misma no soporta.
- Mis escenarios en sqlite-file: allí solo lancé CA-10(g).
- La suite entera.
- El runner de mutantes.
- OpenFGA.
- El pool externo (`connectionPool`), que solo se analizó leyendo el código.

## Estado

- **Copia limpia:** `git status` vacío; `src` idéntico al original tras restaurar el mutante; test temporal borrado.
- **`ps`:** ningún proceso `node`.
- **PG:** solo queda la base `authz_panel`.
- **MySQL:** quedan `authz_panel` y `authz_panel_70e9ba26`. Esta última tiene tablas creadas a las 00:09 UTC, antes de mis
  corridas (~01:55), así que no es mía y no la toqué.
