const KEEPALIVE_MS = 15_000;
const comment = new TextEncoder().encode(": keepalive\n\n");

/**
 * Writes an SSE comment whenever the stream has been silent for a while.
 * Cloudflare drops a response that sends nothing for about 100 seconds, which
 * a slow tool call easily reaches. Expects whole events per chunk.
 */
export function withKeepalive(
  response: Response,
  everyMs = KEEPALIVE_MS,
): Response {
  if (!response.body) return response;
  const reader = response.body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const beat = () => {
        timer = setTimeout(() => {
          controller.enqueue(comment);
          beat();
        }, everyMs);
      };
      beat();
      const pump = async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            clearTimeout(timer);
            if (done) return controller.close();
            controller.enqueue(value);
            beat();
          }
        } catch (error) {
          clearTimeout(timer);
          controller.error(error);
        }
      };
      void pump();
    },
    cancel(reason) {
      clearTimeout(timer);
      return reader.cancel(reason);
    },
  });
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
