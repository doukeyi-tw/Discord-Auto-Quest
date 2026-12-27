export const DISCORD_HOSTS = ['discord.com', 'canary.discord.com', 'ptb.discord.com'] as const;

type DiscordHost = (typeof DISCORD_HOSTS)[number];

export const DISCORD_MATCH_PATTERNS: readonly string[] = DISCORD_HOSTS.map(
  (host) => `https://${host}/*`
);

export function isDiscordHost(hostname: string): hostname is DiscordHost {
  return (DISCORD_HOSTS as readonly string[]).includes(hostname);
}

export function isDiscordUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && isDiscordHost(url.hostname);
  } catch {
    return false;
  }
}

export function isQuestHomeUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return isDiscordUrl(value) && url.pathname.includes('/quest-home');
  } catch {
    return false;
  }
}
