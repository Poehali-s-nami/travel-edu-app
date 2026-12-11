export function programExcerpt(description: string, limit: number) {
  const text = description.trim();
  const first = (text.split(/\r?\n\s*\r?\n|\r?\n(?=\s*\d+\.\s+)/, 1)[0] ?? "").replace(/\s+/g, " ");
  if (first.length <= limit) return first;
  const clipped = first.slice(0, limit + 1);
  const lastSpace = clipped.lastIndexOf(" ");
  return `${clipped.slice(0, lastSpace >= limit * 0.7 ? lastSpace : limit).trimEnd()}…`;
}

export function programDescriptionSections(description: string) {
  const sections: Array<{ kind: "paragraph"; text: string } | { kind: "list"; items: string[] }> = [];
  for (const part of description.trim().split(/\r?\n\s*\r?\n|\r?\n(?=\s*\d+\.\s+)/)) {
    const text = part.trim();
    if (!text) continue;
    const numbered = /^\d+\.\s+([\s\S]+)$/.exec(text);
    if (numbered) {
      const last = sections.at(-1);
      if (last?.kind === "list") last.items.push(numbered[1]);
      else sections.push({ kind: "list", items: [numbered[1]] });
    } else sections.push({ kind: "paragraph", text });
  }
  return sections;
}
