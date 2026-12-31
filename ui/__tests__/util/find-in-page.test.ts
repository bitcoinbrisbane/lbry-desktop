/**
 * @jest-environment jsdom
 */
import { findInPage } from "util/find-in-page";

function find(html: string, query: string) {
  document.body.innerHTML = html;
  return findInPage(query).map((range) => range.toString());
}

describe("findInPage (#384)", () => {
  it("finds every occurrence, in order, ignoring case", () => {
    expect(find("<p>Bitcoin and bitcoin</p><p>BITCOIN</p>", "bitcoin")).toEqual(["Bitcoin", "bitcoin", "BITCOIN"]);
  });

  it("finds nothing for an empty search", () => {
    expect(find("<p>a b</p>", "")).toEqual([]);
    expect(find("<p>a b</p>", "  ")).toEqual([]);
  });

  it("treats the search as plain text, not a pattern", () => {
    expect(find("<p>1.5x (new) 125x</p>", "1.5x (new)")).toEqual(["1.5x (new)"]);
    expect(find("<p>abc</p>", ".")).toEqual([]);
  });

  it("matches across inline elements but not across blocks", () => {
    // The inline style is only needed because jsdom reports <b> as a block.
    expect(find('<p>some <b style="display: inline">bold</b> text</p>', "me bold te")).toEqual(["me bold te"]);
    expect(find("<div>one</div><div>two</div>", "onetwo")).toEqual([]);
    expect(find("<p>one<br>two</p>", "onetwo")).toEqual([]);
  });

  it("matches a space with a line break in the markup", () => {
    expect(find("<p>hello\n   world</p>", "hello world")).toHaveLength(1);
  });

  it("skips the find bar, scripts, fields and the player", () => {
    expect(
      find(
        `<div data-find-skip>word</div><script>word</script><textarea>word</textarea>
         <div class="video-js"><span>word</span></div><p>word</p>`,
        "word"
      )
    ).toEqual(["word"]);
  });
});
