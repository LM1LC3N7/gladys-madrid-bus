// -----------------------------------------------------------------------------
// One Gladys device per watched stop, read-only. Its id is its slot in the
// configuration and the stop number (`stop:1-62`): another stop in a slot is
// another device, never an old device (with the values of the old stop)
// under a new stop. The line filter can change without a new device: every
// read publishes every value again.
//
// Features: the next and the following bus (texts: a bus that no longer
// comes is replaced by "no bus", never left as a number), the buses expected
// within 30 minutes (a counter, for the scenes) and the summary (text).
// No `poll_frequency`: the app reads the API at its own pace.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
} from '@gladysassistant/integration-sdk';
import { COUNT_MAX, FEATURES } from './constants.js';
import { t, watchLabel } from './i18n.js';

/** The ids of a watch: slot and stop number (`ext:madrid-bus:stop:1-62`). */
export const watchIds = (gladys, watch) => gladys.externalIds('stop', `${watch.slot}-${watch.id}`);

/** Whether an external id belongs to a stop device of the integration. */
export const isWatchDevice = (gladys, externalId) =>
  typeof externalId === 'string' && externalId.startsWith(gladys.externalId('stop:'));

export function buildDevice(gladys, watch, language, name = null) {
  const ids = watchIds(gladys, watch);
  const text = (key, label) => ({
    name: label,
    external_id: ids.feature(key),
    category: C.TEXT,
    type: T.TEXT.TEXT,
    // The core columns are NOT NULL; a text has no range (0/0 as the core UI).
    min: 0,
    max: 0,
    read_only: true,
    has_feedback: false,
    keep_history: false,
  });
  return {
    name: watchLabel(watch, language, name),
    external_id: ids.device,
    params: [{ name: 'stop', value: watch.id }],
    features: [
      text(FEATURES.NEXT, t(language, 'nextFeature')),
      text(FEATURES.SECOND, t(language, 'secondFeature')),
      {
        name: t(language, 'departuresFeature'),
        external_id: ids.feature(FEATURES.DEPARTURES),
        category: C.COUNTER_SENSOR,
        type: T.SENSOR.INTEGER,
        min: 0,
        max: COUNT_MAX,
        read_only: true,
        has_feedback: false,
        keep_history: false,
      },
      text(FEATURES.SUMMARY, t(language, 'summaryFeature')),
    ],
  };
}

/** `names`: the name the API gave each watch (by `stop1`...), when known. */
export function buildDevices(gladys, config, names = new Map()) {
  return config.watches.map((watch) =>
    buildDevice(gladys, watch, config.language, names.get(`stop${watch.slot}`) ?? null),
  );
}
