function matches(element: FakeElement, selector: string): boolean {
  const attr = selector.match(/^\[([\w-]+)(?:([*^$]?=)"([^"]*)")?\]$/);
  if (attr) {
    const name = attr[1];
    if (!name) return false;
    const value = element.attributes[name];
    if (value === undefined) return false;
    const operator = attr[2];
    const expected = attr[3] ?? '';
    if (operator === undefined) return true;
    if (operator === '=') return value === expected;
    if (operator === '*=') return value.includes(expected);
    if (operator === '^=') return value.startsWith(expected);
    if (operator === '$=') return value.endsWith(expected);
    return false;
  }

  const classSelector = selector.match(/^\.([\w-]+)$/);
  if (classSelector?.[1]) return element.classNames.has(classSelector[1]);

  const tag = selector.match(/^([a-zA-Z][\w-]*)$/);
  return tag?.[1] ? element.tagName === tag[1].toUpperCase() : false;
}

export class FakeElement {
  tagName: string;
  id = '';
  attributes: Record<string, string> = {};
  children: Array<FakeElement | FakeText> = [];
  parentElement: FakeElement | null = null;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  listeners: Record<string, Array<(event?: unknown) => void>> = {};
  disabled = false;
  classNames = new Set<string>();
  shadowRoot: FakeElement | null = null;
  private text = '';

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get className(): string {
    return [...this.classNames].join(' ');
  }

  set className(value: string) {
    this.classNames = new Set(String(value ?? '').split(/\s+/).filter(Boolean));
  }

  get classList() {
    const names = this.classNames;
    return {
      add: (...values: string[]) => {
        for (const value of values) names.add(value);
      },
      remove: (...values: string[]) => {
        for (const value of values) names.delete(value);
      },
      contains: (value: string) => names.has(value),
      toggle: (value: string, force?: boolean) => {
        const on = force === undefined ? !names.has(value) : Boolean(force);
        if (on) names.add(value);
        else names.delete(value);
        return on;
      }
    };
  }

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join('');
  }

  set textContent(value: string) {
    this.text = String(value ?? '');
    this.children = [];
  }

  get isConnected(): boolean {
    let node: FakeElement | null = this;
    while (node.parentElement) node = node.parentElement;
    return node.tagName === 'HTML';
  }

  appendChild(child: FakeElement | FakeText): FakeElement | FakeText {
    if (child.parentElement) {
      const siblings = child.parentElement.children;
      const index = siblings.indexOf(child);
      if (index !== -1) siblings.splice(index, 1);
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: Array<FakeElement | FakeText | string>): void {
    for (const node of nodes) {
      this.appendChild(typeof node === 'string' ? new FakeText(node) : node);
    }
  }

  remove(): void {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    const index = siblings.indexOf(this);
    if (index !== -1) siblings.splice(index, 1);
    this.parentElement = null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value);
    if (name === 'id') this.id = String(value);
    if (name.startsWith('data-')) {
      const key = name
        .slice(5)
        .replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());
      this.dataset[key] = String(value);
    }
    if (name === 'disabled') this.disabled = true;
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  addEventListener(type: string, handler: (event?: unknown) => void): void {
    const list = this.listeners[type] ?? [];
    list.push(handler);
    this.listeners[type] = list;
  }

  dispatch(type: string, event: unknown = {}): void {
    for (const handler of this.listeners[type] ?? []) handler(event);
  }

  click(): void {
    this.dispatch('click', { target: this });
  }

  attachShadow(): FakeElement {
    const root = new FakeElement('#shadow-root');
    this.shadowRoot = root;
    root.parentElement = this;
    return root;
  }

  descendants(): FakeElement[] {
    const output: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (child instanceof FakeElement) {
          output.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return output;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((part) => part.trim());
    return this.descendants().filter((element) =>
      parts.some((part) => matches(element, part))
    );
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

export class FakeText {
  nodeValue: string;
  parentElement: FakeElement | null = null;

  constructor(text: string) {
    this.nodeValue = String(text);
  }

  get textContent(): string {
    return this.nodeValue;
  }
}

export interface FakeDocument {
  document: Document;
  body: FakeElement;
  head: FakeElement;
  documentElement: FakeElement;
  cookie: string;
  createElement(tag: string): FakeElement;
  createElementNS(namespace: string, tag: string): FakeElement;
  createTextNode(text: string): FakeText;
  createDocumentFragment(): FakeElement;
  querySelector(selector: string): FakeElement | null;
  querySelectorAll(selector: string): FakeElement[];
  getElementById(id: string): FakeElement | null;
}

export function createDocument(): FakeDocument {
  const body = new FakeElement('body');
  const head = new FakeElement('head');
  const html = new FakeElement('html');
  html.appendChild(head);
  html.appendChild(body);

  const documentObject = {
    body,
    head,
    documentElement: html,
    cookie: '',
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_namespace: string, tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => new FakeText(text),
    createDocumentFragment: () => new FakeElement('#fragment'),
    querySelector: (selector: string) =>
      body.querySelector(selector) ?? head.querySelector(selector),
    querySelectorAll: (selector: string) => body.querySelectorAll(selector),
    getElementById: (id: string) => {
      const candidates = [html, ...html.descendants()];
      return (
        candidates.find(
          (element) => element.id === id || element.attributes.id === id
        ) ?? null
      );
    },
    addEventListener: () => {},
    readyState: 'complete',
    createTreeWalker: (root: FakeElement) => {
      const nodes: FakeText[] = [];
      const walk = (node: FakeElement) => {
        for (const child of node.children) {
          if (child instanceof FakeText) nodes.push(child);
          else walk(child);
        }
      };
      walk(root);
      let index = -1;
      return {
        nextNode: () => {
          index += 1;
          return index < nodes.length ? (nodes[index] ?? null) : null;
        }
      };
    }
  };
  const result = documentObject as unknown as FakeDocument;
  result.document = result as unknown as Document;
  return result;
}

export function buildCard(options: {
  id?: string;
  name: string;
  buttons: Array<{ label: string; disabled?: boolean }>;
}): FakeElement {
  const card = new FakeElement('div');
  if (options.id) card.setAttribute('data-quest-id', options.id);

  const title = new FakeElement('div');
  title.appendChild(new FakeText(`「${options.name}」任務`));
  card.appendChild(title);

  for (const spec of options.buttons) {
    const button = new FakeElement('button');
    button.textContent = spec.label;
    if (spec.disabled) button.disabled = true;
    card.appendChild(button);
  }

  return card;
}
