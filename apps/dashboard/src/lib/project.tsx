import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useProjects } from '../api/hooks.ts';
import type { ProjectWithCount } from '../api/types.ts';

interface ProjectCtx {
  projectId: string | null;
  project: ProjectWithCount | null;
  projects: ProjectWithCount[];
  setProjectId: (id: string | null) => void;
}

const Ctx = createContext<ProjectCtx>({ projectId: null, project: null, projects: [], setProjectId: () => {} });
const KEY = 'tokenmind.project';

/** The project selected in the toolbar. Defaults to the most recently active attached project. */
export function ProjectProvider({ children }: { children: ReactNode }) {
  const { data } = useProjects();
  const projects = data?.projects ?? [];
  const [chosen, setChosen] = useState<string | null>(() => localStorage.getItem(KEY));

  const project = projects.find((p) => p.id === chosen) ?? defaultProject(projects);

  useEffect(() => {
    if (chosen) localStorage.setItem(KEY, chosen);
  }, [chosen]);

  return <Ctx.Provider value={{ projectId: project?.id ?? null, project: project ?? null, projects, setProjectId: setChosen }}>{children}</Ctx.Provider>;
}

function defaultProject(projects: ProjectWithCount[]): ProjectWithCount | undefined {
  const attached = projects.filter((p) => p.status === 'attached');
  return [...attached].sort((a, b) => (b.lastActivityAt ?? b.createdAt).localeCompare(a.lastActivityAt ?? a.createdAt))[0];
}

export const useProject = () => useContext(Ctx);
