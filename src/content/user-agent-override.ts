import {
  DESKTOP_APP_VERSION,
  DESKTOP_PLATFORM,
  DESKTOP_UA,
  createDesktopUserAgentData
} from '../shared/desktop-profile.ts';

function defineNavigatorProperty(target: object, property: string, value: unknown): boolean {
  try {
    Object.defineProperty(target, property, {
      get: () => value,
      configurable: true
    });
    return true;
  } catch (error) {
    console.warn(`[Discord Auto Quest] Could not override navigator.${property}:`, error);
    return false;
  }
}

const userAgentData = createDesktopUserAgentData();
const results = [
  defineNavigatorProperty(navigator, 'userAgent', DESKTOP_UA),
  defineNavigatorProperty(navigator, 'appVersion', DESKTOP_APP_VERSION),
  defineNavigatorProperty(navigator, 'platform', DESKTOP_PLATFORM),
  defineNavigatorProperty(navigator, 'userAgentData', userAgentData)
];

if (results.every(Boolean)) {
  console.info('[Discord Auto Quest] Desktop user-agent override active');
}
