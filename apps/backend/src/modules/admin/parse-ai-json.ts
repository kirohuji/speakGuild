/** Parse model JSON without rewriting punctuation that belongs inside strings. */

function stripJsonFences(text: string) {
  return String(text ?? '')
    .replace(/```(?:json)?\s*/gi, '')
    .replace(/```/g, '')
    .replace(/^\s*json\s*/i, '')
    .trim();
}

function extractJsonSlice(text: string): string | null {
  const startObj = text.indexOf('{');
  const startArr = text.indexOf('[');
  let start = -1;
  if (startObj < 0) start = startArr;
  else if (startArr < 0) start = startObj;
  else start = Math.min(startObj, startArr);
  if (start < 0) return null;

  const open = text[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

function repairJsonText(text: string) {
  let output = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) {
        output += char;
        escaped = false;
        continue;
      }
      if (char === '\\') {
        output += char;
        escaped = true;
        continue;
      }
      if (char === '"') {
        output += char;
        inString = false;
        continue;
      }
      if (char === '\n') {
        output += '\\n';
        continue;
      }
      if (char === '\r') {
        output += '\\r';
        continue;
      }
      if (char === '\t') {
        output += '\\t';
        continue;
      }
      output += char;
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
      continue;
    }
    if (char === ',') {
      const next = text.slice(index + 1).match(/^\s*([}\]])/);
      if (next) continue;
    }
    output += char;
  }
  return output;
}

function tryParse(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function parseCandidate(text: string) {
  const direct = tryParse(text);
  if (direct !== undefined) return direct;

  const slice = extractJsonSlice(text);
  if (slice) {
    const sliced = tryParse(slice);
    if (sliced !== undefined) return sliced;
    const repairedSlice = tryParse(repairJsonText(slice));
    if (repairedSlice !== undefined) return repairedSlice;
  }

  return tryParse(repairJsonText(text));
}

export function parseAiJson(text: string) {
  const cleaned = stripJsonFences(text);
  const parsed = parseCandidate(cleaned);
  if (parsed !== undefined) return parsed;

  // Some models wrap the whole payload in Chinese quotation marks.
  const fallback = parseCandidate(
    cleaned.replace(/[“”]/g, '"').replace(/[‘’]/g, "'"),
  );
  if (fallback !== undefined) return fallback;
  return null;
}
