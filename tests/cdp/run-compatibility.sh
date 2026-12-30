#!/bin/sh
set -eu

image=${1:-pandagang:production-local}
runner=${2:-pandagang-cdp-smoke}
volume=$(docker volume create)
container=
cleanup() {
    if [ -n "$container" ]; then
        docker rm --force "$container" >/dev/null
    fi
    docker volume rm "$volume" >/dev/null
}
trap cleanup EXIT

docker run --rm --network none --user root \
    --mount "type=volume,source=$volume,target=/compatibility" \
    --entrypoint node "$runner" --input-type=module -e '
        import { chmodSync, chownSync, copyFileSync } from "node:fs";
        import { createFixtureCertificate } from "./fixture.mjs";
        const { cert, key } = createFixtureCertificate("/compatibility");
        chmodSync(cert, 0o644);
        chownSync(key, 1000, 1000);
        copyFileSync("compatibility.toml", "/compatibility/gateway.toml");
        chmodSync("/compatibility/gateway.toml", 0o644);
    '
export PANDAGANG_TOKEN=pandagang-compatibility-fixture
container=$(docker run --detach --network none --env PANDAGANG_TOKEN \
    --mount "type=volume,source=$volume,target=/compatibility,readonly" \
    "$image" serve /compatibility/gateway.toml)
if ! docker run --rm --init --network "container:$container" --env PANDAGANG_TOKEN \
    --mount "type=volume,source=$volume,target=/compatibility,readonly" \
    --entrypoint node "$runner" --test --test-concurrency=1 compatibility.test.mjs advanced.test.mjs; then
    docker logs --tail 60 "$container"
    exit 1
fi
docker stop --time 10 "$container" >/dev/null
test "$(docker inspect --format '{{.State.ExitCode}}' "$container")" -eq 0
