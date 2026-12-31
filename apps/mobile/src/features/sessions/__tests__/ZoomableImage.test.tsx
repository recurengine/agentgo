import { fireEvent, render } from '@testing-library/react-native';
import { ZoomableImage } from '../ZoomableImage.js';

function image(uri: string): React.ReactElement {
  return (
    <ZoomableImage uri={uri} path="img/photo.png" testID="zoom-image" onError={() => {}} />
  );
}

describe('ZoomableImage', () => {
  it('双击在 2x 与原始大小间切换', async () => {
    const view = await render(image('file:///cache/photo.png'));
    const surface = view.getByTestId('zoom-image-gesture');
    expect(surface.props.accessibilityValue.now).toBe(1);

    await fireEvent.press(surface);
    await fireEvent.press(surface);
    expect(view.getByTestId('zoom-image-gesture').props.accessibilityValue.now).toBe(2);

    await fireEvent.press(surface);
    await fireEvent.press(surface);
    expect(view.getByTestId('zoom-image-gesture').props.accessibilityValue.now).toBe(1);
  });

  it('切换图片后重置缩放', async () => {
    const view = await render(image('file:///cache/a.png'));
    const surface = view.getByTestId('zoom-image-gesture');
    await fireEvent.press(surface);
    await fireEvent.press(surface);
    expect(view.getByTestId('zoom-image-gesture').props.accessibilityValue.now).toBe(2);

    await view.rerender(image('file:///cache/b.png'));
    expect(view.getByTestId('zoom-image-gesture').props.accessibilityValue.now).toBe(1);
  });
});
