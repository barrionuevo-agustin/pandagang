# Benchmark de referencia · PandaGang v0.1.0 frente a Browserless

Corrida del 2026-12-30 con la imagen publicada de **PandaGang v0.1.0** y **Browserless self-hosted v2.66.0**. Completaron sus comprobaciones **1.200 de 1.200 sesiones medidas**. Esta corrida fija la línea base de Playwright para el [plan de la v0.2](implementation-plan-v0.2.md).

Ambos sistemas ejecutaron Playwright `1.66.1` con `connectOverCDP()` en la misma red Docker interna, con salida directa y un sitio de prueba local. PandaGang usó Lightpanda `1.0.11` y Browserless usó Chromium `159.0.8154.6`. La carga alternó lectura de HTML y un flujo que verificó JavaScript, una consulta JSON y un formulario. La medición abarca esos dos flujos por CDP. La comparación HTTP de espera y extracción corresponde a la candidata v0.2.

Cada combinación de sistema y concurrencia tuvo tres repeticiones de 100 sesiones, además de diez sesiones de calentamiento por repetición. Cada servicio tuvo 4 vCPU, 2 GiB de RAM y 512 MiB de memoria compartida. Docker Desktop `29.9.3` corrió sobre `x86_64`, kernel `6.18.58.1-microsoft-standard-WSL2`, cgroups v2 y almacenamiento `overlay2`. Docker tuvo 6 CPU lógicas disponibles en un equipo con AMD RYZEN AI MAX+ 392 w/ Radeon 8060S. El intervalo de la corrida fue `2026-12-30T15:24:01.663Z` a `2026-12-30T15:32:04.462Z` (UTC).

## Latencia y capacidad

| Concurrencia | Sistema | Éxitos | Sesiones/s | CDP p50 (ms) | CDP p95 (ms) | Resultado p95 (ms) | Total p50 (ms) | Total p95 (ms) | Total p99 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 300/300 | 2.86 | 61.9 | 69.8 | 437.1 | 328.9 | 486.4 | 513.7 |
| 1 | Browserless | 300/300 | 2.02 | 287.1 | 393.3 | 646.3 | 484.6 | 665.8 | 811.6 |
| 5 | PandaGang | 300/300 | 12.99 | 63.9 | 75.4 | 481.3 | 332.1 | 530.1 | 549.8 |
| 5 | Browserless | 300/300 | 3.12 | 724.5 | 1035.7 | 2053.8 | 1565.2 | 2156.7 | 2383.1 |

## CPU y RAM

| Concurrencia | Sistema | CPU total (s) | CPU por éxito (ms) | Núcleos promedio | RAM reposo (MiB) | RAM carga p50 (MiB) | Pico RAM (MiB) | Muestras RAM |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 16.76 | 55.85 | 0.157 | 1.8 | 10.3 | 13.3 | 927 |
| 1 | Browserless | 355.37 | 1184.56 | 2.362 | 263.1 | 413.9 | 568.8 | 1289 |
| 5 | PandaGang | 15.34 | 51.13 | 0.608 | 2.4 | 35.2 | 42.0 | 204 |
| 5 | Browserless | 364.03 | 1213.42 | 3.712 | 260.5 | 1040.6 | 1209.7 | 840 |

## Disco

| Concurrencia | Sistema | Imagen (MiB) | Capa escribible final (MiB) | Δ capa escribible (MiB) | Lecturas (MiB) | Escrituras (MiB) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 154.7 | 0.000 | 0.000 | 0.000 (2/3) | 0.000 (2/3) |
| 1 | Browserless | 2452.1 | 1.069 | 0.000 | 0.000 | 620.438 |
| 5 | PandaGang | 154.7 | 0.000 | 0.000 | 0.000 (2/3) | 0.000 (2/3) |
| 5 | Browserless | 2452.1 | 1.069 | 0.000 | 4.125 | 622.332 |

La latencia total incluye la apertura y el cierre de la sesión. Los percentiles usan sesiones exitosas. El pico de RAM es el máximo muestreado. El tamaño de imagen es el que informa Docker Engine. En las columnas de E/S, `(n/m)` indica cuántas repeticiones informaron contadores. [Método de medición](../benchmarks/README.md#c%C3%B3mo-se-calcula)

## Reproducir la corrida

Desde la raíz del repositorio, con Node.js 24 y Docker Engine configurado para contenedores Linux `amd64`:

```sh
export BENCH_PANDAGANG_IMAGE='ghcr.io/barrionuevo-agustin/pandagang@sha256:fd0e9d265599bb1dd5378fe752f09ae5c25809463169532d7869213d88be44b2'
export BENCH_BROWSERLESS_IMAGE='ghcr.io/browserless/chromium@sha256:8682b53d1709109055daa0a9f55e3d9253210c902749d696469ed90fcf357429'
docker pull "$BENCH_PANDAGANG_IMAGE"
docker pull "$BENCH_BROWSERLESS_IMAGE"
docker build --tag pandagang-bench-runner:local -f benchmarks/Dockerfile .
node benchmarks/run.mjs 3 100 benchmarks/output/pandagang-0.1.0-ghcr.json.gz
node benchmarks/report.mjs benchmarks/output/pandagang-0.1.0-ghcr.json.gz
```

Para recalcular las tablas publicadas:

```sh
node benchmarks/report.mjs benchmarks/results/pandagang-0.1.0-ghcr.json.gz
```

[Datos crudos comprimidos](../benchmarks/results/pandagang-0.1.0-ghcr.json.gz) · [Comparación original con la imagen compilada localmente](benchmark-results.md)
