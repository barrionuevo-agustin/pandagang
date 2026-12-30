# Benchmark de PandaGang frente a Browserless

El 30 de diciembre de 2026 se ejecutaron **1.200 sesiones medidas, todas correctas**. Cada combinación de sistema y concurrencia tuvo tres repeticiones de 100 sesiones, además de diez sesiones de calentamiento por repetición. Se usaron PandaGang con Lightpanda 1.0.11, Browserless self-hosted v2.66.0 con Chromium 159.0.8154.6 y Playwright 1.66.1 por CDP en ambos casos.

Con cinco sesiones concurrentes, PandaGang completó **12,69 sesiones/s frente a 2,36**, usó **54,52 ms de CPU por sesión frente a 1.290,83 ms** y registró **40,7 MiB de pico de RAM frente a 1.200,9 MiB**. El p95 de la sesión completa fue **543,4 ms frente a 3.746,9 ms**. Con una sesión concurrente, el p95 fue **502,8 ms frente a 918,1 ms**.

La carga alternó una página estática y un flujo que verificó JavaScript, una consulta JSON y un formulario. La ejecución fue en Docker Desktop 29.9.3 sobre Linux WSL2 x86_64, con un AMD Ryzen AI Max+ 392 y seis procesadores lógicos disponibles en Docker. Los contenedores medidos tenían el mismo presupuesto de cuatro vCPU, 2 GiB de RAM y 512 MiB de memoria compartida. Los [comandos y el método de cálculo](../benchmarks/README.md) y los [datos crudos comprimidos](../benchmarks/results/docker-desktop.json.gz) quedan en el repositorio.

## Latencia y capacidad

| Concurrencia | Sistema | Éxitos | Sesiones/s | CDP p50 (ms) | CDP p95 (ms) | Resultado p95 (ms) | Total p50 (ms) | Total p95 (ms) | Total p99 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 300/300 | 2.80 | 62.1 | 71.1 | 453.4 | 339.4 | 502.8 | 547.7 |
| 1 | Browserless | 300/300 | 1.80 | 292.1 | 537.2 | 889.5 | 493.0 | 918.1 | 1107.7 |
| 5 | PandaGang | 300/300 | 12.69 | 62.9 | 75.8 | 492.8 | 346.3 | 543.4 | 565.7 |
| 5 | Browserless | 300/300 | 2.36 | 850.7 | 1815.6 | 3621.7 | 1844.6 | 3746.9 | 4370.6 |

## CPU y RAM

| Concurrencia | Sistema | CPU total (s) | CPU por éxito (ms) | Núcleos promedio | RAM reposo (MiB) | RAM carga p50 (MiB) | Pico RAM (MiB) | Muestras RAM |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 17.63 | 58.77 | 0.162 | 1.3 | 10.4 | 13.8 | 937 |
| 1 | Browserless | 347.70 | 1158.99 | 2.063 | 269.6 | 417.4 | 595.3 | 1451 |
| 5 | PandaGang | 16.35 | 54.52 | 0.636 | 1.3 | 34.6 | 40.7 | 205 |
| 5 | Browserless | 387.25 | 1290.83 | 2.994 | 266.5 | 1041.6 | 1200.9 | 1107 |

## Disco

| Concurrencia | Sistema | Imagen (MiB) | Capa escribible final (MiB) | Δ capa escribible (MiB) | Lecturas (MiB) | Escrituras (MiB) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | PandaGang | 153.8 | 0.000 | 0.000 | 0.000 (1/3) | 0.000 (1/3) |
| 1 | Browserless | 2452.1 | 1.069 | 0.000 | 0.000 | 620.168 |
| 5 | PandaGang | 153.8 | 0.000 | 0.000 | 0.051 (2/3) | 0.000 (2/3) |
| 5 | Browserless | 2452.1 | 1.069 | 0.000 | 0.746 | 634.363 |

La imagen de PandaGang ocupó **153,8 MiB** según Docker Engine y la de Browserless **2.452,1 MiB**. La variación de la capa escribible compara los estados posterior al calentamiento y posterior a la corrida. En PandaGang, Docker informó contadores de E/S a bloques en una de las tres repeticiones con concurrencia uno y en dos de las tres con concurrencia cinco. En Browserless los informó en todas. Las sumas de E/S reflejan esa cobertura.

En las tres repeticiones con concurrencia cinco, PandaGang quedó entre **12,44 y 13,11 sesiones/s** y Browserless entre **1,60 y 3,43 sesiones/s**. Las cifras corresponden a los sistemas completos y a los flujos DOM y JavaScript probados. Los picos de RAM provienen del muestreo. [Arquitectura de Lightpanda](https://lightpanda.io/docs/core-concepts/architecture-overview) · [Imagen de Browserless Chromium](https://github.com/browserless/browserless/pkgs/container/chromium)
