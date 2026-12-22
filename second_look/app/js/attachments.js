// Reading files the user attaches. Text goes to the model as it is; pictures are made smaller first.

const LONGEST_SIDE = 1120;
const MOST_BYTES = 2e6;

/** Resolves to { file: { name, text } } or { image: dataURL }. Rejects with a message for the user. */
export async function readAttachment(file) {
  const name = `“${file.name}”`;
  if (isPicture(file)) return { image: await shrink(file) };
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    throw new Error(`${name} is a PDF, which can’t be read here. Copy the text you need and paste it instead.`);
  }
  // Of a big file only the start is read, to tell a film from a long text.
  const isBig = file.size > MOST_BYTES;
  const bytes = new Uint8Array(await (isBig ? file.slice(0, 65536) : file).arrayBuffer());
  if (isBig && !isBinary(bytes)) throw new Error(`${name} is too big. A text file can have up to 2 MB.`);
  const text = isBig ? null : decode(bytes);
  if (text === null) throw new Error(`${name} is not a text file or a picture, so it can’t be used.`);
  if (!text.trim()) throw new Error(`${name} is empty.`);
  return { file: { name: file.name, text } };
}

/** Browsers do not know the type of every picture. An SVG is a text, and more useful to a model as one. */
function isPicture({ type, name }) {
  return (type.startsWith('image/') && type !== 'image/svg+xml') || /\.(heic|heif|avif|tiff?)$/i.test(name);
}

/** Texts have no zero bytes, except in UTF-16, which starts with a mark. */
function isBinary(bytes) {
  const mark = bytes[0] * 256 + bytes[1];
  return bytes.includes(0) && mark !== 0xfffe && mark !== 0xfeff;
}

/** Text in any of the usual encodings, or null when the bytes are not text. */
export function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  if (isBinary(bytes)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    const text = new TextDecoder('windows-1252').decode(bytes);
    // Old text files have few control characters. Other kinds of files are full of them.
    const odd = text.match(/[\u0001-\u0008\u000e-\u001f\u007f-\u009f]/g)?.length ?? 0;
    return odd > text.length / 100 ? null : text;
  }
}

async function shrink(file) {
  let picture;
  try {
    picture = await createImageBitmap(file);
  } catch {
    throw new Error(`“${file.name}” could not be opened as a picture. Save it as a JPEG or PNG and try again.`);
  }
  const scale = Math.min(1, LONGEST_SIDE / Math.max(picture.width, picture.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(picture.width * scale));
  canvas.height = Math.max(1, Math.round(picture.height * scale));
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff'; // JPEG has no transparency.
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  return canvas.toDataURL('image/jpeg', 0.9);
}
