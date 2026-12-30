# Publicar una release de PandaGang

El workflow [Publish production image to GHCR](../.github/workflows/publish-image.yml) se activa al publicar una release estable en GitHub. Ejecuta CI sobre el commit etiquetado, valida que `vMAJOR.MINOR.PATCH` coincida con `Cargo.toml` y construye la imagen de producción para Linux `amd64`. Publica el tag numérico exacto en `ghcr.io/<owner>/<repo>` mediante `GITHUB_TOKEN` con `packages: write`. [Evento `release`](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#release) · [Publicar imágenes en GitHub Actions](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images)

## Publicar v0.2.0

1. Incorporá el código, los workflows y los avisos de licencia a la rama predeterminada del repositorio. Usá el commit de release que contiene `version = "0.2.0"` en `Cargo.toml` y `Cargo.lock`.
2. Desde ese commit, creá el tag y publicá la release con las [notas de v0.2.0](../CHANGELOG.md#v020). Podés usar la interfaz de GitHub Releases o ejecutar lo siguiente desde la raíz con `gh` autenticado.

   ```sh
   git tag -a v0.2.0 -m "PandaGang v0.2.0"
   git push origin v0.2.0
   awk '/^## v0\.2\.0[[:space:]]*$/ { notes = 1; next } /^## / && notes { exit } notes' CHANGELOG.md |
     gh release create v0.2.0 --verify-tag --title "PandaGang v0.2.0" --notes-file -
   ```

3. En **Actions**, verificá la ejecución de **Publish production image to GHCR**. El resumen del job muestra la referencia publicada.
4. En la primera publicación, abrí **Package settings** para `pandagang` y cambiá la visibilidad a **Public** si el paquete se creó privado. GHCR configura la visibilidad inicial de forma separada del repositorio. La etiqueta OCI `org.opencontainers.image.source` vincula la imagen con el repositorio. [Visibilidad en GHCR](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#pushing-container-images) · [Cambiar la visibilidad de un paquete](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)

## Verificar la publicación

```sh
docker pull ghcr.io/barrionuevo-agustin/pandagang:0.2.0
docker run --rm --network none ghcr.io/barrionuevo-agustin/pandagang:0.2.0 --version
docker run --rm --network none ghcr.io/barrionuevo-agustin/pandagang:0.2.0 check-lightpanda /bin/lightpanda
```

Las últimas dos órdenes deben mostrar `pandagang 0.2.0` y `1.0.11`. Para confirmar que el paquete es público, ejecutá el pull con una configuración Docker aislada de tus credenciales habituales. La [guía de despliegue](deployment.md) continúa con el puerto, el token y n8n. La [información de terceros](../THIRD_PARTY_NOTICES.md) identifica la base fijada por digest y las fuentes de sus componentes.
