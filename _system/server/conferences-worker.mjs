import { parentPort, workerData } from 'node:worker_threads';
import { tsImport } from 'tsx/esm/api';

// Load the same parser from either the source tree or the packaged Node runtime.
const { parseConferenceData } = await tsImport('./conferences.ts', import.meta.url);
parentPort.postMessage(parseConferenceData(workerData));
