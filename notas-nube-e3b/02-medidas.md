# 02 · Medidas antes del panel (fase 2 de E3b)

- **Papel:** agente de medidas (fase 2). Solo mide el comportamiento de HOY; no implementa E3b ni toca `src/`.
- **Modelo:** opus (Claude Opus 5.5, `claude-opus-5-5`).
- **Punta de código:** `3564e4c` (2.5.2), rama `nube/e3b-diseno` (HEAD `51d58b6`, solo notas encima).
- **Fecha:** 2026-12-08.
- **Entorno:** Node 24 (`/opt/node24/bin`), PG 18 (contenedor `pg18`) y MySQL 8.4 (`mysql84`) locales, knex 3.3.0,
  Lucid 22.4.2. Sin OpenFGA. Ni `SET GLOBAL` ni `max_connections` tocados.
- **Cómo:** un único fichero temporal `tests/zz_e3b_medida.spec.ts` (ya borrado; copia en
  `medidas/zz_e3b_medida.spec.ts.txt`), ejecutado UNO cada vez, en primer plano y con `timeout`:
  `TEST_DB=<motor> E3B_PLAN=<plan> [E3B_OPS=…] timeout 300 node --import @poppinss/ts-exec bin/test.ts --files tests/zz_e3b_medida.spec.ts`.
  - El pool se fija parcheando la conexión primaria del `db` global (`db.manager.patch('primary', {...config, pool: {min: 0, max: P}})`
    + `connect`), conservando el resto de la config; al final se restaura.
  - Conexiones: evento `query` de knex (`__knexUid`, `__knexTxId`) + eventos `acquireSuccess`/`release` de tarn.
  - Latch de la ráfaga: las N `db.transaction()` se abren y hacen `select 1` (conexión ya tomada) ANTES de que ninguna llame
    al motor; luego `Promise.all` de las N escrituras; cada «petición» hace `rollback` al terminar su escritura (como una app
    que responde). Tras `freezeTimeoutMs + 3 s` sin terminar se sueltan todas (no hizo falta en ningún caso).
  - Árboles: `mem` (`memoryScopeTree`, no toca la base); `db` (`hierarchicalScopeResolver` sobre `demo_scopes`, leyendo por
    `db`, como `sqlScopeTree`); `als` (el mismo resolutor leyendo por la trx del llamante, que el TEST mete en un
    `AsyncLocalStorage` con `als.run(trx, () => manager.grant(...))`; es la receta D-9 hecha en el test, sin tocar `src/`).
  - Catálogo: `warm` (memo cargado antes, `revalidate: 'always'`), `cold` (driver nuevo, sin memo: hay que cargarlo) y, solo
    en la medida 2, `every` (`catalogRevalidate: { everyMs: 600000 }`, memo cargado).
  - `grant` = `AuthorizationManager` + `DatabaseAuthorizationDriver` real; `relate` = `RelationsManager` +
    `DatabaseRelationsDriver` real (`transactionalWrites: true`); `scopes.attached` = manager con `sqlScopeOutbox()`
    (`requireTransaction` por defecto), encolado por la trx. Sin hook `onWrite`, sin `requireWithin`.

Marcas: **[E]** ejecutado (con plan y motor; el `.log` está en `medidas/`); **[L]** deducido leyendo código.

---

## 1. La ráfaga hoy: pool P, N trx abiertas a la vez, N escrituras con `{ transaction }`

### 1.1 Resultado por operación × motor × N/P [E]

`freezeTimeoutMs = 1000` declarado (plan `burst`), salvo la fila «5000» (plan `freeze5s`, el valor por defecto). P ∈ {2, 4, 5};
5 es el `max` por defecto del harness (`pool: { min: 2, max: 5 }`). Cada celda agrupa los árboles `mem`/`db`/`als` y, en
`grant`, catálogo `warm`/`cold`: **no cambian nada en la ráfaga** (ver 1.2).

