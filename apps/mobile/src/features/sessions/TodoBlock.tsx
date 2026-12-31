import { memo } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { TodoListView, ToolCallItem } from '@agentgo/core/transcript';
import {
  fillTemplate,
  todoStatusLabel,
  todoStatusSymbol,
} from '@agentgo/core/transcript';
import { useMessages } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';
import { useItemExpansion, useItemFlag } from './transcript-expansion.js';

const PREVIEW_COUNT = 5;

export const TodoBlock = memo(function TodoBlock({ item, todo }: { item: ToolCallItem; todo: TodoListView }) {
  const { styles } = useTheme();
  const m = useMessages();
  const { expanded, toggle } = useItemExpansion(item.id);
  const showAll = useItemFlag(item.id, 'todo');
  const visible = showAll.value ? todo.items : todo.items.slice(0, PREVIEW_COUNT);
  const hidden = todo.items.length - visible.length;

  return (
    <View style={styles.transcriptTool}>
      <View style={styles.transcriptToolHeadRow}>
        <Text style={styles.transcriptMarker}>⏺</Text>
        <Pressable
          style={styles.transcriptToolHead}
          testID={`todo-${item.id}`}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={toggle}
        >
          <View style={styles.transcriptToolTitleRow}>
            <Text style={styles.transcriptToolName}>{m.chat.todoTitle}</Text>
            <View style={styles.transcriptToolStats}>
              <Text style={styles.transcriptTodoProgress}>
                {fillTemplate(m.chat.todoProgress, { done: todo.completed, total: todo.total })}
              </Text>
              <Text style={styles.transcriptCaret}>{expanded ? '▾' : '▸'}</Text>
            </View>
          </View>
        </Pressable>
      </View>
      {expanded && (
        <View style={styles.transcriptTodoList} testID={`todo-items-${item.id}`}>
          {visible.map((entry, index) => (
            <View
              key={`${index}:${entry.content}`}
              style={styles.transcriptTodoItem}
              testID={`todo-item-${item.id}-${index}`}
              accessibilityLabel={`${todoStatusLabel(entry.status, m.chat)} ${entry.content}`}
            >
              <Text
                style={[
                  styles.transcriptTodoCheck,
                  entry.status === 'in_progress' ? styles.transcriptTodoCheckActive : null,
                ]}
              >
                {todoStatusSymbol(entry.status)}
              </Text>
              <Text
                style={[
                  styles.transcriptTodoText,
                  entry.status === 'completed' ? styles.transcriptTodoTextCompleted : null,
                ]}
              >
                {entry.content}
              </Text>
            </View>
          ))}
          {hidden > 0 && (
            <Pressable
              testID={`todo-show-all-${item.id}`}
              accessibilityRole="button"
              onPress={() => showAll.setValue(true)}
            >
              <Text style={styles.transcriptMore}>
                {fillTemplate(m.chat.todoShowAll, { n: todo.items.length })}
              </Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
});
