/**
 * Emits Signal K delta messages for plugin data paths
 */

import type { SignalKApp, Delta } from '../types';

/** Every path the plugin publishes. Users wire dashboards to them. */
export const DATA_PATHS = [
  'noforeignland.savepoint',
  'noforeignland.savepoint_local',
  'noforeignland.sent_to_api',
  'noforeignland.sent_to_api_local',
  'noforeignland.status',
  'noforeignland.status_boolean',
  'noforeignland.source',
] as const;

export type DataPath = (typeof DATA_PATHS)[number];

export class DataPathEmitter {
  private app: SignalKApp;
  private pluginId: string;
  private currentError: string | null = null;
  private declaring: Promise<void> | null = null;

  constructor(app: SignalKApp, pluginId: string) {
    this.app = app;
    this.pluginId = pluginId;
  }

  /**
   * Emit SignalK delta for a data path
   */
  emitDelta(path: DataPath, value: unknown): void {
    try {
      const delta: Partial<Delta> = {
        context: 'vessels.self',
        updates: [
          {
            timestamp: new Date().toISOString(),
            values: [
              {
                path: path,
                value: value,
              },
            ],
          },
        ],
      };
      this.app.handleMessage(this.pluginId, delta);
    } catch (err) {
      const error = err as Error;
      this.app.debug(`Failed to emit delta for ${path}:`, error.message);
    }
  }

  /**
   * Declare the data paths event-driven. Each value stands until the next
   * save, upload or health check replaces it, so with stale data detection on,
   * the server would otherwise null it once the default timeout has passed.
   * The server stores the declaration and a value the user set keeps
   * precedence. A start during a pass joins that pass.
   */
  declareEventPaths(): Promise<void> {
    this.declaring ??= this.declareEach().finally(() => {
      this.declaring = null;
    });
    return this.declaring;
  }

  private async declareEach(): Promise<void> {
    // From signalk-server 2.30.0, before stale data detection arrived in 2.31.0.
    if (!this.app.setDefaultMetadata) return;
    // One at a time: each call rewrites the server's baseDeltas.json.
    for (const path of DATA_PATHS) {
      try {
        await this.app.setDefaultMetadata(path, { updateContract: 'event' });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.app.debug(`Failed to declare ${path} event-driven:`, message);
      }
    }
  }

  /**
   * Update status paths with current state
   */
  updateStatusPaths(
    lastSavepoint: Date | null,
    lastSuccessfulTransfer: Date | null,
    positionSource: string | null
  ): void {
    const hasError = this.currentError !== null;

    if (!hasError) {
      const activeSource = positionSource ?? '';
      const saveTime = lastSavepoint ? lastSavepoint.toLocaleTimeString() : 'None since start';
      const transferTime = lastSuccessfulTransfer
        ? lastSuccessfulTransfer.toLocaleTimeString()
        : 'None since start';
      const shortStatus = `Save: ${saveTime} | Transfer: ${transferTime}`;

      this.emitDelta('noforeignland.status', shortStatus);
      this.emitDelta('noforeignland.source', activeSource);
    } else {
      this.emitDelta('noforeignland.status', `ERROR: ${this.currentError ?? 'Unknown error'}`);
    }

    this.emitDelta('noforeignland.status_boolean', hasError ? 1 : 0);
  }

  /**
   * Emit savepoint deltas
   */
  emitSavepoint(recordedAt: Date): void {
    this.emitDelta('noforeignland.savepoint', recordedAt.toISOString());
    this.emitDelta('noforeignland.savepoint_local', recordedAt.toLocaleString());
  }

  /**
   * Emit API transfer deltas
   */
  emitApiTransfer(transferTime: Date): void {
    this.emitDelta('noforeignland.sent_to_api', transferTime.toISOString());
    this.emitDelta('noforeignland.sent_to_api_local', transferTime.toLocaleString());
  }

  /**
   * Set error state
   */
  setError(error: string): void {
    this.currentError = error;
  }

  /**
   * Clear error state
   */
  clearError(): void {
    this.currentError = null;
  }

  /**
   * Get current error
   */
  getError(): string | null {
    return this.currentError;
  }
}

export default DataPathEmitter;
