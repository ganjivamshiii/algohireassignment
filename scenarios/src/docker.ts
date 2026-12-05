/**
 * Stops/starts docker-compose services by label, so scenarios can take whole
 * services down (e.g. scoring during result publication) and bring them back.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

async function containers(service: string): Promise<string[]> {
  const { stdout } = await run('docker', ['ps', '-a', '-q', '--filter', `label=com.docker.compose.service=${service}`]);
  return stdout.split('\n').filter(Boolean);
}

export async function stopService(service: string) {
  const ids = await containers(service);
  if (ids.length) await run('docker', ['stop', '-t', '2', ...ids]);
  return ids.length;
}

export async function startService(service: string) {
  const ids = await containers(service);
  if (ids.length) await run('docker', ['start', ...ids]);
  return ids.length;
}

export async function dockerAvailable() {
  try {
    await run('docker', ['version', '--format', '{{.Server.Version}}']);
    return true;
  } catch {
    return false;
  }
}
