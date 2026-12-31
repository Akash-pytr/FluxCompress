import { parentPort } from 'node:worker_threads';
import fs from 'node:fs/promises';
import { convertAndCompressImage } from '../engines/imageEngine.js';
import { convertAndCompressDocument } from '../engines/documentEngine.js';
import { DocumentFormat, ImageFormat, ImageTransformOptions } from '../types.js';

export type WorkerTaskPayload =
  | {
      taskId: string;
      kind: 'image';
      inputPath: string;
      outputPath: string;
      targetFormat: ImageFormat;
      targetKB: number;
      preserveResolution: boolean;
      transforms?: ImageTransformOptions;
    }
  | {
      taskId: string;
      kind: 'document';
      inputPath: string;
      outputPath: string;
      originalName: string;
      targetFormat: DocumentFormat;
      targetKB: number;
    };

if (!parentPort) {
  throw new Error('mediaWorker must run inside a Worker thread');
}

parentPort.on('message', async (payload: WorkerTaskPayload) => {
  try {
    const inputBuffer = await fs.readFile(payload.inputPath);
    const onProgress = (progress: number, stage: string) => {
      parentPort?.postMessage({ type: 'progress', taskId: payload.taskId, progress, stage });
    };

    const result =
      payload.kind === 'image'
        ? await convertAndCompressImage({
            inputBuffer,
            targetFormat: payload.targetFormat,
            targetKB: payload.targetKB,
            preserveResolution: payload.preserveResolution,
            transforms: payload.transforms,
            onProgress,
          })
        : await convertAndCompressDocument({
            inputBuffer,
            originalName: payload.originalName,
            targetFormat: payload.targetFormat,
            targetKB: payload.targetKB,
            onProgress,
          });

    await fs.writeFile(payload.outputPath, result.buffer!);
    const { buffer: _drop, ...serializable } = result;
    parentPort?.postMessage({ type: 'done', taskId: payload.taskId, result: serializable });
  } catch (err) {
    parentPort?.postMessage({
      type: 'error',
      taskId: payload.taskId,
      error: err instanceof Error ? err.message : 'Worker processing failed',
    });
  }
});
