declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  export default component;
}
declare module '*.css?raw' {
  const content: string;
  export default content;
}
declare const __BBI_VERSION__: string;
declare const $: (cb: () => void) => void;
declare const toastr: { success: (m?: string) => void; warning: (m?: string) => void; error: (m?: string) => void; info: (m?: string) => void };
declare const $: any; // eslint-disable-line @typescript-eslint/no-explicit-any
declare const SillyTavern: any; // eslint-disable-line @typescript-eslint/no-explicit-any
