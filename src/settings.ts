export const PLATFORM_NAME = 'verisure';

/** Must match `name` in package.json. */
export const PLUGIN_NAME = '@d3linma/homebridge-verisure';

/** Part of every accessory's UUID. This is the name of the original package
 * and must never change: a new UUID is a new accessory to HomeKit, which then
 * forgets its room, scenes and automations. */
export const ACCESSORY_UUID_PREFIX = 'homebridge-verisure';

/** How old the overview may be before a HomeKit "get" request triggers a
 * background refresh. HomeKit is answered with the last known state either
 * way, so this only limits how often we call Verisure. The scheduled poll
 * tick always fetches regardless of this value. */
export const OVERVIEW_CACHE_TTL_MS = 5000;

/** How long a HomeKit "get" request may wait when there's no usable last
 * known state. Homebridge starts warning about slow plugins at 3 seconds. */
export const HOMEKIT_READ_TIMEOUT_MS = 2500;

/** How long one Verisure server gets to answer before we try the other. The
 * combined overview normally takes up to 7 seconds on some installations. */
export const REQUEST_TIMEOUT_MS = 15000;

/** Same, for changes (arm, lock, ...). Longer, since those are not repeated
 * on the other server: we can't know whether the first one carried it out. */
export const CHANGE_REQUEST_TIMEOUT_MS = 30000;

/** How long to use separate queries per device type after the combined query
 * failed, before trying the combined one again. Doubles for every failed
 * attempt up to the max, for installations where it never works. */
export const SPLIT_MODE_RETRY_MS = 5 * 60 * 1000;
export const SPLIT_MODE_RETRY_MAX_MS = 6 * 60 * 60 * 1000;

/** Same idea, for the door lock configuration query (auto-lock + audio
 * volume), which is otherwise fetched independently by up to three different
 * characteristics. */
export const DOOR_LOCK_CONFIG_CACHE_TTL_MS = 5000;

/** Upper bound on how long we'll keep polling for an arm/lock state change
 * to resolve before giving up. Without a cap, a Verisure-side issue that
 * never resolves a transaction would make resolveChangeResult() retry
 * forever. */
export const CHANGE_RESULT_TIMEOUT_MS = 30000;
export const CHANGE_RESULT_POLL_INTERVAL_MS = 200;

/** Minimum time to wait before polling again after a rate-limit response,
 * regardless of the configured pollInterval. */
export const RATE_LIMIT_BACKOFF_MS = 15 * 60 * 1000;
