// ── Server-sent events ──
// What both services stream their answers as: how frames are cut out of a byte stream that
// splits anywhere. What the events mean is each service's own (anthropicStream, openaiStream).

export interface SseEvent {
  type: string;
  data: Record<string, unknown>;
}

/**
 * Pulls whole `event:`/`data:` frames out of `buffer` and hands back what is left
 * over — a chunk boundary lands mid-frame often enough that dropping the tail
 * loses text.
 */
export function parseSse(buffer: string): { events: SseEvent[]; rest: string } {
  const events: SseEvent[] = [];
  let rest = buffer;
  for (;;) {
    const end = rest.indexOf("\n\n");
    if (end === -1) break;
    const frame = rest.slice(0, end);
    rest = rest.slice(end + 2);
    let type = "";
    const dataLines: string[] = [];
    for (const line of frame.split("\n")) {
      if (line.startsWith("event:")) type = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length === 0) continue;
    try {
      const data = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
      events.push({ type: type || String(data.type ?? ""), data });
    } catch {
      // A frame we cannot read is worse to guess at than to skip.
    }
  }
  return { events, rest };
}
