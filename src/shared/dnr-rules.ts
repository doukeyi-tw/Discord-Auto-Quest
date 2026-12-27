import { DESKTOP_UA } from './desktop-profile.ts';
import { DISCORD_HOSTS } from './discord-hosts.ts';

export type DnrResourceType =
  | 'main_frame'
  | 'sub_frame'
  | 'xmlhttprequest'
  | 'script'
  | 'stylesheet'
  | 'image'
  | 'font'
  | 'object'
  | 'ping'
  | 'csp_report'
  | 'media'
  | 'websocket'
  | 'other';

export interface DnrHeaderOperation {
  header: string;
  operation: 'set' | 'remove';
  value?: string;
}

export interface DnrRule {
  id: number;
  priority: number;
  action: {
    type: 'modifyHeaders';
    requestHeaders: DnrHeaderOperation[];
  };
  condition: {
    requestDomains: string[];
    resourceTypes: DnrResourceType[];
  };
}

const DISCORD_RESOURCE_TYPES: readonly DnrResourceType[] = [
  'main_frame',
  'sub_frame',
  'xmlhttprequest',
  'script',
  'stylesheet',
  'image',
  'font',
  'object',
  'ping',
  'csp_report',
  'media',
  'websocket',
  'other'
];

export const CLIENT_HINT_HEADERS = [
  'Sec-CH-UA',
  'Sec-CH-UA-Mobile',
  'Sec-CH-UA-Platform',
  'Sec-CH-UA-Full-Version-List',
  'Sec-CH-UA-Arch',
  'Sec-CH-UA-Bitness',
  'Sec-CH-UA-Model',
  'Sec-CH-UA-Platform-Version',
  'Sec-CH-UA-WoW64'
] as const;

function createDiscordCondition(): DnrRule['condition'] {
  return {
    requestDomains: [...DISCORD_HOSTS],
    resourceTypes: [...DISCORD_RESOURCE_TYPES]
  };
}

export function createUaRules(): DnrRule[] {
  return [
    {
      id: 1,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          {
            header: 'User-Agent',
            operation: 'set',
            value: DESKTOP_UA
          }
        ]
      },
      condition: createDiscordCondition()
    }
  ];
}

export function createClientHintRules(): DnrRule[] {
  return [
    {
      id: 1,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: CLIENT_HINT_HEADERS.map((header) => ({
          header,
          operation: 'remove'
        }))
      },
      condition: createDiscordCondition()
    }
  ];
}
