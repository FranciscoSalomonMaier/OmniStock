import * as Joi from 'joi';
import { RegistrationMode } from '../common/enums/registration-mode.enum';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'test', 'production').required(),
  PORT: Joi.number().port().required(),
  FRONTEND_URL: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string()
      .uri({ scheme: ['https'] })
      .custom((value: string, helpers) => {
        const u = new URL(value);
        return u.pathname !== '/' ||
          u.search ||
          u.hash ||
          u.username ||
          u.password
          ? helpers.error('any.invalid')
          : value;
      })
      .required(),
    otherwise: Joi.string().uri().required(),
  }),
  TRUST_PROXY_HOPS: Joi.number().integer().min(0).max(5).default(0),
  SWAGGER_ENABLED: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.boolean().valid(false).default(false),
    otherwise: Joi.boolean().default(true),
  }),
  DB_HOST: Joi.string().required(),
  DB_PORT: Joi.number().port().required(),
  DB_NAME: Joi.string().required(),
  DB_USER: Joi.string().required(),
  DB_PASSWORD: Joi.string().min(1).required(),
  DB_LOGGING: Joi.boolean().default(false),
  DATABASE_URL: Joi.string().allow('').optional(),
  JWT_ACCESS_SECRET: Joi.string().min(32).required(),
  JWT_ACCESS_EXPIRES_IN: Joi.string().default('15m'),
  JWT_REFRESH_SECRET: Joi.string()
    .min(32)
    .required()
    .invalid(Joi.ref('JWT_ACCESS_SECRET')),
  JWT_REFRESH_EXPIRES_IN: Joi.string().default('7d'),
  JWT_REFRESH_MAX_AGE_MS: Joi.number().integer().positive().default(604800000),
  REGISTRATION_MODE: Joi.string()
    .valid(...Object.values(RegistrationMode))
    .default(RegistrationMode.APPROVAL),
  PLATFORM_ADMIN_EMAILS: Joi.string().allow('').default(''),
  ADMIN_INITIAL_PASSWORD: Joi.string().min(8).allow('').optional(),
  SMTP_HOST: Joi.string().required(),
  SMTP_PORT: Joi.number().port().required(),
  SMTP_SECURE: Joi.boolean().required(),
  SMTP_REQUIRE_TLS: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.boolean().valid(true).default(true),
    otherwise: Joi.boolean().default(false),
  }),
  SMTP_USER: Joi.string().allow('').optional(),
  SMTP_PASSWORD: Joi.string().allow('').optional(),
  SMTP_FROM_NAME: Joi.string().required(),
  SMTP_FROM_EMAIL: Joi.string()
    .email({ tlds: { allow: false } })
    .required(),
  EMAIL_VERIFICATION_EXPIRES_IN_MINUTES: Joi.number()
    .integer()
    .positive()
    .required(),
  PASSWORD_RESET_EXPIRES_IN_MINUTES: Joi.number()
    .integer()
    .positive()
    .default(30),
  PRODUCT_IMAGE_MAX_SIZE_MB: Joi.number().integer().positive().default(5),
  PRODUCT_IMAGE_MAX_COUNT: Joi.number().integer().positive().default(10),
  UPLOAD_DIR: Joi.string().default('uploads'),
  REDIS_HOST: Joi.string().required(),
  REDIS_PORT: Joi.number().port().required(),
  MARKETPLACE_TOKEN_ENCRYPTION_KEY: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string()
      .base64()
      .custom((value: string, helpers) =>
        Buffer.from(value, 'base64').length === 32
          ? value
          : helpers.error('any.invalid'),
      )
      .required(),
    otherwise: Joi.string().base64().optional(),
  }),
  MARKETPLACE_TOKEN_ENCRYPTION_KEY_VERSION: Joi.string().default('v1'),
  MERCADO_LIVRE_CONNECTOR_ENABLED: Joi.boolean().default(false),
  MERCADO_LIVRE_CLIENT_ID: Joi.when('MERCADO_LIVRE_CONNECTOR_ENABLED', {
    is: true,
    then: Joi.string().required(),
    otherwise: Joi.string().allow('').optional(),
  }),
  MERCADO_LIVRE_CLIENT_SECRET: Joi.when('MERCADO_LIVRE_CONNECTOR_ENABLED', {
    is: true,
    then: Joi.string().required(),
    otherwise: Joi.string().allow('').optional(),
  }),
  MERCADO_LIVRE_REDIRECT_URI: Joi.when('MERCADO_LIVRE_CONNECTOR_ENABLED', {
    is: true,
    then: Joi.string()
      .uri()
      .custom((value: string, helpers) => {
        const env = (helpers.state.ancestors as unknown[])[0] as {
          NODE_ENV?: string;
        };
        return env.NODE_ENV === 'production' &&
          new URL(value).protocol !== 'https:'
          ? helpers.error('any.invalid')
          : value;
      })
      .required(),
    otherwise: Joi.string().allow('').optional(),
  }),
  MERCADO_LIVRE_AUTH_BASE_URL: Joi.string()
    .uri()
    .default('https://auth.mercadolivre.com.br/authorization'),
  MERCADO_LIVRE_API_BASE_URL: Joi.string()
    .uri()
    .default('https://api.mercadolibre.com'),
  MERCADO_LIVRE_HTTP_TIMEOUT_MS: Joi.number()
    .integer()
    .positive()
    .default(10000),
  ORDER_SYNC_ENABLED: Joi.boolean().default(true),
  ORDER_SYNC_CRON: Joi.string().default('*/5 * * * *'),
  FISCAL_SYNC_ENABLED: Joi.boolean().default(true),
  /** Real invoices: off unless explicitly turned on. */
  FISCAL_ISSUANCE_ENABLED: Joi.boolean().default(false),
  FISCAL_SYNC_CRON: Joi.string().default('*/15 * * * *'),
  FISCAL_STORAGE_DIR: Joi.string().allow('').optional(),
  ORDER_SYNC_OVERLAP_MINUTES: Joi.number().integer().min(1).default(10),
  ORDER_IMPORT_MAX_ATTEMPTS: Joi.number().integer().min(1).max(20).default(5),
  ORDER_IMPORT_CONCURRENCY: Joi.number().integer().min(1).max(20).default(5),
  STOCK_SYNC_ENABLED: Joi.boolean().default(true),
  STOCK_SYNC_CONCURRENCY: Joi.number().integer().min(1).max(50).default(5),
  STOCK_SYNC_MAX_ATTEMPTS: Joi.number().integer().min(1).max(20).default(5),
  STOCK_SYNC_BACKOFF_MS: Joi.number().integer().min(100).default(5000),
  STOCK_SYNC_DEBOUNCE_MS: Joi.number().integer().min(0).default(2000),
  STOCK_SYNC_REQUEST_TIMEOUT_MS: Joi.number()
    .integer()
    .min(1000)
    .default(10000),
  MARKETPLACE_WEBHOOKS_ENABLED: Joi.boolean().default(true),
  MARKETPLACE_WEBHOOK_MAX_BODY_SIZE: Joi.string()
    .pattern(/^\d+(kb|mb)$/)
    .default('256kb'),
  MARKETPLACE_WEBHOOK_RATE_LIMIT: Joi.number().integer().min(1).default(120),
  MARKETPLACE_WEBHOOK_RATE_WINDOW_SECONDS: Joi.number()
    .integer()
    .min(1)
    .default(60),
  MARKETPLACE_WEBHOOK_MAX_ATTEMPTS: Joi.number()
    .integer()
    .min(1)
    .max(20)
    .default(5),
  MARKETPLACE_WEBHOOK_BACKOFF_MS: Joi.number().integer().min(100).default(5000),
  MARKETPLACE_WEBHOOK_CONCURRENCY: Joi.number()
    .integer()
    .min(1)
    .max(5)
    .default(5),
  MARKETPLACE_WEBHOOK_PROCESSING_TIMEOUT_MS: Joi.number()
    .integer()
    .min(1000)
    .max(300000)
    .default(30000),
  MARKETPLACE_WEBHOOK_STALE_MINUTES: Joi.number().integer().min(6).default(10),
  SHOPEE_CONNECTOR_ENABLED: Joi.boolean().default(false),
  AMAZON_CONNECTOR_ENABLED: Joi.boolean().default(false),
  MAGALU_CONNECTOR_ENABLED: Joi.boolean().default(false),
});
