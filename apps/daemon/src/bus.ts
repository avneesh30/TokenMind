import { EventEmitter } from 'node:events';
import type { StoredEvent } from '@tokenmind/storage';

/** In-process fan-out of stored events to WebSocket subscribers. */
export class EventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  publish(e: StoredEvent): void {
    this.emitter.emit('event', e);
  }

  subscribe(listener: (e: StoredEvent) => void): () => void {
    this.emitter.on('event', listener);
    return () => this.emitter.off('event', listener);
  }
}
