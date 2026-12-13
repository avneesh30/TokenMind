import { SettingsSchema, type Settings, type SettingsPatch } from '@tokenmind/contracts';
import { TokenMindError } from './errors.ts';

/** Merge global and project overrides onto defaults, then validate the result. */
export function resolveSettings(...patches: Array<SettingsPatch | null | undefined>): Settings {
  let merged: Record<string, unknown> = {};
  for (const patch of patches) {
    if (patch) merged = deepMerge(merged, patch as Record<string, unknown>);
  }
  const result = SettingsSchema.safeParse(merged);
  if (!result.success) {
    throw new TokenMindError('invalid_settings', 'Settings are invalid', 422, result.error.issues);
  }
  return result.data;
}

function deepMerge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const prev = out[key];
    out[key] =
      isPlainObject(prev) && isPlainObject(value) ? deepMerge(prev, value) : value;
  }
  return out;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
