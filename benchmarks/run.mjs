import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { cpus } from 'node:os';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

const exec = promisify(execFile);
const [roundsArg = '3', sessionsArg = '100', output = 'benchmarks/output/run.json.gz', scenario = 'playwright'] = process.argv.slice(2);
const rounds = Number(roundsArg);
const sessions = Number(sessionsArg);
assert.ok(Number.isInteger(rounds) && rounds >= 1 && Number.isInteger(sessions) && sessions >= 5,
  'Usage: node benchmarks/run.mjs [rounds >= 1] [sessions >= 5] [output.json.gz] [playwright|fetch|fetch-extract]');
assert.ok(['playwright', 'fetch', 'fetch-extract'].includes(scenario), 'Unknown benchmark scenario');

const runnerImage = process.env.BENCH_RUNNER_IMAGE || 'pandagang-bench-runner:local';
const targets = {
  pandagang: {
    image: process.env.BENCH_PANDAGANG_IMAGE || 'pandagang:production-local',
    environment: { PANDAGANG_TOKEN: 'pandagang-benchmark-fixture' },
  },
  browserless: {
    image: process.env.BENCH_BROWSERLESS_IMAGE || 'ghcr.io/browserless/chromium:v2.66.0',
    environment: { TOKEN: 'pandagang-benchmark-fixture', CONCURRENT: '5', QUEUED: '8', TIMEOUT: '60000' },
  },
};
const token = targets.pandagang.environment.PANDAGANG_TOKEN;
const settings = { rounds, sessions, warmup: 10, sampleMs: 100, quietMs: 600, cpus: 4, memory: '2g', shmSize: '512m' };
const prefix = `pandagang-bench-${process.pid}-${randomBytes(3).toString('hex')}`;

async function docker(...args) {
  return (await exec('docker', args, { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
}

function envArgs(environment) {
  return Object.entries(environment).flatMap(([name, value]) => ['--env', `${name}=${value}`]);
}

async function imageInfo(image) {
  const [info] = JSON.parse(await docker('image', 'inspect', image));
  return { ref: image, id: info.Id, digests: info.RepoDigests, sizeBytes: info.Size };
}

async function dockerSocket() {
  const context = await docker('context', 'show');
  const [info] = JSON.parse(await docker('context', 'inspect', context));
  const host = (!process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST) || info.Endpoints.docker.Host;
  if (host.startsWith('unix://')) return host.slice('unix://'.length);
  if (host.startsWith('npipe:////./pipe/')) return `\\\\.\\pipe\\${host.slice('npipe:////./pipe/'.length)}`;
  throw new Error('The benchmark needs a local Docker Engine via Unix socket or Windows named pipe');
}

function engineApi(socketPath, path) {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, timeout: 10_000 }, async (response) => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        const body = Buffer.concat(chunks).toString();
        if (response.statusCode !== 200) throw new Error(`Docker API ${response.statusCode} at ${path}: ${body}`);
        resolve(JSON.parse(body));
      } catch (error) {
        reject(error);
      }
    });
    req.once('error', reject);
    req.once('timeout', () => req.destroy(new Error(`Docker API timed out at ${path}`)));
    req.end();
  });
}

function containerReader(socketPath, cgroupVersion, name) {
  const path = `/containers/${name}`;
  return {
    async sample() {
      const data = await engineApi(socketPath, `${path}/stats?stream=false&one-shot=true`);
      const cpuNs = data.cpu_stats?.cpu_usage?.total_usage;
      const usage = data.memory_stats?.usage;
      assert.ok(Number.isFinite(cpuNs) && Number.isFinite(usage), 'Docker returned no CPU or memory counters');
      const cache = data.memory_stats.stats?.[cgroupVersion === '2' ? 'inactive_file' : 'total_inactive_file'] ?? 0;
      const io = data.blkio_stats?.io_service_bytes_recursive ?? [];
      const net = Object.values(data.networks ?? {});
      const bytes = (op) => io.length ? io.filter((entry) => entry.op.toLowerCase() === op)
        .reduce((sum, entry) => sum + entry.value, 0) : null;
      return {
        at: data.read,
        cpuNs,
        memoryBytes: Math.max(0, usage - cache),
        memoryRawBytes: usage,
        blockReadBytes: bytes('read'),
        blockWriteBytes: bytes('write'),
        rxBytes: net.reduce((sum, iface) => sum + iface.rx_bytes, 0),
        txBytes: net.reduce((sum, iface) => sum + iface.tx_bytes, 0),
        tasks: data.pids_stats?.current ?? null,
      };
    },
    async writableSize() {
      const { SizeRw } = await engineApi(socketPath, `${path}/json?size=true`);
      return SizeRw >= 0 ? SizeRw : null;
    },
  };
}

