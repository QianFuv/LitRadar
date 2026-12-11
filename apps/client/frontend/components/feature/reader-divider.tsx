/** Adjustable split for the docked search workspace. */
import { Separator } from '@base-ui/react/separator';
import * as stylex from '@stylexjs/stylex';
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

import {
  readLocalStorageValue,
  removeLocalStorageValue,
  writeLocalStorageValue,
} from '@/lib/browser-storage';
import { colors } from '@/lib/theme.stylex';

const STORAGE_KEY = 'litradar:v1:search_list_ratio';
const DEFAULT_RATIO = 3 / 5;
const MIN_WORKSPACE_REM = 80 - 4;

/** Discard invalid preferences and let the original flex rules own the default. */
function readRatio(): number | null {
  const ratio = Number(readLocalStorageValue(STORAGE_KEY));
  return ratio > 0 && ratio < 1 ? ratio : null;
}

/**
 * Place between the search list and the reading desk. Keep both panes at least
 * as wide as the original docked layout at the breakpoint, even after a resize.
 */
export function ReaderDivider() {
  const divider = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; offset: number } | null>(null);
  const [ratio, setRatio] = useState(readRatio);
  const [preview, setPreview] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const [minimum, setMinimum] = useState(0);

  useLayoutEffect(() => {
    const workspace = divider.current?.parentElement;
    if (!workspace) return;
    /** Measure inside the navigation rail, preserving the original rem breakpoint. */
    const measure = () => {
      setWidth(workspace.clientWidth);
      setMinimum(
        MIN_WORKSPACE_REM * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);

  const canResize = width > minimum;
  const min = minimum * DEFAULT_RATIO;
  const max = width - minimum * (1 - DEFAULT_RATIO);
  /** Constrain every input method to the same interval in CSS pixels. */
  function clamp(value: number) {
    return Math.max(min, Math.min(max, value));
  }
  const value = clamp(preview ?? width * (ratio ?? DEFAULT_RATIO));
  const hasOverride = canResize && (preview !== null || ratio !== null);

  useLayoutEffect(() => {
    const list = divider.current?.previousElementSibling;
    if (!(list instanceof HTMLElement) || !hasOverride) return;
    list.style.setProperty('flex', `0 0 ${value}px`);
    return () => {
      list.style.removeProperty('flex');
    };
  }, [hasOverride, value]);

  /** Remember the chosen proportion only after committing an adjustment. */
  function commit(next: number | null) {
    const preference = next === null ? null : clamp(next) / width;
    setRatio(preference);
    if (preference === null) removeLocalStorageValue(STORAGE_KEY);
    else writeLocalStorageValue(STORAGE_KEY, String(preference));
  }

  /** Offer exact limits, incremental movement, and a keyboard reset. */
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const positions = new Map<string, number | null>([
      ['ArrowLeft', value - 16],
      ['ArrowRight', value + 16],
      ['Home', min],
      ['End', max],
      ['Enter', null],
    ]);
    const next = positions.get(event.key);
    if (next === undefined || drag.current) return;
    event.preventDefault();
    commit(next);
  }

  return (
    <Separator
      ref={divider}
      hidden={!canResize}
      orientation="vertical"
      aria-label="调整检索结果宽度"
      aria-controls="results-scroll-container"
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      aria-valuenow={Math.round(value)}
      aria-valuetext={`检索结果宽度 ${Math.round(value)} 像素`}
      title="拖动或按左右键调整宽度，双击或按 Enter 恢复默认"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onDoubleClick={() => commit(null)}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, offset: event.clientX - value };
      }}
      onPointerMove={(event) => {
        if (drag.current?.pointerId === event.pointerId) {
          setPreview(event.clientX - drag.current.offset);
        }
      }}
      onPointerUp={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        if (preview !== null) commit(event.clientX - drag.current.offset);
        drag.current = null;
        setPreview(null);
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        drag.current = null;
        setPreview(null);
      }}
      {...stylex.props(styles.divider)}
    />
  );
}

const styles = stylex.create({
  divider: {
    position: 'relative',
    zIndex: 21,
    flexShrink: 0,
    width: { default: '10px', '@media (pointer: coarse)': '20px' },
    marginRight: { default: '-10px', '@media (pointer: coarse)': '-20px' },
    userSelect: 'none',
    touchAction: 'none',
    cursor: 'col-resize',
    outlineStyle: 'none',
    boxShadow: {
      default: null,
      ':hover': `inset 2px 0 ${colors.primary}`,
      ':active': `inset 3px 0 ${colors.primary}`,
      ':focus-visible': `inset 3px 0 ${colors.ring}`,
    },
  },
});
