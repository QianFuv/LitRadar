/**
 * Interactive year layers for exploring related papers without changing the saved 2D layout.
 */

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import * as stylex from '@stylexjs/stylex';
import { Maximize, Minus, Plus } from '@/components/ui/animated-icons';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { getArticleDisplayTitle } from '@/lib/article-title';
import type { RelationGraph } from '@/lib/relation-graph';
import { colors } from '@/lib/theme.stylex';
import { buildYearScene, projectYears, type YearCamera } from './year-projection';

type YearProps = {
  graph: RelationGraph;
  selectedId: string | null;
  loadingIds: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onRead: (id: string) => void;
};

type Orbit = { id: number; x: number; y: number; camera: YearCamera };

const OVERVIEW: YearCamera = { yaw: -0.28, pitch: 0.42, zoom: 1 };

/** Keep the latest year above older years throughout an orbit. */
function rotate(camera: YearCamera, yaw: number, pitch: number): YearCamera {
  return {
    ...camera,
    yaw: camera.yaw + yaw,
    pitch: Math.min(1.3, Math.max(0.09, camera.pitch + pitch)),
  };
}

/** Reserve label space for the selection first, then for the closest visible papers. */
function visibleLabels(
  nodes: ReturnType<typeof projectYears>['nodes'],
  selectedId: string,
  width: number,
  height: number,
) {
  const labels = new Map<string, number>();
  const occupied: { x: number; y: number }[] = [];
  const order = nodes.toSorted(
    (first, second) =>
      Number(second.id === selectedId) - Number(first.id === selectedId) || second.z - first.z,
  );
  for (const node of order) {
    if (node.x < 0 || node.x > width || node.y < 0 || node.y > height) continue;
    const x = Math.min(width - 70, Math.max(70, node.x));
    const y = node.y + 25;
    if (
      node.id !== selectedId &&
      (occupied.some((point) => Math.abs(x - point.x) < 137 && Math.abs(y - point.y) < 24) ||
        nodes.some(
          (point) =>
            point.id !== node.id && Math.abs(x - point.x) < 74 && Math.abs(y - point.y) < 18,
        ))
    )
      continue;
    occupied.push({ x, y });
    labels.set(node.id, x - node.x);
  }
  return labels;
}

