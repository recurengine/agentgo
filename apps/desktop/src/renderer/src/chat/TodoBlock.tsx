import { memo } from 'react';
import type { TodoListView, ToolCallItem } from '@agentgo/core/transcript';
import {
  fillTemplate,
  todoStatusLabel,
  todoStatusSymbol,
} from '@agentgo/core/transcript';
import type { TranscriptLabels } from './labels.js';
import { useItemExpansion, useItemFlag } from './transcript-expansion.js';

const PREVIEW_COUNT = 5;

export const TodoBlock = memo(function TodoBlock({
  item,
  todo,
  labels,
}: {
  item: ToolCallItem;
  todo: TodoListView;
  labels: TranscriptLabels;
}) {
  const { expanded, toggle } = useItemExpansion(item.id);
  const showAll = useItemFlag(item.id, 'todo');
  const visible = showAll.value ? todo.items : todo.items.slice(0, PREVIEW_COUNT);
  const hidden = todo.items.length - visible.length;

  return (
    <div className="transcript-todo">
      <div className="transcript-tool-head-row">
        <span className="transcript-marker">⏺</span>
        <button
          type="button"
          className="transcript-tool-head"
          data-testid={`todo-${item.id}`}
          aria-expanded={expanded}
          onClick={toggle}
        >
          <span className="transcript-tool-name">{labels.todoTitle}</span>
          <span className="transcript-tool-stats">
            <span className="transcript-todo-progress">
              {fillTemplate(labels.todoProgress, { done: todo.completed, total: todo.total })}
            </span>
            <span className="transcript-caret" aria-hidden="true">
              {expanded ? '▾' : '▸'}
            </span>
          </span>
        </button>
      </div>
      {expanded && (
        <div className="transcript-todo-list" data-testid={`todo-items-${item.id}`}>
          {visible.map((entry, index) => (
            <div
              key={`${index}:${entry.content}`}
              className={`transcript-todo-item is-${entry.status}`}
              data-testid={`todo-item-${item.id}-${index}`}
              aria-label={`${todoStatusLabel(entry.status, labels)} ${entry.content}`}
            >
              <span className="transcript-todo-check" aria-hidden="true">
                {todoStatusSymbol(entry.status)}
              </span>
              <span className="transcript-todo-text">{entry.content}</span>
            </div>
          ))}
          {hidden > 0 && (
            <button
              type="button"
              className="transcript-more"
              data-testid={`todo-show-all-${item.id}`}
              onClick={() => showAll.setValue(true)}
            >
              {fillTemplate(labels.todoShowAll, { n: todo.items.length })}
            </button>
          )}
        </div>
      )}
    </div>
  );
});
