import { Fragment, memo, useMemo, useRef, type ReactNode } from 'react';
import { useMessages } from '../lib/i18n.js';
import { splitLocalFilePaths } from '@agentgo/core/files';
import {
  isSafeHref,
  updateMarkdown,
  type MarkdownBlock,
  type MarkdownImage,
  type MarkdownInline,
  type MarkdownStreamState,
} from '@agentgo/markdown';
import { splitTextChunks } from '@agentgo/core/text';

export type MarkdownImageRenderer = (image: MarkdownImage) => ReactNode;
export type MarkdownLocalPathHandler = (path: string) => void;

function renderTextWithPaths(
  text: string,
  onOpenLocalPath: MarkdownLocalPathHandler,
  keyPrefix: string,
  previewLabel: string,
): ReactNode {
  const segments = splitLocalFilePaths(text);
  if (segments.every((segment) => segment.kind === 'text')) return text;
  return segments.map((segment, index) =>
    segment.kind === 'text' ? (
      <Fragment key={`${keyPrefix}-t${index}`}>{segment.text}</Fragment>
    ) : (
      <button
        key={`${keyPrefix}-p${index}`}
        type="button"
        className="md-local-path"
        title={`${previewLabel} ${segment.path}`}
        onClick={() => onOpenLocalPath(segment.path)}
      >
        {segment.path}
      </button>
    ),
  );
}

function inlineNodes(
  nodes: readonly MarkdownInline[],
  renderImage?: MarkdownImageRenderer,
  onOpenLocalPath?: MarkdownLocalPathHandler,
  previewLabel = '',
): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text':
        return onOpenLocalPath === undefined
          ? node.text
          : renderTextWithPaths(node.text, onOpenLocalPath, String(index), previewLabel);
      case 'strong':
        return (
          <strong key={index}>
            {inlineNodes(node.children, renderImage, onOpenLocalPath, previewLabel)}
          </strong>
        );
      case 'em':
        return <em key={index}>{inlineNodes(node.children, renderImage, onOpenLocalPath, previewLabel)}</em>;
      case 'strike':
        return <del key={index}>{inlineNodes(node.children, renderImage, onOpenLocalPath, previewLabel)}</del>;
      case 'code':
        return (
          <code key={index} className="md-code-inline">
            {node.text}
          </code>
        );
      case 'link':
        if (node.local === true) {
          return onOpenLocalPath === undefined ? (
            <span key={index}>{inlineNodes(node.children, renderImage)}</span>
          ) : (
            <a
              key={index}
              href="#"
              className="md-local-link"
              title={`${previewLabel} ${node.href}`}
              onClick={(event) => {
                event.preventDefault();
                onOpenLocalPath(node.href);
              }}
            >
              {inlineNodes(node.children, renderImage)}
              <span className="md-local-link-hint">{previewLabel}</span>
            </a>
          );
        }
        return isSafeHref(node.href) ? (
          <a key={index} href={node.href} target="_blank" rel="noreferrer noopener">
            {inlineNodes(node.children, renderImage)}
          </a>
        ) : (
          <span key={index}>{inlineNodes(node.children, renderImage)}</span>
        );
      case 'image':
        if (renderImage !== undefined) {
          return <Fragment key={index}>{renderImage(node)}</Fragment>;
        }
        return (
          <span key={index} className="md-image" title={node.src}>
            [{node.alt}]
          </span>
        );
      case 'break':
        return <br key={index} />;
    }
  });
}

function blockNodes(
  blocks: readonly MarkdownBlock[],
  renderImage?: MarkdownImageRenderer,
  onOpenLocalPath?: MarkdownLocalPathHandler,
  previewLabel = '',
): ReactNode[] {
  return blocks.map((block, index) => {
    switch (block.type) {
      case 'paragraph':
        return (
          <p key={index} className="md-p">
            {inlineNodes(block.children, renderImage, onOpenLocalPath, previewLabel)}
          </p>
        );
      case 'heading': {
        const Tag = `h${block.depth}` as const;
        return (
          <Tag key={index} className="md-heading">
            {inlineNodes(block.children, renderImage, onOpenLocalPath, previewLabel)}
          </Tag>
        );
      }
      case 'codeBlock':
        return <MarkdownCodeBlock key={index} text={block.text} />;
      case 'blockquote':
        return (
          <blockquote key={index} className="md-quote">
            {blockNodes(block.children, renderImage, onOpenLocalPath, previewLabel)}
          </blockquote>
        );
      case 'list': {
        const items = block.items.map((item, itemIndex) => (
          <li key={itemIndex}>{blockNodes(item, renderImage, onOpenLocalPath, previewLabel)}</li>
        ));
        return block.ordered ? (
          <ol key={index} className="md-list" start={block.start}>
            {items}
          </ol>
        ) : (
          <ul key={index} className="md-list">
            {items}
          </ul>
        );
      }
      case 'table':
        return (
          <div key={index} className="md-table-wrap">
            <table className="md-table">
              <thead>
                <tr>
                  {block.header.map((cell, cellIndex) => (
                    <th key={cellIndex}>{inlineNodes(cell, renderImage, onOpenLocalPath, previewLabel)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <td key={cellIndex}>{inlineNodes(cell, renderImage, onOpenLocalPath, previewLabel)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case 'hr':
        return <hr key={index} className="md-hr" />;
    }
  });
}

const MarkdownCodeBlock = memo(function MarkdownCodeBlock({ text }: { text: string }) {
  const chunks = useMemo(() => splitTextChunks(text), [text]);
  return (
    <pre className="md-code">
      <code>
        {chunks.length === 1
          ? text
          : chunks.map((chunk, index) => <span key={index}>{chunk}</span>)}
      </code>
    </pre>
  );
});

const MarkdownBlockView = memo(function MarkdownBlockView({
  block,
  renderImage,
  onOpenLocalPath,
  previewLabel,
}: {
  block: MarkdownBlock;
  renderImage?: MarkdownImageRenderer | undefined;
  onOpenLocalPath?: MarkdownLocalPathHandler | undefined;
  previewLabel: string;
}) {
  return <>{blockNodes([block], renderImage, onOpenLocalPath, previewLabel)}</>;
});

export const MarkdownView = memo(function MarkdownView({
  text,
  testId = 'assistant-markdown',
  streaming = false,
  renderImage,
  onOpenLocalPath,
}: {
  text: string;
  testId?: string;
  streaming?: boolean;
  renderImage?: MarkdownImageRenderer | undefined;
  onOpenLocalPath?: MarkdownLocalPathHandler | undefined;
}) {
  const previewLabel = useMessages().desktop.sessions.preview;
  const streamRef = useRef<MarkdownStreamState | null>(null);
  const stream = useMemo(() => {
    const next = updateMarkdown(streamRef.current, text, streaming);
    streamRef.current = next;
    return next;
  }, [text, streaming]);
  if (stream.displayBlocks.length === 0 && stream.pendingText.length === 0) return null;
  return (
    <div className="md" data-testid={testId}>
      {stream.displayBlocks.map((block, index) => (
        <MarkdownBlockView
          key={index}
          block={block}
          renderImage={renderImage}
          onOpenLocalPath={onOpenLocalPath}
          previewLabel={previewLabel}
        />
      ))}
      {stream.pendingText.length > 0 && (
        <div className="md-pending" data-testid="assistant-markdown-pending">
          {stream.pendingText}
        </div>
      )}
    </div>
  );
});
