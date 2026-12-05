import { parentPort, workerData } from 'node:worker_threads';
import { runMatchBatch, type BatchSpec } from './match-batch.ts';

if (parentPort) {
  const spec = workerData as BatchSpec;
  const out = runMatchBatch(spec);
  parentPort.postMessage(out);
}
