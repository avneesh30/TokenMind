import { Download, Pin, PinOff, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { downloadJson, qs } from '../api/client.ts';
import { actions, useAction, useMemory, useMemoryDetail, useMemorySearch, useSettings } from '../api/hooks.ts';
import { MEMORY_CATEGORIES, type MemoryCategory, type MemoryRecord } from '../api/types.ts';
import { Badge, Button, cellClass, ConfirmDialog, Drawer, Empty, Field, Fields, InlineError, inputClass, Mono, PageHeader, Panel, QueryView, rowClass, stateTone, Table } from '../components/ui.tsx';
import { ago, dateTime, label } from '../lib/format.ts';
import { useProject } from '../lib/project.tsx';

export function Memory() {
  const { projectId, project } = useProject();
  const [category, setCategory] = useState<MemoryCategory | ''>('');
  const [status, setStatus] = useState<'active' | 'invalidated' | 'superseded' | ''>('active');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useMemory(projectId, { category: category || undefined, status: status || undefined });
  const search = useMemorySearch(projectId, debounced);
  const reindex = useAction(actions.reindexMemory, [['memory']]);
  const [exportError, setExportError] = useState<unknown>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 250);
    return () => clearTimeout(t);
  }, [query]);

  if (!projectId) {
    return (
      <div className="p-4">
        <PageHeader title="Memory" />
        <Panel>
          <Empty title="No project selected">Memory belongs to a project. Attach one first.</Empty>
        </Panel>
      </div>
    );
  }

  const searching = debounced.trim().length > 0;
  const rows: MemoryRecord[] = searching ? (search.data?.results ?? []) : (list.data?.records ?? []);
  const included = new Set(search.data?.preview.includedIds ?? []);

  return (
    <div className="flex h-full">
      <div className="min-w-0 flex-1 p-4">
        <PageHeader
          title="Memory"
          description={
            <>
              Durable facts, decisions and conventions for <span className="font-medium text-fg">{project?.displayName}</span>. Only a bounded subset is ever sent to the model.
            </>
          }
          actions={
            <>
              <Button variant="primary" icon={<Plus size={13} aria-hidden />} onClick={() => setCreating(true)}>
                Add memory
              </Button>
              <Button
                icon={<Download size={13} aria-hidden />}
                onClick={() => {
                  setExportError(null);
                  downloadJson(`/api/v1/memory${qs({ projectId, limit: 500 })}`, `tokenmind-memory-${project?.displayName ?? 'project'}.json`).catch(setExportError);
                }}
              >
                Export
              </Button>
              <Button icon={<RefreshCw size={13} aria-hidden />} busy={reindex.isPending} onClick={() => reindex.mutate(undefined)} title="Rebuild the full-text search index">
                {reindex.isSuccess ? 'Reindexed' : 'Reindex'}
              </Button>
            </>
          }
        />
        <InlineError error={exportError ?? reindex.error} />

        <div className="mb-2 flex flex-wrap items-center gap-2">
          <label className="relative min-w-[220px] flex-1">
            <span className="sr-only">Search memory</span>
            <Search size={13} className="absolute top-2 left-2 text-muted" aria-hidden />
            <input className={`${inputClass} w-full pl-7`} placeholder="Search memory, and preview what would be injected" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <label className="flex items-center gap-1">
            <span className="text-muted">Category</span>
            <select className={`${inputClass} w-auto`} value={category} onChange={(e) => setCategory(e.target.value as MemoryCategory | '')} disabled={searching}>
              <option value="">All</option>
              {MEMORY_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {label(c)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1">
            <span className="text-muted">Status</span>
            <select className={`${inputClass} w-auto`} value={status} onChange={(e) => setStatus(e.target.value as typeof status)} disabled={searching}>
              <option value="">All</option>
              <option value="active">Active</option>
              <option value="invalidated">Invalidated</option>
              <option value="superseded">Superseded</option>
            </select>
          </label>
        </div>

        {searching && search.data && (
          <div role="status" className="mb-2 rounded-tm border border-line bg-panel px-3 py-2 text-[12px]">
            Injection preview: <span className="font-medium">{search.data.preview.includedIds.length}</span> of {search.data.results.length} results fit the startup budget of{' '}
            <span className="font-medium">{search.data.preview.budgetTokens}</span> tokens (~{search.data.preview.estimatedTokens} tokens, <Badge tone="warn">estimated</Badge> {search.data.preview.method}). <span className="text-muted">{search.data.preview.note}</span>
          </div>
        )}

        <Panel bodyClass="p-0">
          <QueryView q={(searching ? search : list) as { data: unknown; isLoading: boolean; error: unknown; refetch: () => unknown }}>
            {() =>
              rows.length === 0 ? (
                <Empty title={searching ? 'No matches' : 'No memory yet'}>{searching ? 'Try different words.' : 'Add a record, or let Claude record decisions through the TokenMind MCP tools.'}</Empty>
              ) : (
                <Table label="Memory records" head={[searching ? 'Inject' : '', 'Summary', 'Category', 'Status', 'Confidence', 'Tokens', 'Updated']}>
                  {rows.map((r) => (
                    <tr key={r.id} className={rowClass}>
                      <td className={cellClass}>{searching ? included.has(r.id) ? <Badge tone="ok">yes</Badge> : <Badge>no</Badge> : r.pinned ? <Pin size={13} aria-label="Pinned" className="text-accent" /> : null}</td>
                      <td className={`${cellClass} max-w-[420px]`}>
                        <button type="button" className="text-left text-accent hover:underline" onClick={() => setSelected(r.id)}>
                          {r.summary}
                        </button>
                      </td>
                      <td className={cellClass}>
                        <Badge>{label(r.category)}</Badge>
                      </td>
                      <td className={cellClass}>
                        <Badge tone={stateTone(r.status)}>{r.status}</Badge>
                      </td>
                      <td className={`${cellClass} font-mono text-[12px]`}>{r.confidence.toFixed(2)}</td>
                      <td className={`${cellClass} font-mono text-[12px]`} title="Estimated (chars/4)">
                        ~{r.estimatedTokens}
                      </td>
                      <td className={`${cellClass} text-muted`}>{ago(r.updatedAt)}</td>
                    </tr>
                  ))}
                </Table>
              )
            }
          </QueryView>
        </Panel>
        {!searching && list.data && (
          <p className="mt-2 text-[12px] text-muted">
            {list.data.total} record{list.data.total === 1 ? '' : 's'} in this project. Token counts are {list.data.tokenMethod}s.
          </p>
        )}
        <IndexingSettings projectId={projectId} />
      </div>
      <MemoryDrawer key={selected ?? 'none'} projectId={projectId} id={selected} onClose={() => setSelected(null)} />
      <CreateMemoryDialog projectId={projectId} open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function IndexingSettings({ projectId }: { projectId: string }) {
  const settings = useSettings(projectId);
  const save = useAction(actions.patchSettings, [['settings']]);
  const m = settings.data?.effective.memory;
  if (!m) return null;
  const toggle = (key: 'transcriptIndexing' | 'attachmentIndexing', value: boolean) => save.mutate({ projectId, patch: { memory: { [key]: value } } });
  return (
    <Panel title="Indexing (this project)" className="mt-3">
      <div className="space-y-2">
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5" checked={m.transcriptIndexing} disabled={save.isPending} onChange={(e) => toggle('transcriptIndexing', e.target.checked)} />
          <span>
            <span className="font-medium">Index prompt and transcript text</span>
            <span className="block text-[12px] text-muted">Off by default. When off, only the length and hash of prompts and tool output are stored.</span>
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5" checked={m.attachmentIndexing} disabled={save.isPending} onChange={(e) => toggle('attachmentIndexing', e.target.checked)} />
          <span>
            <span className="font-medium">Index attachments</span>
            <span className="block text-[12px] text-muted">Off by default.</span>
          </span>
        </label>
        <InlineError error={save.error} />
      </div>
    </Panel>
  );
}

function MemoryDrawer({ projectId, id, onClose }: { projectId: string; id: string | null; onClose: () => void }) {
  const q = useMemoryDetail(projectId, id);
  const detail = q.data;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ summary: '', body: '' });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const update = useAction(actions.updateMemory, [['memory']]);
  const remove = useAction(actions.deleteMemory, [['memory'], ['projects']]);

  const r = detail?.record;
  return (
    <Drawer open={!!id} title="Memory record" onClose={onClose}>
      <QueryView q={q}>
        {() =>
          r && detail ? (
            <div className="space-y-3">
              {editing ? (
                <form
                  className="space-y-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    update.mutate({ projectId, id: r.id, summary: draft.summary, body: draft.body }, { onSuccess: () => setEditing(false) });
                  }}
                >
                  <Field label="Summary">
                    <input className={`${inputClass} w-full`} value={draft.summary} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} maxLength={500} required />
                  </Field>
                  <Field label="Body">
                    <textarea className={`${inputClass} w-full h-32 py-1`} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} maxLength={20000} />
                  </Field>
                  <div className="flex gap-1.5">
                    <Button type="submit" variant="primary" busy={update.isPending}>
                      Save
                    </Button>
                    <Button onClick={() => setEditing(false)}>Cancel</Button>
                  </div>
                </form>
              ) : (
                <>
                  <p className="font-medium">{r.summary}</p>
                  {r.body && <p className="whitespace-pre-wrap text-muted">{r.body}</p>}
                </>
              )}
              <Fields
                rows={[
                  ['Category', label(r.category)],
                  ['Status', <Badge tone={stateTone(r.status)}>{r.status}</Badge>],
                  ['Scope', r.scope],
                  ['Confidence', r.confidence.toFixed(2)],
                  ['Pinned', r.pinned ? 'yes' : 'no'],
                  ['Tokens', `~${r.estimatedTokens} (estimated)`],
                  ['Created', dateTime(r.createdAt)],
                  ['Updated', dateTime(r.updatedAt)],
                  ['Superseded by', r.supersededBy ? <Mono>{r.supersededBy}</Mono> : '—'],
                ]}
              />
              {!editing && (
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    onClick={() => {
                      setDraft({ summary: r.summary, body: r.body });
                      setEditing(true);
                    }}
                  >
                    Edit
                  </Button>
                  <Button icon={r.pinned ? <PinOff size={13} aria-hidden /> : <Pin size={13} aria-hidden />} busy={update.isPending} onClick={() => update.mutate({ projectId, id: r.id, pinned: !r.pinned })}>
                    {r.pinned ? 'Unpin' : 'Pin'}
                  </Button>
                  <Button busy={update.isPending} onClick={() => update.mutate({ projectId, id: r.id, status: r.status === 'active' ? 'invalidated' : 'active' })}>
                    {r.status === 'active' ? 'Invalidate' : 'Restore'}
                  </Button>
                  <Button variant="danger" icon={<Trash2 size={13} aria-hidden />} onClick={() => setConfirmDelete(true)}>
                    Delete
                  </Button>
                </div>
              )}
              <InlineError error={update.error} />
              <section>
                <h3 className="mb-1 font-semibold">Provenance</h3>
                {detail.sources.length === 0 ? (
                  <p className="text-muted">Added manually (no source session).</p>
                ) : (
                  <ul className="space-y-0.5 text-[12px]">
                    {detail.sources.map((s, i) => (
                      <li key={i}>
                        <Mono>{String(s.session_id ?? s.event_id ?? s.file_path ?? '')}</Mono> <span className="text-muted">{ago(String(s.created_at))}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <ConfirmDialog
                open={confirmDelete}
                title="Delete this memory record?"
                confirmLabel="Delete permanently"
                danger
                busy={remove.isPending}
                error={remove.error}
                onCancel={() => setConfirmDelete(false)}
                onConfirm={() =>
                  remove.mutate(
                    { projectId, id: r.id },
                    {
                      onSuccess: () => {
                        setConfirmDelete(false);
                        onClose();
                      },
                    },
                  )
                }
              >
                <p>It cannot be undone. To keep it but stop it from being used, choose Invalidate instead.</p>
              </ConfirmDialog>
            </div>
          ) : null
        }
      </QueryView>
    </Drawer>
  );
}

function CreateMemoryDialog({ projectId, open, onClose }: { projectId: string; open: boolean; onClose: () => void }) {
  const [form, setForm] = useState({ category: 'decision' as MemoryCategory, summary: '', body: '', pinned: false });
  const create = useAction(actions.createMemory, [['memory'], ['projects']]);
  const close = () => {
    create.reset();
    onClose();
  };
  return (
    <ConfirmDialog
      open={open}
      title="Add memory"
      confirmLabel="Add"
      busy={create.isPending}
      error={create.error}
      onCancel={close}
      onConfirm={() =>
        form.summary.trim() &&
        create.mutate(
          { projectId, ...form, summary: form.summary.trim() },
          {
            onSuccess: () => {
              setForm({ category: 'decision', summary: '', body: '', pinned: false });
              close();
            },
          },
        )
      }
    >
      <Field label="Category">
        <select className={`${inputClass} w-full`} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value as MemoryCategory })}>
          {MEMORY_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {label(c)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Summary" hint="One line. This is what gets injected first.">
        <input className={`${inputClass} w-full`} value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} maxLength={500} required autoFocus />
      </Field>
      <Field label="Details (optional)">
        <textarea className={`${inputClass} w-full h-24 py-1`} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} maxLength={20000} />
      </Field>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={form.pinned} onChange={(e) => setForm({ ...form, pinned: e.target.checked })} />
        Pin (always considered first)
      </label>
    </ConfirmDialog>
  );
}
