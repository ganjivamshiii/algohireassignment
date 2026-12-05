function req(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`Missing env var ${name}`);
  return v;
}

export const env = {
  service: req('SERVICE_NAME', 'unknown'),
  port: Number(req('PORT', '3000')),
  databaseUrl: req('DATABASE_URL', 'postgres://ph:ph@localhost:5432/parikshahub'),
  redisUrl: req('REDIS_URL', 'redis://localhost:6379'),
  jwtSecret: req('JWT_SECRET', 'dev-only-secret-change-me'),
  testControls: req('ENABLE_TEST_CONTROLS', 'true') === 'true',
  s3: {
    endpoint: req('S3_ENDPOINT', 'http://localhost:9000'),
    publicEndpoint: req('S3_PUBLIC_ENDPOINT', process.env.S3_ENDPOINT ?? 'http://localhost:9000'),
    region: req('S3_REGION', 'us-east-1'),
    accessKey: req('S3_ACCESS_KEY', 'minioadmin'),
    secretKey: req('S3_SECRET_KEY', 'minioadmin'),
    bucket: req('S3_BUCKET', 'parikshahub'),
  },
};
