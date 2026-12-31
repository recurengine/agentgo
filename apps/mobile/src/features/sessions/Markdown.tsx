import { Fragment, memo, useMemo, useRef, type ReactNode } from 'react';
import { ScrollView, Text, View } from 'react-native';
import {
  isSafeHref,
  updateMarkdown,
  type MarkdownBlock,
  type MarkdownImage,
  type MarkdownInline,
  type MarkdownStreamState,
  type MarkdownTable,
} from '@agentgo/markdown';
import { splitLocalFilePaths } from '@agentgo/core/files';
import { isLoopbackServiceUrl } from '@agentgo/core/mobile';
import { useMessages } from '../../ui/i18n.js';
import { useTheme } from '../../ui/theme.js';
import { useInAppBrowser } from '../browser/in-app-browser.js';
import { LongText } from '../../ui/LongText.js';

export type MarkdownImageRenderer = (image: MarkdownImage) => ReactNode;

type ParagraphSegment =
  | { kind: 'inline'; nodes: MarkdownInline[] }
  | { kind: 'image'; image: MarkdownImage };

function isBlankRun(nodes: readonly MarkdownInline[]): boolean {
  return nodes.every((node) => node.type === 'text' && node.text.trim().length === 0);
}

function splitParagraph(
  nodes: readonly MarkdownInline[],
): ParagraphSegment[] {
  const segments: ParagraphSegment[] = [];
  let run: MarkdownInline[] = [];
  for (const node of nodes) {
    if (node.type === 'image') {
      if (run.length > 0) {
        segments.push({ kind: 'inline', nodes: run });
        run = [];
      }
      segments.push({ kind: 'image', image: node });
    } else {
      run.push(node);
    }
  }
  if (run.length > 0) segments.push({ kind: 'inline', nodes: run });
  return segments;
}

const TABLE_WIDE_MIN_WIDTH = 104;
const TABLE_WIDE_MAX_WIDTH = 200;

function tablePlainText(nodes: readonly MarkdownInline[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case 'text':
        case 'code':
          return node.text;
        case 'strong':
        case 'em':
        case 'strike':
        case 'link':
          return tablePlainText(node.children);
        case 'image':
          return node.alt;
        case 'break':
          return ' ';
      }
    })
    .join('');
}

function tableColumnWidths(
  table: MarkdownTable,
  columnCount: number,
): number[] {
  return Array.from({ length: columnCount }, (_, columnIndex) => {
    const maxLength = Math.max(
      tablePlainText(table.header[columnIndex] ?? []).length,
      ...table.rows.map((row) => tablePlainText(row[columnIndex] ?? []).length),
    );
    const capped = Math.min(maxLength, 24);
    return Math.min(
      TABLE_WIDE_MAX_WIDTH,
      Math.max(TABLE_WIDE_MIN_WIDTH, 32 + capped * 7),
    );
  });
}

