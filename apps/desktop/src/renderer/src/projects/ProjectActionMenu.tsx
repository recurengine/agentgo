import type { ReactElement } from 'react';
import { useMessages } from '../lib/i18n.js';
import type { ProjectMenuState } from './types.js';

export interface ProjectActionMenuProps {
  menu: ProjectMenuState | null;
  onRemoveProject: (projectId: string) => void;
}

export function ProjectActionMenu({
  menu,
  onRemoveProject,
}: ProjectActionMenuProps): ReactElement | null {
  const copy = useMessages().desktop.projects;
  if (menu === null) return null;
  return (
        <div
          className="project-menu project-menu-fixed"
          role="menu"
          data-testid="project-action-menu"
          style={{ top: menu.top, left: menu.left }}
        >
          <button
            type="button"
            className="project-menu-item is-danger"
            role="menuitem"
            data-testid="project-remove"
            onClick={() => onRemoveProject(menu.projectId)}
          >
            {copy.remove}
          </button>
        </div>
  );
}