/** Render a rotatable, keyboard-accessible projection together with its current source link. */
export function RelationYears({
  graph,
  selectedId,
  loadingIds,
  onSelect,
  onToggle,
  onRead,
}: YearProps) {
  const gradientId = useId();
  const stage = useRef<HTMLElement>(null);
  const orbit = useRef<Orbit | null>(null);
  const [size, setSize] = useState({ width: 640, height: 480 });
  const [camera, setCamera] = useState(OVERVIEW);
  const scene = useMemo(() => buildYearScene(graph), [graph]);
  const selected = scene.points.find((node) => node.id === selectedId) ?? scene.points[0];
  const isExpanded = graph.expandedIds.includes(selected.id);
  const isLoading = loadingIds.has(selected.id);
  const title = getArticleDisplayTitle(selected.article);
  const projection = useMemo(
    () => projectYears(scene, camera, size.width, size.height),
    [scene, camera, size],
  );
  const labels = visibleLabels(projection.nodes, selected.id, size.width, size.height);

  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setSize({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  /** Zoom about the active paper so it never leaves the frame during magnification. */
  function zoomBy(factor: number) {
    setCamera((current) => {
      const zoom = Math.min(6, Math.max(1, current.zoom * factor));
      return { ...current, zoom, centerId: zoom === 1 ? undefined : selected.id };
    });
  }

  /** Aim the current viewpoint at a chosen node, including nodes hidden under other branches. */
  function locate(id: string) {
    setCamera((current) => ({ ...current, centerId: id, zoom: Math.max(1.5, current.zoom) }));
  }

  /** Begin a one-pointer orbit on the background, leaving all native buttons clickable. */
  function startOrbit(event: PointerEvent<HTMLElement>) {
    if (!event.isPrimary || event.button !== 0 || event.target !== event.currentTarget) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    orbit.current = { id: event.pointerId, x: event.clientX, y: event.clientY, camera };
  }

  /** Derive angles from the start of this drag to avoid cumulative movement errors. */
  function dragOrbit(event: PointerEvent<HTMLElement>) {
    const start = orbit.current;
    if (!start || start.id !== event.pointerId) return;
    setCamera(
      rotate(start.camera, (event.clientX - start.x) / 110, (event.clientY - start.y) / 170),
    );
  }

  /** Give keyboard users equivalent view manipulation without trapping Tab. */
  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    switch (event.key) {
      case 'ArrowLeft':
        setCamera(rotate(camera, -0.2, 0));
        break;
      case 'ArrowRight':
        setCamera(rotate(camera, 0.2, 0));
        break;
      case 'ArrowUp':
        setCamera(rotate(camera, 0, 0.12));
        break;
      case 'ArrowDown':
        setCamera(rotate(camera, 0, -0.12));
        break;
      case '+':
      case '=':
        zoomBy(1.25);
        break;
      case '-':
        zoomBy(0.8);
        break;
      case 'Home':
        setCamera(OVERVIEW);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  const labelStride =
    projection.layers.length < 2
      ? 1
      : Math.max(1, Math.ceil(21 / (projection.layers[1].y - projection.layers[0].y)));

  return (
    <div {...stylex.props(styles.surface)}>
      <div {...stylex.props(styles.controls)}>
        <span {...stylex.props(styles.hint)}>拖动或方向键旋转</span>
        <Button
          variant="ghost"
          size="icon"
          aria-label="缩小"
          disabled={camera.zoom <= 1}
          onClick={() => zoomBy(0.8)}
        >
          <Minus aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="放大"
          disabled={camera.zoom >= 6}
          onClick={() => zoomBy(1.25)}
        >
          <Plus aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="适应窗口"
          title="适应窗口"
          onClick={() => setCamera(OVERVIEW)}
        >
          <Maximize aria-hidden="true" />
        </Button>
        <Button variant="ghost" size="sm" onClick={() => locate(selected.id)}>
          定位所选
        </Button>
      </div>
      <section ref={stage} aria-label="按发表年份分层的三维关系图" {...stylex.props(styles.stage)}>
        <button
          type="button"
          aria-label="旋转视角，左右键旋转，上下键倾斜，加减键缩放，Home 键复位"
          onClick={(event) => {
            if (event.detail === 0) setCamera(rotate(camera, Math.PI / 6, 0));
          }}
          onPointerDown={startOrbit}
          onPointerMove={dragOrbit}
          onLostPointerCapture={() => {
            orbit.current = null;
          }}
          onKeyDown={navigate}
          {...stylex.props(styles.orbit)}
        />
        <svg width="100%" height="100%" aria-hidden="true" {...stylex.props(styles.lines)}>
          {projection.layers.map((layer, index) => {
            const isActive = layer.year === selected.year;
            return (
              <g key={layer.year ?? 'unknown'} {...stylex.props(isActive && styles.active)}>
                <polygon
                  points={`${layer.front} ${layer.rear}`}
                  fill="currentColor"
                  fillOpacity={isActive ? 0.045 : 0.012}
                />
                <g
                  fill="none"
                  stroke="currentColor"
                  strokeDasharray={layer.year === null ? '3 4' : undefined}
                >
                  <polyline points={layer.rear} strokeOpacity={isActive ? 0.22 : 0.13} />
                  <polyline
                    points={layer.front}
                    strokeOpacity={isActive ? 0.78 : 0.46}
                    strokeWidth={1.5}
                  />
                </g>
                {index % labelStride === 0 || isActive ? (
                  <text
                    x={8}
                    y={layer.y + 4}
                    fill="currentColor"
                    fontSize={12}
                    fontWeight={isActive ? 700 : 400}
                  >
                    {layer.year ?? '未知'}
                  </text>
                ) : null}
              </g>
            );
          })}
          {projection.edges.map(({ source, target, isCross }, index) => {
            const isActive = source.id === selected.id || target.id === selected.id;
            const proximity = (source.proximity + target.proximity) / 2;
            const id = `${gradientId}-${index}`;
            return (
              <g key={`${source.id}/${target.id}`} {...stylex.props(isActive && styles.active)}>
                <linearGradient
                  id={id}
                  gradientUnits="userSpaceOnUse"
                  x1={source.x}
                  y1={source.y}
                  x2={target.x}
                  y2={target.y}
                >
                  <stop
                    offset="0"
                    stopColor="currentColor"
                    stopOpacity={0.24 + 0.76 * source.proximity}
                  />
                  <stop
                    offset="1"
                    stopColor="currentColor"
                    stopOpacity={0.24 + 0.76 * target.proximity}
                  />
                </linearGradient>
                <line
                  x1={source.x}
                  x2={target.x}
                  y1={source.y}
                  y2={target.y}
                  stroke={`url(#${id})`}
                  strokeWidth={(isActive ? 1.65 : 1) * (0.55 + proximity)}
                  strokeOpacity={isActive ? 1 : 0.58}
                  strokeDasharray={isCross ? '4 4' : undefined}
                />
              </g>
            );
          })}
        </svg>
        {projection.nodes.map((node) => {
          const isSelected = selected.id === node.id;
          const isRoot = node.id === graph.rootId;
          const label = getArticleDisplayTitle(node.article);
          const offset = labels.get(node.id);
          return (
            <button
              type="button"
              key={node.id}
              data-relation-year-node={node.id}
              aria-label={`${isRoot ? '中心文章' : '相关文章'}：${label} · ${node.year ?? '年份未知'}`}
              title={label}
              aria-pressed={isSelected}
              onClick={() => onSelect(node.id)}
              onFocus={(event) => {
                if (
                  event.currentTarget.matches(':focus-visible') &&
                  (node.x < 18 ||
                    node.x > size.width - 18 ||
                    node.y < 18 ||
                    node.y > size.height - 18)
                )
                  locate(node.id);
              }}
              {...stylex.props(
                styles.node,
                styles.position(node.x, node.y, isSelected ? 100 : Math.round(30 + node.z * 15)),
                isSelected && styles.active,
              )}
            >
              <span
                {...stylex.props(
                  styles.dot,
                  styles.depth(
                    (isRoot ? 1.35 : 1) * (5 + 12 * node.proximity),
                    isSelected ? 1 : node.proximity,
                  ),
                  isSelected && styles.selected,
                  isRoot && styles.root,
                )}
              />
              {offset !== undefined && (
                <span
                  {...stylex.props(
                    styles.label,
                    styles.shift(offset, isSelected ? 1 : node.proximity),
                    isSelected && styles.selectedLabel,
                  )}
                >
                  {label}
                </span>
              )}
            </button>
          );
        })}
      </section>
      <div {...stylex.props(styles.footer)}>
        <div {...stylex.props(styles.actions)}>
          <Select
            value={selected.id}
            onValueChange={(id) => {
              onSelect(id);
              locate(id);
            }}
          >
            <SelectTrigger aria-label="按标题定位文献" xstyle={styles.picker}>
              <span {...stylex.props(styles.text)}>
                {selected.year ?? '未知'} · {title}
              </span>
            </SelectTrigger>
            <SelectContent xstyle={styles.choices}>
              {scene.points.map((node) => (
                <SelectItem key={node.id} value={node.id}>
                  {node.year ?? '未知'} · {getArticleDisplayTitle(node.article)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            size="sm"
            variant="outline"
            aria-expanded={isExpanded}
            aria-label={`${isExpanded ? '收起' : '展开'}相关文章：${title}`}
            disabled={isLoading}
            onClick={() => {
              setCamera(OVERVIEW);
              onToggle(selected.id);
            }}
          >
            {isLoading ? '加载中' : isExpanded ? '收起' : '展开'}
          </Button>
          <Button size="sm" xstyle={styles.read} onClick={() => onRead(selected.id)}>
            查看详情
          </Button>
        </div>
        <div {...stylex.props(styles.caption)}>
          <span>菱形为中心文章 · 按发表年份分层</span>
          {selected.parentId && (
            <span {...stylex.props(styles.text)}>
              上级 · {getArticleDisplayTitle(graph.nodes[selected.parentId].article)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

const styles = stylex.create({
  surface: {
    display: 'flex',
    flex: '1',
    minHeight: '0px',
    minWidth: '0px',
    flexDirection: 'column',
    overflowY: 'auto',
  },
  controls: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingInline: '0.5rem',
    paddingTop: '0.25rem',
  },
  hint: {
    fontSize: '0.75rem',
    color: colors.mutedForeground,
    marginRight: 'auto',
    display: { default: 'none', '@media (min-width: 24rem)': 'inline' },
  },
  stage: {
    flex: '1',
    minHeight: '12rem',
    position: 'relative',
    overflow: 'clip',
    isolation: 'isolate',
  },
  orbit: {
    position: 'absolute',
    inset: '0px',
    width: '100%',
    height: '100%',
    touchAction: 'none',
    userSelect: 'none',
    cursor: { default: 'grab', ':active': 'grabbing' },
    outlineStyle: 'none',
    boxShadow: { default: null, ':focus-visible': `inset 0 0 0 2px ${colors.ring}` },
  },
  lines: {
    pointerEvents: 'none',
    position: 'absolute',
    inset: '0px',
    color: colors.mutedForeground,
  },
  active: { color: colors.primaryText },
  node: {
    position: 'absolute',
    width: '2.5rem',
    height: '2.5rem',
    transform: 'translate(-50%, -50%)',
    display: 'grid',
    placeItems: 'center',
    cursor: 'pointer',
    borderRadius: '50%',
    outlineStyle: 'none',
    color: { default: colors.foreground, ':hover': colors.primaryText },
    boxShadow: { default: null, ':focus-visible': `inset 0 0 0 2px ${colors.ring}` },
  },
  position: (x: number, y: number, depth: number) => ({
    left: `${x}px`,
    top: `${y}px`,
    zIndex: depth,
  }),
  dot: {
    display: 'block',
    borderRadius: '50%',
    boxShadow: `0 0 0 2px ${colors.canvas}`,
  },
  depth: (size: number, proximity: number) => ({
    width: `${size}px`,
    height: `${size}px`,
    backgroundColor: `color-mix(in srgb, currentColor ${35 + 65 * proximity}%, ${colors.canvas})`,
  }),
  root: { borderRadius: '3px', transform: 'rotate(45deg)' },
  selected: { boxShadow: `0 0 0 3px ${colors.canvas}, 0 0 0 5px currentcolor` },
  label: {
    position: 'absolute',
    top: '2.25rem',
    fontSize: '11.5px',
    maxWidth: '8rem',
    width: 'max-content',
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    textOverflow: 'ellipsis',
    backgroundColor: `color-mix(in oklab, ${colors.canvas} 90%, transparent)`,
    borderRadius: '3px',
    paddingInline: '3px',
    pointerEvents: 'none',
  },
  shift: (x: number, proximity: number) => ({
    transform: `translateX(${x}px)`,
    color: `color-mix(in srgb, currentColor ${74 + 26 * proximity}%, ${colors.canvas})`,
  }),
  selectedLabel: { fontWeight: 700 },
  footer: {
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderColor: colors.border,
    paddingBlock: '0.75rem',
    paddingInline: '0.75rem',
  },
  actions: { display: 'flex', alignItems: 'center', gap: '0.375rem' },
  read: { display: { default: 'inline-flex', '@media (min-width: 80rem)': 'none' } },
  picker: { flex: '1', minWidth: '0px', width: '0px' },
  choices: { maxWidth: 'calc(100vw - 2rem)', overflowWrap: 'anywhere' },
  text: {
    display: 'block',
    minWidth: '0px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  caption: {
    display: 'flex',
    flexWrap: 'wrap',
    columnGap: '0.75rem',
    fontSize: '11.5px',
    color: colors.mutedForeground,
    marginTop: '0.5rem',
  },
});