| Op | Motor | N = P−1 (P=2,4,5) | N = P (P=2,4,5) | Error exacto con N = P |
|---|---|---|---|---|
| grant | PG | entra: N/N ok en 7-15 ms | **se atasca**: 0/N ok, todas a 999-1002 ms | `AuthorizationBackendTimeoutError`, `code E_AUTHZ_BACKEND_TIMEOUT`, `status 503`, «El backend de autorización 'database' no respondió en 1000 ms (freeze.read)» |
| grant | MySQL | entra: N/N ok en 4-8 ms | **se atasca**: 0/N ok, a 999-1002 ms | ídem (`freeze.read`) |
| grant | sqlite-file | 1 ok; el resto 503 `E_AUTHZ_BACKEND_UNAVAILABLE` (`grant.insert`, causa `SqliteError SQLITE_BUSY … database is locked`) a 3-10 ms; con P=2, N=1 entra | 1 × `E_AUTHZ_BACKEND_TIMEOUT` (`freeze.read`) a ~1000 ms; luego 1-2 ok y el resto `SQLITE_BUSY` a ~1004 ms | ver 1.3 |
| relate | PG | entra: N/N ok en 10-12 ms | **se atasca**: 0/N, 1001-1002 ms | `AuthorizationBackendTimeoutError`, `E_AUTHZ_BACKEND_TIMEOUT`, 503, «El backend de autorización 'relations' no respondió en 1000 ms (freeze.read)» |
| relate | MySQL | entra: N/N ok en 5-6 ms | **se atasca**: 0/N, 1001-1002 ms | ídem |
| relate | sqlite-file | 2 ok; resto `SQLITE_BUSY` (`relate`/insert) a 4-7 ms | 1 × `E_AUTHZ_BACKEND_TIMEOUT` a ~1000 ms; luego ok/`SQLITE_BUSY` | ver 1.3 |
| attached | PG | entra: N/N ok en 5-18 ms | **se atasca**: 0/N, 1000-1001 ms | `AuthorizationBackendTimeoutError`, `E_AUTHZ_BACKEND_TIMEOUT`, 503, «… 'database' no respondió en 1000 ms (freeze.read)» |
| attached | MySQL | entra: N/N ok en 3-7 ms | **se atasca**: 0/N, 999-1002 ms | ídem |
| attached | sqlite-file | árbol `mem`/`db`: 2 ok a **~5010 ms** y `SQLITE_BUSY` a ~5011 ms (P=5,N=4: hasta 10021 ms); árbol `als`: ok/`SQLITE_BUSY` a 3-4 ms | 1 × `E_AUTHZ_BACKEND_TIMEOUT` a ~1000 ms; luego ok/`SQLITE_BUSY` a 6-11 s (`mem`/`db`) o ~1003 ms (`als`) | ver 1.3 |
| las tres, **P=N=2, `freezeTimeoutMs` por defecto** | PG / MySQL | — | 0/2 a **5001-5002 ms** | `E_AUTHZ_BACKEND_TIMEOUT`, 503, «… no respondió en 5000 ms (freeze.read)» |
| ídem | sqlite-file | — | 1 × 503 a 5001-5002 ms, la otra ok a 5004-5005 ms | ídem |

Logs: `burst.{grant,relate,attached}.{pg,mysql,sqlite-file}.log`, `freeze5s.{pg,mysql,sqlite-file}.log`,
`burst.causa-sqlite.sqlite-file.log` (la causa `SQLITE_BUSY` con su texto).

**Lectura:**
- **El umbral es exacto: N ≤ P−1 entra, N = P se atasca**, en las tres operaciones, en PG y MySQL, con P = 2, 4 y 5 [E].
  Con k = 1 (medida 2) la regla N·k da `P > N`, y eso es lo observado.
