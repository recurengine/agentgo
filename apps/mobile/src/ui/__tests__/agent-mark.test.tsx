import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { render } from '@testing-library/react-native';
import { AgentMark } from '../kit';
import { ThemeContext, createTheme } from '../theme';
import { darkColors, lightColors } from '../themes/default';

type RenderResult = Awaited<ReturnType<typeof render>>;

function markStyle(view: RenderResult): ViewStyle {
  const json = view.toJSON();
  const node = Array.isArray(json) ? json[0] : json;
  if (node === null || typeof node !== 'object') throw new Error('missing agent mark root');
  const style = (node as { props: { style?: StyleProp<ViewStyle> } }).props.style;
  return StyleSheet.flatten(style) ?? {};
}

function glyphFills(view: RenderResult, glyphId: string): string[] {
  const glyph = view.getByTestId(`brand-glyph-${glyphId}`);
  const rawChildren = glyph.props.children as unknown;
  const children = Array.isArray(rawChildren) ? rawChildren : [rawChildren];
  return children.map(
    (child) => (child as { props?: { fill?: string } }).props?.fill ?? '',
  );
}

describe('[mobile-workspace/session-list-agent-mark] 移动端 Agent 品牌标记', () => {
  it.each([
    ['claude', '#D97757', '#BF694D', 'claudecode'],
    ['codex', '#7C5CFF', '#6D51E0', 'codex'],
    ['deepseek', '#4D6BFE', '#445EE0', 'deepseek'],
    ['gemini', '#3186FF', '#2B76E0', 'geminicli'],
    ['kimi', '#1783FF', '#1473E0', 'kimi'],
    ['qwen', '#615CED', '#5551D1', 'qwen'],
    ['opencode', '#0F9D8A', '#0D8A79', 'opencode'],
  ])('%s 使用品牌实底与白色字形', async (agentId, background, border, glyphId) => {
    const view = await render(<AgentMark agentId={agentId} />);
    const style = markStyle(view);
    expect(style).toMatchObject({
      width: 28,
      height: 28,
      borderRadius: 8,
      backgroundColor: background,
      borderColor: border,
    });
    expect(glyphFills(view, glyphId)).toEqual(
      expect.arrayContaining(['#ffffff']),
    );
    expect(glyphFills(view, glyphId).every((fill) => fill === '#ffffff')).toBe(true);
  });

  it('保持原图标尺寸、字形占比与深色主题下的品牌实底', async () => {
    const view = await render(
      <ThemeContext.Provider value={createTheme('dark', 'dark')}>
        <AgentMark agentId="claude" size="sm" />
      </ThemeContext.Provider>,
    );
    const style = markStyle(view);
    expect(style).toMatchObject({
      width: 18,
      height: 18,
      borderRadius: 5,
      backgroundColor: '#D97757',
      borderColor: '#BF694D',
    });
    expect(view.getByTestId('brand-glyph-claudecode').props.width).toBe(11);
  });
});

describe('[mobile-workspace/session-list-agent-mark-fallback] 未知 Agent 中性回退', () => {
  it('保留中性字母回退，不套用品牌实底', async () => {
    const view = await render(<AgentMark agentId="fake-agent" />);
    const style = markStyle(view);
    expect(style).toMatchObject({
      width: 28,
      height: 28,
      borderRadius: 8,
      backgroundColor: `${lightColors.text2}22`,
      borderColor: `${lightColors.text2}3D`,
    });
    const label = view.getByText('FA');
    expect(StyleSheet.flatten(label.props.style).color).toBe(lightColors.text2);
    expect(view.queryByTestId(/^brand-glyph-/)).toBeNull();
  });

  it('深色主题沿用中性色令牌', async () => {
    const view = await render(
      <ThemeContext.Provider value={createTheme('dark', 'dark')}>
        <AgentMark agentId="fake-agent" />
      </ThemeContext.Provider>,
    );
    const style = markStyle(view);
    expect(style).toMatchObject({
      backgroundColor: `${darkColors.text2}22`,
      borderColor: `${darkColors.text2}3D`,
    });
    expect(StyleSheet.flatten(view.getByText('FA').props.style).color).toBe(
      darkColors.text2,
    );
  });
});
