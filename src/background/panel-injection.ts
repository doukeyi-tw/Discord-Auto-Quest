import { isRecord } from '../shared/guard.ts';
import {
  DISCORD_MATCH_PATTERNS,
  isDiscordUrl,
  isQuestHomeUrl
} from '../shared/discord-hosts.ts';
import type { PanelControlMessage } from '../shared/runtime-messages.ts';

export const PANEL_SCRIPT = 'content/quest-home.js';

export interface PanelTab {
  id?: number | undefined;
  url?: string | undefined;
}

export interface PanelTabsApi {
  query(query: { url: string[] }): Promise<PanelTab[]>;
  sendMessage(tabId: number, message: PanelControlMessage): Promise<unknown>;
}

interface PanelRouterDeps {
  tabs: PanelTabsApi;
  executeScript(tabId: number): Promise<void>;
  warn(...args: unknown[]): void;
}

export function isNoReceiverError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Receiving end does not exist|Could not establish connection/i.test(message);
}

export class PanelRouter {
  private readonly deps: PanelRouterDeps;
  private readonly queues = new Map<number, Promise<void>>();

  constructor(deps: PanelRouterDeps) {
    this.deps = deps;
  }

  schedule(tabId: number, url: string): void {
    const previous = this.queues.get(tabId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(() => this.sync(tabId, url))
      .catch((error: unknown) => {
        this.deps.warn('Could not sync the quest panel:', error);
      });
    this.queues.set(tabId, next);
    void next.finally(() => {
      if (this.queues.get(tabId) === next) this.queues.delete(tabId);
    });
  }

  async sync(tabId: number, url: string): Promise<void> {
    if (!isDiscordUrl(url)) return;

    if (!isQuestHomeUrl(url)) {
      await this.sendRoute(tabId, false);
      return;
    }

    const alive = await this.ping(tabId);
    if (!alive) {
      await this.deps.executeScript(tabId);
      return;
    }
    await this.sendRoute(tabId, true);
  }

  async syncOpenTabs(): Promise<void> {
    const tabs = await this.deps.tabs.query({ url: [...DISCORD_MATCH_PATTERNS] });
    for (const tab of tabs) {
      if (typeof tab.id === 'number') this.schedule(tab.id, tab.url ?? '');
    }
    await this.flush();
  }

  async flush(): Promise<void> {
    await Promise.all([...this.queues.values()]);
  }

  private async ping(tabId: number): Promise<boolean> {
    try {
      const response = await this.deps.tabs.sendMessage(tabId, { type: 'PANEL_PING' });
      return isRecord(response) && response.ok === true;
    } catch (error) {
      if (isNoReceiverError(error)) return false;
      this.deps.warn('Could not ping the quest panel:', error);
      return true;
    }
  }

  private async sendRoute(tabId: number, onQuestPage: boolean): Promise<void> {
    try {
      await this.deps.tabs.sendMessage(tabId, { type: 'ROUTE_CHANGED', onQuestPage });
    } catch (error) {
      if (!isNoReceiverError(error)) {
        this.deps.warn('Could not send a route update to the quest panel:', error);
      }
    }
  }
}
