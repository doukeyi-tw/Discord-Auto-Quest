export const DESKTOP_PROFILE = {
  discordVersion: '1.0.9271',
  electronVersion: '44.11.5',
  chromiumFullVersion: '152.0.7977.169',
  chromiumMajor: '152',
  greaseBrand: 'Not?A_Brand',
  greaseVersion: '24',
  platform: 'Win32',
  platformName: 'Windows',
  platformVersion: '10.0.26300',
  architecture: 'x86',
  bitness: '64'
} as const;

export interface UserAgentBrand {
  readonly brand: string;
  readonly version: string;
}

interface HighEntropyValues {
  readonly brands: UserAgentBrand[];
  readonly mobile: boolean;
  readonly platform: string;
  readonly platformVersion: string;
  readonly architecture: string;
  readonly bitness: string;
  readonly fullVersionList: UserAgentBrand[];
  readonly model: string;
  readonly uaFullVersion: string;
}

interface UserAgentDataLike {
  readonly brands: UserAgentBrand[];
  readonly mobile: boolean;
  readonly platform: string;
  getHighEntropyValues(hints?: readonly string[]): Promise<HighEntropyValues>;
  toJSON(): {
    brands: UserAgentBrand[];
    mobile: boolean;
    platform: string;
  };
}

export const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ' +
  `discord/${DESKTOP_PROFILE.discordVersion} Chrome/${DESKTOP_PROFILE.chromiumFullVersion} ` +
  `Electron/${DESKTOP_PROFILE.electronVersion} Safari/537.36`;

export const DESKTOP_APP_VERSION = DESKTOP_UA.slice('Mozilla/'.length);

export const DESKTOP_PLATFORM = DESKTOP_PROFILE.platform;

export const DESKTOP_BRANDS: readonly UserAgentBrand[] = [
  { brand: DESKTOP_PROFILE.greaseBrand, version: DESKTOP_PROFILE.greaseVersion },
  { brand: 'Chromium', version: DESKTOP_PROFILE.chromiumMajor }
];

const DESKTOP_FULL_VERSION_LIST: readonly UserAgentBrand[] = [
  {
    brand: DESKTOP_PROFILE.greaseBrand,
    version: `${DESKTOP_PROFILE.greaseVersion}.0.0.0`
  },
  { brand: 'Chromium', version: DESKTOP_PROFILE.chromiumFullVersion }
];

function cloneBrands(brands: readonly UserAgentBrand[]): UserAgentBrand[] {
  return brands.map((brand) => ({ brand: brand.brand, version: brand.version }));
}

export function createDesktopUserAgentData(): UserAgentDataLike {
  const brands = cloneBrands(DESKTOP_BRANDS);
  const fullVersionList = cloneBrands(DESKTOP_FULL_VERSION_LIST);
  const platform = DESKTOP_PROFILE.platformName;

  return {
    brands,
    mobile: false,
    platform,
    getHighEntropyValues: () =>
      Promise.resolve({
        brands: cloneBrands(brands),
        mobile: false,
        platform,
        platformVersion: DESKTOP_PROFILE.platformVersion,
        architecture: DESKTOP_PROFILE.architecture,
        bitness: DESKTOP_PROFILE.bitness,
        fullVersionList: cloneBrands(fullVersionList),
        model: '',
        uaFullVersion: DESKTOP_PROFILE.chromiumFullVersion
      }),
    toJSON: () => ({
      brands: cloneBrands(brands),
      mobile: false,
      platform
    })
  };
}
