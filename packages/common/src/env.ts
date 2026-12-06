function req(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing env var ${name}`);
  return v;
}

// Test controls off = a real deployment (NODE_ENV is production even in the local image, so it can't be the signal).
const production = process.env.ENABLE_TEST_CONTROLS === 'false';
const PUBLIC_DEV_SECRETS = new Set(['ph', 'minioadmin', 'dev-only-secret-change-me', 'gateway-dev-secret']);

// A secret left unset or at its public dev value would run with a key anyone can read on GitHub: refuse to start.
export function secret(name: string, devDefault: string): string {
  const v = process.env[name] || devDefault;
  if (production && PUBLIC_DEV_SECRETS.has(v)) throw new Error(`${name} must be set to a real secret when ENABLE_TEST_CONTROLS=false`);
  return v;
}

function databaseUrl(): string {
  const url = req('DATABASE_URL', 'postgres://ph:ph@localhost:5432/parikshahub');
  const password = decodeURIComponent(new URL(url).password);
  if (production && PUBLIC_DEV_SECRETS.has(password)) throw new Error('DATABASE_URL must not use the dev password when ENABLE_TEST_CONTROLS=false');
  return url;
}

export const env = {
  service: req('SERVICE_NAME', 'unknown'),
  port: Number(req('PORT', '3000')),
  databaseUrl: databaseUrl(),
  redisUrl: req('REDIS_URL', 'redis://localhost:6379'),
  jwtSecret: secret('JWT_SECRET', 'dev-only-secret-change-me'),
  testControls: !production,
  s3: {
    endpoint: req('S3_ENDPOINT', 'http://localhost:9000'),
    publicEndpoint: req('S3_PUBLIC_ENDPOINT', process.env.S3_ENDPOINT ?? 'http://localhost:9000'),
    region: req('S3_REGION', 'us-east-1'),
    accessKey: secret('S3_ACCESS_KEY', 'minioadmin'),
    secretKey: secret('S3_SECRET_KEY', 'minioadmin'),
    bucket: req('S3_BUCKET', 'parikshahub'),
  },
};
