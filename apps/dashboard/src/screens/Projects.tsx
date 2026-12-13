import { Download, FolderPlus, Pencil, Trash2, Unplug } from 'lucide-react';
import { useState } from 'react';
import { downloadJson } from '../api/client.ts';
import { actions, useAction, useMemory, useProjectDetail, useProjects, useSettings } from '../api/hooks.ts';
import type { ProjectWithCount } from '../api/types.ts';
import { Badge, Button, cellClass, ConfirmDialog, Drawer, Empty, Field, Fields, InlineError, inputClass, Mono, PageHeader, Panel, QueryView, rowClass, stateTone, Table } from '../components/ui.tsx';
import { ago, dateTime } from '../lib/format.ts';
import { useProject } from '../lib/project.tsx';

export function Projects() {
  const q = useProjects();
  const { setProjectId } = useProject();
  const [selected, setSelected] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);

  return (
    <div className="flex h-full">
      <div className="min-w-0 flex-1 p-4">
        <PageHeader
          title="Projects"
          description="Each project folder has its own memory, sessions and settings. Data never crosses projects."
          actions={
            <Button variant="primary" icon={<FolderPlus size={13} aria-hidden />} onClick={() => setAttaching(true)}>
              Attach project
            </Button>
          }
        />
        <Panel bodyClass="p-0">
          <QueryView q={q}>
            {(d) =>
              d.projects.length === 0 ? (
                <Empty title="No projects">Attach a folder, or start Claude Code with the plugin installed and it attaches itself.</Empty>
              ) : (
                <Table label="Projects" head={['Name', 'Path', 'Git', 'Status', 'Memory', 'Last activity']}>
                  {d.projects.map((p) => (
                    <tr key={p.id} className={rowClass}>
                      <td className={cellClass}>
                        <button type="button" className="font-medium text-accent hover:underline" onClick={() => setSelected(p.id)}>
                          {p.displayName}
                        </button>
                      </td>
                      <td className={`${cellClass} max-w-[320px] truncate`}>
                        <Mono title={p.rootPath}>{p.rootPath}</Mono>
                      </td>
                      <td className={cellClass}>{p.isGit ? <Badge>git{p.gitCommonDir && !p.gitCommonDir.startsWith(p.rootPath) ? ' worktree' : ''}</Badge> : <span className="text-muted">no</span>}</td>
                      <td className={cellClass}>
                        <Badge tone={stateTone(p.status)}>{p.status}</Badge>
                      </td>
                      <td className={`${cellClass} font-mono text-[12px]`}>{p.memoryCount}</td>
                      <td className={`${cellClass} text-muted`}>{ago(p.lastActivityAt)}</td>
                    </tr>
                  ))}
                </Table>
              )
            }
          </QueryView>
        </Panel>
      </div>
      <ProjectDrawer id={selected} onClose={() => setSelected(null)} onOpen={(id) => setProjectId(id)} />
      <AttachDialog open={attaching} onClose={() => setAttaching(false)} onAttached={(id) => setSelected(id)} />
    </div>
  );
}

function AttachDialog({ open, onClose, onAttached }: { open: boolean; onClose: () => void; onAttached: (id: string) => void }) {
  const [path, setPath] = useState('');
  const [name, setName] = useState('');
  const attach = useAction(actions.attachProject, [['projects'], ['status']]);
  const close = () => {
    attach.reset();
    onClose();
  };
  return (
    <ConfirmDialog
      open={open}
      title="Attach project"
      confirmLabel="Attach"
      busy={attach.isPending}
      error={attach.error}
      onCancel={close}
      onConfirm={() =>
        path.trim() &&
        attach.mutate(
          { path: path.trim(), displayName: name.trim() || undefined },
          {
            onSuccess: (r) => {
              setPath('');
              setName('');
              close();
              onAttached(r.project.id);
            },
          },
        )
      }
    >
      <Field label="Folder path" hint="Absolute path. TokenMind resolves the Git root, so any folder inside a repository works.">
        <input className={`${inputClass} w-full font-mono`} value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/you/code/project" required autoFocus />
      </Field>
      <Field label="Display name (optional)">
        <input className={`${inputClass} w-full`} value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
      </Field>
    </ConfirmDialog>
  );
}

function ProjectDrawer({ id, onClose, onOpen }: { id: string | null; onClose: () => void; onOpen: (id: string) => void }) {
  const q = useProjectDetail(id);
  return (
    <Drawer open={!!id} title={q.data?.project.displayName ?? 'Project'} onClose={onClose}>
      <QueryView q={q}>{(d) => <ProjectDetail project={{ ...d.project, memoryCount: d.memoryCount }} conversations={d.conversations} onOpen={onOpen} onDeleted={onClose} />}</QueryView>
    </Drawer>
  );
}

