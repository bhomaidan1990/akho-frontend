export {};

declare global {
  interface Window {
    windowId: string;
    workspacePaths?: string[];
  }
}