- **Lo que sale con N = P es siempre la barrera**: 503 `E_AUTHZ_BACKEND_TIMEOUT` con `operation = freeze.read`, a
  `freezeTimeoutMs` (1000 → ~1000 ms; 5000 por defecto → ~5001 ms). **Nunca** la espera de 60 s del pool en la ráfaga, porque
  la barrera es la PRIMERA lectura fuera de la trx y es la única con `withDeadline` [E: la secuencia de sentencias de la
  medida 2; L: `src/freeze.ts:117-123`].
- Tras el 503, la lectura de la barrera sigue en la cola de tarn (`withDeadline` solo corre la carrera, no cancela el
  `acquire`); cuando la app hace `rollback`, el pool se vacía en ~50 ms (`drain` del log) [E]. Si la app NO soltara su trx
  tras el 503, esa petición encolada esperaría hasta el `acquireConnectionTimeout` (60 s) [L, knex].
- El catálogo `cold` y el árbol `db` no se llegan a leer en la ráfaga N = P: la barrera corta antes [E: mismos tiempos y mismo
  error en `warm`/`cold` y en `mem`/`db`/`als`].

### 1.2 Lo que pide el árbol frente a lo que piden barrera y catálogo (plan `robo`) [E]

Para ver la lectura que va DETRÁS de la barrera, un escenario aparte: pool 2, una trx del llamante abierta, y en el evento
`query-response` de la barrera el test toma síncronamente (`pool.acquire()` de tarn) la conexión que la barrera suelta, como
haría otra petición concurrente. La operación sigue y su siguiente lectura fuera de la trx espera al pool.
`acquireConnectionTimeout` declarado a 3000 ms (`robo3s.*.log`) y por defecto (`robo60s.*.log`, solo `grant mem warm`).

| Op (árbol, catálogo) | Siguiente lectura fuera de la trx | Resultado (igual en sqlite-file, PG, MySQL) |
|---|---|---|
| grant (mem, warm) | `catalog.version` | **3002-3025 ms** con acquire 3000; **60013 / 60025 / 60020 ms** (sqlite-file / PG / MySQL) con el de por defecto. `AuthorizationBackendTimeoutError`, `E_AUTHZ_BACKEND_TIMEOUT`, 503, texto «no respondió en **5000** ms (catalog.version)», causa `KnexTimeoutError: … The pool is probably full. Are you missing a .transacting(trx) call?` |
| grant (mem, cold) | `catalog.version` (primera sentencia de la carga) | 3003-3007 ms, el mismo error |
| grant (db, warm) | el árbol (`demo_scopes` por `db`) | 3003-3007 ms, `ScopeResolverError`, `E_AUTHZ_RESOLVER_FAILED`, 503, «El resolutor de ancestros de scopes falló (grant)», causa `KnexTimeoutError` |
| grant (als, warm) | el árbol va por la trx (1 sentencia, entra); luego `catalog.version` | 3002-3009 ms, el error de `catalog.version` |
| relate (mem) | ninguna | **entra** (4-12 ms) |
| attached (mem) | ninguna | **entra** (2-8 ms) |
| attached (db) | el árbol (padre por `db`) | 3002-3007 ms, `E_AUTHZ_RESOLVER_FAILED`, 503 |
| attached (als) | ninguna (las 2 lecturas del árbol van por la trx) | **entra** (1-10 ms) |

**Lectura:**
- **El catálogo no tiene plazo total**: con el pool agotado, `catalog.version` espera el `acquireConnectionTimeout` de knex,
  60 s por defecto, medido en los tres motores [E]. Memo cargado o no da igual con `revalidate: 'always'`: en los dos casos la
  primera sentencia es la versión [E].
- **El texto del error miente sobre el plazo** [E]: dice «no respondió en 5000 ms» (el `timeoutMs` de `guardSql`) cuando la
  espera real fue de 3000 o 60000 ms. Hallazgo BAJO, para el panel (lo arregla el `withDeadline` del catálogo de M-4).
- **El árbol del consumidor leído por `db` tampoco tiene plazo del paquete**: 503 `E_AUTHZ_RESOLVER_FAILED` a lo que dure el
  `acquire` (3 s declarado aquí; 60 s por defecto, [L] por el mismo mecanismo: no lo ejecuté con 60 s para el árbol).
