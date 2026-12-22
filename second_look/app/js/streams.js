// Reading streamed replies. Network chunks can split anywhere, even inside a character.

/** Yields each line of a response body as it arrives. */
export async function* readLines(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = rest.split('\n');
      rest = lines.pop();
      for (const line of lines) yield line.endsWith('\r') ? line.slice(0, -1) : line;
      if (done) {
        if (rest) yield rest;
        return;
      }
    }
  } finally {
    // Reached on an early exit too, so the model stops working when nobody is reading.
    reader.cancel().catch(() => {});
  }
}

/** Yields each object of a newline-delimited JSON stream (Ollama). */
export async function* readJsonLines(response) {
  for await (const line of readLines(response)) {
    if (line.trim()) yield JSON.parse(line);
  }
}

/** Yields the data of each server-sent event (OpenAI-compatible servers). Comments are skipped. */
export async function* readEvents(response) {
  let data = [];
  for await (const line of readLines(response)) {
    if (line === '') {
      if (data.length) yield data.join('\n');
      data = [];
    } else if (line.startsWith('data:')) {
      data.push(line.slice(line[5] === ' ' ? 6 : 5));
    }
  }
  if (data.length) yield data.join('\n');
}
