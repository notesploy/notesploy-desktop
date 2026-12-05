export {};

declare global {
  interface Window {
    notesployDesktop?: {
      readonly isDesktop: true;
      readonly platform: NodeJS.Platform;
    };
  }
}