- **Con el árbol por la trx (D-9, `als`)**: en `relate` y `attached` lo ÚNICO que queda fuera de la trx es la barrera; en
  `grant` quedan la barrera **y el catálogo** (versión, más la carga si no hay memo). Es decir, para `grant`/`revoke`/`deny`
  la reserva tiene que cubrir barrera + catálogo; para `relate` y `scopes.*` basta la barrera.
- **Árbol vs. barrera/catálogo en número de sentencias** (medida 2): el árbol `db` añade 1 lectura en `grant` y 2 en
  `attached` (padre + hijo, cadena de profundidad 1; crece con la profundidad [L]); barrera = 1 siempre; catálogo = 1 con
  memo (`always`), 4 sin memo, 0 con `everyMs` dentro de la ventana.

### 1.3 SQLite en fichero: lo que se ve no es el pool sino el escritor único [E]

- **Escrituras concurrentes en trx distintas chocan con el bloqueo de escritura de SQLite**, con reserva o sin ella:
  - `grant` y `relate` (leen por la trx antes de insertar): el segundo escritor recibe `SQLITE_BUSY` («database is locked»)
    **al instante** (3-10 ms), clasificado como 503 `E_AUTHZ_BACKEND_UNAVAILABLE` (`grant.insert`).
  - `attached` con árbol `mem`/`db` (inserta sin haber leído por la trx): el segundo escritor espera el `busy timeout` de
    better-sqlite3 (**~5000 ms**, y es síncrono: bloquea el event loop) y luego `SQLITE_BUSY`; con P=5, N=4 la última
    termina a ~10 s. Con árbol `als` (lee `demo_scopes` por la trx antes de insertar) el choque es instantáneo, como en `grant`.
    [L] El 5000 es el `timeout` por defecto de better-sqlite3; no lo comprobé en su código.
- Con N = P solo UNA operación sale por la barrera (503 a ~1000 ms): su `rollback` es síncrono en better-sqlite3 y libera la
  conexión dentro de las microtareas, antes de que venzan los demás temporizadores de `withDeadline`. Es un artefacto del
  driver síncrono [E el resultado; L la causa]. En PG/MySQL caen las N.
- Consecuencia para los tests de E3b [L]: en sqlite-file la ráfaga «N escrituras a la vez sin 5xx» **no puede pasar** aunque
  haya reserva, porque el motor serializa a los escritores; el criterio en sqlite-file tiene que ser «la barrera no cae por
  pool» (o escrituras que se confirman en serie), no «0 errores».

---

## 2. Conexiones distintas y máximo simultáneo por operación (plan `conns`) [E]

Pool 5, UNA trx del llamante abierta, UNA operación. «Fuera» = sentencias en una conexión distinta de la de la trx
(`__knexUid` ≠ el de la trx). k = máximo de conexiones fuera de la trx tomadas A LA VEZ (eventos de tarn). Idéntico en
sqlite-file, PG y MySQL (`conns.{sqlite-file,pg,mysql}.log`); solo cambian los tiempos (2-4 ms sqlite-file, 4-7 ms MySQL,
10-17 ms PG).

