/**
 * @jest-environment jsdom
 */
import { isTextDropOnInput } from "util/text-drop";

function drop(html: string, types: Array<string>) {
  document.body.innerHTML = html;
  return isTextDropOnInput({ target: document.body.firstElementChild, dataTransfer: { types } } as any);
}

describe("isTextDropOnInput (#233)", () => {
  it("allows text on text fields", () => {
    expect(drop("<input />", ["text/plain", "text/html"])).toBe(true);
    expect(drop("<textarea></textarea>", ["text/plain"])).toBe(true);
  });

  it("does not allow files, even on text fields", () => {
    expect(drop("<input />", ["Files"])).toBe(false);
    expect(drop("<textarea></textarea>", ["text/plain", "Files"])).toBe(false);
  });

  it("does not allow text elsewhere", () => {
    expect(drop("<div></div>", ["text/plain", "text/uri-list"])).toBe(false);
    expect(drop('<input type="checkbox" />', ["text/plain"])).toBe(false);
    expect(drop("<input readonly />", ["text/plain"])).toBe(false);
  });
});
