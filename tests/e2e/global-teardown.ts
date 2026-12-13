import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { CLI, E2E_HOME } from './env.ts';

export default function globalTeardown(): void {
  execFileSync(process.execPath, [CLI, 'demo', 'stop'], { env: { ...process.env, TOKENMIND_HOME: E2E_HOME }, stdio: 'inherit' });
  rmSync(E2E_HOME, { recursive: true, force: true });
}
