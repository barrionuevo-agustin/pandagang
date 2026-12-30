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

PandaGang acepta URLs absolutas `http://` y `https://` sin credenciales embebidas. Si omitís `proxy`, usa `default_proxy`. Al completar la navegación, devuelve `200` con la URL final tras redirecciones, el estado del sitio en `http_status`, el título y el HTML del DOM en `html`. Ante un `404` del sitio, el nodo sigue recibiendo el resultado y puede ramificar con `http_status`. Lightpanda ejecuta JavaScript y captura el DOM al alcanzar su condición de espera `settled`. [Opciones de `lightpanda fetch`](https://lightpanda.io/docs/reference/cli/fetch)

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
| `400`, `415`, `422` | URL o perfil inválido, tipo de contenido incorrecto o cuerpo JSON inválido. |
| `401`, `403` | Credencial ausente o inválida, u origen no autorizado. |
| `413` | Cuerpo de la solicitud mayor a 16 KiB. |
| `429` | Cola llena o tiempo de espera agotado. Incluye `Retry-After`. |
| `502` | Lightpanda no pudo completar la navegación o su salida JSON superó 2 MiB. |
| `503` | El servicio está cerrando. |
| `504` | Se agotó el plazo de ejecución. |

Cada solicitud admitida de fetch inicia un proceso Lightpanda para esa navegación y comparte con Playwright el mismo `max_sessions`, `max_queued`, `queue_timeout_ms` y catálogo de proxies. La espera en cola es independiente de `session_timeout_ms`. Configurá el timeout de n8n con margen para ambos plazos. Si el cliente se desconecta, el supervisor cancela la navegación y mantiene el cupo hasta recolectar el proceso. El motor limita cada recurso de red de fetch a 16 MiB y PandaGang rechaza una salida demasiado grande sin entregar HTML parcial.

La imagen incluye los [avisos de licencia y las referencias al código fuente](../THIRD_PARTY_NOTICES.md) de sus componentes.
