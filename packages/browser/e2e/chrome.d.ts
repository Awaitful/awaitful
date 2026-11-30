/** The few extension APIs the end-to-end tests call, inside the extension's own worker and pages. */
declare const chrome: {
  storage: {
    local: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(key: string): Promise<void>;
    };
  };
  runtime: { sendMessage(message: unknown): Promise<unknown> };
};
