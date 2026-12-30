# Benchmark de la candidata v0.2 · PandaGang frente a Browserless

Corridas del 2026-12-30 con la candidata **PandaGang v0.2** y **Browserless self-hosted v2.66.0**. Pasaron **2.400 de 2.400 operaciones medidas**. Los tres escenarios se ejecutaron por separado con una y cinco operaciones concurrentes.

PandaGang se compiló desde el [commit candidato](https://github.com/barrionuevo-agustin/pandagang/commit/01550feba0693e9e9b33d4b8b194b0982a80b1fe) con Lightpanda `1.0.11`. El binario conserva la versión `0.1.0` en Cargo y se identifica aquí por el commit y el ID de la imagen `sha256:48dd9f4450632e64ca55b8cd1e75797174657a24c654e1f1538b8e712802ba38`. Browserless usó Chromium `159.0.8154.6` y la misma imagen fijada por digest en las tres corridas.

## Cargas y método

| Escenario | PandaGang | Browserless | Validación de cada operación |
| --- | --- | --- | --- |
| Playwright por CDP | WebSocket `/cdp` | WebSocket `/chromium` | Mismo cliente Playwright `1.66.1` y fixtures que en la línea base. Una página estática y una interacción con JavaScript, JSON y un formulario. |
| HTTP · HTML estático | `POST /v1/fetch`, solo `url` | `POST /chromium/function`, Puppeteer navega al mismo HTML | URL final, estado de origen, título y contenido HTML esperado. |
| HTTP · espera y extracción | `POST /v1/fetch` con `wait_for` y `extract` | `POST /chromium/function`, Puppeteer espera el selector y ejecuta la misma rutina de captura del DOM | URL final tras redirección, estado de origen, título, HTML con los resultados y los cinco campos estructurados esperados. |

En HTML estático se conserva la espera `settled` de PandaGang. La función de Puppeteer utiliza `DOMContentLoaded`. El fixture estático entrega todos los campos en la respuesta inicial. El fixture HTTP dinámico demora 150 ms la respuesta JSON que desencadena la creación de los enlaces. Los dos navegadores esperan el mismo selector durante hasta cinco segundos y comprueban texto, enlaces relativos, un atributo ausente en una lista y un selector sin coincidencias. Browserless recibe el código de la función en cada solicitud y ejecuta Puppeteer del lado del servicio. El cliente HTTP valida ambos cuerpos en el mismo código Node.js. El HTML se valida por contenido, con las diferencias de serialización de cada navegador. [API self-hosted de Browserless](https://docs.browserless.io/enterprise/open-source) · [API Function](https://docs.browserless.io/rest-apis/function)

Cada combinación tuvo tres repeticiones y diez operaciones de calentamiento por repetición. Se midieron 100 operaciones por repetición para CDP y 50 para cada escenario HTTP. El servicio se recreó en cada repetición y se ejecutó uno a la vez. El cliente y el sitio local corrieron fuera del contenedor medido, en una red Docker interna, sin proxy, y se conservaron resultados y errores por operación. Cada servicio dispuso de 4 vCPU, 2 GiB de RAM y 512 MiB de memoria compartida, con cinco cupos y hasta ocho en cola. El host fue Docker Desktop `29.9.3`, `x86_64`, kernel `6.18.58.1-microsoft-standard-WSL2`, cgroups v2, `overlay2` y 6 CPU lógicas asignadas a Docker en un AMD RYZEN AI MAX+ 392 w/ Radeon 8060S.

El tiempo total de CDP incluye apertura y cierre de la sesión. En HTTP se mide desde el envío de la solicitud hasta leer el cuerpo y comprobar el resultado. Los percentiles cuentan operaciones exitosas y p99 es descriptivo del tamaño de muestra observado. Los contadores de CPU, RAM y disco abarcan el servicio y el navegador. El pico de RAM es el máximo muestreado. En las columnas de E/S, `(n/m)` indica en cuántas repeticiones Docker informó contadores. [Método de medición](../benchmarks/README.md#c%C3%B3mo-se-calcula)

Una prueba separada de la candidata verificó el límite de cinco procesos vivos, la espera FIFO, el rechazo con `429` al llenar la cola y la liberación del cupo después de recolectar el proceso. [Prueba del supervisor](../tests/cdp/gateway.test.mjs)

## Playwright por CDP

1.200 de 1.200 operaciones completaron sus comprobaciones. La ventana completa de la corrida fue `2026-12-30T16:21:50.717Z` a `2026-12-30T16:29:05.577Z` UTC.

### Latencia y capacidad

| Concurrencia | Sistema | Éxitos | Sesiones/s | CDP p50 (ms) | CDP p95 (ms) | Resultado p95 (ms) | Total p50 (ms) | Total p95 (ms) | Total p99 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 300/300 | 2.90 | 61.9 | 67.0 | 431.8 | 288.1 | 479.8 | 508.6 |
| 1 | Browserless | 300/300 | 2.34 | 247.3 | 293.2 | 503.0 | 426.0 | 514.1 | 555.9 |
| 5 | PandaGang | 300/300 | 13.21 | 62.7 | 75.3 | 478.7 | 328.5 | 532.2 | 553.0 |
| 5 | Browserless | 300/300 | 3.12 | 739.3 | 1016.7 | 2130.7 | 1569.8 | 2178.5 | 2390.1 |

### CPU y RAM

| Concurrencia | Sistema | CPU total (s) | CPU por éxito (ms) | Núcleos promedio | RAM reposo (MiB) | RAM carga p50 (MiB) | Pico RAM (MiB) | Muestras RAM |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 15.49 | 51.63 | 0.147 | 1.7 | 10.1 | 13.5 | 915 |
| 1 | Browserless | 311.68 | 1038.95 | 2.389 | 271.1 | 430.4 | 502.3 | 1131 |
| 5 | PandaGang | 15.01 | 50.02 | 0.607 | 1.9 | 34.8 | 41.7 | 200 |
| 5 | Browserless | 363.30 | 1211.01 | 3.693 | 265.8 | 1029.0 | 1192.9 | 837 |

### Disco

| Concurrencia | Sistema | Imagen (MiB) | Capa escribible final (MiB) | Δ capa escribible (MiB) | Lecturas (MiB) | Escrituras (MiB) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 155.1 | 0.000 | 0.000 | 0.000 (2/3) | 0.000 (2/3) |
| 1 | Browserless | 2452.1 | 1.069 | 0.000 | 0.000 | 620.578 |
| 5 | PandaGang | 155.1 | 0.000 | 0.000 | 0.000 (2/3) | 0.000 (2/3) |
| 5 | Browserless | 2452.1 | 1.069 | 0.000 | 0.090 | 617.570 |

## HTTP · HTML estático

600 de 600 operaciones completaron sus comprobaciones. La ventana completa de la corrida fue `2026-12-30T16:33:46.317Z` a `2026-12-30T16:37:20.937Z` UTC.

### Latencia y capacidad

| Concurrencia | Sistema | Éxitos | Solicitudes/s | HTTP p50 (ms) | HTTP p95 (ms) | HTTP p99 (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 150/150 | 54.80 | 18.2 | 22.3 | 23.1 |
| 1 | Browserless | 150/150 | 1.90 | 502.3 | 696.4 | 951.5 |
| 5 | PandaGang | 150/150 | 187.28 | 25.3 | 35.9 | 43.9 |
| 5 | Browserless | 150/150 | 2.69 | 1821.3 | 2261.7 | 2818.1 |

### CPU y RAM

| Concurrencia | Sistema | CPU total (s) | CPU por éxito (ms) | Núcleos promedio | RAM reposo (MiB) | RAM carga p50 (MiB) | Pico RAM (MiB) | Muestras RAM |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 2.31 | 15.38 | 0.482 | 1.7 | 8.3 | 12.0 | 23 |
| 1 | Browserless | 203.08 | 1353.86 | 2.506 | 263.7 | 469.5 | 510.9 | 683 |
| 5 | PandaGang | 2.16 | 14.39 | 0.755 | 2.0 | 23.2 | 32.8 | 6 |
| 5 | Browserless | 213.79 | 1425.27 | 3.696 | 264.7 | 1208.7 | 1373.4 | 486 |

### Disco

| Concurrencia | Sistema | Imagen (MiB) | Capa escribible final (MiB) | Δ capa escribible (MiB) | Lecturas (MiB) | Escrituras (MiB) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 155.1 | 0.000 | 0.000 | 0.000 (1/3) | 0.000 (1/3) |
| 1 | Browserless | 2452.1 | 1.069 | 0.000 | 0.000 | 339.484 |
| 5 | PandaGang | 155.1 | 0.000 | 0.000 | 0.000 (2/3) | 0.000 (2/3) |
| 5 | Browserless | 2452.1 | 1.069 | 0.000 | 0.973 | 339.098 |

## HTTP · espera y extracción

600 de 600 operaciones completaron sus comprobaciones. La ventana completa de la corrida fue `2026-12-30T16:29:10.458Z` a `2026-12-30T16:33:45.034Z` UTC.

### Latencia y capacidad

| Concurrencia | Sistema | Éxitos | Solicitudes/s | HTTP p50 (ms) | HTTP p95 (ms) | HTTP p99 (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 150/150 | 5.48 | 181.8 | 191.6 | 198.1 |
| 1 | Browserless | 150/150 | 1.54 | 635.2 | 750.6 | 790.3 |
| 5 | PandaGang | 150/150 | 25.72 | 191.2 | 208.6 | 211.4 |
| 5 | Browserless | 150/150 | 2.58 | 1905.5 | 2328.9 | 2438.2 |

### CPU y RAM

| Concurrencia | Sistema | CPU total (s) | CPU por éxito (ms) | Núcleos promedio | RAM reposo (MiB) | RAM carga p50 (MiB) | Pico RAM (MiB) | Muestras RAM |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 4.58 | 30.52 | 0.156 | 1.7 | 7.2 | 8.8 | 242 |
| 1 | Browserless | 207.39 | 1382.58 | 2.085 | 266.7 | 489.4 | 529.4 | 854 |
| 5 | PandaGang | 4.15 | 27.68 | 0.531 | 1.7 | 27.4 | 30.1 | 50 |
| 5 | Browserless | 225.58 | 1503.87 | 3.751 | 265.3 | 1238.9 | 1441.2 | 507 |

### Disco

| Concurrencia | Sistema | Imagen (MiB) | Capa escribible final (MiB) | Δ capa escribible (MiB) | Lecturas (MiB) | Escrituras (MiB) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 155.1 | 0.000 | 0.000 | 0.000 (1/3) | 0.000 (1/3) |
| 1 | Browserless | 2452.1 | 1.069 | 0.000 | 0.000 | 349.805 |
| 5 | PandaGang | 155.1 | 0.000 | 0.000 | 0.000 (2/3) | 0.000 (2/3) |
| 5 | Browserless | 2452.1 | 1.069 | 0.000 | 0.887 | 352.152 |

## Reproducir

Con Node.js 24 y Docker para contenedores Linux `amd64`, desde la raíz del repositorio. El worktree fija la fuente del servicio y del runner histórico de Playwright. El runner HTTP se construye desde el repositorio que contiene estos resultados.

```sh
git worktree add --detach target/pandagang-v02-source 01550feba0693e9e9b33d4b8b194b0982a80b1fe
docker build --tag pandagang:v0.2-benchmark target/pandagang-v02-source
docker build --tag pandagang-bench-runner:v02-cdp -f target/pandagang-v02-source/benchmarks/Dockerfile target/pandagang-v02-source
docker build --tag pandagang-bench-runner:v02-http -f benchmarks/Dockerfile .
export BENCH_PANDAGANG_IMAGE=pandagang:v0.2-benchmark
export BENCH_BROWSERLESS_IMAGE='ghcr.io/browserless/chromium@sha256:8682b53d1709109055daa0a9f55e3d9253210c902749d696469ed90fcf357429'
docker pull "$BENCH_BROWSERLESS_IMAGE"

export BENCH_RUNNER_IMAGE=pandagang-bench-runner:v02-cdp
node benchmarks/run.mjs 3 100 benchmarks/output/v0.2-playwright.json.gz playwright
export BENCH_RUNNER_IMAGE=pandagang-bench-runner:v02-http
node benchmarks/run.mjs 3 50 benchmarks/output/v0.2-fetch-extract.json.gz fetch-extract
node benchmarks/run.mjs 3 50 benchmarks/output/v0.2-fetch.json.gz fetch
```

Para recalcular cada tabla publicada a partir de sus muestras:

```sh
node benchmarks/report.mjs benchmarks/results/v0.2-playwright.json.gz
node benchmarks/report.mjs benchmarks/results/v0.2-fetch.json.gz
node benchmarks/report.mjs benchmarks/results/v0.2-fetch-extract.json.gz
```

- [Playwright por CDP](../benchmarks/results/v0.2-playwright.json.gz)
- [HTTP · HTML estático](../benchmarks/results/v0.2-fetch.json.gz)
- [HTTP · espera y extracción](../benchmarks/results/v0.2-fetch-extract.json.gz)

[Línea base de la imagen publicada v0.1.0](benchmark-v0.1.0-ghcr.md) · [Plan de la v0.2](implementation-plan-v0.2.md)
