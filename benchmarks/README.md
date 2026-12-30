# Reproducir el benchmark

Necesitás Node.js 24 y un Docker Engine local con contenedores Linux. El controlador lee las estadísticas mediante un socket Unix o el named pipe de Docker Desktop. Playwright y el sitio de prueba corren en contenedores separados del servicio medido, en una red Docker interna.

El [informe de la candidata v0.2](../docs/benchmark-v0.2.md) incluye los comandos y los datos crudos de Playwright y HTTP. La [línea base de la imagen publicada v0.1.0](../docs/benchmark-v0.1.0-ghcr.md) y la [corrida original con la imagen compilada localmente](../docs/benchmark-results.md) quedan disponibles.

Desde la raíz del repositorio, construí la imagen de producción y la imagen del cliente de pruebas. Descargá la versión de Browserless usada en la comparación.

```sh
docker build --tag pandagang:production-local .
docker build --tag pandagang-bench-runner:local -f benchmarks/Dockerfile .
docker pull ghcr.io/browserless/chromium:v2.66.0
node benchmarks/run.mjs 3 100 benchmarks/output/run.json.gz
node benchmarks/report.mjs benchmarks/output/run.json.gz
```

Los dos números son la cantidad de repeticiones por combinación y la de operaciones medidas por repetición. El cuarto argumento elige el escenario y usa `playwright` por defecto. El controlador crea y elimina sus propios contenedores y red. Guarda los resultados acumulados tras cada repetición. `benchmarks/output/` queda fuera de Git. Podés usar `BENCH_PANDAGANG_IMAGE`, `BENCH_BROWSERLESS_IMAGE` y `BENCH_RUNNER_IMAGE` para indicar imágenes locales distintas o una referencia fijada a un digest. El controlador registra los IDs y digests resueltos antes de iniciar la carga.

## Qué ejecuta Playwright

- Compara **PandaGang con Lightpanda 1.0.11** y **Browserless Chromium v2.66.0**. Playwright `1.66.1` usa `chromium.connectOverCDP()` en ambos. Las sesiones van por CDP con acceso directo al sitio local. [Browserless en Docker](https://docs.browserless.io/enterprise/open-source) · [Conexión Playwright a Browserless](https://docs.browserless.io/overview/getting-started/connect-playwright)
- Cada ejecución usa un contenedor nuevo para el servicio, con un presupuesto de 4 vCPU, 2 GiB de RAM y 512 MiB de memoria compartida. Ambos servicios admiten cinco sesiones, ocho en cola y 60 segundos de duración máxima. El cliente sostiene hasta una o cinco sesiones en vuelo. El orden de los servicios se alterna entre repeticiones.
- El cliente calienta el servicio con diez sesiones antes de medir. Ejecuta dos flujos alternados. El primero verifica dos campos de una página estática. El segundo espera que JavaScript cargue JSON y calcule un total, completa un formulario y contrasta el resultado. Cada flujo abre un WebSocket nuevo, crea un contexto de navegador y cierra ambos al terminar. Una sesión cuenta como exitosa si pasa sus comprobaciones y puede cerrarse.

## Qué ejecuta HTTP

- `fetch` compara la obtención de HTML estático. Cada sistema devuelve la URL final, el estado del origen, el título y el HTML. El cliente valida esas propiedades.
- `fetch-extract` agrega una redirección, una respuesta JSON demorada 150 ms y una espera de hasta cinco segundos por un selector. El cliente comprueba los datos extraídos de texto, listas y atributos, incluidos valores ausentes, y verifica que el HTML refleje la carga asíncrona.
- Ambos escenarios HTTP comparan `POST /v1/fetch` con `POST /chromium/function`. La función de Puppeteer implementa la navegación y la espera dentro del contenedor de Browserless. En `fetch-extract` evalúa la misma rutina de captura del DOM que usa PandaGang. Cada solicitud abre una sesión de navegador. [API Function de Browserless](https://docs.browserless.io/rest-apis/function)

## Cómo se calcula

| Métrica | Método |
| --- | --- |
| Latencia | `CDP` mide desde el comienzo de `connectOverCDP()` hasta su resolución. `Resultado` llega hasta la última comprobación funcional. `Total` incluye terminar contexto y conexión. En HTTP mide el envío, la recepción del cuerpo y su validación. Los percentiles usan rango más cercano sobre las operaciones exitosas de las repeticiones combinadas. |
| CPU | Diferencia de `cpu_usage.total_usage` de Docker Engine. Incluye servicio y navegador durante la carga y los 600 ms posteriores de drenado. Los núcleos promedio se calculan dividiendo los segundos de CPU por ese tiempo de pared. |
| RAM | Working set del contenedor, calculado restando la caché de archivos inactiva del uso informado. El reposo es previo al calentamiento. Durante la carga se muestrea con una espera de 100 ms entre lecturas y el pico es el máximo observado. |
| Disco | Tamaño de imagen `Size`, capa escribible final y su variación `SizeRw` respecto del estado posterior al calentamiento, y diferencia de contadores de E/S a bloques durante la ventana de CPU. Los valores de capa escribible son medianas. En las columnas de E/S, `(n/m)` indica cuántas repeticiones reportaron contadores. El total suma solo esas repeticiones. La caché y el momento de escritura del SO pueden afectar los contadores. |

La latencia por sesión incluye el arranque de su navegador. La ventana medida empieza con el servicio listo y las sesiones de calentamiento ya cerradas. Las lecturas de recursos las toma Docker Engine desde fuera de los contenedores de los servicios. [Estadísticas de Docker](https://docs.docker.com/reference/cli/docker/container/stats/) · [Docker Engine API](https://docs.docker.com/reference/api/engine/version/v1.57/operations/ContainerStats/)
