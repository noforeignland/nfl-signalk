/**
 * Reads the own vessel's recorded track through the server's Track API, from
 * the Tracks plugin unless another provider is configured.
 */

import { Temporal } from '@js-temporal/polyfill';
import { Type, type Static } from 'typebox';
import { Value } from 'typebox/value';
import type { Fix, SignalKApp, TrackApi } from '../types';
import { CONFIG_DEFAULTS } from './configSchema';

/**
 * The spacing of fixes asked of a provider other than the Tracks plugin. Such a
 * provider may hold every position received, and thins a long window to a point
 * budget of its own unless given one.
 */
const OTHER_PROVIDER_SPACING_MS = 10_000;

/** The server predates the Track API (signalk-server < 2.33). */
export class TrackApiUnsupportedError extends Error {
  constructor() {
    super(
      'This version needs Signal K server 2.33 or later and a track provider such as ' +
        'the Tracks plugin. Update the server. On a Victron GX device, update Venus OS to 3.86 or later.'
    );
    this.name = 'TrackApiUnsupportedError';
  }
}

/** The configured track provider is not installed, not enabled, or not started yet. */
export class TrackProviderUnavailableError extends Error {
  constructor(providerId: string, cause: unknown) {
    super(
      providerId === CONFIG_DEFAULTS.trackProvider
        ? 'The Tracks plugin is not running. Install it from the App Store and enable it.'
        : `The track provider "${providerId}" is not available. Enable that plugin, or change ` +
            '"Track provider" in the Expert Settings.',
      { cause }
    );
    this.name = 'TrackProviderUnavailableError';
  }
}

const TracksResponseSchema = Type.Object({
  features: Type.Array(
    Type.Object({
      geometry: Type.Union([
        Type.Null(),
        Type.Object({
          // [longitude, latitude] per position, one array per segment
          coordinates: Type.Array(Type.Array(Type.Array(Type.Number(), { minItems: 2 }))),
        }),
      ]),
      properties: Type.Object({
        coordTimes: Type.Optional(Type.Array(Type.Array(Type.String()))),
      }),
    })
  ),
});

export type TracksResponse = Static<typeof TracksResponseSchema>;

export class TrackSource {
  constructor(
    private readonly app: SignalKApp,
    private readonly providerId: string
  ) {}

  /** The own vessel's fixes recorded after `afterMs`, oldest first. */
  async fixesAfter(afterMs: number): Promise<Fix[]> {
    if (!this.app.getTrackApi) {
      throw new TrackApiUnsupportedError();
    }

    let api: TrackApi;
    try {
      api = await this.app.getTrackApi(this.providerId);
    } catch (err) {
      throw new TrackProviderUnavailableError(this.providerId, err);
    }

    // Without `to`, the window runs to now and includes the newest fix.
    const response = await api.getTracks({
      contexts: ['vessels.self'],
      from: Temporal.Instant.fromEpochMilliseconds(afterMs + 1),
      times: true,
      ...(this.providerId !== CONFIG_DEFAULTS.trackProvider && {
        maxPoints: Math.max(1, Math.ceil((Date.now() - afterMs) / OTHER_PROVIDER_SPACING_MS)),
      }),
    });
    if (!Value.Check(TracksResponseSchema, response)) {
      throw new Error(
        `The track provider "${this.providerId}" answered with a track in an unexpected shape`
      );
    }
    return toFixes(response, afterMs);
  }
}

/**
 * Flattens the segments of every returned feature into one time-ordered list.
 * A segment boundary is a gap in recording; NFL draws the track from the
 * points alone, so the boundaries carry nothing it uses.
 */
export function toFixes(response: TracksResponse, afterMs: number): Fix[] {
  const byTime = new Map<number, Fix>();

  for (const feature of response.features) {
    const segments = feature.geometry?.coordinates ?? [];
    const times = feature.properties.coordTimes ?? [];

    segments.forEach((segment, i) => {
      if (i >= times.length || times[i].length !== segment.length) {
        return;
      }
      const segmentTimes = times[i];
      segment.forEach(([longitude, latitude], j) => {
        const time = Date.parse(segmentTimes[j]);
        if (time > afterMs && !byTime.has(time)) {
          byTime.set(time, { time, latitude, longitude });
        }
      });
    });
  }

  return [...byTime.values()].sort((a, b) => a.time - b.time);
}
