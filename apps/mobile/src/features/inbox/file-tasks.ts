import { Buffer } from 'buffer';
import Storage from 'expo-sqlite/kv-store';
import { MAX_ATTACHMENTS_PER_TURN } from '@agentgo/core/attachments';
import type { MobileSession } from '@agentgo/core/mobile';
import type { Messages } from '@agentgo/i18n';
import { restoredIntakeUri, type IncomingFile } from '../../platform/file-intake.js';
import type { RelayState } from '../../platform/use-relay.js';
import type { useAiSharing } from '../privacy/AiSharing.js';
import { randomImageId, sha256HexBytes } from '../sessions/image-attachments.js';
import { readIncomingFile, stageAttachment } from './attachments.js';

export interface FileTask {
  id: string;
  files: IncomingFile[];
  input: string;
}

export function newTask(files: IncomingFile[]): FileTask {
  return { id: randomImageId(), files, input: '' };
}

export function loadTasks(key: string): FileTask[] {
  try {
    const data = Storage.getItemSync(key);
    const items: unknown = data ? JSON.parse(data) : [];
    return Array.isArray(items)
      ? items
          .filter(
            (item): item is FileTask =>
              typeof item?.id === 'string' &&
              typeof item.input === 'string' &&
              Array.isArray(item.files) &&
              item.files.length > 0 &&
              item.files.length <= MAX_ATTACHMENTS_PER_TURN &&
              item.files.every(
                (f: IncomingFile) =>
                  typeof f?.uri === 'string' &&
                  restoredIntakeUri(f.uri) !== undefined &&
                  typeof f.name === 'string' &&
                  typeof f.mimeType === 'string' &&
                  Number.isSafeInteger(f.size),
              ),
          )
          .map((item) => ({
            ...item,
            files: item.files.map((file) => ({ ...file, uri: restoredIntakeUri(file.uri)! })),
          }))
      : [];
  } catch {
    return [];
  }
}

// Only metadata is stored here. Native intake has already copied the files.
export function saveTasks(key: string, tasks: FileTask[]) {
  Storage.setItemSync(key, JSON.stringify(tasks));
}

type Labels = Messages['mobile']['fileInbox'];
export function intakeError(error: unknown, copy: Labels) {
  const code = (error as { code?: string } | null)?.code;
  if (code === 'unsupported') return copy.unsupported;
  if (code === 'too_large') return copy.tooLarge;
  if (code === 'limit') return copy.tooMany;
  return copy.readFailed;
}

export async function submitTask(options: {
  task: FileTask;
  relay: Pick<RelayState, 'request'>;
  authorize: ReturnType<typeof useAiSharing>['authorize'];
  destination: { agentId: string } | { session: MobileSession };
  active: () => boolean;
  progress: (percent: number) => void;
  copy: Labels;
}): Promise<MobileSession> {
  const { task, relay, authorize, destination, active, progress, copy } = options;
  const input = task.input.trim();
  if (!input || !task.files.length || task.files.length > MAX_ATTACHMENTS_PER_TURN || !active()) {
    throw new Error(copy.failed);
  }
  // An edited draft must not reuse a possibly acknowledged turn after a lost reply.
  const clientTurnId =
    'inbox-' +
    sha256HexBytes(
      Buffer.from(
        JSON.stringify([task.id, input, ...task.files.map((file) => file.uri.split('/').pop())]),
      ),
    );
  const { session } =
    'session' in destination
      ? destination
      : await relay.request<{ session: MobileSession }>('create_file_session', {
          clientRequestId: sha256HexBytes(
            Buffer.from(JSON.stringify([task.id, destination.agentId])),
          ),
          agentId: destination.agentId,
        });
  if (!session?.id || !active()) throw new Error(copy.failed);
  const sessionId = session.id;
  const guard = await authorize(relay, sessionId, 'start_turn');
  const attachmentIds: string[] = [];
  for (const [index, item] of task.files.entries()) {
    if (!active()) throw new Error(copy.failed);
    const prepared = await readIncomingFile(item);
    if ('error' in prepared) throw new Error(intakeError({ code: prepared.error }, copy));
    if (!active()) throw new Error(copy.failed);
    const staged = await stageAttachment(
      relay,
      sessionId,
      {
        ...prepared,
        clientTurnId,
        clientAttachmentId: clientTurnId + '-' + index,
      },
      (percent) => progress(Math.floor((100 * index + percent) / task.files.length)),
      active,
    );
    attachmentIds.push(staged.id);
  }
  if (!active()) throw new Error(copy.failed);
  await relay.request('start_turn', { ...guard, sessionId, clientTurnId, input, attachmentIds });
  return session;
}
