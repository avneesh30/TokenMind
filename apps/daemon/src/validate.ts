import { DEFAULT_SETTINGS, type SettingsPatch } from '@tokenmind/contracts';
import { TokenMindError } from '@tokenmind/core';
import type { z } from 'zod';

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw new TokenMindError('validation_error', 'Request is invalid', 422, r.error.issues);
  return r.data;
}

/** Reject unknown keys so junk never gets stored in a settings patch. Values are validated on merge. */
export function assertSettingsPatch(patch: unknown): SettingsPatch {
  if (!isObj(patch)) throw new TokenMindError('validation_error', 'patch must be an object', 422);
  const defaults = DEFAULT_SETTINGS as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in defaults)) throw new TokenMindError('validation_error', `Unknown setting: ${k}`, 422);
    const def = defaults[k];
    if (isObj(def)) {
      if (!isObj(v)) throw new TokenMindError('validation_error', `Setting ${k} must be an object`, 422);
      for (const nk of Object.keys(v)) {
        if (!(nk in def)) throw new TokenMindError('validation_error', `Unknown setting: ${k}.${nk}`, 422);
      }
    }
  }
  return patch as SettingsPatch;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
