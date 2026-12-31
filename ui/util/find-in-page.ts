// Text search over the rendered page. Electron's own webContents.findInPage also
// matches what is typed in our find bar, so the page is searched here instead.

// Controls and players hold text that isn't page content.
const SKIP_SELECTOR = "script, style, noscript, textarea, select, svg, iframe, .video-js, [data-find-skip]";

type Chunk = { node: Text; start: number };
type Block = { text: string; chunks: Array<Chunk> };

function isVisible(element: Element): boolean {
  // checkVisibility isn't implemented in jsdom.
  return typeof element.checkVisibility === "function"
    ? element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    : true;
}

function isInline(element: Element): boolean {
  const { display } = window.getComputedStyle(element);
  return display === "inline" || display === "contents";
}

/**
 * Groups the visible text by the block it is in, so a match can span inline
 * elements ("some <b>bold</b> text") but not two separate blocks.
 */
function getTextBlocks(root: Element): Array<Block> {
  const blockOf = new Map<Element, Element>();
  const findBlock = (element: Element): Element => {
    const known = blockOf.get(element);
    if (known) return known;
    const parent = element.parentElement;
    const block = element === root || !parent || !isInline(element) ? element : findBlock(parent);
    blockOf.set(element, block);
    return block;
  };

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node instanceof Element && node.matches(SKIP_SELECTOR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });

  const blocks: Array<Block> = [];
  let current: Block | null = null;
  let currentElement: Element | null = null;

  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node instanceof Element) {
      if (node.tagName === "BR") currentElement = null;
      continue;
    }

    const parent = node.parentElement;
    const text = node.nodeValue;
    if (!parent || !text || !isVisible(parent)) continue;

    const block = findBlock(parent);
    if (!current || block !== currentElement) {
      current = { text: "", chunks: [] };
      currentElement = block;
      blocks.push(current);
    }
    current.chunks.push({ node: node as Text, start: current.text.length });
    current.text += text;
  }

  return blocks;
}

function toRange(block: Block, start: number, end: number): Range {
  // The last chunk that starts at or before the position; for the end, before it.
  const chunkAt = (position: number) => {
    let i = block.chunks.length - 1;
    while (i > 0 && block.chunks[i].start > position) i--;
    return block.chunks[i];
  };
  const first = chunkAt(start);
  const last = chunkAt(end - 1);
  const range = document.createRange();
  range.setStart(first.node, start - first.start);
  range.setEnd(last.node, end - last.start);
  return range;
}

/**
 * Finds every visible, case-insensitive occurrence of `query`, in page order.
 */
export function findInPage(query: string, root: Element = document.body): Array<Range> {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  // Line breaks and indentation in the markup show as one space on the page.
  const pattern = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const regex = new RegExp(pattern, "gi");

  const ranges: Array<Range> = [];
  for (const block of getTextBlocks(root)) {
    for (const match of block.text.matchAll(regex)) {
      ranges.push(toRange(block, match.index!, match.index! + match[0].length));
    }
  }
  return ranges;
}
