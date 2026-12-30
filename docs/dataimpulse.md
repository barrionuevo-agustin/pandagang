# Usar DataImpulse con PandaGang

PandaGang elige un perfil al abrir cada sesión CDP y pasa su proxy a Lightpanda. Para DataImpulse, configurá un Squid privado que autentique contra el proveedor. En este ejemplo, PandaGang, Lightpanda y Squid comparten la misma máquina o el mismo espacio de red. PandaGang recibe la dirección local de Squid y las credenciales se guardan en la configuración privada de Squid. [Proxies en Lightpanda](https://lightpanda.io/docs/guides/configure-a-proxy) · [Autenticación del proxy padre en Squid](https://www.squid-cache.org/Doc/config/cache_peer/)

## Configurar la salida

Usá el usuario y la contraseña de proxy de tu plan de DataImpulse. Para una salida rotativa por HTTP, el proveedor documenta `gw.dataimpulse.com:823`. Este ejemplo es para una instancia dedicada de Squid 5–7. Guardá la línea del proxy padre con los valores reales como un secreto, con permisos de lectura limitados al operador y al servicio. [Dirección del gateway](https://docs.dataimpulse.com/proxies/connection-hosts) · [Protocolos de DataImpulse](https://docs.dataimpulse.com/proxies/protocols) · [Versiones y opciones de Squid](https://www.squid-cache.org/Doc/config/cache_peer/)

```squidconf
http_port 127.0.0.1:3128

acl target_ports port 80 443
acl tls_port port 443
acl tunnel method CONNECT
http_access deny !target_ports
http_access deny tunnel !tls_port
http_access allow localhost
http_access deny all

cache deny all
cache_peer gw.dataimpulse.com parent 823 0 no-query default proxy-only login=PROXY_LOGIN:PROXY_PASSWORD
never_direct allow all
```

`never_direct allow all` obliga a Squid a usar el proxy padre. Para destinos HTTPS, Squid reenvía `CONNECT` y Lightpanda verifica el certificado del sitio dentro del túnel. En este ejemplo la conexión de Squid al proxy padre usa HTTP, por lo que la autenticación Basic de ese tramo viaja sin TLS. Si desplegás en contenedores separados, adaptá la dirección del relay y limitá su acceso a los workers en la red privada. [Directiva `never_direct`](https://www.squid-cache.org/Doc/config/never_direct/) · [Autenticación Basic del proxy padre](https://www.squid-cache.org/Doc/config/cache_peer/) · [Conexión HTTP de DataImpulse](https://docs.dataimpulse.com/proxies/protocols)

## Elegir el perfil desde Playwright

En `pandagang.toml`, `default_proxy` es una clave de nivel superior. Configurar únicamente `residential` hace que omitir `proxy` use ese perfil y que `proxy=direct` sea rechazado.

```toml
listen = "127.0.0.1:8080"
lightpanda_path = "/usr/local/bin/lightpanda"
max_sessions = 5
default_proxy = "residential"

[proxies.residential]
kind = "http"
server = "http://127.0.0.1:3128"
```

Cargá `PANDAGANG_TOKEN` desde un secreto y arrancá el servicio con `cargo run --release --locked -- serve pandagang.toml`. Pasá el mismo token al cliente y elegí un destino de prueba que controles.

```js
import { chromium } from 'playwright-core';

const browser = await chromium.connectOverCDP('ws://127.0.0.1:8080/cdp?proxy=residential', {
  headers: { Authorization: `Bearer ${process.env.PANDAGANG_TOKEN}` },
});

try {
  const page = await browser.newPage();
  const response = await page.goto(process.env.CHECK_URL);
  if (!response?.ok()) throw new Error(`Request failed (${response?.status() ?? 'no response'})`);
  console.log(await page.locator('body').innerText());
} finally {
  await browser.close();
}
```

Para verificar la salida, apuntá `CHECK_URL` a un sitio HTTP o HTTPS bajo tu control que devuelva la IP observada. Probá ambos esquemas y verificá que tu destino observe la salida residencial. Una caída de Squid o un rechazo de credenciales del proveedor debe hacer fallar la navegación del perfil residencial. Si tu despliegue exige ese camino, limitá por red la salida de los workers a Squid y la de Squid al proveedor y al resolver autorizado. La selección de un perfil establece el proxy inicial del navegador. La política de red establece qué conexiones permite el despliegue.

## Salida sticky

Para usar salida sticky, cambiá el puerto del proxy padre a un puerto sticky de tu plan, entre `10000` y `20000`. El parámetro `sessttl` se agrega al nombre de usuario del proveedor y su unidad es el minuto. Por ejemplo, `PROXY_LOGIN__sessttl.30` solicita un intervalo de 30 minutos. Para ofrecer ambos modos a la vez, asigná a cada modo un relay o listener privado y un nombre de perfil diferente en PandaGang. Varias sesiones que seleccionen la misma asignación sticky pueden compartir IP, y DataImpulse puede reemplazar la IP antes del intervalo si el peer deja de estar disponible. [Tipos de conexiones](https://docs.dataimpulse.com/proxies/types-of-connections) · [Intervalo de sesión](https://docs.dataimpulse.com/proxies/parameters/session-interval)

La prueba del repositorio usa Squid y un proxy Basic local para verificar HTTP y HTTPS con `CONNECT`. La verificación con una cuenta real de DataImpulse se realiza en el despliegue del operador.
