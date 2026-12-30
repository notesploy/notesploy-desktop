export {};

declare global {
  interface Window {
    notesployDesktop?: {
      readonly isDesktop: true;
      readonly platform: NodeJS.Platform;
      readonly version: string;
      readonly settings: import('./desktop-settings').DesktopSettingsBridge;
      readonly fetchPublicSource: (
        url: string,
        kind: 'page' | 'pdf',
      ) => Promise<import('./fetch-source').SourceFetchResult>;
      readonly startBrowserSignIn: (
        provider: import('./browser-sign-in').BrowserSignInProvider,
      ) => Promise<import('./browser-sign-in').BrowserSignInStartResult>;
      readonly cancelBrowserSignIn: () => void;
    };
  }
}
