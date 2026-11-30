import { ComponentCatalog } from '@satsuki/renderer/core/catalog.js';
import { defaultUiDescriptors, sanitizeDefaultNode } from '../ui/descriptors.js';
import {
  columnAdapter,
  rowAdapter,
  gridAdapter,
  cardAdapter,
  accordionAdapter,
  headingAdapter,
  textAdapter,
  metricAdapter,
  badgeAdapter,
  listAdapter,
  tableAdapter,
  calloutAdapter,
  progressAdapter,
  avatarAdapter,
  dividerAdapter,
  codeAdapter,
  timelineAdapter,
  chartAdapter,
  buttonAdapter,
  inputAdapter,
  toggleAdapter,
  sliderAdapter,
  selectAdapter,
  tabsAdapter,
} from '../ui/index.js';

/**
 * Satsuki Minimal — Minimalist, Editorial UI Framework Adapters
 * Inspired by Linear, Vercel Geist, Apple Craftsman, and Tremor.
 */

export const minimalColumnAdapter = { ...columnAdapter };
export const minimalRowAdapter = { ...rowAdapter };
export const minimalGridAdapter = { ...gridAdapter };

export const minimalCardAdapter = {
  ...cardAdapter,
  properties: ['children', 'interactive'],
  mount(node, context, visitChild) {
    const el = cardAdapter.mount(node, context, visitChild);
    if (node.interactive) {
      el.classList.add('satsuki-variant-interactive');
    }
    return el;
  },
  update(element, node, context) {
    cardAdapter.update(element, node, context);
    if (node.interactive) {
      element.classList.add('satsuki-variant-interactive');
    } else if (!node.variant || node.variant !== 'interactive') {
      element.classList.remove('satsuki-variant-interactive');
    }
  },
};

export const minimalAccordionAdapter = { ...accordionAdapter };
export const minimalHeadingAdapter = { ...headingAdapter };
export const minimalTextAdapter = { ...textAdapter };
export const minimalMetricAdapter = { ...metricAdapter };
export const minimalBadgeAdapter = { ...badgeAdapter };
export const minimalListAdapter = { ...listAdapter };
export const minimalTableAdapter = { ...tableAdapter };
export const minimalCalloutAdapter = { ...calloutAdapter };
export const minimalProgressAdapter = { ...progressAdapter };
export const minimalAvatarAdapter = { ...avatarAdapter };
export const minimalDividerAdapter = { ...dividerAdapter };
export const minimalCodeAdapter = { ...codeAdapter };
export const minimalTimelineAdapter = { ...timelineAdapter };
export const minimalChartAdapter = { ...chartAdapter };
export const minimalButtonAdapter = { ...buttonAdapter };
export const minimalInputAdapter = { ...inputAdapter };
export const minimalToggleAdapter = { ...toggleAdapter };
export const minimalSliderAdapter = { ...sliderAdapter };
export const minimalSelectAdapter = { ...selectAdapter };
export const minimalTabsAdapter = { ...tabsAdapter };

export const minimalUiKit = {
  column: minimalColumnAdapter,
  row: minimalRowAdapter,
  grid: minimalGridAdapter,
  card: minimalCardAdapter,
  accordion: minimalAccordionAdapter,
  heading: minimalHeadingAdapter,
  text: minimalTextAdapter,
  metric: minimalMetricAdapter,
  badge: minimalBadgeAdapter,
  list: minimalListAdapter,
  table: minimalTableAdapter,
  callout: minimalCalloutAdapter,
  progress: minimalProgressAdapter,
  avatar: minimalAvatarAdapter,
  divider: minimalDividerAdapter,
  code: minimalCodeAdapter,
  timeline: minimalTimelineAdapter,
  chart: minimalChartAdapter,
  button: minimalButtonAdapter,
  input: minimalInputAdapter,
  toggle: minimalToggleAdapter,
  slider: minimalSliderAdapter,
  select: minimalSelectAdapter,
  tabs: minimalTabsAdapter,
};

export function registerMinimalKit(catalog) {
  for (const [type, adapter] of Object.entries(minimalUiKit)) {
    catalog.register(type, { ...adapter, sanitize: sanitizeDefaultNode }, defaultUiDescriptors[type]);
  }
  return catalog;
}

export function createMinimalCatalog() {
  const catalog = new ComponentCatalog();
  registerMinimalKit(catalog);
  return catalog;
}

export const minimalCatalog = createMinimalCatalog();
