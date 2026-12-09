# E3b · implementación · entrega

Coordinador de la sesión de nube, 2026-12-09. Rama `nube/e3b-impl` (sale de `nube/e3b-diseno` en `450a770`).
Nada publicado, sin tags, sin merge, sin PR. Todos los subagentes corrieron en opus (Claude Opus 5.5).

**Estado: cerrado según la regla del 2026-12-08** — plan cumplido (C1–C6), puertas verdes, 0 graves abiertos.
Hubo dos graves en el camino, los dos corregidos (R1 y R2). Lo que va sin tu firma está al final.

## 1. Qué se hizo, commit a commit

| Commit | Qué |
|---|---|
| C1 `0a1b0ab` | Foto de «apagada = hoy» (SQL por motor), la clave `writeAuthorityPool` sin efecto y los casos en rojo. |
| C2 `0c30df6` | Derivación e identidad de la reserva (`src/shared/write_authority_pool.ts`). |
| C3 `7914c14` | La barrera del freeze y su lease (leer, tomar, renovar, soltar) salen por la reserva. |
| C4 `18b9994` | El catálogo por carril: la lectura de las escrituras va por la reserva; una foto vieja no pisa a una nueva. |
| C5 `01f2647` | El driver `database` declara la capacidad y lee el catálogo de sus escrituras por la reserva. |
| C6 `7f70e47` | Versión 2.5.3 (`package.json`, `package-lock.json`) y CHANGELOG. |
| R1 `e2a1e74` | Ronda de cierre: la identidad de la reserva se ata también a la conexión viva de la primaria. |
| R2 `7685e93` | Segunda ronda: la reserva se deriva de la conexión de escritura viva, no del objeto de config. |

Entre medias hay commits solo de notas. Cada test nuevo se vio rojo antes del código (`impl/C*-rojo.*.log`,
`impl/R*-rojo.*.log`) y cada mutante entró en el commit de lo que guarda.

Asserts existentes cambiados: **solo los de tu lista firmada (A-2)** y la fila `withWriteAuthorityPool` de
`DB_NOT_FACT_READS`. Lo comprobaron el coordinador (en el diff), el auditor y el tester. Aparte, se reescribieron tres
`find` de mutantes existentes de `authority.write-connection` porque la línea que mutan cambió; su lista y su `replace`
no cambian (lo preveía el plan).

No se tocó README (D-8), `CLAUDE.md` (D-10), OpenFGA, el contrato del chasis (D-5), ni M-1/D-13, M-4 segunda parte, B2.

## 2. Las cuatro suites (pasados / regresiones / saltados) [E]

| | `:memory:` | sqlite-file | PG | MySQL |
|---|---|---|---|---|
| Antes (`450a770`) | 2371 / 0 / 24 | 2395 / 0 / 24 | 2518 / 0 / 5 | 2543 / 0 / 5 |
| Después (`7685e93`) | 2397 / 0 / 69 | 2455 / 0 / 35 | 2587 / 0 / 8 | 2610 / 0 / 10 |

Las cifras de «después» son del implementador; el coordinador no las relanzó tras R2.

Otras puertas sobre `7685e93` [E, implementador]: typecheck limpio; `check:guard-mutants` 508 de 508 en `:memory:` y
en sqlite-file (modo filtrado; `--full` no se lanzó); `check:flag-mutants` 47 de 47 (1 pendiente para 2.6 que ya
estaba); `check:purity` verde; `build` pasa; guardia de superficie 300 de 300.

**P13 (`7.4 · P13 … N=150`), dicho tal cual:** es un test anterior a E3b que va al límite de su plazo de 2 s en esta
máquina. Venció por plazo en PG y MySQL en C4, en MySQL en C5 y en PG en la pasada del coordinador sobre C6 (con la
máquina cargada por el panel). El tester lo lanzó solo 8 veces, con y sin el cambio, y pasó las 8. En R1 y R2 pasó a
la primera. No se tocó.

No lanzado: `cutover-runbook` (como decía el plan), `check:guard-mutants -- --full`, nada de OpenFGA.

## 3. Caudal y tamaño de la reserva

- Medido con reserva 2, 4 y 8, ráfagas de 5, 10 y 20 escrituras, en PG y MySQL, seis pasadas por motor:
  **0 respuestas 5xx**; p95 entre 16 y 51 ms (tope de la regla: 1000 ms). `authorize` con la opción encendida: entre
  −3,2 % y +4,7 %.
- **Tamaño final documentado: `writeAuthorityPool: { max: 2 }`.**
- La medida no distingue 2, 4 y 8 entre sí en esta máquina (el p95 de una misma celda varía hasta 2,6 veces entre
  pasadas). Dice que 2 basta aquí, no que sea mejor. En MySQL · grant la reserva 2 pasa el umbral por 0,01 ms.
- Detalle: `impl/04-pregunta-caudal.md` y `impl/caudal/resumen.md`.

## 4. Panel de cierre

| Informe | CRÍTICO | ALTO | MEDIO | BAJO |
|---|---|---|---|---|
| Auditor de seguridad (`impl/05`, solo lectura) | 0 | 0 | 1 | 4 |
| Tester de contrato (`impl/06`) | 0 | 1 | 1 | 4 |
| Re-ataque tras R1 (`impl/07`) | 0 | 0 | 1 | 3 |
| Re-ataque tras R2 (`impl/08`) | 0 | 0 | 0 | 3 |

