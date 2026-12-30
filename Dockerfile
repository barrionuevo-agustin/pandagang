FROM rust:1.100.1-bookworm@sha256:06c6f058ead65e977c85a8efe6896e543d0785db44c185831733b58ec74084cd AS build
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src/ ./src/
RUN cargo build --release --locked
RUN set -eu; \
    mkdir -p /license-notices; \
    for crate in /usr/local/cargo/registry/src/*/*; do \
        for notice in "$crate"/LICENSE* "$crate"/LICENCE* "$crate"/NOTICE* "$crate"/COPYRIGHT* "$crate"/UNLICENSE*; do \
            if [ -f "$notice" ]; then \
                install -D -m 0644 "$notice" "/license-notices/${crate##*/}/${notice##*/}"; \
            fi; \
        done; \
    done

FROM lightpanda/browser:1.0.11@sha256:a289d34334a95307e8143d3925cd1d5fe80c55321d0daac00dafba535147bb8d
LABEL org.opencontainers.image.title="PandaGang"
LABEL org.opencontainers.image.description="Self-hosted gateway for Lightpanda browser sessions"
COPY --from=build /build/target/release/pandagang /usr/local/bin/pandagang
COPY --from=build /license-notices/ /usr/share/licenses/pandagang/cargo/
COPY deploy/pandagang.toml /etc/pandagang/pandagang.toml
COPY LICENSE /usr/share/licenses/pandagang/LICENSE
COPY Cargo.lock /usr/share/licenses/pandagang/Cargo.lock
COPY THIRD_PARTY_NOTICES.md /usr/share/licenses/pandagang/THIRD_PARTY_NOTICES.md
COPY deploy/licenses/ /usr/share/licenses/pandagang/bundled/
EXPOSE 8080
USER lightpanda
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/pandagang"]
CMD ["serve", "/etc/pandagang/pandagang.toml"]
