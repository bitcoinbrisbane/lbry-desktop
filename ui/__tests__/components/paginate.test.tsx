/**
 * @jest-environment jsdom
 */
import React from "react";
import ReactDOM from "react-dom";
import { act } from "react-dom/test-utils";
import { MemoryRouter } from "react-router";
import Paginate from "component/common/paginate";

jest.mock("component/common/form", () => ({
  Form: ({ children }: any) => <form>{children}</form>,
  FormField: () => null,
}));

let root: HTMLElement;
let onPageChange: jest.Mock;

beforeEach(() => {
  (global as any).__ = (s: string) => s;
  root = document.createElement("div");
  document.body.appendChild(root);
  onPageChange = jest.fn();
});

afterEach(() => {
  ReactDOM.unmountComponentAtNode(root);
  root.remove();
});

function render(totalPages: number, page: number) {
  act(() => {
    ReactDOM.render(
      <MemoryRouter initialEntries={[`/library?page=${page}`]}>
        <Paginate totalPages={totalPages} onPageChange={onPageChange} />
      </MemoryRouter>,
      root
    );
  });
}

const items = () => Array.from(root.querySelectorAll("li")).map((li) => li.textContent);
const click = (label: string) => {
  const li = Array.from(root.querySelectorAll("li")).find((el) => el.textContent === label)!;
  act(() => {
    li.querySelector("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
};

describe("Paginate", () => {
  it("shows the page instead of '...' when only one page would be hidden (#180)", () => {
    render(9, 5);
    expect(items()).toEqual(["‹", "1", "2", "3", "4", "5", "6", "7", "8", "9", "›"]);
  });

  it("still uses '...' for two or more hidden pages", () => {
    render(12, 6);
    expect(items()).toEqual(["‹", "1", "2", "...", "5", "6", "7", "...", "11", "12", "›"]);
  });

  it("reports the initial page, then each page that is clicked", () => {
    render(12, 6);
    expect(onPageChange.mock.calls).toEqual([[6]]);
    click("7");
    expect(onPageChange).toHaveBeenLastCalledWith(7);
    expect(root.querySelector(".pagination__item--selected")!.textContent).toBe("7");
    click("›");
    expect(onPageChange).toHaveBeenLastCalledWith(8);
  });
});
