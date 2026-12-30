# PandaGang · plan de implementación de la v0.1

La primera versión entrega un gateway Rust para Linux que conecta Playwright con Lightpanda por CDP. Incluye concurrencia y cola configurables, sesiones efímeras, perfiles de salida HTTP y un despliegue documentado con DataImpulse. Este plan desarrolla el [diseño de arquitectura](design.md) y define qué se debe verificar antes de publicar la versión.

## Orden de trabajo

### 1. Validar Lightpanda y Playwright en Linux

- Inicializar un único crate con `Cargo.lock`, configuración de CI en Linux y una ruta explícita al ejecutable de Lightpanda. Fijar una versión estable del motor y una versión exacta de `playwright-core` para las pruebas. Usar WSL2 como entorno de desarrollo opcional en Windows.
- Probar primero la conexión TCP directa con `chromium.connectOverCDP()`. Repetir el flujo a través del socket Unix, haciendo que un cliente WebSocket interno valide el host y la ruta que acepta el motor.
- Crear un sitio local reproducible con HTML, JavaScript externo, una petición JSON y un formulario. Verificar creación de contexto, navegación, lectura de DOM, evaluación JS, cookies y cierre. Probar también el arranque con proxy Basic mediante HTTP y HTTPS `CONNECT` contra un proxy de prueba.
- **Criterio de aceptación.** Registrar la combinación de versiones y los flujos que pasan. Confirmar que el flujo mínimo funciona antes de acoplar el motor al gateway. [Playwright sobre CDP en Lightpanda](https://lightpanda.io/docs/usage/cdp/playwright) · [Socket Unix en Lightpanda](https://lightpanda.io/docs/reference/cli/serve)

**Resultado del hito.** En Linux `amd64` con Lightpanda `1.0.11`, `playwright-core` `1.66.1` y Node.js `24.19.0`, pasaron las pruebas por TCP, por socket Unix con permisos `0600` y con un proxy Basic local para HTTP y HTTPS `CONNECT`. Cada flujo verificó contexto, navegación, DOM, JavaScript, formulario, cookies y cierre. La prueba Unix usa un puente TCP de loopback para que Playwright acceda al socket. Los [comandos de reproducción](../README.md#build-and-verify) están en el README.

### 2. Implementar el gateway y el supervisor

- Implementar `GET /cdp` con Axum y Tokio. Validar credenciales, `Host`, `Origin` y perfil de salida antes de admitir la sesión. Abrir la conexión CDP interna antes de responder con `101`. Reenviar mensajes con límites de tamaño y escritura en ambas direcciones.
- Lanzar un proceso Lightpanda por conexión admitida. El supervisor posee el proceso, el socket y el permiso de concurrencia. Cierra y recolecta el proceso ante desconexión, timeout, fallo de arranque, fallo de upgrade o apagado. Publicar `/healthz` y `/readyz`.
- Gestionar la capacidad con `max_sessions`, `max_queued`, `queue_timeout_ms`, `startup_timeout_ms` y `session_timeout_ms`. Aceptar `max_sessions` mayor o igual a uno y `max_queued = 0` para deshabilitar la espera. Validar la configuración al iniciar. Aplicar los cambios al reiniciar el gateway de forma ordenada.
- **Criterio de aceptación.** Con `max_sessions = 5`, contar como máximo cinco procesos vivos, incluidos los que arrancan o se cierran. Mantener cinco sesiones abiertas, enviar solicitudes adicionales y comprobar cola FIFO, cancelación, expiración y `429`. Una solicitud en cola empieza a lanzar su proceso cuando el supervisor ha recolectado el anterior. Tras cerrar todas las sesiones, verificar que no quedan procesos ni sockets de sesión.

**Resultado del hito.** El gateway expone `/cdp`, `/healthz` y `/readyz`. La [prueba de integración](../tests/cdp/gateway.test.mjs) abre cinco sesiones reales, deja dos solicitudes en cola y verifica `429` para una solicitud adicional. Detiene uno de los cinco motores durante el cierre y verifica que el siguiente arranque ocurre después de recolectarlo. La prueba observa un pico de cinco procesos, siete procesos iniciados y recolectados en total, y ningún proceso ni socket de sesión restante. También cubre cancelación en cola y en el arranque, vencimientos, caída del motor y drenado con `SIGTERM`. Los [comandos de reproducción](../README.md#integration-tests) figuran en el README.

### 3. Integrar proxies y preparar el despliegue

- Incorporar perfiles de salida por nombre y un perfil predeterminado. Documentar un despliegue Linux sin privilegios, con TLS en el ingreso remoto y un proxy privado que autentique contra DataImpulse. Probar la salida obligatoria desde la red del worker y el cierre sin conexión directa cuando el proxy falla.
- Exponer métricas de sesiones activas y en cola, espera, arranque y motivos de cierre. Mantener credenciales y contenido de navegación fuera de los logs. Documentar tiempos de espera del cliente, proxy inverso, cola y sesión.
- **Criterio de aceptación.** CI verifica HTTP y HTTPS, redirecciones, subrecursos, autenticación fallida y caída del proxy con destinos de prueba. Antes de declarar compatibilidad con DataImpulse, verificar la IP de salida en un destino controlado mediante una prueba manual con una cuenta autorizada. Registrar si se validó el perfil rotativo, el sticky o ambos. [Configuración del proxy en Lightpanda](https://lightpanda.io/docs/guides/configure-a-proxy) · [Modos de conexión de DataImpulse](https://docs.dataimpulse.com/proxies/types-of-connections)

**Resultado del hito.** El gateway admite perfiles `direct` y `http` por sesión y aplica el perfil predeterminado cuando se omite `proxy`. Con Squid `6.13` y un proxy Basic local, la prueba de integración verificó navegación HTTP, HTTPS por `CONNECT`, redirecciones y subrecursos. Las credenciales incorrectas y la caída del relay dejaron el destino sin solicitudes directas. La suite también verifica la exposición de métricas en un listener de loopback separado. La [guía de DataImpulse](dataimpulse.md) documenta la configuración rotativa y sticky. La validación con una cuenta del proveedor queda pendiente.

### Despliegue de producción y API para n8n

La [imagen de producción](../Dockerfile) empaqueta el binario Rust optimizado y Lightpanda `1.0.11` bajo un usuario sin privilegios. `POST /v1/fetch` entrega el DOM y el estado del sitio en JSON. Las pruebas verifican HTTP y CDP contra la imagen, y comprueban que fetch y Playwright comparten la cola FIFO, los cupos y los perfiles. También verifican que el supervisor recolecta el proceso ante un timeout o una desconexión HTTP. La [guía de despliegue](deployment.md) incluye los comandos Docker y la configuración del nodo HTTP Request de n8n.

### 4. Ejecutar el benchmark y publicar la v0.1

- Ejecutar la comparación sobre la misma máquina Linux cuando el gateway, el supervisor y el control de concurrencia estén integrados. Publicar la configuración, los resultados y la matriz de compatibilidad antes de hacer afirmaciones de rendimiento.
- **Criterio de aceptación.** El benchmark se reproduce a partir de versiones y configuraciones fijadas, informa fallos junto con latencias y permite distinguir el consumo del sistema completo del coste que añade PandaGang a Lightpanda.

**Comparación ejecutada.** El [informe de PandaGang frente a Browserless](benchmark-results.md) registra 1.200 sesiones medidas con Playwright a concurrencias de uno y cinco. Incluye CPU, RAM, disco, latencia, datos crudos y comandos de reproducción. La corrida compara los sistemas completos.

**Release preparada.** Las [notas de v0.1.0](../CHANGELOG.md) y el [proceso de release](releasing.md) acompañan el workflow que valida y publica la imagen Linux `amd64` en GHCR al publicar la release estable en GitHub. La imagen conserva los [avisos de licencia y las referencias a las fuentes](../THIRD_PARTY_NOTICES.md) de sus componentes.

## Benchmark comparativo previsto

La comparación principal será **Playwright → PandaGang → Lightpanda** frente a **Playwright → Browserless self-hosted → Chromium**. Ambas rutas usarán el mismo cliente Playwright, `connectOverCDP()` y el mismo sitio de prueba. Para medir el coste de orquestación, añadir una tercera ruta, **Playwright → Lightpanda directo**, con un proceso recién iniciado por sesión y la misma versión de Lightpanda que PandaGang. Si resulta útil medir un proceso Lightpanda ya iniciado, publicar esa variante como escenario separado. [Conexión Playwright a Browserless](https://docs.browserless.io/overview/getting-started/connect-playwright) · [Despliegue de Browserless](https://docs.browserless.io/enterprise/open-source)

### Condiciones y carga

- Fijar versión del motor, versión de Playwright, commit de PandaGang e imagen de Browserless por digest. Registrar CPU, memoria, arquitectura, kernel, runtime de contenedores y límites de recursos. Medir gateway y browser juntos en cada escenario, con el cliente Playwright y el sitio de prueba fuera del grupo de recursos medido. Ejecutar un sistema a la vez y alternar el orden entre repeticiones.
- Usar dos flujos compartidos. El primero navega a una página HTML y verifica campos del DOM. El segundo carga JavaScript y JSON, completa un formulario y verifica el resultado. Cada flujo abre un WebSocket nuevo, crea un contexto, comprueba los datos esperados y cierra la sesión. Registrar por separado los flujos que un motor no pueda completar de manera equivalente.
- Medir reposo, concurrencias sostenidas de **1 y 5**, y ráfagas de **10 y 25 conexiones** con capacidad configurada en **5**. Para ráfagas, fijar un tiempo de ocupación común por sesión para que la cola llegue a saturarse. Igualar los parámetros disponibles en ambos gateways, empezando por cinco sesiones, ocho en cola y 60 segundos de duración máxima. Registrar cualquier diferencia en política de espera o arranque que no pueda igualarse. [Variables `CONCURRENT`, `QUEUED` y `TIMEOUT` de Browserless](https://docs.browserless.io/enterprise/open-source)
- Separar arranque en frío del servicio, arranque de sesión con el servicio listo y carga estable tras calentamiento. Hacer al menos tres repeticiones por escenario y publicar el tamaño de muestra. Dimensionar la muestra antes de interpretar p99. La comparación principal usa una red local controlada. Si se mide DataImpulse con ambos sistemas, informar esa latencia en una corrida separada usando el mismo proveedor, perfil y destino.

### Métricas

| Dimensión | Qué medir |
| --- | --- |
| Latencia | Tiempo de `connectOverCDP()`, de conexión a resultado validado y de extremo a extremo hasta el cierre. Reportar p50, p95 y p99 con tamaño de muestra. La métrica interna de PandaGang desglosa cola y arranque. |
| Capacidad y errores | Sesiones correctas por segundo, tasa de éxito, rechazos, expiraciones, fallos de motor y máximo de sesiones simultáneas. Contabilizar las solicitudes fallidas aunque queden fuera de los percentiles de éxito. |
| CPU | Segundos de CPU totales del servicio y sus navegadores, media de núcleos ocupados durante la ventana y CPU por sesión correcta. |
| RAM | Memoria del grupo de procesos en reposo, durante carga y en el pico. Documentar si la métrica incluye caché de páginas. Medir el RSS del gateway por separado como dato de PandaGang. |
| Disco | Tamaño del artefacto de despliegue, cambio en la capa escribible y volúmenes o datos persistentes, y bytes de E/S a disco durante la corrida. Indicar si el tamaño reportado es comprimido o local, y reportar almacenamiento temporal en RAM por separado. |
| Red y procesos | Bytes RX/TX del servicio, pico de procesos y, si está disponible, descriptores abiertos. Distinguir procesos de hilos en el método de muestreo. |

Usar contadores del runtime o cgroups de Linux y conservar las muestras originales. Registrar el intervalo de muestreo y distinguir un máximo observado de un pico reportado por el kernel. Entregar un resumen por escenario junto con datos crudos de latencia, recursos y errores. La comparación de eficiencia requiere la misma salida funcional y una tasa de éxito comparable. [Estadísticas de Docker](https://docs.docker.com/reference/cli/docker/container/stats/) · [Campos de Docker Engine y cgroups](https://docs.docker.com/reference/api/engine/version/v1.57/operations/ContainerStats/)
