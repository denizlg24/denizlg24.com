/** A response body written a batch at a time, as fast as it is read. */
export function textStream<T>(
  batches: AsyncGenerator<T>,
  toText: (batch: T) => string | Promise<string>,
  head = "",
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (head) controller.enqueue(encoder.encode(head));
    },
    async pull(controller) {
      const next = await batches.next();
      if (next.done) return controller.close();
      controller.enqueue(encoder.encode(await toText(next.value)));
    },
    async cancel() {
      await batches.return(undefined);
    },
  });
}
