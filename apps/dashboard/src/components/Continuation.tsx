import { Copy } from 'lucide-react';
import { useState } from 'react';
import { useCheckpointDetail } from '../api/hooks.ts';
import { Badge, Button, Drawer, Fields, Mono, QueryView, stateTone } from './ui.tsx';
import { dateTime, shortId } from '../lib/format.ts';

/** A checkpoint, its validation and the exact continuation packet a fresh session gets, with a copy button. */
export function CheckpointDrawer({ projectId, id, onClose }: { projectId: string | null; id: string | null; onClose: () => void }) {
  const q = useCheckpointDetail(projectId, id);
  const [copied, setCopied] = useState(false);
  return (
    <Drawer open={!!id} title={`Checkpoint ${shortId(id)}`} onClose={onClose}>
      <QueryView q={q}>
        {(d) => (
          <div className="space-y-4">
            <Fields
              rows={[
                ['Status', <Badge tone={stateTone(d.checkpoint.status)}>{d.checkpoint.status}</Badge>],
                ['Valid', d.valid ? <Badge tone="ok">checksum verified</Badge> : <Badge tone="err">{d.invalidReason ?? 'invalid'}</Badge>],
                ['Saved', dateTime(d.checkpoint.createdAt)],
                ['Session', <Mono>{shortId(d.checkpoint.physicalSessionId)}</Mono>],
                ['Claimed by', d.checkpoint.claimedBySessionId ? <Mono>{shortId(d.checkpoint.claimedBySessionId)}</Mono> : '—'],
                ['Objective', d.payload?.objective ?? '—'],
                ['Pending steps', String(d.payload?.pendingSteps.length ?? 0)],
                ['Files', String(d.payload?.relevantFiles.length ?? 0)],
                ['Continuation', d.continuation ? `~${d.continuation.tokens} tokens (estimate)${d.continuation.truncated ? ', shortened to fit' : ''}` : '—'],
              ]}
            />
            {d.continuation && (
              <section>
                <div className="mb-1 flex items-center justify-between">
                  <h3 className="font-semibold">Continuation packet</h3>
                  <Button
                    icon={<Copy size={13} aria-hidden />}
                    onClick={() => {
                      void navigator.clipboard.writeText(d.continuation!.text).then(() => {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                      });
                    }}
                  >
                    {copied ? 'Copied' : 'Copy'}
                  </Button>
                </div>
                <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-tm border border-line bg-sunken p-2 font-mono text-[12px]">{d.continuation.text}</pre>
                <p className="mt-1 text-[12px] text-muted">
                  After <Mono>/clear</Mono> TokenMind gives this to the new session by itself. Paste it only into a session that did not get it, for example in another client.
                </p>
              </section>
            )}
          </div>
        )}
      </QueryView>
    </Drawer>
  );
}
