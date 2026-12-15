// Screenshots of the What's inside screen: the guide's pictures (the same WebP files as
// voidless.app/guide), bundled so the screen works offline. A name the file uses but
// the folder lacks resolves to nothing and the picture is left out.
const urls = import.meta.glob("./demo/guide/*.webp", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

export function shotUrl(name: string): string | undefined {
  return urls[`./demo/guide/${name}`];
}
