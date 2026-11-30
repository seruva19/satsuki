import { ComponentCatalog } from '@satsuki/renderer/core/catalog.js';
import { defaultUiDescriptors, sanitizeDefaultNode } from './descriptors.js';
import { columnAdapter, rowAdapter, gridAdapter, cardAdapter, accordionAdapter } from './containers.js';
import { headingAdapter, textAdapter, metricAdapter, badgeAdapter, listAdapter, tableAdapter, calloutAdapter, progressAdapter, avatarAdapter, dividerAdapter, codeAdapter, timelineAdapter, chartAdapter } from './display.js';
import { buttonAdapter, inputAdapter, toggleAdapter, sliderAdapter, selectAdapter, tabsAdapter } from './controls.js';

export const defaultUiKit = {
  column: columnAdapter, row: rowAdapter, grid: gridAdapter, card: cardAdapter, accordion: accordionAdapter,
  heading: headingAdapter, text: textAdapter, metric: metricAdapter, badge: badgeAdapter, list: listAdapter,
  table: tableAdapter, callout: calloutAdapter, progress: progressAdapter, avatar: avatarAdapter, divider: dividerAdapter,
  code: codeAdapter, timeline: timelineAdapter, chart: chartAdapter, button: buttonAdapter, input: inputAdapter,
  toggle: toggleAdapter, slider: sliderAdapter, select: selectAdapter, tabs: tabsAdapter,
};

export function registerDefaultKit(catalog) {
  for (const [type, adapter] of Object.entries(defaultUiKit)) {
    catalog.register(type, { ...adapter, sanitize: sanitizeDefaultNode }, defaultUiDescriptors[type]);
  }
  return catalog;
}

export function createDefaultCatalog(options = {}) {
  return registerDefaultKit(new ComponentCatalog({ catalogId: 'satsuki-default-ui', ...options }));
}

export const defaultCatalog = createDefaultCatalog();
