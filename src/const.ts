/**
 * This must match the name of your plugin as defined the package.json
 */
export const PLUGIN_NAME = 'homebridge-kwikset-halo';

/**
 * This is the name of the platform that users will use to register the plugin in the Homebridge config.json
 */
export const PLATFORM_NAME = 'homebridge-kwikset-halo';

export const COGNITO_USER_POOL_ID = 'us-east-1_6B3uo6uKN';
export const COGNITO_USER_POOL_CLIENT = '5eu1cdkjp1itd1fi7b91m6g79s';
export const COGNITO_AWS_REGION = 'us-east-1';

export const API_HOST = 'ynk95r1v52.execute-api.us-east-1.amazonaws.com';
export const API_USER_AGENT = 'KwiksetHaloHomebridge/0.0.1';

export const UPDATE_ACTUAL_LOCK_STATE_INTERVAL = 1 * 30 * 1000;
export const LOW_BATTERY_LEVEL = 40;

// Real-time updates: Kwikset's AppSync API (the feed the Kwikset app uses)
export const APPSYNC_API_HOST = 'mnlxsdywfvhoxh627qfakupckm.appsync-api.us-east-1.amazonaws.com';
export const APPSYNC_REALTIME_HOST = 'mnlxsdywfvhoxh627qfakupckm.appsync-realtime-api.us-east-1.amazonaws.com';
export const REALTIME_MIN_RECONNECT_DELAY = 1000;
export const REALTIME_MAX_RECONNECT_DELAY = 60 * 1000;
export const REALTIME_DEFAULT_KA_TIMEOUT = 5 * 60 * 1000;
