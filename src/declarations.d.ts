export {};

declare global {
  interface Window {
    notesployDesktop?: {
      readonly isDesktop: true;
      readonly platform: NodeJS.Platform;
      readonly fetchPublicSource: (
        url: string,
        kind: 'page' | 'pdf',
      ) => Promise<import('./fetch-source').SourceFetchResult>;
    };
  }
}
