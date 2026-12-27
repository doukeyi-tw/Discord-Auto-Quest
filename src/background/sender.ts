import { isDiscordUrl } from '../shared/discord-hosts.ts';

export interface MessageSenderLike {
  tab?: {
    id?: number | undefined;
    url?: string | undefined;
  } | undefined;
  url?: string | undefined;
}

export function isTrustedSender(sender: MessageSenderLike): boolean {
  if (typeof sender.tab?.id !== 'number') return false;
  const rawUrl = sender.url ?? sender.tab.url ?? '';
  return isDiscordUrl(rawUrl);
}
