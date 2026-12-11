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
