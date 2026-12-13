import { describe, expect, it } from 'vitest';
import { sanitizeHookPayload } from '../src/sanitize.ts';

describe('hook payload sanitizing', () => {
  const read = (content: string) => ({ tool_name: 'Read', tool_input: { file_path: '/w/a.ts' }, tool_response: { type: 'text', file: { content } } });

  it('keeps a hash of the tool answer with and without content consent, and never the content without it', () => {
    for (const storeContent of [false, true]) {
      const same1 = sanitizeHookPayload(read('one'), { storeContent });
      const same2 = sanitizeHookPayload(read('one'), { storeContent });
      const changed = sanitizeHookPayload(read('two'), { storeContent });
      expect(same1.tool_response_sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(same2.tool_response_sha256).toBe(same1.tool_response_sha256);
      expect(changed.tool_response_sha256).not.toBe(same1.tool_response_sha256);
      if (!storeContent) expect(JSON.stringify(same1)).not.toContain('"one"');
    }
  });

  it('adds no hash when the event has no tool answer', () => {
    expect(sanitizeHookPayload({ tool_name: 'Read', tool_input: { file_path: '/w/a.ts' } }, { storeContent: false })).not.toHaveProperty('tool_response_sha256');
  });
});
