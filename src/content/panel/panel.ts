import panelCss from './panel.css?inline';
import type { QuestRow } from '../../shared/protocol.ts';
import { escapeCssValue } from './claim.ts';
import { formatEta, type Translate } from './format.ts';
import {
  buildQuestRow,
  paintRow,
  questDone,
  sortQuestRows,
  type RowContext
} from './rows.ts';

const PANEL_HOST_ID = 'discord-auto-quest-root';
const APP_NAME = 'Discord Auto Quest';
const DEVELOPER_NAME = 'doukeyi_tw';
const RING_RADIUS = 25;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
export const STATUS_RESET_MS = 2500;
export const AUTO_START_DELAY_MS = 3000;

const SVG_NS = 'http://www.w3.org/2000/svg';

export type ChromeTone = 'idle' | 'live' | 'wait' | 'warn' | 'error';

export interface ChromeState {
  label: string | null;
  tone: ChromeTone;
  isRunning: boolean;
  busy?: boolean;
}

interface PanelHandlers {
  onTogglePanel(): void;
  onToggleRun(): void;
  onForceReset(): void;
  t: Translate;
}

export interface PanelElements {
  host: HTMLDivElement;
  panel: HTMLDivElement;
  list: HTMLDivElement;
  summary: HTMLDivElement;
  chip: HTMLSpanElement;
  chipText: HTMLSpanElement;
  action: HTMLButtonElement;
  launcher: HTMLButtonElement;
  ringFill: SVGCircleElement;
  tip: HTMLSpanElement;
}

function svgElement<T extends SVGElement>(
  doc: Document,
  name: string,
  attributes: Record<string, string>
): T {
  const node = doc.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node as T;
}

function iconUrl(): string {
  try {
    return chrome.runtime.getURL('assets/icon.png');
  } catch {
    return '';
  }
}

export function mountPanel(doc: Document, handlers: PanelHandlers): PanelElements | null {
  const body = doc.body;
  if (!body) return null;

  doc.getElementById(PANEL_HOST_ID)?.remove();

  const host = doc.createElement('div');
  host.id = PANEL_HOST_ID;
  const root = host.attachShadow({ mode: 'open' });

  const style = doc.createElement('style');
  style.textContent = panelCss;
  root.appendChild(style);

  const wrap = doc.createElement('div');
  wrap.className = 'root';

  const panel = doc.createElement('div');
  panel.className = 'panel';

  const head = doc.createElement('div');
  head.className = 'panel-head';

  const who = doc.createElement('div');
  who.className = 'who';
  const eyebrow = doc.createElement('div');
  eyebrow.className = 'eyebrow';
  eyebrow.textContent = handlers.t('panelEyebrow');
  const name = doc.createElement('div');
  name.className = 'name';
  name.textContent = APP_NAME;
  who.append(eyebrow, name);

  const chip = doc.createElement('span');
  chip.className = 'state-chip';
  chip.setAttribute('role', 'status');
  chip.setAttribute('aria-live', 'polite');
  const led = doc.createElement('span');
  led.className = 'led';
  const chipText = doc.createElement('span');
  chip.append(led, chipText);

  head.append(who, chip);

  const list = doc.createElement('div');
  list.className = 'list';

  const summary = doc.createElement('div');
  summary.className = 'summary';
  summary.setAttribute('aria-live', 'polite');

  const foot = doc.createElement('div');
  foot.className = 'panel-foot';

  const action = doc.createElement('button');
  action.type = 'button';
  action.className = 'action';
  action.addEventListener('click', handlers.onToggleRun);
  foot.appendChild(action);

  const reset = doc.createElement('button');
  reset.type = 'button';
  reset.className = 'reset';
  reset.textContent = handlers.t('actionForceReset');
  reset.title = handlers.t('actionForceReset');
  reset.addEventListener('click', handlers.onForceReset);
  foot.appendChild(reset);

  const credit = doc.createElement('div');
  credit.className = 'credit';
  credit.appendChild(doc.createTextNode(handlers.t('creditsBy')));
  const creditName = doc.createElement('b');
  creditName.textContent = DEVELOPER_NAME;
  credit.appendChild(creditName);

  panel.append(head, list, summary, credit, foot);

  const launcher = doc.createElement('button');
  launcher.type = 'button';
  launcher.className = 'launcher';
  launcher.setAttribute('aria-label', handlers.t('togglePanel'));

  const ring = svgElement<SVGSVGElement>(doc, 'svg', {
    class: 'ring',
    viewBox: '0 0 54 54',
    'aria-hidden': 'true'
  });
  ring.appendChild(
    svgElement<SVGCircleElement>(doc, 'circle', {
      class: 'track',
      cx: '27',
      cy: '27',
      r: String(RING_RADIUS)
    })
  );
  const ringFill = svgElement<SVGCircleElement>(doc, 'circle', {
    class: 'fill',
    cx: '27',
    cy: '27',
    r: String(RING_RADIUS),
    'stroke-dasharray': String(RING_CIRCUMFERENCE),
    'stroke-dashoffset': String(RING_CIRCUMFERENCE)
  });
  ring.appendChild(ringFill);

  const mark = doc.createElement('img');
  mark.className = 'mark';
  mark.src = iconUrl();
  mark.alt = '';

  const pip = doc.createElement('span');
  pip.className = 'pip';

  const tip = doc.createElement('span');
  tip.className = 'tip';

  launcher.append(ring, mark, pip, tip);
  launcher.addEventListener('click', handlers.onTogglePanel);

  wrap.append(panel, launcher);
  root.appendChild(wrap);
  body.appendChild(host);

  return {
    host,
    panel,
    list,
    summary,
    chip,
    chipText,
    action,
    launcher,
    ringFill,
    tip
  };
}

