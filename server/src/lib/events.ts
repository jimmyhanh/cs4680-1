import { EventEmitter } from 'node:events';

export type StudioEvent =
  | { type: 'job'; projectId: string; jobId: string; status: string; takeCode: string; message?: string }
  | { type: 'shot'; projectId: string; shotId: string; status: string }
  | { type: 'render'; projectId: string; renderId: string; status: string }
  | { type: 'project'; projectId: string; status: string }
  | { type: 'task'; projectId: string; taskId: string; status: string };

/** In-process bus feeding the Server-Sent Events stream for live production progress. */
export class EventBus {
  private readonly emitter = new EventEmitter();
  constructor() {
    this.emitter.setMaxListeners(100);
  }
  emit(event: StudioEvent): void {
    this.emitter.emit('event', { ...event, at: new Date().toISOString() });
  }
  subscribe(listener: (event: StudioEvent & { at: string }) => void): () => void {
    this.emitter.on('event', listener);
    return () => this.emitter.off('event', listener);
  }
}