function startClient(image, name, target, concurrency) {
  const child = spawn('docker', ['run', '--rm', '-i', '--name', name, '--network', prefix,
    '--env', `BENCH_TOKEN=${token}`, image, 'node', 'workload.mjs', target, String(concurrency), String(sessions), String(settings.warmup), scenario],
  { stdio: ['pipe', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', (data) => { errors = (errors + data).slice(-6000); });
  child.stdin.on('error', (error) => { errors += `\n${error.message}`; });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code));
  });
  exited.catch(() => {});
  const reader = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    async event(expected) {
      const line = await reader.next();
      if (line.done) throw new Error(`Client stopped before ${expected} (exit ${await exited}): ${errors}`);
      const event = JSON.parse(line.value);
      assert.equal(event.event, expected);
      return event;
    },
    command(value) { child.stdin.write(`${value}\n`); },
    async finish() {
      child.stdin.end();
      assert.equal(await exited, 0, errors);
    },
  };
}

async function trial(target, concurrency, round, socket, host, images) {
  const name = `${prefix}-${target}`;
  const clientName = `${prefix}-client`;
  const reader = containerReader(socket, host.cgroup, name);
  try {
    await docker('run', '--detach', '--name', name, '--network', prefix, '--network-alias', target,
      '--cpus', String(settings.cpus), '--memory', settings.memory, '--shm-size', settings.shmSize,
      ...envArgs(targets[target].environment), images[target].id);
    const client = startClient(images.runner.id, clientName, target, concurrency);
    await client.event('ready');
    const idle = [];
    for (let index = 0; index < 3; index += 1) {
      await sleep(settings.quietMs / 3);
      idle.push(await reader.sample());
    }
    client.command('warmup');
    const warmup = await client.event('warmed');
    const warmupFailure = warmup.results.find(({ error }) => error);
    assert.ok(!warmupFailure, `Warmup failed for ${target}: ${warmupFailure?.error}`);
    await sleep(settings.quietMs);
    const writableBefore = await reader.writableSize();
    const before = await reader.sample();
    const samples = [before];
    let sampling = true;
    const monitor = (async () => {
      while (sampling) {
        await sleep(settings.sampleMs);
        if (sampling) samples.push(await reader.sample());
      }
    })();
    monitor.catch(() => {});
    let measured;
    try {
      client.command('measure');
      measured = await client.event('measured');
    } finally {
      sampling = false;
      await monitor;
    }
    await sleep(settings.quietMs);
    const after = await reader.sample();
    const writableAfter = await reader.writableSize();
    await client.finish();
    const failures = measured.results.filter(({ error }) => error);
    console.log(`${target} | c=${concurrency} | round ${round}/${rounds} | ${sessions - failures.length}/${sessions} passed`);
    return { target, concurrency, round, idle, warmup, measured, before, samples, after, writableBefore, writableAfter };
  } catch (error) {
    const logs = await docker('logs', '--tail', '30', name).catch(() => 'No container logs');
    throw new Error(`${target} at concurrency ${concurrency}: ${error.message}\n${logs}`, { cause: error });
  } finally {
    await docker('rm', '--force', clientName).catch(() => {});
    await docker('rm', '--force', name).catch(() => {});
  }
}

async function save(report) {
  await mkdir(dirname(output), { recursive: true });
  const body = JSON.stringify(report);
  await writeFile(output, output.endsWith('.gz') ? gzipSync(body) : body);
}

const [socket, info, pandagang, browserless, runner] = await Promise.all([
  dockerSocket(), docker('info', '--format', '{{json .}}').then(JSON.parse),
  imageInfo(targets.pandagang.image), imageInfo(targets.browserless.image), imageInfo(runnerImage),
]);
const host = {
  docker: info.ServerVersion, os: info.OperatingSystem, kernel: info.KernelVersion,
  architecture: info.Architecture, logicalCpus: info.NCPU, memoryBytes: info.MemTotal,
  cpu: cpus()[0]?.model, cgroup: String(info.CgroupVersion), storageDriver: info.Driver,
};
const images = { pandagang, browserless, runner };
const report = { startedAt: new Date().toISOString(), scenario, settings, host, images, trials: [] };
const fixture = `${prefix}-fixture`;
await docker('network', 'create', '--internal', prefix);
try {
  await docker('run', '--detach', '--name', fixture, '--network', prefix, '--network-alias', 'fixture',
    images.runner.id, 'node', 'fixture.mjs');
  for (let round = 1; round <= rounds; round += 1) {
    const order = round % 2 ? ['pandagang', 'browserless'] : ['browserless', 'pandagang'];
    for (const concurrency of (round % 2 ? [1, 5] : [5, 1])) {
      for (const target of concurrency === 1 ? order : [...order].reverse()) {
        report.trials.push(await trial(target, concurrency, round, socket, host, images));
        await save(report);
      }
    }
  }
  report.finishedAt = new Date().toISOString();
  await save(report);
  console.log(`Raw results saved to ${output}`);
} finally {
  await docker('rm', '--force', fixture).catch(() => {});
  await docker('network', 'rm', prefix).catch(() => {});
}
