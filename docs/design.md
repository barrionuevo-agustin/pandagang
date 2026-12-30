# PandaGang · diseño de la v0.1

PandaGang será un servicio autohospedado que asigna un proceso Lightpanda a cada conexión CDP de Playwright. Su función es gestionar capacidad, arranque, limpieza y selección del proxy de salida. El cliente conserva el control del navegador. La primera versión se dirige a equipos que automatizan navegación HTTP, consultan el DOM y ejecutan JavaScript en páginas compatibles con Lightpanda.

Browserless sirve como referencia para la experiencia de conexión, concurrencia, cola y tiempo máximo por sesión. La compatibilidad se publicará por flujo de Playwright y versión del motor. Lightpanda calcula un layout aproximado y su cobertura de Web APIs evoluciona con cada versión. Las pruebas visuales con fidelidad de Chromium y la compatibilidad con las API REST de Browserless quedan fuera de la v0.1. [Concurrencia en Browserless](https://docs.browserless.io/enterprise/terminology) · [Lightpanda y su cobertura](https://lightpanda.io/docs/core-concepts/what-is-lightpanda) · [Playwright sobre CDP](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp)

## Arquitectura

```mermaid
flowchart LR
    PW[Playwright] -->|CDP sobre WSS| PG[PandaGang en Rust]
    PG -->|CDP sobre socket Unix| LP[Lightpanda por sesión]
    LP -->|Perfil directo| WEB[Sitio destino]
    LP -->|Perfil residencial| E[Proxy de salida privado]
    E --> DI[DataImpulse]
    DI --> WEB
```

- **Un binario Rust en un nodo Linux.** `axum` para HTTP y WebSocket, `tokio` para E/S, tiempos y procesos, `tokio-tungstenite` para la conexión WebSocket hacia el motor, y `tracing` para registrar eventos. La configuración, los permisos de sesión y la cola viven en memoria. Linux es el destino inicial. En Windows, el desarrollo se puede hacer desde WSL2. [WebSocket en Axum](https://docs.rs/axum/latest/axum/extract/ws/struct.WebSocketUpgrade.html) · [WebSocket sobre un flujo existente](https://docs.rs/tokio-tungstenite/latest/tokio_tungstenite/fn.client_async.html) · [Instalación de Lightpanda](https://lightpanda.io/docs/open-source/installation/)
- **Un proceso efímero por sesión.** Crear un directorio con permisos privados y ruta corta, lanzar `lightpanda serve --unix-socket <ruta>` con argumentos estructurados, y conectar al WebSocket interno. El socket privado evita tener que asignar puertos TCP por sesión. Usar un directorio de trabajo nuevo y desactivar persistencia compartida de cookies y caché. Los procesos acotan la contaminación de estado y el impacto de un fallo del motor. [Opciones de `lightpanda serve`](https://lightpanda.io/docs/reference/cli/serve)
- **Reenvío bidireccional de CDP.** Reenviar el contenido de cada mensaje de datos sin deserializar JSON ni modificar IDs, eventos o payloads. Limitar tamaño de mensaje y buffers en ambos extremos, y aplicar backpressure y tiempo máximo de escritura. Cada enlace WebSocket gestiona sus propios `ping`, `pong` y cierre. El tráfico HTTP/HTTPS del sitio circula por Lightpanda y su salida configurada. [Límites de WebSocket en Axum](https://docs.rs/axum/latest/axum/extract/ws/struct.WebSocketUpgrade.html)

## API propuesta

| Ruta | Contrato |
| --- | --- |
| `GET /cdp?proxy=direct` | Upgrade a WebSocket. Acepta `Authorization: Bearer <token>` y un nombre de perfil configurado por el operador. Si falta `proxy`, usa el perfil predeterminado. |
| `POST /v1/fetch` | Recibe `url` y `proxy` opcional. Devuelve URL final, estado del sitio, título y HTML del DOM. Comparte autenticación, cola, cupos y perfiles con CDP. |
| `GET /healthz` | Liveness del gateway. |
| `GET /readyz` | Readiness del servicio tras inicializar la configuración y las dependencias locales. Devuelve `503` durante el drenado. La saturación se informa en `/cdp`. |
| `GET /metrics` | Métricas Prometheus en una interfaz administrativa privada. |

El cliente pasa un `ws://` para desarrollo local o `wss://` para un despliegue con TLS. La URL WebSocket directa permite entregar la sesión en un solo paso. El descubrimiento HTTP vía `/json/version` y las sesiones reconectables quedan para una revisión posterior del contrato. [API de `connectOverCDP`](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp)

El [despliegue de producción](deployment.md) empaqueta el gateway y Lightpanda en una imagen. Para las solicitudes HTTP de n8n, el supervisor ejecuta `lightpanda fetch` con un permiso del mismo semáforo y devuelve el resultado JSON de una navegación puntual.

Ejemplo del cliente para la API propuesta. `FIXTURE_URL` apunta a una página de prueba accesible desde la salida elegida.

```ts
import { chromium } from 'playwright-core';

const browser = await chromium.connectOverCDP(
  'wss://panda.example.com/cdp?proxy=residential',
  {
    headers: { Authorization: `Bearer ${process.env.PANDAGANG_TOKEN}` },
    timeout: 15_000,
  },
);

try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(process.env.FIXTURE_URL!, { waitUntil: 'domcontentloaded' });
  console.log(await page.locator('h1').textContent());
} finally {
  await browser.close();
}
```

## Admisión y ciclo de vida

```text
queued → starting → active → stopping → closed
queued → rejected
starting → stopping → closed
```

1. Validar el upgrade, token y perfil antes de ocupar capacidad. Un límite de sesiones y una cola FIFO acotada regulan la admisión. Los turnos cancelados o vencidos se retiran de la cola.
2. Al obtener el permiso, el supervisor adquiere la propiedad del proceso, del directorio y del permiso. El proceso recibe un plazo propio para que PandaGang complete el handshake CDP interno. Reintentar la conexión local mientras el proceso arranca, dentro del plazo. Enviar el `101` al cliente una vez conectado el backend. Si el cliente se desconecta o falla su upgrade, el supervisor sigue siendo responsable de limpiar.
3. La sesión termina por cierre de un WebSocket, vencimiento de su duración máxima, muerte del proceso o apagado del servicio. Cerrar ambos WebSockets, terminar el proceso con un plazo de gracia, forzar su salida si hace falta, esperar su recolección y retirar archivos temporales. Liberar el permiso después de recolectar el proceso. `kill_on_drop` sirve de respaldo al cierre explícito. [Gestión de procesos en Tokio](https://docs.rs/tokio/latest/tokio/process/)
4. Con `SIGTERM`, marcar el servicio como no listo, rechazar nuevas solicitudes y cancelar la cola. Dar a las sesiones activas un plazo de drenado y forzar el cierre de las restantes. Configurar el supervisor del despliegue para que cierre el grupo de procesos o el contenedor si el gateway muere abruptamente.

| Situación antes de `101` | Respuesta propuesta |
| --- | --- |
| Parámetros o upgrade inválidos | `400` |
| Credencial ausente o inválida | `401` |
| `Origin` no permitido | `403` |
| Cola llena o espera agotada | `429` con `Retry-After` |
| Lightpanda termina o falla el handshake interno | `502` |
| Arranque del motor excede su plazo | `504` |
| Servicio en drenado | `503` |

Después de `101`, una condición terminal cierra el WebSocket y registra un motivo de baja cardinalidad. Un error de navegación o de proxy pertenece al flujo de Playwright una vez establecida la sesión. Los plazos de espera del cliente y del reverse proxy tienen que cubrir la suma de cola y arranque, con margen para la red.

### Configuración inicial

Los valores son puntos de partida para medir en Linux.

```toml
listen = "127.0.0.1:8080"
lightpanda_path = "/usr/local/bin/lightpanda"
max_sessions = 4
max_queued = 8
queue_timeout_ms = 3000
startup_timeout_ms = 5000
session_timeout_ms = 60000
default_proxy = "direct"

[proxies.direct]
kind = "direct"

[proxies.residential]
kind = "http"
server = "http://egress-private:3128"
```

El token se carga desde un secreto del despliegue. El límite de sesión empieza al abrir el WebSocket público. `max_queued = 0` habilita rechazo inmediato al agotar la capacidad. Los límites de mensajes, buffers, escrituras y drenado deben quedar explícitos en el código y ser verificables con pruebas de carga.

## Salida residencial con DataImpulse

1. El cliente elige un perfil por nombre. El operador registra el servidor de salida. Un perfil HTTP pasa a Lightpanda mediante `--http-proxy`. El perfil `direct` inicia el motor con un entorno de red explícito, sin heredar variables de proxy del gateway. [Proxy local de Lightpanda](https://lightpanda.io/docs/guides/configure-a-proxy)
2. Para la **prueba de integración**, Lightpanda permite pasar autenticación Basic en la URL del proxy. Probar este camino con credenciales de prueba en un entorno aislado para confirmar GET HTTP y HTTPS mediante `CONNECT`. Para el **despliegue documentado**, usar un proxy de salida privado que lea el secreto del proveedor, autentique contra DataImpulse y reenvíe HTTP y túneles `CONNECT` manteniendo la validación TLS de los sitios. Squid con un upstream autenticado y salida directa desactivada es un candidato para validar. Así, Lightpanda recibe únicamente la dirección del proxy privado y las credenciales quedan fuera de los argumentos de sus procesos. El coste del salto adicional se mide por separado. [Autenticación en Lightpanda](https://lightpanda.io/docs/guides/configure-a-proxy) · [Jerarquía de proxies en Squid](https://wiki.squid-cache.org/Features/CacheHierarchy) · [Salida mediante el proxy padre](https://www.squid-cache.org/Doc/config/never_direct/)
3. DataImpulse documenta `gw.dataimpulse.com:823` para HTTP con salida rotativa y puertos `10000–20000` para perfiles sticky. Empezar con perfiles definidos por el operador. Un perfil sticky estático puede compartir IP entre sesiones que usen la misma asignación, y el proveedor puede reemplazar un peer residencial que deje de estar disponible. Si los usuarios requieren afinidad independiente, una iteración posterior puede reservar configuraciones sticky por sesión y gestionar su liberación. Distinguir el TTL de PandaGang de la vigencia de la IP residencial. [Hosts](https://docs.dataimpulse.com/proxies/connection-hosts) · [Modos de conexión](https://docs.dataimpulse.com/proxies/types-of-connections) · [Intervalo de sesión](https://docs.dataimpulse.com/proxies/parameters/session-interval)

Validar con un destino público controlado que registre IP y solicitud. Verificar navegación, subrecursos, redirecciones, credenciales incorrectas y caída del proxy. La prueba de caída debe confirmar que el sitio no recibe una conexión directa. El perfil sticky se comprueba observando varias conexiones durante una ventana breve y registrando cualquier cambio de IP.

## Límites operativos y de confianza

- La v0.1 sirve a un equipo o un dominio de confianza por despliegue. Ejecutar el gateway y sus hijos sin privilegios, con límites de CPU, memoria y PID a nivel de servicio o contenedor. Antes de admitir usuarios mutuamente desconfiados, separar identidad, sistema de archivos y red por worker y aplicar cuotas por cliente.
- Usar TLS en el ingreso remoto, validar `Host` con la configuración del despliegue y rechazar `Origin` del navegador por defecto. El token viaja en el encabezado. Los logs omiten credenciales, cabeceras, contenido CDP y URLs de navegación. Construir el handshake interno con un destino fijo generado por PandaGang, sin propagar cabeceras de autenticación del cliente. [Opciones de exposición de CDP en Lightpanda](https://lightpanda.io/docs/reference/cli/serve)
- Aplicar la política de salida fuera de CDP. En un worker con salida obligatoria por proxy, permitir red únicamente al proxy y a las dependencias expresamente autorizadas, como el resolver. Para salida directa, bloquear redes internas, interfaces de gestión y metadatos de infraestructura salvo permiso explícito. Aplicar restricciones equivalentes al proxy donde resuelva el destino y probar redirecciones, subrecursos, IPv4 e IPv6. Considerar `--block-private-networks` de Lightpanda como una capa adicional y comprobar su interacción con el relay privado en la versión fijada. [Opciones de red de Lightpanda](https://lightpanda.io/docs/reference/cli/common-options)
- Para el despliegue v0.1 con salida obligatoria, publicar solamente perfiles autorizados de ese tipo y configurar uno como predeterminado. Si se necesitan simultáneamente salida directa y residencial con políticas de red diferentes, separar despliegues en la v0.1.
- PandaGang usa la licencia MIT. La imagen de producción incluye el binario de Lightpanda, que declara AGPL-3.0-only, y distribuye sus avisos y referencias a las fuentes de la versión empaquetada. [Licencia de PandaGang](../LICENSE) · [Avisos de terceros](../THIRD_PARTY_NOTICES.md)

## Secuencia de implementación

El [plan de implementación](implementation-plan.md) detalla los entregables, las pruebas de aceptación y el benchmark contra Browserless.

| Paso | Entrega | Criterio de aceptación |
| --- | --- | --- |
| 1. Prueba de viabilidad | Fijar una versión estable de Lightpanda y una versión de Playwright. Probar CDP directo, por socket Unix y con un proxy Basic. | Flujos reproducibles de Node.js con `newContext`, navegación, lectura del DOM, evaluación JS y cierre. HTTPS y subrecursos pasan por un proxy controlado. Registrar versiones y resultados. |
| 2. Gateway | Un crate con módulos de configuración, HTTP, admisión, supervisor y relay CDP. Implementar `/cdp` y cierre ordenado. | Prueba del flujo íntegro por el gateway, cola FIFO y `429`, startup fallido, proceso caído, cliente desconectado durante cola o upgrade, y `SIGTERM`. Sin procesos, permisos ni sockets de sesión huérfanos al terminar las pruebas. |
| 3. Proxies y despliegue | Perfiles de salida, guía Linux con proxy privado, métricas básicas, ejemplos Playwright y CI sin secretos. | Proxy local simulado en CI. Prueba optativa con una cuenta DataImpulse y destino propio para validar la salida residencial real. Error de autenticación y caída del proxy sin salida directa. |
| 4. Medición y publicación | Benchmark reproducible y matriz de compatibilidad. | Publicar la carga, hardware, versiones, latencias, memoria y tasa de éxito. Documentar la configuración probada y fijar las versiones soportadas. |

Para el benchmark, comparar Playwright → Lightpanda directo con Playwright → PandaGang → Lightpanda, usando la misma versión y una página controlada. Para la comparación de arranque, iniciar un proceso Lightpanda por sesión también en la línea base. Medir por separado espera en cola, tiempo de arranque y handshake, tiempo hasta la primera acción satisfactoria, consumo CPU, memoria del gateway en reposo y memoria del despliegue a diferentes concurrencias. Publicar p50/p95/p99 de latencia, sesiones completadas por segundo y errores. Medir luego las mismas rutas con el proxy privado y con DataImpulse para distinguir el coste de orquestación del coste de salida.

Como objetivos preliminares, medir si el gateway queda por debajo de 20 MiB de RSS en reposo y si el relay añade menos de 5 ms al p95 de ida y vuelta de un comando CDP pequeño en localhost, tras el handshake y sin saturación. Fijar objetivos de concurrencia y latencia de sesión con los resultados de la primera medición. Si se compara con Browserless sobre Chromium, publicar la comparación como rendimiento de dos sistemas completos y usar solo flujos que ambos completen con resultados equivalentes.

La primera versión arranca procesos bajo demanda. Un pool de procesos precalentados se justifica si el arranque domina la latencia p95 y el ahorro compensa la memoria en reposo. En ese caso, empezar con procesos precalentados de un solo uso, asociados al perfil de salida. Las métricas mínimas son sesiones por estado y motivo de cierre, latencias de cola y arranque y fallos del motor. La matriz empieza por navegación, formularios, cookies y aislamiento entre sesiones; cada capacidad se presenta como verificada solo tras pasar sobre la combinación publicada.
