# E3b-impl · Pregunta para José: tamaño de la reserva (D-4)

Escrita por el coordinador el 2026-12-08 a las 23:10 UTC. **Plazo de la regla de 30 minutos: 23:40 UTC.**

## Qué ha pasado

La firma de D-4 dice: medir con reserva 2, 4 y 8; si 2 no pasa, 4; si 4 no pasa, parar y preguntar.
Con la regla que fijé en `02-correcciones-del-plan.md` (MEDIO-6), **ni 2 ni 4 pasan**. El implementador paró ahí, sin
repetir la medida. C1–C5 están hechos; C6 (versión, CHANGELOG) espera.

## Las cifras [E] (una sola medida, `impl/caudal/`)

p95 en ms con ráfaga de N = 20; el umbral es 1,2 × el p95 de la reserva 8 en esa misma celda.

| celda | r = 2 | r = 4 | r = 8 | umbral | pasa |
|---|---|---|---|---|---|
| PG · grant | 21,6 | 21,0 | 24,0 | 28,8 | 2 y 4 |
| PG · relate | 25,8 | 17,7 | 17,3 | 20,8 | solo 4 |
| MySQL · grant | 29,6 | 24,6 | 27,3 | 32,8 | 2 y 4 |
| MySQL · relate | 21,3 | 29,6 | 16,5 | 19,8 | ninguna |

- 0 respuestas 5xx en las 36 celdas.
- Control de D-7: `authorize` con la opción encendida va entre +0,7 % y +1,3 %. Pasa.
- Todo está por debajo de 30 ms; el tope absoluto de la regla era 1000 ms.

## Cómo lo leo

Parece ruido y no un efecto del tamaño: las diferencias no siguen el orden de r (en MySQL · relate la reserva 4 sale
peor que la 2; en PG · grant la 8 sale peor que la 2). El umbral relativo que puse es demasiado fino para tiempos de
20 ms con 100 muestras. El fallo es de mi regla de medida, pero no la cambio yo después de ver los datos.

## La pregunta

¿Qué tamaño de reserva se documenta en 2.5.3, o con qué regla se decide?

## Mientras espero (no decide nada, solo aporta datos)

Declarado ANTES de lanzarlo: el mismo implementador repite la medida completa 5 veces más, con el orden de r cambiado
en cada pasada. Por celda se toma la **mediana de los 6 p95** (la primera medida cuenta) a N = 20. Las seis pasadas se
guardan todas y se publican todas, salgan como salgan.

## Mi recomendación, que aplico a las 23:40 UTC si no hay respuesta («aplicado sin firma»)

- Si con las medianas pasa r = 2 en las cuatro celdas (mediana(r) ≤ 1,2 × mediana(8) y < 1000 ms): **reserva 2**, la
  cifra que firmaste.
- Si no pasa 2 pero sí 4: **reserva 4**.
- Si tampoco pasa 4: **reserva 8** como cifra documentada, y lo digo en la entrega como punto abierto.

No toca ningún assert ni ninguna otra decisión abierta.

## Resolución — 2026-12-08 23:41 UTC · «APLICADO SIN FIRMA»

Venció el plazo sin respuesta de José. Aplico la recomendación escrita arriba.

- Datos [E]: `impl/caudal/resumen.md` (seis pasadas por motor, todas publicadas). Con la mediana de los 6 p95 a N = 20,
  r = 2 y r = 4 pasan en las cuatro celdas; 0 respuestas 5xx; control de `authorize` dentro del 5 %.
- **Tamaño que se documenta en 2.5.3: reserva 2** (la cifra firmada en D-4).
- Lo que José debe saber para revisarlo: en MySQL · grant la reserva 2 pasa por 0,01 ms (31,99 frente a 32,00), dentro
  del ruido; el p95 de una misma celda varía hasta 2,6 veces entre pasadas. La medida no distingue 2, 4 y 8 entre sí en
  esta máquina: dice que ninguna da 5xx ni se acerca al tope de 1000 ms, no que 2 sea mejor que 4.
- La regla de medianas la fijó el coordinador después de ver la primera medida (antes de lanzar las otras cinco). Por
  eso va sin firma.
