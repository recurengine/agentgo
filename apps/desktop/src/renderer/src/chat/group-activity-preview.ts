import type { ToolActivityState } from '@agentgo/core/transcript';

export interface GroupActivityPreview {
  prefix: string;
  text: string;
  isError: boolean;
}

/** Collapsed secondary line for a summary row: running command, else result preview. */
export function groupActivityPreview(
  activity: ToolActivityState,
): GroupActivityPreview | undefined {
  if (activity.running && activity.runningCommand !== undefined) {
    return { prefix: '└ $ ', text: activity.runningCommand, isError: false };
  }
  if (activity.previewText !== undefined) {
    return {
      prefix: '⎿ ',
      text: activity.previewText,
      isError: activity.previewIsError === true,
    };
  }
  return undefined;
}