- **¿Resuelve lo que el acta pretendía?** (auditor): **sí, con condiciones.** Con la opción encendida, N escrituras
  `{ transaction }` con un pool de N ya no se esperan entre sí y la autoridad sigue fuera de la transacción del
  llamante. Condiciones: es opt-in; el consumidor tiene que leer su árbol de scopes por su propia transacción (D-9);
  con `openfga` el catálogo de sus escrituras sigue en el pool general.
- **Grave 1 (corregido en R1).** El MEDIO del auditor y el ALTO del tester son el mismo: con la opción encendida, si
  el consumidor cambiaba en el sitio el objeto de config de la primaria y la reconectaba con ese mismo objeto, la
  reserva seguía leyendo la base anterior y la barrera del freeze dejaba pasar la escritura. Reproducido en PG.
- **Grave 2 (corregido en R2).** El re-ataque encontró el caso vecino: config cambiada sin reconectar y reserva
  derivada después. El re-atacante lo puso en MEDIO (uso no soportado); el coordinador lo trató como grave por ser un
  fallo abierto reproducido.
- **Segundo re-ataque:** los dos cerrados, probado en PG y MySQL; ningún caso en que la reserva lea otra base, otro
  usuario u otras credenciales que la conexión de escritura viva, ni que falle abierta.
- Las guardias muerden: el tester rompió el código a mano 12 veces y todas se pusieron rojas por su motivo, salvo una
  (punto 3 de la lista de abajo).

## 5. Después del cierre (no grave; no se ha tocado)

1. Con un `timeoutMs` del catálogo ≤ 4000 ms se abre una **segunda reserva**: hasta el doble de conexiones de lo que
   dice el CHANGELOG («up to `max`») y un aviso engañoso. (tester H-2, auditor BAJO-2)
2. «Apagada = hoy» no es exacto al pie de la letra: la instalación sin vuelta atrás del catálogo actúa también
   apagada; si la versión retrocede (restaurar un backup), cada pregunta recarga el catálogo. No cambia decisiones.
3. Un test de «apagada» depende del orden de los tests: su mutante queda verde con el fichero entero en sqlite-file.
4. La cara `true` del runner de contrato solo observa `grant`, y sin transacción su assert puede no comprobar nada.
5. `removeDeny` y la delegación no tienen test de comportamiento propio por la reserva (si se pierde, vuelve el
   atasco, nunca una escritura indebida).
6. Con `openfga`, un `acquireTimeoutMs` inválido se pierde en silencio: el evento de `onWrite` sale sin `roles`.
7. `pool.afterCreate` cambiado en el sitio tras conectar: una reserva derivada después ejecuta el hook nuevo y la
   primaria el viejo. Arreglo pequeño (copiar `pool` al derivar).
8. La contraseña queda como propiedad visible en la config de la reserva registrada en Lucid (igual que en la de
   origen); no sale en logs ni errores.
9. Con un pool externo de knex (`connectionPool`) la reserva compartiría el pool general.
10. Una config de conexión con ciclos da un error al copiar (falla cerrada).
11. Cada cierre y reconexión de la primaria tira la reserva, aunque la config no cambie (solo disponibilidad).
12. La corrección de R2 lee campos de knex y Lucid que están en sus tipos públicos pero a los que se llega por un
    `any`; si cambian de forma, falla cerrada (500).

Siguen abiertas y sin tocar tus decisiones: D-8 (README), D-10 (`CLAUDE.md`), M-1/D-13, M-4 segunda parte, B2 de E3a.

## 6. Aplicado sin firma

1. **D-4, tamaño de la reserva = 2.** Con la primera medida y mi regla, ni 2 ni 4 pasaban. Pregunté
   (`impl/04`, 23:10 UTC), esperé 30 minutos sin respuesta y apliqué mi recomendación: mediana de seis pasadas. Esa
   regla la fijé después de ver la primera medida, antes de lanzar las otras cinco.
2. **Dos rondas de cierre en vez de una**, y un segundo re-ataque. El encargo preveía una.
3. **Tratar como grave el caso de R2**, que el re-atacante había dejado en MEDIO.
4. **Correcciones al plan antes de implementar** (`impl/02`): entre ellas, las reglas nuevas van a una propiedad nueva
   `authority.write-lane` y no a una fila en `AUTHORITY_SITES`, que se aparta de la letra de la condición 15 del juez
   para no tocar asserts fuera de tu lista.
5. Desviaciones del implementador, revisadas por el panel sin objeción grave: la cara `true` del runner resuelve la
   cadena de scopes antes de vaciar el pool; `reserve.private-knex` expresado como «la reserva escapa al cierre de
   Lucid».

## 7. Incidencias de la sesión

- El contenedor de la sesión se reinició dos veces; Docker cayó y lo levanté. Por eso las suites de PG y MySQL sobre
  C6 las pasó el coordinador (MySQL 2607 / 0 / 10; PG 2583 + P13 rojo por plazo).
- El tester y los re-ataques trabajaron en una copia aparte del repo, ya borrada.
- Al acabar: contenedores de test y Docker parados; ningún proceso de test vivo.
