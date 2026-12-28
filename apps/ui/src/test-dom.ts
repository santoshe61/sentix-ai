/**
 * A tiny fake DOM, just enough for Preact to render into in a Node test: elements and text nodes
 * that record attributes, children and event listeners, with helpers to find nodes and to fire
 * an event. It exists so components can be tested without a DOM library (this repo keeps its
 * dependencies to a minimum). Test-only: nothing in the widget imports it.
 */

/** One fake element, text node or comment. */
export class FakeNode {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  attrs: Record<string, string> = {};
  listeners: Record<string, Array<(event: unknown) => void>> = {};
  style: Record<string, unknown> = { setProperty: () => undefined, removeProperty: () => undefined };
  /** Properties Preact sets directly (`value`, `className`, `src`, ...). */
  props: Record<string, unknown> = {};
  data = "";

  constructor(
    public nodeType: number,
    public nodeName: string,
    public namespaceURI: string | null = null,
  ) {}

  get localName(): string {
    return this.nodeName.toLowerCase();
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): FakeNode | null {
    const siblings = this.parentNode?.childNodes;
    return siblings ? (siblings[siblings.indexOf(this) + 1] ?? null) : null;
  }
  get textContent(): string {
    return this.nodeType === 3 ? this.data : this.childNodes.map((child) => child.textContent).join("");
  }

  appendChild(child: FakeNode): FakeNode {
    return this.insertBefore(child, null);
  }
  insertBefore(child: FakeNode, reference: FakeNode | null): FakeNode {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    const index = reference ? this.childNodes.indexOf(reference) : -1;
    if (index < 0) this.childNodes.push(child);
    else this.childNodes.splice(index, 0, child);
    return child;
  }
  removeChild(child: FakeNode): FakeNode {
    const index = this.childNodes.indexOf(child);
    if (index >= 0) this.childNodes.splice(index, 1);
    child.parentNode = null;
    return child;
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  setAttribute(name: string, value: unknown): void {
    this.attrs[name] = String(value);
  }
  getAttribute(name: string): string | null {
    return name in this.attrs ? this.attrs[name] : null;
  }
  removeAttribute(name: string): void {
    delete this.attrs[name];
  }
  addEventListener(type: string, listener: (event: unknown) => void): void {
    (this.listeners[type] ??= []).push(listener);
  }
  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners[type] = (this.listeners[type] ?? []).filter((fn) => fn !== listener);
  }
}

/** Installs a fake `document` on `globalThis` for the duration of `body`, then restores the old one. */
export async function withFakeDom<T>(body: () => Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(globalThis, "document");
  const documentListeners: Record<string, Array<(event: unknown) => void>> = {};
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement: (name: string) => new FakeNode(1, name.toUpperCase()),
      createElementNS: (namespace: string, name: string) => new FakeNode(1, name, namespace),
      createTextNode: (text: string) => Object.assign(new FakeNode(3, "#text"), { data: String(text) }),
      addEventListener: (type: string, fn: (event: unknown) => void) => void (documentListeners[type] ??= []).push(fn),
      removeEventListener: (type: string, fn: (event: unknown) => void) => {
        documentListeners[type] = (documentListeners[type] ?? []).filter((x) => x !== fn);
      },
    },
  });
  try {
    return await body();
  } finally {
    if (original) Object.defineProperty(globalThis, "document", original);
    else Reflect.deleteProperty(globalThis, "document");
  }
}

/** Every node under `root` (including it) for which `match` is true, in document order. */
export function findAll(root: FakeNode, match: (node: FakeNode) => boolean): FakeNode[] {
  const found: FakeNode[] = [];
  const visit = (node: FakeNode): void => {
    if (match(node)) found.push(node);
    node.childNodes.forEach(visit);
  };
  visit(root);
  return found;
}

/** Every element with this tag name (case-insensitive) under `root`. */
export function byTag(root: FakeNode, tag: string): FakeNode[] {
  return findAll(root, (node) => node.nodeType === 1 && node.localName === tag.toLowerCase());
}

/** The value of an attribute, falling back to a property Preact set directly. */
export function attr(node: FakeNode, name: string): unknown {
  return name in node.attrs ? node.attrs[name] : node.props[name];
}

/** Calls the listeners an element registered for `type`, as a browser click would. */
export function fire(node: FakeNode, type: string, event: Record<string, unknown> = {}): void {
  // Preact registers `onClick` under "Click" when the element has no `onclick` property (a real
  // browser element has one), so look the name up without regard to case and report it as registered.
  const registered = Object.keys(node.listeners).find((name) => name.toLowerCase() === type.toLowerCase()) ?? type;
  const payload = { type: registered, button: 0, defaultPrevented: false, target: node, stopPropagation: () => undefined, preventDefault: () => undefined, ...event };
  for (const listener of [...(node.listeners[registered] ?? [])]) listener.call(node, payload);
}

/** Lets Preact finish a state-triggered re-render (it schedules one on a microtask or timer). */
export function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20));
}
