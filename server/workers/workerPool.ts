import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { ConversionResult } from '../types.js';
import { WorkerTaskPayload } from './mediaWorker.js';

interface QueuedTask {
  payload: WorkerTaskPayload;
  onProgress?: (pct: number, stage: string) => void;
  resolve: (res: Omit<ConversionResult, 'buffer'>) => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
}

interface WorkerSlot {
  worker: Worker;
  busy: boolean;
  currentTask: QueuedTask | null;
}

function getWorkerExecArgv(): string[] {
  const args = process.execArgv;
  const kept: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((a === '--require' || a === '-r' || a === '--import') && i + 1 < args.length) {
      kept.push(a, args[i + 1]);
      i++;
    } else if (a.startsWith('--import=') || a.startsWith('--require=')) {
      kept.push(a);
    }
  }
  return kept;
}

export class MediaWorkerPool {
  private readonly size: number;
  private readonly slots: WorkerSlot[] = [];
  private readonly queue: QueuedTask[] = [];
  private readonly workerUrl = new URL('./mediaWorker.ts', import.meta.url);

  constructor(poolSize = Math.max(2, Math.min(os.cpus().length - 1, 4))) {
    this.size = poolSize;
  }

  private spawnSlot(): WorkerSlot {
    const worker = new Worker(this.workerUrl, {
      execArgv: getWorkerExecArgv(),
    });
    const slot: WorkerSlot = { worker, busy: false, currentTask: null };

    worker.on('message', (msg: {
      type: 'progress' | 'done' | 'error';
      taskId: string;
      progress?: number;
      stage?: string;
      result?: Omit<ConversionResult, 'buffer'>;
      error?: string;
    }) => {
      const task = slot.currentTask;
      if (!task || task.payload.taskId !== msg.taskId) return;

      if (msg.type === 'progress') {
        task.onProgress?.(msg.progress ?? 0, msg.stage ?? 'Processing');
      } else if (msg.type === 'done' && msg.result) {
        slot.busy = false;
        slot.currentTask = null;
        task.resolve(msg.result);
        this.pump();
      } else if (msg.type === 'error') {
        slot.busy = false;
        slot.currentTask = null;
        task.reject(new Error(msg.error || 'Worker failed'));
        this.pump();
      }
    });

    worker.on('error', (err) => {
      const task = slot.currentTask;
      slot.busy = false;
      slot.currentTask = null;
      const idx = this.slots.indexOf(slot);
      if (idx !== -1) this.slots.splice(idx, 1);
      if (task) task.reject(err);
      this.pump();
    });

    this.slots.push(slot);
    return slot;
  }

  private pump(): void {
    while (this.queue.length > 0) {
      let freeSlot = this.slots.find((s) => !s.busy);
      if (!freeSlot && this.slots.length < this.size) {
        freeSlot = this.spawnSlot();
      }
      if (!freeSlot) return;

      const nextTask = this.queue.shift()!;
      if (nextTask.signal?.aborted) {
        nextTask.reject(new Error('Job cancelled by user'));
        continue;
      }

      freeSlot.busy = true;
      freeSlot.currentTask = nextTask;
      freeSlot.worker.postMessage(nextTask.payload);
    }
  }

  run(
    payload: WorkerTaskPayload,
    opts?: { onProgress?: (pct: number, stage: string) => void; signal?: AbortSignal }
  ): Promise<Omit<ConversionResult, 'buffer'>> {
    return new Promise((resolve, reject) => {
      if (opts?.signal?.aborted) {
        reject(new Error('Job cancelled by user'));
        return;
      }

      const task: QueuedTask = {
        payload,
        onProgress: opts?.onProgress,
        resolve,
        reject,
        signal: opts?.signal,
      };

      opts?.signal?.addEventListener(
        'abort',
        () => {
          const qIdx = this.queue.indexOf(task);
          if (qIdx !== -1) {
            this.queue.splice(qIdx, 1);
            reject(new Error('Job cancelled by user'));
            return;
          }
          const runningSlot = this.slots.find((s) => s.currentTask === task);
          if (runningSlot) {
            runningSlot.currentTask = null;
            runningSlot.busy = false;
            const sIdx = this.slots.indexOf(runningSlot);
            if (sIdx !== -1) this.slots.splice(sIdx, 1);
            runningSlot.worker.terminate().catch(() => {});
            reject(new Error('Job cancelled by user'));
            this.pump();
          }
        },
        { once: true }
      );

      this.queue.push(task);
      this.pump();
    });
  }

  getStats() {
    return {
      poolSize: this.size,
      activeWorkers: this.slots.filter((s) => s.busy).length,
      queuedTasks: this.queue.length,
    };
  }
}

export const mediaWorkerPool = new MediaWorkerPool();
