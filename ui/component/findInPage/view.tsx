import React from "react";
// @ts-expect-error - TS2305 (ts-migration)
import { ipcRenderer } from "electron";
import Button from "component/button";
import * as ICONS from "constants/icons";
import { findInPage } from "util/find-in-page";

const HIGHLIGHT_ALL = "find-match";
const HIGHLIGHT_ACTIVE = "find-match-active";
const REFRESH_DELAY_MS = 250;
const EDGE_MARGIN_PX = 100; // Room for the header and the find bar.

function clearHighlights() {
  CSS.highlights.delete(HIGHLIGHT_ALL);
  CSS.highlights.delete(HIGHLIGHT_ACTIVE);
}

function highlight(matches: Array<Range>, active: number) {
  if (matches.length === 0) {
    clearHighlights();
    return;
  }
  const activeHighlight = new Highlight(matches[active]);
  activeHighlight.priority = 1;
  CSS.highlights.set(HIGHLIGHT_ALL, new Highlight(...matches));
  CSS.highlights.set(HIGHLIGHT_ACTIVE, activeHighlight);
}

function isInView(range: Range) {
  const { top, bottom } = range.getBoundingClientRect();
  return top >= EDGE_MARGIN_PX && bottom <= window.innerHeight - EDGE_MARGIN_PX;
}

function scrollToMatch(range: Range) {
  if (isInView(range)) return;
  const { startContainer } = range;
  // Also scrolls any container that the match is in, such as the sidebar.
  if (startContainer.parentElement) startContainer.parentElement.scrollIntoView({ block: "center" });
  // The element can be taller than the window.
  if (!isInView(range)) window.scrollBy(0, range.getBoundingClientRect().top - window.innerHeight / 2);
}

// Start from what the user is looking at, not from the top of the page.
function firstFromView(matches: Array<Range>) {
  const index = matches.findIndex((range) => range.getBoundingClientRect().top >= 0);
  return index === -1 ? 0 : index;
}

export default function FindInPage() {
  const [isOpen, setIsOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [count, setCount] = React.useState(0);
  const [active, setActive] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const returnFocusRef = React.useRef<Element | null>(null);
  const matchesRef = React.useRef<Array<Range>>([]);
  const activeRef = React.useRef(0);

  const show = React.useCallback((matches: Array<Range>, index: number) => {
    matchesRef.current = matches;
    activeRef.current = index;
    setCount(matches.length);
    setActive(index);
    highlight(matches, index);
  }, []);

  React.useEffect(() => {
    function open() {
      const { activeElement } = document;
      if (activeElement !== inputRef.current) returnFocusRef.current = activeElement;
      setIsOpen(true);
      // Already open: go back to the input, ready to type a new search.
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.select();
      }
    }
    ipcRenderer.on("find-in-page", open);
    return () => {
      ipcRenderer.removeListener("find-in-page", open);
    };
  }, []);

  React.useEffect(() => {
    if (isOpen && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isOpen]);

  // Search when the text changes, and again when the page does (more results
  // loaded, another page opened).
  React.useEffect(() => {
    if (!isOpen) return;

    const matches = findInPage(query);
    const index = firstFromView(matches);
    show(matches, index);
    if (matches.length > 0) scrollToMatch(matches[index]);

    let timer: ReturnType<typeof setTimeout> | undefined;
    function refresh() {
      timer = undefined;
      const previous = matchesRef.current[activeRef.current];
      const updated = findInPage(query);
      const same = previous
        ? updated.findIndex(
            (range) => range.startContainer === previous.startContainer && range.startOffset === previous.startOffset
          )
        : -1;
      // Don't scroll: the user may be reading elsewhere by now.
      show(updated, same === -1 ? firstFromView(updated) : same);
    }

    const observer = new MutationObserver((mutations) => {
      const isPageChange = mutations.some(({ target }) => {
        const element = target instanceof Element ? target : target.parentElement;
        // The player updates its clock several times a second.
        return element && !element.closest(".video-js, [data-find-skip]");
      });
      if (isPageChange && timer === undefined) timer = setTimeout(refresh, REFRESH_DELAY_MS);
    });
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });

    return () => {
      observer.disconnect();
      if (timer !== undefined) clearTimeout(timer);
      clearHighlights();
    };
  }, [isOpen, query, show]);

  function step(direction: 1 | -1) {
    const matches = matchesRef.current;
    if (matches.length === 0) return;
    const index = (activeRef.current + direction + matches.length) % matches.length;
    show(matches, index);
    scrollToMatch(matches[index]);
  }

  function close() {
    setIsOpen(false);
    const previous = returnFocusRef.current;
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Enter" && e.target === inputRef.current) {
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    }
  }

  if (!isOpen) return null;

  return (
    <div className="find-in-page" role="search" data-find-skip onKeyDown={handleKeyDown}>
      <input
        ref={inputRef}
        type="text"
        className="find-in-page__input"
        aria-label={__("Find in page")}
        placeholder={__("Find in page")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <span className="find-in-page__count" aria-live="polite">
        {query.trim() && `${count === 0 ? 0 : active + 1}/${count}`}
      </span>
      <Button
        // @ts-expect-error - TS2322 (ts-migration)
        button="alt"
        icon={ICONS.UP}
        aria-label={__("Previous match")}
        title={__("Previous match")}
        disabled={count === 0}
        onClick={() => step(-1)}
      />
      <Button
        // @ts-expect-error - TS2322 (ts-migration)
        button="alt"
        icon={ICONS.DOWN}
        aria-label={__("Next match")}
        title={__("Next match")}
        disabled={count === 0}
        onClick={() => step(1)}
      />
      {/* @ts-expect-error - TS2322 (ts-migration) */}
      <Button button="alt" icon={ICONS.REMOVE} aria-label={__("Close")} title={__("Close")} onClick={close} />
    </div>
  );
}
