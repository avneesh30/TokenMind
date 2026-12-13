import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { CLI, E2E_HOME } from './env.ts';

export default function globalSetup(): void {
  rmSync(E2E_HOME, { recursive: true, force: true });
  execFileSync(process.execPath, [CLI, 'demo', 'start'], { env: { ...process.env, TOKENMIND_HOME: E2E_HOME, TOKENMIND_CLAUDE_BIN: path.join(E2E_HOME, 'no-claude'), TOKENMIND_CLAUDE_SETTINGS: path.join(E2E_HOME, 'no-settings.json') }, stdio: 'inherit' });
}
