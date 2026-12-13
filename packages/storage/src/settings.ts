import type { Settings, SettingsPatch } from '@tokenmind/contracts';
import { nowIso, resolveSettings } from '@tokenmind/core';
import { str, type Db } from './db.ts';

export class SettingsRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  private read(scope: string): SettingsPatch {
    const r = this.db.get('SELECT patch_json FROM settings WHERE scope = $s', { s: scope });
    return r ? (JSON.parse(str(r.patch_json)) as SettingsPatch) : {};
  }

  globalPatch(): SettingsPatch {
    return this.read('global');
  }

  projectPatch(projectId: string): SettingsPatch {
    return this.read(`project:${projectId}`);
  }

  /** Effective settings: defaults ← global ← project. */
  resolve(projectId?: string): Settings {
    return resolveSettings(this.globalPatch(), projectId ? this.projectPatch(projectId) : undefined);
  }

  /** Merge a patch into the global settings. Rejected unless the effective result is valid. */
  updateGlobal(patch: SettingsPatch): Settings {
    return this.db.tx(() => {
      const merged = mergePatch(this.globalPatch(), patch);
      resolveSettings(merged);
      this.write('global', null, merged);
      return this.resolve();
    });
  }

  updateProject(projectId: string, patch: SettingsPatch): Settings {
    return this.db.tx(() => {
      const merged = mergePatch(this.projectPatch(projectId), patch);
      resolveSettings(this.globalPatch(), merged);
      this.write(`project:${projectId}`, projectId, merged);
      return this.resolve(projectId);
    });
  }

  resetProject(projectId: string): void {
    this.db.run('DELETE FROM settings WHERE scope = $s', { s: `project:${projectId}` });
  }

  resetGlobal(): void {
    this.db.run("DELETE FROM settings WHERE scope = 'global'");
  }

  private write(scope: string, projectId: string | null, patch: SettingsPatch): void {
    this.db.run(
      `INSERT INTO settings (scope, project_id, patch_json, updated_at) VALUES ($s, $p, $j, $t)
       ON CONFLICT (scope) DO UPDATE SET patch_json = excluded.patch_json, updated_at = excluded.updated_at`,
      { s: scope, p: projectId, j: JSON.stringify(patch), t: nowIso() },
    );
  }
}

function mergePatch(base: SettingsPatch, patch: SettingsPatch): SettingsPatch {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    const prev = out[k];
    out[k] = isObj(prev) && isObj(v) ? { ...prev, ...v } : v;
  }
  return out as SettingsPatch;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
