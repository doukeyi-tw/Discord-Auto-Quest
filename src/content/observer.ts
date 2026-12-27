interface ObserverLike {
  observe(target: Node, options: MutationObserverInit): void;
  disconnect(): void;
}

type ObserverFactory = (callback: MutationCallback) => ObserverLike;

export class BodyChildObserver {
  private readonly doc: Document;
  private readonly onInvalidated: () => void;
  private readonly debounceMs: number;
  private readonly createObserver: ObserverFactory;
  private observer: ObserverLike | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    doc: Document,
    onInvalidated: () => void,
    debounceMs = 150,
    createObserver: ObserverFactory = (callback) => new MutationObserver(callback)
  ) {
    this.doc = doc;
    this.onInvalidated = onInvalidated;
    this.debounceMs = debounceMs;
    this.createObserver = createObserver;
  }

  start(): void {
    if (this.observer) return;
    const target = this.doc.body;
    if (!target) return;

    this.observer = this.createObserver(() => {
      if (this.timer !== null) return;
      this.timer = setTimeout(() => {
        this.timer = null;
        this.onInvalidated();
      }, this.debounceMs);
    });
    this.observer.observe(target, { childList: true });
  }

  stop(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.observer?.disconnect();
    this.observer = null;
  }
}
