# E3b · caudal · resumen de las seis pasadas (N = 20)

Generado de `caudal.<motor>.log` (pasada 1, orden 2-4-8) y `caudal.<motor>.pasada<2..6>.log` (órdenes 2-4-8, 8-4-2, 4-8-2, 8-2-4, 4-2-8). Regla declarada antes en `impl/04-pregunta-caudal.md`: por celda, mediana de los 6 p95; r vale si mediana(r) ≤ 1,2 × mediana(8) y < 1000 ms. Solo datos: el tamaño no se decide aquí.

| Celda | r | p95 de las pasadas 1–6 (ms) | mediana | umbral 1,2 × mediana(8) | vale |
|---|---|---|---|---|---|
| PG · grant | 2 | 21,57 · 27,60 · 22,45 · 23,64 · 23,76 · 27,09 | 23,70 | 30,59 | sí |
| PG · grant | 4 | 21,00 · 29,18 · 22,28 · 25,71 · 19,74 · 28,58 | 24,00 | 30,59 | sí |
| PG · grant | 8 | 23,96 · 27,02 · 40,45 · 19,20 · 38,57 · 18,24 | 25,49 | — | — |
| PG · relate | 2 | 25,84 · 21,30 · 23,92 · 18,09 · 21,77 · 24,01 | 22,84 | 25,30 | sí |
| PG · relate | 4 | 17,68 · 29,06 · 20,92 · 16,13 · 23,20 · 24,65 | 22,06 | 25,30 | sí |
| PG · relate | 8 | 17,29 · 21,26 · 19,58 · 22,23 · 20,91 · 31,14 | 21,08 | — | — |
| MySQL · grant | 2 | 29,61 · 33,79 · 30,19 · 20,78 · 34,58 · 38,97 | 31,99 | 32,00 | sí |
| MySQL · grant | 4 | 24,63 · 26,15 · 30,80 · 29,01 · 28,41 · 31,13 | 28,71 | 32,00 | sí |
| MySQL · grant | 8 | 27,30 · 19,25 · 26,03 · 29,27 · 43,97 · 21,97 | 26,66 | — | — |
| MySQL · relate | 2 | 21,34 · 29,62 · 39,41 · 26,40 · 26,68 · 28,89 | 27,78 | 36,15 | sí |
| MySQL · relate | 4 | 29,59 · 32,28 · 27,71 · 24,17 · 29,38 · 21,18 | 28,55 | 36,15 | sí |
| MySQL · relate | 8 | 16,48 · 29,39 · 16,54 · 50,99 · 33,74 · 30,87 | 30,13 | — | — |

## 5xx y control de `authorize` (p95 en ms; % frente a apagada) por pasada

| Motor | Pasada | Orden de r | 5xx | apagada | r = 2 | r = 4 |
|---|---|---|---|---|---|---|
| PG | 1 | 2-4-8 | 0 5xx (0 errores) en 18 celdas | 2,716 | 2,735 (0,7 %) | 2,751 (1,3 %) |
| PG | 2 | 2-4-8 | 0 5xx (0 errores) en 18 celdas | 3,054 | 3,074 (0,6 %) | 3,089 (1,1 %) |
| PG | 3 | 8-4-2 | 0 5xx (0 errores) en 18 celdas | 2,903 | 2,915 (0,4 %) | 2,948 (1,6 %) |
| PG | 4 | 4-8-2 | 0 5xx (0 errores) en 18 celdas | 2,915 | 2,897 (-0,6 %) | 2,899 (-0,5 %) |
| PG | 5 | 8-2-4 | 0 5xx (0 errores) en 18 celdas | 3,103 | 3,077 (-0,8 %) | 3,068 (-1,1 %) |
| PG | 6 | 4-2-8 | 0 5xx (0 errores) en 18 celdas | 2,790 | 2,767 (-0,8 %) | 2,821 (1,1 %) |
| MySQL | 1 | 2-4-8 | 0 5xx (0 errores) en 18 celdas | 2,301 | 2,320 (0,8 %) | 2,317 (0,7 %) |
| MySQL | 2 | 2-4-8 | 0 5xx (0 errores) en 18 celdas | 2,378 | 2,302 (-3,2 %) | 2,413 (1,5 %) |
| MySQL | 3 | 8-4-2 | 0 5xx (0 errores) en 18 celdas | 2,551 | 2,537 (-0,6 %) | 2,568 (0,7 %) |
| MySQL | 4 | 4-8-2 | 0 5xx (0 errores) en 18 celdas | 2,309 | 2,335 (1,1 %) | 2,322 (0,5 %) |
| MySQL | 5 | 8-2-4 | 0 5xx (0 errores) en 18 celdas | 2,490 | 2,495 (0,2 %) | 2,606 (4,7 %) |
| MySQL | 6 | 4-2-8 | 0 5xx (0 errores) en 18 celdas | 2,509 | 2,501 (-0,3 %) | 2,538 (1,1 %) |

## Notas [E]

- **Las seis pasadas se publican todas**; ninguna se descartó ni se repitió. La pasada 1 es la medida original (sin tocar).
- **Margen de MySQL · grant con r = 2: 0,01 ms** (mediana 31,99 frente a un umbral de 32,00). Pasa por la letra de la
  regla, pero está dentro del redondeo de cualquier medida de este tamaño.
- Dispersión: el p95 de una misma celda y una misma r varía entre pasadas hasta ×2,6 (MySQL · relate con r = 8: de 16,5 a
  51,0 ms). Es mayor que cualquier diferencia entre tamaños.
- **Única diferencia del spec en las pasadas 2–6:** la línea `RS` lee el orden de `E3B_R_ORDER` (por defecto `2,4,8`).
  El orden cambia el orden de r DENTRO de cada N; N sigue 5 → 10 → 20. Nada más cambió.
- Máquina quieta: las diez ejecuciones corrieron en serie, sin nada más de este trabajo a la vez. No se puede asegurar
  que otros procesos ajenos al trabajo estuvieran parados.
- Resumen generado por `resumen.mjs.txt` (en esta carpeta) a partir de las líneas `CAUDAL` de los doce logs.
