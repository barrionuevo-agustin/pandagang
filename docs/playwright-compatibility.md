# Compatibilidad de Playwright sobre CDP

Pruebas del primer hito de la v0.2 en Linux `amd64`, con Lightpanda `1.0.11`, `playwright-core` `1.66.1` para Node.js `24.19.0` y Playwright Python `1.66.1` para Python `3.13`. La suite dio el mismo resultado con la imagen construida desde el [Dockerfile de producción](../Dockerfile) y con la [imagen publicada de PandaGang v0.1.0](https://github.com/barrionuevo-agustin/pandagang/pkgs/container/pandagang). Pasaron 12 pruebas y quedaron dos casos reproducidos como `TODO` en la salida de Node.

## Resultados

| Flujo | Estado | Qué se verificó |
| --- | --- | --- |
| Conexión WebSocket con Bearer | Funciona | `chromium.connectOverCDP()` abre `/cdp` con un Bearer válido. Con un token ausente o inválido devuelve HTTP `401` sin reservar cupo. |
| Navegación con redirección | Funciona | Un `302` termina en la URL esperada con HTTP `200`. Playwright conserva el origen de la redirección en `redirectedFrom()`. |
| DOM, JavaScript y formularios | Funciona | Lectura del DOM tras un `fetch` de la página, `page.evaluate()`, relleno y envío de un formulario con un manejador JavaScript. |
| Espera por selector desde Playwright | Funciona | `locator.waitFor({ state: 'attached' })` detecta la inserción posterior de un nodo. Un selector ausente vence con `TimeoutError`. Esta prueba usa el cliente CDP. |
| Páginas, contextos y cookies | Funciona | Creación y cierre de páginas y de contextos sucesivos, recepción de `Set-Cookie`, `context.addCookies()` y aislamiento de la cookie agregada entre dos conexiones simultáneas. |
| Proxy HTTP y HTTPS | Funciona | El perfil `residential` recorre la redirección y los subrecursos HTTP y HTTPS a través de Squid y un upstream Basic local. Se observó `CONNECT` y se validó el certificado HTTPS con la CA del fixture. El escenario usa un upstream de prueba. |
| Cliente Python | Funciona | `connect_over_cdp()` con Bearer, navegación con redirección, lectura de contenido dinámico y cierre de contexto y navegador. |
| Cola compartida con `/v1/fetch` | Funciona | Tres sesiones CDP y dos fetch retienen cinco cupos. La sexta solicitud espera hasta que se libera el cupo de una sesión y las métricas vuelven a cero tras el cierre de todos los trabajos. La suite del supervisor también mide los procesos vivos. |
| Popup | Funciona | Un enlace con `target="_blank"` emite el evento `popup` y Playwright lee el DOM de la nueva página. |
| Interceptación con `page.route()` | Funciona | `route.fulfill()` reemplaza la respuesta JSON de una llamada `fetch`. El DOM refleja el reemplazo y el origen de prueba confirma que el recurso interceptado quedó sin solicitar. |
| Iframe del mismo origen | Parcial | El elemento y su atributo `src` están accesibles. También funciona navegar al `src` como página principal. En la página original Lightpanda no solicitó el documento hijo ni registró un frame adicional. `frameLocator()` agotó el timeout. |
| Descarga con `Content-Disposition: attachment` | Parcial | Se emite `download`, `suggestedFilename()` devuelve el nombre esperado y `failure()` devuelve `null`. Con el navegador y el cliente en contenedores separados, `download.createReadStream()` devuelve cero bytes en este escenario. |

El iframe también agotó el timeout con Lightpanda directo y funcionó en el control Browserless self-hosted v2.66.0. La lectura del archivo descargado funcionó con Lightpanda directo cuando el navegador y el cliente compartían contenedor. Al separarlos, el control Browserless también devolvió cero bytes con `createReadStream()`. La comparación se limita a estas operaciones, fixtures y versiones. [Conexión CDP en Playwright](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp) · [Playwright en Lightpanda](https://lightpanda.io/docs/usage/cdp/playwright)

## Reproducir

Desde la raíz del repositorio con Docker para contenedores Linux, ejecutá estos comandos en una shell POSIX. El script inicia la imagen de producción con una configuración de prueba, crea la CA y corre los clientes y el sitio local en el mismo espacio de red del navegador. Los sistemas de archivos de los contenedores son independientes y las pruebas corren sin red externa.

```sh
docker build --tag pandagang:production-local .
docker build --tag pandagang-cdp-smoke -f tests/cdp/Dockerfile .
sh tests/cdp/run-compatibility.sh pandagang:production-local pandagang-cdp-smoke
```

Para repetir con el artefacto publicado, usá su digest como primer argumento.

```sh
image='ghcr.io/barrionuevo-agustin/pandagang@sha256:fd0e9d265599bb1dd5378fe752f09ae5c25809463169532d7869213d88be44b2'
docker pull "$image"
sh tests/cdp/run-compatibility.sh "$image" pandagang-cdp-smoke
```

El workflow [CI](../.github/workflows/ci.yml) ejecuta la suite y, en un paso separado, comprueba el arranque con la configuración de producción predeterminada. Los dos casos `TODO` siguen ejecutándose y reportan su resultado. Para correr los casos avanzados como diagnóstico estricto contra un control, ejecutá `node --test advanced.test.mjs` en la imagen de pruebas con `CDP_PROBE_ENDPOINT` apuntando a su WebSocket y con loopback compartido para que el navegador alcance el sitio de prueba.
