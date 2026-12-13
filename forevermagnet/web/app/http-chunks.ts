export async function* readHttpChunks(url: string, bytes: number, signal: AbortSignal, range: false | { offset: number; total: number } = false, exact = true) {
  const deadline = new AbortController();
  const readSignal = AbortSignal.any([signal, deadline.signal]);
  let timer = setTimeout(timeout, range ? 15_000 : 75_000);
  let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;
  function timeout() {
    deadline.abort(new DOMException("The HTTP file source timed out.", "TimeoutError"));
  }
  const start = range ? range.offset : 0;
  const end = start + bytes - 1;
  try {
    const response = await fetch(url, {
      credentials: "omit", redirect: "error",
      ...(range ? { headers: { Range: `bytes=${start}-${end}` } } : {}),
      signal: readSignal,
    });
    if (!response.body || response.status !== (range ? 206 : 200)) {
      void response.body?.cancel().catch(() => {});
      throw new Error(range ? "The gateway did not serve the requested byte range." : "The gateway could not serve the site file.");
    }
    const actual = response.headers.get("Content-Range");
    if (range && actual !== null && actual !== `bytes ${start}-${end}/${range.total}`) {
      void response.body.cancel().catch(() => {});
      throw new Error("The gateway returned a different byte range.");
    }
    reader = response.body.getReader();
    let received = 0;
    for (;;) {
      clearTimeout(timer);
      timer = setTimeout(timeout, 15_000);
      const { done, value } = await reader.read();
      clearTimeout(timer);
      if (done) break;
      received += value.byteLength;
      if (received > bytes) throw new Error("The HTTP file exceeds the declared limit.");
      yield value;
    }
    if (exact && received !== bytes) throw new Error("The gateway sent fewer bytes than expected.");
  } catch (error) {
    readSignal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    void reader?.cancel().catch(() => {});
  }
}
