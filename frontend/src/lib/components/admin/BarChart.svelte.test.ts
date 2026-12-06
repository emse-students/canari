// @vitest-environment happy-dom
/**
 * THE OBSERVATORY BAR CHART: bars scale to the tallest on a zero baseline, a measured zero is a bar
 * of no height, and an unmeasured bar is a dashed slot saying so - never a zero. Every bar has a
 * screen-reader table twin.
 */
import { it, expect, afterEach } from 'vitest';
import { mount, unmount } from 'svelte';
import BarChart from './BarChart.svelte';

const mounted: Record<string, unknown>[] = [];
afterEach(() => {
  for (const c of mounted.splice(0)) unmount(c);
  document.body.innerHTML = '';
});

const labels = { name: 'Category', value: 'Bytes' };

function render(props: Record<string, unknown>) {
  const target = document.body.appendChild(document.createElement('div'));
  mounted.push(mount(BarChart, { target, props: props as never }));
  return target;
}

it('scales columns to the tallest, with a measured zero at no height', () => {
  const target = render({
    orientation: 'columns',
    ariaLabel: 'x',
    notMeasuredLabel: 'not measured',
    emptyLabel: 'nothing',
    columnLabels: labels,
    bars: [
      { key: 'a', label: 'A', value: 100, valueLabel: '100 o' },
      { key: 'b', label: 'B', value: 50, valueLabel: '50 o' },
      { key: 'c', label: 'C', value: 0, valueLabel: '0 o' },
    ],
  });
  const heights = [
    ...target.querySelectorAll<HTMLElement>('[data-testid="bar-chart-columns"] > div > div'),
  ].map((el) => el.style.height);
  expect(heights).toEqual(['100%', '50%', '0%']);
});

it('draws an unmeasured bar as "not measured", never as zero', () => {
  const target = render({
    orientation: 'rows',
    ariaLabel: 'x',
    notMeasuredLabel: 'not measured',
    emptyLabel: 'nothing',
    columnLabels: labels,
    bars: [
      { key: 'a', label: 'A', value: 10, valueLabel: '10 o' },
      { key: 'b', label: 'B', value: null, valueLabel: '' },
    ],
  });
  const rows = target.querySelectorAll('[data-testid="bar-chart-rows"] li');
  expect(rows[1].textContent).toContain('not measured');
  expect(rows[1].querySelector('[style]')).toBeNull();
  expect(rows[0].textContent).toContain('10 o');
});

it('gives every bar a table row for assistive technology', () => {
  const target = render({
    orientation: 'rows',
    ariaLabel: 'x',
    notMeasuredLabel: 'not measured',
    emptyLabel: 'nothing',
    columnLabels: labels,
    bars: [{ key: 'a', label: 'A', value: 10, valueLabel: '10 o' }],
  });
  expect(target.querySelectorAll('table tbody tr')).toHaveLength(1);
  expect(target.querySelector('table th')?.textContent).toBe('Category');
});

it('says so when there is nothing to draw', () => {
  const target = render({
    orientation: 'columns',
    ariaLabel: 'x',
    notMeasuredLabel: 'not measured',
    emptyLabel: 'nothing',
    columnLabels: labels,
    bars: [],
  });
  expect(target.textContent).toContain('nothing');
});

it('exposes the table twin by role: the group is not an img and the table has no hidden ancestor', () => {
  const target = render({
    orientation: 'columns',
    ariaLabel: 'Bytes per month',
    notMeasuredLabel: 'not measured',
    emptyLabel: 'nothing',
    columnLabels: labels,
    bars: [{ key: 'a', label: 'A', value: 10, valueLabel: '10 o' }],
  });
  const group = target.querySelector('[role="group"][aria-label="Bytes per month"]');
  expect(group).not.toBeNull();
  expect(target.querySelector('[role="img"]')).toBeNull();
  const table = group!.querySelector('table')!;
  expect(table).not.toBeNull();
  expect(table.closest('[aria-hidden="true"]')).toBeNull();
  // The drawn bars are hidden from assistive tech, so nothing is announced twice.
  expect(
    group!.querySelector('[data-testid="bar-chart-columns"]')!.closest('[aria-hidden="true"]')
  ).not.toBeNull();
});

it('lets a long column label wrap instead of truncating it', () => {
  const target = render({
    orientation: 'columns',
    ariaLabel: 'x',
    notMeasuredLabel: 'not measured',
    emptyLabel: 'nothing',
    columnLabels: labels,
    bars: [{ key: 'a', label: 'a rather long column label', value: 1, valueLabel: '1 o' }],
  });
  const label = target.querySelector<HTMLElement>('[data-bar-label]')!;
  expect(label.textContent?.trim()).toBe('a rather long column label');
  expect(label.className).not.toContain('truncate');
  expect(label.className).toContain('break-words');
});