function ProjectDetail({ project: p, conversations, onOpen, onDeleted }: { project: ProjectWithCount; conversations: Array<{ id: string; title: string; status: string; updatedAt: string }>; onOpen: (id: string) => void; onDeleted: () => void }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(p.displayName);
  const [confirm, setConfirm] = useState<'detach' | 'delete' | null>(null);
  const [exportError, setExportError] = useState<unknown>(null);
  const rename = useAction(actions.renameProject, [['projects']]);
  const setStatus = useAction(actions.setProjectStatus, [['projects'], ['status']]);
  const remove = useAction(actions.deleteProject, [['projects'], ['status']]);
  const arch = useMemory(p.id, { category: 'architecture' });
  const settings = useSettings(p.id);

  return (
    <div className="space-y-4">
      <Fields
        rows={[
          ['Path', <Mono>{p.rootPath}</Mono>],
          ['Git', p.isGit ? <Mono>{p.gitCommonDir ?? 'yes'}</Mono> : 'not a Git repository'],
          ['Fingerprint', p.repoFingerprint ? <Mono>{p.repoFingerprint.slice(0, 32)}</Mono> : '—'],
          ['Status', <Badge tone={stateTone(p.status)}>{p.status}</Badge>],
          ['Attached', dateTime(p.createdAt)],
          ['Memory records', String(p.memoryCount)],
        ]}
      />

      <div className="flex flex-wrap gap-1.5">
        <Button variant="primary" onClick={() => onOpen(p.id)} disabled={p.status !== 'attached'}>
          Make current
        </Button>
        <Button icon={<Pencil size={13} aria-hidden />} onClick={() => setRenaming((v) => !v)}>
          Rename
        </Button>
        <Button
          icon={<Download size={13} aria-hidden />}
          onClick={() => {
            setExportError(null);
            downloadJson(`/api/v1/projects/${p.id}/export`, `tokenmind-${p.displayName.replace(/[^A-Za-z0-9._-]+/g, '-')}.json`).catch(setExportError);
          }}
        >
          Export
        </Button>
        {p.status === 'attached' ? (
          <Button icon={<Unplug size={13} aria-hidden />} onClick={() => setConfirm('detach')}>
            Detach
          </Button>
        ) : (
          <Button busy={setStatus.isPending} onClick={() => setStatus.mutate({ id: p.id, status: 'attached' })}>
            Re-attach
          </Button>
        )}
        <Button variant="danger" icon={<Trash2 size={13} aria-hidden />} onClick={() => setConfirm('delete')}>
          Delete data
        </Button>
      </div>
      <InlineError error={exportError} />

      {renaming && (
        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) rename.mutate({ id: p.id, displayName: name.trim() }, { onSuccess: () => setRenaming(false) });
          }}
        >
          <input aria-label="Display name" className={`${inputClass} w-full`} value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus />
          <Button type="submit" variant="primary" busy={rename.isPending}>
            Save
          </Button>
        </form>
      )}
      <InlineError error={rename.error} />

      <section>
        <h3 className="mb-1 font-semibold">Conversations</h3>
        {conversations.length === 0 ? (
          <p className="text-muted">None yet.</p>
        ) : (
          <ul className="space-y-0.5">
            {conversations.map((c) => (
              <li key={c.id} className="flex justify-between gap-2">
                <span className="truncate">{c.title}</span>
                <span className="text-muted">{ago(c.updatedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="mb-1 font-semibold">Architecture memory</h3>
        {arch.data?.records.length ? (
          <ul className="list-disc space-y-0.5 pl-4">
            {arch.data.records.slice(0, 8).map((r) => (
              <li key={r.id}>{r.summary}</li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">No architecture records.</p>
        )}
      </section>

      <section>
        <h3 className="mb-1 font-semibold">Exclusions</h3>
        <div className="flex flex-wrap gap-1">{settings.data?.effective.exclusions.map((x) => <Badge key={x}>{x}</Badge>)}</div>
        <h3 className="mt-3 mb-1 font-semibold">Project overrides</h3>
        {settings.data?.projectPatch && Object.keys(settings.data.projectPatch).length > 0 ? (
          <pre className="overflow-x-auto rounded-tm bg-sunken p-2 font-mono text-[12px]">{JSON.stringify(settings.data.projectPatch, null, 2)}</pre>
        ) : (
          <p className="text-muted">None: this project uses the global settings.</p>
        )}
      </section>

      <ConfirmDialog
        open={confirm === 'detach'}
        title={`Detach ${p.displayName}?`}
        confirmLabel="Detach"
        busy={setStatus.isPending}
        error={setStatus.error}
        onCancel={() => setConfirm(null)}
        onConfirm={() => setStatus.mutate({ id: p.id, status: 'detached' }, { onSuccess: () => setConfirm(null) })}
      >
        <p>TokenMind stops recording events for this folder. All stored data is kept, and you can re-attach at any time.</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'delete'}
        title={`Delete all TokenMind data for ${p.displayName}?`}
        confirmLabel="Delete permanently"
        danger
        requireText={p.displayName}
        busy={remove.isPending}
        error={remove.error}
        onCancel={() => setConfirm(null)}
        onConfirm={() =>
          remove.mutate(
            { id: p.id },
            {
              onSuccess: () => {
                setConfirm(null);
                onDeleted();
              },
            },
          )
        }
      >
        <p>This permanently deletes the project's memory, sessions, events, checkpoints and settings from TokenMind. It cannot be undone. Your project files are not touched.</p>
        <p className="text-muted">Export first if you want a copy.</p>
      </ConfirmDialog>
    </div>
  );
}
