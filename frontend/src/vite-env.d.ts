/// <reference types="vite/client" />
declare const __APP_VERSION__: string;
declare const __BUILD_TARGET__: 'ios' | 'web';

interface ImportMetaEnv {
  readonly VITE_SIGNALING_URL?: string;
  readonly VITE_APP_NAME?: string;
  readonly VITE_ICE_SERVERS?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
