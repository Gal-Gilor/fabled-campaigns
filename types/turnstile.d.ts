interface TurnstileRenderOptions {
  sitekey: string;
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
}

interface Window {
  turnstile?: {
    render(el: HTMLElement, opts: TurnstileRenderOptions): string;
    reset(id?: string): void;
    remove(id?: string): void;
  };
}