function MarkdownTableBlock({
  table,
  renderInline,
}: {
  table: MarkdownTable;
  renderInline: (nodes: readonly MarkdownInline[]) => ReactNode[];
}) {
  const { styles } = useTheme();
  const columnCount = Math.max(
    table.header.length,
    ...table.rows.map((row) => row.length),
  );
  if (columnCount === 0) return null;

  const headerVisible = table.header.some(
    (cell) => tablePlainText(cell).trim().length > 0,
  );
  const wide = columnCount >= 3;
  const widths = wide ? tableColumnWidths(table, columnCount) : [];
  const flexWeights = columnCount === 1 ? [1] : [2, 3];
  const normalize = (row: readonly MarkdownInline[][]): MarkdownInline[][] =>
    Array.from({ length: columnCount }, (_, index) => row[index] ?? []);
  const cellSize = (columnIndex: number) =>
    wide
      ? { width: widths[columnIndex] ?? TABLE_WIDE_MIN_WIDTH }
      : { flex: flexWeights[columnIndex] ?? 1 };

  const renderRow = (
    row: readonly MarkdownInline[][],
    rowIndex: number,
    isHeader: boolean,
  ) => (
    <View
      key={isHeader ? 'head' : `row-${rowIndex}`}
      testID={isHeader ? 'markdown-table-head' : `markdown-table-row-${rowIndex}`}
      style={[
        styles.mdTableRow,
        isHeader && styles.mdTableHeadRow,
        !isHeader && (headerVisible || rowIndex > 0) && styles.mdTableRowDivided,
      ]}
    >
      {normalize(row).map((cell, columnIndex) => (
        <View
          key={columnIndex}
          style={[
            styles.mdTableCell,
            columnIndex > 0 && styles.mdTableCellDivided,
            cellSize(columnIndex),
          ]}
        >
          <Text
            style={[
              styles.mdTableCellText,
              isHeader && styles.mdTableHeadText,
              !isHeader &&
                columnCount === 2 &&
                columnIndex === 0 &&
                styles.mdTableRowHeadText,
            ]}
          >
            {renderInline(cell)}
          </Text>
        </View>
      ))}
    </View>
  );

  const grid = (
    <View>
      {headerVisible && renderRow(table.header, 0, true)}
      {table.rows.map((row, rowIndex) => renderRow(row, rowIndex, false))}
    </View>
  );

  return (
    <View style={styles.mdTableCard} testID="markdown-table">
      {wide ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator
          style={styles.mdTableScroll}
          testID="markdown-table-scroll"
        >
          {grid}
        </ScrollView>
      ) : (
        grid
      )}
    </View>
  );
}

