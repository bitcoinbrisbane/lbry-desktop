/**
 * @jest-environment jsdom
 */
// The Uploads page used to render without end ("Maximum update depth exceeded"): an effect that ran
// after every render put a new array in state each time.
const claimListProps: any[] = [];
jest.mock("component/claimList", () => (props: any) => {
  claimListProps.push(props);
  return null;
});
jest.mock("component/claimPreview", () => () => null);
jest.mock("component/page", () => (props: any) => props.children);
jest.mock("component/common/paginate", () => () => null);
jest.mock("component/spinner", () => () => null);
jest.mock("component/yrbl", () => (props: any) => props.title);
jest.mock("component/button", () => () => null);
jest.mock("component/common/icon", () => () => null);
jest.mock("component/common/form", () => ({ Form: () => null, FormField: () => null }));

import React from "react";
import { render, screen, act } from "@testing-library/react";
import FileListPublished, { filterClaims } from "page/fileListPublished/view";

(global as any).__ = (text: string) => text;

const claim = (name: string, valueType: string, value: any = {}) => ({
  permanent_url: `lbry://${name}`,
  value_type: valueType,
  value,
});

function props(over: any = {}) {
  return {
    checkPendingPublishes: jest.fn(),
    clearPublish: jest.fn(),
    fetchAllMyClaims: jest.fn(),
    fetching: false,
    page: 1,
    pageSize: 2,
    myClaims: [],
    location: { search: "" },
    history: { replace: jest.fn(), push: jest.fn() },
    initialSearchTerm: "",
    ...over,
  };
}

beforeEach(() => {
  claimListProps.length = 0;
  jest.useFakeTimers();
});
afterEach(() => jest.useRealTimers());

describe("Uploads page", () => {
  it("settles with nothing uploaded, and leaves the address alone", () => {
    const p = props();
    render(<FileListPublished {...(p as any)} />);
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(screen.getByText("No uploads")).toBeTruthy();
    expect(claimListProps.length).toBeLessThan(5);
    expect(p.history.replace).not.toHaveBeenCalled();
    expect(p.fetchAllMyClaims).toHaveBeenCalledTimes(1);
  });

  it("settles with uploads, and shows the page asked for", () => {
    const myClaims = [claim("a", "stream"), claim("b", "repost"), claim("c", "stream")];
    const p = props({ myClaims, page: 2, location: { search: "?page=2" } });
    render(<FileListPublished {...(p as any)} />);
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(claimListProps.length).toBeLessThan(5);
    expect(claimListProps[claimListProps.length - 1].uris).toEqual(["lbry://c"]);
    expect(p.history.replace).not.toHaveBeenCalled();
  });

  it("lists nothing while the claims are being fetched", () => {
    render(<FileListPublished {...(props({ fetching: true, myClaims: [claim("a", "stream")] }) as any)} />);
    expect(claimListProps[claimListProps.length - 1].uris).toEqual([]);
  });
});

describe("filterClaims", () => {
  const claims = [
    claim("cats", "stream", { title: "My Cats", tags: ["pets"] }),
    claim("dogs", "stream", { description: "About dogs", source: { name: "Rex.mp4" } }),
    claim("shared", "repost", { title: "cats again" }),
  ];
  const names = (list: any[]) => list.map((c) => c.permanent_url);

  it("keeps the chosen kinds", () => {
    expect(names(filterClaims(claims, "", "stream,repost"))).toEqual(["lbry://cats", "lbry://dogs", "lbry://shared"]);
    expect(names(filterClaims(claims, "", "stream"))).toEqual(["lbry://cats", "lbry://dogs"]);
    expect(names(filterClaims(claims, "", "repost"))).toEqual(["lbry://shared"]);
  });

  it("matches title, description, tags and file name, whatever the case", () => {
    expect(names(filterClaims(claims, "CATS", "stream,repost"))).toEqual(["lbry://cats", "lbry://shared"]);
    expect(names(filterClaims(claims, "about", "stream"))).toEqual(["lbry://dogs"]);
    expect(names(filterClaims(claims, "pets", "stream"))).toEqual(["lbry://cats"]);
    expect(names(filterClaims(claims, "rex", "stream"))).toEqual(["lbry://dogs"]);
    expect(filterClaims(claims, "nothing like it", "stream,repost")).toEqual([]);
  });
});
