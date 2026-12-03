const PAGE = (message: string) =>
  `<!doctype html><meta charset="utf-8"><title>dz</title><body style="font-family:system-ui;padding:3rem">${message}</body>`;

export interface LoopbackListener {
  redirectUri: string;
  callback: Promise<URL>;
  close(): void;
}

/** Binds 127.0.0.1 on a free port; the native client's redirect is `http://127.0.0.1/callback`, port stripped. */
export function listenForRedirect(timeoutMs: number): LoopbackListener {
  let resolve: (url: URL) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const callback = new Promise<URL>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname !== "/callback") {
        return new Response("Not found", { status: 404 });
      }
      resolve(url);
      return new Response(PAGE("Signed in. You can close this tab."), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });

  const timer = setTimeout(
    () => reject(new Error("Sign-in timed out")),
    timeoutMs,
  );
  return {
    redirectUri: `http://127.0.0.1:${server.port}/callback`,
    callback,
    close() {
      clearTimeout(timer);
      void server.stop();
    },
  };
}
