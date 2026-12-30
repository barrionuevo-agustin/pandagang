import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

const file = process.argv[2];
if (!file) throw new Error('Usage: node benchmarks/report.mjs <run.json[.gz]>');
const contents = await readFile(file);
const report = JSON.parse(file.endsWith('.gz') ? gunzipSync(contents) : contents);
const sum = (values) => values.reduce((total, value) => total + value, 0);
const format = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : '—';
const mib = (bytes) => bytes == null ? null : bytes / 1024 ** 2;

function percentile(samples, p) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * p) - 1];
}

function blockTotal(trials, key) {
  const reported = trials.filter(({ after }) => after[key] !== null);
  return reported.length ? sum(reported.map(({ before, after }) => after[key] - (before[key] ?? 0))) : null;
}

const summaries = [];
for (const concurrency of [1, 5]) {
  for (const [target, name] of [['pandagang', 'PandaGang'], ['browserless', 'Browserless']]) {
    const trials = report.trials.filter((trial) => trial.concurrency === concurrency && trial.target === target);
    if (!trials.length) continue;
    const results = trials.flatMap(({ measured }) => measured.results);
    const successful = results.filter(({ error }) => !error);
    const failed = results.filter(({ error }) => error);
    const cpuSeconds = sum(trials.map(({ before, after }) => after.cpuNs - before.cpuNs)) / 1e9;
    const cpuWindow = sum(trials.map(({ before, after }) => Date.parse(after.at) - Date.parse(before.at))) / 1e3;
    const loadRam = trials.flatMap(({ samples }) => samples.slice(1).map(({ memoryBytes }) => memoryBytes));
    const diskChanges = trials.filter(({ writableBefore, writableAfter }) => writableBefore !== null && writableAfter !== null)
      .map(({ writableBefore, writableAfter }) => writableAfter - writableBefore);
    summaries.push({
      name, concurrency, successful: successful.length, failed,
      seconds: sum(trials.map(({ measured }) => measured.elapsedMs)) / 1e3,
      connectMs: successful.map(({ connectMs }) => connectMs),
      validatedMs: successful.map(({ validatedMs }) => validatedMs),
      completeMs: successful.map(({ completeMs }) => completeMs),
      idleRam: percentile(trials.flatMap(({ idle }) => idle.map(({ memoryBytes }) => memoryBytes)), 0.5),
      loadRam: percentile(loadRam, 0.5),
      peakRam: loadRam.length ? Math.max(...loadRam) : null,
      ramSamples: loadRam.length,
      cpuSeconds, cpuWindow,
      writableSize: percentile(trials.map(({ writableAfter }) => writableAfter).filter((value) => value !== null), 0.5),
      diskChange: percentile(diskChanges, 0.5),
      diskRead: blockTotal(trials, 'blockReadBytes'),
      diskWrite: blockTotal(trials, 'blockWriteBytes'),
      diskReadTrials: trials.filter(({ after }) => after.blockReadBytes != null).length,
      diskWriteTrials: trials.filter(({ after }) => after.blockWriteBytes != null).length,
      diskTrials: trials.length,
      imageBytes: report.images[target].sizeBytes,
      engineVersions: [...new Set(successful.map(({ browserVersion }) => browserVersion))],
    });
  }
}

const cdpMetrics = [
  ['Concurrencia', 'Sistema', 'Éxitos', 'Sesiones/s', 'CDP p50 (ms)', 'CDP p95 (ms)', 'Resultado p95 (ms)', 'Total p50 (ms)', 'Total p95 (ms)', 'Total p99 (ms)'],
  ...summaries.map((row) => [row.concurrency, row.name, `${row.successful}/${row.successful + row.failed.length}`,
    format(row.successful / row.seconds, 2), format(percentile(row.connectMs, 0.5)), format(percentile(row.connectMs, 0.95)),
    format(percentile(row.validatedMs, 0.95)), format(percentile(row.completeMs, 0.5)),
    format(percentile(row.completeMs, 0.95)), format(percentile(row.completeMs, 0.99))]),
];
const httpMetrics = [
  ['Concurrencia', 'Sistema', 'Éxitos', 'Solicitudes/s', 'HTTP p50 (ms)', 'HTTP p95 (ms)', 'HTTP p99 (ms)'],
  ...summaries.map((row) => [row.concurrency, row.name, `${row.successful}/${row.successful + row.failed.length}`,
    format(row.successful / row.seconds, 2), format(percentile(row.completeMs, 0.5)),
    format(percentile(row.completeMs, 0.95)), format(percentile(row.completeMs, 0.99))]),
];
const resource = [
  ['Concurrencia', 'Sistema', 'CPU total (s)', 'CPU por éxito (ms)', 'Núcleos promedio', 'RAM reposo (MiB)', 'RAM carga p50 (MiB)', 'Pico RAM (MiB)', 'Muestras RAM'],
  ...summaries.map((row) => [row.concurrency, row.name, format(row.cpuSeconds, 2),
    format(row.cpuSeconds * 1e3 / row.successful, 2), format(row.cpuSeconds / row.cpuWindow, 3),
    format(mib(row.idleRam)), format(mib(row.loadRam)), format(mib(row.peakRam)), row.ramSamples]),
];
const disk = [
  ['Concurrencia', 'Sistema', 'Imagen (MiB)', 'Capa escribible final (MiB)', 'Δ capa escribible (MiB)', 'Lecturas (MiB)', 'Escrituras (MiB)'],
  ...summaries.map((row) => [row.concurrency, row.name, format(mib(row.imageBytes)),
    format(mib(row.writableSize), 3), format(mib(row.diskChange), 3),
    blockDisplay(row.diskRead, row.diskReadTrials, row.diskTrials),
    blockDisplay(row.diskWrite, row.diskWriteTrials, row.diskTrials)]),
];

function blockDisplay(bytes, reported, trials) {
  const value = format(mib(bytes), 3);
  return reported === trials ? value : `${value} (${reported}/${trials})`;
}

function table([header, ...rows]) {
  for (const row of [header, header.map(() => '---'), ...rows]) console.log(`| ${row.join(' | ')} |`);
}

const metrics = (report.scenario ?? 'playwright') === 'playwright' ? cdpMetrics : httpMetrics;
for (const [heading, rows] of [['Latencia y capacidad', metrics], ['CPU y RAM', resource], ['Disco', disk]]) {
  console.log(`## ${heading}\n`);
  table(rows);
  console.log();
}

for (const row of summaries.filter(({ failed }) => failed.length)) {
  console.log(`${row.name} c=${row.concurrency}: ${row.failed.length} errores. Primer caso: ${row.failed[0].error}`);
}