export function renderList(
  elements: PanelElements,
  quests: QuestRow[],
  context: RowContext
): void {
  const scrollTop = elements.list.scrollTop;
  elements.list.textContent = '';

  if (quests.length === 0) {
    const empty = context.document.createElement('div');
    empty.className = 'empty';
    empty.textContent = context.t('panelEmpty');
    elements.list.appendChild(empty);
    return;
  }

  const fragment = context.document.createDocumentFragment();
  for (const quest of sortQuestRows(quests)) {
    fragment.appendChild(buildQuestRow(quest, context));
  }
  elements.list.appendChild(fragment);
  elements.list.scrollTop = scrollTop;
}

export function renderQuestUpdate(
  elements: PanelElements,
  quest: QuestRow,
  quests: QuestRow[],
  context: RowContext
): void {
  const row = elements.list.querySelector<HTMLElement>(
    `[data-quest-id="${escapeCssValue(String(quest.id))}"]`
  );
  if (!row) {
    renderList(elements, quests, context);
    return;
  }
  paintRow(row, quest, context);
}

export function updateSummary(
  elements: PanelElements,
  quests: QuestRow[],
  nextScanAt: number,
  now: number,
  t: Translate,
  diagnostic: string | null = null
): void {
  const counted = quests.filter((quest) => !quest.ineligible && !quest.skipped);
  const parts: string[] = [];
  let done = 0;

  if (counted.length > 0) {
    done = counted.filter(questDone).length;
    parts.push(
      t('summaryProgress')
        .replace('{done}', String(done))
        .replace('{total}', String(counted.length))
    );
  }

  const remaining = nextScanAt - now;
  if (remaining > 0) {
    parts.push(t('summaryNextScan').replace('{time}', formatEta(remaining / 1000)));
  }
  if (diagnostic) {
    parts.push(t('summaryDiagnostic').replace('{code}', diagnostic));
  }

  elements.summary.textContent = parts.join(' · ');
  const ratio = counted.length > 0 ? done / counted.length : 0;
  elements.ringFill.setAttribute(
    'stroke-dashoffset',
    String(RING_CIRCUMFERENCE * (1 - ratio))
  );
}

export function applyChrome(
  elements: PanelElements,
  state: ChromeState,
  t: Translate
): void {
  const text = state.label ?? t('statusIdle');

  for (const node of [elements.launcher, elements.chip]) {
    node.classList.remove('is-live', 'is-wait', 'is-warn', 'is-error');
    if (state.tone !== 'idle') node.classList.add(`is-${state.tone}`);
  }

  elements.chipText.textContent = text;
  elements.chip.title = text;
  elements.tip.textContent = text;
  elements.launcher.title = text;
  elements.launcher.setAttribute('aria-label', text);
  elements.action.textContent = state.isRunning ? t('actionStop') : t('actionStart');
  elements.action.classList.toggle('is-stop', state.isRunning);
  elements.action.disabled = Boolean(state.busy);
  elements.action.setAttribute('aria-disabled', String(Boolean(state.busy)));
}