| Operación (árbol, catálogo) | Por la trx del llamante | Fuera: sentencias, en orden | Conexiones distintas fuera | k |
|---|---|---|---|---|
| grant (mem, warm) | find + insert | 1 barrera `freeze_reason…` → 2 `select version` | 1 | **1** |
| grant (mem, cold) | find + insert | barrera → `version` → `authz_permissions` → `authz_roles` → `authz_role_permissions` (5) | 1 | **1** |
| grant (mem, `everyMs`) | find + insert | barrera (1) | 1 | **1** |
| grant (db, warm) | find + insert | barrera → `demo_scopes` (árbol) → `version` (3) | 1 | **1** |
| grant (als, warm) | `demo_scopes` + find + insert | barrera → `version` (2) | 1 | **1** |
| relate | find + insert | barrera (1) | 1 | **1** |
| attached (mem) | insert en `authz_scope_outbox` | barrera (1) | 1 | **1** |
| attached (db) | insert en la outbox | barrera → `demo_scopes` → `demo_scopes` (3) | 1 | **1** |
| attached (als) | 2 × `demo_scopes` + insert | barrera (1) | 1 | **1** |
| **sin `{ transaction }`** dentro de una trx abierta: grant (mem) | nada | barrera → `version` → find → insert (4) | 1 | **1** |
| ídem grant (db) | nada | barrera → `demo_scopes` → `version` → find → insert (5) | 1 | **1** |
| ídem relate | nada | barrera → `BEGIN` → find → insert → `COMMIT` (5; `relate` sin trx abre la suya) | 1 | **1** |

**Lectura:**
- **k = 1 en todas** [E]: el paquete hace sus lecturas fuera de la trx en serie, nunca dos a la vez. No hay `Promise.all` en
  estos caminos. Con el paquete solo, la regla es `pool.max > N` (N+1), y lo confirma la ráfaga (1.1).
- **Ninguna lectura de autoridad fue por la trx del llamante** [E]: barrera y catálogo salieron siempre por un `__knexUid`
  distinto del de la trx, en los tres motores. Lo único que va por la trx es la escritura, su «¿ya existe?» y, con `als`, el
  árbol del consumidor (que lo pone el TEST, no el paquete). No vi ninguna escritura congelada ni un bypass del freeze; esta
  sesión no midió la ráfaga con un freeze vivo.
- «Conexiones distintas» = 1 porque el pool reutiliza la misma conexión para las lecturas en serie; lo que importa para D-4
  es k (simultáneas), no el número de sockets físicos.
- Una escritura **sin** `{ transaction }` dentro de una trx abierta tiene la misma k = 1 pero mete fuera también la escritura
  (y en `relate`, su propia trx): con N de esas a la vez la cuenta es la misma (`pool.max > N`), pero ya no es solo autoridad
  lo que pide al pool.

---

## 3. Qué implica para D-4 (tamaño de la reserva), SIN decidirlo

- **Lo que la reserva tendría que servir por escritura** [E]: `relate`/`scopes.*` → 1 lectura (barrera). `grant` y compañía →
  barrera + versión del catálogo (2), o 5 si toca cargar, o 1 con `everyMs` dentro de la ventana. El árbol no, con D-9
  (verificado con `als`: no añade nada fuera de la trx). Cada lectura dura 1-2 ms en local (sqlite-file/MySQL) y algo más en
  PG; con red real será la latencia de ida y vuelta [L].
- **k = 1** por operación [E], así que una reserva de tamaño r atiende a N escritores concurrentes **en cola**, sin interbloqueo,
  siempre que nada retenga una conexión de la reserva y pida otra (condición 6 de §7; no hay `Promise.all` hoy) [L]. Con
  r ≥ 1 la corrección está; r gobierna la latencia de la ráfaga: con r < N, la cola es de ⌈N/r⌉ tandas de 2 lecturas cortas.
- **El plazo es lo que decide si la cola duele** [E+L]: la barrera ya tiene `withDeadline` (`freezeTimeoutMs`, 5 s); el
  catálogo no (60 s medidos). Con la reserva, el `acquireTimeoutMillis` corto de la reserva y el `withDeadline` del catálogo
  (M-4) son los que convierten una cola larga en un 503 rápido.
- **Lo que NO puedo decir sin la reserva**: el caudal con r = 2, 4, 8 (no existe la reserva); el k del chasis (sus
  `Promise.all`, k = 2 según el encargo, no medido aquí); el efecto de la latencia de red. Pasa al plan como medida obligatoria.
- Para la regla de README/D-5 [E]: hoy, con el paquete solo y árbol en memoria o por la trx, **P escrituras con `{ transaction }`
  a la vez necesitan pool ≥ P+1**; con P se cae el 100 % (PG/MySQL) a `freezeTimeoutMs`.

