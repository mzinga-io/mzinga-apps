/**
 * A paragraph of rich text as one text for a translator, and back. What isn't
 * plain is between marks: `The <x id="1">new</x> page`. One text for each
 * paragraph, because pieces cut at each bold word translate badly.
 */
export type Leaf = { text: string; [mark: string]: unknown };
export type Element = { children: Node[]; [property: string]: unknown };
export type Node = Leaf | Element;

export const IsLeaf = (node: unknown): node is Leaf =>
  typeof (node as Leaf)?.text === "string";

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};
export const Escape = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const fromCode = (code: number, otherwise: string): string =>
  code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : otherwise;
export const Unescape = (text: string): string =>
  text.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi,
    (all, dec, hex, name) =>
      dec
        ? fromCode(Number(dec), all)
        : hex
          ? fromCode(parseInt(hex, 16), all)
          : (ENTITIES[String(name).toLowerCase()] ?? all),
  );

/** Something to translate: numbers and signs alone aren't. */
export const HasWords = (text: string): boolean => /\p{L}/u.test(text);

const isPlain = (leaf: Leaf): boolean =>
  Object.entries(leaf).every(([key, value]) => key === "text" || !value);

type Marked = { text: string; marks: Node[] };

/** The marks are numbered in their order; `marks[0]` is mark 1. */
export const ToMarkedText = (children: Node[]): Marked => {
  const marks: Node[] = [];
  const words = (text: string) => Escape(text).replace(/\r?\n/g, "<n/>");
  const write = (node: Node): string => {
    if (IsLeaf(node)) {
      if (!node.text) {
        return "";
      }
      if (isPlain(node)) {
        return words(node.text);
      }
    }
    marks.push(node);
    const id = marks.length;
    // Code isn't translated: only its place is known.
    if (IsLeaf(node)) {
      return node.code
        ? `<x id="${id}"/>`
        : `<x id="${id}">${words(node.text)}</x>`;
    }
    const inner = (node.children || []).map(write).join("");
    return inner ? `<x id="${id}">${inner}</x>` : `<x id="${id}"/>`;
  };
  const text = children.map(write).join("");
  return { text, marks };
};

const TOKEN =
  /<x\s+id\s*=\s*["']?(\d+)["']?\s*(\/?)>|<\/x\s*>|<n\s*\/?>(?:<\/n\s*>)?|[^<]+|</gi;

/** Throws an Error when marks are missing or don't fit. */
export const FromMarkedText = (text: string, source: Node[]): Node[] => {
  const { text: original, marks } = ToMarkedText(source);
  const root: Node[] = [];
  type Open = { id: number; into: Node[]; leaf: Record<string, unknown> };
  const open: Open[] = [{ id: 0, into: root, leaf: {} }];
  const seen = new Set<number>();
  let lines = 0;
  const add = (value: string) => {
    const { into, leaf } = open[open.length - 1];
    const last = into[into.length - 1];
    const before: Partial<Leaf> = IsLeaf(last) ? { ...last } : {};
    delete before.text;
    if (IsLeaf(last) && JSON.stringify(before) === JSON.stringify(leaf)) {
      last.text += value;
    } else {
      into.push({ text: value, ...leaf });
    }
  };
  for (const [token, number, empty] of text.matchAll(TOKEN)) {
    if (number) {
      const id = Number(number);
      const mark = marks[id - 1];
      if (!mark) {
        throw new Error(`mark ${id} isn't in the source text`);
      }
      const { into, leaf } = open[open.length - 1];
      // A translator may use bold or a link twice when it moves words around.
      const isPlace =
        ToMarkedText([mark]).text === '<x id="1"/>' && seen.has(id);
      if (isPlace) {
        throw new Error(`mark ${id} is there twice`);
      }
      seen.add(id);
      if (IsLeaf(mark)) {
        if (mark.code) {
          into.push({ ...mark });
        } else if (!empty) {
          const own: Partial<Leaf> = { ...mark };
          delete own.text;
          open.push({ id, into, leaf: { ...leaf, ...own } });
        }
        continue;
      }
      const hasText = ToMarkedText(mark.children || []).text !== "";
      const element: Element = {
        ...mark,
        children: hasText ? [] : structuredClone(mark.children || []),
      };
      into.push(element);
      if (!empty) {
        open.push({ id, into: hasText ? element.children : [], leaf: {} });
      }
    } else if (/^<\/x/i.test(token)) {
      if (open.length === 1) {
        throw new Error("a mark ends that didn't start");
      }
      open.pop();
    } else if (/^<n/i.test(token)) {
      lines++;
      add("\n");
    } else if (token === "<") {
      throw new Error("it has marks that aren't in the source text");
    } else {
      add(Unescape(token));
    }
  }
  if (open.length > 1) {
    throw new Error(`mark ${open[open.length - 1].id} doesn't end`);
  }
  const missing = marks.findIndex((_, index) => !seen.has(index + 1));
  if (missing >= 0) {
    throw new Error(`mark ${missing + 1} is missing`);
  }
  if (lines !== (original.match(/<n\/>/g) || []).length) {
    throw new Error("it has other line breaks than the source text");
  }
  return withTextAround(root);
};

/** The editor needs a text before and after each element in a line. */
const withTextAround = (nodes: Node[]): Node[] => {
  const result: Node[] = [];
  for (const node of nodes) {
    if (IsLeaf(node)) {
      result.push(node);
      continue;
    }
    if (!result.length || !IsLeaf(result[result.length - 1])) {
      result.push({ text: "" });
    }
    result.push({
      ...node,
      children: node.children?.length
        ? withTextAround(node.children)
        : [{ text: "" }],
    });
  }
  if (!result.length || !IsLeaf(result[result.length - 1])) {
    result.push({ text: "" });
  }
  return result;
};
