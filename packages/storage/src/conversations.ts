import type { LogicalConversation } from '@tokenmind/contracts';
import { NotFoundError, newId, nowIso } from '@tokenmind/core';
import { str, type Db, type Row } from './db.ts';

function toConversation(r: Row): LogicalConversation {
  return {
    id: str(r.id),
    projectId: str(r.project_id),
    title: str(r.title),
    status: str(r.status) as LogicalConversation['status'],
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

export class ConversationsRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  create(projectId: string, title: string): LogicalConversation {
    const id = newId('conv');
    const t = nowIso();
    this.db.run(
      `INSERT INTO logical_conversations (id, project_id, title, status, created_at, updated_at) VALUES ($id, $p, $title, 'open', $t, $t)`,
      { id, p: projectId, title, t },
    );
    return this.get(projectId, id);
  }

  /** Project-scoped lookup: a conversation from another project is reported as not found. */
  get(projectId: string, id: string): LogicalConversation {
    const r = this.db.get('SELECT * FROM logical_conversations WHERE id = $id AND project_id = $p', { id, p: projectId });
    if (!r) throw new NotFoundError('Conversation', id);
    return toConversation(r);
  }

  list(projectId: string): LogicalConversation[] {
    return this.db.all('SELECT * FROM logical_conversations WHERE project_id = $p ORDER BY updated_at DESC', { p: projectId }).map(toConversation);
  }

  touch(projectId: string, id: string, at = nowIso()): void {
    this.db.run('UPDATE logical_conversations SET updated_at = $t WHERE id = $id AND project_id = $p', { t: at, id, p: projectId });
  }
}
