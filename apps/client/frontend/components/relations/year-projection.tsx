/**
 * Perspective projection of a relation graph, with each publication year on a separate plane.
 */

import type { Article } from '@/lib/api';
import { listRelationNodes, type RelationGraph, type RelationPoint } from '@/lib/relation-graph';

type SpatialPoint = RelationPoint & { z: number };

/** View-local camera state. Saved graph positions always remain in the original 2D space. */
export type YearCamera = {
  yaw: number;
  pitch: number;
  zoom: number;
  centerId?: string;
};

const WORDS = new Intl.Segmenter('zh', { granularity: 'word' });
const COMMON_WORDS = new Set(['for', 'from', 'and', 'the', 'with', '基于', '研究', '分析']);

/** Find actual title words in common without inferring why the backend ranked a result. */
export function sharedTitleWords(first: Article, second: Article) {
  const words = new Map<string, string>();
  for (const { segment, isWordLike } of WORDS.segment(first.title ?? '')) {
    const key = segment.toLowerCase();
    if (isWordLike && segment.length >= 2 && /\p{L}/u.test(key) && !COMMON_WORDS.has(key)) {
      words.set(key, segment);
    }
  }
  const matches = new Set<string>();
  for (const { segment, isWordLike } of WORDS.segment(second.title ?? '')) {
    const match = words.get(segment.toLowerCase());
    if (isWordLike && match) matches.add(match);
    if (matches.size === 4) break;
  }
  return [...matches];
}

/** Accept publication dates at their recorded precision, including year-only records. */
function publicationYear(article: Article): number | null {
  const year = article.publication_year ?? Number(article.date?.match(/^\d{4}(?=-|$)/u)?.[0]);
  return Number.isInteger(year) && year > 0 && year < 10000 ? year : null;
}

/** Normalize the original layout horizontally and stack occupied years from newest to oldest. */
export function buildYearScene(graph: RelationGraph) {
  const nodes = listRelationNodes(graph).map((node) => ({
    ...node,
    year: publicationYear(node.article),
  }));
  const years = [...new Set(nodes.map((node) => node.year))].sort(
    (first, second) => (second ?? 0) - (first ?? 0),
  );
  const layers = years.map((year, index) => ({
    year,
    y: years.length === 1 ? 0 : (index / (years.length - 1) - 0.5) * 1.55,
  }));
  const levels = new Map(layers.map(({ year, y }) => [year, y]));
  const root = graph.positions[graph.rootId];
  const radius = Math.max(
    1,
    ...nodes.map(({ id }) => {
      const point = graph.positions[id];
      return Math.hypot(point.x - root.x, point.y - root.y);
    }),
  );
  const points = nodes.map((node) => {
    const point = graph.positions[node.id];
    return {
      ...node,
      x: (point.x - root.x) / radius,
      z: (point.y - root.y) / radius,
      y: levels.get(node.year)!,
    };
  });
  const edges = [
    ...nodes.flatMap(({ id, parentId }) =>
      parentId ? [{ from: parentId, to: id, isCross: false }] : [],
    ),
    ...graph.crossLinks.map(([from, to]) => ({ from, to, isCross: true })),
  ];
  return { points, layers, edges };
}

/** Project the graph and split each circular year outline into camera-facing and rear arcs. */
export function projectYears(
  scene: ReturnType<typeof buildYearScene>,
  camera: YearCamera,
  width: number,
  height: number,
) {
  const { yaw, pitch, zoom, centerId } = camera;
  const horizontal = Math.cos(yaw);
  const vertical = Math.sin(yaw);
  const tilt = Math.sin(pitch);
  const elevation = Math.cos(pitch);

  /** Apply pitch and perspective to a point already rotated around the time axis. */
  function project({ x, y, z }: SpatialPoint) {
    const distance = z * elevation - y * tilt;
    const perspective = 5 / (5 - distance);
    return {
      x: x * perspective,
      y: (y * elevation + z * tilt) * perspective,
      z: distance,
    };
  }

  /** Rotate the camera target and each paper together, leaving the circular guides stationary. */
  function projectNode({ x, y, z }: SpatialPoint) {
    return project({
      x: x * horizontal - z * vertical,
      y,
      z: x * vertical + z * horizontal,
    });
  }

  const rings = scene.layers.map(({ year, y }) => {
    const outline = Array.from({ length: 40 }, (_, index) => {
      const angle = (index * Math.PI) / 20;
      return project({ x: Math.cos(angle), y, z: Math.sin(angle) });
    });
    return { year, outline, middle: project({ x: 0, y, z: 0 }) };
  });
  const corners = rings.flatMap((ring) => ring.outline);
  const radiusX = Math.max(...corners.map((point) => Math.abs(point.x)));
  const radiusY = Math.max(...corners.map((point) => Math.abs(point.y)));
  const scale =
    zoom * Math.min(Math.max(1, width / 2 - 46) / radiusX, Math.max(1, height / 2 - 34) / radiusY);
  const center = scene.points.find((node) => node.id === centerId);
  const origin = center ? projectNode(center) : { x: 0, y: 0 };

  /** Map the selected camera target to the middle of the available reading surface. */
  function screen(point: SpatialPoint) {
    return {
      x: width / 2 + (point.x - origin.x) * scale,
      y: height / 2 + (point.y - origin.y) * scale,
      z: point.z,
    };
  }

  const nodes = scene.points.map((point) => {
    const position = screen(projectNode(point));
    const proximity = Math.max(0, Math.min(1, (position.z + 1) / 2));
    return { ...point, ...position, proximity };
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges = scene.edges.map(({ from, to, isCross }) => ({
    source: byId.get(from)!,
    target: byId.get(to)!,
    isCross,
  }));
  const layers = rings.map(({ year, outline, middle }) => {
    const coordinates = outline.map((point) => {
      const { x, y } = screen(point);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const halfway = coordinates.length / 2;
    return {
      year,
      y: screen(middle).y,
      front: coordinates.slice(0, halfway + 1).join(' '),
      rear: [...coordinates.slice(halfway), coordinates[0]].join(' '),
    };
  });
  return { nodes, layers, edges };
}
