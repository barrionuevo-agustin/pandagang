# Desplegar PandaGang y usarlo desde n8n

La imagen de producción incluye el binario de PandaGang, Lightpanda `1.0.11` y la configuración inicial. El servicio se ejecuta con el usuario sin privilegios `lightpanda`. PandaGang administra los procesos del navegador y expone CDP y HTTP en el mismo puerto.

## Levantar la imagen

Para desplegar la v0.1.0 desde GHCR una vez publicada, descargá `ghcr.io/barrionuevo-agustin/pandagang:0.1.0` y usá esa referencia en `docker run`. El [proceso de release](releasing.md) describe la publicación y su verificación.

Desde la raíz del repositorio, cargá `PANDAGANG_TOKEN` en el entorno desde un secreto y ejecutá estos comandos.

```sh
docker build --tag pandagang:local .
docker run --rm --name pandagang --env PANDAGANG_TOKEN \
  --publish 127.0.0.1:8080:8080 pandagang:local
```

La configuración incluida escucha en el puerto `8080`, con cinco procesos simultáneos y hasta ocho solicitudes en cola. `GET /healthz` comprueba que el servicio está vivo y `GET /readyz` comprueba que está listo. Para ajustar límites, nombres admitidos o perfiles, copiá el [archivo de configuración](../deploy/pandagang.toml), editalo y montalo en `/etc/pandagang/pandagang.toml` como archivo de solo lectura. Los cambios se aplican al reiniciar.

