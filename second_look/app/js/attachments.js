// Reading files the user attaches. Text goes to the model as it is; pictures are made smaller first.

const PICTURE = /^image\/(png|jpeg|webp|gif|bmp|avif)$/;
const LONGEST_SIDE = 1120;
const MOST_BYTES = 2e6;

/** Resolves to { file: { name, text } } or { image: dataURL }. Rejects with a message for the user. */
export async function readAttachment(file) {
  if (PICTURE.test(file.type)) return { image: await shrink(file) };
  if (file.size > MOST_BYTES) throw new Error(`“${file.name}” is too big. A text file can have up to 2 MB.`);
  const text = decode(new Uint8Array(await file.arrayBuffer()));
  if (text?.startsWith('%PDF')) throw new Error(`“${file.name}” is a PDF, which can’t be read here. Copy the text you need and paste it instead.`);
  if (text === null) throw new Error(`“${file.name}” is not a text file or a picture, so it can’t be used.`);
  if (!text.trim()) throw new Error(`“${file.name}” is empty.`);
  return { file: { name: file.name, text } };
}

/** Text in any of the usual encodings, or null when the bytes are not text. */
export function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  if (bytes.includes(0)) return null;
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
    throw new Error(`“${file.name}” could not be opened as a picture.`);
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
