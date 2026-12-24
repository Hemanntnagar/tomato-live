// Shared by the browser and the live endurance test. A normal EOF renews
// the four-minute subscription; transport failures use bounded backoff.
export async function* followOrder({ base = "", id, token, signal }) {
  let failures = 0;
  while (!signal.aborted) {
    let error,
      received = false;
    const start = performance.now();
    try {
      const res = await fetch(
        base + "/api/orders/" + encodeURIComponent(id) + "/track",
        {
          headers: {
            Authorization: "Bearer " + token,
            Accept: "text/event-stream",
          },
          cache: "no-store",
          signal,
        },
      );
      if (!res.ok) {
        const message = await res.json().catch(() => null);
        throw Object.assign(
          Error(message?.error?.message || "Tracking unavailable"),
          { status: res.status },
        );
      }
      if (!res.headers.get("content-type")?.includes("text/event-stream")) {
        await res.body.cancel();
        throw Error("Invalid tracking stream");
      }
      let buffer = "";
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        if (signal.aborted) return;
        const parts = (buffer + chunk).split("\n\n");
        buffer = parts.pop();
        for (const part of parts) {
          if (!part.startsWith("data: ")) continue;
          const data = JSON.parse(part.slice(6));
          if (data.id !== id) throw Error("Order mismatch");
          yield { data, first: !received };
          received = true;
          failures = 0;
        }
      }
    } catch (e) {
      if (signal.aborted) return;
      if (e.status >= 400 && e.status < 500 && e.status !== 429) throw e;
      error = e;
    }
    if (signal.aborted) return;
    const duration = performance.now() - start;
    if (error || !received || duration < 235000) failures++;
    yield { ended: true, duration, error };
    // Spread renewals across instances, keeping the gap below a rider ping interval.
    const delay = failures
      ? Math.min(8000, 500 * 2 ** Math.min(failures - 1, 4))
      : 100;
    await new Promise((resolve) =>
      setTimeout(resolve, delay + Math.random() * 200),
    );
  }
}