Si n8n corre en Docker, conectá PandaGang a la misma red privada y usá `http://pandagang:8080/v1/fetch`. En esa red los contenedores se comunican por nombre y podés omitir la publicación del puerto. Si accedés por un dominio remoto, terminá TLS en el ingreso y agregá a `allowed_hosts` el `Host` que recibe PandaGang. Los perfiles DataImpulse pueden apuntar al relay privado de la misma red mediante su nombre de servicio. [Redes de Docker](https://docs.docker.com/engine/network/) · [Configuración de DataImpulse](dataimpulse.md)

## Configurar n8n

Usá un nodo **HTTP Request** con el método `POST` y la URL de PandaGang terminada en `/v1/fetch`. En **Authentication**, seleccioná **Generic Credential Type** y una credencial **Bearer Auth** con el valor de `PANDAGANG_TOKEN`. Activá **Send Body** con tipo **JSON**. El campo `url` acepta el destino y `proxy`, si está presente, selecciona un perfil registrado. [Nodo HTTP Request](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/) · [Credenciales HTTP Request](https://docs.n8n.io/integrations/builtin/credentials/httprequest/)

```json
{
  "url": "https://example.com/",
  "proxy": "direct"
}
```

La misma solicitud desde una terminal permite verificar la conectividad.

```sh
curl --silent --show-error --fail-with-body \
  --request POST http://127.0.0.1:8080/v1/fetch \
  --header "Authorization: Bearer ${PANDAGANG_TOKEN}" \
  --header 'Content-Type: application/json' \
  --data '{"url":"https://example.com/"}'
```

## Contrato de `POST /v1/fetch`

PandaGang acepta URLs absolutas `http://` y `https://` sin credenciales embebidas. Si omitís `proxy`, usa `default_proxy`. Al completar la navegación, devuelve `200` con la URL final tras redirecciones, el estado del sitio en `http_status`, el título y el HTML del DOM en `html`. Ante un `404` del sitio, el nodo sigue recibiendo el resultado y puede ramificar con `http_status`. Las solicitudes sin `wait_for` ni `extract` capturan el DOM al alcanzar la condición `settled` de Lightpanda. [Opciones de `lightpanda fetch`](https://lightpanda.io/docs/reference/cli/fetch)

```json
{
  "url": "https://example.com/",
  "http_status": 200,
  "title": "Example Domain",
  "html": "<!DOCTYPE html><html>…</html>"
}
```

| Estado de la API | Cuándo se devuelve |
| --- | --- |
| `400`, `415`, `422` | URL o perfil inválido, tipo de contenido incorrecto, cuerpo JSON inválido o selector CSS inválido. |
| `401`, `403` | Credencial ausente o inválida, u origen no autorizado. |
| `413` | Cuerpo de la solicitud mayor a 16 KiB. |
| `429` | Cola llena o tiempo de espera agotado. Incluye `Retry-After`. |
| `502` | Lightpanda no pudo completar la navegación o el resultado JSON superó 2 MiB. |
| `503` | El servicio está cerrando. |
| `504` | Se agotó el plazo de ejecución o el de espera del selector. |

Cada solicitud admitida de fetch inicia un proceso Lightpanda para esa navegación y comparte con Playwright el mismo `max_sessions`, `max_queued`, `queue_timeout_ms` y catálogo de proxies. La espera en cola es independiente de `session_timeout_ms`. Configurá el timeout de n8n con margen para ambos plazos. Si el cliente se desconecta, el supervisor cancela la navegación y mantiene el cupo hasta recolectar el proceso. El motor limita cada recurso de red de fetch a 16 MiB y PandaGang rechaza una salida demasiado grande sin entregar HTML parcial.

### Esperar contenido dinámico por selector en la v0.2

Agregá `wait_for` al cuerpo JSON del nodo HTTP Request de n8n. Este ejemplo espera que el documento principal contenga un elemento con `id="catalog"` y `data-ready="true"`.

```json
{
  "url": "https://example.com/catalogo",
  "wait_for": {
    "selector": "#catalog[data-ready=\"true\"]",
    "timeout_ms": 4000
  }
}
```

La espera empieza después de `DOMContentLoaded`. Una coincidencia en el DOM es suficiente, aunque el elemento esté oculto. El resultado conserva los campos del fetch y captura el HTML después de encontrar la coincidencia.

`selector` es un selector CSS de hasta 512 bytes. `timeout_ms` acepta enteros positivos hasta 4.294.967.295 y usa 5.000 ms si lo omitís. El arranque del motor, la navegación, la espera y la captura comparten el presupuesto de `session_timeout_ms`. El tiempo en cola se mide aparte.

| Si ocurre… | Respuesta de PandaGang |
| --- | --- |
| El selector CSS es inválido, está vacío o supera los 512 bytes | `422` con `error: "invalid_selector"` |
| El selector no aparece dentro de `wait_for.timeout_ms` | `504` con `error: "selector_timeout"` |
| Se agota el presupuesto general de la sesión | `504` con `error: "fetch_timeout"` |

### Extraer datos por selector en n8n con la v0.2

En el nodo **HTTP Request** que llama a `POST /v1/fetch`, conservá la credencial Bearer. En **Send Body** elegí **JSON** y **Using JSON** para pegar un cuerpo con las opciones anidadas. `extract` funciona por sí solo después de `DOMContentLoaded`. Si también definís `wait_for`, PandaGang espera la coincidencia y luego toma el HTML y los datos del mismo estado del DOM. [Opciones del nodo HTTP Request](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/#json)

```json
{
  "url": "https://example.com/productos",
  "wait_for": { "selector": ".producto", "timeout_ms": 4000 },
  "extract": {
    "titulo": { "selector": "h1" },
    "enlaces": { "selector": ".producto a", "attribute": "href", "many": true },
    "precio": { "selector": ".precio" }
  }
}
```

Cada campo usa un selector CSS del documento principal. Por defecto devuelve el `textContent` de la primera coincidencia, recortado al principio y al final. `attribute` lee el atributo del DOM y conserva su valor literal, como `/productos/uno` en un `href` relativo. Con `many: true`, la salida es un arreglo en orden del DOM. Un selector sin coincidencias da `null` o `[]`, según `many`. Un atributo ausente se representa como `null`, incluso dentro de un arreglo.

Cuando enviás `extract`, la respuesta agrega `data` junto a `url`, `http_status`, `title` y `html`. Un mapa de extracción vacío devuelve `data: {}`. Por ejemplo, `data` puede contener lo siguiente.

```json
{
  "titulo": "Productos",
  "enlaces": ["/productos/uno", "/productos/dos"],
  "precio": null
}
```

- Con la respuesta de solo cuerpo, usá `{{ $json.data.titulo }}` o `{{ $json.data.enlaces }}`. En un nodo **If**, `{{ $json.data.precio === null }}` detecta un precio ausente.
- Para ramificar por errores HTTP, activá **Never Error** e **Include Response Headers and Status** dentro de **Response**. En ese modo, los campos quedan en `$json.body.data`. Evaluá `$json.statusCode` y `$json.body.error` para detectar `504 selector_timeout`. Ante un `429`, leé `$json.headers['retry-after']` para obtener los segundos de espera. [Opciones de respuesta de n8n](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/#response)

Podés pedir hasta 32 campos con selectores de hasta 512 bytes. Cada campo con `many: true` admite hasta 500 coincidencias. Según el campo inválido, una definición rechazada devuelve `422` con `invalid_request_body`, `invalid_extract` o `invalid_selector`. Un campo que supera el límite de coincidencias devuelve `422 extraction_limit_exceeded`. El HTML y `data` comparten el límite total de 2 MiB. Si lo superan, la API devuelve `502 response_too_large` sin resultados parciales.

La imagen incluye los [avisos de licencia y las referencias al código fuente](../THIRD_PARTY_NOTICES.md) de sus componentes.
