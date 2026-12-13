/**
 * Verify temporal layers, camera navigation and the semantic boundary of related articles.
 */

import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test, vi } from 'vite-plus/test';
import { RelationYears } from '@/components/relations/relation-years';
import {
  buildYearScene,
  projectYears,
  sharedTitleWords,
} from '@/components/relations/year-projection';
import { createRelationGraph, expandRelationNode, RELATION_NODE_LIMIT } from '@/lib/relation-graph';

/** Model a saved graph with dates of varying precision and one missing date. */
function exampleGraph() {
  const root = createRelationGraph({
    article_id: 'root',
    title: 'Graph analysis for writers',
    publication_year: 2025,
  });
  return expandRelationNode(root, 'root', [
    { article_id: 'a', title: 'Writers and graph learning', date: '2024-07-01' },
    { article_id: 'b', title: 'Another example', date: '2024' },
    { article_id: 'c', title: 'Unknown date' },
  ]);
}

test('stacks equal years together, separates missing dates and preserves saved coordinates', () => {
  const graph = exampleGraph();
  const saved = JSON.stringify(graph);
  const scene = buildYearScene(graph);
  expect(scene.layers.map(({ year }) => year)).toEqual([2025, 2024, null]);
  expect(scene.points.map(({ y }) => y)).toEqual([
    scene.layers[0].y,
    scene.layers[1].y,
    scene.layers[1].y,
    scene.layers[2].y,
  ]);
  const view = { yaw: 0, pitch: 0.45, zoom: 1 };
  const first = projectYears(scene, view, 360, 600);
  const rotated = projectYears(scene, { ...view, yaw: Math.PI / 2 }, 360, 600);
  expect(rotated.nodes[1].z).not.toBeCloseTo(first.nodes[1].z);
  expect(rotated.nodes[1].x).not.toBeCloseTo(first.nodes[1].x);
  const centered = projectYears(scene, { ...view, zoom: 3, centerId: 'c' }, 360, 600);
  expect(centered.nodes[3]).toMatchObject({ x: 180, y: 300 });
  expect(JSON.stringify(graph)).toBe(saved);
});

test('reverses depth cues for peers while keeping the year rings fixed during a half turn', () => {
  const graph = exampleGraph();
  graph.positions.a = { x: 0, y: 1 };
  graph.positions.b = { x: 0, y: -1 };
  graph.positions.c = { x: 1, y: 0 };
  const scene = buildYearScene(graph);
  const camera = { yaw: 0, pitch: 0.42, zoom: 1 };
  const front = projectYears(scene, camera, 640, 480);
  const back = projectYears(scene, { ...camera, yaw: Math.PI }, 640, 480);
  expect(front.nodes[1].proximity).toBeGreaterThan(front.nodes[2].proximity);
  expect(back.nodes[1].proximity).toBeCloseTo(front.nodes[2].proximity);
  expect(back.nodes[2].proximity).toBeCloseTo(front.nodes[1].proximity);
  expect(back.layers).toEqual(front.layers);
});

test('keeps every branch and cross link available in a full narrow scene', () => {
  const graph = expandRelationNode(exampleGraph(), 'a', [
    { article_id: 'b' },
    ...Array.from({ length: RELATION_NODE_LIMIT }, (_, index) => ({
      article_id: String(index),
      date: String(2026 - index),
    })),
  ]);
  const scene = buildYearScene(graph);
  const projection = projectYears(scene, { yaw: -0.6, pitch: 0.5, zoom: 1 }, 320, 250);
  expect(projection.nodes).toHaveLength(RELATION_NODE_LIMIT);
  expect(projection.edges.filter((edge) => edge.isCross)).toHaveLength(1);
  expect(projection.nodes.every(({ x, y }) => x >= 0 && x < 320 && y >= 0 && y < 250)).toBe(true);
});

test('shows only common words actually present in both titles', () => {
  const graph = exampleGraph();
  expect(sharedTitleWords(graph.nodes.root.article, graph.nodes.a.article)).toEqual([
    'writers',
    'Graph',
  ]);
  expect(
    sharedTitleWords(
      { article_id: '1', title: '平台治理机制' },
      { article_id: '2', title: '平台治理研究' },
    ),
  ).toContain('平台');
  expect(sharedTitleWords(graph.nodes.root.article, graph.nodes.c.article)).toEqual([]);
});

test('gives the nearer of two overlapping papers the title and stronger link', () => {
  const graph = exampleGraph();
  graph.positions.a = { x: 0.65, y: 0.18 };
  graph.positions.b = { x: 0.65, y: 0.22 };
  graph.positions.c = { x: 1, y: 0 };
  render(
    <RelationYears
      graph={graph}
      selectedId="root"
      loadingIds={new Set()}
      onRead={vi.fn()}
      onToggle={vi.fn()}
      onSelect={vi.fn()}
    />,
  );
  const stage = screen.getByRole('region', { name: '按发表年份分层的三维关系图' });
  const first = within(stage).getByRole('button', { name: /Writers and graph learning/ });
  const second = within(stage).getByRole('button', { name: /Another example/ });
  const stops = stage.querySelectorAll('stop[offset="1"]');
  expect(first.textContent).toBe('');
  expect(second).toHaveTextContent('Another example');
  expect(Number(stops[1].getAttribute('stop-opacity'))).toBeGreaterThan(
    Number(stops[0].getAttribute('stop-opacity')),
  );
  const orbit = within(stage).getByRole('button', { name: /旋转视角/ });
  for (let step = 0; step < 6; step += 1) fireEvent.click(orbit);
  expect(first).toHaveTextContent('Writers and graph learning');
  expect(second.textContent).toBe('');
  expect(Number(stops[0].getAttribute('stop-opacity'))).toBeGreaterThan(
    Number(stops[1].getAttribute('stop-opacity')),
  );
});

test('keyboard orbit, zoom, fit and selected actions work without a pointer', () => {
  const graph = exampleGraph();
  const onRead = vi.fn();
  const onToggle = vi.fn();
  const onSelect = vi.fn();
  render(
    <RelationYears
      graph={graph}
      selectedId="a"
      loadingIds={new Set()}
      onRead={onRead}
      onToggle={onToggle}
      onSelect={onSelect}
    />,
  );
  const stage = screen.getByRole('region', { name: '按发表年份分层的三维关系图' });
  expect(within(stage).getAllByRole('button', { name: /文章：/ })).toHaveLength(4);
  const edge = stage.querySelector('line')!;
  const initialX = edge.getAttribute('x2');
  fireEvent.keyDown(within(stage).getByRole('button', { name: /旋转视角/ }), { key: 'ArrowRight' });
  expect(edge.getAttribute('x2')).not.toBe(initialX);
  fireEvent.click(screen.getByRole('button', { name: '放大' }));
  expect(edge.getAttribute('x2')).toBe('320');
  fireEvent.click(screen.getByRole('button', { name: '适应窗口' }));
  expect(edge.getAttribute('x2')).toBe(initialX);
  fireEvent.click(within(stage).getByRole('button', { name: /Unknown date/ }));
  expect(onSelect).toHaveBeenCalledWith('c');
  fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
  expect(onRead).toHaveBeenCalledWith('a');
  fireEvent.click(screen.getByRole('button', { name: /展开相关文章/ }));
  expect(onToggle).toHaveBeenCalledWith('a');
  expect(screen.getByText(/上级 ·/)).toHaveTextContent('Graph analysis for writers');
});
