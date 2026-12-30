# PandaGang · plan de implementación de la v0.2

La v0.2 amplía la compatibilidad comprobada con Playwright sobre CDP y permite que n8n espere contenido dinámico y reciba datos por selector desde `POST /v1/fetch`. La imagen sigue usando Lightpanda como motor. La integración de Chromium queda para una versión posterior.

## 1. Validar Playwright antes de ampliar la API

- Extender la suite de `tests/cdp` con fixtures locales y resultados esperados explícitos. Ejecutar contra la imagen de producción de PandaGang con las versiones fijadas en el repositorio. Usar Lightpanda directo y Browserless como controles de diagnóstico cuando falle un caso.
- Cubrir como requisitos de release la conexión con Bearer, navegación con redirecciones, formularios con JavaScript, evaluaciones en la página, espera por selectores, cookies y aislamiento entre sesiones, creación y cierre de páginas y contextos. Repetir los flujos principales mediante HTTP y HTTPS con un perfil de proxy local autenticado.
- Caracterizar aparte iframes, popups, descargas y `route()`. Registrar cada capacidad como comprobada, parcial o sin soporte, indicando el comando CDP o comportamiento observado. Hacer un smoke en Python y fijar las versiones de ambos clientes antes de publicarlas como probadas.
- Publicar la matriz por versión y mantener los casos requeridos en CI. Correr los scripts reales de los usuarios como piloto cuando estén disponibles. `connectOverCDP()` es la interfaz de la release. [Playwright sobre CDP](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp) · [Playwright con Lightpanda](https://lightpanda.io/docs/usage/cdp/playwright)

**Aceptación.** Pasan todos los casos requeridos en la imagen de producción. La matriz registra el resultado de los casos avanzados y permite reproducir cada prueba. Con cinco procesos ocupados por una combinación de CDP y fetch, una sexta solicitud espera en la cola compartida hasta que se recolecta un proceso.

**Resultado del hito.** Pasaron los flujos requeridos y los clientes Node.js y Python contra el Dockerfile de producción y la imagen v0.1.0 de GHCR. La [matriz de compatibilidad](playwright-compatibility.md) registra las limitaciones de iframes y descargas remotas, junto con los comandos para verificar la misma combinación de versiones. El piloto con scripts de usuarios queda pendiente de disponer de esos scripts.

## 2. Agregar espera por selector a `POST /v1/fetch`

- Aceptar `wait_for` como objeto opcional con `selector` CSS y `timeout_ms` entero positivo. Proponer un valor predeterminado de 5.000 ms. La búsqueda empieza a partir de la navegación del documento principal y se satisface cuando el selector tiene una coincidencia en ese DOM, incluso si está oculta. Probar contenido que aparece después de una petición asíncrona.
- La espera comparte el presupuesto de `session_timeout_ms` con navegación, lectura y extracción. La cola conserva su propio plazo. Un selector válido que no aparece devuelve `504` con `error: "selector_timeout"`. Un selector sintácticamente inválido devuelve `422` con `error: "invalid_selector"`. El timeout general y los demás estados conservan su contrato.
- Probar en Lightpanda fijado la navegación, el estado del documento final y la lectura del DOM mediante CDP privado. Para solicitudes con opciones nuevas, reutilizar la conexión al socket Unix y el supervisor para conducir un único proceso Lightpanda. Correlacionar comandos y eventos y limitar los mensajes y resultados. Confirmar el soporte de `LP.getPageStatus` o registrar el estado de la navegación principal mediante CDP en el prototipo. Las solicitudes con el cuerpo anterior conservan el camino de `lightpanda fetch`. [Dominio LP de CDP](https://lightpanda.io/docs/reference/cdp-lp-domain)

**Aceptación.** La imagen responde de forma determinista para selector presente, demorado, ausente e inválido. Una desconexión HTTP, un fallo del motor o un apagado cancela el trabajo y recolecta el proceso. Se conserva el comportamiento de las solicitudes existentes.

**Resultado del hito.** La [prueba de producción](../tests/cdp/production.test.mjs) verificó el selector presente y oculto tras una redirección, una inserción tras una petición HTTP asíncrona, el `504 selector_timeout` por ausencia y el `422 invalid_selector` antes de navegar. También verificó el límite de la captura de HTML. La [guía de n8n](deployment.md#esperar-contenido-dinámico-por-selector-en-la-v02) documenta el cuerpo JSON y la diferencia entre el plazo de selector y el de sesión.

## 3. Agregar extracción estructurada y documentar n8n

```json
{
  "url": "https://example.com/productos",
  "proxy": "direct",
  "wait_for": { "selector": ".producto", "timeout_ms": 4000 },
  "extract": {
    "titulo": { "selector": "h1" },
    "enlaces": {
      "selector": ".producto a",
      "attribute": "href",
      "many": true
    }
  }
}
```

- `extract` mapea nombres a selectores CSS del documento principal. Por defecto devuelve el `textContent` recortado de la primera coincidencia. `attribute` devuelve el valor literal del atributo. `many: true` devuelve un arreglo en orden del DOM. Sin coincidencias devuelve `null` o `[]`, respectivamente. Un atributo ausente vale `null`.
- Añadir `data` al JSON cuando el cliente envíe `extract` y conservar `url`, `http_status`, `title` y `html`. Tomar la extracción y la captura HTML en el mismo estado del DOM. Con `wait_for` se ejecutan al encontrar el selector. Con `extract` solo se ejecutan después de `DOMContentLoaded` en la navegación final. Ejemplo de resultado para n8n: `"data": { "titulo": "Productos", "enlaces": ["/productos/uno", "/productos/dos"] }`.
- Ejecutar una rutina fija y pasar selectores y atributos como datos. Proponer un máximo de 32 campos, 512 bytes por selector y 500 coincidencias por campo, dentro de los límites existentes de 16 KiB de entrada y 2 MiB de salida. Validar forma y cotas de entrada antes de admitir la solicitud. Si la extracción excede el presupuesto, devolver un error explícito sin resultados parciales. Conservar el perfil seleccionado al arrancar.
- Actualizar la guía de despliegue con el nodo HTTP Request, el acceso a `$json.data` y ejemplos para tratar `null`, `selector_timeout` y el `429` con `Retry-After`.

**Aceptación.** Pruebas contra la imagen verifican resultados escalares y múltiples, atributos, campos ausentes, HTML y estado de origen tras redirección. Un fixture confirma que la extracción incluye cambios de JavaScript ocurridos durante la espera. La combinación de fetch y CDP sigue respetando un proceso por solicitud admitida y un máximo total de cinco procesos vivos.

**Resultado del hito.** La [suite de producción](../tests/cdp/production.test.mjs) verificó texto, atributos literales, arreglos ordenados, valores ausentes y la captura conjunta de datos y HTML después de `wait_for`. También comprobó los límites y la conservación del estado HTTP de origen tras redirección. El escenario mixto de producción ocupó cinco cupos con CDP, fetch y extracción, y verificó que la sexta solicitud esperara. La [guía de n8n](deployment.md#extraer-datos-por-selector-en-n8n-con-la-v02) incluye el cuerpo de ejemplo y las expresiones para consumir datos y manejar errores.

## 4. Medir, publicar y decidir el alcance de la migración

- Conservar la [línea base de la imagen pública v0.1.0](benchmark-v0.1.0-ghcr.md). Repetir la carga Playwright contra la candidata v0.2 y Browserless self-hosted con una y cinco sesiones, la misma máquina, versiones fijadas, límites de Docker y tres repeticiones por combinación.
- Medir por separado la API HTTP de la v0.2 en dos flujos, HTML simple y selector que aparece tras una carga asíncrona más extracción de campos. Para Browserless, verificar qué endpoint de la imagen comparada permite el mismo resultado. Registrar toda transformación del cliente, igualar esperas y validar los valores devueltos en cada sistema. Si un escenario carece de salida equivalente, registrar la diferencia en la matriz y excluirlo de las cifras comparativas de rendimiento.
- Registrar p50, p95 y p99, sesiones exitosas por segundo, tasa de errores, CPU por éxito, RAM, tamaño de imagen y E/S de disco. Verificar por separado ráfagas con la capacidad fijada en cinco, rechazos, tiempos de cola y limpieza. Investigar cualquier degradación reproducible del camino CDP y del fetch existente respecto de la línea base.
- Publicar metodología, comandos y datos crudos en GitHub. Actualizar el resumen del README y de la web en español e inglés con versiones, alcance, éxito y resultados de cada escenario equivalente.

**Aceptación.** CI pasa sobre la imagen candidata y la matriz identifica qué flujos pueden migrar. Los resultados etiquetan la versión y se pueden recalcular desde los datos publicados. La decisión de migrar un flujo depende de que supere sus comprobaciones funcionales y sus objetivos de latencia y errores.

**Resultado del hito de benchmark.** El [informe de la candidata v0.2](benchmark-v0.2.md) registra 2.400 operaciones correctas en tres cargas medidas por separado a una y cinco operaciones concurrentes. Incluye Playwright por CDP, HTML estático por HTTP y espera con extracción por HTTP. La comparación HTTP usa una función Puppeteer de Browserless que devuelve los mismos campos comprobados por el cliente. El informe enlaza los datos crudos, los comandos y el commit de la imagen candidata.
