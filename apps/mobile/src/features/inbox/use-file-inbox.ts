import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { MAX_ATTACHMENTS_PER_TURN } from '@agentgo/core/attachments';
import {
  subscribeIncomingFiles,
  takeIncomingFiles,
  discardIncomingFiles,
  pickFiles,
  type IncomingFile,
} from '../../platform/file-intake.js';
import { useMessages } from '../../ui/i18n.js';
import { intakeError, loadTasks, newTask, saveTasks, type FileTask } from './file-tasks.js';

// Mounted per signed-in profile. Changes are serialized on the JS thread, including
// interleaved share intents received while the user edits an earlier task.
export function useFileInbox(scope: string, visible: boolean, open: () => void) {
  const copy = useMessages().mobile.fileInbox;
  const [error, setError] = useState('');
  const [queue, setQueue] = useState<FileTask[]>(() => loadTasks(scope));
  const current = useRef(queue);
  const [selected, setSelected] = useState('');
  const task = queue.find((item) => item.id === selected) ?? queue[0];
  const update = (items: FileTask[]) => {
    try {
      saveTasks(scope, items);
    } catch {
      // Keep the in-memory task available if the device runs out of space.
      setError(copy.saveFailed);
    }
    current.current = items;
    setQueue(items);
  };
  const receive = (files: IncomingFile[]) => {
    const added = newTask(files);
    update([...current.current, added]);
    if (!visible || current.current.length === 1) setSelected(added.id);
  };
  const latest = useRef({ receive, open, copy });
  latest.current = { receive, open, copy };
  useEffect(() => {
    let live = true;
    let scanning = false;
    let again = false;
    const drain = async () => {
      if (scanning) {
        again = true;
        return;
      }
      scanning = true;
      try {
        do {
          again = false;
          const files = await takeIncomingFiles();
          if (files.length > 0) {
            latest.current.receive(files);
            if (live) latest.current.open();
            again = true;
          }
        } while (live && again);
      } catch (cause) {
        if (live) {
          setError(intakeError(cause, latest.current.copy));
          latest.current.open();
        }
      } finally {
        scanning = false;
      }
    };
    const remove = subscribeIncomingFiles(() => void drain());
    const app = AppState.addEventListener('change', (state) => {
      if (state === 'active') void drain();
    });
    if (current.current.length > 0) latest.current.open();
    void drain();
    return () => {
      live = false;
      app.remove();
      remove();
    };
  }, []);

  const replace = (next: FileTask) => {
    update(current.current.map((item) => (item.id === next.id ? next : item)));
  };
  const remove = (item: FileTask, files = item.files) => {
    setError('');
    const remaining = item.files.filter((file) => !files.includes(file));
    if (remaining.length) replace({ ...item, files: remaining });
    else update(current.current.filter((entry) => entry.id !== item.id));
    void discardIncomingFiles(files).catch(() => {});
  };
  const add = async () => {
    setError('');
    try {
      const files = await pickFiles();
      if (!files.length) return;
      if (task && task.files.length + files.length > MAX_ATTACHMENTS_PER_TURN) {
        await discardIncomingFiles(files);
        setError(copy.tooMany);
        return;
      }
      if (task) replace({ ...task, files: [...task.files, ...files] });
      else receive(files);
    } catch (cause) {
      setError(intakeError(cause, copy));
    }
  };
  return { task, queue, setSelected, error, setError, replace, remove, add };
}
