import 'dotenv/config';

const optional = (key, defaultValue) => process.env[key] ?? defaultValue;

export const config = {
  env: optional('NODE_ENV', 'development'),
  debugSecret: optional('DEBUG_SECRET', 'dev-debug-secret'),
  port: parseInt(optional('PORT', '3001'), 10),
  apiVersion: 'v1',

  db: {
    host: optional('DB_HOST', 'localhost'),
    port: parseInt(optional('DB_PORT', '5432'), 10),
    name: optional('DB_NAME', 'atlasmassage'),
    user: optional('DB_USER', 'postgres'),
    password: optional('DB_PASSWORD', ''),
    poolMin: parseInt(optional('DB_POOL_MIN', '2'), 10),
    poolMax: parseInt(optional('DB_POOL_MAX', '10'), 10),
    ssl: optional('DB_SSL', 'false') === 'true',
  },

  jwt: {
    accessSecret: optional('JWT_ACCESS_SECRET', 'dev-access-secret-change-in-production'),
    refreshSecret: optional('JWT_REFRESH_SECRET', 'dev-refresh-secret-change-in-production'),
    accessExpiresIn: optional('JWT_ACCESS_EXPIRES_IN', '15m'),
    refreshExpiresIn: optional('JWT_REFRESH_EXPIRES_IN', '30d'),
  },

  cors: {
    origin: optional('CORS_ORIGIN', 'http://localhost:5173'),
  },

  rateLimit: {
    windowMs: parseInt(optional('RATE_LIMIT_WINDOW_MS', '900000'), 10),
    max: parseInt(optional('RATE_LIMIT_MAX', '100'), 10),
  },

  stripe: {
    secretKey: optional('STRIPE_SECRET_KEY', ''),
    webhookSecret: optional('STRIPE_WEBHOOK_SECRET', ''),
  },

  googleMaps: {
    addressValidationApiKey: optional('GOOGLE_ADDRESS_VALIDATION_API_KEY', ''),
    distanceMatrixApiKey: optional('GOOGLE_DISTANCE_MATRIX_API_KEY', ''),
  },

  email: {
    host: optional('EMAIL_HOST', ''),
    port: parseInt(optional('EMAIL_PORT', '587'), 10),
    user: optional('EMAIL_USER', ''),
    password: optional('EMAIL_PASSWORD', ''),
    from: optional('EMAIL_FROM', 'noreply@atlasmassage.com'),
    // Marketing mail should leave from a separate address — ideally on a
    // subdomain with its own DKIM key — so complaints against the sequence
    // cannot damage delivery of booking confirmations. Falls back to `from`
    // when unset so a missing env var never blocks a send.
    marketingFrom: optional('EMAIL_MARKETING_FROM', ''),
  },

  sms: {
    accountSid: optional('TWILIO_ACCOUNT_SID', ''),
    authToken: optional('TWILIO_AUTH_TOKEN', ''),
    fromNumber: optional('TWILIO_FROM_NUMBER', ''),
  },

  logging: {
    level: optional('LOG_LEVEL', 'info'),
  },

  app: {
    url: optional('APP_URL', 'http://localhost:5173'),
    // The business's local timezone. Used to keep marketing sends inside
    // daytime hours — the reminder worker ticks hourly, so without this a
    // contact who signs up at 3am gets their welcome email at 3am.
    timezone: optional('APP_TIMEZONE', 'America/New_York'),
  },
};