function MarkdownViewImpl({
  text,
  testID = 'assistant-markdown',
  streaming = false,
  renderImage,
  onOpenLocalPath,
  onOpenLocalServiceUrl,
}: {
  text: string;
  testID?: string;
  streaming?: boolean;
  renderImage?: MarkdownImageRenderer | undefined;
  onOpenLocalPath?: ((path: string) => void) | undefined;
  onOpenLocalServiceUrl?: ((url: string) => void) | undefined;
}) {
  const { styles } = useTheme();
  const m = useMessages();
  const { openExternalUrl } = useInAppBrowser();

  const textNode = (value: string, key: number): ReactNode => {
    if (onOpenLocalPath === undefined) return value;
    const segments = splitLocalFilePaths(value);
    if (segments.every((segment) => segment.kind === 'text')) return value;
    return segments.map((segment, segmentIndex) =>
      segment.kind === 'text' ? (
        <Text key={`${key}-t${segmentIndex}`}>{segment.text}</Text>
      ) : (
        <Text
          key={`${key}-p${segmentIndex}`}
          style={styles.mdLink}
          onPress={() => onOpenLocalPath(segment.path)}
        >
          {segment.path}
        </Text>
      ),
    );
  };

  const inline = (nodes: readonly MarkdownInline[]): ReactNode[] =>
    nodes.map((node, index) => {
      switch (node.type) {
        case 'text':
          return textNode(node.text, index);
        case 'strong':
          return (
            <Text key={index} style={{ fontWeight: '600' }}>
              {inline(node.children)}
            </Text>
          );
        case 'em':
          return (
            <Text key={index} style={{ fontStyle: 'italic' }}>
              {inline(node.children)}
            </Text>
          );
        case 'strike':
          return (
            <Text key={index} style={{ textDecorationLine: 'line-through' }}>
              {inline(node.children)}
            </Text>
          );
        case 'code':
          return (
            <Text key={index} style={styles.mdCodeInline}>
              {node.text}
            </Text>
          );
        case 'link':
          if (node.local === true) {
            return onOpenLocalPath === undefined ? (
              <Text key={index}>{inline(node.children)}</Text>
            ) : (
              <Text
                key={index}
                style={styles.mdLink}
                onPress={() => onOpenLocalPath(node.href)}
              >
                {inline(node.children)}
                <Text style={{ fontSize: 11, opacity: 0.7 }}> {m.mobile.files.preview}</Text>
              </Text>
            );
          }
          if (!isSafeHref(node.href)) {
            return <Text key={index}>{inline(node.children)}</Text>;
          }
          {
            const localService =
              onOpenLocalServiceUrl !== undefined &&
              isLoopbackServiceUrl(node.href);
            return (
              <Text
                key={index}
                style={styles.mdLink}
                onPress={() =>
                  localService
                    ? onOpenLocalServiceUrl(node.href)
                    : openExternalUrl(node.href)
                }
              >
                {inline(node.children)}
                {localService && (
                  <Text style={{ fontSize: 11, opacity: 0.7 }}>
                    {' '}
                    {m.mobile.files.openOnComputerHint}
                  </Text>
                )}
              </Text>
            );
          }
        case 'image':
          return (
            <Text key={index} style={styles.mdImage}>
              [{node.alt}]
            </Text>
          );
        case 'break':
          return <Text key={index}>{'\n'}</Text>;
      }
    });

  const paragraph = (
    nodes: readonly MarkdownInline[],
    key: number,
  ): ReactNode => {
    if (renderImage === undefined) {
      return (
        <Text key={key} style={styles.mdParagraph}>
          {inline(nodes)}
        </Text>
      );
    }
    const segments = splitParagraph(nodes);
    if (!segments.some((segment) => segment.kind === 'image')) {
      return (
        <Text key={key} style={styles.mdParagraph}>
          {inline(nodes)}
        </Text>
      );
    }
    return (
      <View key={key} style={styles.mdParagraphGroup}>
        {segments.map((segment, index) => {
          if (segment.kind === 'image') {
            return (
              <Fragment key={index}>{renderImage(segment.image)}</Fragment>
            );
          }
          if (isBlankRun(segment.nodes)) return null;
          return (
            <Text key={index} style={styles.mdParagraph}>
              {inline(segment.nodes)}
            </Text>
          );
        })}
      </View>
    );
  };

  const blocks = (items: readonly MarkdownBlock[]): ReactNode[] =>
    items.map((block, index) => {
      switch (block.type) {
        case 'paragraph':
          return paragraph(block.children, index);
        case 'heading':
          return (
            <Text
              key={index}
              style={
                block.depth === 1
                  ? styles.mdHeading1
                  : block.depth === 2
                    ? styles.mdHeading2
                    : block.depth === 3
                      ? styles.mdHeading3
                      : styles.mdHeading4
              }
            >
              {inline(block.children)}
            </Text>
          );
        case 'codeBlock':
          return <LongText key={index} style={styles.mdCode} text={block.text} />;
        case 'blockquote':
          return (
            <View key={index} style={styles.mdQuote}>
              {blocks(block.children)}
            </View>
          );
        case 'list':
          return (
            <View key={index} style={styles.mdList}>
              {block.items.map((item, itemIndex) => (
                <View key={itemIndex} style={styles.mdListItem}>
                  <Text style={styles.mdListMarker}>
                    {block.ordered ? `${(block.start ?? 1) + itemIndex}.` : '•'}
                  </Text>
                  <View style={styles.mdListBody}>{blocks(item)}</View>
                </View>
              ))}
            </View>
          );
        case 'table':
          return (
            <MarkdownTableBlock key={index} table={block} renderInline={inline} />
          );
        case 'hr':
          return <View key={index} style={styles.mdRule} />;
      }
    });

  const streamRef = useRef<MarkdownStreamState | null>(null);
  const stream = useMemo(() => {
    const next = updateMarkdown(streamRef.current, text, streaming);
    streamRef.current = next;
    return next;
  }, [text, streaming]);
  if (stream.displayBlocks.length === 0 && stream.pendingText.length === 0) return null;
  return (
    <View style={styles.mdStack} testID={testID}>
      {blocks(stream.displayBlocks)}
      {stream.pendingText.length > 0 && (
        <Text style={styles.mdPending} testID="assistant-markdown-pending">
          {stream.pendingText}
        </Text>
      )}
    </View>
  );
}

export const MarkdownView = memo(MarkdownViewImpl);
