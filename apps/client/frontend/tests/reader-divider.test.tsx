/** Docked search width constraints, preference lifetime, and input parity. */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';

import { ReaderDivider } from '@/components/feature/reader-divider';

/** Leave jsdom's missing layout as the only mocked part of the workspace. */
function renderWorkspace(width: number) {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(width);
  return render(
    <div>
      <section aria-label="检索结果" id="results-scroll-container" />
      <ReaderDivider />
      <section aria-label="阅读台" />
    </div>,
  );
}

/** A saved choice must never shrink either pane below its docked width. */
function restoresConstrainedPreference() {
  const workspace = renderWorkspace(1600);
  const list = screen.getByRole('region', { name: '检索结果' });
  const divider = screen.getByRole('separator', { name: '调整检索结果宽度' });
  expect(list.style.flex).toBe('');
  expect(divider).toHaveAttribute('aria-valuenow', '960');
  fireEvent.keyDown(divider, { key: 'ArrowRight' });
  expect(list.style.flexBasis).toBe('976px');
  fireEvent.keyDown(divider, { key: 'Home' });
  expect(divider).toHaveAttribute('aria-valuenow', '730');
  fireEvent.keyDown(divider, { key: 'End' });
  expect(divider).toHaveAttribute('aria-valuenow', '1114');
  workspace.unmount();

  const narrow = renderWorkspace(1216);
  expect(screen.queryByRole('separator')).toBeNull();
  expect(screen.getByRole('region', { name: '检索结果' }).style.flex).toBe('');
  narrow.unmount();

  const medium = renderWorkspace(1400);
  const constrained = screen.getByRole('separator');
  expect(constrained).toHaveAttribute('aria-valuenow', '914');
  fireEvent.keyDown(constrained, { key: 'Enter' });
  expect(screen.getByRole('region', { name: '检索结果' }).style.flex).toBe('');
  medium.unmount();
  renderWorkspace(1600);
  expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', '960');
}

/** A cancelled drag rolls back and a completed touch drag survives a remount. */
function dragsWithCapture() {
  const workspace = renderWorkspace(1600);
  const divider = screen.getByRole('separator');
  const capture = vi.fn();
  Object.defineProperty(divider, 'setPointerCapture', { value: capture });
  const pointer = { pointerId: 3, pointerType: 'touch', button: 0 };
  fireEvent.pointerDown(divider, { ...pointer, clientX: 1030 });
  expect(capture).toHaveBeenCalledWith(3);
  fireEvent.pointerMove(divider, { ...pointer, clientX: 10 });
  expect(divider).toHaveAttribute('aria-valuenow', '730');
  fireEvent.lostPointerCapture(divider, pointer);
  expect(divider).toHaveAttribute('aria-valuenow', '960');

  fireEvent.pointerDown(divider, { ...pointer, clientX: 1030 });
  fireEvent.pointerMove(divider, { ...pointer, clientX: 870 });
  fireEvent.pointerUp(divider, { ...pointer, clientX: 870 });
  workspace.unmount();
  renderWorkspace(1800);
  const restored = screen.getByRole('separator');
  expect(restored).toHaveAttribute('aria-valuenow', '900');
  fireEvent.doubleClick(restored);
  expect(restored).toHaveAttribute('aria-valuenow', '1080');
}

describe('ReaderDivider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  test('protects the original minimum widths and resets with Enter', restoresConstrainedPreference);
  test('persists only completed drags and resets on double click', dragsWithCapture);
});
