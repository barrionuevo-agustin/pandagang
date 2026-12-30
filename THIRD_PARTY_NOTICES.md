# Production image source and license notices

PandaGang is distributed under the [MIT License](LICENSE). The production image runs the upstream Lightpanda executable as a separate process. A copy of these notices accompanies the image at `/usr/share/licenses/pandagang/THIRD_PARTY_NOTICES.md`.

| Component | Corresponding source and build instructions |
| --- | --- |
| Lightpanda 1.0.11 | [Source archive at `6e6e188`](https://github.com/lightpanda-io/browser/archive/6e6e18813f52794f00bf1809cd60f4798e3e4992.tar.gz), [release build workflow](https://github.com/lightpanda-io/browser/blob/6e6e18813f52794f00bf1809cd60f4798e3e4992/.github/workflows/release.yml), [build environment](https://github.com/lightpanda-io/browser/blob/6e6e18813f52794f00bf1809cd60f4798e3e4992/.github/actions/install/action.yml) and [dependency source manifest](https://github.com/lightpanda-io/browser/blob/6e6e18813f52794f00bf1809cd60f4798e3e4992/build.zig.zon). |
| Lightpanda V8 bindings and static archive | [Source archive at `9e47c90`](https://github.com/lightpanda-io/zig-v8-fork/archive/9e47c9045a8f76a7db6bf4f1579c06bc7b41fc70.tar.gz), [v0.6.7 release](https://github.com/lightpanda-io/zig-v8-fork/releases/tag/v0.6.7) and [V8 15.5.35.13 source archive](https://github.com/v8/v8/archive/refs/tags/15.5.35.13.tar.gz). |
| Container base | [Lightpanda's packaging recipe](https://github.com/lightpanda-io/browser-docker/blob/7e8f0cc4aae50ef2d67db854aac27fb4e5e7e0be/Dockerfile) and the [Debian source package archive](https://sources.debian.org/). The image preserves Debian's package metadata and common license files. |
| Tini 0.19.0 | [Source archive](https://github.com/krallin/tini/archive/refs/tags/v0.19.0.tar.gz). |
| PandaGang Rust dependencies | [`Cargo.lock`](Cargo.lock) records source registries and exact versions. License and notice files collected from the crates are in `/usr/share/licenses/pandagang/cargo/` in the built image. |

The upstream Lightpanda project declares **AGPL-3.0-only**. The production build uses `lightpanda/browser:1.0.11@sha256:a289d34334a95307e8143d3925cd1d5fe80c55321d0daac00dafba535147bb8d`. The bundled Linux `amd64` executable matches the upstream `lightpanda-x86_64-linux` asset with SHA-256 `8734662871929c56651670a4ce382d5a08e8aa701db5cff333fff8296a1ec120`. [License declaration](https://github.com/lightpanda-io/browser/blob/6e6e18813f52794f00bf1809cd60f4798e3e4992/LICENSING.md) · [Lightpanda release assets](https://github.com/lightpanda-io/browser/releases/tag/1.0.11)

The [bundled license texts](deploy/licenses/) are copied verbatim into `/usr/share/licenses/pandagang/bundled/`. Keep these notices and the version-matched source links available with public distributions of the image.