---

## 4. Lo no medido y por qué

- **`:memory:`**: no se ejecutó. Parchear la conexión destruye la base en memoria; el caso pool 1 ya lo cubre
  `tests/freeze.spec.ts` (503 a `freezeTimeoutMs`, «L-1 … pool 1»), que no volví a correr.
- **El árbol leído por `db` con el `acquireConnectionTimeout` por defecto**: solo con 3 s declarados. Que sean 60 s es [L]
  (mismo mecanismo que el catálogo, medido a 60 s).
- **La ráfaga con un freeze vivo** (que el freeze sigue mandando): fuera de lo pedido; no medido.
- **`revoke`, `deny`, `removeDeny`, `moved`, `detached`, `unrelate`**: no medidos; por lectura de código [L] siguen el mismo
  patrón (barrera → árbol → catálogo; `revoke` usa `freshView`).
- **Hook `onWrite`** (`#resolvedRoles`, árbol + catálogo) y `requireWithin` (`#assertWithin`): no configurados; no medidos.
- **El relevo de la outbox (lease)**, D-13 con conexión propia, réplicas, `beginGlobalTransaction`: no medidos.
- **Chasis** (registro, alta de empresa, invitación), **caudal con reserva 2/4/8**, **openfga**: fuera de esta fase por
  encargo.
- El «k» de la ráfaga (campo `maxOutside` de los logs `burst.*`) **no es fiable**: cuando una trx hace `rollback` su conexión
  vuelve al pool y la reutiliza una lectura de autoridad, que el instrumento sigue contando como «del llamante». La k válida es
  la de la medida 2.
- Los logs `burst.*.sqlite-file.log` se generaron antes de añadir el texto de la causa (`cause`) al registro; la causa
  `SQLITE_BUSY` está en `burst.causa-sqlite.sqlite-file.log` (P=4, mismas condiciones).

---

## 5. Ficheros en `notas-nube-e3b/medidas/`

| Fichero | Qué es |
|---|---|
| `zz_e3b_medida.spec.ts.txt` | Código final del fichero temporal (planes `conns`, `burst`, `freeze5s`, `robo`) |
| `resumen_rafaga.py.txt`, `resumen_robo.py.txt` | Los resúmenes con que leí los logs (`python3 <f> <logs>`) |
| `conns.{sqlite-file,pg,mysql}.log` | Medida 2 (y 3: variantes `*-notrx`) |
| `burst.{grant,relate,attached}.{sqlite-file,pg,mysql}.log` | Ráfaga, `freezeTimeoutMs` 1000 |
| `burst.causa-sqlite.sqlite-file.log` | Ráfaga P=4 en sqlite-file con la causa `SQLITE_BUSY` |
| `freeze5s.{sqlite-file,pg,mysql}.log` | Ráfaga P=N=2 con `freezeTimeoutMs` por defecto |
| `robo3s.{sqlite-file,pg,mysql}.log` | Lectura tras la barrera con el pool agotado, acquire 3000 ms |
| `robo60s.{sqlite-file,pg,mysql}.log` | Ídem `grant mem warm`, acquire por defecto (60 s) |

Cada línea `E3B|<motor>|<tipo>|<json>` es un resultado; el resto es la salida de Japa.

---

## 6. Árbol limpio y procesos parados

- `tests/zz_e3b_medida.spec.ts` borrado; no se tocó `src/`, tests existentes, `package*.json`, `bin/`, `CHANGELOG.md`,
  `README.md` ni `CLAUDE.md`. `git status --short` muestra solo `notas-nube-e3b/` [E].
- Sin procesos de tests vivos (`ps` sin `bin/test.ts`/`ts-exec`) [E].
- Sin bases `authz_test_*` sobrantes en PG (`pg_database`) ni en MySQL (`SHOW DATABASES`), y sin `/tmp/authz-sqlite-*` [E].
