/**
 * Codex Plan Mode asks the model to wrap the official plan in
 * `<proposed_plan>...</proposed_plan>` so clients can render it specially.
 * The app-server also emits a parsed `plan` item; rendering both leaves the
 * plan duplicated (once plain, once with tags) in the transcript.
 */

const OPEN_TAG = '<proposed_plan>';
const CLOSE_TAG = '</proposed_plan>';

export interface ProposedPlanExtraction {
  /** Visible text with every complete `<proposed_plan>` block removed. */
  text: string;
  /** Block contents, in order. Unclosed blocks are ignored. */
  plans: string[];
}

/** Remove `<proposed_plan>` blocks from a complete assistant message. */
export function extractProposedPlans(text: string): ProposedPlanExtraction {
  const plans: string[] = [];
  let rest = text;
  let visible = '';
  for (;;) {
    const open = rest.indexOf(OPEN_TAG);
    if (open < 0) {
      visible += rest;
      break;
    }
    visible += rest.slice(0, open);
    const bodyStart = open + OPEN_TAG.length;
    const close = rest.indexOf(CLOSE_TAG, bodyStart);
    if (close < 0) {
      // A plan block that never closes is not rendered as ordinary text.
      break;
    }
    plans.push(rest.slice(bodyStart, close));
    rest = rest.slice(close + CLOSE_TAG.length);
  }
  return { text: visible, plans };
}

function partialTagSuffix(text: string, tag: string): number {
  const max = Math.min(tag.length - 1, text.length);
  for (let length = max; length > 0; length -= 1) {
    if (text.endsWith(tag.slice(0, length))) return length;
  }
  return 0;
}

/**
 * Streaming stripper for one agent message. It withholds incomplete tags and
 * everything inside a plan block so tagged text never reaches the client.
 */
export class ProposedPlanStreamFilter {
  private buffer = '';
  private inPlan = false;

  push(chunk: string): string {
    this.buffer += chunk;
    let out = '';
    for (;;) {
      if (this.inPlan) {
        const close = this.buffer.indexOf(CLOSE_TAG);
        if (close < 0) {
          this.buffer = this.buffer.slice(-(CLOSE_TAG.length - 1));
          break;
        }
        this.buffer = this.buffer.slice(close + CLOSE_TAG.length);
        this.inPlan = false;
        continue;
      }
      const open = this.buffer.indexOf(OPEN_TAG);
      if (open < 0) {
        const keep = partialTagSuffix(this.buffer, OPEN_TAG);
        out += this.buffer.slice(0, this.buffer.length - keep);
        this.buffer = this.buffer.slice(this.buffer.length - keep);
        break;
      }
      out += this.buffer.slice(0, open);
      this.buffer = this.buffer.slice(open + OPEN_TAG.length);
      this.inPlan = true;
    }
    return out;
  }

  /** Drop unclosed plan content; emit text that was only held as a partial tag. */
  flush(): string {
    const rest = this.inPlan ? '' : this.buffer;
    this.buffer = '';
    this.inPlan = false;
    return rest;
  }
}
